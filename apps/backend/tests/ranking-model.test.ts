import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import {
  STANDARD_CALL_WEIGHTS, STANDARD_WEIGHTS, clearlyLower, learnWeights, trainCalls, recordDecision, recordShown, scoreOf, trainRanking, weightsFor,
  type Signals,
} from "../src/lib/ranking-model.ts";
import { reciprocalScores } from "../src/lib/recommendations.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { buildParticipantKey } from "../src/lib/matching-service.ts";
import { dayOf } from "../src/lib/activity.ts";
import { profileUpdateSchema } from "../src/modules/profiles/schemas.ts";
import { InsightsService } from "../src/lib/insights-service.ts";

/** Repeatable random numbers */
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randomSignals = (roll: () => number): Signals => ({
  distance: roll(), interests: roll(), completion: 0.3 + 0.7 * roll(), verification: roll() < 0.4 ? 1 : 0,
  activity: roll(), affinity: 0.4 * roll(), collaborative: 0.4 * roll(), avoid: 0.3 * roll(), language: 0.5, related: 0, taste: 0.5,
});

/** Members who care about interests and hardly about distance, or about nothing at all. */
function swipes(roll: () => number, viewers: number, each: number, taste: Partial<Signals> | null) {
  return Array.from({ length: viewers }, (_, viewer) => {
    const picky = 2 * roll();
    return Array.from({ length: each }, (_, i) => {
      const signals = randomSignals(roll);
      const pull = taste ? scoreOf(signals, { ...STANDARD_WEIGHTS, ...taste }) / 10 - 5 : 0;
      return { viewer: String(viewer), at: i * 1000 + viewer, value: 1, signals,
        liked: roll() < 1 / (1 + Math.exp(picky - pull)) };
    });
  }).flat();
}

const profile = (userId: ObjectId, displayName: string, more = {}) => ({
  _id: new ObjectId(), userId, displayName, age: 30, gender: "male", lookingFor: ["female"], bio: "Hello",
  intent: "serious", country: "US", location: { type: "Point", coordinates: [-97.7, 30.2] },
  ageRange: { min: 18, max: 60 }, maxDistance: 50, interests: ["music"], prompts: [], photos: [], videos: [],
  verificationStatus: "verified", visibility: "active", completionScore: 80,
  createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(), ...more,
});

function discovery(db: InMemoryDb) {
  const at = (name: string) => db.collection(name) as any;
  return new DiscoveryService(at(COLLECTIONS.PROFILES), at(COLLECTIONS.MEDIA), at(COLLECTIONS.LIKES),
    at(COLLECTIONS.MATCHES), undefined, at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any);
}

