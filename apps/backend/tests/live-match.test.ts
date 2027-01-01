import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { liveMatchSearchSchema } from "../src/modules/live-match/schemas.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { powerHourAt } from "../src/lib/power-hour.ts";
import { WalletService } from "../src/lib/wallet-service.ts";

describe("surprise calls", () => {
  const waiting = async (service: LiveMatchService, userId: ObjectId) => {
    const { ticket } = await service.search({
      userId, mode: "random", interests: [], idempotencyKey: String(new ObjectId()),
    });
    return ticket._id;
  };
  const ringsBob = async (service: LiveMatchService, bob: ObjectId, ticketId: ObjectId) =>
    (await service.checkIn(bob, true)).surprise?.ticketId === ticketId.toString();

  it("rings nobody who did not ask for it", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    assert.deepEqual(await service.checkIn(users.bob, true), { openUntil: null, surprise: null });
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    assert.equal((await service.checkIn(users.bob, true)).surprise, null);
  });

  it("connects someone who opted in, for free and without using their free calls", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const events: string[] = [];
    const stop = liveMatchEvents.subscribe(liveMatchEvents.topicForUser(users.bob), (e) => events.push(e.type));
    assert.ok(await service.setAvailability(users.bob, 30));
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    assert.deepEqual(events, ["surprise_call"]);
    stop();
    const { surprise } = await service.checkIn(users.bob, true);
    assert.equal(surprise?.ticketId, ticketId.toString());
    assert.deepEqual(
      [surprise?.caller?.country, surprise?.caller?.interests, surprise?.caller?.verified],
      ["US", ["music", "travel"], true],
    );
    assert.doesNotMatch(JSON.stringify(surprise), /Alice|photo|coordinates|signals|ranking|reciprocal/i, "stays a surprise");
    assert.equal(await ringsBob(service, users.bob, ticketId), true, "keeps ringing");

    const ring = (await db.collection(COLLECTIONS.LIVE_AVAILABILITY).findOne({ userId: users.bob }))!.ring;
    const session = await service.answerSurprise(users.bob, ticketId);
    assert.ok(session.signals);
    assert.deepEqual(session.signals, ring.ranking.signals);
    assert.equal(session.arm, ring.ranking.arm);
    assert.equal(session.reciprocal, ring.ranking.trials.reciprocal);
    assert.equal((await service.getStatus(users.alice, ticketId)).session?.sessionId, session.sessionId);
    await assert.rejects(service.answerSurprise(users.bob, ticketId), /no longer waiting/);
    await service.handleParticipantJoined({ sessionId: session.sessionId, userId: users.alice });
    await service.handleParticipantJoined({ sessionId: session.sessionId, userId: users.bob });
    const before = (await service.allowance(users.bob)).limit;
    assert.equal((await service.allowance(users.bob)).left, before);
    assert.equal((await service.allowance(users.alice)).left, before - 1);
    assert.equal((await new WalletService(db as any).getWallet(users.bob)).wallet.balance, 30);
  });

  const cases: [string, (db: InMemoryDb, bob: ObjectId, alice: ObjectId, s: LiveMatchService) => Promise<unknown>][] = [
    ["whose app is closed", (db, bob) => db.collection(COLLECTIONS.LIVE_AVAILABILITY)
      .updateOne({ userId: bob }, { $set: { lastSeenAt: new Date(Date.now() - 13_000) } })],
    ["whose period is over", (db, bob) => db.collection(COLLECTIONS.LIVE_AVAILABILITY)
      .updateOne({ userId: bob }, { $set: { until: new Date(Date.now() - 1) } })],
    ["who switched it off", (_db, bob, _alice, s) => s.setAvailability(bob, 0)],
    ["who blocked the caller", (db, bob, alice) => new SafetyService(db as any).blockUser({ blockerUserId: bob, blockedUserId: alice })],
    ["who hid their profile", (db, bob) => db.collection(COLLECTIONS.PROFILES)
      .updateOne({ userId: bob }, { $set: { visibility: "hidden" } })],
    ["who speaks another language", (db, bob, alice) => Promise.all([
      db.collection(COLLECTIONS.PROFILES).updateOne({ userId: bob }, { $set: { languages: ["ja"] } }),
      db.collection(COLLECTIONS.PROFILES).updateOne({ userId: alice }, { $set: { languages: ["en"] } }),
    ])],
    ["who is on a call", (db, bob) => db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({
      _id: new ObjectId(), sessionId: "busy", participants: [bob, new ObjectId()], status: "active",
      joinedParticipants: [], createdAt: new Date(),
    })],
  ];
  for (const [name, change] of cases) {
    it(`does not ring someone ${name}`, async () => {
      const { db, users } = await seedLiveMatchDb();
      const service = new LiveMatchService(db as any);
      await service.setAvailability(users.bob, 60);
      await change(db, users.bob, users.alice, service);
      const ticketId = await waiting(service, users.alice);
      await service.getStatus(users.alice, ticketId);
      const entry = await db.collection(COLLECTIONS.LIVE_AVAILABILITY).findOne({ userId: users.bob });
      assert.equal(entry?.ring, undefined);
    });
  }

  it("does not connect a pair reported while the surprise call was ringing", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await service.setAvailability(users.bob, 30);
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    assert.ok(await ringsBob(service, users.bob, ticketId));
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: users.alice, reportedUserId: users.bob });
    await assert.rejects(service.answerSurprise(users.bob, ticketId), /no longer waiting/);
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 0);
  });

  it("moves on after Not now, and leaves that person alone for a while", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const cam = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(cam, "Cam", "casual", ["art"]));
    await service.setAvailability(users.bob, 60);
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    await service.setAvailability(cam, 60);
    await service.getStatus(users.alice, ticketId);
    assert.equal(await ringsBob(service, cam, ticketId), false, "one person at a time");
    await service.declineSurprise(users.bob, ticketId);
    await service.getStatus(users.alice, ticketId);
    assert.equal(await ringsBob(service, users.bob, ticketId), false);
    assert.equal(await ringsBob(service, cam, ticketId), true);
    const other = await waiting(service, users.alice);
    await service.getStatus(users.alice, other);
    assert.equal(await ringsBob(service, users.bob, other), false);
    assert.ok((await service.checkIn(users.bob, true)).openUntil, "still open afterwards");
  });

  it("switches someone off when they do not pick up", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await service.setAvailability(users.bob, 60);
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    await db.collection(COLLECTIONS.LIVE_AVAILABILITY).updateOne(
      { userId: users.bob }, { $set: { "ring.expiresAt": new Date(Date.now() - 1) } },
    );
    await assert.rejects(service.answerSurprise(users.bob, ticketId), /no longer waiting/);
    await service.getStatus(users.alice, ticketId);
    assert.equal((await service.checkIn(users.bob, true)).openUntil, null);
  });

  it("stops ringing when the caller gives up", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await service.setAvailability(users.bob, 60);
    const ticketId = await waiting(service, users.alice);
    await service.getStatus(users.alice, ticketId);
    await service.cancel({ userId: users.alice, ticketId, idempotencyKey: "gave-up-1" });
    assert.equal(await ringsBob(service, users.bob, ticketId), false);
    await assert.rejects(service.answerSurprise(users.bob, ticketId), /no longer waiting/);
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), 0);
  });

  it("does not ring for shared-interest searches", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await service.setAvailability(users.bob, 60);
    const { ticket } = await service.search({
      userId: users.alice, interests: ["music"], idempotencyKey: "interests-1",
    });
    await service.getStatus(users.alice, ticket._id);
    assert.equal(await ringsBob(service, users.bob, ticket._id), false);
  });
});

