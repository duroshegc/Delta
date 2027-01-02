/**
 * Account Service
 * Changing the email address and erasing an account.
 */

import crypto from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS, type ProfileVisibility } from "../types/database";
import type { Profile } from "../types/profile";
import type { Conversation } from "../types/chat";
import type { Media } from "../types/media";
import type { Report } from "../types/safety";
import { CallCheckService } from "./call-checks";
import { keepAccount, keepIfReported } from "./evidence";
import { ConflictError, NotFoundError } from "../utils/errors";
import { requireRealEmail } from "./email-guard";
import { CallPlanService } from "./call-plans";
import { KnownPeopleService } from "./known-people";

const CONFIRM_EMAIL_MS = 24 * 60 * 60 * 1000;

export class AccountService {
  constructor(private db: Db) {}

  /** Only the last link counts. */
  async createConfirmation(userId: ObjectId): Promise<string> {
    const tokens = this.db.collection(COLLECTIONS.VERIFICATION_TOKENS);
    await tokens.deleteMany({ userId, type: "email_verification" });
    const token = crypto.randomBytes(32).toString("hex");
    const now = new Date();
    await tokens.insertOne({
      _id: new ObjectId(),
      userId,
      token,
      type: "email_verification",
      expiresAt: new Date(now.getTime() + CONFIRM_EMAIL_MS),
      createdAt: now,
    });
    return token;
  }

  /**
   * Remembers the address someone wants. It only becomes theirs once they open
   * the link sent to it, so a typo cannot lock them out.
   */
  async requestEmailChange(userId: ObjectId, newEmail: string): Promise<string> {
    const email = newEmail.trim().toLowerCase();
    if (await this.db.collection(COLLECTIONS.USERS).findOne({ email })) {
      throw new ConflictError("Email already in use");
    }
    await requireRealEmail(email);
    const tokens = this.db.collection(COLLECTIONS.VERIFICATION_TOKENS);
    // Only the last request counts.
    await tokens.deleteMany({ userId, type: "email_change" });
    const token = crypto.randomBytes(32).toString("hex");
    const now = new Date();
    await tokens.insertOne({
      _id: new ObjectId(),
      userId,
      token,
      type: "email_change",
      newEmail: email,
      expiresAt: new Date(now.getTime() + CONFIRM_EMAIL_MS),
      createdAt: now,
    });
    return token;
  }

  /** Returns the old and new address, or null when this is another kind of token. */
  async confirmEmailChange(
    token: string,
  ): Promise<{ oldEmail: string; newEmail: string } | null> {
    const tokens = this.db.collection(COLLECTIONS.VERIFICATION_TOKENS);
    const request = await tokens.findOne({
      token,
      type: "email_change",
      expiresAt: { $gt: new Date() },
    });
    if (!request) return null;

    const users = this.db.collection(COLLECTIONS.USERS);
    const user = await users.findOne({
      _id: request.userId,
      status: { $in: ["active", "verified"] },
    });
    if (!user) throw new NotFoundError("User");
    // Someone else may have signed up with it in the meantime.
    const taken = await users.findOne({ email: request.newEmail });
    if (taken && !taken._id.equals(user._id)) throw new ConflictError("Email already in use");

    await users.updateOne(
      { _id: user._id },
      { $set: { email: request.newEmail, emailVerified: true, updatedAt: new Date() } },
    );
    await new KnownPeopleService(this.db).setEmail(user._id, request.newEmail);
    await tokens.deleteMany({ userId: user._id });
    return { oldEmail: user.email, newEmail: request.newEmail };
  }

  /**
   * A break: nobody new sees them and nothing is sent to their phones until they
   * sign in again. Matches, chats, likes and delts stay. End their sessions after this.
   */
  async pause(userId: ObjectId, now = new Date()): Promise<void> {
    await this.db.collection(COLLECTIONS.USERS).updateOne({ _id: userId }, { $set: { pausedAt: now, updatedAt: now } });
    await this.switchVisibility(userId, "active", "paused");
    await Promise.all([COLLECTIONS.DEVICES, COLLECTIONS.LIVE_AVAILABILITY, COLLECTIONS.REMINDER_PLANS]
      .map((name) => this.db.collection(name).deleteMany({ userId })));
  }

  /** Called at every sign-in. True when a break ended with it. */
  async resume(userId: ObjectId): Promise<boolean> {
    const users = this.db.collection(COLLECTIONS.USERS);
    if (!(await users.findOne({ _id: userId, pausedAt: { $exists: true } }))) return false;
    await this.switchVisibility(userId, "paused", "active");
    // Last, so that it is tried again if something above fails.
    await users.updateOne({ _id: userId }, { $unset: { pausedAt: "" }, $set: { updatedAt: new Date() } });
    return true;
  }

