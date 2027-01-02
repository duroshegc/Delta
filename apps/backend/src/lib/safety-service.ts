import { ObjectId, type Collection, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Conversation, Message } from "../types/chat";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type {
  Block,
  MemberPhone,
  ModerationCase,
  Report,
  ReportCategory,
  ReportSeverity,
  TrustScore,
} from "../types/safety";
import { dropPlans } from "./drop-plans";
import { KnownPeopleService } from "./known-people";
import { isProfileComplete } from "./profile-service";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../utils/errors";

const SEVERITY_BY_CATEGORY: Record<ReportCategory, ReportSeverity> = {
  harassment: "medium",
  spam: "low",
  fake_profile: "medium",
  inappropriate_content: "medium",
  scam: "high",
  underage: "critical",
  other: "low",
};

/** An account made to report someone is younger than this. */
const ESTABLISHED_MS = 7 * 24 * 60 * 60 * 1000;

/** Reports by the same person: from one account, or from accounts that share a phone. */
export function byPerson(reports: Report[]): Report[][] {
  let people: { keys: Set<string>; reports: Report[] }[] = [];
  for (const report of reports) {
    const keys = [String(report.reporterUserId), ...(report.reporterPhones ?? [])];
    const same = people.filter((person) => keys.some((key) => person.keys.has(key)));
    people = people.filter((person) => !same.includes(person));
    people.push({
      keys: new Set([...keys, ...same.flatMap((person) => [...person.keys])]),
      reports: [...same.flatMap((person) => person.reports), report],
    });
  }
  return people.map((person) => person.reports);
}

const countReporters = (reports: Report[]) => byPerson(reports).length;

export class SafetyService {
  private reports: Collection<Report>;
  private blocks: Collection<Block>;
  private cases: Collection<ModerationCase>;
  private trustScores: Collection<TrustScore>;
  private profiles: Collection<Profile>;
  private phones: Collection<MemberPhone>;

  constructor(private db: Db) {
    this.reports = db.collection<Report>(COLLECTIONS.REPORTS);
    this.blocks = db.collection<Block>(COLLECTIONS.BLOCKS);
    this.cases = db.collection<ModerationCase>(COLLECTIONS.MODERATION_CASES);
    this.trustScores = db.collection<TrustScore>(COLLECTIONS.TRUST_SCORES);
    this.profiles = db.collection<Profile>(COLLECTIONS.PROFILES);
    this.phones = db.collection<MemberPhone>(COLLECTIONS.MEMBER_PHONES);
  }

  async submitReport(input: {
    reporterUserId: ObjectId;
    reportedUserId: ObjectId;
    category: ReportCategory;
    description: string;
    evidenceMediaIds: ObjectId[];
    context?: Report["context"];
  }): Promise<{ report: Report; case: ModerationCase; trustScore: TrustScore }> {
    if (input.reporterUserId.equals(input.reportedUserId)) {
      throw new ValidationError("You cannot report yourself");
    }

    const target = await this.profiles.findOne({ userId: input.reportedUserId });
    if (!target) {
      throw new NotFoundError("Reported user profile");
    }

    const now = new Date();
    const severity = SEVERITY_BY_CATEGORY[input.category];
    const context = { ...input.context };
    // From a profile or a call the app does not say so, but a chat of the two belongs to it.
    if (!context.conversationId) {
      const chat = await this.db.collection<Conversation>(COLLECTIONS.CONVERSATIONS)
        .findOne({ participants: { $all: [input.reporterUserId, input.reportedUserId] } });
      if (chat) context.conversationId = chat._id;
    }
    const [reporterEstablished, phones] = await Promise.all([
      this.isEstablished(input.reporterUserId, now),
      this.phones.find({ userId: input.reporterUserId }).toArray(),
    ]);
    const reportResult = await this.reports.insertOne({
      reporterUserId: input.reporterUserId,
      reportedUserId: input.reportedUserId,
      category: input.category,
      severity,
      status: "open",
      description: input.description,
      evidenceMediaIds: input.evidenceMediaIds,
      reporterEstablished,
      reporterPhones: phones.map((phone) => phone.phoneId),
      context,
      createdAt: now,
      updatedAt: now,
    } as Report);
    const report = (await this.reports.findOne({ _id: reportResult.insertedId }))!;
    const caseResult = await this.cases.insertOne({
      reportId: report._id,
      targetUserId: input.reportedUserId,
      reporterUserId: input.reporterUserId,
      category: input.category,
      severity,
      status: "open",
      createdAt: now,
      updatedAt: now,
    } as ModerationCase);
    const moderationCase = (await this.cases.findOne({ _id: caseResult.insertedId }))!;
    await dropPlans(this.db, input.reporterUserId, input.reportedUserId);
    const trustScore = await this.recalculateTrustScore(input.reportedUserId);
    if (context.conversationId) {
      await this.reviewChatMedia(context.conversationId, input.reportedUserId, now);
    }

    return { report, case: moderationCase, trustScore };
  }

