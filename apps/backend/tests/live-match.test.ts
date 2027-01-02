import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { approvePhoto, createProfile, sayHello, seedLiveMatchDb, talk as meet, useFreeCalls } from "./helpers/live.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { powerHourAt } from "../src/lib/power-hour.ts";
import { WalletService } from "../src/lib/wallet-service.ts";

describe("people who are ready to talk", () => {
  const names = async (service: LiveMatchService, userId: ObjectId) =>
    (await service.people(userId)).people.map((person) => person.displayName);
  const ready = async () => {
    const seeded = await seedLiveMatchDb();
    const service = new LiveMatchService(seeded.db as any);
    for (const userId of Object.values(seeded.users)) await service.setAvailability(userId, 60);
    return { ...seeded, service };
  };

  it("show their name, photo and age, and nothing they did not put on their profile", async () => {
    const { users, service } = await ready();
    const { people, openUntil } = await service.people(users.alice);
    assert.ok(openUntil);
    assert.equal(people.length, 1);
    const { age, ...bob } = people[0]!;
    assert.ok(age >= 30);
    assert.deepEqual(bob, {
      userId: String(users.bob), displayName: "Bob", photos: [`https://photos.test/${users.bob}`], city: undefined, country: "US",
      intent: "serious", interests: ["music", "food"], languages: [], verified: true,
    });
  });

  it("only see others while others can see them", async () => {
    const { users, service } = await ready();
    await service.setAvailability(users.alice, 0);
    assert.deepEqual(await service.people(users.alice), { openUntil: null, people: [] });
    assert.deepEqual(await names(service, users.bob), []);
    await assert.rejects(sayHello(service, users.alice, users.bob), /ready to talk first/);
  });

  it("come with shared interests first", async () => {
    const { db, users, service } = await ready();
    const cam = new ObjectId(), dee = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      createProfile(cam, "Cam", "serious", ["art"]), createProfile(dee, "Dee", "serious", ["travel", "music"])]);
    await approvePhoto(db, cam, dee);
    for (const userId of [cam, dee]) await service.setAvailability(userId, 60);
    assert.deepEqual(await names(service, users.alice), ["Dee", "Bob", "Cam"]);
  });

  const profile = (change: object) => (db: InMemoryDb, who: ObjectId) =>
    db.collection(COLLECTIONS.PROFILES).updateOne({ userId: who }, { $set: change });
  type Change = (db: InMemoryDb, bob: ObjectId, alice: ObjectId, s: LiveMatchService) => Promise<unknown>;
  const cases: [string, Change][] = [
    ["whose app is closed", (db, bob) => db.collection(COLLECTIONS.LIVE_AVAILABILITY)
      .updateOne({ userId: bob }, { $set: { lastSeenAt: new Date(Date.now() - 13_000) } })],
    ["whose period is over", (db, bob) => db.collection(COLLECTIONS.LIVE_AVAILABILITY)
      .updateOne({ userId: bob }, { $set: { until: new Date(Date.now() - 1) } })],
    ["who switched it off", (_db, bob, _alice, s) => s.setAvailability(bob, 0)],
    ["who blocked them", (db, bob, alice) => new SafetyService(db as any).blockUser({ blockerUserId: bob, blockedUserId: alice })],
    ["whom they reported", (db, bob, alice) => db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: alice, reportedUserId: bob })],
    ["who hid their profile", profile({ visibility: "hidden" })],
    ["who is a minor", profile({ dateOfBirth: new Date() })],
    ["whose age they do not look for", profile({ dateOfBirth: new Date("1960-01-01") })],
    ["whose gender they do not look for", profile({ gender: "male" })],
    ["who looks for someone else", profile({ lookingFor: ["male"] })],
    ["who speaks another language", (db, bob, alice) => Promise.all([
      profile({ languages: ["ja"] })(db, bob), profile({ languages: ["en"] })(db, alice)])],
    ["whose photo is not approved", (db, bob) => db.collection(COLLECTIONS.MEDIA)
      .updateOne({ userId: bob }, { $set: { moderationStatus: "under_review" } })],
    ["who is on a call", (db, bob) => db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({
      _id: new ObjectId(), sessionId: "busy", participants: [bob, new ObjectId()], status: "active",
      joinedParticipants: [], createdAt: new Date() })],
    ["who skipped them after a call", (db, bob, alice) => db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({
      _id: new ObjectId(), sessionId: "before", participants: [bob, alice], status: "completed",
      decisions: { [String(bob)]: "skip" }, createdAt: new Date(Date.now() - 86_400_000) })],
  ];
  for (const [name, change] of cases) {
    it(`leave out someone ${name}, and a hello does not reach them`, async () => {
      const { db, users, service } = await ready();
      await change(db, users.bob, users.alice, service);
      assert.deepEqual(await names(service, users.alice), []);
      await assert.rejects(sayHello(service, users.alice, users.bob), /not here any more/);
      assert.equal(await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).countDocuments(), 0);
    });
  }

  it("need an approved photo and an adult profile themselves", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const photo = { userId: users.alice };
    await db.collection(COLLECTIONS.MEDIA).updateOne(photo, { $set: { moderationStatus: "pending" } });
    await assert.rejects(service.setAvailability(users.alice, 30), /checks photos/);
    await db.collection(COLLECTIONS.MEDIA).updateOne(photo, { $set: { moderationStatus: "approved" } });
    await profile({ dateOfBirth: new Date() })(db, users.alice);
    await assert.rejects(service.setAvailability(users.alice, 30), /adult/);
  });
});

