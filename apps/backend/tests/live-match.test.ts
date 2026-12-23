import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { WalletService } from "../src/lib/wallet-service.ts";

describe("live match integration", () => {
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
      region: "us-central",
      intent: "serious",
      interests: ["music", "travel"],
      idempotencyKey: "alice-live-search",
    });
    assert.equal(first.ticket.status, "searching");
    assert.equal(first.session, undefined);

    const second = await service.search({
      userId: users.bob,
      region: "us-central",
      intent: "serious",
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
    assert.equal(aliceWallet.wallet.balance, 90);
    assert.equal(aliceWallet.wallet.reservedBalance, 0);
    assert.equal(aliceWallet.wallet.lifetimeSpent, 10);
    assert.equal(bobWallet.wallet.balance, 90);
    assert.equal(bobWallet.wallet.lifetimeSpent, 10);

    unsubscribeAlice();
    unsubscribeBob();
  });

  it("cancels a searching ticket and refunds the reservation", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const ticket = await service.search({
      userId: users.alice,
      region: "us-central",
      intent: "friendship",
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
    assert.equal(wallet.wallet.balance, 100);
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
      assert.equal(wallet.wallet.balance, 100);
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
      assert.equal(wallet.balance, 100);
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
      region: "us-central",
      intent: "serious",
      interests: ["music"],
      idempotencyKey: key,
    });

  it("are free, ignore interests, and stay apart from paid searches", async () => {
    const { db, users } = await seedLiveMatchDb();
    const service = new LiveMatchService(db as any);
    const paid = await service.search({
      userId: users.alice,
      region: "us-central",
      intent: "serious",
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
      assert.equal(wallet.balance, 100);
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
      region: "us-central",
      intent: "serious",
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
    assert.equal(wallet.balance, 100);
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

  // Everyone starts with 100 delts.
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
    lookingFor: ["male"],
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
