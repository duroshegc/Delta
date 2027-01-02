import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { DEFAULT_DISCOVERY_CONFIG } from "../types/discovery";
import type { Like, Match, Pass } from "../types/matching";
import type { Profile } from "../types/profile";
import type { Block, ScamRisk } from "../types/safety";
import { DAY_MS, dayOf } from "./activity";
import { discoveryParty, meetsDealbreakers } from "./dealbreakers";
import { interestSimilarities } from "./interest-model";
import { runEvery } from "./jobs";
import { languageSignal } from "./languages";
import { buildParticipantKey } from "./matching-service";
import { calculateDistance, hasKnownLocation } from "./profile-service";
import {
  activeMatches, bothWrote, brokenPairs, clearlyLower, currentModel, scoreOf, TEMPERATURE, weightsFor,
} from "./ranking-model";
import { relatedInterests } from "./related-interests";
import { NEUTRAL_TASTE, tasteGraph } from "./taste-groups";
import { topicAffinity } from "./topic-affinity";
import { trip } from "./travel";

/**
 * Pick of the day: once a day, members are paired with someone they are likely
 * to like and who is likely to like them back. Each is the first card of the
 * other.
 *
 * Discovery ranks for one person at a time, so the same few people come first
 * for many. Here both sides count, and everyone is the pick of one person at
 * most. One pair in ten is made but not shown, to see whether it helps.
 */

export interface DailyPick {
  _id: ObjectId;
  member: ObjectId;
  other: ObjectId;
  arm: "used" | "control";
  createdAt: Date;
  /** When it came up in Discovery, or would have */
  seenAt?: Date;
}

export const PICK_TTL_SECONDS = 60 * 24 * 60 * 60;
/** A little over a day, as the next ones take a while to make. */
const VALID_MS = DAY_MS + 60 * 60_000;
const HERE_WITHIN = 7 * DAY_MS;
const MAX_MEMBERS = 30_000;
/** People are compared with those who live in the same part of the world. */
const GROUP = 2_000;
/** With so many possible partners each, more make little difference. */
const MOST_OPTIONS = 100;
const MOST_LIKES = 20;
const MAX_PICKS = 20_000;
const CONTROL = 0.1;

type Option = { a: number; b: number; fit: number };

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Best pair first. Since a pair is worth the same to both, no two people are
 * left who would both rather have had each other.
 */
export function pairBest(options: Option[]): Option[] {
  const taken = new Set<number>();
  return [...options].sort((x, y) => y.fit - x.fit).filter(({ a, b }) => {
    if (taken.has(a) || taken.has(b)) return false;
    taken.add(a).add(b);
    return true;
  });
}

/**
 * How much better than someone's other options each of them is, as a chance.
 * A half is their average, so being picky or easy to please plays no part.
 */
export function chances(scores: number[]): number[] {
  const average = scores.reduce((sum, score) => sum + score, 0) / (scores.length || 1);
  // The average of equal scores can come out a hair above them.
  const difference = (score: number) => (Math.abs(average - score) < 1e-6 ? 0 : average - score);
  return scores.map((score) => 1 / (1 + Math.exp(difference(score) / TEMPERATURE)));
}

const placeOf = (profile: Profile, now: Date) => (trip(profile, now)?.location ?? profile.location).coordinates;

function suits(viewer: Profile, other: Profile): boolean {
  return viewer.lookingFor.includes(other.gender)
    && other.age >= (viewer.ageRange?.min ?? 0) && other.age <= (viewer.ageRange?.max ?? Infinity);
}

