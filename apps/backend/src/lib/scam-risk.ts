/**
 * Looks for accounts that behave like scammers and puts them in front of a
 * moderator, with the reasons. It never limits or closes an account by itself:
 * every sign here also happens to honest people, and reports can be false.
 *
 * What moderators decide is kept with the signs of that moment, so the points
 * can be learned once there are enough decisions to learn from.
 */

import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Conversation, Message } from "../types/chat";
import type { LiveSession } from "../types/live-match";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type { Block, Report, ScamRisk, ScamSign } from "../types/safety";
import { NotFoundError } from "../utils/errors";
import { DAY_MS } from "./activity";
import { matchNewPhotos, matchPhoto, type FetchPhoto } from "./photo-match";
import { asksForMoney, asksToLeave, templateOf } from "./scam-signs";

/** From here a moderator should look. No single report or message gets this far. */
export const SCAM_REVIEW = 50;
/** Someone cleared comes back only when it gets clearly worse. */
const WORSE = 15;
const RECENT = 30 * DAY_MS;
const REPORTS_COUNT = 90 * DAY_MS;
/** Moving to another app later on is what people who like each other do. */
const EARLY_MESSAGES = 10;
const MAX_MESSAGES = 3000;
const CHECK_EVERY = 2 * 60_000;
const AT_ONCE = 10;

const steps = (count: number, ...table: Array<[from: number, points: number]>) =>
  table.filter(([from]) => count >= from).at(-1)?.[1] ?? 0;

const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

const REPORT_POINTS: Partial<Record<Report["category"], number>> = {
  scam: 25, fake_profile: 20, spam: 15,
};

export class ScamRiskService {
  constructor(private db: Db) {}

  private get risks() {
    return this.db.collection<ScamRisk>(COLLECTIONS.SCAM_RISKS);
  }

