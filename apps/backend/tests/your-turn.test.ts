import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { trainTurns, TURN_WEIGHTS, yourTurn } from "../src/lib/your-turn.ts";
import { COLLECTIONS } from "../src/types/database.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const shown = () => 0.5;

async function setUp(count = 1) {
  const db = new InMemoryDb() as any;
  const at = (name: string) => db.collection(name);
  const me = new ObjectId();
  const others = Array.from({ length: count }, () => new ObjectId());
  for (const userId of [me, ...others]) {
    await at(COLLECTIONS.USERS).insertOne({ _id: userId, email: String(userId), status: "active", createdAt: new Date() });
    await at(COLLECTIONS.PROFILES).insertOne({
      userId, displayName: "X", verificationStatus: "verified", interests: [], lastActiveAt: new Date(),
    });
  }
  const service = new ChatService(db);
  const chats: ObjectId[] = [];
  for (const other of others) {
    const match = await new MatchingService(db).matchAfterCall(me, other);
    chats.push((await at(COLLECTIONS.CONVERSATIONS).findOne({ matchId: match._id }))._id);
  }
  /** Makes what was written last that old. */
  const age = async (chat: ObjectId, ms: number) => {
    const when = new Date(Date.now() - ms);
    const { lastMessageId } = await at(COLLECTIONS.CONVERSATIONS).findOne({ _id: chat });
    await at(COLLECTIONS.CONVERSATIONS).updateOne({ _id: chat }, { $set: { lastMessageAt: when } });
    await at(COLLECTIONS.MESSAGES).updateOne({ _id: lastMessageId }, { $set: { createdAt: when } });
  };
  const write = async (from: ObjectId, chat: ObjectId, ago = 0) => {
    await service.sendMessage(from, chat, { text: "Hello", mediaIds: [] } as any);
    if (ago) await age(chat, ago);
  };
  const all = () => at(COLLECTIONS.CONVERSATIONS).find({}).toArray();
  const turns = async (random = shown, now = new Date()) => (await yourTurn(db, me, await all(), now, random)).map(String);
  return { db, at, me, others, chats, service, age, write, turns };
}