describe("learned ranking", () => {
  it("finds what members care about, within limits", async () => {
    const result = await learnWeights(swipes(dice(1), 200, 40, { distance: 5, interests: 70 }));
    assert.ok(result.weights);
    assert.ok(result.weights.distance! < 0.6 * STANDARD_WEIGHTS.distance);
    assert.ok(result.weights.interests! > 1.5 * STANDARD_WEIGHTS.interests);
    assert.ok(result.learnedAccuracy! > result.standardAccuracy! + 0.02);
    for (const [name, value] of Object.entries(result.weights)) {
      const factor = value / STANDARD_WEIGHTS[name as keyof Signals];
      assert.ok(factor > 0.24 && factor < 3.01, `${name} ${factor}`);
    }
  });

  it("rarely changes anything on noise, or when the standard weights are right", async () => {
    for (const taste of [null, {}]) {
      let changed = 0;
      for (let seed = 10; seed < 30; seed++) {
        if ((await learnWeights(swipes(dice(seed), 60, 40, taste))).weights) changed++;
      }
      assert.ok(changed <= 4, `${changed} of 20`);
    }
  });

  it("waits for enough members", async () => {
    const result = await learnWeights(swipes(dice(2), 10, 40, { interests: 70, distance: 0 }));
    assert.deepEqual(result, { weights: null, standardAccuracy: null, learnedAccuracy: null });
  });

  it("goes from cards shown to weights in use, with a control group", async () => {
    const db = new InMemoryDb();
    const roll = dice(3);
    const now = Date.now();
    const rows = swipes(roll, 80, 30, { distance: 3, interests: 75 });
    const ids = new Map(rows.map((row) => [row.viewer, new ObjectId()]));
    await db.collection(COLLECTIONS.SHOWN_CARDS).insertMany(rows.map((row) => ({
      viewer: ids.get(row.viewer), candidate: new ObjectId(), signals: row.signals, arm: "standard",
      shownAt: new Date(now - 1e6), decidedAt: new Date(now - 1e6 + row.at), liked: row.liked,
    })));
    const model = await trainRanking(db as any, new Date(now));
    assert.ok(model.weights);
    const member = (end: string) => new ObjectId("a".repeat(20) + end);
    assert.equal((await weightsFor(db as any, "discovery", member("0001"))).arm, "learned");
    const control = await weightsFor(db as any, "discovery", member("000a"));
    assert.deepEqual([control.full, control.arm], [STANDARD_WEIGHTS, "holdout"]);
    const { ranking } = await new InsightsService(db as any).getAnalytics();
    assert.equal(ranking.discovery.status, "learned");
    assert.equal(ranking.discovery.examples, 2400);
    assert.equal(ranking.discovery.control.goodRate, null);
    assert.equal(ranking.calls.status, "standard");
  });

  it("remembers each card once, with the decision, and starts over when it is shown again", async () => {
    const db = new InMemoryDb();
    const [viewer, bob, carl] = [new ObjectId(), new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      profile(viewer, "Ada", { gender: "female", lookingFor: ["male"] }), profile(bob, "Bob"), profile(carl, "Carl"),
    ]);
    const service = discovery(db);
    const deck = (filters = {}) =>
      service.getDiscoveryFeed(viewer, { genders: ["male"], ...filters }, 10, undefined, true);
    const card = (candidate: ObjectId) => db.collection(COLLECTIONS.SHOWN_CARDS).findOne({ viewer, candidate });
    await deck();
    await deck();
    assert.equal(await db.collection(COLLECTIONS.SHOWN_CARDS).countDocuments(), 2);
    assert.equal((await db.collection(COLLECTIONS.PROFILES).findOne({ userId: bob }))!.timesShown, 1);
    await service.pass(viewer, bob);
    await new MatchingService(db as any).sendLike(viewer, carl, "like");
    assert.equal((await card(bob))!.liked, false);
    assert.equal((await card(carl))!.liked, true);
    await recordShown(db as any, viewer, "standard", [{ candidate: bob, signals: randomSignals(dice(4)) }]);
    assert.equal((await card(bob))!.decidedAt, undefined);
    // Someone found elsewhere was never a card.
    await recordDecision(db as any, viewer, new ObjectId(), true);
    assert.equal(await db.collection(COLLECTIONS.SHOWN_CARDS).countDocuments(), 2);
  });

  it("puts new faces, and people whose age range fits, ahead of their equals", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      profile(viewer, "Ada", { gender: "female" }),
      profile(new ObjectId(), "Out of range", { ageRange: { min: 18, max: 25 }, interests: ["a"] }),
      profile(new ObjectId(), "Seen a lot", { timesShown: 5000, interests: ["b"] }),
      profile(new ObjectId(), "New", { interests: ["c"] }),
    ]);
    const { candidates } = await discovery(db).getDiscoveryFeed(viewer, { genders: ["male"], viewerAge: 40 }, 10);
    assert.deepEqual(candidates.map((c) => c.displayName), ["New", "Seen a lot", "Out of range"]);
  });

  it("favours people who usually like someone like the viewer", async () => {
    const db = new InMemoryDb();
    const [viewer, fan, other, quiet] = Array.from({ length: 4 }, () => new ObjectId());
    for (const [from, interest] of [[fan, "music"], [other, "chess"]] as const) {
      for (let i = 0; i < 3; i++) {
        const liked = new ObjectId();
        await db.collection(COLLECTIONS.PROFILES).insertOne(profile(liked, "Liked", { interests: [interest] }));
        await db.collection(COLLECTIONS.LIKES).insertOne({
          fromUserId: from, toUserId: liked, status: "active", createdAt: new Date(),
        });
      }
    }
    const scores = await reciprocalScores(db.collection(COLLECTIONS.LIKES) as any,
      db.collection(COLLECTIONS.PROFILES) as any, viewer!, ["music"], [fan!, other!, quiet!]);
    assert.ok(scores.get(String(fan))! > 0 && scores.get(String(other))! < 0);
    assert.equal(scores.has(String(quiet)), false);
  });
});