  async score(userId: ObjectId, now = new Date()): Promise<ScamRisk | null> {
    const [user, profile] = await Promise.all([
      this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId }),
      this.db.collection<Profile>(COLLECTIONS.PROFILES).findOne({ userId }),
    ]);
    if (!user || user.status === "deleted" || (user.role && user.role !== "user")) return null;

    const { signs: written, messageIds } = await this.fromMessages(userId, now);
    const signs = [
      ...written,
      ...(await this.fromOthers(userId, now)),
      ...(await this.fromPhotos(userId, profile)),
      ...(await this.fromCalls(userId, now)),
    ].filter((sign) => sign.points > 0);
    const isNew = now.getTime() - new Date(user.createdAt).getTime() < 7 * DAY_MS;
    if (signs.length && isNew && profile?.verificationStatus !== "verified") {
      signs.push({ code: "new_account", text: "Joined this week and is not verified", points: 10 });
    }
    signs.sort((a, b) => b.points - a.points);
    const score = signs.reduce((sum, sign) => sum + sign.points, 0);

    const before = await this.risks.findOne({ userId });
    // Nothing to keep about the many people with no signs at all.
    if (!before && !score) return null;
    const active = user.status === "active" || user.status === "verified";
    const from = Math.max(SCAM_REVIEW, (before?.decision?.score ?? 0) + (before?.decision ? WORSE : 0));
    const open = active && score >= from;
    return this.risks.findOneAndUpdate(
      { userId },
      {
        $set: { score, signs, messageIds, open, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true, returnDocument: "after" },
    );
  }

  private async fromMessages(userId: ObjectId, now: Date) {
    const from = new Date(now.getTime() - RECENT);
    const messages = await this.db
      .collection<Message>(COLLECTIONS.MESSAGES)
      .find({ senderId: userId, createdAt: { $gte: from } })
      .sort({ createdAt: -1 })
      .limit(MAX_MESSAGES)
      .toArray();
    messages.reverse();
    const [conversations, recipients] = await Promise.all([
      this.db.collection<Conversation>(COLLECTIONS.CONVERSATIONS)
        .find({ _id: { $in: unique(messages.map((message) => message.conversationId)) } })
        .toArray(),
      this.db.collection<Profile>(COLLECTIONS.PROFILES)
        .find({ userId: { $in: unique(messages.flatMap((message) => message.recipientIds)) } })
        .toArray(),
    ]);
    const started = new Map(conversations.map((item) => [String(item._id), item.createdAt]));
    const names = new Map(recipients.map((item) => [String(item.userId), item.displayName]));

    const sent = new Map<string, number>();
    const leaving = new Set<string>();
    const money = new Set<string>();
    const templates = new Map<string, { to: Set<string>; pushy: boolean; first: ObjectId }>();
    const examples: ObjectId[] = [];
    for (const message of messages) {
      const chat = String(message.conversationId);
      const to = String(message.recipientIds[0] ?? chat);
      const count = (sent.get(chat) ?? 0) + 1;
      sent.set(chat, count);
      if (!message.text) continue;
      const early = count <= EARLY_MESSAGES && (started.get(chat) ?? now) >= from;
      const leaves = early && asksToLeave(message.text);
      const asks = asksForMoney(message.text);
      if (leaves) leaving.add(to);
      if (asks) money.add(to);
      if (leaves || asks) examples.push(message._id);
      const template = templateOf(message.text, names.get(to));
      if (!template) continue;
      const known = templates.get(template) ?? { to: new Set(), pushy: false, first: message._id };
      known.to.add(to);
      known.pushy ||= leaves || asks;
      templates.set(template, known);
    }
    const [most] = [...templates.values()].sort((a, b) => b.to.size - a.to.size);
    const copies = most?.to.size ?? 0;
    const signs: ScamSign[] = [
      {
        code: "money",
        text: `Wrote about sending money, gift cards or investing to ${people(money.size)}`,
        points: steps(money.size, [1, 25], [2, 45], [4, 60]),
      },
      {
        code: "leaving",
        text: `Asked ${people(leaving.size)} to move to another app, or sent contact details, early in the chat`,
        points: steps(leaving.size, [2, 10], [3, 20], [5, 30]),
      },
      {
        code: "same_message",
        text: `Sent the same message to ${people(copies)}`,
        points: most?.pushy
          ? steps(copies, [3, 20], [5, 30], [10, 40])
          : steps(copies, [5, 10], [10, 20]),
      },
    ];
    // The latest ones, plus what was copied.
    const messageIds = unique([
      ...(copies >= 3 ? [most!.first] : []),
      ...examples.slice(-4).reverse(),
    ]);
    return { signs, messageIds };
  }

  private async fromOthers(userId: ObjectId, now: Date): Promise<ScamSign[]> {
    const createdAt = { $gte: new Date(now.getTime() - REPORTS_COUNT) };
    const [reports, blocks] = await Promise.all([
      this.db.collection<Report>(COLLECTIONS.REPORTS)
        .find({ reportedUserId: userId, createdAt, status: { $ne: "dismissed" } })
        .toArray(),
      this.db.collection<Block>(COLLECTIONS.BLOCKS)
        .find({ blockedUserId: userId, createdAt })
        .toArray(),
    ]);
    // Several reports by one person count once, for the worst.
    const byReporter = new Map<string, number>();
    for (const report of reports) {
      const points = REPORT_POINTS[report.category] ?? 0;
      const reporter = String(report.reporterUserId);
      if (points > (byReporter.get(reporter) ?? 0)) byReporter.set(reporter, points);
    }
    return [
      {
        code: "reports",
        text: `Reported as a scam, spam or fake by ${people(byReporter.size)}`,
        points: Math.min(60, [...byReporter.values()].reduce((sum, points) => sum + points, 0)),
      },
      {
        code: "blocks",
        text: `Blocked by ${people(blocks.length)}`,
        points: steps(blocks.length, [3, 10], [6, 20]),
      },
    ];
  }

  private async fromPhotos(userId: ObjectId, profile: Profile | null): Promise<ScamSign[]> {
    const others = await samePhotoOwners(this.db, [userId]);
    const owners = others.get(String(userId)) ?? [];
    // Whoever had it before a closed account did was copied, not the copier.
    const closed = owners.filter((owner) => owner.closed && owner.hadItFirst).length;
    const verified = owners.filter((owner) => owner.verified).length;
    // Whoever is verified is who the photo shows, so the copy is the other one.
    const isOwner = profile?.verificationStatus === "verified";
    return [
      {
        code: "same_photo",
        text: closed
          ? `Has a photo of an account that was closed`
          : verified
            ? `Has a photo of someone else who is verified`
            : `Has the same photo as ${owners.length === 1 ? "another account" : `${owners.length} other accounts`}`,
        points: !owners.length || (isOwner && !closed) ? 0 : closed || verified ? 60 : 40,
      },
    ];
  }

  private async fromCalls(userId: ObjectId, now: Date): Promise<ScamSign[]> {
    const calls = await this.db
      .collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ participants: userId, startedAt: { $gte: new Date(now.getTime() - RECENT) } })
      .toArray();
    const ended = calls.filter((call) => call.durationSeconds !== undefined);
    const short = ended.filter((call) => call.durationSeconds! < 20).length;
    return [
      {
        code: "short_calls",
        text: `${short} of ${ended.length} calls ended within 20 seconds`,
        points: ended.length >= 10 && short / ended.length >= 0.7 ? 10 : 0,
      },
    ];
  }

  /** What waits for a moderator, worst first. */
  async list(limit: number) {
    const risks = await this.risks.find({ open: true }).sort({ score: -1 }).limit(limit).toArray();
    const ids = risks.map((risk) => risk.userId);
    const [users, profiles, messages, photos] = await Promise.all([
      this.db.collection(COLLECTIONS.USERS).find({ _id: { $in: ids } }).toArray(),
      this.db.collection<Profile>(COLLECTIONS.PROFILES).find({ userId: { $in: ids } }).toArray(),
      // Looked up now, not copied, so that they go when the account goes.
      this.db.collection<Message>(COLLECTIONS.MESSAGES)
        .find({ _id: { $in: risks.flatMap((risk) => risk.messageIds) } })
        .toArray(),
      samePhotoOwners(this.db, ids),
    ]);
    const statusOf = new Map(users.map((user) => [String(user._id), user.status]));
    const profileOf = new Map(profiles.map((profile) => [String(profile.userId), profile]));
    return risks
      .filter((risk) => !["suspended", "banned", "deleted"].includes(statusOf.get(String(risk.userId))))
      .map((risk) => {
        const id = String(risk.userId);
        const profile = profileOf.get(id);
        return {
          userId: id,
          userName: profile?.displayName ?? "",
          verified: profile?.verificationStatus === "verified",
          score: Math.min(100, risk.score),
          signs: risk.signs,
          messages: messages
            .filter((message) => String(message.senderId) === id)
            .map((message) => ({ text: message.text ?? "", createdAt: message.createdAt })),
          samePhotos: photos.get(id) ?? [],
          updatedAt: risk.updatedAt,
        };
      });
  }

  /** Off the list, and whoever has the same photo is looked at again. */
  async accountClosed(userId: ObjectId) {
    await this.risks.updateOne({ userId }, { $set: { open: false } });
    const owners = (await samePhotoOwners(this.db, [userId])).get(String(userId)) ?? [];
    for (const owner of owners) await this.score(new ObjectId(owner.userId));
  }

  /** An approved appeal says that the account was closed by mistake. */
  async overturned(userId: ObjectId) {
    await this.risks.updateOne(
      { userId, "decision.isScam": true },
      { $set: { "decision.isScam": false } },
    );
  }

  /** Remembers what a moderator found, and takes the person off the list. */
  async decide(input: { userId: ObjectId; actorId: ObjectId; isScam: boolean; now?: Date }) {
    const risk = await this.risks.findOne({ userId: input.userId });
    if (!risk) throw new NotFoundError("Scam check");
    const { score, signs } = risk;
    const decision = {
      isScam: input.isScam, actorId: input.actorId, score, signs, at: input.now ?? new Date(),
    };
    await this.risks.updateOne({ userId: input.userId }, { $set: { open: false, decision } });
  }
}

