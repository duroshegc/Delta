import { ObjectId, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Like } from "../types/matching";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type { AuditLog, KeptAccount, KeptMedia, ModerationCase, Report, StaffNote, TrustScore } from "../types/safety";
import { mustKeep } from "./evidence";
import { signInsOf } from "./sign-ins";
import { hashPassword } from "./password";
import { planOf } from "./plans";
import { byPerson, SafetyService } from "./safety-service";
import { samePhotoOwners, ScamRiskService } from "./scam-risk";
import { linksTo } from "./storage";
import { isVerification, VerificationService } from "./verification-service";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../utils/errors";

export type AdminRole =
  | "super_admin"
  | "admin"
  | "trust_safety_manager"
  | "moderator"
  | "support"
  | "finance"
  | "analyst";

export type ReportAction = "assign" | "escalate" | "resolve" | "dismiss" | "suspend_user" | "sent_to_ncmec";

export const MODERATOR_ROLES: AdminRole[] = [
  "super_admin",
  "admin",
  "trust_safety_manager",
  "moderator",
];

export class AdminService {
  constructor(private db: Db) {}

  /** Names to show instead of ids. */
  async namesOf(ids: Array<ObjectId | undefined>): Promise<Map<string, string>> {
    const known = ids.filter((id): id is ObjectId => !!id);
    const [users, profiles] = await Promise.all([
      this.db.collection(COLLECTIONS.USERS).find({ _id: { $in: known } }).toArray(),
      this.db.collection(COLLECTIONS.PROFILES).find({ userId: { $in: known } }).toArray(),
    ]);
    return new Map([
      ...users.map((user) => {
        const name = user.status === "deleted" ? "Deleted account" : user.name || user.email;
        return [user._id.toString(), name] as const;
      }),
      ...profiles.map((profile) => [profile.userId.toString(), profile.displayName] as const),
    ]);
  }

  /** Users with their profile, photos, trust score and wallet. */
  async describeUsers(users: any[]) {
    const ids = users.map((user) => user._id);
    const of = (name: string) =>
      this.db.collection(name).find({ userId: { $in: ids } }).toArray();
    const notes = await this.db
      .collection<StaffNote>(COLLECTIONS.STAFF_NOTES)
      .find({ userId: { $in: ids } })
      .sort({ createdAt: -1 })
      .toArray();
    const authors = await this.namesOf(notes.map((note) => note.authorId));
    const [profiles, scores, wallets, photos, reports] = await Promise.all([
      of(COLLECTIONS.PROFILES),
      of(COLLECTIONS.TRUST_SCORES),
      of(COLLECTIONS.WALLETS),
      this.db
        .collection<Media>(COLLECTIONS.MEDIA)
        .find({ userId: { $in: ids }, mediaType: "profile_image" })
        .toArray(),
      this.db
        .collection<Report>(COLLECTIONS.REPORTS)
        .find({ $or: [{ reporterUserId: { $in: ids } }, { reportedUserId: { $in: ids } }] })
        .toArray(),
    ]);
    const byUser = (docs: any[]) => new Map(docs.map((doc) => [doc.userId.toString(), doc]));
    const profileOf = byUser(profiles);
    const scoreOf = byUser(scores);
    const walletOf = byUser(wallets);

    return users.map((user) => {
      const id = user._id.toString();
      const profile = profileOf.get(id);
      const score = scoreOf.get(id);
      return {
        id,
        email: user.email,
        phone: user.phone,
        name: user.status === "deleted" ? "Deleted account" : profile?.displayName || user.name,
        role: user.role || "user",
        status: user.status,
        emailVerified: user.emailVerified,
        phoneVerified: user.phoneVerified,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        lastLoginAt: user.lastLoginAt,
        age: profile?.age,
        location: [profile?.city, profile?.country].filter(Boolean).join(", "),
        region: profile?.country,
        verificationStatus: profile?.verificationStatus,
        profile: profile && {
          bio: profile.bio,
          intent: profile.intent,
          interests: profile.interests,
          prompts: (profile.prompts ?? []).map((prompt: any) => ({
            prompt: prompt.question,
            answer: prompt.answer,
          })),
          media: photos.filter((photo) => photo.userId.toString() === id).map((photo) => photo.url),
        },
        trustScore: score?.score,
        riskLevel: score?.riskLevel,
        restrictions: score?.restrictions,
        wallet: serializeBalances(walletOf.get(id)),
        subscription: profile && planOf(profile)?.tier,
        notes: notes
          .filter((note) => note.userId.toString() === id)
          .map((note) => ({
            id: note._id.toString(),
            kind: note.kind,
            author: authors.get(note.authorId.toString()) || "",
            body: note.body,
            createdAt: note.createdAt,
          })),
        reportsFiled: reports
          .filter((report) => report.reporterUserId.toString() === id)
          .map((report) => report._id.toString()),
        reportsAgainst: reports
          .filter((report) => report.reportedUserId.toString() === id)
          .map((report) => report._id.toString()),
      };
    });
  }

