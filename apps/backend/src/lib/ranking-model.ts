/**
 * Learns how much each ranking signal should count, in discovery and in live
 * calls, from observed outcomes and optional private feedback.
 *
 * Compare outcomes for the same member, including the difference between
 * a like and a like that led to a conversation.
 *
 * New weights are used only if they predict later outcomes better than the
 * standard ones do. One in ten always gets the standard ones, which shows
 * whether it helps for real, and stops it if members come back less or
 * report more, or if fewer conversations go well.
 */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { DEFAULT_RANKING_WEIGHTS } from "../types/discovery";
import type { LiveSession } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Media } from "../types/media";
import {
  calibration, connectionDays, groups, quickExit, recentSearches, searchQuality, segmentTally, WEEK,
  type Calibration, type Policy, type Segments, type Situation,
} from "./matching-policy";
import { DAY_MS, dayOf } from "./activity";
import { countFirst, type FirstPhoto } from "./best-photo";
import { buildParticipantKey } from "./matching-service";
import { checkTaste } from "./taste-groups";

/** Points per unit. Reciprocal fit, conversation fit and rhythm are centered on zero. */
export const STANDARD_WEIGHTS = {
  distance: 100 * DEFAULT_RANKING_WEIGHTS.distance,
  interests: 100 * DEFAULT_RANKING_WEIGHTS.interests,
  completion: 100 * DEFAULT_RANKING_WEIGHTS.completion,
  verification: 100 * DEFAULT_RANKING_WEIGHTS.verification,
  activity: 100 * DEFAULT_RANKING_WEIGHTS.activity,
  affinity: 6,
  collaborative: 12,
  avoid: -5,
  language: 10,
  related: 10,
  taste: 10,
  reciprocal: 10,
  conversation: 16, mutual: 12, availability: 4,
  rhythm: 8, fatigue: -8,
};
/**
 * For live calls. Only what people can talk about, and in which language: age, gender, distance, country and
 * intent are the paid filters, and free calls do not take them into account.
 */
export const STANDARD_CALL_WEIGHTS = {
  topics: 16, history: 4, collaborative: 4, affinity: 4, language: 8, related: 6, reciprocal: 4, conversation: 8, mutual: 6,
};

export type Values = Record<string, number>;
export type Signals = typeof STANDARD_WEIGHTS;
export type CallSignals = typeof STANDARD_CALL_WEIGHTS;
const STANDARD = { discovery: STANDARD_WEIGHTS as Values, calls: STANDARD_CALL_WEIGHTS as Values };
type ModelId = keyof typeof STANDARD;

/** "holdout" keeps the standard weights while the others get learned ones. */
export type Arm = "standard" | "learned" | "holdout";

/**
 * Signals that have to show that they help. For each, another one in ten goes without it ("control"), unrelated to
 * the control group of the weights. Missing while it is off for everyone. "bestPhoto" is no signal: it is chosen
 * per card which photo comes first, in best-photo.ts. Neither is "personal": weights of one's own, in
 * personal-weights.ts, for members whose choices say enough. Only they are compared.
 */
const TRIALS = ["related", "taste", "bestPhoto", "reciprocal", "conversation", "rhythm", "fatigue", "personal"] as const;
export type Trial = (typeof TRIALS)[number];
export type Trials = Partial<Record<Trial, "used" | "control">>;

export interface ShownCard extends Trials, Situation {
  viewer: ObjectId;
  candidate: ObjectId;
  signals: Signals;
  arm: Arm;
  shownAt: Date;
  policy?: Policy;
  explorationProbability?: number;
  /** Ordered position in this response, starting at one. */
  position?: number;
  viewedAt?: Date;
  counted?: boolean;
  decidedAt?: Date;
  liked?: boolean;
  /** Came first, where there was a choice */
  photo?: ObjectId;
}

interface ArmResult {
  /** Cards decided on, or calls that started */
  total: number;
  /** Two-way chats or long calls between them, or calls that went well */
  good: number;
  matches: number;
  likes: number;
  /** Ended in a block or a report */
  bad: number;
  /** Members seen 8 to 30 days ago, and how many were back within 7 days */
  members?: number;
  returned?: number;
  weekViewers?: number;
  sustained?: number;
}

type Arms = Record<"learned" | "holdout", ArmResult>;
type StopReason = "returns" | "reports" | "outcomes" | null;

export interface RankingModel {
  _id: string;
  claimedAt?: Date;
  trainedAt?: Date;
  /** Null while the standard weights are at least as good */
  weights?: Values | null;
  /** Half of the surprise calls made without learned weights score less than this */
  typical?: number;
  /** Learned weights are held back: the members who had them did worse */
  stopped?: StopReason;
  examples?: number;
  /** How often the better one of a pair scored higher, on outcomes not learned from */
  standardAccuracy?: number | null;
  learnedAccuracy?: number | null;
  topThree?: { members: number; standard: number; learned: number };
  policy?: ReturnType<typeof groups>;
  segments?: Segments;
  calibration?: Calibration;
  frontViews?: { viewed: number; good: number };
  arms?: Arms;
  /** The same for each trial: "learned" had it count, "holdout" did not */
  trials?: Partial<Record<Trial, { arms: Arms; stopped: StopReason }>>;
}

