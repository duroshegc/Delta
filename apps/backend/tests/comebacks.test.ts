import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { absences, missedAfter, sendComebacks, trainComebacks, usualHour } from "../src/lib/comebacks.ts";
import { COLLECTIONS } from "../src/types/database.ts";

const now = new Date("2026-12-30T18:10:00Z");
const ago = (days: number) => new Date(+now - days * DAY_MS);
/** Power Hour far from 18:00 UTC */
const hour = { active: false, startsAt: new Date("2026-12-31T02:00:00Z"), endsAt: new Date("2026-12-31T03:00:00Z") };
const none = new Set<number>();

function setUp() {
  const db = new InMemoryDb();
  const sent: string[] = [];
  const push: any = {
    enabled: true,
    wants: (user: any, kind: string) => user.preferences?.notifications?.[kind] !== false,
    send: async (userId: ObjectId, { title }: any) => sent.push(`${names.get(String(userId))}: ${title}`),
  };
  const names = new Map<string, string>();
  let next = 0;
  /** Was here on each of these days ago, the smallest last. `control` is decided by the end of the id. */
  const member = async (name: string, daysAgo: number[], { control = false, notifications = {} } = {}) => {
    const userId = new ObjectId(`${String(++next).padStart(20, "0")}${control ? "0007" : "0001"}`);
    names.set(String(userId), name);
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: userId, status: "active", preferences: { notifications } });
    await db.collection(COLLECTIONS.PROFILES).insertOne({
      _id: new ObjectId(), userId, visibility: "active", lastActiveAt: ago(Math.min(...daysAgo)),
    });
    await db.collection(COLLECTIONS.DEVICES).insertOne({ _id: new ObjectId(), userId, utcOffset: 0, updatedAt: now });
    for (const days of daysAgo) {
      await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertOne({ userId, day: dayOf(ago(days)), hours: [18] });
    }
    return userId;
  };
  const like = (fromUserId: ObjectId, toUserId: ObjectId, days = 1) => db.collection(COLLECTIONS.LIKES)
    .insertOne({ _id: new ObjectId(), fromUserId, toUserId, status: "active", createdAt: ago(days) });
  const match = (a: ObjectId, b: ObjectId) => db.collection(COLLECTIONS.MATCHES)
    .insertOne({ _id: new ObjectId(), participants: [a, b], status: "active", matchedAt: ago(1) });
  const chat = (a: ObjectId, b: ObjectId, unread: number) => db.collection(COLLECTIONS.CONVERSATIONS)
    .insertOne({ _id: new ObjectId(), participants: [a, b], status: "active", unreadCounts: { [String(a)]: unread, [String(b)]: 0 } });
  const check = async (at = now) => {
    sent.length = 0;
    await sendComebacks(db as any, push, at, hour);
    return [...sent].sort();
  };
  return { db, member, like, match, chat, check };
}

const daily = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