  /** Reports with names and, for moderators, the end of the chat they are about. */
  async describeReports(reports: any[], withMessages: boolean) {
    const cases = await this.db
      .collection<ModerationCase>(COLLECTIONS.MODERATION_CASES)
      .find({ reportId: { $in: reports.map((report) => report._id) } })
      .toArray();
    const caseOf = new Map(cases.map((item) => [item.reportId.toString(), item]));
    const aboutThem = await this.db
      .collection<Report>(COLLECTIONS.REPORTS)
      .find({ reportedUserId: { $in: reports.map((report) => report.reportedUserId) } })
      .toArray();
    /** Other accounts on the reporter's phone that reported the same member. */
    const samePhone = (report: Report) => {
      const own = byPerson(aboutThem.filter((r) => r.reportedUserId.equals(report.reportedUserId)))
        .find((person) => person.some((r) => r._id.equals(report._id)));
      const others = (own ?? []).map((r) => r.reporterUserId)
        .filter((id) => !id.equals(report.reporterUserId));
      return [...new Set(others.map(String))];
    };
    const names = await this.namesOf([
      ...aboutThem.map((report) => report.reporterUserId),
      ...reports.flatMap((report) => [report.reporterUserId, report.reportedUserId]),
      ...cases.flatMap(staffOf),
    ]);
    const nameOf = (id?: ObjectId) => (id && names.get(id.toString())) || "";
    const reportedIds = reports.map((report) => report.reportedUserId);
    const [keptAccounts, keptMedia] = withMessages ? await Promise.all([
      this.db.collection<KeptAccount>(COLLECTIONS.KEPT_ACCOUNTS).find({ _id: { $in: reportedIds } }).toArray(),
      this.db.collection<KeptMedia>(COLLECTIONS.KEPT_MEDIA).find({ $or: [
        { userId: { $in: reportedIds } },
        { _id: { $in: reports.flatMap((report) => report.evidenceMediaIds ?? []) } },
      ] }).toArray(),
    ]) : [[], []];
    for (const { _id, name } of keptAccounts) if (name) names.set(String(_id), `${name} (deleted account)`);

    return Promise.all(
      reports.map(async (report: Report) => {
        const item = caseOf.get(report._id.toString());
        const conversationId = report.context?.conversationId;
        const chat = withMessages && conversationId
          ? await this.db
              .collection(COLLECTIONS.MESSAGES)
              .find({ conversationId })
              .sort({ createdAt: -1 })
              .limit(20)
              .toArray()
          : [];
        const comments = withMessages
          ? await this.commentFrom(report, keptAccounts.find((account) => account._id.equals(report.reportedUserId)))
          : [];
        // A comment can be the first message of their chat too.
        const messages: any[] = [
          ...chat, ...comments.filter(({ comment }) => !chat.some((message) => message.text === comment)),
        ];
        const sent = { _id: { $in: messages.flatMap((message) => message.mediaIds ?? []) } };
        const attached = (await Promise.all([COLLECTIONS.MEDIA, COLLECTIONS.KEPT_MEDIA]
          .map((name) => this.db.collection<Media>(name).find(sent).toArray()))).flat();
        const attachedTo = (message: any) =>
          attached.filter((item) => (message.mediaIds ?? []).some((id: ObjectId) => id.equals(item._id)));
        return {
          id: report._id.toString(),
          reporterUserId: report.reporterUserId.toString(),
          reportedUserId: report.reportedUserId.toString(),
          reporterName: nameOf(report.reporterUserId),
          reportedName: nameOf(report.reportedUserId),
          samePhone: samePhone(report).map((id) => names.get(id) || "A deleted account"),
          category: report.category,
          severity: report.severity,
          status: report.status,
          description: report.description,
          evidenceMediaIds: (report.evidenceMediaIds ?? []).map(String),
          assignedTo: nameOf(item?.assignedTo),
          context: {
            liveSessionId: report.context?.liveSessionId,
            conversationId: conversationId?.toString(),
            messages: messages.reverse().map((message) => ({
              author: nameOf(message.senderId),
              body: [
                message.text || "Sent a photo, video or voice message",
                message.deletedAt ? "(unsent later)" : "",
              ].filter(Boolean).join(" "),
              media: attachedTo(message).map((item) => ({
                url: linksTo(item).url,
                mediaType: item.mediaType,
              })),
              createdAt: message.createdAt,
            })),
          },
          ncmec: report.ncmec,
          // Only for what may go to NCMEC or the police
          signIns: withMessages && report.severity === "critical"
            ? (keptAccounts.find((account) => account._id.equals(report.reportedUserId))?.signIns
                ?? await signInsOf(this.db, report.reportedUserId)).slice(0, 20)
            : undefined,
          kept: withMessages && mustKeep(report)
            ? describeKept(report, keptAccounts, keptMedia) : undefined,
          timeline: historyOf(item, nameOf),
          createdAt: report.createdAt,
          updatedAt: report.updatedAt,
        };
      }),
    );
  }

