import "./helpers/env.ts";

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { startEventRelay, type RelayRedis } from "../src/lib/event-relay.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { MemberCareService } from "../src/lib/member-care-service.ts";
import { PushService } from "../src/lib/push-service.ts";
import { VerificationService } from "../src/lib/verification-service.ts";
import { COLLECTIONS } from "../src/types/database.ts";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Redis as the servers see it. `drop` loses a subscription without a word. */
class FakeRedis implements RelayRedis {
  listeners = new Set<(event: { message: unknown }) => void>();
  subscribed = 0;

  async publish(_channel: string, message: unknown) {
    const copy = JSON.parse(JSON.stringify(message));
    for (const listener of [...this.listeners]) listener({ message: copy });
  }

  subscribe() {
    this.subscribed += 1;
    let mine: ((event: { message: unknown }) => void) | undefined;
    return {
      on: (type: string, listener: any) => {
        if (type !== "message") return;
        mine = listener;
        this.listeners.add(listener);
      },
      unsubscribe: async () => void (mine && this.listeners.delete(mine)),
    };
  }

  drop() {
    this.listeners.clear();
  }
}

describe("more than one API server", () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    liveMatchEvents.reset();
  });
  const event = { type: "message" as const, timestamp: "now" };

  it("hands on events from other servers, and its own only once", async () => {
    const redis = new FakeRedis();
    stop = startEventRelay(redis, 10_000);
    const got: unknown[] = [];
    const sent: any[] = [];
    redis.listeners.add(({ message }) => sent.push(message));
    liveMatchEvents.subscribe("bob", (item) => got.push(item));

    liveMatchEvents.publish("bob", event);
    assert.equal(got.length, 1);
    assert.equal(sent[0].topic, "bob");

    await redis.publish("delta:events", { from: "another server", topic: "bob", event });
    assert.equal(got.length, 2);
    // Handing it on must not send it round again.
    assert.equal(sent.length, 2);
  });

  it("subscribes again when Redis goes quiet", async () => {
    const redis = new FakeRedis();
    stop = startEventRelay(redis, 20);
    await pause(70);
    assert.equal(redis.subscribed, 1);
    redis.drop();
    await pause(150);
    assert.ok(redis.subscribed >= 2);
    let got = 0;
    liveMatchEvents.subscribe("bob", () => (got += 1));
    await redis.publish("delta:events", { from: "another server", topic: "bob", event });
    assert.equal(got, 1);
  });
});

describe("push notifications", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const account = JSON.stringify({
    client_email: "push@delta.test",
    private_key: privateKey,
    project_id: "delta-test",
  });
  const message = { kind: "messages" as const, title: "Theo", body: "Sent you a message", route: "/x" };

  function setup(status = 200) {
    const db = new InMemoryDb();
    const sent: any[] = [];
    const fakeFetch = async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return Response.json({ access_token: "token" });
      assert.equal(url, "https://fcm.googleapis.com/v1/projects/delta-test/messages:send");
      sent.push(JSON.parse(String(init?.body)).message);
      return new Response("{}", { status });
    };
    return { db, sent, push: new PushService(db as any, account, fakeFetch) };
  }

  it("go to every phone, unless switched off", async () => {
    const { db, sent, push } = setup();
    const ada = new ObjectId();
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: ada });
    await push.registerDevice(ada, "phone-one-token", "android");
    await push.registerDevice(ada, "phone-one-token", "android");
    await push.registerDevice(ada, "phone-two-token", "ios");
    assert.equal(await push.send(ada, message), 2);
    assert.deepEqual(sent.map((item) => item.token), ["phone-one-token", "phone-two-token"]);

    await db
      .collection(COLLECTIONS.USERS)
      .updateOne({ _id: ada }, { $set: { preferences: { notifications: { messages: false } } } });
    assert.equal(await push.send(ada, message), 0);
    assert.equal(await push.send(ada, { ...message, kind: "matches" }), 2);
  });

  it("follow the phone to whoever signs in on it", async () => {
    const { push, sent } = setup();
    const [ada, ben] = [new ObjectId(), new ObjectId()];
    await push.registerDevice(ada, "shared-phone-token", "android");
    await push.registerDevice(ben, "shared-phone-token", "android");
    assert.equal(await push.send(ada, message), 0);
    assert.equal(await push.send(ben, message), 1);
    assert.equal(sent.length, 1);
  });

  it("forget phones the app was removed from", async () => {
    const { db, push } = setup(404);
    const ada = new ObjectId();
    await push.registerDevice(ada, "removed-app-token", "ios");
    assert.equal(await push.send(ada, message), 0);
    assert.equal(await db.collection(COLLECTIONS.DEVICES).countDocuments(), 0);
  });

  it("do nothing without Firebase keys", async () => {
    const { db } = setup();
    const ada = new ObjectId();
    const push = new PushService(db as any, "", async () => assert.fail("must not send"));
    await push.registerDevice(ada, "phone-one-token", "ios");
    assert.equal(await push.send(ada, message), 0);
  });
});