describe("saying hello", () => {
  const asked = async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    for (const userId of Object.values(users)) await service.setAvailability(userId, 60);
    const { ticket, session } = await sayHello(service, users.alice, users.bob);
    assert.equal(session, undefined, "no call before the other person agrees");
    return { db, users, service, ticketId: ticket._id };
  };

  it("shows the other person who it is, and calls nobody before they say it back", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    for (const userId of Object.values(users)) await service.setAvailability(userId, 60);
    const events: string[] = [];
    const stop = liveMatchEvents.subscribe(liveMatchEvents.topicForUser(users.bob), (e) => events.push(e.type));
    const { ticket } = await sayHello(service, users.alice, users.bob);
    stop();
    assert.deepEqual(events, ["hello"]);
    const { hello } = await service.checkIn(users.bob, true);
    assert.equal(hello?.ticketId, String(ticket._id));
    assert.deepEqual([hello?.from.displayName, hello?.from.photos], ["Alice", [`https://photos.test/${users.alice}`]]);
    assert.ok(hello!.from.age >= 30);
    assert.equal((await service.checkIn(users.alice, true)).hello, null);
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 0);

    const session = await service.answerHello(users.bob, ticket._id);
    assert.deepEqual(session.participants.map(String), [users.alice, users.bob].map(String));
    assert.deepEqual([session.mode, session.interest], ["hello", "music"]);
    assert.deepEqual(session.signals, ticket.ranking!.signals);
    assert.equal((await service.getStatus(users.alice, ticket._id)).session?.sessionId, session.sessionId);
    await assert.rejects(service.answerHello(users.bob, ticket._id), /no longer waiting/);
  });

  it("starts the call at once when both say it", async () => {
    const { db, users, service } = await asked();
    const { ticket, session } = await sayHello(service, users.bob, users.alice);
    assert.ok(session);
    assert.ok(ticket.userId.equals(users.bob));
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 1);
  });

  it("is free for whoever answers, and not one of their free calls", async () => {
    const { users, service, ticketId } = await asked();
    const session = await service.answerHello(users.bob, ticketId);
    for (const userId of Object.values(users)) await service.handleParticipantJoined({ sessionId: session.sessionId, userId });
    assert.equal((await service.allowance(users.bob)).left, 5);
    assert.equal((await service.allowance(users.alice)).left, 4);
  });

  it("does not reach a stranger", async () => {
    const { users, service, ticketId } = await asked();
    await assert.rejects(service.answerHello(users.alice, ticketId), /no longer waiting/);
    await assert.rejects(service.getStatus(users.bob, ticketId), /your own/);
    await assert.rejects(sayHello(service, users.alice, users.alice), /yourself/);
  });

  it("does not say who said Not now, and is not repeated for a while", async () => {
    const { db, users, service, ticketId } = await asked();
    await service.declineHello(users.bob, ticketId);
    assert.equal((await service.checkIn(users.bob, true)).hello, null);
    assert.equal((await service.getStatus(users.alice, ticketId)).ticket.status, "searching");
    await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne({ _id: ticketId }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    assert.equal((await service.getStatus(users.alice, ticketId)).ticket.status, "expired");
    assert.ok((await service.checkIn(users.bob, true)).openUntil, "still ready afterwards");
    assert.deepEqual((await service.people(users.alice)).people, []);
    assert.equal((await service.people(users.bob)).people.length, 1);
  });

  it("switches someone off who did not react at all", async () => {
    const { db, users, service, ticketId } = await asked();
    await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne({ _id: ticketId }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    await service.getStatus(users.alice, ticketId);
    assert.equal((await service.checkIn(users.bob, true)).openUntil, null);
    await assert.rejects(service.answerHello(users.bob, ticketId), /no longer waiting/);
  });

  for (const [name, change] of [
    ["gave up", ({ users, service, ticketId }) => service.cancel({ userId: users.alice, ticketId, idempotencyKey: "gave-up-1" })],
    ["said hello to someone else", async ({ db, service, users }) => {
      const cam = new ObjectId();
      await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(cam, "Cam", "serious", ["art"]));
      await approvePhoto(db, cam);
      await service.setAvailability(cam, 60);
      await sayHello(service, users.alice, cam);
    }],
    ["closed the app", ({ db, ticketId }) => db.collection(COLLECTIONS.LIVE_MATCH_TICKETS)
      .updateOne({ _id: ticketId }, { $set: { lastSeenAt: new Date(Date.now() - 13_000) } })],
    ["was reported", ({ db, users }) => db.collection(COLLECTIONS.REPORTS)
      .insertOne({ reporterUserId: users.alice, reportedUserId: users.bob })],
    ["hid their profile", ({ db, users }) => db.collection(COLLECTIONS.PROFILES)
      .updateOne({ userId: users.alice }, { $set: { visibility: "hidden" } })],
  ] as [string, (seeded: Awaited<ReturnType<typeof asked>>) => Promise<unknown>][]) {
    it(`cannot be answered once the other person ${name}`, async () => {
      const seeded = await asked();
      await change(seeded);
      assert.equal((await seeded.service.checkIn(seeded.users.bob, true)).hello, null);
      await assert.rejects(seeded.service.answerHello(seeded.users.bob, seeded.ticketId), /no longer waiting/);
      assert.equal(await seeded.db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 0);
    });
  }

  it("puts someone who gets several hellos in one call", async () => {
    const { db, users, service, ticketId } = await asked();
    const cam = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(cam, "Cam", "serious", ["art"]));
    await approvePhoto(db, cam);
    await service.setAvailability(cam, 60);
    const { ticket } = await sayHello(service, cam, users.bob);
    const results = await Promise.allSettled([service.answerHello(users.bob, ticketId), service.answerHello(users.bob, ticket._id)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 1);
  });
});

