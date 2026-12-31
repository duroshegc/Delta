/**
 * Finds members who behave very differently from everyone else: robots, and
 * people who like or write to as many others as they can. Nobody says what is
 * normal. Every hour it is learned from what members did in the last day.
 *
 * It only adds a sign to the scam score. One kind of unusual behaviour is not
 * enough to be listed, two are. A moderator decides, as with every sign.
 */

import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Message } from "../types/chat";
import type { Like, Match, Pass } from "../types/matching";
import type { ScamSign } from "../types/safety";
import { DAY_MS, dayOf } from "./activity";

const HOUR = 60 * 60_000;
const TEN_MINUTES = 10 * 60_000;
const MOST_MEMBERS = 20_000;
const BATCH = 500;
/** Fewer members say too little about what is normal. */
const ENOUGH = 100;
/** Spreads above normal. With an ordinary spread, about 3 in a million get here. */
const FAR = 4.5;
const POINTS = 25;

interface Measure {
  /** Two measures of one kind count once. */
  kind: "swiping" | "writing" | "always";
  /** Never unusual below this, whatever others do */
  atLeast: number;
  /** Counts differ by factors, hours of the day do not. */
  factors: boolean;
  /** The least spread that is taken seriously, when everyone does about the same */
  leastSpread: number;
  /** Goes for normal until enough members were active */
  guess: { middle: number; spread: number };
  text: (value: number, normal: number) => string;
}

const MEASURES = {
  likes: {
    kind: "swiping", atLeast: 60, factors: true, leastSpread: 0.5, guess: { middle: 10, spread: 0.6 },
    text: (value, normal) => `liked ${value} people in a day (normal: ${normal})`,
  },
  pace: {
    kind: "swiping", atLeast: 200, factors: true, leastSpread: 0.5, guess: { middle: 20, spread: 0.6 },
    text: (value, normal) => `swiped ${value} times in ten minutes (normal: ${normal})`,
  },
  people: {
    kind: "writing", atLeast: 30, factors: true, leastSpread: 0.5, guess: { middle: 4, spread: 0.6 },
    text: (value, normal) => `wrote to ${value} people in a day (normal: ${normal})`,
  },
  unanswered: {
    kind: "writing", atLeast: 20, factors: true, leastSpread: 0.5, guess: { middle: 3, spread: 0.6 },
    text: (value, normal) => `wrote to ${value} people in a day who never answered (normal: ${normal})`,
  },
  hours: {
    kind: "always", atLeast: 20, factors: false, leastSpread: 2, guess: { middle: 4, spread: 3 },
    text: (value, normal) => `was busy in ${value} different hours of a day (normal: ${normal})`,
  },
} satisfies Record<string, Measure>;

type Name = keyof typeof MEASURES;
const measures = Object.entries(MEASURES) as [Name, Measure][];
export type Behaviour = Record<Name, number>;
/** The median and spread of those who did it at all. Logarithms, where factors matter. */
export type Normal = Partial<Record<Name, { middle: number; spread: number }>>;

const scaled = (measure: Measure, value: number) => (measure.factors ? Math.log1p(value) : value);
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

/** The median and its deviation, which a few extreme members cannot move. */
export function learnNormal(all: Behaviour[]): Normal {
  const normal: Normal = {};
  for (const [name, measure] of measures) {
    const values = all.map((one) => one[name]).filter((value) => value > 0).map((value) => scaled(measure, value));
    if (values.length < ENOUGH) continue;
    const middle = median(values);
    const spread = 1.4826 * median(values.map((value) => Math.abs(value - middle)));
    normal[name] = { middle, spread: Math.max(measure.leastSpread, spread) };
  }
  return normal;
}

/** What stands out, or nothing. */
export function unusualSign(behaviour: Behaviour, normal: Normal = {}): ScamSign | null {
  const found = new Map<Measure["kind"], { far: number; text: string }>();
  for (const [name, measure] of measures) {
    const value = behaviour[name];
    const { middle, spread } = normal[name]
      ?? { middle: scaled(measure, measure.guess.middle), spread: measure.guess.spread };
    const far = (scaled(measure, value) - middle) / spread;
    if (value < measure.atLeast || far < FAR || far <= (found.get(measure.kind)?.far ?? 0)) continue;
    const usual = Math.max(1, Math.round(measure.factors ? Math.expm1(middle) : middle));
    found.set(measure.kind, { far, text: measure.text(value, usual) });
  }
  if (!found.size) return null;
  const text = [...found.values()].sort((a, b) => b.far - a.far).map((item) => item.text).join(", ");
  return { code: "unusual", text: `Unusual: ${text}`, points: Math.min(2, found.size) * POINTS };
}

