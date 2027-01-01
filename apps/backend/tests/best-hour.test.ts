import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { bestHour } from "../src/lib/best-hour.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { COLLECTIONS } from "../src/types/database.ts";

const NOW = new Date("2026-07-20T12:00:00Z");
const NEW_YORK = "America/New_York";

/** Members who are there at some hours (UTC) with these chances. */
async function filled(chances: Record<number, number>, { members = 300, days = 20 } = {}) {
  let seed = 11;
  const roll = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const db = new InMemoryDb() as any;
  const rows: any[] = [];
  for (let m = 0; m < members; m++) {
    const userId = new ObjectId();
    for (let d = 1; d <= days; d++) {
      const hours = Object.entries(chances).filter(([, chance]) => roll() < chance).map(([hour]) => Number(hour));
      rows.push({ userId, day: new Date(NOW.getTime() - d * 86_400_000).toISOString().slice(0, 10), hours });
    }
  }
  await db.collection(COLLECTIONS.DAILY_ACTIVITY).insertMany(rows);
  return db;
}

describe("best time for Power Hour", () => {
  it("suggests a clearly busier hour, on the clock of its zone", async () => {
    // 23:00 UTC is 19:00 in New York in summer. Power Hour at 21:00 is 1:00 UTC.
    const db = await filled({ 23: 0.5, 0: 0.2, 1: 0.2, 2: 0.2 });
    const createdAt = new Date("2026-07-15T23:30:00Z");
    await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany([
      { billingStatus: "settled", createdAt }, { billingStatus: "free", createdAt },
    ]);
    const result = await bestHour(db, "21:00-22:00", NEW_YORK, NOW);
    assert.deepEqual([result.busiest, result.current, result.advice, result.members], [19, 21, "move", 300]);
    assert.ok(Math.abs(result.hours[19]!.share - 0.5) < 0.03);
    assert.equal(result.hours[19]!.paidCalls, 1);
  });

  it("stays with the time when nothing is clearly better", async () => {
    for (const other of [0.3, 0.32]) {
      const db = await filled({ 18: other, 0: 0.3, 1: 0.3, 2: 0.3 });
      assert.equal((await bestHour(db, "21:00-22:00", NEW_YORK, NOW)).advice, "good");
    }
  });

  it("does not take the crowd of Power Hour itself for a good time", async () => {
    const db = await filled({ 23: 0.4, 0: 0.1, 1: 0.9, 2: 0.1 });
    const result = await bestHour(db, "21:00-22:00", NEW_YORK, NOW);
    assert.deepEqual([result.busiest, result.advice], [19, "move"]);
    assert.ok(result.hours[21]!.share < 0.15);
  });

  it("waits for enough members and days, and works without Power Hour", async () => {
    const few = await bestHour(await filled({ 23: 0.5 }, { members: 50 }), "21:00-22:00", NEW_YORK, NOW);
    assert.equal(few.advice, "waiting");
    const short = await bestHour(await filled({ 23: 0.5 }, { days: 7 }), "21:00-22:00", NEW_YORK, NOW);
    assert.equal(short.advice, "waiting");
    const empty = await bestHour(new InMemoryDb() as any, "21:00-22:00", NEW_YORK, NOW);
    assert.deepEqual([empty.advice, empty.busiest, empty.members], ["waiting", null, 0]);
    const off = await bestHour(await filled({ 23: 0.5 }), "off", NEW_YORK, NOW);
    assert.deepEqual([off.advice, off.current, off.busiest], ["move", null, 19]);
  });

  it("is part of the analytics", async () => {
    const { bestHour: result } = (await new InsightsService(await filled({ 23: 0.5 }), NOW).getAnalytics()) as any;
    assert.equal(result.hours.length, 24);
  });
});