describe("a call after both said hello", () => {
  it("is paid once the free calls are used up, only by the one who asked, and only when both join", async () => {
    const { db, users, service, session } = await seedPaidSession();
    const wallets = new WalletService(db as any);
    assert.equal(session.billingStatus, "reserved");
    const token = await service.createParticipantToken(users.alice, session.sessionId);
    assert.equal(token.provider, "development");
    assert.match(token.token, /^dev-livekit-token:/);

    const waiting = await service.handleParticipantJoined({ sessionId: session.sessionId, userId: users.alice });
    assert.deepEqual([waiting.status, waiting.billingStatus], ["waiting", "reserved"]);
    const active = await service.handleParticipantJoined({ sessionId: session.sessionId, userId: users.bob });
    assert.deepEqual([active.status, active.billingStatus], ["active", "settled"]);

    const { wallet } = await wallets.getWallet(users.alice);
    assert.deepEqual([wallet.balance, wallet.reservedBalance, wallet.lifetimeSpent], [20, 0, 10]);
    assert.equal((await wallets.getWallet(users.bob)).wallet.balance, 30);
  });

  it("gives the delts back when nobody answers", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await useFreeCalls(db, users.alice);
    for (const userId of Object.values(users)) await service.setAvailability(userId, 60);
    await assert.rejects(sayHello(service, users.alice, users.bob), /costs 10 delts/);
    const wallet = async () => (await new WalletService(db as any).getWallet(users.alice)).wallet;
    for (const end of ["cancel", "expire"]) {
      const { ticket } = await sayHello(service, users.alice, users.bob, 10);
      assert.equal((await wallet()).reservedBalance, 10);
      if (end === "cancel") await service.cancel({ userId: users.alice, ticketId: ticket._id, idempotencyKey: "never-mind" });
      else {
        await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne({ _id: ticket._id }, { $set: { expiresAt: new Date(0) } });
        await service.getStatus(users.alice, ticket._id);
      }
      assert.deepEqual([(await wallet()).balance, (await wallet()).reservedBalance], [30, 0]);
    }
  });

  it("starts the call from LiveKit events when both people join at once", async () => {
    const { db, users, service, session } = await seedPaidSession();
    const roomName = session.roomName;

    await Promise.all(
      [users.alice, users.bob].map((id) =>
        service.handleLiveKitEvent({
          event: "participant_joined",
          roomName,
          identity: id.toString(),
        }),
      ),
    );
    const active = await findSession(db, session.sessionId);
    assert.equal(active?.status, "active");
    assert.equal(active?.billingStatus, "settled");
    const wallet = await new WalletService(db as any).getWallet(users.alice);
    assert.equal(wallet.wallet.lifetimeSpent, 10);

    assert.equal(
      await service.handleLiveKitEvent({
        event: "track_published",
        roomName,
        identity: users.alice.toString(),
      }),
      null,
    );
  });

  it("keeps the call open when a connection attempt fails", async () => {
    const { db, users, service, session } = await seedPaidSession();
    await service.handleLiveKitEvent({
      event: "participant_connection_aborted",
      roomName: session.roomName,
      identity: users.alice.toString(),
    });
    assert.equal((await findSession(db, session.sessionId))?.status, "created");
  });

  it("refunds both people when one leaves before the call starts, and ignores late joins", async () => {
    const { db, users, service, session } = await seedPaidSession();
    const event = { roomName: session.roomName, identity: users.alice.toString() };
    await service.handleLiveKitEvent({ ...event, event: "participant_joined" });
    await service.handleLiveKitEvent({ ...event, event: "participant_left" });
    await service.handleLiveKitEvent({
      event: "participant_joined",
      roomName: session.roomName,
      identity: users.bob.toString(),
    });

    const ended = await findSession(db, session.sessionId);
    assert.equal(ended?.status, "completed");
    assert.equal(ended?.billingStatus, "refunded");
    for (const id of [users.alice, users.bob]) {
      const wallet = await new WalletService(db as any).getWallet(id);
      assert.equal(wallet.wallet.balance, 30);
      assert.equal(wallet.wallet.reservedBalance, 0);
    }
  });
});