/** The most that happened within ten minutes. */
function busiest(times: number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  let most = 0;
  let start = 0;
  sorted.forEach((time, end) => {
    while (time - sorted[start]! > TEN_MINUTES) start++;
    most = Math.max(most, end - start + 1);
  });
  return most;
}

/** What these members did in the last day. Never what they wrote, or to whom. */
export async function behaviourOf(db: Db, userIds: ObjectId[], now = new Date()): Promise<Map<string, Behaviour>> {
  const recent = { $gte: new Date(now.getTime() - DAY_MS), $lte: now };
  const [likes, passes, messages] = await Promise.all([
    db.collection<Like>(COLLECTIONS.LIKES).find({ fromUserId: { $in: userIds }, createdAt: recent })
      .project<Pick<Like, "fromUserId" | "createdAt">>({ fromUserId: 1, createdAt: 1 }).toArray(),
    db.collection<Pass>(COLLECTIONS.PASSES).find({ fromUserId: { $in: userIds }, passedAt: recent })
      .project<Pick<Pass, "fromUserId" | "passedAt">>({ fromUserId: 1, passedAt: 1 }).toArray(),
    db.collection<Message>(COLLECTIONS.MESSAGES)
      // A comment that came with a like was sent when both liked each other, not when it was written.
      .find({
        senderId: { $in: userIds }, createdAt: recent, type: { $ne: "call" }, aboutPhotoId: { $exists: false },
      })
      .project<Pick<Message, "senderId" | "matchId" | "createdAt">>({ senderId: 1, matchId: 1, createdAt: 1 })
      .toArray(),
  ]);
  const chats = [...new Map(messages.map(({ matchId }) => [String(matchId), matchId])).values()];
  const writers = new Map<string, number>();
  for (let i = 0; i < chats.length; i += 1000) {
    const matches = await db.collection<Match>(COLLECTIONS.MATCHES).find({ _id: { $in: chats.slice(i, i + 1000) } })
      .project<Pick<Match, "_id" | "writers">>({ writers: 1 }).toArray();
    for (const match of matches) if (match.writers) writers.set(String(match._id), match.writers.length);
  }

  const members = new Map(userIds.map((id) =>
    [String(id), { likes: 0, swipes: [] as number[], times: [] as number[], chats: new Set<string>() }]));
  for (const { fromUserId, createdAt } of likes) {
    const member = members.get(String(fromUserId))!;
    member.likes++;
    member.swipes.push(createdAt.getTime());
  }
  for (const { fromUserId, passedAt } of passes) members.get(String(fromUserId))!.swipes.push(passedAt.getTime());
  for (const { senderId, matchId, createdAt } of messages) {
    const member = members.get(String(senderId))!;
    member.times.push(createdAt.getTime());
    member.chats.add(String(matchId));
  }
  return new Map([...members].map(([id, member]) => [id, {
    likes: member.likes,
    pace: busiest(member.swipes),
    people: member.chats.size,
    // Chats from before this was kept count as answered.
    unanswered: [...member.chats].filter((chat) => writers.get(chat) === 1).length,
    hours: Math.min(24, new Set([...member.swipes, ...member.times].map((time) => Math.floor(time / HOUR))).size),
  }]));
}

const JOB = "unusual-behaviour";
const jobs = (db: Db) => db.collection<{ _id: string; normal?: Normal; members?: number }>(COLLECTIONS.JOBS);

export const currentNormal = async (db: Db) => (await jobs(db).findOne({ _id: JOB }))?.normal;

/** Learns what is normal from everyone who was here, and tells who is far from it. */
export async function findUnusual(db: Db, now = new Date()): Promise<ObjectId[]> {
  const active = await db.collection(COLLECTIONS.DAILY_ACTIVITY)
    .find({ day: { $in: [dayOf(now), dayOf(new Date(now.getTime() - DAY_MS))] } })
    .sort({ day: -1 }).limit(MOST_MEMBERS)
    .project<{ userId: ObjectId }>({ userId: 1 }).toArray();
  const ids = [...new Map(active.map(({ userId }) => [String(userId), userId])).values()];
  const all = new Map<string, Behaviour>();
  for (let i = 0; i < ids.length; i += BATCH) {
    for (const [id, one] of await behaviourOf(db, ids.slice(i, i + BATCH), now)) all.set(id, one);
  }
  const normal = learnNormal([...all.values()]);
  await jobs(db).updateOne({ _id: JOB }, { $set: { normal, members: all.size } }, { upsert: true });
  return ids.filter((id) => unusualSign(all.get(String(id))!, normal));
}
