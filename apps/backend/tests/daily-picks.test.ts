import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { chances, makePicks, pairBest, picksResult } from "../src/lib/daily-picks.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";

const shown = () => 0.5;
const held = () => 0.05;

const person = (gender: "male" | "female", more = {}) => ({
  _id: new ObjectId(), userId: new ObjectId(), displayName: "X", age: 30, gender,
  lookingFor: [gender === "male" ? "female" : "male"], bio: "Hello", intent: "serious", country: "US",
  location: { type: "Point", coordinates: [-97.7, 30.2] }, ageRange: { min: 18, max: 60 }, maxDistance: 50,
  interests: ["music"], prompts: [], photos: [], videos: [], verificationStatus: "verified", visibility: "active",
  completionScore: 80, createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(), ...more,
});

async function dbWith(...people: ReturnType<typeof person>[]) {
  const db = new InMemoryDb();
  await db.collection(COLLECTIONS.PROFILES).insertMany(people as any);
  const at = (name: string) => db.collection(name) as any;
  const discovery = new DiscoveryService(
    at(COLLECTIONS.PROFILES), at(COLLECTIONS.MEDIA), at(COLLECTIONS.LIKES), at(COLLECTIONS.MATCHES),
    new SafetyService(db as any), at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any,
  );
  const deck = async (viewer: ReturnType<typeof person>, filters = {}, mode = true, limit = 10) =>
    (await discovery.getDiscoveryFeed(viewer.userId, {
      genders: viewer.lookingFor as any, viewerGender: viewer.gender, location: viewer.location as any,
      maxDistance: viewer.maxDistance, ...filters,
    }, limit, undefined, mode)).candidates;
  const picks = () => at(COLLECTIONS.DAILY_PICKS).find({}).toArray() as Promise<any[]>;
  return { db: db as any, at, deck, picks, discovery };
}

