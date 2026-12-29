import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import {
  STANDARD_WEIGHTS, learnWeights, recordDecision, recordShown, scoreOf, trainRanking, weightsFor,
  type Signals,
} from "../src/lib/ranking-model.ts";
import { reciprocalScores } from "../src/lib/recommendations.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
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
  activity: roll(), affinity: 0.4 * roll(), collaborative: 0.4 * roll(), avoid: 0.3 * roll(),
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
    assert.ok(result.weights.distance < 0.6 * STANDARD_WEIGHTS.distance);
    assert.ok(result.weights.interests > 1.5 * STANDARD_WEIGHTS.interests);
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
    assert.equal((await weightsFor(db as any, member("0001"))).arm, "learned");
    const control = await weightsFor(db as any, member("000a"));
    assert.deepEqual(control, { weights: STANDARD_WEIGHTS, arm: "holdout" });
    const { ranking } = await new InsightsService(db as any).getAnalytics();
    assert.equal(ranking.learned, true);
    assert.equal(ranking.decisions, 2400);
    assert.equal(ranking.holdoutMatchRate, null);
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