  /** What was sent in a chat is private until someone in it reports it. */
  private async reviewChatMedia(conversationId: ObjectId, senderId: ObjectId, now: Date) {
    const messages = await this.db
      .collection<Message>(COLLECTIONS.MESSAGES)
      .find({ conversationId, senderId })
      .toArray();
    const mediaIds = messages.flatMap((message) => message.mediaIds ?? []);
    if (!mediaIds.length) return;
    // Not what a moderator looked at before.
    await this.db.collection<Media>(COLLECTIONS.MEDIA).updateMany(
      { _id: { $in: mediaIds }, moderationStatus: "approved", moderatedAt: { $exists: false } },
      { $set: { moderationStatus: "under_review", updatedAt: now } },
    );
  }

  async blockUser(input: {
    blockerUserId: ObjectId;
    blockedUserId: ObjectId;
    reason?: string;
  }): Promise<Block> {
    if (input.blockerUserId.equals(input.blockedUserId)) {
      throw new ValidationError("You cannot block yourself");
    }

    const existing = await this.blocks.findOne({
      blockerUserId: input.blockerUserId,
      blockedUserId: input.blockedUserId,
    });
    if (existing) {
      return existing;
    }

    const now = new Date();
    const result = await this.blocks.insertOne({
      blockerUserId: input.blockerUserId,
      blockedUserId: input.blockedUserId,
      reason: input.reason,
      createdAt: now,
      updatedAt: now,
    } as Block);
    await dropPlans(this.db, input.blockerUserId, input.blockedUserId);
    await this.recalculateTrustScore(input.blockedUserId);

    return (await this.blocks.findOne({ _id: result.insertedId }))!;
  }

  async listBlockedUsers(blockerUserId: ObjectId): Promise<Block[]> {
    return this.blocks
      .find({ blockerUserId })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
  }

  async unblockUser(input: {
    blockerUserId: ObjectId;
    blockedUserId: ObjectId;
  }): Promise<{ deleted: boolean }> {
    const result = await this.blocks.deleteOne({
      blockerUserId: input.blockerUserId,
      blockedUserId: input.blockedUserId,
    });

    if (result.deletedCount) await this.recalculateTrustScore(input.blockedUserId);

    return { deleted: result.deletedCount > 0 };
  }

  /**
   * Whether one of them blocked or reported the other, maybe since the deck was
   * served or the phone rang. Never say so: it tells someone they were reported.
   */
  async areKeptApart(userA: ObjectId, userB: ObjectId): Promise<boolean> {
    const [known, blocked, reported] = await Promise.all([
      new KnownPeopleService(this.db).areKnown(userA, userB),
      this.blocks.findOne({ $or: [
        { blockerUserId: userA, blockedUserId: userB },
        { blockerUserId: userB, blockedUserId: userA },
      ] }, { projection: { _id: 1 } }),
      this.reports.findOne({ $or: [
        { reporterUserId: userA, reportedUserId: userB },
        { reporterUserId: userB, reportedUserId: userA },
      ] }, { projection: { _id: 1 } }),
    ]);
    return Boolean(known || blocked || reported);
  }

  async assertCanMatch(userA: ObjectId, userB: ObjectId): Promise<void> {
    const [scoreA, scoreB] = await Promise.all([
      this.getTrustScore(userA),
      this.getTrustScore(userB),
    ]);
    if (!scoreA.restrictions.canLike || !scoreB.restrictions.canLike) {
      throw new AuthorizationError("Matching is restricted for this interaction");
    }
  }

