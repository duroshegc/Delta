import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { checkTaste, NEUTRAL_TASTE, tasteGraph, TasteGraph } from "../src/lib/taste-groups.ts";
import { STANDARD_WEIGHTS, weightsFor } from "../src/lib/ranking-model.ts";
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
const edge = (fromUserId: string, toUserId: string) => ({ fromUserId, toUserId }) as any;

/** Members swipe on people of four types. With "taste" they like one type more. */
function swipes(roll: () => number, taste: boolean, members = 200, each = 40, now = Date.now()) {
  const from = Array.from({ length: members }, () => new ObjectId());
  const to = Array.from({ length: members }, () => new ObjectId());
  const likes: any[] = [];
  const passes: any[] = [];
  from.forEach((fromUserId, i) => {
    const seen = new Set<number>();
    while (seen.size < each) seen.add(Math.floor(roll() * members));
    for (const index of seen) {
      const at = new Date(now - 1000 - Math.floor(roll() * 20 * 86_400_000));
      const liked = roll() < (!taste ? 0.25 : index % 4 === i % 4 ? 0.7 : 0.1);
      if (liked) likes.push({ fromUserId, toUserId: to[index], status: "active", createdAt: at });
      else passes.push({ fromUserId, toUserId: to[index], passedAt: at });
    }
  });
  return { from, to, likes, passes };
}

async function filled(seed: number, taste: boolean) {
  const db = new InMemoryDb();
  const data = swipes(dice(seed), taste);
  await db.collection(COLLECTIONS.LIKES).insertMany(data.likes);
  await db.collection(COLLECTIONS.PASSES).insertMany(data.passes);
  return { db, ...data };
}

describe("taste groups", () => {
  // Ann and Ben like the same people, and so do Cat and Dan. Eve likes everyone.
  const graph = new TasteGraph([
    ...["ann", "ben", "bob"].flatMap((who) => ["a1", "a2", "a3", "a4"].map((to) => edge(who, to))),
    ...["cat", "dan", "don"].flatMap((who) => ["c1", "c2", "c3", "c4"].map((to) => edge(who, to))),
    ...["a1", "a2", "a3", "a4", "c1", "c2", "c3", "c4"].map((to) => edge("eve", to)),
  ]);

  it("prefers whom members with the same taste like", () => {
    const scores = graph.score("viewer", ["a1", "a2", "a3"], ["a4", "c4", "new"]);
    assert.ok(scores.get("a4")! > 0.55 && scores.get("a4")! <= 1);
    assert.ok(scores.get("c4")! < 0.45 && scores.get("c4")! >= 0);
    // Nobody is held back for being new.
    assert.equal(scores.get("new"), NEUTRAL_TASTE);
  });

  it("says nothing about someone with few likes", () => {
    for (const liked of [[], ["a1", "a2"], ["a1", "a1", "a1"], ["x", "y", "z"]]) {
      assert.deepEqual([...graph.score("viewer", liked, ["a4", "c4"]).values()], [NEUTRAL_TASTE, NEUTRAL_TASTE]);
    }
  });

  it("does not learn from the viewer themselves", () => {
    const own = new TasteGraph(["a", "b", "c", "d"].map((to) => edge("ann", to)));
    assert.equal(own.score("ann", ["a", "b", "c"], ["d"]).get("d"), NEUTRAL_TASTE);
  });

  it("is used once it predicts later choices, and not when there is nothing to learn", async () => {
    const real = await filled(1, true);
    const check = await checkTaste(real.db as any);
    assert.ok(check.ready && check.accuracy! > 0.6, JSON.stringify(check));
    assert.ok(await tasteGraph(real.db as any));
    let ready = 0;
    for (let seed = 20; seed < 30; seed++) {
      if ((await checkTaste((await filled(seed, false)).db as any)).ready) ready++;
    }
    assert.ok(ready <= 1, `${ready} of 10`);
    const empty = new InMemoryDb();
    const none = await checkTaste(empty as any);
    assert.deepEqual([none.ready, none.accuracy, none.members], [false, null, 0]);
    assert.equal(await tasteGraph(empty as any), null);
  });

  it("changes the order in Discovery, except for its control group", async () => {
    const { db, to, likes } = await filled(2, true);
    const at = (name: string) => db.collection(name) as any;
    const person = (userId: ObjectId, more = {}) => ({
      _id: new ObjectId(), userId, displayName: "X", age: 30, gender: "male", lookingFor: ["female"], bio: "Hello",
      intent: "serious", country: "US", location: { type: "Point", coordinates: [-97.7, 30.2] },
      ageRange: { min: 18, max: 60 }, maxDistance: 50, interests: ["music"], prompts: [], photos: [], videos: [],
      verificationStatus: "verified", visibility: "active", completionScore: 80,
      createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(), ...more,
    });
    const member = (end: number) => new ObjectId("a".repeat(20) + end.toString(16).padStart(4, "0"));
    const [viewer, control] = [member(55), member(15)];
    await at(COLLECTIONS.PROFILES).insertMany([
      ...to.map((id) => person(id)),
      ...[viewer, control].map((id) => person(id, { gender: "female", lookingFor: ["male"] })),
    ]);
    const mine = to.filter((_, i) => i % 4 === 0);
    await at(COLLECTIONS.LIKES).insertMany([viewer, control].flatMap((fromUserId) => mine.slice(0, 10).map((toUserId) => (
      { fromUserId, toUserId, status: "active", createdAt: new Date(Date.now() - 86_400_000 * 19) }))));
    const service = new DiscoveryService(at(COLLECTIONS.PROFILES), at(COLLECTIONS.MEDIA), at(COLLECTIONS.LIKES),
      at(COLLECTIONS.MATCHES), undefined, at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any);
    const card = (viewer: ObjectId) => at(COLLECTIONS.SHOWN_CARDS).findOne({ viewer });
    const deck = async (id: ObjectId) =>
      (await service.getDiscoveryFeed(id, { genders: ["male"] }, 10, undefined, true)).candidates;

    // Off until it was checked.
    assert.equal((await weightsFor(db as any, "discovery", viewer, ["taste"])).weights.taste, 0);
    assert.ok(likes.length > 1000);
    assert.ok((await checkTaste(db as any)).ready);
    const cards = await deck(viewer);
    const right = cards.filter((one) => mine.some((id) => String(id) === String(one.userId))).length;
    assert.ok(right >= 6, `${right} of 10`);
    assert.equal(new Set(cards.map((one) => one.matchScore)).size, 1);
    await deck(control);
    assert.deepEqual([(await card(viewer)).taste, (await card(control)).taste], ["used", "control"]);
    assert.equal((await card(control)).related, "used");
    const use = async (id: ObjectId) => (await weightsFor(db as any, "discovery", id)).weights.taste;
    assert.deepEqual([await use(viewer), await use(control)], [STANDARD_WEIGHTS.taste, 0]);
    // Live calls have nothing to do with it.
    assert.equal("taste" in (await weightsFor(db as any, "calls", viewer)).trials, false);
    const { ranking } = await new InsightsService(db as any).getAnalytics();
    assert.equal(ranking.discovery.taste?.status, "on");
    assert.ok(ranking.taste.accuracy! > 0.6);
  });
});