async function seedMembers() {
  const db = new InMemoryDb();
  const [bob, admin] = [new ObjectId(), new ObjectId()];
  const now = new Date();
  await db.collection(COLLECTIONS.USERS).insertMany([
    { _id: bob, email: "bob@example.com", status: "active", createdAt: now },
    { _id: admin, email: "admin@example.com", name: "Mo", role: "admin", status: "active", createdAt: now },
  ]);
  await db.collection(COLLECTIONS.PROFILES).insertOne({
    _id: new ObjectId(),
    userId: bob,
    displayName: "Bob",
    verificationStatus: "none",
    createdAt: now,
  });
  return { db, bob, admin };
}

describe("selfie verification", () => {
  async function submit(db: InMemoryDb, userId: ObjectId) {
    const service = new VerificationService(db as any);
    await service.assertCanSubmit(userId);
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id,
      userId,
      fileId: `file-${_id}`,
      mediaType: "verification_selfie",
      moderationStatus: "pending",
      url: "https://img/selfie.jpg",
      createdAt: new Date(),
    });
    await service.submitted(userId);
    return _id;
  }

  it("gives the badge after a moderator agrees, and deletes the selfie", async () => {
    const { db, bob, admin } = await seedMembers();
    const service = new VerificationService(db as any);
    await assert.rejects(service.assertCanSubmit(bob), /Add a photo/);
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id: new ObjectId(),
      userId: bob,
      mediaType: "profile_image",
      moderationStatus: "approved",
      url: "https://img/bob.jpg",
      createdAt: new Date(),
    });
    const status = async () =>
      (await db.collection(COLLECTIONS.PROFILES).findOne({ userId: bob }))?.verificationStatus;
    const deleted: string[] = [];
    const decide = (mediaId: ObjectId, status: "approved" | "rejected") =>
      new AdminService(db as any).moderateMedia({
        actorId: admin,
        mediaId,
        status,
        deleteFile: async (id) => void deleted.push(id),
      });

    const first = await submit(db, bob);
    assert.equal(await status(), "pending");
    await assert.rejects(service.assertCanSubmit(bob), /already being checked/);
    const queue = await new AdminService(db as any).listMedia(10);
    const selfie = queue.find((item) => item.id === first.toString());
    assert.deepEqual(selfie?.otherPhotos, ["https://img/bob.jpg"]);

    await decide(first, "rejected");
    assert.equal(await status(), "rejected");
    const second = await submit(db, bob);
    await decide(second, "approved");
    assert.equal(await status(), "verified");
    assert.deepEqual(deleted, [`file-${first}`, `file-${second}`]);
    assert.equal(
      await db.collection(COLLECTIONS.MEDIA).countDocuments({ mediaType: "verification_selfie" }),
      0,
    );
    await assert.rejects(service.assertCanSubmit(bob), /already verified/);
  });
});

describe("notes, warnings and appeals", () => {
  it("shows notes to staff, and emails warnings", async () => {
    const { db, bob, admin } = await seedMembers();
    const care = new MemberCareService(db as any);
    const mails: string[] = [];
    await care.addNote(admin, bob, "Called support twice");
    await care.warn(admin, bob, "Please be kind", async (to, text) => !!mails.push(`${to}: ${text}`));
    await assert.rejects(care.warn(admin, bob, "Lost", async () => false), /could not be sent/);

    assert.deepEqual(mails, ["bob@example.com: Please be kind"]);
    const service = new AdminService(db as any);
    const [user] = await service.describeUsers([{ _id: bob, email: "bob@example.com" }]);
    assert.deepEqual(user!.notes.map((note: any) => [note.kind, note.author]).sort(), [
      ["note", "Mo"],
      ["warning", "Mo"],
    ]);
    // The log is kept for ever, a private note is not.
    const logs = JSON.stringify(await service.listAuditLogs(10));
    assert.ok(!logs.includes("Called support"));
  });

  it("lets a suspended member appeal once, and opens the account when approved", async () => {
    const { db, bob, admin } = await seedMembers();
    const care = new MemberCareService(db as any);
    await assert.rejects(care.appeal(bob, "Why is this?"), /not suspended/);
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: bob }, { $set: { status: "suspended" } });
    await care.appeal(bob, "That was my brother");
    await assert.rejects(care.appeal(bob, "Hello again?"), /already have/);

    const [appeal] = await care.listAppeals(10);
    assert.equal(appeal?.userName, "Bob");
    const mails: string[] = [];
    const decide = () =>
      care.decideAppeal({
        actorId: admin,
        actorRole: "admin",
        appealId: new ObjectId(appeal!.id),
        decision: "approved",
        answer: "Welcome back",
        mail: async (to) => !!mails.push(to),
      });
    await decide();
    assert.equal((await db.collection(COLLECTIONS.USERS).findOne({ _id: bob }))?.status, "active");
    assert.deepEqual(mails, ["bob@example.com"]);
    await assert.rejects(decide(), /appeal/i);
  });
});

