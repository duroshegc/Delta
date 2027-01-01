import "./helpers/env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS as C } from "../src/types/database.ts";
import { DAY_MS, dayOf } from "../src/lib/activity.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { liveConversationFit } from "../src/lib/conversation-fit.ts";
import { fatigue } from "../src/lib/deck-fatigue.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { buildParticipantKey, MatchingService } from "../src/lib/matching-service.ts";
import { calibration, connectionDays, mutualLift, WEEK } from "../src/lib/matching-policy.ts";
import { personalWeights } from "../src/lib/personal-weights.ts";
import { preferenceShift } from "../src/lib/preference-shift.ts";
import { bestPartner, scarcity } from "../src/lib/queue-pairing.ts";
import { scoreOf, STANDARD_WEIGHTS, trainCalls, trainRanking } from "../src/lib/ranking-model.ts";
import { rhythmFit, rhythmOf, rhythmScores } from "../src/lib/reply-rhythm.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { WalletService } from "../src/lib/wallet-service.ts";

const HOUR = 3_600_000;
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const id = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));
const near = { type: "Point", coordinates: [-97.74, 30.27] };
const far = { type: "Point", coordinates: [-95.37, 29.76] };
const person = (userId: ObjectId, displayName: string, more = {}) => ({
  _id: new ObjectId(), userId, displayName, dateOfBirth: new Date("1996-01-01"), age: 30, gender: "female",
  lookingFor: ["female"], bio: "Hello", intent: "serious", country: "US", location: near, locationUpdatedAt: new Date(),
  ageRange: { min: 18, max: 60 }, maxDistance: 50, interests: ["music"], prompts: [], photos: [], videos: [],
  verificationStatus: "verified", visibility: "active", completionScore: 80,
  createdAt: new Date(0), updatedAt: new Date(), lastActiveAt: new Date(), ...more,
});
const discovery = (db: InMemoryDb) => {
  const at = (name: string) => db.collection(name) as any;
  return new DiscoveryService(at(C.PROFILES), at(C.MEDIA), at(C.LIKES), at(C.MATCHES), new SafetyService(db as any),
    at(C.PASSES), at(C.USERS), db as any);
};
async function room(...members: object[]) {
  const db = new InMemoryDb();
  const ids = members.map(() => new ObjectId());
  await db.collection(C.PROFILES).insertMany(members.map((more, i) => person(ids[i]!, `P${i}`, more)));
  for (const userId of ids) await new WalletService(db as any).ensureWallet(userId);
  const service = new LiveMatchService(db as any);
  const search = (i: number, more = {}) => service.search({ userId: ids[i]!, mode: "random", interests: [],
    idempotencyKey: String(new ObjectId()), ...more });
  const usedUp = (i: number) => db.collection(C.LIVE_SESSIONS).insertMany(Array.from({ length: 5 }, () => ({
    sessionId: String(new ObjectId()), mode: "random", status: "completed", participants: [ids[i], new ObjectId()],
    createdAt: new Date(0), startedAt: new Date() })));
  return { db, ids, service, search, usedUp };
}

describe("calls someone pays for", () => {
  for (const [name, apart] of [["skipped", {}], ["without a common language", { languages: ["fr"] }]] as const) {
    it(`never go to a person ${name}, whoever of the two pays`, async () => {
      for (const payer of [0, 1]) {
        const { db, ids, service, search, usedUp } = await room({ languages: ["en"] }, { languages: ["en"], ...apart });
        if (name === "skipped") await db.collection(C.LIVE_SESSIONS).insertOne({ sessionId: "before", mode: "random",
          participants: ids, status: "completed", createdAt: new Date(Date.now() - HOUR), decisions: { [String(ids[1])]: "skip" } });
        await usedUp(payer);
        const first = await search(0, { agreedCost: 3 });
        const second = await search(1, { agreedCost: 3 });
        // Waiting longer does not change it.
        await db.collection(C.LIVE_MATCH_TICKETS).updateMany({}, { $set: { createdAt: new Date(Date.now() - 60_000) } });
        assert.equal((await service.getStatus(ids[0]!, first.ticket._id)).session, undefined);
        // Without delts it is still better than nobody.
        await db.collection(C.LIVE_MATCH_TICKETS).updateMany({}, { $unset: { reservationId: "" } });
        db.collection(C.LIVE_SESSIONS).docs = db.collection(C.LIVE_SESSIONS).docs.filter((s) => s.sessionId === "before");
        assert.ok((await service.getStatus(ids[1]!, second.ticket._id)).session);
      }
    });
  }
});