export const CARD_TTL_SECONDS = 60 * 24 * 60 * 60;
const TRAIN_EVERY = 6 * 60 * 60_000;
const CACHE = 5 * 60_000;
const MAX_EXAMPLES = 20_000;
const PER_VIEWER = 60;
/** Points that make a like about 2.7 times as likely */
export const TEMPERATURE = 10;
/** No signal is ever switched off, or left to decide alone. */
const [LEAST, MOST] = [0.25, 3];
const MIN_PAIRS = 300;
const MIN_TEST_VIEWERS = 30;
/** No one member counts for more than this many likes. */
const MOST_PER_MEMBER = 20;
const LONG_CALL_SECONDS = 180;
const SHORT_CALL_SECONDS = 60;

export const scoreOf = (signals: Values, weights: Values) =>
  Object.keys(weights).reduce((sum, name) => sum + (signals[name] ?? 0) * weights[name]!, 0);

const bucket = (id: ObjectId) => parseInt(String(id).slice(-4), 16) % 100;
const inHoldout = (id: ObjectId) => bucket(id) % 10 === 0;
/** Different primes, so that each control group overlaps the others by chance only. */
const APART: Partial<Record<Trial, number>> = { reciprocal: 101, conversation: 103, personal: 107, rhythm: 109, fatigue: 113 };
export const goesWithout = (id: ObjectId, trial: Trial) => {
  const prime = APART[trial];
  if (prime) return parseInt(String(id).slice(-6), 16) % prime < 10;
  return Math.floor(bucket(id) / 10) === TRIALS.indexOf(trial);
};

const cached = new WeakMap<Db, Map<ModelId, { expires: number; model: Promise<RankingModel | null> }>>();

export interface Ranking {
  /** To put people in order */
  weights: Values;
  /** With everything that is tried out, also for those who go without. To compare with "typical". */
  full: Values;
  arm: Arm;
  trials: Trials;
  /** Those that did worse */
  stopped: Trial[];
  typical?: number;
  calibration?: Calibration;
  fastQueue?: boolean;
}

/** Skip the optional quality hold when searches are already struggling. */
export function queueUnderPressure(row?: ReturnType<typeof groups>["current"]) {
  return !!row && row.total >= 100 &&
    ((row.abandoned + row.unanswered) / row.total > 0.25 || row.missedRings > row.total / 2 || (row.waitP90 ?? 0) > 45);
}

export async function weightsFor(
  db: Db | undefined, id: ModelId, subject: ObjectId, off: Trial[] = [], baseline = false,
): Promise<Ranking> {
  if (baseline) {
    const weights = { ...STANDARD[id], mutual: 0, availability: 0, related: 0, reciprocal: 0, conversation: 0, taste: 0, rhythm: 0, fatigue: 0 };
    return { weights, full: weights, arm: "standard", trials: {}, stopped: [] };
  }
  if (!db) return { weights: STANDARD[id], full: STANDARD[id], arm: "standard", trials: {}, stopped: [] };
  if (!cached.has(db)) cached.set(db, new Map());
  let entry = cached.get(db)!.get(id);
  if (!entry || Date.now() >= entry.expires) {
    const model = currentModel(db, id).catch((error) => {
      logger.warn({ error }, "Ranking weights unavailable");
      return null;
    });
    entry = { expires: Date.now() + CACHE, model };
    cached.get(db)!.set(id, entry);
  }
  const model = await entry.model;
  const arm = !model?.weights ? "standard" : inHoldout(subject) ? "holdout" : "learned";
  // A model from before a signal was introduced still uses its default weight.
  const full = { ...STANDARD[id], ...(arm === "learned" ? model!.weights : {}) };
  const weights = { ...full };
  const trials: Trials = {};
  const stopped = TRIALS.filter((trial) => model?.trials?.[trial]?.stopped);
  for (const trial of TRIALS) {
    if (!(trial in STANDARD[id])) continue;
    const on = !off.includes(trial) && !stopped.includes(trial);
    if (on) trials[trial] = goesWithout(subject, trial) ? "control" : "used";
    else full[trial] = 0;
    if (trials[trial] !== "used") weights[trial] = 0;
  }
  if (!weights.reciprocal) weights.mutual = 0;
  if (!full.reciprocal) full.mutual = 0;
  return {
    weights, full, arm, trials, stopped, calibration: model?.calibration,
    fastQueue: queueUnderPressure(model?.policy?.current),
    ...(arm === "learned" ? { typical: model!.typical } : {}),
  };
}

/** Log the offered deck. A refresh must not overwrite a card under the
 * viewer's finger, or erase a decision made while the feed was loading. */
