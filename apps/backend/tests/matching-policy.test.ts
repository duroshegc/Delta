import "./helpers/env.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS as C } from "../src/types/database.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { buildParticipantKey } from "../src/lib/matching-service.ts";
import { trainCalls, trainRanking, weightsFor, queueUnderPressure } from "../src/lib/ranking-model.ts";
import { availability, calibration, explore, mutualLift, policyFor, WEEK } from "../src/lib/matching-policy.ts";

it("keeps first-week outcomes tied to actual exposures and excludes one-sided, late and unsafe contacts", async () => {
  const db = new InMemoryDb();
  const now = new Date();
  const start = new Date(+now - 2 * WEEK);
  for (const kind of ["repeat", "single", "late", "unseen", "pass", "blocked", "unanswered", "calls", "negative"]) {
    const viewer = new ObjectId(), candidate = new ObjectId();
    const card = { viewer, candidate, shownAt: start, policy: "current", arm: "standard", signals: { interests: 1 } };
    await db.collection(C.SHOWN_CARDS).insertOne({ ...card,
      ...(kind !== "unseen" ? { viewedAt: start } : {}),
      ...(kind !== "pass" ? { liked: true, decidedAt: start } : {}) });
    if (kind === "pass") continue;
    const times: Record<string, Date> = {};
    if (kind !== "calls") for (const day of [0, kind === "late" ? 7 : 1]) {
      if (kind === "single" && day > 0) continue;
      const at = new Date(+start + day * DAY_MS);
      times[viewer + "_" + day] = at;
      if (kind !== "unanswered") times[candidate + "_" + day] = at;
    }
    await db.collection(C.MATCHES).insertOne({ participantKey: buildParticipantKey(viewer, candidate),
      status: "active", matchedAt: start, messageTimes: times,
      feedback: kind === "negative" ? { [String(viewer)]: { enjoyed: false, at: start } } : {},
      messageAuthors: kind === "calls" ? [] : kind === "unanswered" ? [viewer] : [viewer, candidate] });
    if (kind === "blocked") await db.collection(C.BLOCKS).insertOne({
      blockerUserId: viewer, blockedUserId: candidate, createdAt: start,
    });
    if (kind === "calls") for (const day of [1, 2]) await db.collection(C.LIVE_SESSIONS).insertOne({
      participants: [viewer, candidate], status: "completed", durationSeconds: 200,
      startedAt: new Date(+start + day * DAY_MS - 200000), endedAt: new Date(+start + day * DAY_MS),
    });
  }
  const model = await trainRanking(db as any, now);
  assert.equal(model.policy!.current.total, 8);
  assert.equal(model.policy!.current.good, 2);
});

it("uses distinct members to estimate two-way success and shrinks sparse cells", () => {
  const { table, add } = calibration();
  const first = new ObjectId();
  const promising = { interests: 0.8, reciprocal: 0.3 };
  for (let i = 0; i < 500; i++) add(first, promising, true);
  assert.equal(table.all!.count, 1);
  assert.equal(mutualLift(table, promising), 0);
  for (let i = 0; i < 50; i++) {
    add(new ObjectId(), promising, i < 25);
    add(new ObjectId(), { ...promising, reciprocal: -0.1 }, i < 5);
  }
  assert.ok(mutualLift(table, promising) > 0);
  assert.ok(mutualLift(table, { ...promising, reciprocal: -0.1 }) < 0);
});

it("uses recurring shared hours and leaves missing history neutral", async () => {
  const db = new InMemoryDb();
  const [viewer, common, different, sparse] = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()] as const;
  const now = new Date();
  for (let day = 1; day <= 5; day++) for (const id of [viewer, common, different, sparse]) {
    if (id === sparse && day > 2) continue;
    await db.collection(C.DAILY_ACTIVITY).insertOne({ userId: id,
      day: dayOf(new Date(+now - day * DAY_MS)), hours: [id === different ? 10 : 18] });
  }
  const scores = await availability(db as any, viewer, [common, different, sparse], now);
  assert.equal(scores.get(String(common)), 0.5);
  assert.equal(scores.get(String(different)), 0);
  assert.equal(scores.has(String(sparse)), false);
});