describe("pick of the day", () => {
  it("pairs the best first, and everyone once", () => {
    const pairs = pairBest([
      { a: 0, b: 10, fit: 0.5 }, { a: 0, b: 11, fit: 0.9 }, { a: 1, b: 11, fit: 0.8 }, { a: 1, b: 10, fit: 0.3 },
    ]);
    assert.deepEqual(pairs.map(({ a, b }) => [a, b]), [[0, 11], [1, 10]]);
  });

  it("compares with someone's own average", () => {
    const [low, high] = chances([40, 60]);
    assert.ok(low! < 0.5 && high! > 0.5);
    assert.deepEqual(chances([70]), [0.5]);
    // Rounding must not put equal people below their own average.
    for (let score = 40; score < 60; score += 0.1) assert.deepEqual(chances(Array(6).fill(score)), Array(6).fill(0.5));
    assert.deepEqual(chances([40, 60]), chances([10, 30]));
  });

  it("picks two people for each other, once a day, by what both like", async () => {
    const [ann, bea] = [person("female", { interests: ["hiking", "camping"] }), person("female", { interests: ["jazz", "vinyl"] })];
    const [carl, dave] = [person("male", { interests: ["hiking", "camping"] }), person("male", { interests: ["jazz", "vinyl"] })];
    const { db, picks } = await dbWith(ann, bea, carl, dave);
    assert.equal(await makePicks(db, new Date(), shown), 2);
    const other = new Map((await picks()).map((pick) => [String(pick.member), String(pick.other)]));
    assert.equal(other.get(String(ann.userId)), String(carl.userId));
    assert.equal(other.get(String(carl.userId)), String(ann.userId));
    assert.equal(other.get(String(dave.userId)), String(bea.userId));
    assert.equal(await makePicks(db, new Date(), shown), 0);
    assert.equal((await picks()).length, 4);
    // The next day they are not each other's pick again.
    const tomorrow = new Date(Date.now() + DAY_MS);
    await makePicks(db, tomorrow, shown);
    const pairs = (await picks()).map((pick) => `${pick.member}:${pick.other}`);
    assert.equal(new Set(pairs).size, pairs.length);
  });

  it("only pairs people who suit each other and have not decided", async () => {
    const ann = person("female");
    const no = async (him: ReturnType<typeof person>, prepare?: (at: any, him: any) => Promise<unknown>) => {
      const { db, at } = await dbWith(ann, him);
      await prepare?.(at, him);
      return makePicks(db, new Date(), shown);
    };
    assert.equal(await no(person("male")), 1);
    assert.equal(await no(person("male", { age: 70 })), 0);
    assert.equal(await no(person("male", { ageRange: { min: 40, max: 50 } })), 0);
    assert.equal(await no(person("male", { lookingFor: ["male"] })), 0);
    // Another goal matters only to someone who made it a dealbreaker.
    assert.equal(await no(person("male", { intent: "casual" })), 1);
    assert.equal(await no(person("male", { intent: "casual", dealbreakers: ["intent"] })), 0);
    assert.equal(await no(person("male", { location: { type: "Point", coordinates: [-97.7, 31.2] } })), 0);
    assert.equal(await no(person("male", { location: { type: "Point", coordinates: [0, 0] } })), 0);
    assert.equal(await no(person("male", { verificationStatus: "none" })), 0);
    assert.equal(await no(person("male", { visibility: "paused" })), 0);
    assert.equal(await no(person("male", { lastActiveAt: new Date(Date.now() - 8 * DAY_MS) })), 0);
    const [annId, now] = [ann.userId, new Date()];
    assert.equal(await no(person("male"), (at, him) => at(COLLECTIONS.PASSES)
      .insertOne({ fromUserId: him.userId, toUserId: annId, passedAt: now })), 0);
    // A pick never gives away that someone liked them.
    assert.equal(await no(person("male"), (at, him) => at(COLLECTIONS.LIKES)
      .insertOne({ fromUserId: him.userId, toUserId: annId, status: "active", createdAt: now })), 0);
    assert.equal(await no(person("male"), (at, him) => at(COLLECTIONS.BLOCKS)
      .insertOne({ blockerUserId: annId, blockedUserId: him.userId, createdAt: now })), 0);
    assert.equal(await no(person("male"), (at, him) => at(COLLECTIONS.SCAM_RISKS)
      .insertOne({ userId: him.userId, open: true })), 0);
  });

  it("comes first in the deck of both, and nowhere else", async () => {
    const ann = person("female");
    const men = Array.from({ length: 6 }, () => person("male"));
    const { db, at, deck, picks, discovery } = await dbWith(ann, ...men);
    await makePicks(db, new Date(), shown);
    const mine = (await picks()).find((pick) => pick.member.equals(ann.userId));
    // Nothing in the ranking itself would put them first.
    await at(COLLECTIONS.PROFILES).updateOne({ userId: mine.other }, { $set: { completionScore: 31, timesShown: 500 } });
    const cards = await deck(ann);
    assert.equal(cards.length, 6);
    assert.equal(cards[0]!.userId, String(mine.other));
    assert.deepEqual(cards.map((card) => card.pick), [true, ...Array(5).fill(undefined)]);
    assert.equal((await deck(ann, {}, true, 1))[0]!.userId, String(mine.other));
    const him = men.find((man) => man.userId.equals(mine.other))!;
    assert.deepEqual((await deck(him)).map((card) => [card.userId, card.pick]), [[String(ann.userId), true]]);
    // The ranking does not learn from who came first for another reason.
    const learned = await at(COLLECTIONS.SHOWN_CARDS).find({ viewer: ann.userId }).toArray();
    assert.ok(learned.length === 5 && !learned.some((card: any) => card.candidate.equals(mine.other)));

    for (const filters of [{ verifiedOnly: true }, { intent: "serious" }, { interests: ["music"] }]) {
      assert.ok(!(await deck(ann, filters)).some((card) => card.pick), JSON.stringify(filters));
    }
    assert.ok(!(await deck(ann, {}, false)).some((card) => card.pick));
    // She went to Paris.
    assert.ok(!(await deck(ann, { location: { type: "Point", coordinates: [2.35, 48.86] } })).some((card) => card.pick));
    // A dealbreaker set after the pick was made, by either of them, counts at once.
    await at(COLLECTIONS.PROFILES).updateOne({ userId: mine.other }, { $set: { intent: "casual", dealbreakers: ["intent"] } });
    assert.ok(!(await deck(ann)).some((card) => card.pick || card.userId === String(mine.other)));
    await at(COLLECTIONS.PROFILES).updateOne({ userId: mine.other }, { $set: { dealbreakers: [] } });
    assert.equal((await deck(ann))[0]!.pick, true);
    await discovery.pass(ann.userId, mine.other);
    assert.ok(!(await deck(ann)).some((card) => card.pick || card.userId === String(mine.other)));
  });

  it("is over after a day, and blocking ends it at once", async () => {
    const [ann, carl] = [person("female"), person("male")];
    const old = await dbWith(ann, carl);
    await makePicks(old.db, new Date(Date.now() - 26 * 60 * 60_000), shown);
    assert.equal((await old.picks()).length, 2);
    assert.deepEqual((await old.deck(ann)).map((card) => card.pick), [undefined]);
    const { db, at, deck } = await dbWith(ann, carl);
    await makePicks(db, new Date(), shown);
    await at(COLLECTIONS.BLOCKS).insertOne({ blockerUserId: carl.userId, blockedUserId: ann.userId, createdAt: new Date() });
    assert.equal((await deck(ann)).length, 0);
  });

  it("is not shown to the control group, which is followed too", async () => {
    const [ann, carl] = [person("female"), person("male")];
    const { db, deck, picks } = await dbWith(ann, carl);
    await makePicks(db, new Date(), held);
    assert.deepEqual((await deck(ann)).map((card) => card.pick), [undefined]);
    const mine = (await picks()).find((pick) => pick.member.equals(ann.userId));
    assert.equal(mine.arm, "control");
    assert.ok(mine.seenAt);
  });

  it("stops when members come back less, and reports the numbers", async () => {
    const [ann, carl] = [person("female"), person("male")];
    const { db, at, picks } = await dbWith(ann, carl);
    const seenAt = new Date(Date.now() - 5 * DAY_MS);
    for (let i = 0; i < 400; i++) {
      const [member, other] = [new ObjectId(), new ObjectId()];
      const arm = i % 2 ? "used" : "control";
      await at(COLLECTIONS.DAILY_PICKS).insertOne({ member, other, arm, createdAt: seenAt, seenAt });
      if (i % 4 === 0 || i % 20 === 1) {
        await at(COLLECTIONS.DAILY_ACTIVITY).insertOne({ userId: member, day: dayOf(new Date(seenAt.getTime() + DAY_MS)) });
      }
      if (i === 1) {
        await at(COLLECTIONS.LIKES).insertOne({ fromUserId: member, toUserId: other, status: "active", createdAt: seenAt });
        await at(COLLECTIONS.MATCHES).insertOne({
          participants: [member, other], participantKey: [String(member), String(other)].sort().join(":"),
          status: "active", messageAuthors: [member, other], matchedAt: seenAt,
        });
      }
    }
    const result = await picksResult(db);
    assert.deepEqual(result.arms.used, { total: 200, matched: 1, good: 1, returned: 20 });
    assert.deepEqual(result.arms.control, { total: 200, matched: 0, good: 0, returned: 100 });
    assert.deepEqual([result.likes, result.bad, result.stopped], [1, 0, true]);
    assert.equal(await makePicks(db, new Date(), shown), 0);
    assert.equal((await picks()).length, 400);
    const { ranking } = await new InsightsService(db).getAnalytics() as any;
    assert.equal(ranking.dailyPicks.status, "stopped");
    assert.deepEqual([ranking.dailyPicks.used.returnRate, ranking.dailyPicks.control.returnRate], [0.1, 0.5]);
  });
});