describe("turning down a live call", () => {
  it("ends it for both, refunds both, and refuses strangers and late joins", async () => {
    const { db, users, service, session } = await seedPaidSession();
    await assert.rejects(service.leave(new ObjectId(), session.sessionId), /your own/);

    await service.leave(users.alice, session.sessionId);

    assert.equal((await findSession(db, session.sessionId))?.billingStatus, "refunded");
    for (const id of [users.alice, users.bob]) {
      const { wallet } = await new WalletService(db as any).getWallet(id);
      assert.equal(wallet.balance, 30);
    }
    await assert.rejects(
      service.createParticipantToken(users.bob, session.sessionId),
      /already ended/,
    );
  });
});

describe("free calls a day", () => {
  it("are five, ten on the first day, and count only calls that started", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    assert.deepEqual([(await service.allowance(users.alice)).limit, (await service.allowance(users.alice)).cost], [5, 10]);
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: users.bob, createdAt: new Date() });
    assert.equal((await service.allowance(users.bob)).limit, 10);

    await useFreeCalls(db, users.alice, 2);
    await useFreeCalls(db, users.alice, 3, { startedAt: undefined });
    await useFreeCalls(db, users.alice, 3, { startedAt: new Date(Date.now() - 2 * 86_400_000) });
    await useFreeCalls(db, users.alice, 3, { powerHour: true });
    await useFreeCalls(db, users.alice, 3, { answeredBy: users.alice });
    await useFreeCalls(db, users.alice, 3, { mode: "direct" });
    assert.equal((await service.allowance(users.alice)).left, 3);
  });
});

