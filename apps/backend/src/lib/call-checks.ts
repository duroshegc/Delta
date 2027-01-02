/**
 * The camera check on calls. A phone looks at its own camera now and then, and
 * sends one picture when it may show nudity. Nothing happens by itself: the
 * member is not limited, scored or told until a moderator has looked.
 *
 * The picture is private. It goes at once when it shows nothing wrong, and after
 * 30 days when nobody looked. When it does, the moderator's decision becomes a
 * report, and the picture stays as long as that needs it. See lib/evidence.ts
 */

import { ObjectId, type Collection, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import type { UserPreferences } from "../types/preferences";
import type { CallCheck, KeptMedia } from "../types/safety";
import { NotFoundError, ValidationError } from "../utils/errors";
import { DAY_MS } from "./activity";
import { AdminService } from "./admin-service";
import { runEvery } from "./jobs";
import { SafetyService } from "./safety-service";
import { deleteFile, linksTo, preparePicture, storePicture } from "./storage";

const KEEP_MS = 30 * DAY_MS;
/** A slow connection may send the picture only after the call. */
const LATE_MS = 15 * 60 * 1000;
export const CALL_PICTURE_MAX_SIZE = 5 * 1024 * 1024;

export class CallCheckService {
  private checks: Collection<CallCheck>;

  constructor(private db: Db, private remove: (fileId: string) => Promise<unknown> = deleteFile) {
    this.checks = db.collection<CallCheck>(COLLECTIONS.CALL_CHECKS);
  }

  /** Only about yourself, and once per call, so that nobody can accuse someone else with it. */
  async submit(input: { userId: ObjectId; sessionId: string; score: number; file: Buffer; now?: Date }): Promise<void> {
    const { userId, sessionId, score, file, now = new Date() } = input;
    if (file.length > CALL_PICTURE_MAX_SIZE) throw new ValidationError("This picture is too large");
    const [session, user] = await Promise.all([
      this.db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS).findOne({ sessionId, participants: userId }),
      this.db.collection<{ _id: ObjectId; preferences?: UserPreferences }>(COLLECTIONS.USERS).findOne({ _id: userId }),
    ]);
    if (!session?.startedAt || (session.endedAt && +session.endedAt + LATE_MS < +now)) throw new NotFoundError("Call");
    if (!user?.preferences?.privacy?.callCheckAgreed) throw new ValidationError("They have not agreed to the camera check");
    if (await this.checks.findOne({ sessionId, userId })) return;

    const picture = await storePicture("call_check", await preparePicture(file));
    try {
      await this.checks.insertOne({
        _id: new ObjectId(), sessionId, userId, score, status: "open",
        fileId: picture.fileId, mimeType: picture.mimeType, size: picture.size, createdAt: now,
      });
    } catch (error: any) {
      await this.remove(picture.fileId).catch(() => undefined);
      // Sent twice at the same time.
      if (error?.code !== 11000) throw error;
    }
  }

  /** What waits for a moderator, longest waiting first. */
  async list(limit: number) {
    const checks = await this.checks.find({ status: "open" }).sort({ createdAt: 1 }).limit(limit).toArray();
    const sessions = await this.db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ sessionId: { $in: checks.map((check) => check.sessionId) } }).toArray();
    const others = new Map(sessions.map((session) => [session.sessionId, session.participants]));
    const otherIn = (check: CallCheck) => others.get(check.sessionId)?.find((id) => !id.equals(check.userId));
    const names = await new AdminService(this.db).namesOf(checks.flatMap((check) => [check.userId, otherIn(check)]));
    return checks.map((check) => ({
      id: check._id.toString(),
      userId: check.userId.toString(),
      userName: names.get(check.userId.toString()) ?? "",
      otherName: names.get(String(otherIn(check))) ?? "",
      sessionId: check.sessionId,
      score: check.score,
      url: linksTo({ fileId: check.fileId!, url: "", thumbnailUrl: "" }).url,
      createdAt: check.createdAt,
    }));
  }

  /** Returns the report it became, if it shows nudity. What happens to the member is decided there. */
  async decide(input: { id: ObjectId; actorId: ObjectId; nudity: boolean; reason: string; now?: Date }): Promise<ObjectId | null> {
    const { id, actorId, nudity, reason, now = new Date() } = input;
    const check = await this.checks.findOneAndUpdate(
      { _id: id, status: "open" },
      { $set: { status: nudity ? "nudity" : "clear", decidedBy: actorId, decidedAt: now } },
    );
    if (!check) throw new NotFoundError("Camera check, or someone decided it already");

    let reportId: ObjectId | null = null;
    try {
      if (nudity) reportId = await this.report(check, actorId, reason, now);
      else await this.remove(check.fileId!);
    } catch (error) {
      await this.checks.updateOne({ _id: id }, { $set: { status: "open" }, $unset: { decidedBy: "", decidedAt: "" } });
      throw error;
    }
    await this.checks.updateOne({ _id: id }, { $unset: { fileId: "" }, ...(reportId ? { $set: { reportId } } : {}) });
    await new AdminService(this.db).createAuditLog({
      actorId,
      targetUserId: check.userId,
      action: nudity ? "moderation.call_check.confirm" : "moderation.call_check.clear",
      resourceType: "call_check",
      resourceId: id.toString(),
      metadata: { reason, ...(reportId ? { reportId: reportId.toString() } : {}) },
    });
    return reportId;
  }

  /** In the moderator's name: the other person on the call reported nobody. */
  private async report(check: CallCheck, actorId: ObjectId, reason: string, now: Date): Promise<ObjectId> {
    const { report } = await new SafetyService(this.db).submitReport({
      reporterUserId: actorId,
      reportedUserId: check.userId,
      category: "inappropriate_content",
      description: `Nudity on a call, confirmed from the camera check. ${reason}`,
      evidenceMediaIds: [check._id],
      context: { liveSessionId: check.sessionId },
    });
    await this.db.collection<KeptMedia>(COLLECTIONS.KEPT_MEDIA).insertOne({
      _id: check._id, userId: check.userId, mediaType: "call_check", moderationStatus: "rejected",
      fileId: check.fileId!, url: "", thumbnailUrl: "", mimeType: check.mimeType, size: check.size,
      keptFor: [report._id], keptAt: now, createdAt: check.createdAt, updatedAt: now,
    });
    return report._id;
  }

  /** With the account. What became a report stays there. */
  async erase(userId: ObjectId): Promise<void> {
    await this.drop({ userId });
  }

  async purge(now = new Date()): Promise<void> {
    await this.drop({ createdAt: { $lt: new Date(+now - KEEP_MS) } });
  }

  private async drop(which: object): Promise<void> {
    for (const check of await this.checks.find(which).toArray()) {
      try {
        // The record goes last, as the only trace of where the file is.
        if (check.fileId) await this.remove(check.fileId);
        await this.checks.deleteOne({ _id: check._id });
      } catch (error) {
        logger.error({ error, checkId: String(check._id) }, "Could not delete a picture of the camera check yet");
      }
    }
  }
}

export function startCallCheckPurge(db: Db): () => void {
  return runEvery(db, "call-checks", DAY_MS / 24, () => new CallCheckService(db).purge());
}