it("explores at most one near-tie below the first three and records the sampling probability", () => {
  const picked = Array.from({length: 5}, () => ({ interests: ["Art"], priority: 50 }));
  const front = picked.slice(0, 4);
  const other = { interests: ["Cycling"], priority: 48 };
  const pool = [...picked, { interests: ["Music"], priority: 45 }, { interests: ["Jazz"], priority: 50 }, other];
  assert.equal(explore(picked, pool, ["Jazz"], () => 0.3), undefined);
  assert.equal(explore(picked, pool, ["Jazz"], () => 0)?.probability, 0.2);
  assert.deepEqual(picked, [...front, other]);
});

it("holds entire queue windows together and isolates the standard policy from signal trials", async () => {
  const before = process.env.MATCHING_BASELINE;
  try {
    process.env.MATCHING_BASELINE = "on";
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
      const start = i * 1800000;
      assert.equal(policyFor(new Date(start)), policyFor(new Date(start + 1799999)));
      seen.add(policyFor(new Date(start)));
    }
    assert.equal(seen.size, 2);
    const baseline = await weightsFor(new InMemoryDb() as any, "discovery", new ObjectId(), [], true);
    assert.equal(baseline.weights.mutual, 0);
    assert.equal(baseline.weights.availability, 0);
    assert.deepEqual(baseline.trials, {});
  } finally { process.env.MATCHING_BASELINE = before; }
});

it("includes cancelled, expired and unanswered searches and skips the optional hold under pressure", async () => {
  const db = new InMemoryDb();
  const now = new Date(), createdAt = new Date(+now - 3600000);
  const updatedAt = new Date(+createdAt + 60000);
  for (let i = 0; i < 100; i++) {
    const sessionId = String(i);
    const ticket = { createdAt, updatedAt, rung: i < 15 ? [new ObjectId()] : [], policy: "current", userId: new ObjectId() };
    if (i < 25) {
      await db.collection(C.LIVE_MATCH_TICKETS).insertOne({ ...ticket, status: i ? "cancelled" : "expired" });
      continue;
    }
    await db.collection(C.LIVE_MATCH_TICKETS).insertOne({ ...ticket, sessionId, status: "matched" });
    await db.collection(C.LIVE_SESSIONS).insertOne({ sessionId, status: "completed",
      createdAt, endedAt: new Date(+updatedAt + 200000), participants: [ticket.userId, new ObjectId()],
      signals: {}, ...(i < 50 ? {} : { startedAt: updatedAt, durationSeconds: 200 }) });
  }
  const row = (await trainCalls(db as any, now)).policy!.current;
  assert.deepEqual(row, { total: 100, good: 50, abandoned: 25, unanswered: 25, missedRings: 15, waitP90: 260 });
  assert.equal(queueUnderPressure(row), true);
  assert.equal(queueUnderPressure({ ...row, total: 99 }), false);
});

it("holds back a ranking when initial chat rates tie but repeat conversations fall", async () => {
  const db = new InMemoryDb();
  const now = new Date(), start = new Date(+now - 10 * DAY_MS);
  for (const arm of ["learned", "holdout"]) {
    for (let i = 0; i < 100; i++) {
      const viewer = new ObjectId(), candidate = new ObjectId();
      const messageTimes: Record<string, Date> = {};
      for (const day of arm === "learned" ? [1] : [1, 2]) {
        for (const id of [viewer, candidate]) messageTimes[id + "_" + day] = new Date(+start + day * DAY_MS);
      }
      await db.collection(C.MATCHES).insertOne({ participantKey: buildParticipantKey(viewer, candidate),
        status: "active", matchedAt: start, messageAuthors: [viewer, candidate], messageTimes });
      await db.collection(C.SHOWN_CARDS).insertOne({ viewer, candidate, arm, policy: "current",
        signals: {}, viewedAt: start, decidedAt: start, liked: true });
    }
  }
  const model = await trainRanking(db as any, now);
  assert.equal(model.arms!.learned.good, model.arms!.holdout.good);
  assert.equal(model.arms!.holdout.sustained, 100);
  assert.equal(model.stopped, "outcomes");
});