const unique = (ids: ObjectId[]) => [...new Map(ids.map((id) => [String(id), id])).values()];

export interface PhotoOwner {
  userId: string;
  name: string;
  verified: boolean;
  /** Suspended or banned */
  closed: boolean;
  /** Before the member who was asked about */
  hadItFirst: boolean;
  /** Theirs, and the one it is the same as */
  url: string;
  copyOf: string;
}

/** By user, the other accounts that have one of the same photos. */
export async function samePhotoOwners(db: Db, userIds: ObjectId[]) {
  const media = db.collection<Media>(COLLECTIONS.MEDIA);
  const photos = await media
    .find({ userId: { $in: userIds }, mediaType: "profile_image", sameAs: { $exists: true } })
    .toArray();
  const others = await media
    .find({ _id: { $in: photos.flatMap((photo) => photo.sameAs ?? []) } })
    .toArray();
  const ids = unique(others.map((photo) => photo.userId));
  const [users, profiles] = await Promise.all([
    db.collection(COLLECTIONS.USERS).find({ _id: { $in: ids } }).toArray(),
    db.collection<Profile>(COLLECTIONS.PROFILES).find({ userId: { $in: ids } }).toArray(),
  ]);
  const userOf = new Map(users.map((user) => [String(user._id), user]));
  const profileOf = new Map(profiles.map((profile) => [String(profile.userId), profile]));
  const result = new Map<string, PhotoOwner[]>();
  for (const photo of photos) {
    const owners = result.get(String(photo.userId)) ?? [];
    for (const other of others) {
      const id = String(other.userId);
      const user = userOf.get(id);
      if (!photo.sameAs!.some((same) => same.equals(other._id))) continue;
      if (!user || user.status === "deleted" || owners.some((owner) => owner.userId === id)) continue;
      owners.push({
        userId: id,
        name: profileOf.get(id)?.displayName ?? "",
        verified: profileOf.get(id)?.verificationStatus === "verified",
        closed: user.status === "suspended" || user.status === "banned",
        hadItFirst: other.createdAt < photo.createdAt,
        url: other.url,
        copyOf: photo.url,
      });
    }
    result.set(String(photo.userId), owners);
  }
  return result;
}