describe("one call at a time", () => {
  const busy = (member: ObjectId) => ({ sessionId: String(new ObjectId()), participants: [member, new ObjectId()],
    joinedParticipants: [], status: "active", mode: "direct", createdAt: new Date() });

  it("leaves out people on any kind of call, and tells the caller to finish theirs", async () => {
    const { db, ids, service, search } = await room({}, {});
    const { ticket } = await search(0);
    await db.collection(C.LIVE_SESSIONS).insertOne(busy(ids[0]!));
    assert.equal((await search(1)).session, undefined);
    assert.equal((await service.getStatus(ids[0]!, ticket._id)).session, undefined);
    const wallets = new WalletService(db as any);
    await assert.rejects(search(0, { mode: "interests", interests: ["music"] }), /Finish your other call/);
    assert.equal((await wallets.getWallet(ids[0]!)).wallet.reservedBalance, 0);
    db.collection(C.LIVE_SESSIONS).docs.length = 0;
    assert.ok((await service.getStatus(ids[0]!, ticket._id)).session);
  });

  it("starts only one when a match calls while a search finds someone", async () => {
    for (let round = 0; round < 5; round++) {
      const { db, ids, service, search } = await room({}, {}, {});
      await new MatchingService(db as any).matchAfterCall(ids[0]!, ids[2]!);
      const { conversations } = await new ChatService(db as any).listConversations(ids[0]!, 5);
      await search(0);
      await Promise.allSettled([search(1), service.call(ids[2]!, new ObjectId(conversations[0]!.id))]);
      const calls = db.collection(C.LIVE_SESSIONS).docs.filter((s) => s.participants.some((p: ObjectId) => p.equals(ids[0]!)));
      assert.equal(calls.length, 1);
    }
  });

  it("refuses a direct call from someone who is on another one", async () => {
    const { db, ids, service } = await room({}, {});
    await new MatchingService(db as any).matchAfterCall(ids[0]!, ids[1]!);
    const { conversations } = await new ChatService(db as any).listConversations(ids[0]!, 5);
    await db.collection(C.LIVE_SESSIONS).insertOne(busy(ids[0]!));
    const chat = new ObjectId(conversations[0]!.id);
    await assert.rejects(service.call(ids[0]!, chat), /Finish your other call/);
    await assert.rejects(service.call(ids[1]!, chat), /on another call/);
  });
});

describe("what someone said afterwards", () => {
  async function calls(more: (viewer: ObjectId, partner: ObjectId, at: Date) => object) {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    const at = new Date(Date.now() - 3 * DAY_MS);
    for (let i = 0; i < 4; i++) {
      const partner = new ObjectId();
      await db.collection(C.PROFILES).insertOne(person(partner, "P", { interests: ["chess"] }));
      await db.collection(C.MATCHES).insertOne({ participants: [viewer, partner], status: "active", matchedAt: at,
        participantKey: buildParticipantKey(viewer, partner), ...more(viewer, partner, at) });
      await db.collection(C.LIVE_SESSIONS).insertOne({ participants: [viewer, partner], mode: "random", status: "completed",
        startedAt: new Date(+at - 220_000), endedAt: at, durationSeconds: 220, signals: { topics: 0.8 } });
    }
    return (await liveConversationFit(db as any, viewer, "random", ["music"], []))(["chess"]);
  }

  it("turns long calls into misses, and never gives away the other person's answer", async () => {
    const liked = await calls(() => ({}));
    assert.ok(liked > 0);
    const answer = (enjoyed: boolean, at: Date) => ({ enjoyed, at });
    assert.ok(await calls((viewer, _, at) => ({ feedback: { [String(viewer)]: answer(false, at) } })) <= 0);
    // The evidence ages by a few milliseconds between the two.
    const theirs = await calls((_, partner, at) => ({ feedback: { [String(partner)]: answer(false, at) } }));
    assert.ok(Math.abs(theirs - liked) < 1e-6);
    assert.ok(await calls((viewer, _, at) => ({ status: "unmatched", unmatchedBy: viewer, unmatchedAt: at })) <= 0);
  });
});

