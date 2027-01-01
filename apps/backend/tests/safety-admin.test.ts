import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { addOldMember } from "./helpers/old-member.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { WalletService } from "../src/lib/wallet-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { AuthorizationError, NotFoundError } from "../src/utils/errors.ts";

describe("safety and admin", () => {
  it("finds members by name, email, phone or ID", async () => {
    const db = new InMemoryDb();
    const admin = new AdminService(db as any);
    const [ann, ben] = [new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.USERS).insertOne({
      _id: ann, email: "a+test@example.com", phone: "+15550100", status: "active", createdAt: new Date() });
    await db.collection(COLLECTIONS.USERS).insertOne({
      _id: ben, email: "ben@example.com", phone: "+15550199", status: "banned", createdAt: new Date() });
    await db.collection(COLLECTIONS.PROFILES).insertOne({ userId: ann, displayName: "Anneliese" });
    const find = async (q: string, status?: string) =>
      (await admin.listUsers({ q, status, limit: 10 })).map((user) => String(user._id));

    assert.deepEqual(await find("annel"), [String(ann)]);
    assert.deepEqual(await find("a+test"), [String(ann)]);
    assert.deepEqual(await find("+15550199"), [String(ben)]);
    assert.deepEqual(await find(String(ben)), [String(ben)]);
    assert.deepEqual(await find(".*"), []);
    assert.deepEqual(await find("example.com", "banned"), [String(ben)]);
  });

  it("creates reports, moderation cases, and trust score restrictions", async () => {
    const { db, users } = await seedSafetyDb();
    const service = new SafetyService(db as any);

    const result = await service.submitReport({
      reporterUserId: users.alice,
      reportedUserId: users.bob,
      category: "underage",
      description: "Profile appears to be underage",
      evidenceMediaIds: [],
    });

    assert.equal(result.report.severity, "critical");
    assert.equal(result.case.status, "open");
    assert.equal(result.trustScore.riskLevel, "high");
    assert.equal(result.trustScore.restrictions.canLiveMatch, false);
    assert.equal(await db.collection(COLLECTIONS.REPORTS).countDocuments(), 1);
    assert.equal(await db.collection(COLLECTIONS.MODERATION_CASES).countDocuments(), 1);

    await assert.rejects(
      () =>
        new LiveMatchService(db as any).search({
          userId: users.bob,
          interests: ["music"],
          idempotencyKey: "blocked-live-search",
        }),
      AuthorizationError,
    );
  });

  it("takes nothing away on one person's word, and gives it back when reports are dismissed", async () => {
    const { db, users } = await seedSafetyDb();
    const safety = new SafetyService(db as any);
    const admin = new AdminService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const visibility = async () => (await profiles.findOne({ userId: users.bob }))?.visibility;
    await profiles.updateOne(
      { userId: users.bob }, { $set: { verificationStatus: "none", visibility: "paused" } });
    const report = (reporterUserId: ObjectId, category: "scam" | "underage" = "scam") =>
      safety.submitReport({
        reporterUserId, reportedUserId: users.bob, category, description: "Report", evidenceMediaIds: [],
      });
    const act = (reportId: ObjectId, action: "dismiss" | "resolve" | "escalate") =>
      admin.actOnReport({
        actorId: users.admin, actorRole: "moderator", reportId, action, reason: "Looked into it",
      });

    const first = await report(users.alice);
    const again = await report(users.alice);
    assert.equal(again.trustScore.factors.reportCount, 1);
    assert.equal(again.trustScore.restrictions.canLike, true);
    assert.equal(again.trustScore.restrictions.canLiveMatch, true);
    assert.equal(again.trustScore.restrictions.requiresReview, true);
    assert.equal(await visibility(), "paused");

    // A second person says the same.
    const second = await report(await addOldMember(db));
    assert.equal(second.trustScore.restrictions.canLike, false);
    assert.equal(await visibility(), "restricted");
    await assert.rejects(() => safety.setVisibility(users.bob, "active"), AuthorizationError);
    assert.equal(await visibility(), "restricted");

    // Dismissed: back to how the member had it.
    await act(second.report._id, "dismiss");
    assert.equal(await visibility(), "paused");
    assert.equal(await safety.setVisibility(users.bob, "active"), "active");

    // A moderator agrees with a single report.
    await act(first.report._id, "resolve");
    assert.equal(await visibility(), "restricted");
    await act(first.report._id, "dismiss");
    await act(again.report._id, "escalate");
    assert.equal(await visibility(), "restricted");
    await act(again.report._id, "dismiss");
    assert.equal((await safety.getTrustScore(users.bob)).score, 80);

    // Possibly a child: at once.
    const underage = await report(users.alice, "underage");
    assert.equal(await visibility(), "restricted");
    await act(underage.report._id, "dismiss");
    assert.equal(await visibility(), "active");
  });

  it("lets no one limit someone with accounts made for it", async () => {
    const { db, users } = await seedSafetyDb();
    const safety = new SafetyService(db as any);
    const admin = new AdminService(db as any);
    const report = async (reporterUserId: ObjectId, category: "scam" | "underage" = "scam") =>
      (await safety.submitReport({
        reporterUserId, reportedUserId: users.bob, category, description: "Report", evidenceMediaIds: [],
      })).trustScore;
    const score = () => safety.getTrustScore(users.bob);

    await report(users.alice);
    const fresh: ObjectId[] = [];
    for (let i = 0; i < 10; i++) {
      const _id = await addOldMember(db, 6);
      fresh.push(_id);
      await report(_id);
    }
    assert.equal((await score()).factors.reportCount, 1);
    assert.equal((await score()).restrictions.canMessage, true);
    assert.equal((await score()).restrictions.canLiveMatch, true);
    assert.equal((await score()).restrictions.requiresReview, true);
    assert.equal((await admin.listReports({ status: "open", limit: 20 })).length, 11);

    // Once a moderator has seen who it is, their report counts.
    await db.collection(COLLECTIONS.PROFILES).insertOne({ ...createProfile(fresh[0]!, "New"), verificationStatus: "none" });
    await admin.updateUser({
      actorId: users.admin, actorRole: "admin", targetUserId: fresh[0]!,
      verificationStatus: "verified", reason: "Checked",
    });
    assert.equal((await score()).factors.reportCount, 2);
    assert.equal((await score()).restrictions.canMessage, false);

    // Reports from before this rule are judged by the age they had then.
    const reports = db.collection(COLLECTIONS.REPORTS);
    await reports.updateMany({}, { $unset: { reporterEstablished: "" } });
    await safety.recalculateAll();
    assert.equal((await score()).factors.reportCount, 2);

    // Possibly a child: anyone counts.
    await reports.deleteMany({});
    assert.equal((await report(fresh[1]!, "underage")).restrictions.canLiveMatch, false);
  });

  it("counts accounts that share a phone as one person", async () => {
    const { db, users } = await seedSafetyDb();
    const safety = new SafetyService(db as any);
    const report = async (reporterUserId: ObjectId) =>
      (await safety.submitReport({
        reporterUserId, reportedUserId: users.bob, category: "scam", description: "Report", evidenceMediaIds: [],
      })).trustScore;
    const score = () => safety.getTrustScore(users.bob);
    const [one, two, three, stranger] = [
      await addOldMember(db), await addOldMember(db), await addOldMember(db), await addOldMember(db)];

    await safety.signedInOn(one, "phone-a");
    await safety.signedInOn(two, "phone-a");
    await safety.signedInOn(two, "phone-b");
    await report(one);
    assert.equal((await report(two)).factors.reportCount, 1);
    assert.equal((await score()).restrictions.canMessage, true);

    // Found out only after both had reported: given back.
    assert.equal((await report(three)).restrictions.canMessage, false);
    await safety.signedInOn(three, "phone-b");
    assert.equal((await score()).factors.reportCount, 1);
    assert.equal((await score()).restrictions.canMessage, true);

    // Deleting an account does not make them two people again.
    await new AccountService(db as any).erase(two, async () => undefined);
    assert.equal(await db.collection(COLLECTIONS.MEMBER_PHONES).countDocuments({ userId: two }), 0);
    await safety.recalculateAll();
    assert.equal((await score()).factors.reportCount, 1);

    await safety.signedInOn(stranger, "phone-c");
    assert.equal((await report(stranger)).restrictions.canMessage, false);

    const all = await db.collection(COLLECTIONS.REPORTS).find({}).toArray();
    const described = await new AdminService(db as any).describeReports(all, false);
    assert.deepEqual(described.map((item) => item.samePhone.length), [2, 2, 2, 0]);
  });

  it("gives people back what an old rule took", async () => {
    const { db, users } = await seedSafetyDb();
    const safety = new SafetyService(db as any);
    await safety.submitReport({
      reporterUserId: users.alice, reportedUserId: users.bob, category: "scam",
      description: "Report", evidenceMediaIds: [],
    });
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne(
      { userId: users.bob }, { $set: { visibility: "restricted", visibilityBefore: "active" } });
    assert.equal(await safety.recalculateAll(), 1);
    assert.equal((await profiles.findOne({ userId: users.bob }))?.visibility, "active");
  });

  it("blocks users and prevents matching interactions", async () => {
    const { db, users } = await seedSafetyDb();
    await new SafetyService(db as any).blockUser({
      blockerUserId: users.alice,
      blockedUserId: users.bob,
      reason: "No contact",
    });

    await assert.rejects(
      () => new MatchingService(db as any).sendLike(users.bob, users.alice, "like"),
      NotFoundError,
    );

    const blockedIds = await new SafetyService(db as any).getBlockedUserIds(users.alice);
    assert.deepEqual(blockedIds.map((id) => id.toString()), [users.bob.toString()]);
  });

  it("admin lists queues, updates users, creates audit logs, and returns analytics", async () => {
    const { db, users } = await seedSafetyDb();
    const safety = new SafetyService(db as any);
    await safety.submitReport({
      reporterUserId: users.alice,
      reportedUserId: users.bob,
      category: "spam",
      description: "Spam profile",
      evidenceMediaIds: [],
    });

    const admin = new AdminService(db as any);
    const reports = await admin.listReports({ status: "open", limit: 10 });
    assert.equal(reports.length, 1);

    const updated = await admin.updateUser({
      actorId: users.admin,
      actorRole: "admin",
      targetUserId: users.bob,
      status: "suspended",
      verificationStatus: "rejected",
      reason: "Safety review",
    });
    assert.equal(updated?.status, "suspended");
    assert.equal(await db.collection(COLLECTIONS.AUDIT_LOGS).countDocuments(), 1);

    const analytics = await new InsightsService(db as any).getAnalytics();
    assert.equal(analytics.growth.users, 3);
    assert.equal(analytics.safety.reports, 1);
    assert.equal(analytics.safety.openReports, 1);
  });

  it("works through a report and shows who did what", async () => {
    const { db, users } = await seedSafetyDb();
    const { report } = await new SafetyService(db as any).submitReport({
      reporterUserId: users.alice,
      reportedUserId: users.bob,
      category: "spam",
      description: "Spam profile",
      evidenceMediaIds: [],
    });
    const admin = new AdminService(db as any);
    const act = (action: "assign" | "suspend_user") =>
      admin.actOnReport({
        actorId: users.admin,
        actorRole: "moderator",
        reportId: report._id,
        action,
        reason: "Looked into it",
      });

    assert.equal((await act("assign")).status, "in_review");
    const [described] = await admin.describeReports([await act("suspend_user")], true);
    assert.equal(described?.status, "resolved");
    assert.equal(described?.reportedName, "Bob");
    assert.equal(described?.assignedTo, "admin@example.com");
    assert.deepEqual(described?.timeline.map((entry) => entry.action), ["suspend_user", "assign"]);
    assert.equal((await admin.listCases(10))[0]?.status, "resolved");
    const bob = await db.collection(COLLECTIONS.USERS).findOne({ _id: users.bob });
    assert.equal(bob?.status, "suspended");
    assert.equal((await admin.listAuditLogs(10))[0]?.reason, "Looked into it");
  });

  it("queues new photos and shows decisions", async () => {
    const { db, users } = await seedSafetyDb();
    const mediaId = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id: mediaId,
      userId: users.bob,
      mediaType: "profile_image",
      url: "https://img/bob.jpg",
      moderationStatus: "pending",
      createdAt: new Date(),
    });
    const admin = new AdminService(db as any);
    assert.equal((await admin.listMedia(10))[0]?.userName, "Bob");
    await admin.moderateMedia({ actorId: users.admin, mediaId, status: "approved", deleteFile: async () => {} });
    assert.equal((await admin.listMedia(10))[0]?.status, "approved");
  });

  it("protects staff accounts", async () => {
    const { db, users } = await seedSafetyDb();
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: users.admin }, { $set: { role: "admin" } });
    const admin = new AdminService(db as any);
    const ban = (actorRole: string) =>
      admin.updateUser({
        actorId: users.alice,
        actorRole,
        targetUserId: users.admin,
        status: "banned",
        reason: "Test",
      });
    await assert.rejects(ban("moderator"), AuthorizationError);
    assert.equal((await ban("super_admin"))?.status, "banned");
    await assert.rejects(
      admin.updateAdmin({ actorId: users.admin, adminId: users.admin, role: "analyst", reason: "Test" }),
      /your own/,
    );
  });
});