/** Right after an upload, so that whoever reviews the photo knows. */
export async function checkNewPhoto(db: Db, photo: Media, fetchPhoto?: FetchPhoto) {
  const others = await matchPhoto(db, photo, fetchPhoto);
  if (!others.length) return;
  const service = new ScamRiskService(db);
  for (const id of unique([photo.userId, ...others])) await service.score(id);
}

/** Whoever wrote, was reported or blocked, or has a photo in common since the last time. */
export async function checkForScams(db: Db, now = new Date(), photoOwners?: ObjectId[]) {
  const jobs = db.collection<{ _id: string; doneAt?: Date }>(COLLECTIONS.JOBS);
  const last = (await jobs.findOne({ _id: "scam-risk" }))?.doneAt;
  // A little overlap, for what was being saved at that moment.
  const from = last ? new Date(last.getTime() - 60_000) : new Date(now.getTime() - RECENT);
  const since = { $gte: from };
  const [messages, reports, blocks] = await Promise.all([
    db.collection<Message>(COLLECTIONS.MESSAGES)
      .find({ createdAt: since }).project<Message>({ senderId: 1 }).toArray(),
    db.collection<Report>(COLLECTIONS.REPORTS)
      .find({ updatedAt: since }).project<Report>({ reportedUserId: 1 }).toArray(),
    db.collection<Block>(COLLECTIONS.BLOCKS)
      .find({ createdAt: since }).project<Block>({ blockedUserId: 1 }).toArray(),
  ]);
  const userIds = unique([
    ...messages.map((message) => message.senderId),
    ...reports.map((report) => report.reportedUserId),
    ...blocks.map((block) => block.blockedUserId),
    ...(photoOwners ?? (await matchNewPhotos(db))),
  ]);
  const service = new ScamRiskService(db);
  for (let i = 0; i < userIds.length; i += AT_ONCE) {
    await Promise.all(userIds.slice(i, i + AT_ONCE).map((id) => service.score(id, now)));
  }
  await jobs.updateOne({ _id: "scam-risk" }, { $set: { doneAt: now } }, { upsert: true });
  return userIds.length;
}

/** One server at a time, and another takes over if that one stops. */
async function claim(db: Db, now = new Date()): Promise<boolean> {
  try {
    await db.collection<{ _id: string; claimedAt?: Date }>(COLLECTIONS.JOBS).updateOne(
      {
        _id: "scam-risk",
        $or: [
          { claimedAt: { $exists: false } },
          { claimedAt: { $lte: new Date(now.getTime() - CHECK_EVERY + 5_000) } },
        ],
      },
      { $set: { claimedAt: now } },
      { upsert: true },
    );
    return true;
  } catch (error: any) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

export function startScamChecks(db: Db): () => void {
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      if (await claim(db)) await checkForScams(db);
    } catch (error) {
      logger.warn({ error }, "Could not look for scams");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(check, CHECK_EVERY);
  void check();
  return () => clearInterval(timer);
}