it("counts occasions, not dates", () => {
  const [a, b] = [String(new ObjectId()), String(new ObjectId())];
  const start = Date.UTC(2026, 11, 28, 12);
  const days = (...minutes: number[]) => {
    const messageTimes: Record<string, Date> = {};
    minutes.forEach((minute, i) => {
      const at = new Date(start + minute * 60_000);
      const key = `${i % 2 ? b : a}_${dayOf(at)}`;
      messageTimes[key] ??= at;
    });
    return connectionDays({ messageTimes } as any, [], start);
  };
  assert.equal(days(718, 719, 721, 722), 1, "across midnight");
  assert.equal(days(0, 1, 3, 4), 1, "at noon");
  assert.equal(days(485, 486, 485 + 1425, 486 + 1425), 2, "the next evening, a little earlier");
  assert.equal(connectionDays(undefined, [new Date(start), new Date(start + HOUR)], start), 1);
  assert.equal(connectionDays(undefined, [new Date(start), new Date(start + 13 * HOUR)], start), 2);
});

describe("dealbreakers", () => {
  const cases = [
    ["age", { ageRange: { min: 40, max: 60 } }, {}],
    ["distance", {}, { location: far }],
    ["intent", {}, { intent: "casual" }],
  ] as const;
  for (const [rule, mine, theirs] of cases) {
    const strict = { ...mine, dealbreakers: [rule] };

    it(`hold in both directions in discovery and for likes: ${rule}`, async () => {
      for (const strictOne of [0, 1]) {
        const db = new InMemoryDb();
        const ids = [new ObjectId(), new ObjectId()];
        await db.collection(C.PROFILES).insertMany(ids.map((userId, i) =>
          person(userId, `P${i}`, i === strictOne ? strict : theirs)));
        // No filter is set, and being liked makes no difference.
        await db.collection(C.LIKES).insertOne({ fromUserId: ids[1], toUserId: ids[0], status: "active", createdAt: new Date() });
        const names = async () => (await discovery(db).getDiscoveryFeed(ids[0]!, {}, 10, undefined, true)).candidates.length;
        assert.equal(await names(), 0);
        await assert.rejects(new MatchingService(db as any).sendLike(ids[0]!, ids[1]!, "like"), /Profile/);
        await db.collection(C.PROFILES).updateMany({}, { $unset: { dealbreakers: "" } });
        assert.equal(await names(), 1, "only a preference otherwise");
        assert.ok((await new MatchingService(db as any).sendLike(ids[0]!, ids[1]!, "like")).matched);
      }
    });

    it(`hold for random and surprise calls: ${rule}`, async () => {
      for (const strictOne of [0, 1]) {
        const { db, ids, service, search } = await room({}, {}, {});
        await db.collection(C.PROFILES).updateMany({ userId: { $in: ids.slice(0, 2) } }, { $set: theirs });
        await db.collection(C.PROFILES).updateOne({ userId: ids[strictOne] }, { $set: { location: near, intent: "serious", ...strict } });
        await service.setAvailability(ids[2]!, 30);
        await db.collection(C.PROFILES).updateOne({ userId: ids[2] }, { $set: theirs });
        const { ticket } = await search(strictOne);
        assert.equal((await search(1 - strictOne)).session, undefined);
        await service.getStatus(ids[strictOne]!, ticket._id);
        assert.equal((await service.checkIn(ids[2]!, true)).surprise, null);
        await db.collection(C.PROFILES).updateMany({}, { $unset: { dealbreakers: "" } });
        assert.ok((await service.getStatus(ids[strictOne]!, ticket._id)).session);
      }
    });
  }

  it("are checked again when a surprise call is answered", async () => {
    const { db, ids, service, search } = await room({}, {});
    await service.setAvailability(ids[1]!, 30);
    const { ticket } = await search(0);
    await service.getStatus(ids[0]!, ticket._id);
    await db.collection(C.PROFILES).updateOne({ userId: ids[0] }, { $set: { dealbreakers: ["age"], ageRange: { min: 40, max: 50 } } });
    await assert.rejects(service.answerSurprise(ids[1]!, ticket._id), /no longer waiting/);
  });

  it("need a location for a strict distance, before anything is charged", async () => {
    const { search } = await room({ dealbreakers: ["distance"], location: { type: "Point", coordinates: [0, 0] } });
    await assert.rejects(search(0), /Share your location/);
  });

  it("survive the wider search of a crowded deck", async () => {
    const db = new InMemoryDb();
    const viewer = new ObjectId();
    await db.collection(C.PROFILES).insertMany([
      person(viewer, "Viewer"),
      ...Array.from({ length: 121 }, () => person(new ObjectId(), "Fits", { interests: ["art"] })),
      person(new ObjectId(), "Strict", { updatedAt: new Date(0), dealbreakers: ["age"], ageRange: { min: 50, max: 60 } }),
    ]);
    const { candidates } = await discovery(db).getDiscoveryFeed(viewer, {}, 20, undefined, true);
    assert.equal(candidates.length, 20);
    assert.ok(candidates.every((c) => c.displayName === "Fits"));
  });
});