describe("live match integration", () => {
  for (const mode of ["random", "interests"] as const) {
    for (const [name, patch] of [
      ["age", { ageRange: { min: 45, max: 70 } }],
      ["gender", { lookingFor: ["non-binary"] }],
      ["distance", { maxDistance: 1 }],
    ] as const) {
      for (const member of ["alice", "bob"] as const) {
        it(`${mode === "random" ? "ignores" : "respects"} ${member}'s ${name} limit in ${mode} searches`, async () => {
          const { db, users } = await seedLiveMatchDb();
          const profiles = db.collection(COLLECTIONS.PROFILES);
          await profiles.updateOne({ userId: users.bob }, {
            $set: { location: { type: "Point", coordinates: [-97.74, 30.35] } },
          });
          await profiles.updateOne({ userId: users[member] }, { $set: patch });
          const service = new LiveMatchService(db as any);
          const search = (userId: ObjectId) => service.search({
            userId, mode, scope: "worldwide", interests: ["music"], idempotencyKey: String(userId),
          });
          await search(users.alice);
          const result = await search(users.bob);
          assert.equal(Boolean(result.session), mode === "random");
          assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments(), mode === "random" ? 1 : 0);
        });
      }
    }
  }

  it("rejects stale coordinates before charging, even after a recent profile edit", async () => {
    const { db, users } = await seedLiveMatchDb();
    await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: users.alice }, {
      $set: { locationUpdatedAt: new Date(Date.now() - 360_000), updatedAt: new Date() },
    });
    await assert.rejects(new LiveMatchService(db as any).search({
      userId: users.alice, interests: ["music"], idempotencyKey: "old-fix",
    }), /device location/);
    assert.equal((await new WalletService(db as any).getWallet(users.alice)).wallet.reservedBalance, 0);
    assert.equal(await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).countDocuments(), 0);
  });

  it("rechecks a waiting member's location after travel before claiming either ticket", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const search = (userId: ObjectId) => service.search({
      userId, mode: "interests", interests: ["music"], idempotencyKey: String(userId),
    });
    const first = await search(users.alice);
    const move = (longitude: number) => db.collection(COLLECTIONS.PROFILES).updateOne(
      { userId: users.alice },
      { $set: { location: { type: "Point", coordinates: [longitude, 30.27] }, locationUpdatedAt: new Date() } },
    );
    await move(-105);
    assert.equal((await search(users.bob)).session, undefined);
    await move(-97.74);
    assert.ok((await service.getStatus(users.alice, first.ticket._id)).session);
  });

  it("uses saved country and intent even for older clients sending defaults", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId: users.alice }, { $set: { country: "JP", intent: "friendship" } });
    const legacy = liveMatchSearchSchema.parse({
      region: "US", intent: "serious", interests: ["music"], idempotencyKey: "legacy-search",
    });
    const first = await service.search({ userId: users.alice, ...legacy });
    assert.equal(first.ticket.region, "JP");
    assert.equal(first.ticket.intent, "friendship");
    const search = (idempotencyKey: string) => service.search({
      userId: users.bob, scope: "country", interests: ["music"], idempotencyKey,
    });
    await profiles.updateOne({ userId: users.bob }, { $set: { country: "JP" } });
    assert.equal((await search("different-intent")).session, undefined);
    await profiles.updateOne({ userId: users.bob }, { $set: { country: "BR", intent: "friendship" } });
    assert.equal((await search("different-country")).session, undefined);
    await profiles.updateOne({ userId: users.bob }, { $set: { country: "JP" } });
    assert.ok((await search("same-country")).session);
  });

  it("ignores country, intent and location in free calls while blocking minors", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const search = (userId: ObjectId) => service.search({
      userId, scope: "country", mode: "random", interests: [], idempotencyKey: String(new ObjectId()),
    });
    await profiles.updateOne({ userId: users.alice }, {
      $set: { country: "KE", intent: "casual", locationUpdatedAt: new Date(0) },
    });
    await profiles.updateOne({ userId: users.bob }, { $set: { dateOfBirth: new Date() } });
    await assert.rejects(search(users.bob), /adult/);
    await profiles.updateOne({ userId: users.bob }, { $set: { dateOfBirth: new Date("1995-01-01") } });
    await search(users.alice);
    assert.equal((await search(users.bob)).session?.region, "worldwide");
  });

  it("does not send a legacy unlocated profile into the US pool or reserve delts on invalid input", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId: users.alice }, {
      $set: { location: { type: "Point", coordinates: [0, 0] }, country: "US" },
    });
    const request = { userId: users.alice, interests: ["music"], idempotencyKey: "unknown-country" };
    await assert.rejects(service.search({ ...request, scope: "country" }), /location/);
    assert.equal((await service.search({ ...request, mode: "random" })).ticket.region, "worldwide");
    await profiles.updateOne({ userId: users.alice }, {
      $set: { location: { type: "Point", coordinates: [2, 48] } },
    });
    await profiles.updateOne({ userId: users.alice }, { $unset: { intent: "" } });
    await assert.rejects(service.search(request), /looking for/);
    assert.equal((await new WalletService(db as any).getWallet(users.alice)).wallet.reservedBalance, 0);
  });

  for (const wait of [500, 6000]) {
    it(`balances topic similarity against a ${wait}ms head start`, async () => {
      const { db, users } = await seedLiveMatchDb();
      const service = new LiveMatchService(db as any);
      const third = new ObjectId();
      await db.collection(COLLECTIONS.PROFILES).insertOne(
        createProfile(third, "Cam", "serious", ["music", "art", "travel"]),
      );
      await new WalletService(db as any).ensureWallet(third);
      const search = (userId: ObjectId, interests: string[]) => service.search({
        userId, interests, idempotencyKey: String(userId),
      });
      const first = await search(users.alice, ["music", "food"]);
      await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne(
        { _id: first.ticket._id }, { $set: { createdAt: new Date(Date.now() - wait) } },
      );
      await search(users.bob, ["art", "travel"]);
      const result = await search(third, ["music", "art", "travel"]);
      const expected = wait === 500 ? users.bob : users.alice;
      assert.ok(result.session?.participants.some((id) => id.equals(expected)));
    });
  }

  it("reserves tokens, pairs compatible users, creates a session, and settles on joins", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const aliceEvents: any[] = [];
    const bobEvents: any[] = [];
    liveMatchEvents.reset();
    const unsubscribeAlice = liveMatchEvents.subscribe(
      liveMatchEvents.topicForUser(users.alice),
      (event) => aliceEvents.push(event),
    );
    const unsubscribeBob = liveMatchEvents.subscribe(
      liveMatchEvents.topicForUser(users.bob),
      (event) => bobEvents.push(event),
    );

    const first = await service.search({
      userId: users.alice,
      interests: ["music", "travel"],
      idempotencyKey: "alice-live-search",
    });
    assert.equal(first.ticket.status, "searching");
    assert.equal(first.session, undefined);

    const second = await service.search({
      userId: users.bob,
      interests: ["music", "food"],
      idempotencyKey: "bob-live-search",
    });

    assert.equal(second.ticket.status, "matched");
    assert.equal(second.session?.status, "created");
    assert.equal(second.session?.billingStatus, "reserved");
    assert.equal(second.session?.interest, "music");
    assert.equal(aliceEvents.some((event) => event.type === "session_update"), true);
    assert.equal(bobEvents.some((event) => event.type === "ticket_update"), true);

    const token = await service.createParticipantToken(
      users.alice,
      second.session!.sessionId,
    );
    assert.equal(token.provider, "development");
    assert.match(token.token, /^dev-livekit-token:/);

    const waiting = await service.handleParticipantJoined({
      sessionId: second.session!.sessionId,
      userId: users.alice,
    });
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.billingStatus, "reserved");

    const active = await service.handleParticipantJoined({
      sessionId: second.session!.sessionId,
      userId: users.bob,
    });
    assert.equal(active.status, "active");
    assert.equal(active.billingStatus, "settled");
    assert.equal(
      aliceEvents.some(
        (event) =>
          event.type === "session_update" &&
          event.session?.status === "active" &&
          event.session?.billingStatus === "settled",
      ),
      true,
    );

    const walletService = new WalletService(db as any);
    const aliceWallet = await walletService.getWallet(users.alice);
    const bobWallet = await walletService.getWallet(users.bob);
    assert.equal(aliceWallet.wallet.balance, 20);
    assert.equal(aliceWallet.wallet.reservedBalance, 0);
    assert.equal(aliceWallet.wallet.lifetimeSpent, 10);
    assert.equal(bobWallet.wallet.balance, 20);
    assert.equal(bobWallet.wallet.lifetimeSpent, 10);

    unsubscribeAlice();
    unsubscribeBob();
  });

  it("cancels a searching ticket and refunds the reservation", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const ticket = await service.search({
      userId: users.alice,
      interests: ["gaming"],
      idempotencyKey: "alice-cancel-search",
    });

    const cancelled = await service.cancel({
      userId: users.alice,
      ticketId: ticket.ticket._id,
      idempotencyKey: "alice-cancel-key",
    });
    const wallet = await new WalletService(db as any).getWallet(users.alice);

    assert.equal(cancelled.status, "cancelled");
    assert.equal(wallet.wallet.balance, 30);
    assert.equal(wallet.wallet.reservedBalance, 0);
  });

  it("starts the call from LiveKit events when both people join at once", async () => {
    const { db, users, service, session } = await seedMatchedSession();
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
    const { db, users, service, session } = await seedMatchedSession();
    await service.handleLiveKitEvent({
      event: "participant_connection_aborted",
      roomName: session.roomName,
      identity: users.alice.toString(),
    });
    assert.equal((await findSession(db, session.sessionId))?.status, "created");
  });

  it("refunds both people when one leaves before the call starts, and ignores late joins", async () => {
    const { db, users, service, session } = await seedMatchedSession();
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
    const { db, users, service, session } = await seedMatchedSession();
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

describe("random calls", () => {
  const random = (service: LiveMatchService, userId: ObjectId, key: string) =>
    service.search({
      userId,
      mode: "random",
      interests: ["music"],
      idempotencyKey: key,
    });

  it("are free, ignore interests, and stay apart from paid searches", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const paid = await service.search({
      userId: users.alice,
      interests: ["music"],
      idempotencyKey: "alice-paid-search",
    });
    assert.equal((await random(service, users.bob, "bob-random-1")).session, undefined);

    // Switching mode drops the paid search and refunds it.
    const { session } = await random(service, users.alice, "alice-random-1");
    const old = await db
      .collection(COLLECTIONS.LIVE_MATCH_TICKETS)
      .findOne({ _id: paid.ticket._id });
    assert.equal(old?.status, "cancelled");
    assert.equal(session?.billingStatus, "free");
    assert.equal(session?.interest, undefined);

    for (const userId of [users.alice, users.bob]) {
      await service.handleParticipantJoined({ sessionId: session!.sessionId, userId });
    }
    assert.equal((await findSession(db, session!.sessionId))?.status, "active");
    for (const id of [users.alice, users.bob]) {
      const { wallet } = await new WalletService(db as any).getWallet(id);
      assert.equal(wallet.balance, 30);
      assert.equal(wallet.reservedBalance, 0);
    }
  });

  it("never pair people who blocked each other or have just met", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const block = { blockerUserId: users.bob, blockedUserId: users.alice, createdAt: new Date() };
    await db.collection(COLLECTIONS.BLOCKS).insertOne(block);
    const waiting = await random(service, users.alice, "alice-blocked");
    assert.equal((await random(service, users.bob, "bob-blocked")).session, undefined);

    // Once unblocked, the next status check finds them.
    db.collection(COLLECTIONS.BLOCKS).docs.length = 0;
    const { session } = await service.getStatus(users.alice, waiting.ticket._id);
    assert.ok(session);

    await service.leave(users.alice, session.sessionId);
    await random(service, users.alice, "alice-again");
    assert.equal((await random(service, users.bob, "bob-again")).session, undefined);
  });

  it("never pair someone with a person whose app has gone quiet", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const quiet = await random(service, users.alice, "alice-quiet");
    await db
      .collection(COLLECTIONS.LIVE_MATCH_TICKETS)
      .updateOne({ _id: quiet.ticket._id }, { $set: { lastSeenAt: new Date(Date.now() - 20_000) } });
    assert.equal((await random(service, users.bob, "bob-alone-1")).session, undefined);

    // Back again: the first check finds the other person.
    assert.ok((await service.getStatus(users.alice, quiet.ticket._id)).session);
  });

  it("put each person in one call when several search at once", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const everyone = [users.alice, users.bob, new ObjectId(), new ObjectId()];
    await db
      .collection(COLLECTIONS.PROFILES)
      .insertMany(everyone.slice(2).map((id) => createProfile(id, "Extra", "casual", ["art"])));

    const tickets = await Promise.all(
      everyone.map((id, i) => random(service, id, `rush-search-${i}`)),
    );
    for (const [i, { ticket }] of tickets.entries()) {
      await service.getStatus(everyone[i]!, ticket._id);
    }
    const sessions = db.collection(COLLECTIONS.LIVE_SESSIONS).docs;
    assert.equal(sessions.length, 2);
    assert.equal(new Set(sessions.flatMap((s) => s.participants.map(String))).size, 4);
  });
});