/** Everyone who liked, passed, met or blocked one another, or was a pick before. */
async function knownPairs(db: Db, ids: ObjectId[], now: Date) {
  const inGroup = new Set(ids.map(String));
  const known = new Set<string>();
  const liked = new Map<string, string[]>();
  const add = (a: ObjectId, b: ObjectId) => {
    if (inGroup.has(String(a)) && inGroup.has(String(b))) known.add(buildParticipantKey(a, b));
  };
  for (let i = 0; i < ids.length; i += 100) {
    const some = { $in: ids.slice(i, i + 100) };
    const [likes, passes, matches, blocks, picks, people] = await Promise.all([
      db.collection<Like>(COLLECTIONS.LIKES).find({ fromUserId: some }).sort({ createdAt: -1 })
        .project<Pick<Like, "fromUserId" | "toUserId" | "status">>({ fromUserId: 1, toUserId: 1, status: 1 }).toArray(),
      db.collection<Pass>(COLLECTIONS.PASSES).find({ fromUserId: some })
        .project<Pick<Pass, "fromUserId" | "toUserId">>({ fromUserId: 1, toUserId: 1 }).toArray(),
      db.collection<Match>(COLLECTIONS.MATCHES).find({ participants: some })
        .project<Pick<Match, "participants">>({ participants: 1 }).toArray(),
      db.collection<Block>(COLLECTIONS.BLOCKS).find({ blockerUserId: some })
        .project<Pick<Block, "blockerUserId" | "blockedUserId">>({ blockerUserId: 1, blockedUserId: 1 }).toArray(),
      db.collection<DailyPick>(COLLECTIONS.DAILY_PICKS)
        .find({ member: some, createdAt: { $gte: new Date(now.getTime() - PICK_TTL_SECONDS * 1000) } })
        .project<Pick<DailyPick, "member" | "other">>({ member: 1, other: 1 }).toArray(),
      db.collection(COLLECTIONS.KNOWN_PEOPLE).find({ userId: some })
        .project<{ userId: ObjectId; members: ObjectId[] }>({ userId: 1, members: 1 }).toArray(),
    ]);
    for (const { fromUserId, toUserId, status } of likes) {
      add(fromUserId, toUserId);
      const list = liked.get(String(fromUserId)) ?? [];
      if (status === "active" && list.length < MOST_LIKES) liked.set(String(fromUserId), [...list, String(toUserId)]);
    }
    for (const { fromUserId, toUserId } of passes) add(fromUserId, toUserId);
    for (const { participants: [a, b] } of matches) add(a!, b!);
    for (const { blockerUserId, blockedUserId } of blocks) add(blockerUserId, blockedUserId);
    for (const { member, other } of picks) add(member, other);
    for (const { userId, members } of people) for (const other of members) add(userId, other);
  }
  return { known, liked };
}

/** Who could be paired with whom, and how well both would like it. */
async function optionsIn(db: Db, group: Profile[], now: Date): Promise<Option[]> {
  const { known, liked } = await knownPairs(db, group.map((profile) => profile.userId), now);
  const places = group.map((profile) => placeOf(profile, now));
  const parties = group.map((profile) => discoveryParty(profile, now));
  const choices: { other: number; km: number }[][] = group.map(() => []);
  for (let a = 0; a < group.length; a++) {
    for (let b = a + 1; b < group.length && choices[a]!.length < MOST_OPTIONS; b++) {
      const [one, two] = [group[a]!, group[b]!];
      if (choices[b]!.length >= MOST_OPTIONS || !suits(one, two) || !suits(two, one)) continue;
      const [[lonA, latA], [lonB, latB]] = [places[a]!, places[b]!];
      const km = calculateDistance(latA, lonA, latB, lonB);
      if (km > Math.min(one.maxDistance, two.maxDistance) || !meetsDealbreakers(parties[a]!, parties[b]!)) continue;
      if (known.has(buildParticipantKey(one.userId, two.userId))) continue;
      choices[a]!.push({ other: b, km });
      choices[b]!.push({ other: a, km });
    }
    if (a % 10 === 9) await yieldNow();
  }

  const [graph, affinity, links] = await Promise.all([tasteGraph(db), topicAffinity(db), relatedInterests(db)]);
  const interests = new Map(group.map((profile) => [String(profile.userId), profile.interests]));
  const options = new Map<string, Option>();
  for (const [a, list] of choices.entries()) {
    if (!list.length) continue;
    const viewer = group[a]!;
    const id = String(viewer.userId);
    const others = list.map(({ other }) => group[other]!);
    const likes = liked.get(id) ?? [];
    const similarity = interestSimilarities(viewer.interests, others.map((other) => other.interests),
      likes.flatMap((other) => (interests.get(other)?.length ? [interests.get(other)!] : [])));
    const taste = graph?.score(id, likes, others.map((other) => String(other.userId)));
    const { weights } = await weightsFor(db, "discovery", viewer.userId, graph ? [] : ["taste"]);
    const fits = chances(others.map((other, i) => scoreOf({
      distance: Math.max(0, 1 - list[i]!.km / viewer.maxDistance),
      interests: similarity?.[i] ?? 0.5,
      completion: other.completionScore / 100,
      activity: Math.max(0, 1 - (now.getTime() - other.lastActiveAt.getTime()) / (20 * DAY_MS)),
      affinity: affinity(viewer.interests, other.interests),
      language: languageSignal(viewer.languages, other.languages),
      related: links.score(viewer.interests, other.interests),
      taste: taste?.get(String(other.userId)) ?? NEUTRAL_TASTE,
    }, weights)));
    for (const [i, { other }] of list.entries()) {
      // Someone below either one's average is no pick.
      const fit = fits[i]! >= 0.5 ? fits[i]! : 0;
      const key = a < other ? `${a}:${other}` : `${other}:${a}`;
      const seen = options.get(key);
      if (seen) seen.fit *= fit;
      else options.set(key, { a, b: other, fit });
    }
    if (a % 5 === 4) await yieldNow();
  }
  return [...options.values()].filter(({ fit }) => fit > 0);
}

