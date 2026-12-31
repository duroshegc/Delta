import "./helpers/env.ts";

import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import {
  INTEREST_GROUPS, learnRelatedInterests, relatedInterests, type RelatedInterests,
} from "../src/lib/related-interests.ts";
import { STANDARD_WEIGHTS, trainRanking, weightsFor } from "../src/lib/ranking-model.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { InsightsService } from "../src/lib/insights-service.ts";

function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const groups = INTEREST_GROUPS;
/** One from each of the app's groups, so its guess is wrong. */
const mixed = Array.from({ length: 9 }, (_, i) => groups.map((group) => group[i]!));
const inside = (pair: string[], truth = groups) =>
  truth.some((group) => pair.every((tag) => group.some((name) => name.toLowerCase() === tag)));

/** Five interests each. Most come from one group, or from anywhere when "loyal" is 0. */
function people(count: number, loyal: number, seed: number, truth = groups) {
  const roll = dice(seed);
  const all = truth.flat();
  return Array.from({ length: count }, () => {
    const favourite = truth[Math.floor(roll() * truth.length)]!;
    const tags = new Set<string>();
    while (tags.size < 5) {
      const from = roll() < loyal ? favourite : all;
      tags.add(from[Math.floor(roll() * from.length)]!);
    }
    return [...tags];
  });
}

const profile = (userId: ObjectId, interests: string[], more = {}) => ({
  _id: new ObjectId(), userId, displayName: "X", age: 30, gender: "male", lookingFor: ["female"], bio: "Hello",
  intent: "serious", country: "US", location: { type: "Point", coordinates: [-97.7, 30.2] },
  ageRange: { min: 18, max: 60 }, maxDistance: 50, interests, prompts: [], photos: [], videos: [],
  verificationStatus: "verified", visibility: "active", completionScore: 80,
  createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(), ...more,
});
const member = (end: number) => new ObjectId("a".repeat(20) + end.toString(16).padStart(4, "0"));

