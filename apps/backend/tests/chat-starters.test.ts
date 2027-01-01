import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import {
  learnStarters, pickStarters, possibleStarters, startersFor, type Counts, type StarterOffer,
} from "../src/lib/chat-starters.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { COLLECTIONS } from "../src/types/database.ts";

const DAY = 86_400_000;

/** The same numbers every time */
const seeded = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

const ada = { interests: ["Hiking", "DIY", "Coffee"], prompts: [] };
const ben = {
  interests: ["Coffee", "hiking", "DIY", "Falconry"],
  prompts: [{ question: "Best trip", answer: "Lisbon by train" }],
};

async function setUp() {
  const db = new InMemoryDb();
  const [a, b] = [new ObjectId(), new ObjectId()];
  for (const [userId, person, displayName] of [[a, ada, "Ada"], [b, ben, "Ben"]] as const) {
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: userId, email: displayName, status: "active", createdAt: new Date() });
    await db.collection(COLLECTIONS.PROFILES).insertOne({ userId, displayName, verificationStatus: "verified", ...person });
  }
  await new MatchingService(db as any).matchAfterCall(a, b);
  const chats = db.collection(COLLECTIONS.CONVERSATIONS);
  const chat = (await chats.findOne({})) as any;
  /** The last digits decide whether a chat learns. */
  const useId = async (end: string) => {
    const _id = new ObjectId(String(chat._id).slice(0, 20) + end);
    await chats.deleteMany({});
    await chats.insertOne({ ...chat, _id });
    return _id;
  };
  return { db, a, b, useId, service: new ChatService(db as any) };
}

describe("chat starters", () => {
  it("suggests what is about the other person, one of each kind", () => {
    const possible = possibleStarters(ada, ben);
    assert.deepEqual(possible.slice(0, 5).map(({ id }) => id),
      ["shared-food", "shared-outdoors", "shared-creative", "prompt-story", "prompt-more"]);
    assert.match(possible[1]!.text, /We both like hiking!/);
    assert.match(possible[2]!.text, /We both like DIY!/);
    assert.equal(new Set(possible.map(({ id }) => id)).size, possible.length);
    for (let seed = 1; seed < 200; seed++) {
      const ids = pickStarters(possible, new Map(), seeded(seed)).map(({ id }) => id.split("-")[0]);
      assert.equal(ids.length, 3);
      assert.ok(ids.filter((id) => id === "shared").length <= 1 && ids.filter((id) => id === "prompt").length <= 1);
    }
  });

  it("finds the suggestions that get answers", () => {
    const random = seeded(7);
    const possible = possibleStarters(ada, ben);
    const best = new Set(["owl", "song", "shared-outdoors"]);
    const counts: Counts = new Map();
    let late = 0;
    for (let i = 0; i < 4000; i++) {
      for (const { id } of pickStarters(possible, counts, random)) {
        const count = counts.get(id) ?? { shown: 0, answered: 0 };
        count.shown++;
        if (random() < (best.has(id) ? 0.2 : 0.07)) count.answered++;
        counts.set(id, count);
        if (i >= 3000 && best.has(id)) late++;
      }
    }
    assert.ok(late / 3000 > 0.7, `${late / 3000}`);
  });

  it("offers the same ones again, and notes what was sent and answered", async () => {
    const { db, a, b, useId, service } = await setUp();
    const chat = await useId("0001");
    const offered = await service.starters(a, chat);
    assert.equal(offered.length, 3);
    assert.deepEqual(await service.starters(a, chat), offered);
    const offer = async () => (await db.collection(COLLECTIONS.CHAT_STARTERS).findOne({ viewer: a })) as any;
    assert.equal((await offer()).arm, "used");
    assert.equal(JSON.stringify(await offer()).includes("Lisbon"), false);

    await service.sendMessage(a, chat, { text: offered[1]!.text, mediaIds: [], starterId: offered[1]!.id });
    assert.equal((await offer()).used, offered[1]!.id);
    await service.sendMessage(a, chat, { text: "Hello?", mediaIds: [] });
    assert.equal((await offer()).answeredAt, undefined);
    await service.sendMessage(b, chat, { text: "Hi!", mediaIds: [] });
    assert.ok((await offer()).answeredAt);
    assert.deepEqual(await service.starters(b, chat), []);

  });

  it("ignores a suggestion that was not offered or not the first message", async () => {
    const { db, a, b, useId, service } = await setUp();
    const chat = await useId("0001");
    const [first] = await service.starters(a, chat);
    await service.sendMessage(b, chat, { text: "Hey", mediaIds: [], starterId: "owl" });
    await service.sendMessage(a, chat, { text: first!.text, mediaIds: [], starterId: first!.id });
    assert.equal(await db.collection(COLLECTIONS.CHAT_STARTERS).countDocuments({ usedAt: { $exists: true } }), 0);
  });

  it("gives one chat in ten the usual ones, for both people", async () => {
    const { db, a, b, useId, service } = await setUp();
    const chat = await useId("000a");
    assert.deepEqual((await service.starters(a, chat)).map(({ id }) => id), ["shared-food", "prompt-story", "meal"]);
    await service.starters(b, chat);
    assert.equal(await db.collection(COLLECTIONS.CHAT_STARTERS).countDocuments({ arm: "control" }), 2);
  });

  it("learns only from chats that had time, and stops when members do worse", async () => {
    const db = new InMemoryDb();
    const now = new Date();
    const add = async (arm: StarterOffer["arm"], bothWrote: boolean, days: number, extra: Partial<StarterOffer> = {}) => {
      const [viewer, other, matchId] = [new ObjectId(), new ObjectId(), new ObjectId()];
      await db.collection(COLLECTIONS.MATCHES).insertOne({
        _id: matchId, participantKey: String(matchId), messageAuthors: bothWrote ? [viewer, other] : [viewer],
      });
      const shownAt = new Date(now.getTime() - days * DAY);
      await db.collection(COLLECTIONS.CHAT_STARTERS).insertOne({
        conversationId: new ObjectId(), matchId, viewer, other, starters: ["owl", "song"], arm, shownAt, ...extra,
      });
    };
    const at = (days: number) => new Date(now.getTime() - days * DAY);
    await add("used", true, 10, { used: "owl", usedAt: at(10), answeredAt: at(9) });
    await add("used", true, 10, { used: "owl", usedAt: at(10), answeredAt: at(5) });
    await add("used", true, 1, { used: "owl", usedAt: at(1), answeredAt: at(1) });
    let model = await learnStarters(db as any, now);
    assert.deepEqual(model.counts.get("owl"), { shown: 2, answered: 1 });
    assert.deepEqual(model.counts.get("song"), { shown: 2, answered: 0 });
    assert.equal(model.stopped, false);

    for (let i = 0; i < 300; i++) {
      await add("used", i % 10 < 2, 10);
      await add("control", i % 10 < 5, 10);
    }
    model = await learnStarters(db as any, now);
    assert.equal(model.stopped, true);
    assert.deepEqual([model.arms.control.total, model.arms.control.good], [300, 150]);

    // Everyone then gets the usual ones, and nothing is kept.
    const [viewer, other] = [new ObjectId(), new ObjectId()];
    const chat: any = { _id: new ObjectId("0".repeat(20) + "0001"), matchId: new ObjectId(), participants: [viewer, other] };
    assert.deepEqual((await startersFor(db as any, viewer, chat)).map(({ id }) => id), ["meal", "sunday", "for-hours"]);
    assert.equal(await db.collection(COLLECTIONS.CHAT_STARTERS).countDocuments({ viewer }), 0);
  });
});