describe("Power Hour", () => {
  const window = (now: string, hours = "20:00-21:00", zone = "America/New_York") => {
    const found = powerHourAt(new Date(now), hours, zone);
    return found && [found.active, found.startsAt.toISOString(), found.endsAt.toISOString()];
  };
  const on = { active: true, startsAt: new Date(), endsAt: new Date() };
  const off = { ...on, active: false };

  it("opens and closes on time, and then points to the next day", () => {
    const today = ["2026-12-29T01:00:00.000Z", "2026-12-29T02:00:00.000Z"];
    assert.deepEqual(window("2026-12-29T00:59:59Z"), [false, ...today]);
    assert.deepEqual(window("2026-12-29T01:00:00Z"), [true, ...today]);
    assert.deepEqual(window("2026-12-29T01:59:59Z"), [true, ...today]);
    assert.deepEqual(window("2026-12-29T02:00:00Z"),
      [false, "2026-12-30T01:00:00.000Z", "2026-12-30T02:00:00.000Z"]);
  });

  it("follows daylight saving, may pass midnight, and can be off", () => {
    // The clocks go forward on 14 March 2027: 20:00 moves from 01:00 to 00:00 UTC.
    assert.equal(window("2027-03-14T02:30:00Z")?.[1], "2027-03-15T00:00:00.000Z");
    assert.deepEqual(window("2026-12-29T00:10:00Z", "23:30-00:30", "UTC"),
      [true, "2026-12-28T23:30:00.000Z", "2026-12-29T00:30:00.000Z"]);
    assert.equal(window("2026-12-29T00:10:00Z", "off"), null);
  });

  async function play(steps: Array<typeof on>, used = 5) {
    const { db, users } = await seedLiveMatchDb();
    await useFreeCalls(db, users.alice, used);
    let hour = steps[0]!;
    const service = new LiveMatchService(db as any, () => hour);
    for (const userId of Object.values(users)) await service.setAvailability(userId, 30);
    const { ticket } = await sayHello(service, users.alice, users.bob, 10);
    hour = steps[1]!;
    const session = await service.answerHello(users.bob, ticket._id);
    hour = steps[2]!;
    // Both notifications can arrive at once.
    await Promise.all([users.alice, users.bob].map((userId) =>
      service.handleParticipantJoined({ sessionId: session.sessionId, userId })));
    const wallets = await Promise.all([users.alice, users.bob].map(async (id) => {
      const { wallet, ledgerBalance } = await new WalletService(db as any).getWallet(id);
      assert.equal(wallet.balance, ledgerBalance);
      assert.equal(wallet.reservedBalance, 0);
      return wallet.balance;
    }));
    return { service, users, wallets, call: await findSession(db, session.sessionId) };
  }

  for (const [name, steps, free] of [
    ["the whole time", [on, on, on], true],
    ["when it began while they waited for an answer", [off, off, on], true],
    ["when it ended before the answer", [on, off, off], true],
    ["not outside it", [off, off, off], false],
  ] as const) {
    it(`makes calls free: ${name}`, async () => {
      const { wallets, call } = await play([...steps]);
      assert.equal(call?.status, "active");
      assert.equal(call?.billingStatus, free ? "free" : "settled");
      assert.deepEqual(wallets, [free ? 30 : 20, 30]);
    });
  }

  it("does not use up the free calls of the day", async () => {
    const { service, users } = await play([on, on, on], 0);
    assert.equal((await service.allowance(users.alice)).left, 5);
    const usual = await play([off, off, off], 0);
    assert.equal((await usual.service.allowance(usual.users.alice)).left, 4);
  });

  it("never charges someone who was shown a free call just before it ended", async () => {
    const { db, users } = await seedLiveMatchDb();
    await useFreeCalls(db, users.alice);
    const service = new LiveMatchService(db as any, () => off);
    for (const userId of Object.values(users)) await service.setAvailability(userId, 30);
    await assert.rejects(sayHello(service, users.alice, users.bob, 0), /free calls for today are used up/);
    assert.equal((await new WalletService(db as any).getWallet(users.alice)).wallet.reservedBalance, 0);
    assert.ok((await sayHello(service, users.alice, users.bob, 10)).ticket.reservationId);
  });
});