export async function recordShown(
  db: Db, viewer: ObjectId, arm: Arm,
  cards: { candidate: ObjectId; signals: Signals; first?: FirstPhoto; explorationProbability?: number }[], trials: Trials = {}, now = new Date(), policy?: Policy,
  situation: Situation = {},
): Promise<void> {
  if (!cards.length) return;
  try {
    const collection = db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS);
    await collection.bulkWrite(
      cards.flatMap(({ candidate, signals, first, explorationProbability }, index) => {
        const offer = { signals, arm, shownAt: now, position: index + 1, ...trials, ...first, ...situation,
          ...(policy ? { policy } : {}), ...(explorationProbability ? { explorationProbability } : {}) };
        // Upsert by the unique key alone. A conditional upsert would try
        // to insert a duplicate whenever we deliberately keep a viewed card.
        return [
          { updateOne: { filter: { viewer, candidate }, update: { $setOnInsert: offer }, upsert: true } },
          { updateOne: {
            filter: { viewer, candidate, shownAt: { $lte: now }, $or: [
              { viewedAt: { $exists: false }, decidedAt: { $exists: false } },
              { decidedAt: { $lt: now } },
              { viewedAt: { $lt: new Date(+now - DAY_MS) }, decidedAt: { $exists: false } },
            ] },
            update: {
              $set: offer,
              // Someone who comes round again gets a new decision.
              $unset: { decidedAt: "", liked: "", viewedAt: "",
                ...Object.fromEntries([...TRIALS, "photo", "policy", "newcomer", "smallPool", "explorationProbability"].filter((key) => !(key in offer))
                  .map((key) => [key, ""])),
              },
            },
          } },
        ];
      }),
      { ordered: false },
    );
  } catch (error) {
    logger.warn({ error }, "Could not record the cards shown");
  }
}

/** Count one confirmed exposure per viewer and candidate for the lifetime
 * of the card. A swipe is evidence too, including from an older client. */
export async function recordView(db: Db, viewer: ObjectId, candidate: ObjectId, now = new Date()) {
  try {
    const before = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS).findOneAndUpdate(
      { viewer, candidate, viewedAt: { $exists: false } },
      { $set: { viewedAt: now, counted: true } },
      { returnDocument: "before" },
    );
    if (before && !before.counted) {
      await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: candidate }, { $inc: { timesViewed: 1 } });
    }
  } catch (error) {
    logger.warn({ error }, "Could not record a deck view");
  }
}

export async function recordDecision(
  db: Db, viewer: ObjectId, candidate: ObjectId, liked: boolean, now = new Date(),
): Promise<void> {
  try {
    const before = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .findOneAndUpdate({ viewer, candidate }, { $set: { liked, decidedAt: now } }, { returnDocument: "before" });
    if (before && !before.viewedAt) await recordView(db, viewer, candidate, now);
    if (!before?.decidedAt) await countFirst(db.collection<Media>(COLLECTIONS.MEDIA), before, liked);
  } catch (error) {
    logger.warn({ error }, "Could not record a decision");
  }
}

export interface Example {
  viewer: string;
  deck?: number;
  position?: number;
  mode?: string;
  at: number;
  liked: boolean;
  value: number;
  signals: Values;
}
export interface Pair { viewer: string; at: number; weight: number; difference: number[] }

/** Compare within a member and mode. Limit each positive to three nearby alternatives. */
export function pairUp(
  examples: Example[], standard: Values,
  { training = false, perViewer = PER_VIEWER, mostPerMember = MOST_PER_MEMBER } = {},
): Pair[] {
  const names = Object.keys(standard);
  const viewers = new Map<string, Example[]>();
  for (const example of [...examples].sort((a, b) => b.at - a.at)) {
    const own = viewers.get(example.viewer) ?? [];
    if (own.length < perViewer) own.push(example);
    viewers.set(example.viewer, own);
  }
  const pairs: Pair[] = [];
  for (const [viewer, own] of viewers) {
    const mine: Pair[] = [];
    for (const like of own) {
      if (!like.liked) continue;
      // Teach the ranker about mistakes at the front of this same deck.
      // Keep validation independent of which cards were ranked first.
      const front = (item: Example) => training && like.value >= 4 && like.deck !== undefined &&
        item.deck === like.deck && (item.position ?? Infinity) <= 3;
      const nearer = (a: Example, b: Example) =>
        Number(front(b)) - Number(front(a)) || Math.abs(a.at - like.at) - Math.abs(b.at - like.at);
      const passes = own.filter((item) => item.mode === like.mode && !item.liked).sort(nearer);
      const weaker = like.value <= 1 ? [] : own.filter((item) =>
        item.mode === like.mode && item.liked && item.value < like.value).sort(nearer);
      // Reserve a comparison against another positive when possible, even for
      // members who pass often. A block or report always has value zero.
      const alternatives = [...weaker.slice(0, 1), ...passes.slice(0, 3), ...weaker.slice(1, 3)];
      for (const other of alternatives.slice(0, 3)) {
        mine.push({
          viewer, at: like.at,
          weight: like.value - (other.liked ? other.value : 0),
          difference: names.map((name) =>
            (((like.signals[name] ?? 0) - (other.signals[name] ?? 0)) * standard[name]!) / TEMPERATURE),
        });
      }
    }
    // Someone who swipes all day does not outvote everyone else.
    const total = mine.reduce((sum, pair) => sum + pair.weight, 0);
    for (const pair of mine) pairs.push({ ...pair, weight: pair.weight * Math.min(1, mostPerMember / total) });
  }
  return pairs;
}