describe("free calls a day", () => {
  const random = (service: LiveMatchService, userId: ObjectId, agreedCost?: number) =>
    service.search({
      userId, mode: "random", interests: [], agreedCost, idempotencyKey: String(new ObjectId()),
    });
  const meet = async (db: InMemoryDb, userId: ObjectId, count: number, extra = {}) => {
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany(Array.from({ length: count }, () => ({
      _id: new ObjectId(), sessionId: String(new ObjectId()), mode: "random", status: "completed",
      participants: [userId, new ObjectId()], createdAt: new Date(0), startedAt: new Date(), ...extra,
    })));
  };

  it("gives five, ten on the first day, and counts only calls that started", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    assert.equal((await service.allowance(users.alice)).limit, 5);
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: users.bob, createdAt: new Date() });
    assert.equal((await service.allowance(users.bob)).limit, 10);

    await meet(db, users.alice, 2);
    await meet(db, users.alice, 3, { startedAt: undefined });
    await meet(db, users.alice, 3, { startedAt: new Date(Date.now() - 2 * 86_400_000) });
    await meet(db, users.alice, 3, { powerHour: true });
    assert.equal((await service.allowance(users.alice)).left, 3);
  });

  it("then asks 3 delts, only from the one who used theirs up, and only with consent", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    await meet(db, users.alice, 5);
    await assert.rejects(random(service, users.alice), /costs 3 delts/);
    await random(service, users.alice, 3);
    const { session } = await random(service, users.bob);
    assert.equal(session?.billingStatus, "reserved");
    for (const userId of [users.alice, users.bob]) {
      await service.handleParticipantJoined({ sessionId: session!.sessionId, userId });
    }
    assert.equal((await findSession(db, session!.sessionId))?.billingStatus, "settled");
    const wallets = new WalletService(db as any);
    assert.equal((await wallets.getWallet(users.alice)).wallet.balance, 27);
    assert.equal((await wallets.getWallet(users.bob)).wallet.balance, 30);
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

  async function play(mode: "random" | "interests", steps: Array<typeof on>) {
    const { db, users } = await seedLiveMatchDb();
    let hour = steps[0]!;
    const service = new LiveMatchService(db as any, () => hour);
    const search = (userId: ObjectId, agreedCost?: number) => service.search({
      userId, mode, interests: ["music"], agreedCost, idempotencyKey: String(new ObjectId()),
    });
    await search(users.alice);
    hour = steps[1]!;
    const { session } = await search(users.bob);
    hour = steps[2]!;
    // Both notifications can arrive at once.
    await Promise.all([users.alice, users.bob].map((userId) =>
      service.handleParticipantJoined({ sessionId: session!.sessionId, userId })));
    const wallets = await Promise.all([users.alice, users.bob].map(async (id) => {
      const { wallet, ledgerBalance } = await new WalletService(db as any).getWallet(id);
      assert.equal(wallet.balance, ledgerBalance);
      assert.equal(wallet.reservedBalance, 0);
      return wallet.balance;
    }));
    return { service, users, search, wallets, call: await findSession(db, session!.sessionId) };
  }

  for (const [name, steps, free] of [
    ["the whole time", [on, on, on], true],
    ["when it began while both were waiting", [off, off, on], true],
    ["when only one started during it", [on, off, off], true],
    ["when only the other started during it", [off, on, off], true],
    ["not outside it", [off, off, off], false],
  ] as const) {
    it(`makes shared-interest calls free: ${name}`, async () => {
      const { wallets, call } = await play("interests", [...steps]);
      assert.equal(call?.status, "active");
      assert.equal(call?.billingStatus, free ? "free" : "settled");
      assert.deepEqual(wallets, free ? [30, 30] : [20, 20]);
    });
  }

  it("does not use up the free calls of the day", async () => {
    const { service, users } = await play("random", [on, on, on]);
    assert.equal((await service.allowance(users.alice)).left, 5);
    const usual = await play("random", [off, off, off]);
    assert.equal((await usual.service.allowance(usual.users.alice)).left, 4);
  });

  it("never charges someone who was shown a free call just before it ended", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any, () => off);
    const request = { userId: users.alice, interests: ["music"], idempotencyKey: "too-late" };
    await assert.rejects(service.search({ ...request, agreedCost: 0 }), /Power Hour has ended/);
    assert.equal((await new WalletService(db as any).getWallet(users.alice)).wallet.balance, 30);
    assert.ok((await service.search({ ...request, agreedCost: 10 })).ticket.reservationId);
  });
});

