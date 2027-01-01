import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import {
  STANDARD_CALL_WEIGHTS, STANDARD_WEIGHTS, clearlyLower, learnWeights, trainCalls, recordDecision, recordShown, scoreOf, trainRanking, weightsFor,
  recordView, type Signals,
} from "../src/lib/ranking-model.ts";
import { reciprocalScores } from "../src/lib/recommendations.ts";
import { conversationFit, liveConversationFit } from "../src/lib/conversation-fit.ts";
import { bestPartner } from "../src/lib/queue-pairing.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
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
  reciprocal: 0, conversation: 0, mutual: 0, availability: 0, rhythm: 0, fatigue: 0,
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
    at(COLLECTIONS.MATCHES), new SafetyService(db as any), at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any);
}

describe("learned ranking", () => {
  it("rejects a pairwise win when the one conversation drops from first to fifth", async () => {
    const rows = Array.from({ length: 100 }, (_, viewer) => Array.from({ length: 50 }, (_, i) => {
      const j = i % 10;
      const signals = j === 0 ? { distance: 1, interests: 0.1 }
        : j % 2 ? { distance: 0.9, interests: 0.05 } : { distance: 0.3, interests: 0.75 };
      return { viewer: String(viewer), at: i * 1000 + viewer, deck: Math.floor(i / 10),
        liked: j % 2 === 0, value: j === 0 ? 4 : 1, signals };
    })).flat();
    const result = await learnWeights(rows);
    assert.ok(result.learnedAccuracy! > result.standardAccuracy!);
    assert.equal(result.weights, null);
    assert.ok(result.topThree!.standard > 0.33);
    assert.equal(result.topThree!.learned, 0);
    assert.equal(result.topThree!.members, 100);
  });

  it("brings eligible incoming likes beyond the cutoff into a crowded deck only once", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    const fan = new ObjectId();
    const reported = new ObjectId();
    const far = new ObjectId();
    const older = { updatedAt: new Date(0), interests: ["Pottery", "Tennis", "Sushi"] };
    const at = db.collection(COLLECTIONS.PROFILES);
    await at.insertMany([
      profile(viewer, "Viewer", { ...older, gender: "female" }),
      ...Array.from({ length: 120 }, (_, i) => profile(new ObjectId(), String(i), { interests: ["Gaming"] })),
      profile(fan, "Aligned", older), profile(reported, "Reported", older),
      profile(far, "Far", { ...older, location: { type: "Point", coordinates: [4, 54] } }),
    ]);
    await db.collection(COLLECTIONS.LIKES).insertMany([fan, reported, far].map((fromUserId) =>
      ({ fromUserId, toUserId: viewer, status: "active", createdAt: new Date() })));
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: viewer, reportedUserId: reported });
    const service = discovery(db);
    const deck = () => service.getDiscoveryFeed(viewer, {
      viewerGender: "female", genders: ["male"], location: { type: "Point", coordinates: [-97.7, 30.2] },
      maxDistance: 50,
    }, 10, undefined, true);
    const { candidates } = await deck();
    assert.equal(candidates[0]!.displayName, "Aligned");
    assert.equal(new Set(candidates.map((p) => p.userId)).size, 10);
    assert.ok(!candidates.some((p) => ["Far", "Reported"].includes(p.displayName)));
    await service.pass(viewer, fan);
    assert.ok(!(await deck()).candidates.some((p) => p.displayName === "Aligned"));
  });

  it("finds a favorite outside the pool without a direct like and explores underexposed people", async () => {
    const db = new InMemoryDb();
    const [viewer, liked, favorite, unseen] = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
    const older = { updatedAt: new Date(0), timesViewed: 500 };
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      profile(viewer, "Viewer", { gender: "female", interests: ["Music"] }),
      profile(liked, "Seed", { interests: ["Pottery"] }),
      ...Array.from({ length: 120 }, (_, i) => profile(new ObjectId(), String(i), { interests: ["Gaming"], timesViewed: 500 })),
      profile(favorite, "Favorite", { ...older, interests: ["Pottery"] }),
      profile(unseen, "Unseen", { ...older, timesViewed: 0, interests: ["Running"] }),
    ]);
    await db.collection(COLLECTIONS.LIKES).insertOne({ fromUserId: viewer, toUserId: liked, status: "active", createdAt: new Date() });
    const { candidates } = await discovery(db).getDiscoveryFeed(viewer, {}, 10, undefined, true);
    assert.deepEqual(candidates.slice(0, 2).map((p) => p.displayName), ["Favorite", "Unseen"]);
  });

  it("uses stated intent immediately without overriding an explicit filter", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      profile(viewer, "Viewer"), profile(new ObjectId(), "Other", { intent: "casual" }), profile(new ObjectId(), "Same"),
    ]);
    const service = discovery(db);
    const { candidates } = await service.getDiscoveryFeed(viewer, {});
    assert.equal(candidates[0]!.displayName, "Same");
    assert.equal(candidates[0]!.matchScore, candidates[1]!.matchScore);
    assert.deepEqual((await service.getDiscoveryFeed(viewer, { intent: "casual" })).candidates.map((c) => c.displayName), ["Other"]);
  });

  it("learns changing personal outcomes without reacting to one failure or suppressing stated interests", () => {
    const now = Date.now();
    const examples = (tag: string, days: number, success: boolean) =>
      Array.from({ length: 3 }, () => ({ interests: [tag, tag], at: new Date(now - days * 86400000), success }));
    const history = [...examples("music", 42, false), ...examples("Music", 2, true),
      ...examples("chess", 2, false), ...examples("dance", 2, false).slice(0, 1)];
    const score = conversationFit([], history, now);
    assert.ok(score(["music"]) > 0);
    assert.ok(score(["Chess"]) < 0);
    assert.equal(score(["dance"]), 0);
    assert.equal(conversationFit(["chess"], history, now)(["chess"]), 0);
    assert.equal(conversationFit([], examples("music", 0, true), now)(["music"]), 0);
    assert.equal(conversationFit([], history, now + 61 * 86400000)(["music"]), 0);
  });

  it("uses conversation outcomes only in private ordering and respects the trial control", async () => {
    const db = new InMemoryDb();
    const [used, control] = [44, 4].map((v) => new ObjectId(v.toString(16).padStart(24, "0")));
    const at = new Date(Date.now() - 3 * 86400000);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    for (const viewer of [used!, control!]) {
      await profiles.insertOne(profile(viewer, "Viewer", { gender: "female", interests: ["Other"] }));
      for (let i = 0; i < 6; i++) {
        const partner = new ObjectId();
        await profiles.insertOne(profile(partner, "Partner", { gender: "other", interests: [i < 3 ? "A" : "B"] }));
        await db.collection(COLLECTIONS.MATCHES).insertOne({
          status: "active", participants: [viewer, partner], matchedAt: at, lastMessageAt: at,
          messageAuthors: i < 3 ? [viewer, partner] : [viewer],
        });
      }
    }
    const person = (name: string, date: number) => profile(new ObjectId(), name, {
      interests: [name], lastActiveAt: new Date(0), updatedAt: new Date(date),
    });
    await profiles.insertMany([person("B", 200), person("A", 100)]);
    const deck = async (viewer: ObjectId) =>
      (await discovery(db).getDiscoveryFeed(viewer, { genders: ["male"] }, 2, undefined, true)).candidates;
    const personalized = await deck(used!);
    assert.deepEqual(personalized.map((c) => c.displayName), ["A", "B"]);
    assert.deepEqual(await deck(control!), [...personalized].reverse());
    assert.doesNotMatch(JSON.stringify(personalized), /conversation|messageAuthors|signals/);
  });

  it("requires three distinct negative experiences and protects stated topics", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.insertOne(profile(viewer, "Viewer", { gender: "female", interests: ["Chess"] }));
    const candidate = new ObjectId();
    await profiles.insertOne(profile(candidate, "Candidate", { interests: ["Jazz", "Chess"] }));
    const matchedAt = new Date(Date.now() - 10 * 86400000);
    const score = async () => {
      await discovery(db).getDiscoveryFeed(viewer, { genders: ["male"] }, 5, undefined, true);
      return (await db.collection(COLLECTIONS.SHOWN_CARDS).findOne({ viewer, candidate }))!.signals.avoid;
    };
    for (const kind of ["unmatch", "no reply", "feedback"]) {
      const other = new ObjectId();
      await profiles.insertOne(profile(other, "Past", { gender: "other", interests: ["Jazz", "Chess"] }));
      await db.collection(COLLECTIONS.MATCHES).insertOne({
        participants: [viewer, other], status: kind === "unmatch" ? "unmatched" : "active", matchedAt,
        ...(kind === "unmatch" ? { unmatchedBy: viewer, unmatchedAt: new Date(+matchedAt + 1000) }
          : kind === "no reply" ? { messageAuthors: [viewer], lastMessageAt: matchedAt }
          : { feedback: { [String(viewer)]: { enjoyed: false, at: matchedAt } } }),
      });
      if (kind !== "feedback") assert.equal(await score(), 0);
    }
    assert.ok(await score() > 0);
    await profiles.updateOne({ userId: candidate }, { $set: { interests: ["Chess"] } });
    assert.equal(await score(), 0);
  });

  it("counts only confirmed front views and preserves a decision during stale refresh", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    const cards = Array.from({ length: 5 }, () => ({ candidate: new ObjectId(), signals: randomSignals(dice(17)) }));
    const now = new Date();
    const served = new Date(+now - 2 * 86400000);
    await recordShown(db as any, viewer, "standard", cards, {}, served);
    for (const i of [0, 1, 3]) await recordView(db as any, viewer, cards[i]!.candidate, served);
    const candidate = cards[0]!.candidate;
    await recordDecision(db as any, viewer, candidate, true, new Date(+served + 100));
    await recordShown(db as any, viewer, "learned", [...cards].reverse(), {}, new Date(+served + 50));
    await db.collection(COLLECTIONS.MATCHES).insertOne({
      participantKey: buildParticipantKey(viewer, candidate), status: "active", messageAuthors: [viewer, candidate],
    });
    const result = await trainRanking(db as any, now);
    assert.deepEqual(result.frontViews, { viewed: 2, good: 1 });
    assert.equal(result.examples, 1);
  });

  function likesOnly(seed: number, strength: number) {
    const roll = dice(seed);
    return Array.from({ length: 100 }, (_, viewer) => Array.from({ length: 30 }, (_, i) => {
      const reciprocal = roll() - 0.5;
      const replied = roll() < 0.5 + strength * reciprocal;
      return { viewer: String(viewer), at: i * 1000 + viewer, liked: true, value: replied ? 4 : 1,
        signals: { distance: roll(), reciprocal } };
    })).flat();
  }

  it("learns which likes become conversations, even when everyone liked every card", { timeout: 30_000 }, async (t) => {
    let standard = 0, learned = 0, falseStarts = 0;
    for (let seed = 304; seed < 314; seed++) {
      const result = await learnWeights(likesOnly(seed, 0.9));
      assert.ok(result.weights);
      assert.ok(result.weights.reciprocal! > STANDARD_WEIGHTS.reciprocal);
      standard += result.standardAccuracy! / 10;
      learned += result.learnedAccuracy! / 10;
      if ((await learnWeights(likesOnly(seed, 0))).weights) falseStarts++;
    }
    t.diagnostic(JSON.stringify({ standard, learned, falseStarts }));
    assert.ok(learned > standard + 0.08);
    assert.ok(falseStarts <= 1);
  });

  it("does not learn from tied outcomes or split tied timestamps", async () => {
    const rows = likesOnly(304, 0.9);
    assert.equal((await learnWeights(rows.map((r) => ({ ...r, value: 1 })))).weights, null);
    assert.equal((await learnWeights(rows.map((r) => ({ ...r, at: 10 })))).weights, null);
  });

  it("keeps call modes separate without counting the same member twice for validation", async () => {
    const rows = swipes(dice(42), 20, 60, { interests: 70, distance: 0 });
    const both = rows.flatMap((row) => ["random", "interests"].map((mode) => ({ ...row, mode })));
    assert.equal((await learnWeights(both)).standardAccuracy, null);
    const apart = swipes(dice(43), 100, 30, { interests: 70, distance: 0 })
      .map((row) => ({ ...row, mode: row.liked ? "random" : "interests" }));
    assert.equal((await learnWeights(apart)).standardAccuracy, null);
  });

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

  it("rarely changes anything on noise, or when the standard weights are right", { timeout: 30_000 }, async () => {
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
    const pending = await trainRanking(db as any, new Date(now));
    assert.equal(pending.examples, 0);
    assert.equal(pending.weights, null);
    const model = await trainRanking(db as any, new Date(now + 86_400_000));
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
    const views = async (userId: ObjectId) =>
      (await db.collection(COLLECTIONS.PROFILES).findOne({ userId }))!.timesViewed ?? 0;
    assert.equal(await views(bob), 0);
    await Promise.all([recordView(db as any, viewer, bob), recordView(db as any, viewer, bob)]);
    await deck();
    assert.equal(await views(bob), 1);
    assert.equal(await views(carl), 0);
    await service.pass(viewer, bob);
    await new MatchingService(db as any).sendLike(viewer, carl, "like");
    assert.equal((await card(bob))!.liked, false);
    assert.equal((await card(carl))!.liked, true);
    assert.equal(await views(carl), 1);
    await recordShown(db as any, viewer, "standard", [{ candidate: bob, signals: randomSignals(dice(4)) }], {},
      new Date(Date.now() + 1000));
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
      profile(new ObjectId(), "Seen a lot", { timesViewed: 5000, interests: ["b"] }),
      profile(new ObjectId(), "New", { interests: ["c"] }),
    ]);
    const { candidates } = await discovery(db).getDiscoveryFeed(viewer, { genders: ["male"], viewerAge: 40 }, 10);
    assert.deepEqual(candidates.map((c) => c.displayName), ["New", "Seen a lot", "Out of range"]);
  });

  it("keeps reported pairs out of discovery even with an incoming like", async () => {
    const db = new InMemoryDb();
    const [viewer, a, b, safe] = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.PROFILES).insertMany([viewer, a, b, safe].map((id) => profile(id, String(id))));
    await db.collection(COLLECTIONS.REPORTS).insertMany([
      { reporterUserId: viewer, reportedUserId: a }, { reporterUserId: b, reportedUserId: viewer },
    ]);
    await db.collection(COLLECTIONS.LIKES).insertMany([a, b, safe].map((fromUserId) =>
      ({ fromUserId, toUserId: viewer, status: "active", createdAt: new Date() })));
    for (const likedYou of [true, false]) {
      const feed = await discovery(db).getDiscoveryFeed(viewer, { likedYou }, 10, undefined, true);
      assert.deepEqual(feed.candidates.map((c) => c.userId), [String(safe)]);
    }
    const matching = new MatchingService(db as any);
    for (const member of [a, b]) await assert.rejects(matching.sendLike(viewer, member, "like"), /Profile not found/);
    assert.equal(await db.collection(COLLECTIONS.MATCHES).countDocuments(), 0);
  });

  it("uses reciprocal fit privately in discovery and measures it against a control", async () => {
    const db = new InMemoryDb();
    const member = (suffix: number) => new ObjectId(suffix.toString(16).padStart(24, "0"));
    const [viewer, control, fan, other] = [member(44), member(4), member(64), member(84)];
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      ...[viewer, control].map((id) => profile(id, "Viewer", { gender: "female" })),
      profile(other, "Other", { updatedAt: new Date(2000), lastActiveAt: new Date(0) }),
      profile(fan, "Fan", { updatedAt: new Date(1000), lastActiveAt: new Date(0) }),
    ]);
    await seedLikes(db, fan, "music");
    await seedLikes(db, other, "chess");
    const service = discovery(db);
    const deck = async (id: ObjectId) => (await service.getDiscoveryFeed(id, { genders: ["male"] }, 2, undefined, true)).candidates;
    const used = await deck(viewer);
    const held = await deck(control);
    assert.deepEqual(used.map((c) => c.displayName), ["Fan", "Other"]);
    assert.deepEqual(held, [...used].reverse());
    assert.equal(used[0]!.matchScore, used[1]!.matchScore);
    assert.doesNotMatch(JSON.stringify(used), /reciprocal|signals/);
    for (const id of [viewer, control]) {
      const card = await db.collection(COLLECTIONS.SHOWN_CARDS).findOne({ viewer: id, candidate: fan });
      assert.equal(card!.reciprocal, id === viewer ? "used" : "control");
      assert.ok(card!.signals.reciprocal > 0);
    }
  });

  it("discounts old evidence and requires three distinct, eligible choices", async () => {
    const db = new InMemoryDb();
    const [viewer, fan, other, quiet] = Array.from({ length: 4 }, () => new ObjectId());
    const known = await seedLikes(db, fan!, "music");
    await seedLikes(db, other!, "chess");
    await db.collection(COLLECTIONS.PROFILES).insertOne(profile(viewer!, "Viewer"));
    await db.collection(COLLECTIONS.LIKES).insertMany([known[0], viewer, known[0]].map((toUserId) =>
      ({ fromUserId: fan, toUserId, status: "active", createdAt: new Date() })));
    const now = Date.now();
    const score = (days = 0, blocked: ObjectId[] = []) => reciprocalScores(db.collection(COLLECTIONS.LIKES) as any,
      db.collection(COLLECTIONS.PROFILES) as any, viewer!, ["music"], [fan!, other!, quiet!], now + days * 86_400_000, blocked);
    const scores = await score();
    assert.ok(scores.get(String(fan))! > 0 && scores.get(String(other))! < 0);
    assert.equal(scores.has(String(quiet)), false);
    assert.ok((await score(30)).get(String(fan))! < scores.get(String(fan))!);
    assert.equal((await score(0, [known[1]!])).size, 0);
    await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: known[1] }, { $set: { visibility: "paused" } });
    assert.equal((await score()).size, 0);
  });
});