describe("weights of one's own", () => {
  const signals = (roll: () => number) => ({ distance: roll(), interests: roll(), activity: roll(), verification: 1, completion: 0.8 });
  function choices(seed: number, count: number, taste: object) {
    const roll = dice(seed);
    const weights = { ...STANDARD_WEIGHTS, ...taste };
    const middle = scoreOf({ distance: 0.5, interests: 0.5, activity: 0.5, verification: 1, completion: 0.8 }, weights);
    return Array.from({ length: count }, (_, i) => {
      const own = signals(roll);
      const liked = roll() < 1 / (1 + Math.exp((middle - scoreOf(own, weights)) / 6));
      return { at: Date.now() - (count - i) * HOUR, liked, value: Number(liked), signals: own };
    });
  }

  it("go different ways for different members, more so with more evidence", () => {
    const average = (count: number, taste: object, name: string) => {
      const found = Array.from({ length: 40 }, (_, seed) =>
        personalWeights(choices(seed, count, taste), STANDARD_WEIGHTS) ?? STANDARD_WEIGHTS) as Record<string, number>[];
      return found.reduce((sum, weights) => sum + weights[name]!, 0) / found.length;
    };
    const nearby = { distance: 70, interests: 2 }, alike = { distance: 2, interests: 70 };
    assert.ok(average(200, nearby, "distance") > 1.3 * STANDARD_WEIGHTS.distance);
    assert.ok(average(200, alike, "distance") < 0.8 * STANDARD_WEIGHTS.distance);
    assert.ok(average(200, alike, "interests") > average(40, alike, "interests"));
    assert.ok(average(40, alike, "interests") > STANDARD_WEIGHTS.interests);
  });

  it("wait for enough choices of both kinds", () => {
    assert.equal(personalWeights(choices(1, 20, { interests: 90 }), STANDARD_WEIGHTS), undefined);
    assert.equal(personalWeights(choices(1, 60, {}).map((c) => ({ ...c, liked: true })), STANDARD_WEIGHTS), undefined);
  });

  it("change the order but not the score, and are left out for the control group", async () => {
    const order: Record<string, string[]> = {};
    for (const viewer of [id(44), id(4 + 107 * 101)]) {
      const db = new InMemoryDb();
      const at = (name: string, more: object) => person(new ObjectId(), name, { interests: [name], ...more });
      await db.collection(C.PROFILES).insertMany([person(viewer, "Viewer", { interests: ["other"] }),
        at("Near", { completionScore: 40 }), at("Complete", { location: { type: "Point", coordinates: [-97.74, 30.5] }, completionScore: 100 })]);
      await db.collection(C.SHOWN_CARDS).insertMany(Array.from({ length: 120 }, (_, i) => {
        const liked = i % 2 === 0;
        const when = new Date(Date.now() - 2 * DAY_MS - i * 60_000);
        return { viewer, candidate: new ObjectId(), shownAt: when, decidedAt: when, liked,
          signals: { distance: liked ? 0.3 : 0.7, completion: liked ? 1 : 0.4 } };
      }));
      const { candidates } = await discovery(db).getDiscoveryFeed(viewer,
        { location: near as any, maxDistance: 50 }, 2, undefined, true);
      const card = await db.collection(C.SHOWN_CARDS).findOne({ viewer, candidate: new ObjectId(candidates[0]!.userId) });
      order[card!.personal] = candidates.map((c) => c.displayName);
      assert.doesNotMatch(JSON.stringify(candidates), /personal|signals|fatigue|rhythm/);
    }
    assert.deepEqual(order, { used: ["Complete", "Near"], control: ["Near", "Complete"] });
  });
});