interface Made { _id: string; day: string; members: number; pairs: number }

/** Today's pairs, unless they were made already. */
export async function makePicks(db: Db, now = new Date(), random = Math.random): Promise<number> {
  const made = db.collection<Made>(COLLECTIONS.RANKING_MODELS);
  const day = dayOf(now);
  if ((await made.findOne({ _id: "picks" }))?.day === day) return 0;

  const picks = db.collection<DailyPick>(COLLECTIONS.DAILY_PICKS);
  const suspects = (await picksResult(db, now)).stopped ? null
    : new Set((await db.collection<ScamRisk>(COLLECTIONS.SCAM_RISKS).find({ open: true })
      .project<Pick<ScamRisk, "userId">>({ userId: 1 }).toArray()).map(({ userId }) => String(userId)));
  const profiles = suspects ? await db.collection<Profile>(COLLECTIONS.PROFILES)
    .find({
      visibility: "active", verificationStatus: "verified",
      completionScore: { $gte: DEFAULT_DISCOVERY_CONFIG.minCompletionThreshold },
      lastActiveAt: { $gte: new Date(now.getTime() - HERE_WITHIN) },
    })
    .sort({ lastActiveAt: -1 }).limit(MAX_MEMBERS)
    .project<Profile>({
      userId: 1, gender: 1, lookingFor: 1, age: 1, ageRange: 1, maxDistance: 1, location: 1, destination: 1,
      travelUntil: 1, interests: 1, languages: 1, completionScore: 1, lastActiveAt: 1,
      dateOfBirth: 1, intent: 1, dealbreakers: 1,
    }).toArray() : [];
  const members = profiles
    .filter((profile) => !suspects!.has(String(profile.userId)) && hasKnownLocation(profile.location))
    .sort((a, b) => placeOf(a, now)[0] - placeOf(b, now)[0]);

  let pairs = 0;
  for (let i = 0; i < members.length; i += GROUP) {
    const group = members.slice(i, i + GROUP);
    // Otherwise the same people would be compared every day.
    for (let j = group.length - 1; j > 0; j--) {
      const k = Math.floor(random() * (j + 1));
      [group[j], group[k]] = [group[k]!, group[j]!];
    }
    const chosen = pairBest(await optionsIn(db, group, now));
    if (!chosen.length) continue;
    pairs += chosen.length;
    await picks.insertMany(chosen.flatMap(({ a, b }): DailyPick[] => {
      const arm = random() < CONTROL ? "control" : "used";
      const [one, two] = [group[a]!.userId, group[b]!.userId];
      return [[one, two], [two, one]].map(([member, other]) =>
        ({ _id: new ObjectId(), member: member!, other: other!, arm, createdAt: now }));
    }));
  }
  await made.updateOne({ _id: "picks" }, { $set: { day, members: members.length, pairs } }, { upsert: true });
  logger.info({ day, members: members.length, pairs }, "Picks of the day made");
  return pairs;
}

/** Who was picked for someone today, shown or not. */
export async function pickFor(db: Db, member: ObjectId, now = new Date()): Promise<DailyPick | null> {
  try {
    return await db.collection<DailyPick>(COLLECTIONS.DAILY_PICKS).findOne(
      { member, createdAt: { $gte: new Date(now.getTime() - VALID_MS) } }, { sort: { createdAt: -1 } });
  } catch (error) {
    logger.warn({ error }, "Pick of the day unavailable");
    return null;
  }
}