export const margin = (pair: Pair, factors: number[]) =>
  pair.difference.reduce((sum, value, i) => sum + value * factors[i]!, 0);

/** Pairwise logistic regression, held towards the standard weights (a factor of 1). */
async function fit(pairs: Pair[]): Promise<number[]> {
  const factors = pairs[0]!.difference.map(() => 1);
  const total = pairs.reduce((sum, pair) => sum + pair.weight, 0);
  for (let step = 0; step < 200; step++) {
    const gradient = factors.map((factor) => 0.02 * (factor - 1));
    for (const pair of pairs) {
      const miss = pair.weight / (1 + Math.exp(margin(pair, factors))) / total;
      pair.difference.forEach((value, i) => { gradient[i]! -= miss * value; });
    }
    gradient.forEach((slope, i) => {
      factors[i] = Math.min(MOST, Math.max(LEAST, factors[i]! - 0.8 * slope));
    });
    // Requests are answered in between.
    if (step % 5 === 4) await new Promise((resolve) => setImmediate(resolve));
  }
  return factors;
}

/** Per member, so that everyone counts the same. */
function accuracyByViewer(pairs: Pair[], factors: number[]): Map<string, number> {
  const tally = new Map<string, { right: number; all: number }>();
  for (const pair of pairs) {
    const entry = tally.get(pair.viewer) ?? { right: 0, all: 0 };
    const value = margin(pair, factors);
    entry.right += pair.weight * (Math.abs(value) < 1e-9 ? 0.5 : value > 0 ? 1 : 0);
    entry.all += pair.weight;
    tally.set(pair.viewer, entry);
  }
  return new Map([...tally].map(([viewer, { right, all }]) => [viewer, right / all]));
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Replay decided cards from each held-out deck. We cannot know whether
 * an unseen card would have worked. Split ties at the cutoff evenly. */
function topThreeQuality(test: Example[], base: Values, learned: Values) {
  const decks = new Map<string, Example[]>();
  for (const row of test) {
    if (row.mode) continue;
    const key = `${row.viewer}:${row.deck ?? "legacy"}`;
    const deck = decks.get(key) ?? [];
    deck.push(row);
    decks.set(key, deck);
  }
  const good = (row: Example) => row.liked && row.value >= 4;
  const precision = (deck: Example[], weights: Values) => {
    const scores = deck.map((row) => ({ score: scoreOf(row.signals, weights), good: good(row) }))
      .sort((a, b) => b.score - a.score);
    const cutoff = scores[2]!.score;
    const above = scores.filter((row) => row.score > cutoff);
    const tied = scores.filter((row) => row.score === cutoff);
    return (above.filter((row) => row.good).length +
      (3 - above.length) * tied.filter((row) => row.good).length / tied.length) / 3;
  };
  const members = new Map<string, { standard: number; learned: number; count: number }>();
  for (const deck of decks.values()) {
    if (deck.length <= 3 || !deck.some(good) || deck.every(good)) continue;
    const viewer = deck[0]!.viewer;
    const stats = members.get(viewer) ?? { standard: 0, learned: 0, count: 0 };
    stats.standard += precision(deck, base);
    stats.learned += precision(deck, learned);
    stats.count++;
    members.set(viewer, stats);
  }
  if (members.size < MIN_TEST_VIEWERS) return undefined;
  return {
    members: members.size,
    standard: mean([...members.values()].map((s) => s.standard / s.count)),
    learned: mean([...members.values()].map((s) => s.learned / s.count)),
  };
}

/** Learns from the older four fifths, and is judged on the rest. */
export async function learnWeights(examples: Example[], base: Values = STANDARD_WEIGHTS):
  Promise<Required<Pick<RankingModel, "weights" | "standardAccuracy" | "learnedAccuracy">> & Pick<RankingModel, "topThree">> {
  const names = Object.keys(base);
  const none = { weights: null, standardAccuracy: null, learnedAccuracy: null };
  const sorted = [...examples].sort((a, b) => a.at - b.at);
  let cut = Math.floor(sorted.length * 0.8);
  // Both participants in a call share a timestamp and must stay on the same side.
  while (cut > 0 && sorted[cut - 1]!.at === sorted[cut]!.at) cut--;
  const training = pairUp(sorted.slice(0, cut), base, { training: true });
  const test = pairUp(sorted.slice(cut), base);
  if (training.length < MIN_PAIRS || new Set(test.map((pair) => pair.viewer)).size < MIN_TEST_VIEWERS) {
    return none;
  }
  const factors = await fit(training);
  const weights = Object.fromEntries(names.map((name, i) =>
    [name, Math.round(base[name]! * factors[i]! * 100) / 100]));
  const standard = accuracyByViewer(test, names.map(() => 1));
  const learned = accuracyByViewer(test, names.map((name) => base[name] ? weights[name]! / base[name]! : 1));
  const gains = [...standard].map(([viewer, accuracy]) => learned.get(viewer)! - accuracy);
  const gain = mean(gains);
  const error = Math.sqrt(mean(gains.map((value) => (value - gain) ** 2)) / (gains.length - 1));
  // One-sided 99% threshold, as a new fit is considered every six hours.
  const topThree = topThreeQuality(sorted.slice(cut), base, weights);
  const better = gain > 2.33 * error && (!topThree || topThree.learned + 1e-9 >= topThree.standard);
  return {
    topThree,
    weights: better ? weights : null,
    standardAccuracy: mean([...standard.values()]),
    learnedAccuracy: mean([...learned.values()]),
  };
}

/** Whether a share in one group is lower than in the other by far more than chance. */
export function clearlyLower(a: { of: number; count: number }, b: { of: number; count: number }): boolean {
  if (a.of < 100 || b.of < 100) return false;
  const all = (a.count + b.count) / (a.of + b.of);
  const error = Math.sqrt(all * (1 - all) * (1 / a.of + 1 / b.of));
  // Strict (99.5%), because it is checked several times a day.
  return error > 0 && (b.count / b.of - a.count / a.of) / error > 2.6;
}

// Compare mean member rates. Repeated observations improve one estimate,
// never the sample size. Only aggregates are persisted with the model.
export class MemberRates {
  private rows = new Map<string, { total: number; good: number; bad: number }>();

  add(id: ObjectId, good: boolean, bad: boolean) {
    const row = this.rows.get(String(id)) ?? { total: 0, good: 0, bad: 0 };
    row.total++;
    row.good += Number(good);
    row.bad += Number(bad);
    this.rows.set(String(id), row);
  }

  rate(key: "good" | "bad") {
    let count = 0;
    for (const row of this.rows.values()) count += row[key] / row.total;
    return { of: this.rows.size, count };
  }
}

const rates = new WeakMap<ArmResult, MemberRates>();
function stopReason({ learned, holdout }: Arms): StopReason {
  const reports = (arm: ArmResult) => (rates.get(arm) ?? new MemberRates()).rate("bad");
  const returns = (arm: ArmResult) => ({ of: arm.members ?? 0, count: arm.returned ?? 0 });
  const outcomes = (arm: ArmResult) => (rates.get(arm) ?? new MemberRates()).rate("good");
  if (clearlyLower(reports(holdout), reports(learned))) return "reports";
  if (clearlyLower(returns(learned), returns(holdout))) return "returns";
  const sustained = (arm: ArmResult) => ({ of: arm.weekViewers ?? 0, count: arm.sustained ?? 0 });
  if (clearlyLower(sustained(learned), sustained(holdout)) ||
      clearlyLower(outcomes(learned), outcomes(holdout))) return "outcomes";
  return null;
}

const emptyArms = () => {
  const empty = (): ArmResult => ({ total: 0, good: 0, matches: 0, likes: 0, bad: 0 });
  return { learned: empty(), holdout: empty() };
};

const trialArm = (use?: "used" | "control") => use && (use === "used" ? "learned" : "holdout");
const emptyTrials = () =>
  Object.fromEntries(TRIALS.map((trial) => [trial, emptyArms()])) as Record<Trial, Arms>;

type Comparison = [Arms, keyof Arms | "standard" | undefined];

/** Adds one outcome to each comparison it was part of. */
function tally(
  comparisons: Comparison[], viewer: ObjectId, outcome: Record<"liked" | "match" | "good" | "bad", boolean>,
) {
  for (const [arms, name] of comparisons) {
    if (!name || name === "standard") continue;
    const arm = arms[name];
    const members = rates.get(arm) ?? new MemberRates();
    members.add(viewer, outcome.good, outcome.bad);
    rates.set(arm, members);
    arm.total++;
    if (outcome.liked) arm.likes++;
    if (outcome.match) arm.matches++;
    if (outcome.good) arm.good++;
    if (outcome.bad) arm.bad++;
  }
}

type Window = { $gte: Date; $lte: Date };

/** Keep recent decisions in the safety counters without letting a busy day
 * crowd all the settled outcomes out of training or its time-based test. */
async function sampleOutcomes<T>(recent: Window, load: (window: Window) => Promise<T[]>): Promise<T[]> {
  const cutoff = recent.$lte.getTime() - DAY_MS;
  const [settled, pending] = await Promise.all([
    load({ $gte: recent.$gte, $lte: new Date(cutoff) }),
    load({ $gte: new Date(cutoff + 1), $lte: recent.$lte }),
  ]);
  return [...settled, ...pending];
}

/** Pairs of members where one blocked or reported the other, whoever it was. */
export async function brokenPairs(db: Db, recent: Window): Promise<Set<string>> {
  const load = (name: string, from: string, to: string) =>
    db.collection(name).find({ createdAt: recent }).sort({ createdAt: -1 }).limit(MAX_EXAMPLES)
      .project({ [from]: 1, [to]: 1 }).toArray()
      .then((rows) => rows.map((row) => buildParticipantKey(row[from], row[to])));
  return new Set((await Promise.all([
    load(COLLECTIONS.BLOCKS, "blockerUserId", "blockedUserId"),
    load(COLLECTIONS.REPORTS, "reporterUserId", "reportedUserId"),
  ])).flat());
}

async function outcomesForPairs(db: Db, keys: string[]) {
  const matches = new Map<string, Match>();
  for (let i = 0; i < keys.length; i += 1000) {
    const found = await db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ participantKey: { $in: keys.slice(i, i + 1000) } })
      .project<Match>({ participantKey: 1, messageAuthors: 1, messageTimes: 1, lastMessageAt: 1, status: 1, matchedAt: 1, unmatchedAt: 1, feedback: 1 }).toArray();
    for (const match of found) matches.set(match.participantKey, match);
  }
  return matches;
}