describe("reply rhythm", () => {
  const start = +new Date(Date.now() - 20 * DAY_MS);
  const chats = (member: ObjectId, minutes: number | null, days = 4) => Array.from({ length: 5 }, () => {
    const other = new ObjectId();
    const messageTimes: Record<string, Date> = {};
    for (let day = 0; day < days; day++) {
      messageTimes[`${other}_${day}`] = new Date(start + day * DAY_MS);
      if (minutes !== null) messageTimes[`${member}_${day}`] = new Date(start + day * DAY_MS + minutes * 60_000);
    }
    return { participants: [member, other], messageTimes, matchedAt: new Date(start) };
  });

  it("prefers people who answer, at about the same pace", () => {
    const member = new ObjectId();
    const rhythm = (minutes: number | null) => rhythmOf(String(member), chats(member, minutes))!;
    const own = rhythm(5);
    assert.ok(rhythmFit(own, rhythm(8)) > rhythmFit(own, rhythm(600)));
    assert.ok(rhythmFit(own, rhythm(600)) > rhythmFit(own, rhythm(null)));
    assert.equal(rhythmOf(String(member), chats(member, 5).slice(0, 2)), undefined);
  });

  it("stays at zero for people who have not chatted enough", async () => {
    const db = new InMemoryDb();
    const [viewer, same, slow, unknown] = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
    for (const [member, minutes] of [[viewer, 5], [same, 6], [slow, 900]] as const) {
      await db.collection(C.MATCHES).insertMany(chats(member, minutes));
    }
    const scores = await rhythmScores(db as any, viewer, [same, slow, unknown]);
    assert.ok(scores.get(String(same))! > 0 && scores.get(String(slow))! < 0);
    assert.equal(scores.has(String(unknown)), false);
  });
});

it("gives people with few partners the first turn, unless the other fits much better", () => {
  // The first can talk to the third as well, the second to nobody else.
  const scarce = scarcity(3, (i, j) => i === 0 && j === 2);
  assert.deepEqual(scarce, [3, 6, 3]);
  const choose = (...scores: number[]) => bestPartner(scores.map((score, i) => score + scarce[i]!), () => null);
  assert.equal(choose(10, 9), 1);
  assert.equal(choose(15, 9), 0);
});

it("tires of look-alikes, not of a topic, a single card or someone similar to a like", () => {
  const now = Date.now();
  const seen = (count: number, liked = false, days = 1) => Array.from({ length: count }, (_, i) => ({
    id: String(i), interests: ["Hiking", "Dogs", "Coffee"], at: now - days * DAY_MS, liked, decided: true }));
  const same = ["hiking", "dogs", "coffee"];
  const tired = fatigue(seen(6), now)("x", same);
  assert.ok(tired > 0.4);
  assert.equal(fatigue(seen(6), now)("x", ["Hiking", "Jazz", "Chess"]), 0);
  assert.equal(fatigue(seen(1), now)("x", same), 0);
  assert.ok(fatigue(seen(6, false, 7), now)("x", same) < tired);
  assert.equal(fatigue([...seen(6), ...seen(3, true)], now)("x", same), 0);
  const unanswered = { id: "x", interests: [], at: now - 2 * DAY_MS, liked: false, decided: false };
  assert.ok(fatigue([unanswered], now)("x", same) > 0);
});