  /** Unfinished profiles stay hidden. Restricted ones too, and change what they go back to. */
  private async switchVisibility(userId: ObjectId, from: ProfileVisibility, to: ProfileVisibility) {
    const profiles = this.db.collection<Profile>(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId, visibility: from }, { $set: { visibility: to } });
    await profiles.updateOne(
      { userId, visibility: "restricted", visibilityBefore: from }, { $set: { visibilityBefore: to } });
  }

  /**
   * Removes everything that says who someone was. What stays is tied to an id
   * that no longer leads to a person: the delts ledger and call times, for the
   * books, and reports with the chats they are about, for safety. While a report
   * about them needs it, moderators also keep who they were. See evidence.ts.
   */
  async erase(
    userId: ObjectId,
    deleteFile: (fileId: string) => Promise<void>,
  ): Promise<void> {
    const db = this.db;
    const stay = new Set((await keepAccount(db, userId)).map(String));
    // First, so that the account is closed even if something below fails.
    await db.collection(COLLECTIONS.USERS).updateOne(
      { _id: userId },
      {
        $set: {
          email: `deleted-${userId.toString()}@deleted.invalid`,
          status: "deleted",
          emailVerified: false,
          deletedAt: new Date(),
          updatedAt: new Date(),
        },
        $unset: { name: "", phone: "", passwordHash: "", preferences: "" },
      },
    );

    const media = db.collection<Media>(COLLECTIONS.MEDIA);
    for (const item of await media.find({ userId }).toArray()) {
      try {
        if (await keepIfReported(db, item, new Date(), deleteFile)) continue;
        await deleteFile(item.fileId);
        await media.deleteOne({ _id: item._id });
      } catch (error) {
        // Keep the record: it is the only trace of where the file is.
        logger.error({ error, fileId: item.fileId }, "Could not delete a photo of a closed account");
        await media.updateOne({ _id: item._id }, { $set: { moderationStatus: "rejected" } });
      }
    }

    const conversations = await db
      .collection<Conversation>(COLLECTIONS.CONVERSATIONS)
      .find({ participants: userId })
      .toArray();
    const reported = new Set(
      (
        await db
          .collection<Report>(COLLECTIONS.REPORTS)
          .find({ "context.conversationId": { $in: conversations.map((c) => c._id) } } as any)
          .toArray()
      ).map((report) => String(report.context?.conversationId)),
    );
    for (const conversation of conversations) {
      if (reported.has(conversation._id.toString()) || stay.has(conversation._id.toString())) {
        await db
          .collection(COLLECTIONS.CONVERSATIONS)
          .updateOne({ _id: conversation._id }, { $set: { status: "closed" } });
        continue;
      }
      await db.collection(COLLECTIONS.MESSAGES).deleteMany({ conversationId: conversation._id });
      await db.collection(COLLECTIONS.CONVERSATIONS).deleteOne({ _id: conversation._id });
    }

    // Whoever had agreed on a call with them should not wait for it.
    await new CallPlanService(db).leaveAll(userId);
    await Promise.all([
      db.collection(COLLECTIONS.CALL_PLANS).deleteMany({ participants: userId }),
      new KnownPeopleService(db).erase(userId),
      new CallCheckService(db, deleteFile).erase(userId),
      db.collection(COLLECTIONS.PROFILES).deleteOne({ userId }),
      db.collection(COLLECTIONS.MATCHES).deleteMany({ participants: userId }),
      db.collection(COLLECTIONS.LIKES).deleteMany({ $or: [{ fromUserId: userId }, { toUserId: userId }] }),
      db.collection(COLLECTIONS.PASSES).deleteMany({ $or: [{ fromUserId: userId }, { toUserId: userId }] }),
      db.collection(COLLECTIONS.CHAT_STARTERS).deleteMany({ $or: [{ viewer: userId }, { other: userId }] }),
      db.collection(COLLECTIONS.CHAT_TURNS).deleteMany({ $or: [{ viewer: userId }, { other: userId }] }),
      db.collection(COLLECTIONS.SHOWN_CARDS).deleteMany({ $or: [{ viewer: userId }, { candidate: userId }] }),
      db.collection(COLLECTIONS.BLOCKS).deleteMany({
        $or: [{ blockerUserId: userId }, { blockedUserId: userId }],
      }),
      db.collection(COLLECTIONS.TRUST_SCORES).deleteOne({ userId }),
      db.collection(COLLECTIONS.SCAM_RISKS).deleteOne({ userId }),
      db.collection(COLLECTIONS.VERIFICATION_TOKENS).deleteMany({ userId }),
      db.collection(COLLECTIONS.ANALYTICS_EVENTS).deleteMany({ userId }),
      db.collection(COLLECTIONS.DEVICES).deleteMany({ userId }),
      db.collection(COLLECTIONS.MEMBER_PHONES).deleteMany({ userId }),
      db.collection(COLLECTIONS.SIGN_INS).deleteMany({ userId }),
      db.collection(COLLECTIONS.LIVE_AVAILABILITY).deleteMany({ userId }),
      db.collection(COLLECTIONS.REMINDER_PLANS).deleteMany({ userId }),
      db.collection(COLLECTIONS.COMEBACKS).deleteMany({ userId }),
      db.collection(COLLECTIONS.DAILY_PICKS).deleteMany({ $or: [{ member: userId }, { other: userId }] }),
      db.collection(COLLECTIONS.DAILY_ACTIVITY).deleteMany({ userId }),
      db.collection(COLLECTIONS.STAFF_NOTES).deleteMany({ userId }),
      db.collection(COLLECTIONS.APPEALS).deleteMany({ userId }),
      db.collection(COLLECTIONS.VERIFICATION_CHALLENGES).deleteMany({ userId }),
      // The worker would otherwise keep adding delts every week.
      db.collection(COLLECTIONS.WALLETS).updateOne({ userId }, { $unset: { nextAllowanceAt: "" } }),
    ]);
  }

  async getStats(userId: ObjectId) {
    const count = (name: string, query: object) => this.db.collection(name).countDocuments(query);
    const [matches, likesReceived, conversations, calls, wallet] = await Promise.all([
      count(COLLECTIONS.MATCHES, { participants: userId, status: "active" }),
      count(COLLECTIONS.LIKES, { toUserId: userId }),
      count(COLLECTIONS.CONVERSATIONS, { participants: userId, status: "active" }),
      count(COLLECTIONS.LIVE_SESSIONS, { participants: userId, startedAt: { $gt: new Date(0) } }),
      this.db.collection(COLLECTIONS.WALLETS).findOne({ userId }),
    ]);
    return { matches, likesReceived, conversations, calls, delts: wallet?.balance ?? 0 };
  }
}