  /** What the reported member wrote about a photo of the reporter. */
  private async commentFrom(report: Report, kept?: KeptAccount): Promise<any[]> {
    if (kept) {
      return kept.comments.filter((comment) => comment.toUserId.equals(report.reporterUserId)).map((comment) => ({
        senderId: kept._id, comment: comment.text, text: `About a photo: ${comment.text}`, createdAt: comment.createdAt,
      }));
    }
    const likes = await this.db.collection<Like>(COLLECTIONS.LIKES)
      .find({ fromUserId: report.reportedUserId, toUserId: report.reporterUserId, comment: { $exists: true } })
      .toArray();
    return likes.map((like) => ({
      senderId: like.fromUserId, comment: like.comment!.text, text: `About a photo: ${like.comment!.text}`, createdAt: like.createdAt,
    }));
  }

  async describeSessions(sessions: any[]) {
    const [names, reports] = await Promise.all([
      this.namesOf(sessions.flatMap((session) => session.participants)),
      this.db
        .collection(COLLECTIONS.REPORTS)
        .find({ "context.liveSessionId": { $in: sessions.map((session) => session.sessionId) } })
        .toArray(),
    ]);
    const reported = new Set(reports.map((report) => report.context?.liveSessionId));
    return sessions.map((session) => ({
      ...session,
      participantNames: session.participants.map((id: ObjectId) => names.get(id.toString()) || ""),
      reported: reported.has(session.sessionId),
    }));
  }