/** Only those who are still matched. */
export async function activeMatches(db: Db, keys: string[]) {
  return new Map([...await outcomesForPairs(db, keys)].filter(([, match]) => match.status === "active"));
}

export const bothWrote = (match?: Pick<Match, "messageAuthors">) => (match?.messageAuthors?.length ?? 0) > 1;

/** How many members of each arm were back within a week of swiping. */
async function countReturns(db: Db, arms: Arms, by: "arm" | Trial, now: Date): Promise<void> {
  const cards = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
    .find({
      // Their week has to be over.
      decidedAt: { $gte: new Date(now.getTime() - 30 * DAY_MS), $lte: new Date(now.getTime() - 8 * DAY_MS) },
      [by]: { $in: by === "arm" ? ["learned", "holdout"] : ["used", "control"] },
    })
    .sort({ decidedAt: -1 }).limit(MAX_EXAMPLES)
    .project<Pick<ShownCard, "viewer" | "arm" | "decidedAt"> & Trials>({ viewer: 1, [by]: 1, decidedAt: 1 }).toArray();
  const first = new Map(cards.map((card) => [String(card.viewer), card]));
  const members = [...first.values()];
  for (let i = 0; i < members.length; i += 1000) {
    const batch = members.slice(i, i + 1000);
    const days = await db.collection(COLLECTIONS.DAILY_ACTIVITY)
      .find({ userId: { $in: batch.map((card) => card.viewer) }, day: { $gte: dayOf(new Date(now.getTime() - 30 * DAY_MS)) } })
      .project<{ userId: ObjectId; day: string }>({ userId: 1, day: 1 }).toArray();
    const active = new Set(days.map((entry) => `${entry.userId}:${entry.day}`));
    for (const card of batch) {
      const { viewer, decidedAt } = card;
      const result = arms[(by === "arm" ? card.arm : trialArm(card[by])) as keyof Arms];
      result.members = (result.members ?? 0) + 1;
      const back = [1, 2, 3, 4, 5, 6, 7].some((days) =>
        active.has(`${viewer}:${dayOf(new Date(decidedAt!.getTime() + days * DAY_MS))}`));
      result.returned = (result.returned ?? 0) + (back ? 1 : 0);
    }
  }
}