describe("better outcomes", () => {
  const DAY = 86_400_000;
  const signals = randomSignals(dice(5));

  it("counts two-way chats and long calls as good, and blocks and reports as bad", async () => {
    const db = new InMemoryDb();
    const now = new Date();
    const viewer = new ObjectId();
    const add = async (match?: { writers: number }) => {
      const candidate = new ObjectId();
      await db.collection(COLLECTIONS.SHOWN_CARDS).insertOne({
        viewer, candidate, signals, arm: "learned", shownAt: now, decidedAt: now, liked: true });
      if (match) await db.collection(COLLECTIONS.MATCHES).insertOne({ status: "active",
        participantKey: buildParticipantKey(viewer, candidate), writers: [viewer, candidate].slice(0, match.writers) });
      return candidate;
    };
    await add();
    await add({ writers: 1 });
    await add({ writers: 2 });
    const called = await add({ writers: 1 });
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({ participants: [called, viewer],
      status: "completed", mode: "direct", endedAt: now, durationSeconds: 400 });
    const blocker = await add({ writers: 2 });
    await db.collection(COLLECTIONS.BLOCKS).insertOne({ blockerUserId: blocker, blockedUserId: viewer, createdAt: now });
    const reported = await add();
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: viewer, reportedUserId: reported, createdAt: now });
    const { arms } = await trainRanking(db as any, now);
    assert.deepEqual(arms!.learned, { total: 6, good: 2, matches: 4, likes: 6, bad: 2 });
  });

  it("knows when both people wrote", async () => {
    const db = new InMemoryDb();
    const [ada, bob] = [new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.PROFILES).insertMany([profile(ada, "Ada"), profile(bob, "Bob")]);
    const match = await new MatchingService(db as any).matchAfterCall(ada, bob);
    const chat = new ChatService(db as any);
    const conversation = await chat.ensureConversationForMatch(match);
    const writers = async () => (await db.collection(COLLECTIONS.MATCHES).findOne({ _id: match._id }))!.writers.length;
    for (let i = 0; i < 2; i++) await chat.recordCall(conversation, ada, `call-${i}`);
    assert.equal(await writers(), 1);
    await chat.recordCall(conversation, bob, "call-back");
    assert.equal(await writers(), 2);
  });

  it("goes back to the standard weights when members return less", async () => {
    for (const [backLearned, stopped] of [[60, "returns"], [118, null]] as const) {
      const db = new InMemoryDb();
      const now = new Date();
      const swiped = new Date(+now - 10 * DAY);
      const rows = swipes(dice(3), 240, 20, { distance: 3, interests: 75 });
      const ids = new Map(rows.map((row) => [row.viewer, new ObjectId()]));
      await db.collection(COLLECTIONS.SHOWN_CARDS).insertMany(rows.map((row) => ({
        viewer: ids.get(row.viewer), candidate: new ObjectId(), signals: row.signals, liked: row.liked,
        arm: Number(row.viewer) < 120 ? "learned" : "holdout", decidedAt: new Date(+swiped + row.at) })));
      const back = [...ids].filter(([i]) => Number(i) < backLearned || Number(i) >= 122);
      await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertMany([
        ...back.map(([, userId]) => ({ userId, day: dayOf(new Date(+swiped + 3 * DAY)) })),
        // The same day does not count, nor does the second week.
        ...[...ids.values()].flatMap((userId) => [0, 9].map((d) => ({ userId, day: dayOf(new Date(+swiped + d * DAY)) }))),
      ]);
      const model = await trainRanking(db as any, now);
      assert.equal(model.arms!.learned.returned, backLearned);
      assert.equal(model.stopped, stopped);
      assert.equal(Boolean(model.weights), !stopped);
    }
  });

  it("does not stop for a small group or a small difference", () => {
    assert.equal(clearlyLower({ of: 50, count: 0 }, { of: 5000, count: 2500 }), false);
    assert.equal(clearlyLower({ of: 1000, count: 480 }, { of: 1000, count: 500 }), false);
    assert.equal(clearlyLower({ of: 1000, count: 400 }, { of: 1000, count: 500 }), true);
  });
});