async function seedLikes(db: InMemoryDb, fromUserId: ObjectId, interest: string) {
  const ids = Array.from({ length: 3 }, () => new ObjectId());
  await db.collection(COLLECTIONS.PROFILES).insertMany(ids.map((id) =>
    profile(id, "Liked", { gender: "other", interests: [interest] })));
  await db.collection(COLLECTIONS.LIKES).insertMany(ids.map((toUserId) =>
    ({ fromUserId, toUserId, status: "active", createdAt: new Date() })));
  return ids;
}

describe("better outcomes", () => {
  const DAY = 86_400_000;
  const signals = randomSignals(dice(5));

  it("ignores earlier or skipped long calls and counts reports on passed cards", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    const now = new Date();
    const [before, skipped, passed] = [new ObjectId(), new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.SHOWN_CARDS).insertMany([before, skipped, passed].map((candidate) => ({
      viewer, candidate, signals, arm: "learned", decidedAt: now, liked: candidate !== passed,
    })));
    await db.collection(COLLECTIONS.MATCHES).insertMany([before, skipped].map((id) => ({
      participantKey: buildParticipantKey(viewer, id), status: "active",
    })));
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany([before, skipped].map((candidate) => ({
      participants: [viewer, candidate], status: "completed", durationSeconds: 400,
      endedAt: candidate === before ? new Date(+now - 1) : now,
      decisions: candidate === skipped ? { [String(viewer)]: "skip" } : {},
    })));
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: viewer, reportedUserId: passed, createdAt: now });
    const { arms } = await trainRanking(db as any, now);
    assert.deepEqual(arms!.learned, { total: 3, good: 0, matches: 2, likes: 2, bad: 1 });
  });

  it("turns off weights and the trial when significantly fewer calls go well", async () => {
    const db = new InMemoryDb();
    const now = new Date();
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany(Array.from({ length: 400 }, (_, i) => ({
      participants: [new ObjectId(), new ObjectId()], mode: "random", status: "completed",
      arm: i < 200 ? "learned" : "holdout", reciprocal: i < 200 ? "used" : "control",
      startedAt: new Date(+now - 400_000), endedAt: now, durationSeconds: i < 300 ? 20 : 400,
      signals: { topics: 1, reciprocal: 0.2 },
    })));
    const model = await trainCalls(db as any, now);
    assert.equal(model.stopped, "outcomes");
    assert.equal(model.trials!.reciprocal!.stopped, "outcomes");
    const ranking = await weightsFor(db as any, "calls", new ObjectId());
    assert.equal(ranking.weights.reciprocal, 0);
    assert.equal(ranking.full.reciprocal, 0);
    assert.equal(model.typical, STANDARD_CALL_WEIGHTS.topics);
    assert.equal(ranking.trials.reciprocal, undefined);
    const { ranking: analytics } = await new InsightsService(db as any).getAnalytics();
    assert.equal(analytics.calls.reciprocal.status, "stopped");
    assert.equal(analytics.calls.reciprocal.control.goodRate, 0.5);
    assert.equal(analytics.calls.reciprocal.control.total, 200);
    assert.equal(analytics.calls.reciprocal.used.goodRate, 0);
  });

  it("counts two-way chats and long calls as good, and blocks and reports as bad", async () => {
    const db = new InMemoryDb();
    const now = new Date();
    const viewer = new ObjectId();
    const add = async (match?: { messageAuthors: number }) => {
      const candidate = new ObjectId();
      await db.collection(COLLECTIONS.SHOWN_CARDS).insertOne({
        viewer, candidate, signals, arm: "learned", shownAt: now, decidedAt: now, liked: true });
      if (match) await db.collection(COLLECTIONS.MATCHES).insertOne({ status: "active",
        participantKey: buildParticipantKey(viewer, candidate), messageAuthors: [viewer, candidate].slice(0, match.messageAuthors) });
      return candidate;
    };
    await add();
    await add({ messageAuthors: 1 });
    await add({ messageAuthors: 2 });
    const called = await add({ messageAuthors: 1 });
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertOne({ participants: [called, viewer],
      status: "completed", mode: "direct", endedAt: now, durationSeconds: 400 });
    const blocker = await add({ messageAuthors: 2 });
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
    const messageAuthors = async () => (await db.collection(COLLECTIONS.MATCHES).findOne({ _id: match._id }))!.messageAuthors?.length ?? 0;
    for (let i = 0; i < 2; i++) await chat.recordCall(conversation, ada, `call-${i}`);
    await chat.recordCall(conversation, bob, "call-back");
    assert.equal(await messageAuthors(), 0);
    const now = new Date();
    await db.collection(COLLECTIONS.SHOWN_CARDS).insertOne({
      viewer: ada, candidate: bob, arm: "learned", signals, shownAt: now, decidedAt: now, liked: true,
    });
    assert.equal((await trainRanking(db as any)).arms!.learned.good, 0);
    await chat.sendMessage(ada, conversation._id, { text: "Hello", mediaIds: [] });
    assert.equal(await messageAuthors(), 1);
    await chat.sendMessage(bob, conversation._id, { text: "Hey", mediaIds: [] });
    assert.equal(await messageAuthors(), 2);
    assert.equal((await trainRanking(db as any)).arms!.learned.good, 1);
    await assert.rejects(chat.rateConnection(new ObjectId(), conversation._id, true));
    await chat.rateConnection(ada, conversation._id, false);
    await chat.rateConnection(bob, conversation._id, true);
    const stored = async () => (await db.collection(COLLECTIONS.MATCHES).findOne({ _id: match._id }))!;
    assert.equal((await stored()).feedback[String(ada)].enjoyed, false);
    assert.equal(Object.keys((await stored()).messageTimes).length, 2);
    assert.doesNotMatch(JSON.stringify(await new MatchingService(db as any).listMatches(bob, 20)), /feedback|enjoyed/);
    await chat.rateConnection(ada, conversation._id, null);
    assert.equal((await stored()).feedback[String(ada)], undefined);
    assert.equal((await stored()).feedback[String(bob)].enjoyed, true);
  });

  it("cannot roll back weights or trials on two prolific swipers", async () => {
    const db = new InMemoryDb();
    const now = new Date();
    for (const arm of ["learned", "holdout"]) {
      const viewer = new ObjectId();
      for (let i = 0; i < 100; i++) {
        const candidate = new ObjectId();
        await db.collection(COLLECTIONS.SHOWN_CARDS).insertOne({
          viewer, candidate, arm, signals, decidedAt: now, liked: true, reciprocal: arm === "learned" ? "used" : "control",
        });
        if (arm === "holdout") await db.collection(COLLECTIONS.MATCHES).insertOne({
          participantKey: buildParticipantKey(viewer, candidate), status: "active", messageAuthors: [viewer, candidate],
        });
      }
    }
    const model = await trainRanking(db as any, now);
    assert.equal(model.stopped, null);
    assert.equal(model.trials!.reciprocal!.stopped, null);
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
  it("optimizes disjoint pairs, then combined fit, and preserves queue order on ties", () => {
    assert.equal(bestPartner([10, 9, 6], (i, j) => i === 0 && j === 1 ? 9 : 0), 2);
    assert.equal(bestPartner([10, 9, 6], (i, j) => i === 0 && j === 1 ? 0 : null), 2);
    assert.equal(bestPartner([10, 10, 10], () => 1), 0);
    assert.equal(bestPartner([10, 9, 6], () => null), 0);
  });

  it("leaves a viable pair in the queue and never claims the other tickets", async () => {
    const same = { interests: ["music"] };
    const { db, ids, search, service } = await room(same, same, same, { interests: ["chess"] });
    const { ticket } = await search(0);
    const tickets = ids.slice(1).map((userId) => ({ ...ticket, _id: new ObjectId(), userId }));
    await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).insertMany(tickets);
    await db.collection(COLLECTIONS.BLOCKS).insertOne({ blockerUserId: ids[1], blockedUserId: ids[3] });
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: ids[3], reportedUserId: ids[2] });
    const first = await service.getStatus(ids[0]!, ticket._id);
    assert.ok(first.session!.participants.some((id) => id.equals(ids[3]!)));
    assert.equal(await db.collection(COLLECTIONS.LIVE_MATCH_TICKETS).countDocuments({ status: "searching" }), 2);
    const next = await service.getStatus(ids[1]!, tickets[0]!._id);
    assert.ok(next.session!.participants.some((id) => id.equals(ids[2]!)));
  });

  it("uses distinct recent partners only for the current call mode", async () => {
    const same = { interests: ["music"] };
    const { db, ids } = await room(same, same, same, same);
    const now = Date.now();
    const session = (id: ObjectId) => ({ participants: [ids[0], id], status: "completed", mode: "random",
      startedAt: new Date(now - 2e8 - 200000), endedAt: new Date(now - 2e8), durationSeconds: 200 });
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany([ids[1]!, ids[1]!, ids[2]!, ids[3]!].map(session));
    const signal = async (mode: "random" | "interests", omitted: ObjectId[] = []) =>
      (await liveConversationFit(db as any, ids[0]!, mode, [], omitted, now))(["music"]);
    assert.ok(await signal("random") > 0);
    assert.equal(await signal("interests"), 0);
    assert.equal(await signal("random", [ids[3]!]), 0);
  });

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

  it("uses the waiting member's preferences to break live ties only outside the trial control", async () => {
    for (const control of [false, true]) {
      const same = { interests: ["music"] };
      const { db, ids, service, search } = await room(same, same, same);
      const { ticket } = await search(0);
      // Supply a known ticket id so the trial arm is deterministic.
      const _id = new ObjectId((control ? 4 : 44).toString(16).padStart(24, "0"));
      const tickets = db.collection(COLLECTIONS.LIVE_MATCH_TICKETS);
      await tickets.deleteOne({ _id: ticket._id });
      await tickets.insertMany([
        { ...ticket, _id },
        { ...ticket, _id: new ObjectId(), userId: ids[1], createdAt: new Date(+ticket.createdAt - 1000) },
        { ...ticket, _id: new ObjectId(), userId: ids[2] },
      ]);
      await seedLikes(db, ids[1]!, "chess");
      await seedLikes(db, ids[2]!, "music");
      const { session } = await service.getStatus(ids[0]!, _id);
      assert.ok(session!.participants.some((p) => p.equals(ids[control ? 1 : 2]!)));
      assert.equal(session!.reciprocal, control ? "control" : "used");
      assert.equal(session!.signals!.reciprocal! > 0, !control);
    }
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