  async assertCanMessage(userId: ObjectId): Promise<void> {
    const trustScore = await this.getTrustScore(userId);
    if (!trustScore.restrictions.canMessage) {
      throw new AuthorizationError(
        "You cannot send messages while our team looks into reports about you",
      );
    }
  }

  async assertCanLiveMatch(userId: ObjectId): Promise<void> {
    const trustScore = await this.getTrustScore(userId);
    if (!trustScore.restrictions.canLiveMatch) {
      throw new AuthorizationError("Live matching is restricted for this account");
    }
  }

  /** Keep a reported pair apart in both discovery and live calls, in either direction. */
  async pairingExclusions(userId: ObjectId): Promise<ObjectId[]> {
    const [known, blocked, reports] = await Promise.all([
      new KnownPeopleService(this.db).of(userId),
      this.getBlockedUserIds(userId),
      this.reports.find({ $or: [{ reporterUserId: userId }, { reportedUserId: userId }] })
        .project<Pick<Report, "reporterUserId" | "reportedUserId">>({ reporterUserId: 1, reportedUserId: 1 })
        .toArray(),
    ]);
    const excluded = new Map([...known, ...blocked].map((id) => [String(id), id]));
    for (const { reporterUserId, reportedUserId } of reports) {
      const other = reporterUserId.equals(userId) ? reportedUserId : reporterUserId;
      excluded.set(String(other), other);
    }
    return [...excluded.values()];
  }

  async getBlockedUserIds(userId: ObjectId): Promise<ObjectId[]> {
    const blocks = await this.blocks
      .find({ $or: [{ blockerUserId: userId }, { blockedUserId: userId }] } as any)
      .toArray();
    const blockedIds = new Map<string, ObjectId>();
    for (const block of blocks) {
      const other = block.blockerUserId.equals(userId)
        ? block.blockedUserId
        : block.blockerUserId;
      blockedIds.set(other.toString(), other);
    }
    return Array.from(blockedIds.values());
  }