describe("related interests", () => {
  it("starts from the same groups as the app", async () => {
    const picker = await readFile(new URL("../../flutter/lib/shared/widgets/interest_picker.dart", import.meta.url), "utf8");
    const listed = [...picker.slice(0, picker.indexOf("\n};")).matchAll(/Icons\.\w+,\s*\[([^\]]*)\]/g)]
      .map(([, names]) => [...names!.matchAll(/'([^']+)'/g)].map(([, name]) => name!));
    assert.deepEqual(INTEREST_GROUPS, listed);
  });

  it("has a weak guess without any profiles, which they confirm", () => {
    const [guess, model] = [learnRelatedInterests([]), learnRelatedInterests(people(3000, 0.6, 1))];
    const near = (from: RelatedInterests) => from.score(["Hiking"], [" camping "]);
    assert.ok(near(guess) > 0.2 && near(guess) < 0.45, String(near(guess)));
    assert.ok(near(model) > near(guess) && near(model) <= 1);
    assert.equal(near(model), model.score(["camping"], ["hiking"]));
    for (const from of [guess, model]) assert.equal(from.score(["Hiking"], ["Baking"]), 0);
    const pairs = model.strongest(1000);
    assert.ok(pairs.length > 300 && pairs.filter((pair) => inside(pair)).length > 0.98 * pairs.length);
  });

  it("gives up the guess when profiles say otherwise", () => {
    const unrelated = learnRelatedInterests(people(5000, 0, 2)).strongest(1000).length;
    assert.ok(unrelated < 0.15 * learnRelatedInterests([]).strongest(1000).length, String(unrelated));
    const model = learnRelatedInterests(people(5000, 0.6, 3, mixed));
    const pairs = model.strongest(1000);
    assert.ok(pairs.filter((pair) => inside(pair, mixed)).length > 0.95 * pairs.length);
    assert.ok(model.score([mixed[0]![0]!], [mixed[0]![1]!]) > 0.2);
  });

  it("does not take popular for related, or count what is shared", () => {
    const model = learnRelatedInterests(people(3000, 0.6, 4).map((tags, i) => (i % 10 ? [...tags, "Weekends"] : tags)));
    assert.equal(model.score(["Weekends"], ["Hiking"]), 0);
    assert.equal(model.score(["Hiking"], ["Hiking"]), 0);
    // A long list of anything is no advantage.
    assert.ok(model.score(["Hiking"], ["Camping"]) > model.score(["Hiking"], ["Camping", ...groups[1]!]));
    assert.equal(model.score([], ["Hiking"]), 0);
    assert.equal(model.score(["Never seen"], ["Hiking"]), 0);
  });

  it("adds interests that are not in the list, once enough people have them", () => {
    const add = (count: number) =>
      learnRelatedInterests([...people(600, 0.6, 5), ...Array<string[]>(count).fill(["Falconry", "Hiking"])]);
    assert.equal(add(9).score(["Falconry"], ["Hiking"]), 0);
    assert.ok(add(12).score(["Falconry"], ["Hiking"]) > 0.2);
  });

  it("ranks related people higher, except for the control group", async () => {
    const db = new InMemoryDb();
    const at = (name: string) => db.collection(name) as any;
    await at(COLLECTIONS.PROFILES).insertMany(
      people(600, 0.6, 6).map((tags) => profile(new ObjectId(), tags, { gender: "other", lookingFor: [] })));
    const [baker, camper] = [new ObjectId(), new ObjectId()];
    const [viewer, control] = [member(55), member(105)];
    await at(COLLECTIONS.PROFILES).insertMany([
      profile(baker, ["Baking", "Sushi", "Tea"]), profile(camper, ["Camping", "Kayaking", "Skiing"]),
      ...[viewer, control].map((id) =>
        profile(id, ["Hiking", "Climbing", "Stargazing"], { gender: "female", lookingFor: ["male"] })),
    ]);
    const service = new DiscoveryService(at(COLLECTIONS.PROFILES), at(COLLECTIONS.MEDIA), at(COLLECTIONS.LIKES),
      at(COLLECTIONS.MATCHES), undefined, at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any);
    const deck = async (id: ObjectId) =>
      (await service.getDiscoveryFeed(id, { genders: ["male"] }, 10, undefined, true)).candidates;
    const cards = await deck(viewer);
    assert.equal(String(cards[0]!.userId), String(camper));
    // The score members see does not change with what is learned.
    assert.equal(cards[0]!.matchScore, cards[1]!.matchScore);
    await deck(control);
    const stored = (id: ObjectId) => at(COLLECTIONS.SHOWN_CARDS).findOne({ viewer: id, candidate: camper });
    assert.equal((await stored(viewer)).related, "used");
    assert.equal((await stored(control)).related, "control");
    // Kept for both, to learn from.
    assert.ok((await stored(viewer)).signals.related > 0.2);
    assert.equal((await stored(viewer)).signals.related, (await stored(control)).signals.related);
    assert.equal((await weightsFor(db as any, "discovery", control)).weights.related, 0);
    assert.equal((await weightsFor(db as any, "discovery", viewer)).weights.related, STANDARD_WEIGHTS.related);
  });

  it("compares both groups, and stops when members do worse", async () => {
    const db = new InMemoryDb();
    await db.collection(COLLECTIONS.PROFILES).insertMany(people(600, 0.6, 7).map((tags) => profile(new ObjectId(), tags)));
    const now = new Date();
    const cards = Array.from({ length: 1000 }, (_, i) => ({
      viewer: new ObjectId(), candidate: new ObjectId(), arm: "standard", related: i % 2 ? "used" : "control",
      signals: { ...STANDARD_WEIGHTS, related: 0.5 }, shownAt: now, decidedAt: now, liked: true,
    }));
    await db.collection(COLLECTIONS.SHOWN_CARDS).insertMany(cards);
    const reports = (every: number) => cards.filter((card, i) => card.related === "used" && i % every === 1)
      .map((card) => ({ blockerUserId: card.viewer, blockedUserId: card.candidate, createdAt: now }));
    const fine = await trainRanking(db as any, now);
    assert.equal(fine.trials!.related!.stopped, null);
    assert.equal(fine.trials!.related!.arms.learned.total, 500);
    assert.equal(fine.trials!.related!.arms.holdout.total, 500);
    let { ranking } = await new InsightsService(db as any).getAnalytics();
    assert.equal(ranking.discovery.related.status, "on");
    assert.equal(ranking.discovery.related.used.badRate, 0);
    assert.equal(ranking.relatedInterests.strongest.length, 8);
    await db.collection(COLLECTIONS.BLOCKS).insertMany(reports(20));
    assert.equal((await trainRanking(db as any, now)).trials!.related!.stopped, "reports");
    ({ ranking } = await new InsightsService(db as any).getAnalytics());
    assert.equal(ranking.discovery.related.status, "stopped");
  });

  it("learns again every hour, and falls back on the guess", async () => {
    const db = new InMemoryDb();
    const now = Date.now();
    const add = (count: number, seed: number) => db.collection(COLLECTIONS.PROFILES)
      .insertMany(people(count, 0.6, seed).map((tags) => profile(new ObjectId(), tags)));
    await add(100, 8);
    assert.equal((await relatedInterests(db as any, now)).profiles, 100);
    await add(500, 9);
    assert.equal((await relatedInterests(db as any, now + 59 * 60_000)).profiles, 100);
    assert.equal((await relatedInterests(db as any, now + 60 * 60_000)).profiles, 600);
    const down = { collection: () => ({ find: () => ({ sort: () => ({ limit: () => ({ project: () => ({
      toArray: async () => { throw new Error("down"); } }) }) }) }) }) };
    assert.ok((await relatedInterests(down as any, now)).score(["Hiking"], ["Camping"]) > 0.2);
  });
});