describe("comebacks", () => {
  it("knows what is long for each member", () => {
    assert.deepEqual(absences(["2026-12-30", "2026-12-01", "2026-12-02", "2026-12-02"]), [1, 28]);
    assert.equal(missedAfter(new Array(20).fill(1)), 3);
    assert.equal(missedAfter(new Array(8).fill(7)), 8);
    // Nothing known: what is usual for everyone.
    assert.equal(missedAfter([]), 5);
    assert.equal(missedAfter([], new Array(21).fill(0).map((_, i) => (i < 9 ? 0.5 : 1))), 11);
  });

  it("finds their hour in the daytime, away from other reminders", () => {
    const days = [{ day: "a", hours: [18, 20] }, { day: "b", hours: [18] }, { day: "c", hours: [3] }, { day: "d", hours: [3, 3] }, { day: "e", hours: [3] }];
    assert.equal(usualHour(days, 0, none), 18);
    assert.equal(usualHour(days, 0, new Set([18])), 20);
    // 3:00 UTC is early afternoon in Tokyo, and 18:00 is at night.
    assert.equal(usualHour(days, 540, none), 3);
    assert.equal(usualHour([], -300, none), 23);
  });

  it("writes once, only to someone who is missed and has something waiting", async () => {
    const { member, like, match, chat, check } = setUp();
    const other = await member("other", [0]);
    const second = await member("second", [0]);
    const missed = await member("missed", daily);
    const weekly = await member("weekly", [5, 12, 19, 26, 33, 40, 47, 54]);
    const control = await member("control", daily, { control: true });
    await member("nothing waits", daily);
    for (const to of [missed, weekly, control]) await like(other, to);
    await like(second, missed);
    const matched = await member("matched", daily);
    await like(other, matched);
    await match(other, matched);
    const written = await member("written", daily);
    await match(other, written);
    await chat(written, other, 3);

    assert.deepEqual(await check(new Date(+now - 2 * 60 * 60_000)), []);
    assert.deepEqual(await check(), [
      "matched: You have a new match", "missed: 2 people like you", "written: 3 messages are waiting for you",
    ]);
    assert.deepEqual(await check(), []);
    assert.deepEqual(await check(new Date(+now + DAY_MS)), []);
  });

  it("counts nobody who is blocked, gone or suspect, and follows the switches", async () => {
    const { db, member, like, match, check } = setUp();
    const blocked = await member("blocked", [0]);
    const gone = await member("gone", [0]);
    const suspect = await member("suspect", [0]);
    const away = await member("away", [20]);
    const fine = await member("fine", [0]);
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: gone }, { $set: { status: "deleted" } });
    await db.collection(COLLECTIONS.SCAM_RISKS).insertOne({ userId: suspect, open: true });
    const missed = await member("missed", daily);
    await db.collection(COLLECTIONS.BLOCKS).insertOne({ blockerUserId: missed, blockedUserId: blocked });
    for (const from of [blocked, gone, suspect, away]) await like(from, missed);
    // From before they were last here
    await like(fine, missed, 9);
    const quiet = await member("quiet", daily, { notifications: { matches: false } });
    await like(fine, quiet);
    await match(fine, quiet);
    assert.deepEqual(await check(), []);
    await match(fine, missed);
    assert.deepEqual(await check(), ["missed: You have a new match"]);
  });

  it("does not promise a like that Discovery would not show", async () => {
    const { db, member, like, check } = setUp();
    const set = (userId: ObjectId, fields: object) =>
      db.collection(COLLECTIONS.PROFILES).updateOne({ userId }, { $set: fields });
    const [older, strict, reported, fine] = [
      await member("older", [0]), await member("strict", [0]), await member("reported", [0]), await member("fine", [0]),
    ];
    const missed = await member("missed", daily);
    const ageRange = { min: 25, max: 35 };
    await set(missed, { age: 30, ageRange, intent: "dating", dealbreakers: ["age"] });
    for (const id of [older, strict, reported, fine]) await set(id, { age: 30, ageRange, intent: "dating" });
    await set(older, { age: 50 });
    await set(strict, { intent: "friendship", dealbreakers: ["intent"] });
    await db.collection(COLLECTIONS.REPORTS).insertOne({ reporterUserId: missed, reportedUserId: reported });
    for (const from of [older, strict, reported]) await like(from, missed);
    assert.deepEqual(await check(), []);
    await like(fine, missed);
    assert.deepEqual(await check(), ["missed: Someone likes you"]);
  });

  it("learns what is usual, and stops when it does harm", async () => {
    const { db, member, like, check } = setUp();
    for (let i = 0; i < 120; i++) await member("weekly", [0, 7, 14, 21]);
    const model = await trainComebacks(db as any, now);
    assert.equal(model.members, 120);
    assert.deepEqual([model.everyone![5], model.everyone![6]], [0, 1]);
    assert.equal(missedAfter([], model.everyone!), 8);

    const add = async (arm: string, back: boolean, off: boolean) => {
      const userId = new ObjectId();
      await db.collection(COLLECTIONS.COMEBACKS).insertOne({ _id: String(userId), userId, reason: "like", arm, sentAt: ago(10) });
      await db.collection(COLLECTIONS.USERS)
        .insertOne({ _id: userId, status: "active", preferences: { notifications: { matches: !off } } });
      // Eight days ago is in time, five is too late.
      await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertOne({ userId, day: dayOf(ago(back ? 8 : 5)) });
    };
    for (let i = 0; i < 200; i++) {
      await add("used", i % 10 < 4, i % 10 < 3);
      await add("control", i % 10 < 2, false);
    }
    const harmed = await trainComebacks(db as any, now);
    assert.deepEqual(harmed.arms, { used: { total: 200, back: 80, off: 60 }, control: { total: 200, back: 40, off: 0 } });
    assert.equal(harmed.stopped, true);
    await like(await member("other", [0]), await member("missed", daily));
    assert.deepEqual(await check(), []);
  });
});
