import "./helpers/env.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import sharp from "sharp";
import { seedLiveMatchDb } from "./helpers/live.ts";
import { COLLECTIONS as C } from "../src/types/database.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { CallCheckService } from "../src/lib/call-checks.ts";
import { purgeKept } from "../src/lib/evidence.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { useBucket } from "../src/lib/storage.ts";

const DAY = 24 * 60 * 60 * 1000;

describe("camera check on calls", () => {
  const files = new Map<string, unknown>();
  let picture: Buffer;
  const admin = new ObjectId();

  beforeEach(async () => {
    files.clear();
    useBucket({
      write: async (key, data) => files.set(key, data),
      read: async (key) => files.get(key) as Buffer,
      delete: async (key) => files.delete(key),
      link: (key) => `https://files.test/${key}`,
    });
    picture = await sharp({ create: { width: 360, height: 640, channels: 3, background: "#c9a" } }).jpeg().toBuffer();
  });
  afterEach(() => useBucket(undefined));

  async function call({ agreed = true } = {}) {
    const { db, users } = await seedLiveMatchDb();
    for (const [name, _id] of Object.entries({ ...users, admin })) {
      await db.collection(C.USERS).insertOne({
        _id, name, email: `${name}@mail.test`, status: "active", role: name === "admin" ? "moderator" : "user",
        preferences: { privacy: { ...(agreed ? { callCheckAgreed: true } : {}) } }, createdAt: new Date(0),
      });
    }
    await db.collection(C.LIVE_SESSIONS).insertOne({
      _id: new ObjectId(), sessionId: "call", participants: [users.alice, users.bob], status: "active",
      startedAt: new Date(), createdAt: new Date(),
    });
    const service = new CallCheckService(db as any);
    const send = (userId = users.alice, more = {}) =>
      service.submit({ userId, sessionId: "call", score: 0.97, file: picture, ...more });
    const count = (name: string, query = {}) => db.collection(name).countDocuments(query);
    return { db, users, service, send, count };
  }

  it("does nothing to the member before a moderator decides", async () => {
    const { db, users, service, send, count } = await call();
    const safety = new SafetyService(db as any);
    const before = await safety.recalculateTrustScore(users.alice);
    await send();
    await send();
    const [check, ...more] = await service.list(10);
    assert.equal(more.length, 0, "once per call");
    assert.equal(check!.userName, "Alice");
    assert.equal(check!.otherName, "Bob");
    assert.match(check!.url, /^https:\/\/files\.test\/private\//);

    assert.equal(await count(C.REPORTS), 0);
    assert.equal(await count(C.MODERATION_CASES), 0);
    assert.equal(await count(C.MEDIA, { mediaType: "call_check" }), 0, "not among photos to review, or the member's own");
    assert.equal(await safety.areKeptApart(users.alice, users.bob), false);
    assert.equal((await safety.recalculateTrustScore(users.alice)).score, before.score);
  });

  it("deletes the picture at once when it shows nothing wrong", async () => {
    const { service, send, count } = await call();
    await send();
    const [check] = await service.list(10);
    const id = new ObjectId(check!.id);
    assert.equal(await service.decide({ id, actorId: admin, nudity: false, reason: "A bare shoulder" }), null);
    assert.equal(files.size, 0);
    assert.deepEqual(await service.list(10), []);
    assert.equal(await count(C.REPORTS), 0);
    assert.equal(await count(C.AUDIT_LOGS, { action: "moderation.call_check.clear" }), 1);
    await assert.rejects(service.decide({ id, actorId: admin, nudity: true, reason: "Changed my mind" }), /not found/i);
  });

  it("becomes a report of the moderator when it is nudity, and the picture goes with it", async () => {
    const { db, users, service, send } = await call();
    await send();
    const [check] = await service.list(10);
    const reportId = await service.decide({ id: new ObjectId(check!.id), actorId: admin, nudity: true, reason: "Undressed" });
    const reports: any[] = await db.collection(C.REPORTS).find({}).toArray();
    assert.equal(reports.length, 1);
    assert.ok(reports[0].reporterUserId.equals(admin), "the other person reported nobody");
    assert.equal(reports[0].context.conversationId, undefined, "their chats stay private");
    assert.equal(await new SafetyService(db as any).areKeptApart(users.alice, users.bob), false);
    const status = async () => (await db.collection(C.USERS).findOne({ _id: users.alice }))!.status;
    assert.equal(await status(), "active", "what happens is decided on the report");

    const admins = new AdminService(db as any);
    const [shown]: any[] = await admins.describeReports(reports, true);
    assert.equal(shown.kept.media.length, 1);
    assert.equal(shown.kept.media[0].mediaType, "call_check");

    await purgeKept(db as any);
    assert.ok(files.size > 0, "stays while the report is open");
    await admins.actOnReport({ actorId: admin, actorRole: "moderator", reportId: reportId!, action: "dismiss", reason: "By mistake" });
    await purgeKept(db as any);
    assert.equal(files.size, 0);
  });

  it("is only about yourself, on a real call, after you agreed", async () => {
    const { db, users, send, count } = await call();
    await assert.rejects(send(new ObjectId()), /not found/i);
    await assert.rejects(send(users.alice, { sessionId: "other" }), /not found/i);
    await db.collection(C.LIVE_SESSIONS).updateOne({ sessionId: "call" }, { $set: { endedAt: new Date(Date.now() - 20 * 60_000) } });
    await assert.rejects(send(), /not found/i);
    const shy = await call({ agreed: false });
    await assert.rejects(shy.send(), /agreed/i);
    assert.equal(files.size, 0);
    assert.equal(await count(C.CALL_CHECKS), 0);
  });

  it("goes after 30 days without a decision, and with the account", async () => {
    const { db, users, service, send, count } = await call();
    await send();
    await send(users.bob);
    assert.equal(files.size, 4);
    await service.purge(new Date(Date.now() + 29 * DAY));
    assert.equal(await count(C.CALL_CHECKS), 2);
    await new AccountService(db as any).erase(users.bob, async (fileId) => {
      for (const key of [...files.keys()]) if (key.startsWith(fileId.replace(".jpg", ""))) files.delete(key);
    });
    assert.equal(files.size, 2);
    await service.purge(new Date(Date.now() + 31 * DAY));
    assert.equal(files.size, 0);
    assert.equal(await count(C.CALL_CHECKS), 0);
  });
});
