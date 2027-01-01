import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { DAY_MS, dayOf, recordActivity } from "../src/lib/activity.ts";
import {
  planEarlyReminders, sendPlannedReminders, sendPowerHourReminders,
} from "../src/lib/power-hour-reminders.ts";
import { bestLead, timingResult, type ActiveDay } from "../src/lib/reminder-timing.ts";
import { COLLECTIONS } from "../src/types/database.ts";

// 21:00 to 22:00 in New York, in winter.
const hour = {
  active: false, startsAt: new Date("2026-12-30T02:00:00Z"), endsAt: new Date("2026-12-30T03:00:00Z"),
};
const at = (minutes: number) => new Date(+hour.startsAt + minutes * 60_000);
const newYork = -300;
const always = () => true;
/** The last days, each with the same hours in UTC */
const days = (count: number, ...hours: number[]): ActiveDay[] =>
  Array.from({ length: count }, (_, i) => ({ day: dayOf(new Date(+hour.startsAt - (i + 1) * DAY_MS)), hours }));

function setUp() {
  const db = new InMemoryDb();
  const sent: string[] = [];
  const push: any = {
    enabled: true,
    wants: (user: any) => user.preferences?.notifications?.powerHour !== false,
    deliver: async (device: any, { title }: any) => Boolean(sent.push(`${device.token}: ${title}`)),
  };
  let next = 0;
  /** `control` is decided by the end of the id. */
  const member = async (token: string, active: ActiveDay[], { control = false, utcOffset = newYork } = {}) => {
    const userId = new ObjectId(`${String(++next).padStart(20, "0")}${control ? "0003" : "0001"}`);
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: userId, status: "active" });
    await db.collection(COLLECTIONS.DEVICES)
      .insertOne({ _id: new ObjectId(), userId, token, utcOffset, updatedAt: at(-900) });
    for (const day of active) await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertOne({ userId, ...day });
    return userId;
  };
  const check = async (minutes: number) => {
    sent.length = 0;
    for (const work of [planEarlyReminders, sendPlannedReminders, sendPowerHourReminders]) {
      await work(db as any, push, hour, at(minutes));
    }
    return [...sent].sort();
  };
  return { db, member, check };
}

describe("the time of a reminder", () => {
  it("is the hour someone usually comes, once that is clear", () => {
    // 18:00 UTC is eight hours before.
    assert.equal(bestLead(days(10, 18), hour.startsAt, always), 8);
    assert.equal(bestLead(days(4, 18), hour.startsAt, always), null);
    assert.equal(bestLead(days(10, 18), hour.startsAt, (lead) => lead !== 8), null);
    // Already there at the usual time, or never at a time that helps.
    assert.equal(bestLead(days(10, 18, 23), hour.startsAt, always), null);
    assert.equal(bestLead(days(10, 5), hour.startsAt, always), null);
    // From before hours were kept.
    assert.equal(bestLead(days(10).map(({ day }) => ({ day })), hour.startsAt, always), null);
    // A different hour every day is no habit.
    assert.equal(bestLead(days(12).map(({ day }, i) => ({ day, hours: [(14 + i) % 24] })), hour.startsAt, always), null);
    // What they do lately counts more.
    const changed = [...days(28, 15).slice(10), ...days(10, 20)];
    assert.equal(bestLead(changed, hour.startsAt, always), 6);
  });

  it("moves the first reminder and never adds one", async () => {
    const { member, check } = setUp();
    await member("habit", days(10, 18));
    await member("control", days(10, 18), { control: true });
    await member("no-habit", days(2, 18));
    // 15:00 in London, but Power Hour is at 2:00 there.
    await member("london", days(10, 15), { utcOffset: 0 });
    const early = "Power Hour is at 9:00 PM";
    assert.deepEqual(await check(-12 * 60), []);
    assert.deepEqual(await check(-8 * 60), [`habit: ${early}`]);
    assert.deepEqual(await check(-8 * 60 + 1), []);
    assert.deepEqual(await check(-180), [`control: ${early}`, `no-habit: ${early}`]);
    assert.equal((await check(-10)).length, 3);
    assert.equal((await check(0)).length, 3);
  });

  it("respects what was switched off after planning, and a late start of the server", async () => {
    const { db, member, check } = setUp();
    const userId = await member("habit", days(10, 18));
    await check(-12 * 60);
    await db.collection(COLLECTIONS.USERS)
      .updateOne({ _id: userId }, { $set: { preferences: { notifications: { powerHour: false } } } });
    assert.deepEqual(await check(-8 * 60), []);

    const late = setUp();
    await late.member("habit", days(10, 18));
    // Their hour is over, so the usual time it is.
    assert.deepEqual(await late.check(-7 * 60), []);
    assert.equal((await late.check(-180)).length, 1);
  });

  it("compares who came, and stops when fewer do", async () => {
    const { db } = setUp();
    const add = async (arm: string, came: boolean, sentAt: Date | undefined = at(-300)) => {
      const userId = new ObjectId();
      await db.collection(COLLECTIONS.REMINDER_PLANS)
        .insertOne({ _id: String(userId), userId, startsAt: hour.startsAt, arm, ...(sentAt ? { sentAt } : {}) });
      await db.collection(COLLECTIONS.DAILY_ACTIVITY)
        .insertOne({ userId, day: dayOf(hour.startsAt), hours: came ? [2] : [1] });
    };
    for (let i = 0; i < 200; i++) {
      await add("used", i % 10 < 2);
      await add("control", i % 10 < 5);
    }
    assert.equal((await timingResult(db as any, at(60))).arms.used.total, 0);
    const result = await timingResult(db as any, at(180));
    assert.deepEqual(result.arms, { used: { total: 200, came: 40 }, control: { total: 200, came: 100 } });
    assert.equal(result.stopped, true);
  });

  it("keeps the hours at which someone was here", async () => {
    const db = new InMemoryDb();
    const userId = new ObjectId();
    for (const time of ["08:05", "08:40", "19:10"]) recordActivity(db as any, userId, new Date(`2026-12-30T${time}:00Z`));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const rows = await db.collection(COLLECTIONS.DAILY_ACTIVITY).find({}).toArray() as any[];
    assert.deepEqual(rows.map((row) => row.hours), [[8, 19]]);
  });
});