export async function notePickSeen(db: Db, pick: DailyPick, now = new Date()): Promise<void> {
  if (pick.seenAt) return;
  await db.collection<DailyPick>(COLLECTIONS.DAILY_PICKS).updateOne({ _id: pick._id }, { $set: { seenAt: now } });
}

interface ArmResult {
  /** Members whose pick came up, or would have */
  total: number;
  /** ...who matched with them */
  matched: number;
  /** ...and both wrote */
  good: number;
  /** ...who were back the next day */
  returned: number;
}

export interface PicksResult {
  arms: Record<DailyPick["arm"], ArmResult>;
  /** Likes of a pick, and those that ended in a block or report */
  likes: number;
  bad: number;
  badRateElsewhere: number | null;
  /** Members did worse with it */
  stopped: boolean;
}

export async function picksResult(db: Db, now = new Date()): Promise<PicksResult> {
  // The next day has to be over.
  const recent = { $gte: new Date(now.getTime() - PICK_TTL_SECONDS * 1000), $lte: new Date(now.getTime() - 3 * DAY_MS) };
  const [picks, broken, model] = await Promise.all([
    db.collection<DailyPick>(COLLECTIONS.DAILY_PICKS)
      .find({ createdAt: recent, seenAt: { $exists: true } }).sort({ createdAt: -1 }).limit(MAX_PICKS).toArray(),
    brokenPairs(db, { $gte: recent.$gte, $lte: now }),
    currentModel(db, "discovery"),
  ]);
  const key = (pick: DailyPick) => buildParticipantKey(pick.member, pick.other);
  const matches = await activeMatches(db, [...new Set(picks.map(key))]);
  const empty = (): ArmResult => ({ total: 0, matched: 0, good: 0, returned: 0 });
  const arms: PicksResult["arms"] = { used: empty(), control: empty() };
  let [likes, bad] = [0, 0];
  for (let i = 0; i < picks.length; i += 1000) {
    const batch = picks.slice(i, i + 1000);
    const members = { $in: batch.map((pick) => pick.member) };
    const [days, sent] = await Promise.all([
      db.collection(COLLECTIONS.DAILY_ACTIVITY).find({ userId: members, day: { $gte: dayOf(recent.$gte) } })
        .project<{ userId: ObjectId; day: string }>({ userId: 1, day: 1 }).toArray(),
      db.collection<Like>(COLLECTIONS.LIKES)
        .find({ fromUserId: members, toUserId: { $in: batch.map((pick) => pick.other) }, createdAt: { $gte: recent.$gte } })
        .project<Pick<Like, "fromUserId" | "toUserId">>({ fromUserId: 1, toUserId: 1 }).toArray(),
    ]);
    const active = new Set(days.map(({ userId, day }) => `${userId}:${day}`));
    const liked = new Set(sent.map(({ fromUserId, toUserId }) => `${fromUserId}:${toUserId}`));
    for (const pick of batch) {
      const arm = arms[pick.arm];
      const match = matches.get(key(pick));
      arm.total++;
      if (match) arm.matched++;
      if (bothWrote(match)) arm.good++;
      if (active.has(`${pick.member}:${dayOf(new Date(pick.seenAt!.getTime() + DAY_MS))}`)) arm.returned++;
      if (pick.arm === "used" && liked.has(`${pick.member}:${pick.other}`)) {
        likes++;
        if (broken.has(key(pick))) bad++;
      }
    }
  }
  // Those who were not shown each other can hardly report each other, so this compares with other likes.
  const elsewhere = Object.values(model?.trials?.related?.arms ?? {})
    .reduce((sum, arm) => ({ of: sum.of + arm.likes, count: sum.count + arm.bad }), { of: 0, count: 0 });
  const back = (arm: ArmResult) => ({ of: arm.total, count: arm.returned });
  return {
    arms, likes, bad,
    badRateElsewhere: elsewhere.of ? elsewhere.count / elsewhere.of : null,
    stopped: clearlyLower(back(arms.used), back(arms.control)) || clearlyLower(elsewhere, { of: likes, count: bad }),
  };
}

export function startDailyPicks(db: Db): () => void {
  return runEvery(db, "daily-picks", 60 * 60_000, () => makePicks(db));
}
