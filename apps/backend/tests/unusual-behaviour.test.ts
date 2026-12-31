import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { dayOf } from "../src/lib/activity.ts";
import { checkBehaviour, checkForScams, ScamRiskService } from "../src/lib/scam-risk.ts";
import { currentNormal, learnNormal, unusualSign, type Behaviour } from "../src/lib/unusual-behaviour.ts";

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];

function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const quiet: Behaviour = { likes: 0, pace: 0, people: 0, unanswered: 0, hours: 0 };

/** Ordinary members, from hardly here to very keen. `keen` stretches the difference. */
function ordinary(count: number, seed: number, keen = 0.7): Behaviour[] {
  const roll = dice(seed);
  const around = (middle: number, spread = keen) =>
    Math.round(middle * Math.exp(spread * Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(2 * Math.PI * roll())));
  return Array.from({ length: count }, () => {
    const people = roll() < 0.5 ? 0 : around(3);
    return { likes: around(8), pace: around(20), people, unanswered: Math.floor(people * roll()),
      hours: Math.min(18, 1 + around(3, 0.5)) };
  });
}

async function setUp() {
  const db = new InMemoryDb();
  const now = new Date();
  const member = async (name: string) => {
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.USERS)
      .insertOne({ _id, email: name, status: "active", createdAt: new Date(now.getTime() - 60 * DAY) });
    await db.collection(COLLECTIONS.PROFILES)
      .insertOne({ userId: _id, displayName: name, verificationStatus: "none" });
    await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertOne({ userId: _id, day: dayOf(now) });
    return _id;
  };
  const like = (fromUserId: ObjectId, count: number, every: number) =>
    db.collection(COLLECTIONS.LIKES).insertMany(Array.from({ length: count }, (_, i) => (
      { fromUserId, toUserId: new ObjectId(), status: "active", createdAt: new Date(now.getTime() - 1000 - i * every) })));
  const write = async (senderId: ObjectId, count: number, answered: boolean, every = MINUTE) => {
    for (let i = 0; i < count; i++) {
      const [other, matchId] = [new ObjectId(), new ObjectId()];
      await db.collection(COLLECTIONS.MATCHES).insertOne({ _id: matchId, participants: [senderId, other],
        status: "active", writers: answered ? [senderId, other] : [senderId] });
      await db.collection(COLLECTIONS.MESSAGES).insertOne({ matchId, conversationId: matchId, senderId,
        recipientIds: [other], type: "text", text: `Hi ${i}`, createdAt: new Date(now.getTime() - 1000 - i * every) });
    }
  };
  return { db, now, member, like, write, service: new ScamRiskService(db as any) };
}

describe("unusual behaviour", () => {
  it("hardly ever points at ordinary members, also when some are very keen", () => {
    for (const keen of [0.5, 0.7, 1]) {
      const members = ordinary(5000, 10 * keen, keen);
      const normal = learnNormal(members);
      const signs = members.flatMap((one) => unusualSign(one, normal) ?? []);
      assert.ok(signs.length <= 5, `${signs.length} of 5000 at ${keen}`);
      assert.equal(signs.filter((sign) => sign.points >= 50).length, 0);
    }
  });

  it("finds robots, even when they are one in ten", () => {
    const robot = { likes: 400, pace: 350, people: 90, unanswered: 85, hours: 24 };
    const normal = learnNormal([...ordinary(900, 1), ...Array<Behaviour>(100).fill(robot)]);
    assert.equal(unusualSign(robot, normal)?.points, 50);
    // One kind counts once, however extreme.
    assert.equal(unusualSign({ ...quiet, likes: 4000, pace: 3000 }, normal)?.points, 25);
  });

  it("has a cautious guess before there are enough members", () => {
    assert.deepEqual(learnNormal(ordinary(99, 2)), {});
    assert.equal(unusualSign({ likes: 60, pace: 150, people: 20, unanswered: 15, hours: 16 }), null);
    assert.equal(unusualSign({ likes: 400, pace: 350, people: 90, unanswered: 85, hours: 24 })?.points, 50);
    // When nobody does much, doing something is still fine.
    const sleepy = learnNormal(Array<Behaviour>(200).fill({ likes: 1, pace: 1, people: 1, unanswered: 1, hours: 1 }));
    assert.equal(unusualSign({ likes: 50, pace: 100, people: 25, unanswered: 15, hours: 15 }, sleepy), null);
  });

  it("lists who is unusual in two ways, and keeps it for a week", async () => {
    const { db, now, member, like, write, service } = await setUp();
    for (let i = 0; i < 120; i++) {
      const id = await member(`Member ${i}`);
      await like(id, 3 + (i % 12), 5 * MINUTE);
      await write(id, 1 + (i % 4), true);
    }
    const [liker, robot, popular] = [await member("Liker"), await member("Robot"), await member("Popular")];
    await like(liker, 300, 20_000);
    await like(robot, 300, 4 * MINUTE);
    await write(robot, 60, false);
    await write(popular, 12, true);
    assert.equal(await checkBehaviour(db as any, now), 2);
    assert.ok((await currentNormal(db as any))?.likes);
    const [found, ...rest] = await service.list(10);
    assert.equal(rest.length, 0);
    assert.equal(found!.userName, "Robot");
    assert.match(found!.signs[0]!.text, /^Unusual: .*wrote to 60 people in a day.* \(normal: \d+\)/);
    // Someone who only likes a lot is known, but not listed.
    const risk = await db.collection(COLLECTIONS.SCAM_RISKS).findOne({ userId: liker });
    assert.deepEqual([risk!.score, risk!.open], [25, false]);
    // Nothing happens by itself.
    assert.equal((await db.collection(COLLECTIONS.USERS).findOne({ _id: robot }))!.status, "active");

    const later = (days: number) => new Date(now.getTime() + days * DAY);
    assert.equal((await service.score(robot, later(3)))!.open, true);
    const over = (await service.score(robot, later(8)))!;
    assert.deepEqual([over.open, over.score, over.unusual], [false, 0, undefined]);
  });

  it("does not count calls, answered chats or what happened before", async () => {
    const { db, now, member, like, write, service } = await setUp();
    const id = await member("Ada");
    await like(id, 25, 2 * HOUR);
    await write(id, 25, true);
    await db.collection(COLLECTIONS.MESSAGES).insertMany(Array.from({ length: 50 }, () => (
      { matchId: new ObjectId(), senderId: id, recipientIds: [new ObjectId()], type: "call", createdAt: now })));
    await checkForScams(db as any, now, []);
    assert.equal(await checkBehaviour(db as any, now), 0);
    assert.deepEqual(await service.list(10), []);
  });
});