describe("staying in touch after a call", () => {
  async function talk() {
    const seeded = await seedPaidSession();
    const { service, session, users } = seeded;
    await assert.rejects(service.decide(users.alice, session.sessionId, "add"), /once you have met/);
    for (const userId of [users.alice, users.bob]) {
      await service.handleParticipantJoined({ sessionId: session.sessionId, userId });
    }
    await service.leave(users.alice, session.sessionId);
    return seeded;
  }

  it("opens a chat only when both add each other", async () => {
    const { db, users, service, session } = await talk();
    assert.deepEqual(await service.decide(users.alice, session.sessionId, "add"), {
      decision: "add",
      matchId: null,
    });
    // Bob cannot tell what Alice chose.
    assert.deepEqual(await service.getConnection(users.bob, session.sessionId), {
      decision: null,
      matchId: null,
    });

    const both = await service.decide(users.bob, session.sessionId, "add");
    assert.ok(both.matchId);
    assert.equal(
      (await service.getConnection(users.alice, session.sessionId)).matchId,
      both.matchId,
    );
    const chats = db.collection(COLLECTIONS.CONVERSATIONS).docs;
    assert.equal(chats.length, 1);
    assert.equal(chats[0]!.status, "active");
    await assert.rejects(service.decide(new ObjectId(), session.sessionId, "add"), /not your call/);
  });

  it("brings back an ended match when both add each other again", async () => {
    const { db, users, service, session } = await talk();
    const matching = new MatchingService(db as any);
    const match = await matching.matchAfterCall(users.alice, users.bob);
    await matching.unmatch(users.bob, match._id);

    await service.decide(users.alice, session.sessionId, "add");
    const { matchId } = await service.decide(users.bob, session.sessionId, "add");
    assert.equal(matchId, match._id.toString());
    assert.equal(db.collection(COLLECTIONS.CONVERSATIONS).docs[0]!.status, "active");
  });

  for (const [what, collection, row] of [
    ["reported", COLLECTIONS.REPORTS, (by: ObjectId, who: ObjectId) => ({ reporterUserId: by, reportedUserId: who })],
    ["blocked", COLLECTIONS.BLOCKS, (by: ObjectId, who: ObjectId) => ({ blockerUserId: by, blockedUserId: who })],
  ] as const) {
    it(`does not match or tell someone who was ${what} during the call`, async () => {
      const { db, users, service, session } = await talk();
      await db.collection(collection).insertOne(row(users.bob, users.alice));
      // The same answer as when the other person has not chosen yet.
      const unanswered = { decision: "add", matchId: null };
      assert.deepEqual(await service.decide(users.alice, session.sessionId, "add"), unanswered);
      assert.deepEqual(await service.decide(users.bob, session.sessionId, "add"), unanswered);
      assert.deepEqual(await service.decide(users.alice, session.sessionId, "add"), unanswered);
      assert.equal(db.collection(COLLECTIONS.MATCHES).docs.length, 0);
    });
  }

  it("does nothing when one skips", async () => {
    const { db, users, service, session } = await talk();
    await service.decide(users.alice, session.sessionId, "add");
    const skipped = await service.decide(users.bob, session.sessionId, "skip");
    assert.equal(skipped.matchId, null);
    assert.equal(db.collection(COLLECTIONS.MATCHES).docs.length, 0);
  });
});

function findSession(db: InMemoryDb, sessionId: string) {
  return db.collection(COLLECTIONS.LIVE_SESSIONS).findOne({ sessionId });
}

/** Alice said hello to Bob after her free calls were used up, and he said it back. */
async function seedPaidSession() {
  const { db, users } = await seedLiveMatchDb();
  await useFreeCalls(db, users.alice);
  const service = new LiveMatchService(db as any);
  return { db, users, service, session: await meet(service, users.alice, users.bob, 10) };
}