it("a new confirmation link replaces the last one", async () => {
  const db = new InMemoryDb();
  const userId = new ObjectId();
  const service = new AccountService(db as any);
  const first = await service.createConfirmation(userId);
  const second = await service.createConfirmation(userId);
  assert.notEqual(first, second);
  const tokens = await db.collection(COLLECTIONS.VERIFICATION_TOKENS).find({}).toArray();
  assert.deepEqual(tokens.map((item) => item.token), [second]);
});

describe("dashboard figures", () => {
  const now = new Date("2026-12-24T15:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

  it("counts active people, retention, revenue and calls", async () => {
    const db = new InMemoryDb();
    const [ann, ben, staff] = [new ObjectId(), new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.USERS).insertMany([
      { _id: ann, status: "active", createdAt: ago(3) },
      { _id: ben, status: "active", createdAt: ago(3) },
      { _id: staff, role: "admin", status: "active", createdAt: ago(3) },
    ]);
    const here = (userId: ObjectId, days: number) => ({ _id: new ObjectId(), userId, day: dayOf(ago(days)) });
    await db
      .collection(COLLECTIONS.DAILY_ACTIVITY)
      .insertMany([here(ben, 4), here(ann, 3), here(ben, 3), here(ann, 2), here(ann, 0)]);
    await db.collection(COLLECTIONS.WALLET_TRANSACTIONS).insertMany([
      { type: "purchase", status: "completed", userId: ann, productId: "delta_tokens_250", amount: 275, createdAt: ago(0) },
      { type: "purchase", status: "completed", userId: ann, productId: "delta_tokens_100", amount: 100, createdAt: ago(10) },
      { type: "bonus", status: "completed", userId: ben, amount: 100, createdAt: ago(0) },
    ]);
    await db.collection(COLLECTIONS.WALLETS).insertMany([{ balance: 300 }, { balance: 50 }]);
    const ticket = new ObjectId();
    await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).insertOne({
      _id: ticket,
      status: "matched",
      sessionId: "s1",
      createdAt: new Date(ago(1).getTime() - 8000),
    });
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({
      sessionId: "s1",
      ticketIds: [ticket],
      status: "completed",
      durationSeconds: 90,
      createdAt: ago(1),
    });

    const figures = await new InsightsService(db as any, now).getAnalytics();
    assert.equal(figures.growth.users, 2);
    assert.deepEqual([figures.growth.dau, figures.growth.wau], [1, 2]);
    // Ann came back the day after joining, Ben did not.
    assert.equal(figures.growth.retentionD1, 0.5);
    // Nobody joined long enough ago to say.
    assert.equal(figures.growth.retentionD30, null);
    assert.equal(figures.revenue.today, 9.99);
    assert.equal(Math.round(figures.revenue.month * 100), 1498);
    assert.equal(figures.revenue.buyerRate, 0.5);
    assert.equal(figures.revenue.deltsInWallets, 350);
    assert.equal(figures.liveMatchFunnel.averageWaitSeconds, 8);
    assert.equal(figures.liveMatchFunnel.averageDurationSeconds, 90);
    assert.equal(figures.trends.length, 14);
    assert.equal(figures.trends.at(-1)?.revenue, 9.99);
    assert.equal(figures.trends.at(-4)?.users, 2);
  });

  it("says unknown instead of zero when there is nothing to go by", async () => {
    const figures = await new InsightsService(new InMemoryDb() as any, now).getAnalytics();
    assert.equal(figures.growth.retentionD1, null);
    assert.equal(figures.liveMatchFunnel.averageWaitSeconds, null);
    assert.equal(figures.datingFunnel.matchRate, null);
  });
});