async function save(
  db: Db, id: ModelId, examples: Example[], arms: Arms, trials: Record<Trial, Arms>, now: Date, usual: Values[] = [],
  policy: ReturnType<typeof groups> = groups(), table: Calibration = {}, frontViews?: RankingModel["frontViews"],
  segments?: Segments,
) {
  const results = Object.fromEntries(TRIALS.map((trial) =>
    [trial, { arms: trials[trial], stopped: stopReason(trials[trial]) }])) as Required<RankingModel>["trials"];
  // A stopped signal must not decide whether a model wins or a busy call waits.
  const base = { ...STANDARD[id] };
  for (const trial of TRIALS) if (results[trial]?.stopped) delete base[trial];
  const settled = examples.filter((example) => example.at <= now.getTime() - DAY_MS);
  const learned = await learnWeights(settled, base);
  const stopped = stopReason(arms);
  const weights = stopped ? null : learned.weights;
  const scores = usual.map((signals) => scoreOf(signals, weights ?? base)).sort((a, b) => a - b);
  const model = {
    trainedAt: now, examples: settled.length, arms, ...learned, weights, stopped,
    trials: results, policy, segments, calibration: table, frontViews, topThree: learned.topThree,
    typical: scores[Math.floor(scores.length / 2)] ?? 0,
  };
  await db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS)
    .updateOne({ _id: id }, { $set: model }, { upsert: true });
  logger[stopped ? "warn" : "info"]({ id, ...model }, "Ranking trained");
  return { _id: id as string, ...model };
}

