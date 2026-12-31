import "./helpers/env.ts";

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { addOldMember } from "./helpers/old-member.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { startEventRelay, type RelayRedis } from "../src/lib/event-relay.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { MemberCareService } from "../src/lib/member-care-service.ts";
import jwt from "jsonwebtoken";
import { apnsToken } from "../src/lib/apns.ts";
import { verifyAccessToken, verifyDeclineToken } from "../src/lib/jwt.ts";
import { PushService } from "../src/lib/push-service.ts";
import { dueReminder, sendPowerHourReminders } from "../src/lib/power-hour-reminders.ts";
import { randomSteps, VerificationService } from "../src/lib/verification-service.ts";
import { buyPerk } from "../src/lib/discovery-perks.ts";
import { getLikeAllowance } from "../src/lib/like-allowance.ts";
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

  it("about one chat are shown together, but none is dropped on the way", async () => {
    const { sent, push } = setup();
    const ada = new ObjectId();
    await push.registerDevice(ada, "phone-one-token", "android");
    await push.send(ada, { ...message, thread: "chat-1" });
    assert.equal(sent[0].android.notification.tag, "chat-1");
    assert.equal(sent[0].android.notification.channel_id, "messages");
    // Firebase keeps only four of these for a phone that is off.
    assert.equal(sent[0].android.collapse_key, undefined);
    assert.equal(sent[0].apns.payload.aps["thread-id"], "chat-1");
    assert.equal(sent[0].apns.payload.aps.sound, "default");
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

  describe("about Power Hour", () => {
    // 21:00 to 22:00 in New York, in winter.
    const hour = {
      active: false,
      startsAt: new Date("2026-12-30T02:00:00Z"),
      endsAt: new Date("2026-12-30T03:00:00Z"),
    };
    const at = (minutes: number) => new Date(+hour.startsAt + minutes * 60_000);
    const newYork = -300;

    async function member(
      { db, push }: ReturnType<typeof setup>,
      token: string,
      utcOffset: number | undefined,
      notifications = {},
      status = "active",
    ) {
      const _id = new ObjectId();
      await db.collection(COLLECTIONS.USERS).insertOne({ _id, status, preferences: { notifications } });
      await push.registerDevice(_id, token, "android", utcOffset);
      await db.collection(COLLECTIONS.DEVICES).updateOne({ token }, { $set: { updatedAt: at(-600) } });
    }

    it("are due at three moments, and never long after", () => {
      const due = (minutes: number) => dueReminder(hour, at(minutes));
      assert.deepEqual([-181, -180, -178, -177, -11, -10, -7, -1, 0, 2, 3, 59].map(due),
        [null, "early", "early", null, null, "soon", null, null, "start", "start", null, null]);
      assert.equal(dueReminder(null, at(0)), null);
    });

    it("go out once each, replace each other, and only the last is heard", async () => {
      const all = setup();
      await member(all, "new-york-phone", newYork);
      await member(all, "los-angeles-phone", -480);
      for (const minutes of [-180, -10, 0]) {
        // Two servers at the same moment, and again on the next check.
        await Promise.all([1, 2].map(() =>
          sendPowerHourReminders(all.db as any, all.push, hour, at(minutes))));
        assert.equal(await sendPowerHourReminders(all.db as any, all.push, hour, at(minutes + 1)), 0);
      }
      const ny = all.sent.filter((item) => item.token === "new-york-phone");
      assert.equal(all.sent.length, 6);
      assert.deepEqual(ny.map((item) => item.notification.title),
        ["Power Hour is at 9:00 PM", "Power Hour starts in 10 minutes", "Power Hour is on"]);
      assert.match(all.sent.find((i) => i.token === "los-angeles-phone").notification.title, /6:00 PM/);
      assert.deepEqual(ny.map((item) => item.android.notification.sound), [undefined, undefined, "default"]);
      assert.deepEqual(ny.map((item) => item.apns.payload.aps.sound), [undefined, undefined, "default"]);
      assert.equal(new Set(ny.map((item) => item.android.notification.tag)).size, 1);
      assert.deepEqual(ny.map((item) => item.android.notification.channel_id), ["reminders", "reminders", "updates"]);
      assert.deepEqual(ny.map((item) => item.android.ttl), ["10200s", "600s", "3600s"]);
      assert.ok(ny.every((item) => item.data.route === "/live"));
    });

    it("leave people alone at night, when switched off, closed or long gone", async () => {
      const all = setup();
      await member(all, "asleep-in-london", 0);
      await member(all, "switched-it-off", newYork, { powerHour: false });
      await member(all, "no-push-at-all", newYork, { push: false });
      await member(all, "suspended-phone", newYork, {}, "suspended");
      await member(all, "old-app-version", undefined);
      await member(all, "left-weeks-ago", newYork);
      await all.db.collection(COLLECTIONS.DEVICES)
        .updateOne({ token: "left-weeks-ago" }, { $set: { updatedAt: at(-15 * 1440) } });
      // Awake now, but it would be on at 22:00.
      await member(all, "too-late-by-then", newYork + 60);
      assert.equal(await sendPowerHourReminders(all.db as any, all.push, hour, at(-180)), 0);
      await member(all, "wants-to-know", newYork, { liveMatch: false });
      assert.equal(await sendPowerHourReminders(all.db as any, all.push, hour, at(0)), 1);
    });
  });

  describe("about a call", () => {
    const notification = { ...message, kind: "liveMatch" as const, title: "Theo is calling" };
    const call = { sessionId: "s1", callerName: "Theo", until: new Date(Date.now() + 45_000) };
    const voip = "ab".repeat(32);

    function phones(status = 200, reason?: string) {
      const { db, sent } = setup();
      const rung: any[] = [];
      const fakeFetch = async (url: string, init?: RequestInit) => {
        if (url.includes("oauth2")) return Response.json({ access_token: "token" });
        sent.push(JSON.parse(String(init?.body)).message);
        return new Response("{}");
      };
      const push = new PushService(db as any, account, fakeFetch, async (token, payload) => {
        rung.push({ token, ...payload });
        return { status, reason };
      });
      return { db, sent, rung, push };
    }

    it("ring the phones that can, and tell the others", async () => {
      const { sent, rung, push } = phones();
      const ada = new ObjectId();
      await push.registerDevice(ada, "new-iphone-token", "ios", 0, { voipToken: voip });
      await push.registerDevice(ada, "new-android-token", "android", 0, { rings: true });
      await push.registerDevice(ada, "old-iphone-token", "ios", 0);
      assert.equal(await push.ring(ada, call, notification), 3);

      assert.equal(rung.length, 1);
      assert.equal(rung[0].token, voip);
      assert.equal(rung[0].callerName, "Theo");
      const android = sent.find((item) => item.token === "new-android-token");
      assert.equal(android.notification, undefined, "Android would show it by itself");
      assert.equal(android.data.type, "call");
      assert.equal(android.android.priority, "HIGH");
      const old = sent.find((item) => item.token === "old-iphone-token");
      assert.equal(old.notification.title, "Theo is calling");

      const token = new URL(android.data.declineUrl).searchParams.get("token")!;
      assert.equal(verifyDeclineToken(token).sessionId, "s1");
      assert.throws(() => verifyAccessToken(token), "it must not sign anyone in");

      sent.length = 0;
      await push.stopRinging(ada, "s1");
      assert.deepEqual(rung[1], { token: voip, type: "call_ended", sessionId: "s1" });
      assert.deepEqual(sent.map((item) => item.data.type), ["call_ended"]);
    });

    it("fall back to a notification, and forget a token that is gone", async () => {
      const { db, sent, push } = phones(410, "Unregistered");
      const ada = new ObjectId();
      await push.registerDevice(ada, "iphone-token", "ios", 0, { voipToken: voip });
      assert.equal(await push.ring(ada, call, notification), 1);
      assert.equal(sent[0].notification.title, "Theo is calling");
      const device = await db.collection(COLLECTIONS.DEVICES).findOne({ token: "iphone-token" });
      assert.equal(device!.voipToken, undefined);
    });

    it("stay away when switched off, and follow a reinstalled phone", async () => {
      const { db, sent, rung, push } = phones();
      const [ada, ben] = [new ObjectId(), new ObjectId()];
      await db.collection(COLLECTIONS.USERS)
        .insertOne({ _id: ada, preferences: { notifications: { liveMatch: false } } });
      await push.registerDevice(ada, "first-install", "ios", 0, { voipToken: voip });
      assert.equal(await push.ring(ada, call, notification), 0);
      await push.registerDevice(ben, "second-install", "ios", 0, { voipToken: voip });
      assert.equal(await db.collection(COLLECTIONS.DEVICES).countDocuments(), 1);
      assert.deepEqual([sent.length, rung.length], [0, 0]);
    });

    it("are signed the way Apple wants", () => {
      const pair = generateKeyPairSync("ec", {
        namedCurve: "P-256",
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      const key = pair.privateKey.replaceAll("\n", "\\n");
      const token = apnsToken({ key, keyId: "KEY", teamId: "TEAM" });
      const read = jwt.verify(token, pair.publicKey, { algorithms: ["ES256"], complete: true });
      assert.equal(read.header.kid, "KEY");
      assert.equal((read.payload as any).iss, "TEAM");
    });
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

describe("video verification", () => {
  const photo = async (db: InMemoryDb, userId: ObjectId, name: string, status = "approved") => {
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id, userId, mediaType: "profile_image", moderationStatus: status, fileId: name,
      url: `https://img/${name}.jpg`, createdAt: new Date(),
    });
    return _id;
  };

  async function submit(db: InMemoryDb, userId: ObjectId) {
    const service = new VerificationService(db as any);
    const { id } = await service.start(userId);
    const steps = await service.claim(userId, id);
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id, userId, steps,
      fileId: `file-${_id}`,
      mediaType: "verification_video",
      moderationStatus: "pending",
      url: "https://img/proof.mp4",
      createdAt: new Date(),
    });
    await service.submitted(userId);
    return _id;
  }

  async function setup() {
    const { db, bob, admin } = await seedMembers();
    const deleted: string[] = [];
    return {
      db, bob, deleted,
      service: new VerificationService(db as any),
      status: async () =>
        (await db.collection(COLLECTIONS.PROFILES).findOne({ userId: bob }))?.verificationStatus,
      decide: (mediaId: ObjectId, status: "approved" | "rejected") =>
        new AdminService(db as any).moderateMedia({
          actorId: admin, mediaId, status,
          deleteFile: async (id) => void deleted.push(id),
        }),
    };
  }

  it("gives the badge after a moderator agrees, and deletes the video", async () => {
    const { db, bob, service, status, decide, deleted } = await setup();
    await assert.rejects(service.start(bob), /Add a photo/);
    await photo(db, bob, "bob");

    const first = await submit(db, bob);
    assert.equal(await status(), "pending");
    await assert.rejects(service.start(bob), /already being checked/);
    const queue = await new AdminService(db as any).listMedia(10);
    const proof = queue.find((item) => item.id === first.toString());
    assert.deepEqual(proof?.otherPhotos, ["https://img/bob.jpg"]);
    assert.equal(proof?.steps?.length, 4);

    await decide(first, "rejected");
    assert.equal(await status(), "rejected");
    const second = await submit(db, bob);
    await decide(second, "approved");
    assert.equal(await status(), "verified");
    assert.deepEqual(deleted, [`file-${first}`, `file-${second}`]);
    assert.equal(
      await db.collection(COLLECTIONS.MEDIA).countDocuments({ mediaType: "verification_video" }),
      0,
    );
    await assert.rejects(service.start(bob), /already verified/);
  });

  it("asks for something else every time, always with a hand at the face", () => {
    const all = Array.from({ length: 200 }, randomSteps);
    assert.ok(new Set(all.map(String)).size > 100);
    for (const steps of all) {
      assert.equal(new Set(steps).size, 4);
      assert.ok(steps.some((step) => /^Hold up [1-5] fingers? /.test(step)));
      assert.ok(steps.some((step) => /nose|hand/.test(step)));
    }
  });

  it("takes one video per challenge, from the right person, and in time", async () => {
    const { db, bob, service } = await setup();
    await photo(db, bob, "bob");
    const late = await service.start(bob, new Date(Date.now() - 301_000));
    await assert.rejects(service.claim(bob, late.id), /too long/);
    const old = await service.start(bob);
    const { id, steps } = await service.start(bob);
    await assert.rejects(service.claim(bob, old.id), /too long/, "a new one replaces the last");
    await assert.rejects(service.claim(bob, undefined), /too long/);
    assert.deepEqual(await service.claim(bob, id), steps);
    await assert.rejects(service.claim(bob, id), /too long/);
  });

  it("needs an approved photo to compare with", async () => {
    const { db, bob, decide, status } = await setup();
    await photo(db, bob, "waiting", "pending");
    await assert.rejects(decide(await submit(db, bob), "approved"), /Approve one of their profile photos/);
    assert.equal(await status(), "pending");
  });

  it("takes the badge away once the photos that were checked are gone", async () => {
    const { db, bob, decide, service, status } = await setup();
    const own = await photo(db, bob, "own");
    await decide(await submit(db, bob), "approved");
    const media = db.collection(COLLECTIONS.MEDIA);

    // A new photo the moderator compared counts from then on.
    const second = await photo(db, bob, "second", "pending");
    await decide(second, "approved");
    await media.deleteOne({ _id: own });
    await service.photoRemoved(bob);
    assert.equal(await status(), "verified");

    // One nobody compared does not keep the badge.
    await photo(db, bob, "someone-else");
    const { url } = (await media.findOne({ _id: second }))!;
    const [item] = (await new AdminService(db as any).listMedia(10)).filter((i) => i.url !== url);
    assert.deepEqual([item?.verifiedMember, item?.otherPhotos], [true, [url]]);
    await decide(second, "rejected");
    assert.equal(await status(), "none");
  });

  it("limits likes, bought likes, boosts and messages until then", async () => {
    const { db, bob } = await setup();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const likes = async () => (await getLikeAllowance(
      db.collection(COLLECTIONS.LIKES) as any, bob, (await profiles.findOne({ userId: bob })) as any,
      new Date("2026-12-29T12:00:00Z"),
    )).limit;
    await profiles.updateOne({ userId: bob }, {
      $set: { verificationStatus: "none", extraLikes: 10, extraLikesUntil: new Date("2027-01-01") },
    });
    assert.equal(await likes(), 5);
    for (const [perk, agreedCost] of [["likes", 5], ["boost", 15]] as const) {
      await assert.rejects(
        buyPerk(db as any, bob, { perk, agreedCost, requestId: `try-${perk}-1` }),
        /Verify your profile first/,
      );
    }
    await profiles.updateOne({ userId: bob }, { $set: { verificationStatus: "verified" } });
    assert.equal(await likes(), 30);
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

  it("clears the reports behind an account closed by mistake, but no open question about age", async () => {
    const { db, bob, admin } = await seedMembers();
    const care = new MemberCareService(db as any);
    const admins = new AdminService(db as any);
    const safety = new SafetyService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const visibility = async () => (await profiles.findOne({ userId: bob }))?.visibility;
    await profiles.updateOne(
      { userId: bob }, { $set: { visibility: "active", verificationStatus: "none" } });
    const report = async (category: "scam" | "underage") =>
      safety.submitReport({
        reporterUserId: await addOldMember(db), reportedUserId: bob, category,
        description: "Report", evidenceMediaIds: [],
      });
    const appealAndApprove = async () => {
      await care.appeal(bob, "This is a mistake");
      const open = (await care.listAppeals(10)).find((item) => item.status === "open")!;
      await care.decideAppeal({
        actorId: admin, actorRole: "admin", appealId: new ObjectId(open.id),
        decision: "approved", answer: "Sorry, welcome back", mail: async () => true,
      });
    };

    const first = await report("scam");
    await report("scam");
    await db.collection(COLLECTIONS.SCAM_RISKS).insertOne({
      userId: bob, score: 60, signs: [], messageIds: [], open: false,
      decision: { isScam: true, score: 60, signs: [] },
    });
    await admins.actOnReport({
      actorId: admin, actorRole: "admin", reportId: first.report._id,
      action: "suspend_user", reason: "Scam",
    });
    assert.equal(await visibility(), "restricted");
    await appealAndApprove();
    assert.equal(await visibility(), "active");
    assert.equal((await safety.getTrustScore(bob)).restrictions.canMessage, true);
    const risk = await db.collection(COLLECTIONS.SCAM_RISKS).findOne({ userId: bob });
    assert.equal(risk?.decision.isScam, false);

    await report("underage");
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: bob }, { $set: { status: "suspended" } });
    await appealAndApprove();
    assert.equal(await visibility(), "restricted");
    assert.equal(await db.collection(COLLECTIONS.REPORTS).countDocuments({ status: "open" }), 1);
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
    assert.equal(figures.revenue.repeatBuyerRate, 1);
    assert.equal(figures.revenue.deltsInWallets, 350);
    assert.equal(figures.liveMatchFunnel.participantMinutes30d, 3);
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