describe("your turn", () => {
  it("brings back a chat once the other person waited a day, until it is answered", async () => {
    const { at, me, others: [ben], chats: [chat], write, age, turns } = await setUp();
    assert.deepEqual(await turns(), []);
    await write(ben!, chat!);
    assert.deepEqual(await turns(), []);
    await age(chat!, 15 * DAY);
    assert.deepEqual(await turns(), []);
    await age(chat!, 2 * DAY);
    assert.deepEqual(await turns(), [String(chat)]);
    // The same one again, without a second note.
    assert.deepEqual(await turns(), [String(chat)]);
    assert.equal(await at(COLLECTIONS.CHAT_TURNS).countDocuments(), 1);
    await write(me, chat!, 2 * DAY);
    assert.deepEqual(await turns(), []);
    await write(ben!, chat!);
    const [turn] = await at(COLLECTIONS.CHAT_TURNS).find({}).toArray();
    assert.ok(turn.answeredAt && turn.wentOnAt);
  });

  it("does not hurry anyone to answer someone who takes a break", async () => {
    const { at, others: [ben], chats: [chat], write, turns } = await setUp();
    await write(ben!, chat!, 2 * DAY);
    assert.deepEqual(await turns(), [String(chat)]);
    await at(COLLECTIONS.USERS).updateOne({ _id: ben }, { $set: { pausedAt: new Date() } });
    assert.deepEqual(await turns(), []);
  });

  it("counts calling back as an answer", async () => {
    const { at, me, others: [ben], chats: [chat], write, service, turns } = await setUp();
    await write(ben!, chat!, 2 * DAY);
    assert.equal((await turns()).length, 1);
    await service.recordCall(await at(COLLECTIONS.CONVERSATIONS).findOne({ _id: chat }), me, "call-back");
    assert.ok((await at(COLLECTIONS.CHAT_TURNS).findOne({ conversationId: chat })).answeredAt);
  });

  it("gives up after three days", async () => {
    const { others: [ben], chats: [chat], write, turns } = await setUp();
    await write(ben!, chat!, 2 * DAY);
    assert.equal((await turns()).length, 1);
    assert.equal((await turns(shown, new Date(Date.now() + 2 * DAY))).length, 1);
    assert.equal((await turns(shown, new Date(Date.now() + 4 * DAY))).length, 0);
  });

  it("leaves out calls, deleted messages and possible scammers", async () => {
    const { at, others: [ben, cat, dan], chats: [called, deleted, scam], write, age, service, turns } = await setUp(3);
    const first = await at(COLLECTIONS.CONVERSATIONS).findOne({ _id: called });
    await service.recordCall(first, ben!, "session");
    await age(called!, 2 * DAY);
    await write(cat!, deleted!, 2 * DAY);
    await at(COLLECTIONS.MESSAGES).updateOne({ senderId: cat }, { $set: { deletedAt: new Date() } });
    await write(dan!, scam!, 2 * DAY);
    await at(COLLECTIONS.SCAM_RISKS).insertOne({ userId: dan, open: true });
    assert.deepEqual(await turns(), []);
  });

  it("brings back three at most, the liveliest first, and tells only the one whose turn it is", async () => {
    const { me, others, chats, write, service } = await setUp(5);
    for (const [i, chat] of chats.entries()) await write(others[i]!, chat, (i + 2) * DAY);
    await write(me, chats[4]!);
    await write(others[4]!, chats[4]!, 6 * DAY);
    const random = Math.random;
    Math.random = shown;
    try {
      const list = (await service.listConversations(me, 20)).conversations;
      const marked = list.filter((item) => item.yourTurn).sort((a, b) => a.yourTurn! - b.yourTurn!);
      assert.deepEqual(marked.map((item) => item.id), [chats[4], chats[0], chats[1]].map(String));
      assert.deepEqual(marked.map((item) => item.yourTurn), [1, 2, 3]);
      const theirs = (await service.listConversations(others[0]!, 20)).conversations;
      assert.ok(theirs.every((item) => item.yourTurn === undefined));
    } finally {
      Math.random = random;
    }
  });

  it("notes the control group without bringing it back", async () => {
    const { at, others: [ben], chats: [chat], write, turns } = await setUp();
    await write(ben!, chat!, 2 * DAY);
    assert.deepEqual(await turns(() => 0.05), []);
    assert.equal((await at(COLLECTIONS.CHAT_TURNS).findOne({})).arm, "control");
    assert.deepEqual(await turns(), []);
  });

  /** Every member has six waiting chats. Whether one is answered depends on "answers". */
  async function history(db: any, answers: (signals: Record<string, number>, arm: string) => number) {
    let seed = 5;
    const roll = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const docs: any[] = [];
    for (let member = 0; member < 300; member++) {
      const viewer = new ObjectId();
      for (let i = 0; i < 6; i++) {
        const signals = Object.fromEntries(Object.keys(TURN_WEIGHTS).map((name) => [name, roll()]));
        const shownAt = new Date(Date.now() - 7 * DAY - roll() * 40 * DAY);
        const arm = i === 0 ? "control" : "used";
        docs.push({
          _id: new ObjectId(), viewer, other: new ObjectId(), conversationId: new ObjectId(), messageId: new ObjectId(),
          signals, score: 0, arm, shownAt,
          ...(roll() < answers(signals, arm) ? { answeredAt: new Date(shownAt.getTime() + HOUR) } : {}),
        });
      }
    }
    await db.collection(COLLECTIONS.CHAT_TURNS).insertMany(docs);
  }

  it("learns which chats get an answer", async () => {
    const { db } = await setUp();
    await history(db, (signals) => (signals.both! > 0.5 ? 0.7 : 0.1));
    const model = await trainTurns(db);
    assert.ok(model.weights && !model.stopped, JSON.stringify(model));
    assert.ok(model.weights!.both! > 1.5 * TURN_WEIGHTS.both && model.weights!.recent! < TURN_WEIGHTS.recent);
    assert.ok(model.learnedAccuracy! > model.standardAccuracy!);
  });

  it("is switched off when fewer are answered with it", async () => {
    const { db, others: [ben], chats: [chat], write, turns } = await setUp();
    await history(db, (_, arm) => (arm === "used" ? 0.1 : 0.4));
    assert.equal((await trainTurns(db)).stopped, true);
    await write(ben!, chat!, 2 * DAY);
    assert.deepEqual(await turns(), []);
    const { ranking } = (await new InsightsService(db).getAnalytics()) as any;
    assert.equal(ranking.yourTurn.status, "stopped");
    assert.equal(ranking.yourTurn.chats, 1500);
  });
});