export async function trainRanking(db: Db, now = new Date()): Promise<RankingModel> {
  const recent = { $gte: new Date(now.getTime() - 60 * DAY_MS), $lte: now };
  const [cards, broken, calls, front, views] = await Promise.all([
    sampleOutcomes(recent, (decidedAt) => db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ decidedAt }).sort({ decidedAt: -1 }).limit(MAX_EXAMPLES).toArray()),
    brokenPairs(db, recent),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ status: "completed", endedAt: recent, durationSeconds: { $gte: LONG_CALL_SECONDS } })
      .sort({ endedAt: -1 }).limit(MAX_EXAMPLES)
      .project<Pick<LiveSession, "participants" | "endedAt" | "decisions">>({
        participants: 1, endedAt: 1, decisions: 1,
      }).toArray(),
    db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ viewedAt: { $gte: recent.$gte, $lte: new Date(+now - DAY_MS) }, position: { $lte: 3 } })
      .sort({ viewedAt: -1 }).limit(MAX_EXAMPLES)
      .project<Pick<ShownCard, "viewer" | "candidate" | "liked" | "decidedAt">>({
        viewer: 1, candidate: 1, liked: 1, decidedAt: 1,
      }).toArray(),
    db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ viewedAt: { $gte: new Date(+now - 30 * DAY_MS), $lte: new Date(+now - WEEK) },
        policy: { $in: ["current", "baseline"] } })
      .sort({ viewedAt: -1 }).limit(MAX_EXAMPLES)
      .project<ShownCard>({ viewer: 1, candidate: 1, arm: 1, policy: 1, viewedAt: 1, liked: 1, decidedAt: 1,
        newcomer: 1, smallPool: 1 }).toArray(),
  ]);
  const key = (card: Pick<ShownCard, "viewer" | "candidate">) => buildParticipantKey(card.viewer, card.candidate);
  const talks = new Map<string, Date[]>();
  for (const { participants: [a, b], endedAt, decisions } of calls) {
    const id = buildParticipantKey(a!, b!);
    if (!endedAt || Object.values(decisions ?? {}).includes("skip")) continue;
    const list = talks.get(id) ?? [];
    list.push(endedAt);
    talks.set(id, list);
  }
  const matches = await outcomesForPairs(db, [...new Set([...cards, ...front, ...views].filter((card) => card.liked).map(key))]);
  const arms = emptyArms();
  const policy = groups();
  const segments = segmentTally();
  const members = new Map<string, boolean>();
  for (const card of views) {
    const id = key(card), viewer = String(card.viewer);
    const match = matches.get(id);
    const end = +card.viewedAt! + WEEK;
    const connected = Boolean(card.liked && card.decidedAt && +card.decidedAt < end &&
      match?.status === "active" && !broken.has(id) && match.feedback?.[viewer]?.enjoyed !== false &&
      connectionDays(match, talks.get(id) ?? [], +card.decidedAt, end) >= 2);
    segments.add(viewer, card.policy!, card, connected);
    const group = policy[card.policy!];
    const unit = card.policy + viewer;
    if (!members.has(unit)) group.total++;
    if (connected && !members.get(unit)) group.good++;
    members.set(unit, connected || !!members.get(unit));
    if (card.arm === "learned" || card.arm === "holdout") {
      const arm = arms[card.arm];
      const member = card.arm + viewer;
      if (!members.has(member)) arm.weekViewers = (arm.weekViewers ?? 0) + 1;
      if (connected && !members.get(member)) arm.sustained = (arm.sustained ?? 0) + 1;
      members.set(member, connected || !!members.get(member));
    }
  }
  const estimates = calibration();
  const frontViews = { viewed: front.length, good: front.filter((card) => {
    const id = key(card);
    const match = matches.get(id);
    return card.liked && card.decidedAt && !broken.has(id) && match?.status === "active" && match.feedback?.[String(card.viewer)]?.enjoyed !== false &&
      (bothWrote(match) || (talks.get(id)?.[0]?.getTime() ?? 0) >= +card.decidedAt);
  }).length };

  const trials = emptyTrials();
  const examples = cards.map((card): Example => {
    const id = key(card);
    const pair = card.liked ? matches.get(id) : undefined;
    const match = pair?.status === "active" ? pair : undefined;
    const rating = pair?.feedback?.[String(card.viewer)]?.enjoyed;
    const rejected = rating === false || Boolean(pair && quickExit(pair));
    const bad = broken.has(id);
    const called = (talks.get(id)?.[0]?.getTime() ?? 0) >= card.decidedAt!.getTime();
    const good = Boolean(match) && !bad && !rejected && (bothWrote(match) || called);
    const days = connectionDays(match, talks.get(id) ?? [], +card.decidedAt!);
    if (card.policy && +card.decidedAt! <= +now - WEEK) estimates.add(card.viewer, card.signals, good && days > 0);
    const unanswered = match?.messageAuthors?.length === 1 && +match.lastMessageAt! <= +now - WEEK;
    const value = match && days >= 2 ? 7 : match && called ? 5 : bothWrote(match) ? 4 : match && !unanswered ? 2 : 1;
    tally([[arms, card.arm], ...TRIALS.map((trial) => [trials[trial], trialArm(card[trial])] as Comparison)],
      card.viewer, { liked: Boolean(card.liked), match: Boolean(match), good, bad });
    return {
      viewer: String(card.viewer),
      deck: card.shownAt?.getTime(),
      position: card.position,
      at: card.decidedAt!.getTime(),
      // A like that ended in a block or a report was no better than a pass.
      liked: Boolean(card.liked) && !bad && !rejected,
      value: value + Number(rating === true && !!match),
      signals: card.signals,
    };
  });
  await Promise.all([
    countReturns(db, arms, "arm", now),
    // Which photo came first differs per card, so it says nothing about who came back.
    ...TRIALS.filter((trial) => trial !== "bestPhoto").map((trial) => countReturns(db, trials[trial], trial, now)),
  ]);
  return save(db, "discovery", examples, arms, trials, now, [], policy, estimates.table, frontViews, segments.table);
}