describe("smarter live calls", () => {
  async function room(...members: { interests: string[]; languages?: string[] }[]) {
    const db = new InMemoryDb();
    const ids = members.map(() => new ObjectId());
    await db.collection(COLLECTIONS.PROFILES).insertMany(members.map((more, i) => profile(ids[i]!, `P${i}`, {
      gender: "female", dateOfBirth: new Date("1995-01-01"), locationUpdatedAt: new Date(), ...more })));
    const service = new LiveMatchService(db as any, () => ({ active: true }) as any);
    const search = (i: number, mode: "random" | "interests" = "random") => service.search({
      userId: ids[i]!, mode, scope: "worldwide", interests: mode === "random" ? [] : ["music"],
      idempotencyKey: String(new ObjectId()) });
    const met = (a: number, b: number, more: object) => db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({
      participants: [ids[a], ids[b]], status: "completed", createdAt: new Date(Date.now() - 3_600_000), ...more });
    return { db, ids, service, search, met };
  }
  const learned = (db: InMemoryDb, weights: object | null = STANDARD_CALL_WEIGHTS) =>
    db.collection(COLLECTIONS.RANKING_MODELS).insertOne({ _id: "calls", weights, typical: 10 } as any);
  const busy = (db: InMemoryDb) => db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).insertMany(
    Array.from({ length: 20 }, () => ({ mode: "random", status: "matched", createdAt: new Date() })));
  /** One search in ten is in the control group, by the id of its ticket. */
  const isControl = (ticket: { _id: ObjectId }) => parseInt(String(ticket._id).slice(-4), 16) % 10 === 0;

  it("learns from both sides of earlier calls, leaving out the unclear ones", async () => {
    const db = new InMemoryDb();
    const roll = dice(7);
    const now = Date.now();
    const members = Array.from({ length: 80 }, () => new ObjectId());
    const calls = Array.from({ length: 1600 }, (_, i) => {
      const values = { topics: roll(), history: roll(), collaborative: roll(), affinity: roll(), language: 0.5 };
      const good = roll() < 1 / (1 + Math.exp(3 - 6 * values.affinity));
      return { participants: [members[i % 80], members[(i * 7 + 1 + Math.floor(roll() * 78)) % 80]], mode: "random",
        status: "completed", signals: values, arm: "standard", durationSeconds: good ? 400 : 20,
        startedAt: new Date(now - 1e8), endedAt: new Date(now - 1e8 + i * 1000) };
    });
    calls.push({ ...calls[0]!, durationSeconds: 100 });
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany(calls);
    const model = await trainCalls(db as any, new Date(now));
    assert.equal(model.examples, 3200);
    assert.ok(model.weights!.affinity! > 2 * STANDARD_CALL_WEIGHTS.affinity);
    assert.ok(model.typical! > 0);
    // Calls picked with learned weights do not raise the bar for the next ones.
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany(calls.map((call) => ({ ...call, arm: "learned",
      signals: { topics: 1, history: 1, collaborative: 1, affinity: 1, language: 1 } })));
    const { weights, typical } = await trainCalls(db as any, new Date(now));
    const scores = calls.map((call) => scoreOf(call.signals, weights ?? STANDARD_CALL_WEIGHTS)).sort((a, b) => a - b);
    assert.equal(typical, scores[Math.floor(scores.length / 2)]);
  });

  it("stores why two people met, without sending it to the app", async () => {
    const { db, search } = await room({ interests: ["music"] }, { interests: ["music"] });
    await search(0);
    const { session } = await search(1);
    const stored = await db.collection(COLLECTIONS.LIVE_SESSIONS).findOne({ _id: session!._id });
    assert.equal(stored!.arm, "standard");
    assert.ok(stored!.signals.topics > 0.9);
    const { serializeSession } = await import("../src/lib/live-match-events.ts");
    assert.equal("signals" in serializeSession(session!), false);
  });

  it("waits one check for a better match, only at busy times and only once learned", async () => {
    for (const [name, prepare] of [
      ["quiet", async (db: InMemoryDb) => { await learned(db); }],
      ["nothing learned", async (db: InMemoryDb) => { await learned(db, null); await busy(db); }],
    ] as const) {
      const { db, search } = await room({ interests: ["chess"] }, { interests: ["music"] });
      await prepare(db);
      await search(0);
      assert.ok((await search(1)).session, name);
    }
    const seen = { control: 0, held: 0 };
    while (!seen.control || !seen.held) {
      const { db, ids, service, search } = await room({ interests: ["chess"] }, { interests: ["music"] });
      await learned(db);
      await busy(db);
      const first = await search(0);
      const second = await search(1);
      if (isControl(second.ticket)) {
        assert.ok(second.session);
        seen.control++;
        continue;
      }
      assert.equal(second.session, undefined);
      await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne(
        { _id: first.ticket._id }, { $set: { createdAt: new Date(Date.now() - 4_000) } });
      assert.ok((await service.getStatus(ids[1]!, second.ticket._id)).session);
      seen.held++;
    }
  });

  it("does not hold back a good match", async () => {
    const { db, search } = await room({ interests: ["music"] }, { interests: ["music"] });
    await learned(db);
    await busy(db);
    await search(0);
    assert.ok((await search(1)).session);
  });

  it("brings back someone who was skipped only if nobody else is there, and never for delts", async () => {
    const same = { interests: ["music"] };
    const { ids, search, met } = await room(same, same, { interests: ["chess"] });
    await met(0, 1, { decisions: { [String(ids[0])]: "skip" } });
    // Paid searches first: these two do not meet.
    await search(1, "interests");
    assert.equal((await search(0, "interests")).session, undefined);
    await search(1);
    assert.ok((await search(0)).session, "nobody else");

    const next = await room(same, same, { interests: ["chess"] });
    await next.db.collection(COLLECTIONS.BLOCKS).insertOne({ blockerUserId: next.ids[1], blockedUserId: next.ids[2] });
    await next.met(0, 1, { decisions: { [String(next.ids[1])]: "skip" } });
    await next.search(1);
    await next.search(2);
    const { session } = await next.search(0);
    assert.ok(session!.participants.some((id) => id.equals(next.ids[2]!)));
  });

  describe("and languages", () => {
    const speaks = (...languages: string[]) => ({ interests: ["music"], languages });
    const wait = (db: InMemoryDb, ticket: { _id: ObjectId }, ms: number) =>
      db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).updateOne(
        { _id: ticket._id }, { $set: { createdAt: new Date(Date.now() - ms) } });

    it("finds someone to talk to first, even if someone else waited longer", async () => {
      const { db, ids, search } = await room(speaks("ja"), speaks("fr", "en"), speaks("en", "es"));
      const first = await search(0);
      await wait(db, first.ticket, 7_000);
      assert.equal((await search(1)).session, undefined);
      const { session } = await search(2);
      assert.ok(session!.participants.some((id) => id.equals(ids[1]!)));
    });

    it("lets a surprise call go ahead without a common language after eight seconds", async () => {
      const { db, ids, service, search } = await room(speaks("ja"), speaks("fr"));
      const { ticket } = await search(0);
      assert.equal((await search(1)).session, undefined);
      await wait(db, ticket, 8_000);
      assert.ok((await service.getStatus(ids[0]!, ticket._id)).session);
    });

    it("never sells a call without one, and does not hold back people who have not said", async () => {
      const apart = await room(speaks("ja"), speaks("fr"));
      const { ticket } = await apart.search(0, "interests");
      await wait(apart.db, ticket, 60_000);
      assert.equal((await apart.search(1, "interests")).session, undefined);
      for (const mode of ["random", "interests"] as const) {
        const unknown = await room(speaks("ja"), { interests: ["music"] });
        await unknown.search(0, mode);
        assert.ok((await unknown.search(1, mode)).session, mode);
      }
    });
  });

  it("puts people the viewer can talk to first in discovery, leaving the score alone", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      profile(viewer, "Ada", { gender: "female", languages: ["en"] }),
      profile(new ObjectId(), "Different", { languages: ["ja"], interests: ["a"] }),
      profile(new ObjectId(), "Unknown", { interests: ["b"] }),
      profile(new ObjectId(), "Shared", { languages: ["de", "en"], interests: ["c"] }),
    ]);
    const { candidates } = await discovery(db).getDiscoveryFeed(viewer, { genders: ["male"] }, 10);
    assert.deepEqual(candidates.map((c) => c.displayName), ["Shared", "Unknown", "Different"]);
    assert.equal(new Set(candidates.map((c) => c.matchScore)).size, 1);
    assert.deepEqual(candidates[0]!.languages, ["de", "en"]);
  });

  it("accepts language codes only", () => {
    const parse = (languages: string[]) => profileUpdateSchema.safeParse({ languages });
    assert.deepEqual(parse(["EN", "en", "yue"]).data?.languages, ["en", "yue"]);
    assert.deepEqual(parse([]).data?.languages, []);
    assert.equal(parse(["English"]).success, false);
    assert.equal(parse(["en", "fr", "de", "es", "it", "pt"]).success, false);
  });

  it("never pairs people after a report", async () => {
    const { db, ids, search } = await room({ interests: ["music"] }, { interests: ["music"] });
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: ids[1], reportedUserId: ids[0], createdAt: new Date() });
    await search(0);
    assert.equal((await search(1)).session, undefined);
  });
});