async function seedSafetyDb() {
  const db = new InMemoryDb();
  const users = {
    alice: new ObjectId(),
    bob: new ObjectId(),
    admin: new ObjectId(),
  };
  const now = new Date();

  await db.collection(COLLECTIONS.USERS).insertMany([
    createUser(users.alice, "alice@example.com", "active", now),
    createUser(users.bob, "bob@example.com", "active", now),
    createUser(users.admin, "admin@example.com", "active", now),
  ]);
  await db.collection(COLLECTIONS.PROFILES).insertMany([
    createProfile(users.alice, "Alice"),
    createProfile(users.bob, "Bob"),
  ]);

  const wallet = new WalletService(db as any);
  for (const [name, userId] of Object.entries(users)) {
    await wallet.creditPurchase({
      userId,
      platform: "ios",
      productId: "com.delta.tokens.100",
      transactionId: `safety-${name}`,
      receipt: "receipt",
      idempotencyKey: `safety-purchase-${name}`,
    });
  }

  return { db, users };
}

function createUser(_id: ObjectId, email: string, status: string, now: Date) {
  return {
    _id,
    email,
    emailVerified: true,
    phoneVerified: false,
    status,
    createdAt: now,
    updatedAt: now,
  };
}

function createProfile(userId: ObjectId, displayName: string) {
  const now = new Date();
  return {
    _id: new ObjectId(),
    userId,
    displayName,
    dateOfBirth: new Date("1995-01-01"),
    age: 31,
    gender: "female",
    bio: `${displayName} profile`,
    location: { type: "Point", coordinates: [-97.7431, 30.2672] },
    country: "US",
    intent: "serious",
    lookingFor: ["male"],
    ageRange: { min: 18, max: 40 },
    maxDistance: 50,
    interests: ["music"],
    prompts: [],
    photos: [],
    videos: [],
    verificationStatus: "verified",
    visibility: "active",
    completionScore: 80,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
  };
}

// Made with Bob