describe("calling a match from the chat", () => {
  const join = (service: LiveMatchService, roomName: string, id: ObjectId) =>
    service.handleLiveKitEvent({ event: "participant_joined", roomName, identity: id.toString() });

  it("rings the other person, costs nothing and leaves a trace in the chat", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    const events: any[] = [];
    liveMatchEvents.reset();
    liveMatchEvents.subscribe(liveMatchEvents.topicForUser(users.bob), (e) => events.push(e));

    const session = await service.call(users.alice, conversationId);
    assert.equal(session.billingStatus, "free");
    assert.equal(events.at(-1)?.session?.mode, "direct");

    const incoming = await service.getIncomingCall(users.bob);
    assert.equal(incoming?.caller.displayName, "Alice");
    assert.equal(incoming?.conversationId, conversationId.toString());
    assert.equal(await service.getIncomingCall(users.alice), null, "the caller is not rung");

    const chat = new ChatService(db as any);
    const call = async () =>
      (await chat.listMessages(users.alice, conversationId, 20)).messages.at(-1)?.call;
    assert.equal((await call())?.outcome, "ringing");

    await join(service, session.roomName, users.alice);
    await join(service, session.roomName, users.bob);
    assert.equal(await service.getIncomingCall(users.bob), null, "answered calls stop ringing");
    assert.equal((await call())?.outcome, "active");

    await service.leave(users.bob, session.sessionId);
    assert.equal((await call())?.outcome, "ended");
    const { wallet } = await new WalletService(db as any).getWallet(users.alice);
    assert.equal(wallet.balance, 30);
  });

  it("does not ring someone who takes a break, and takes back their hello", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    const cam = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(cam, "Cam", "serious", ["art"]));
    await approvePhoto(db, cam);
    for (const userId of [users.bob, cam]) await service.setAvailability(userId, 30);
    await sayHello(service, users.bob, cam);
    await service.stopSearching(users.bob);
    const tickets = await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).find({ userId: users.bob }).toArray();
    assert.deepEqual(tickets.map((ticket) => ticket.status), ["cancelled"]);
    const bob = { _id: users.bob };
    await db.collection(COLLECTIONS.USERS).updateOne(bob, { $set: { pausedAt: new Date() } }, { upsert: true });
    await assert.rejects(service.call(users.alice, conversationId), /can't take calls right now/);
    await db.collection(COLLECTIONS.USERS).updateOne(bob, { $unset: { pausedAt: "" } });
    assert.equal((await service.call(users.alice, conversationId)).mode, "direct");
  });

  it("joins the call that is already ringing when both call at once", async () => {
    const { users, service, conversationId } = await seedMatchedPair();
    const first = await service.call(users.alice, conversationId);
    const second = await service.call(users.bob, conversationId);
    assert.equal(second.sessionId, first.sessionId);
  });

  it("stops ringing when declined, hung up or left unanswered", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    const declined = await service.call(users.alice, conversationId);
    await service.leave(users.bob, declined.sessionId);
    assert.equal(await service.getIncomingCall(users.bob), null);

    const unanswered = await service.call(users.alice, conversationId);
    assert.notEqual(unanswered.sessionId, declined.sessionId);
    await db
      .collection(COLLECTIONS.LIVE_SESSIONS)
      .updateOne(
        { sessionId: unanswered.sessionId },
        { $set: { createdAt: new Date(Date.now() - 46_000) } },
      );
    assert.equal(await service.getIncomingCall(users.bob), null);

    const { messages } = await new ChatService(db as any).listMessages(
      users.bob,
      conversationId,
      20,
    );
    assert.deepEqual(
      messages.map((m) => m.call?.outcome),
      ["missed", "missed"],
    );
  });

  it("can be turned down from the notification, but not after answering", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    const session = await service.call(users.alice, conversationId);
    await assert.rejects(service.decline(new ObjectId(), session.sessionId), /not your call/);
    await service.decline(users.bob, session.sessionId);
    assert.equal((await findSession(db, session.sessionId))?.status, "completed");

    const answered = await service.call(users.alice, conversationId);
    await join(service, answered.roomName, users.alice);
    await join(service, answered.roomName, users.bob);
    await service.decline(users.bob, answered.sessionId);
    assert.equal((await findSession(db, answered.sessionId))?.status, "active");
  });

  it("refuses strangers, blocked people and someone who is on another call", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    await assert.rejects(service.call(new ObjectId(), conversationId), /only access your/);

    const now = new Date();
    const busy = {
      sessionId: "busy",
      participants: [users.bob, new ObjectId()],
      joinedParticipants: [],
      status: "active",
      mode: "hello",
      createdAt: now,
    };
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne(busy as any);
    await assert.rejects(service.call(users.alice, conversationId), /another call/);

    await new SafetyService(db as any).blockUser({
      blockerUserId: users.bob,
      blockedUserId: users.alice,
    });
    await assert.rejects(service.call(users.alice, conversationId), /blocked/);
  });
});

async function seedMatchedPair() {
  const { db, users } = await seedLiveMatchDb();
  const matching = new MatchingService(db as any);
  await matching.matchAfterCall(users.alice, users.bob);
  const { conversations } = await new ChatService(db as any).listConversations(users.alice, 10);
  return {
    db,
    users,
    service: new LiveMatchService(db as any),
    conversationId: new ObjectId(conversations[0]!.id),
  };
}