describe("staying in touch after a call", () => {
  async function talk() {
    const seeded = await seedMatchedSession();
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

async function seedMatchedSession() {
  const { db, users } = await seedLiveMatchDb();
  const service = new LiveMatchService(db as any);
  const search = (userId: ObjectId, idempotencyKey: string) =>
    service.search({
      userId,
      interests: ["music"],
      idempotencyKey,
    });
  await search(users.alice, "alice-event-search");
  const { session } = await search(users.bob, "bob-event-search");
  return { db, users, service, session: session! };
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

  it("does not ring someone who takes a break, and stops their search", async () => {
    const { db, users, service, conversationId } = await seedMatchedPair();
    await service.search({ userId: users.bob, mode: "random", interests: [], idempotencyKey: "before-the-break" } as any);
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
      mode: "random",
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

async function seedLiveMatchDb() {
  const db = new InMemoryDb();
  const users = {
    alice: new ObjectId(),
    bob: new ObjectId(),
  };
  const walletService = new WalletService(db as any);

  await db.collection(COLLECTIONS.PROFILES).insertMany([
    createProfile(users.alice, "Alice", "serious", ["music", "travel"]),
    createProfile(users.bob, "Bob", "serious", ["music", "food"]),
  ]);

  // Everyone starts with 30 delts.
  for (const userId of Object.values(users)) await walletService.ensureWallet(userId);

  return { db, users };
}

function createProfile(
  userId: ObjectId,
  displayName: string,
  intent: string,
  interests: string[],
) {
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
    intent,
    lookingFor: ["female"],
    locationUpdatedAt: now,
    ageRange: { min: 18, max: 40 },
    maxDistance: 50,
    interests,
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