it("forgets faster only after a real change of taste", () => {
  const now = Date.now();
  let changed = 0, steady = 0;
  for (let seed = 0; seed < 60; seed++) {
    for (const moved of [true, false]) {
      const roll = dice(seed);
      const keep = preferenceShift(Array.from({ length: 30 }, (_, i) => ({ at: new Date(now - i * DAY_MS),
        interests: [0, 1, 2].map(() => `${moved && i < 10 ? "new" : "old"}-${Math.floor(roll() * 8)}`) })));
      assert.equal(keep(new Date(now)), 1);
      if (keep(new Date(now - 25 * DAY_MS)) < 1) moved ? changed++ : steady++;
    }
  }
  assert.ok(changed >= 58, `${changed} of 60`);
  assert.ok(steady <= 8, `${steady} of 60`);
  assert.equal(preferenceShift([{ interests: ["a"], at: new Date(0) }])(new Date(0)), 1);
});

it("trusts the same difference more when more members show it, and chance not at all", () => {
  const lift = (members: number, wins: number) => {
    const { table, add } = calibration();
    for (let i = 0; i < members; i++) {
      add(new ObjectId(), { interests: 0.8, reciprocal: 0.3 }, i < members * wins);
      add(new ObjectId(), { interests: 0, reciprocal: 0 }, i < members * 0.3);
    }
    return mutualLift(table, { interests: 0.8, reciprocal: 0.3 });
  };
  assert.equal(lift(40, 0.4), 0);
  assert.ok(lift(1000, 0.4) > 0);
  assert.ok(lift(1000, 0.4) < lift(1000, 0.6));
});

describe("separate results", () => {
  it("show when new members do worse although everyone together does better", async () => {
    const db = new InMemoryDb();
    const start = new Date(Date.now() - 2 * WEEK);
    const cards: object[] = [], matches: object[] = [];
    for (const policy of ["current", "baseline"]) for (const newcomer of [true, false]) {
      const wins = policy === "current" ? (newcomer ? 10 : 110) : (newcomer ? 40 : 40);
      for (let i = 0; i < 120; i++) {
        const [viewer, candidate] = [new ObjectId(), new ObjectId()];
        cards.push({ viewer, candidate, policy, arm: "standard", newcomer, smallPool: i % 2 === 0, signals: {},
          shownAt: start, viewedAt: start, decidedAt: start, liked: true });
        const messageTimes = Object.fromEntries([0, 1].flatMap((day) => [viewer, candidate].map((who) =>
          [`${who}_${day}`, new Date(+start + day * DAY_MS)])));
        if (i < wins) matches.push({ participantKey: buildParticipantKey(viewer, candidate), status: "active",
          matchedAt: start, messageAuthors: [viewer, candidate], messageTimes });
      }
    }
    await db.collection(C.SHOWN_CARDS).insertMany(cards);
    await db.collection(C.MATCHES).insertMany(matches);
    const model = await trainRanking(db as any);
    assert.ok(model.policy!.current.good > model.policy!.baseline.good);
    const { ranking } = await new InsightsService(db as any).getAnalytics();
    const rows = Object.fromEntries(ranking.discovery.segments!.map((row) => [row.name, row]));
    assert.equal(rows.new!.verdict, "worse");
    assert.equal(rows.established!.verdict, "better");
    assert.deepEqual(rows.new!.members, { current: 120, baseline: 120 });
    assert.equal(rows.smallPool!.members.current, 120);
  });

  it("count each member once for calls, and remember how someone searched", async () => {
    const { db, search } = await room({ createdAt: new Date() }, {});
    const { ticket } = await search(0);
    assert.deepEqual([ticket.newcomer, ticket.smallPool], [true, true]);
    const old = { ...ticket, status: "cancelled", policy: "current", createdAt: new Date(Date.now() - HOUR) };
    await db.collection(C.LIVE_MATCH_TICKETS).insertMany([1, 2, 3].map(() => ({ ...old, _id: new ObjectId() })));
    const { segments } = await trainCalls(db as any);
    assert.deepEqual(segments!.new.current, { count: 1, wins: 0 });
  });
});