  /** What members choose themselves. It cannot undo a restriction. */
  async setVisibility(
    userId: ObjectId,
    visibility: "active" | "paused" | "hidden",
  ): Promise<Profile["visibility"]> {
    const updated = await this.profiles.findOneAndUpdate(
      { userId, visibility: { $ne: "restricted" } },
      { $set: { visibility, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (updated) return updated.visibility;
    if (!(await this.profiles.findOne({ userId }))) throw new NotFoundError("Profile");
    throw new AuthorizationError("Your profile is hidden while our team looks into reports about it");
  }

  /** Once someone is verified, what they reported before counts too. */
  async reporterVerified(userId: ObjectId): Promise<void> {
    const waiting = { reporterUserId: userId, reporterEstablished: false };
    const reports = await this.reports.find(waiting).toArray();
    if (!reports.length) return;
    await this.reports.updateMany(waiting, { $set: { reporterEstablished: true } });
    await this.recalculateReported(reports);
  }

  /** Called whenever someone signs in or their session is renewed. */
  async signedInOn(userId: ObjectId, phoneId: string): Promise<void> {
    const now = new Date();
    if (!(await this.phones.findOne({ userId, phoneId }))) {
      // Reports first: if this stops halfway, the next renewal does it again.
      const reports = await this.reports.find({ reporterUserId: userId }).toArray();
      if (reports.length) {
        await this.reports.updateMany(
          { reporterUserId: userId }, { $addToSet: { reporterPhones: phoneId } });
        await this.recalculateReported(reports);
      }
    }
    await this.phones.updateOne(
      { userId, phoneId },
      { $set: { lastSeenAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true },
    );
  }

  private async recalculateReported(reports: Report[]): Promise<void> {
    const reported = new Map(reports.map((r) => [String(r.reportedUserId), r.reportedUserId]));
    for (const id of reported.values()) await this.recalculateTrustScore(id);
  }

  private async isEstablished(userId: ObjectId, at: Date): Promise<boolean> {
    const [user, profile] = await Promise.all([
      this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId }),
      this.profiles.findOne({ userId }),
    ]);
    return (
      profile?.verificationStatus === "verified" ||
      (!!user?.createdAt && at.getTime() - user.createdAt.getTime() >= ESTABLISHED_MS)
    );
  }

  /** Applies the rules of today to whoever was reported or restricted before. */
  async recalculateAll(): Promise<number> {
    const unmarked = await this.reports.find({ reporterEstablished: { $exists: false } }).toArray();
    for (const report of unmarked) {
      const reporterEstablished = await this.isEstablished(report.reporterUserId, report.createdAt);
      await this.reports.updateOne({ _id: report._id }, { $set: { reporterEstablished } });
    }
    const [reports, restricted] = await Promise.all([
      this.reports.find({}).project<Report>({ reportedUserId: 1 }).toArray(),
      this.profiles.find({ visibility: "restricted" }).project<Profile>({ userId: 1 }).toArray(),
    ]);
    const ids = new Map(
      [...reports.map((report) => report.reportedUserId), ...restricted.map((p) => p.userId)]
        .map((id) => [String(id), id]),
    );
    for (const id of ids.values()) await this.recalculateTrustScore(id);
    return ids.size;
  }

  async getTrustScore(userId: ObjectId): Promise<TrustScore> {
    return (await this.trustScores.findOne({ userId })) || this.recalculateTrustScore(userId);
  }

  async recalculateTrustScore(userId: ObjectId): Promise<TrustScore> {
    const [reports, blocks, profile] = await Promise.all([
      this.reports.find({ reportedUserId: userId }).toArray(),
      this.blocks.find({ blockedUserId: userId }).toArray(),
      this.profiles.findOne({ userId }),
    ]);
    // One voice per person, however often they report or from how many accounts, and none for a dismissed report.
    const standing = reports.filter((report) => report.status !== "dismissed");
    const isSevere = (report: Report) => ["high", "critical"].includes(report.severity);
    // Anyone can make a second account, so a new one only alerts the moderators,
    // unless someone may be underage or a moderator agreed.
    const counted = standing.filter(
      (report) =>
        report.reporterEstablished !== false ||
        report.severity === "critical" ||
        report.status === "resolved",
    );
    const reporters = countReporters(counted);
    const severe = counted.filter(isSevere);
    const highSeverityReports = countReporters(severe);
    // One person's word is not enough to take anything away, unless someone may
    // be underage or a moderator agreed. Escalating makes a report critical.
    const holds =
      highSeverityReports >= 2 ||
      severe.some((report) => report.severity === "critical" || report.status === "resolved");
    const verificationPoints = profile?.verificationStatus === "verified" ? 20 : 0;
    const reportPenalty = Math.min(75, reporters * 8 + (holds ? highSeverityReports * 52 : 0));
    const blockPenalty = Math.min(20, blocks.length * 5);
    const score = Math.max(0, Math.min(100, 80 + verificationPoints - reportPenalty - blockPenalty));
    const riskLevel =
      score < 30 ? "critical" : score < 50 ? "high" : score < 70 ? "medium" : "low";
    const now = new Date();
    const restrictions = {
      canLiveMatch: score >= 50,
      canMessage: score >= 40,
      canLike: score >= 40,
      requiresReview: score < 70 || standing.some(isSevere),
    };

    const result = await this.trustScores.findOneAndUpdate(
      { userId },
      {
        $set: {
          userId,
          score,
          riskLevel,
          restrictions,
          factors: {
            verificationStatus: verificationPoints,
            reportCount: reporters,
            highSeverityReports,
            blockCount: blocks.length,
            accountAge: 0,
          },
          lastCalculatedAt: now,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true, returnDocument: "after" },
    );

    if (profile && riskLevel === "critical" && profile.visibility !== "restricted") {
      await this.profiles.updateOne(
        { userId, visibility: profile.visibility },
        {
          $set: {
            visibility: "restricted", visibilityBefore: profile.visibility, updatedAt: now,
          },
        },
      );
    } else if (profile?.visibility === "restricted" && riskLevel !== "critical") {
      const before = profile.visibilityBefore ?? (isProfileComplete(profile) ? "active" : "hidden");
      await this.profiles.updateOne(
        { userId, visibility: "restricted" },
        { $set: { visibility: before, updatedAt: now }, $unset: { visibilityBefore: "" } },
      );
    }

    return result!;
  }
}

// Made with Bob