/** Learns which people have a good call, from both sides of each earlier one. */
export async function trainCalls(db: Db, now = new Date()): Promise<RankingModel> {
  const recent = { $gte: new Date(now.getTime() - 60 * DAY_MS), $lte: now };
  const [sessions, broken, searches] = await Promise.all([
    sampleOutcomes(recent, (endedAt) => db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ status: "completed", endedAt, startedAt: { $gt: new Date(0) }, signals: { $exists: true } })
      .sort({ endedAt: -1 }).limit(MAX_EXAMPLES / 2).toArray()),
    brokenPairs(db, recent), recentSearches(db, now),
  ]);
  const key = ({ participants: [a, b] }: LiveSession) => buildParticipantKey(a!, b!);
  const matches = await outcomesForPairs(db, [...new Set([...sessions, ...searches.sessions.values()].map(key))]);
  const estimates = calibration();
  const arms = emptyArms();
  const trials = emptyTrials();
  const outcome = (session: LiveSession) => {
    const id = key(session);
    const decisions = Object.values(session.decisions ?? {});
    const added = decisions.filter((decision) => decision === "add").length === 2;
    const seconds = session.durationSeconds ?? 0;
    const bad = broken.has(id);
    const pair = matches.get(id);
    const rejected = pair && (quickExit(pair) || Object.values(pair.feedback ?? {}).some((f) => !f.enjoyed));
    const good = !bad && !rejected && (added || (seconds >= LONG_CALL_SECONDS && !decisions.includes("skip")));
    return { decisions, added, seconds, bad, pair, rejected, good };
  };
  const { policy, segments } = searchQuality(searches, (session) => outcome(session).good);
  const examples = sessions.flatMap((session): Example[] => {
    const { decisions, added, seconds, bad, pair, rejected, good } = outcome(session);
    if (+session.endedAt! <= +now - WEEK) estimates.add(session.participants[0]!, session.signals!, good);
    tally([[arms, session.arm],
      ...(["related", "reciprocal", "conversation", "personal"] as const)
        .map((trial) => [trials[trial], trialArm(session[trial])] as Comparison)],
      session.participants[0]!, { liked: added, match: added, good, bad });
    // Neither short nor long, and nobody said anything: it could be either.
    if (!good && !bad && !rejected && seconds >= SHORT_CALL_SECONDS && !decisions.includes("skip")) return [];
    return session.participants.map((member) => ({
      viewer: String(member),
      mode: session.mode ?? "interests",
      at: session.endedAt!.getTime(),
      liked: good,
      value: (added && bothWrote(pair) ? 3 : added ? 2 : 1)
        + Number(pair?.feedback?.[String(member)]?.enjoyed === true)
        + Number(added && connectionDays(pair, [], +session.endedAt!) >= 2),
      signals: session.signals!,
    }));
  });
  // Calls that were already picked with care would raise the bar each time.
  const usual = sessions
    .filter((session) => session.mode === "random" && !session.answeredBy && session.arm !== "learned")
    .map((session) => session.signals!);
  return save(db, "calls", examples, arms, trials, now, usual, policy, estimates.table, undefined, segments);
}

/** One server takes each turn. */
export async function claimTraining(db: Db, now = new Date()): Promise<boolean> {
  try {
    await db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS).updateOne(
      { _id: "discovery", $or: [
        { claimedAt: { $exists: false } },
        { claimedAt: { $lte: new Date(now.getTime() - TRAIN_EVERY) } },
      ] },
      { $set: { claimedAt: now } },
      { upsert: true },
    );
    return true;
  } catch (error: any) {
    // It exists, and was claimed not long ago.
    if (error?.code === 11000) return false;
    throw error;
  }
}

export const currentModel = (db: Db, id: ModelId) =>
  db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS).findOne({ _id: id });

export function startRankingTraining(db: Db): () => void {
  const check = async () => {
    try {
      if (!(await claimTraining(db))) return;
      await trainRanking(db);
      await trainCalls(db);
      await checkTaste(db);
    } catch (error) {
      logger.warn({ error }, "Could not train the ranking");
    }
  };
  const timer = setInterval(check, 10 * 60_000);
  void check();
  return () => clearInterval(timer);
}