  async listCases(limit: number) {
    const cases = await this.db
      .collection<ModerationCase>(COLLECTIONS.MODERATION_CASES)
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    const names = await this.namesOf(cases.flatMap(staffOf));
    const nameOf = (id?: ObjectId) => (id && names.get(id.toString())) || "";
    return cases.map((item) => ({
      id: item._id.toString(),
      reportId: item.reportId.toString(),
      targetUserId: item.targetUserId.toString(),
      reporterUserId: item.reporterUserId.toString(),
      category: item.category,
      severity: item.severity,
      status: item.status,
      assignedTo: nameOf(item.assignedTo),
      history: historyOf(item, nameOf),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));
  }

  /** What waits for a decision, longest waiting first, then what was decided lately. */
  async listMedia(limit: number) {
    const media = this.db.collection<Media>(COLLECTIONS.MEDIA);
    const waiting = await media
      .find({ moderationStatus: { $in: ["pending", "flagged", "under_review"] } })
      .sort({ createdAt: 1 })
      .limit(limit)
      .toArray();
    const decided = await media
      .find({ moderationStatus: { $in: ["approved", "rejected"] } })
      .sort({ updatedAt: -1 })
      .limit(50)
      .toArray();
    const items = [...waiting, ...decided];
    const names = await this.namesOf(items.map((item) => item.userId));
    const photos = await media
      .find({
        userId: { $in: items.map((item) => item.userId) },
        mediaType: "profile_image",
        moderationStatus: { $ne: "rejected" },
      })
      .toArray();
    const verified = new Map(
      (
        await this.db.collection<Profile>(COLLECTIONS.PROFILES)
          .find({ userId: { $in: items.map((item) => item.userId) }, verificationStatus: "verified" })
          .toArray()
      ).map((profile) => [String(profile.userId), profile.verifiedPhotos?.map(String)]),
    );
    /** For someone verified, only what was checked says what they look like. */
    const comparable = (photo: Media) =>
      verified.get(String(photo.userId))?.includes(String(photo._id)) ?? true;
    const sameOwners = await samePhotoOwners(this.db, items.map((item) => item.userId));
    return items.map((item) => ({
      id: item._id.toString(),
      userId: item.userId.toString(),
      userName: names.get(item.userId.toString()) || "",
      steps: item.steps,
      /** Other accounts with this very photo */
      sameOn: (sameOwners.get(String(item.userId)) ?? [])
        .filter((owner) => owner.copyOf === item.url),
      verifiedMember: verified.has(String(item.userId)),
      mediaType: item.mediaType,
      status: item.moderationStatus,
      url: linksTo(item).url,
      thumbnail: linksTo(item).thumbnailUrl,
      note: item.moderationNotes,
      submittedAt: item.createdAt,
      /** To compare with: is this the same person? */
      otherPhotos: photos
        .filter((photo) => photo.userId.equals(item.userId) && !photo._id.equals(item._id) && comparable(photo))
        .map((photo) => photo.url),
    }));
  }

  async moderateMedia(input: {
    actorId: ObjectId;
    mediaId: ObjectId;
    status: Media["moderationStatus"];
    notes?: string;
    deleteFile: (fileId: string) => Promise<unknown>;
  }): Promise<Media> {
    const now = new Date();
    const verification = new VerificationService(this.db);
    const before = await this.db.collection<Media>(COLLECTIONS.MEDIA).findOne({ _id: input.mediaId });
    if (before && isVerification(before.mediaType) && input.status === "approved") {
      await verification.assertCanApprove(before.userId);
    }
    const media = await this.db.collection<Media>(COLLECTIONS.MEDIA).findOneAndUpdate(
      { _id: input.mediaId },
      {
        $set: {
          moderationStatus: input.status,
          moderationNotes: input.notes,
          moderatedAt: now,
          moderatedBy: input.actorId,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
    if (!media) throw new NotFoundError("Media");
    await this.createAuditLog({
      actorId: input.actorId,
      targetUserId: media.userId,
      action: `media.${input.status}`,
      resourceType: "media",
      resourceId: input.mediaId.toString(),
      metadata: { reason: input.notes },
    });
    if (
      isVerification(media.mediaType) &&
      (input.status === "approved" || input.status === "rejected")
    ) {
      await verification.decided(media as Media, input.status === "approved", input.deleteFile);
    }
    if (media.mediaType === "profile_image") {
      if (input.status === "approved") await verification.photoApproved(media as Media);
      else if (before?.moderationStatus === "approved") await verification.photoRemoved(media.userId);
    }
    return media as Media;
  }

  /** What a moderator made of someone who looked like a scammer. */
  async decideScam(input: {
    actorId: ObjectId;
    actorRole: string;
    userId: ObjectId;
    isScam: boolean;
    reason: string;
  }) {
    const { actorId, userId, isScam, reason } = input;
    if (isScam) {
      await this.updateUser({
        actorId, actorRole: input.actorRole, targetUserId: userId, status: "suspended", reason,
      });
    }
    await new ScamRiskService(this.db).decide({ userId, actorId, isScam });
    await this.createAuditLog({
      actorId,
      targetUserId: userId,
      action: isScam ? "moderation.scam.confirm" : "moderation.scam.clear",
      resourceType: "user",
      resourceId: userId.toString(),
      metadata: { reason },
    });
  }

  async listTrustScores(limit: number) {
    const scores = await this.db
      .collection<TrustScore>(COLLECTIONS.TRUST_SCORES)
      .find({})
      .sort({ score: 1 })
      .limit(limit)
      .toArray();
    const names = await this.namesOf(scores.map((item) => item.userId));
    return scores.map((item) => ({
      userId: item.userId.toString(),
      userName: names.get(item.userId.toString()) || "",
      score: item.score,
      riskLevel: item.riskLevel,
      restrictions: item.restrictions,
      factors: item.factors,
    }));
  }

  /** The wallets that moved last, each with its latest entries. */
  async listWallets(limit: number) {
    const wallets = await this.db
      .collection(COLLECTIONS.WALLETS)
      .find({})
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();
    const names = await this.namesOf(wallets.map((wallet) => wallet.userId));
    return Promise.all(
      wallets.map(async (wallet) => {
        const transactions = await this.db
          .collection(COLLECTIONS.WALLET_TRANSACTIONS)
          .find({ userId: wallet.userId })
          .sort({ createdAt: -1 })
          .limit(20)
          .toArray();
        return {
          userId: wallet.userId.toString(),
          userName: names.get(wallet.userId.toString()) || "",
          ...serializeBalances(wallet),
          transactions: transactions.map((entry) => ({
            id: entry._id.toString(),
            type: entry.type,
            amount: entry.amount,
            status: entry.status,
            createdAt: entry.createdAt,
          })),
        };
      }),
    );
  }

  async listAuditLogs(limit: number) {
    const logs = await this.db
      .collection<AuditLog>(COLLECTIONS.AUDIT_LOGS)
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    const names = await this.namesOf(logs.flatMap((log) => [log.actorId, log.targetUserId]));
    return logs.map((log) => ({
      id: log._id.toString(),
      actor: names.get(log.actorId.toString()) || log.actorId.toString(),
      target:
        (log.targetUserId && names.get(log.targetUserId.toString())) || log.resourceId || "",
      action: log.action,
      resourceType: log.resourceType,
      reason: String(log.metadata?.reason ?? ""),
      createdAt: log.createdAt,
    }));
  }

  async listAdmins() {
    return this.db
      .collection(COLLECTIONS.USERS)
      .find({ role: { $in: STAFF_ROLES } })
      .sort({ createdAt: 1 })
      .toArray();
  }

  async updateAdmin(input: {
    actorId: ObjectId;
    adminId: ObjectId;
    role?: AdminRole;
    status?: "active" | "suspended";
    reason: string;
  }) {
    // Also keeps at least one super admin around.
    if (input.actorId.equals(input.adminId)) {
      throw new ValidationError("You cannot change your own admin account");
    }
    const updated = await this.db.collection(COLLECTIONS.USERS).findOneAndUpdate(
      { _id: input.adminId, role: { $in: STAFF_ROLES } },
      {
        $set: {
          ...(input.role ? { role: input.role } : {}),
          ...(input.status ? { status: input.status } : {}),
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );
    if (!updated) throw new NotFoundError("Admin");
    await this.createAuditLog({
      actorId: input.actorId,
      targetUserId: input.adminId,
      action: "admin.account.update",
      resourceType: "admin",
      resourceId: input.adminId.toString(),
      metadata: { role: input.role, status: input.status, reason: input.reason },
    });
    return updated;
  }

  async actOnReport(input: {
    actorId: ObjectId;
    actorRole: string;
    reportId: ObjectId;
    action: ReportAction;
    reason: string;
    /** Of the CyberTipline report, for `sent_to_ncmec` */
    number?: string;
  }) {
    const reports = this.db.collection<Report>(COLLECTIONS.REPORTS);
    const report = await reports.findOne({ _id: input.reportId });
    if (!report) throw new NotFoundError("Report");

    if (input.action === "suspend_user") {
      await this.updateUser({
        actorId: input.actorId,
        actorRole: input.actorRole,
        targetUserId: report.reportedUserId,
        status: "suspended",
        reason: input.reason,
      });
    }

    const now = new Date();
    const closes = input.action !== "assign" && input.action !== "escalate";
    const toNcmec = input.action === "sent_to_ncmec";
    if (toNcmec && !input.number) throw new ValidationError("Enter the number of the CyberTipline report");
    const severity = input.action === "escalate" || toNcmec ? { severity: "critical" as const } : {};
    await reports.updateOne(
      { _id: report._id },
      {
        $set: {
          status: input.action === "dismiss" ? "dismissed" : closes ? "resolved" : "in_review",
          ...severity,
          ...(toNcmec ? { ncmec: { number: input.number!, at: now } } : {}),
          updatedAt: now,
        },
      },
    );
    const cases = this.db.collection<ModerationCase>(COLLECTIONS.MODERATION_CASES);
    const item = await cases.findOne({ reportId: report._id });
    if (item) {
      await cases.updateOne(
        { _id: item._id },
        {
          $set: {
            status: input.action === "dismiss" ? "closed" : closes ? "resolved" : "assigned",
            assignedTo: input.action === "assign" ? input.actorId : (item.assignedTo ?? input.actorId),
            ...severity,
            history: [
              ...(item.history ?? []),
              {
                action: input.action,
                actorId: input.actorId,
                reason: input.reason,
                createdAt: now,
              },
            ],
            updatedAt: now,
          },
        },
      );
    }
    await new SafetyService(this.db).recalculateTrustScore(report.reportedUserId);
    await this.createAuditLog({
      actorId: input.actorId,
      targetUserId: report.reportedUserId,
      action: `moderation.report.${input.action}`,
      resourceType: "report",
      resourceId: report._id.toString(),
      metadata: { reason: input.reason, ...(toNcmec ? { number: input.number } : {}) },
    });
    return (await reports.findOne({ _id: report._id }))!;
  }

  /**
   * After an approved appeal. Left standing, the reports it was closed for would
   * keep the member hidden. Whether someone is underage still has to be answered.
   */
  async dismissReportsBefore(input: {
    actorId: ObjectId;
    actorRole: string;
    userId: ObjectId;
    before: Date;
    reason: string;
  }) {
    const reports = await this.db
      .collection<Report>(COLLECTIONS.REPORTS)
      .find({
        reportedUserId: input.userId,
        createdAt: { $lte: input.before },
        status: { $ne: "dismissed" },
      })
      .toArray();
    for (const report of reports) {
      if (report.category === "underage" && report.status !== "resolved") continue;
      await this.actOnReport({
        actorId: input.actorId,
        actorRole: input.actorRole,
        reportId: report._id,
        action: "dismiss",
        reason: input.reason,
      });
    }
    await new ScamRiskService(this.db).overturned(input.userId);
  }

  /** Newest first. `q` is a part of the name, email or phone number, or a whole ID. */
  async listUsers(query: { q?: string; status?: string; limit: number }) {
    const filter: any = {};
    if (query.status) filter.status = query.status;
    const q = query.q?.trim();
    if (q) {
      const has = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      const named = await this.db
        .collection(COLLECTIONS.PROFILES)
        .find({ displayName: has }, { projection: { userId: 1 } })
        .limit(500)
        .toArray();
      filter.$or = [
        { email: has },
        { phone: has },
        { name: has },
        { _id: { $in: [...named.map((profile) => profile.userId), ...(ObjectId.isValid(q) ? [new ObjectId(q)] : [])] } },
      ];
    }
    return this.db.collection(COLLECTIONS.USERS).find(filter).sort({ createdAt: -1 }).limit(query.limit).toArray();
  }

  async listReports(query: { status?: string; severity?: string; limit: number }) {
    const filter: any = {};
    if (query.status) filter.status = query.status;
    if (query.severity) filter.severity = query.severity;
    return this.db.collection(COLLECTIONS.REPORTS).find(filter).sort({ createdAt: -1 }).limit(query.limit).toArray();
  }

  async listSessions(query: { status?: string; limit: number }) {
    const filter: any = {};
    if (query.status) filter.status = query.status;
    return this.db.collection(COLLECTIONS.LIVE_SESSIONS).find(filter).sort({ createdAt: -1 }).limit(query.limit).toArray();
  }

  async updateUser(input: {
    actorId: ObjectId;
    actorRole: string;
    targetUserId: ObjectId;
    status?: string;
    verificationStatus?: string;
    reason: string;
  }) {
    const target = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: input.targetUserId });
    if (!target || target.status === "deleted") throw new NotFoundError("User");
    if (STAFF_ROLES.includes(target.role) && input.actorRole !== "super_admin") {
      throw new AuthorizationError("Only a super admin can change a staff account");
    }
    const now = new Date();
    if (input.status) {
      await this.db.collection(COLLECTIONS.USERS).updateOne(
        { _id: input.targetUserId },
        { $set: { status: input.status, updatedAt: now } },
      );
    }
    if (input.status === "suspended" || input.status === "banned") {
      await new ScamRiskService(this.db).accountClosed(input.targetUserId);
    }
    if (input.verificationStatus) {
      await this.db.collection(COLLECTIONS.PROFILES).updateOne(
        { userId: input.targetUserId },
        { $set: { verificationStatus: input.verificationStatus, updatedAt: now } },
      );
      if (input.verificationStatus === "verified") {
        await new SafetyService(this.db).reporterVerified(input.targetUserId);
      }
    }
    await this.createAuditLog({
      actorId: input.actorId,
      targetUserId: input.targetUserId,
      action: "admin.user.update",
      resourceType: "user",
      resourceId: input.targetUserId.toString(),
      metadata: {
        status: input.status,
        verificationStatus: input.verificationStatus,
        reason: input.reason,
      },
    });
    return this.db.collection(COLLECTIONS.USERS).findOne({ _id: input.targetUserId });
  }

  async createAdminAccount(input: {
    actorId: ObjectId;
    email: string;
    password: string;
    name?: string;
    role: AdminRole;
    reason: string;
  }) {
    const email = input.email.toLowerCase();
    const existing = await this.db.collection(COLLECTIONS.USERS).findOne({ email });
    if (existing) {
      throw new ConflictError("Email already registered");
    }

    const now = new Date();
    const userId = new ObjectId();
    const passwordHash = await hashPassword(input.password);

    const user = {
      _id: userId,
      email,
      name: input.name,
      passwordHash,
      emailVerified: true,
      phoneVerified: false,
      status: "active",
      role: input.role,
      accountType: "admin",
      createdAt: now,
      updatedAt: now,
    };

    await this.db.collection(COLLECTIONS.USERS).insertOne(user);
    await this.createAuditLog({
      actorId: input.actorId,
      targetUserId: userId,
      action: "admin.account.create",
      resourceType: "admin",
      resourceId: userId.toString(),
      metadata: {
        email,
        role: input.role,
        reason: input.reason,
      },
    });

    return user;
  }

  async createAuditLog(input: Omit<AuditLog, "_id" | "createdAt">) {
    const result = await this.db.collection(COLLECTIONS.AUDIT_LOGS).insertOne({
      ...input,
      createdAt: new Date(),
    } as AuditLog);
    return this.db.collection(COLLECTIONS.AUDIT_LOGS).findOne({ _id: result.insertedId });
  }
}

const STAFF_ROLES: AdminRole[] = [...MODERATOR_ROLES, "support", "finance", "analyst"];

const staffOf = (item: ModerationCase) => [
  item.assignedTo,
  ...(item.history ?? []).map((entry) => entry.actorId),
];

/** What was put away when someone deleted it. Only for moderators. */
function describeKept(report: Report, accounts: KeptAccount[], media: KeptMedia[]) {
  const account = accounts.find((item) => item._id.equals(report.reportedUserId));
  const attached = new Set((report.evidenceMediaIds ?? []).map(String));
  const files = media.filter((item) => item.userId.equals(report.reportedUserId) || attached.has(String(item._id)));
  if (!account && !files.length) return undefined;
  return {
    account: account && {
      name: account.name, email: account.email, phone: account.phone, dateOfBirth: account.dateOfBirth,
      gender: account.gender, place: [account.city, account.country].filter(Boolean).join(", "),
      bio: account.bio, prompts: account.prompts, joinedAt: account.joinedAt, deletedAt: account.deletedAt,
    },
    media: files.map((item) => ({ url: linksTo(item).url, mediaType: item.mediaType, keptAt: item.keptAt })),
  };
}

const historyOf = (item: ModerationCase | undefined, nameOf: (id?: ObjectId) => string) =>
  (item?.history ?? [])
    .map((entry) => ({
      action: entry.action,
      actor: nameOf(entry.actorId),
      reason: entry.reason,
      createdAt: entry.createdAt,
    }))
    .reverse();

const serializeBalances = (wallet: any) =>
  wallet && {
    balance: wallet.balance,
    paidBalance: wallet.paidBalance,
    bonusBalance: wallet.bonusBalance,
    reservedBalance: wallet.reservedBalance,
    lifetimePurchased: wallet.lifetimePurchased,
    lifetimeSpent: wallet.lifetimeSpent,
  };
