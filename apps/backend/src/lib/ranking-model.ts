/**
 * Learns how much each ranking signal should count, in discovery and in live
 * calls, from what became of earlier suggestions. Nobody labels anything.
 *
 * Every card and call is stored with its signals. One that went well is compared
 * with others of the same member that did not, and the weights are fitted to
 * those pairs. How picky or talkative someone is plays no part.
 *
 * New weights are used only if they predict later outcomes better than the
 * standard ones do. One in ten always gets the standard ones, which shows
 * whether it helps for real, and stops it if members come back less or
 * report more.
 */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { DEFAULT_RANKING_WEIGHTS } from "../types/discovery";
import type { LiveSession } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Media } from "../types/media";
import { DAY_MS, dayOf } from "./activity";
import { countFirst, type FirstPhoto } from "./best-photo";
import { buildParticipantKey } from "./matching-service";
import { checkTaste } from "./taste-groups";

/** Each signal is between 0 and 1. These are the points a full one is worth. */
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
};
/**
 * For live calls. Only what people can talk about, and in which language: age, gender, distance, country and
 * intent are the paid filters, and free calls do not take them into account.
 */
export const STANDARD_CALL_WEIGHTS = { topics: 16, history: 4, collaborative: 4, affinity: 4, language: 8, related: 6 };

type Values = Record<string, number>;
export type Signals = typeof STANDARD_WEIGHTS;
export type CallSignals = typeof STANDARD_CALL_WEIGHTS;
const STANDARD = { discovery: STANDARD_WEIGHTS as Values, calls: STANDARD_CALL_WEIGHTS as Values };
type ModelId = keyof typeof STANDARD;

/** "holdout" keeps the standard weights while the others get learned ones. */
export type Arm = "standard" | "learned" | "holdout";

/**
 * Signals that have to show that they help. For each, another one in ten goes without it ("control"), unrelated to
 * the control group of the weights. Missing while it is off for everyone. "bestPhoto" is no signal: it is chosen
 * per card which photo comes first, in best-photo.ts.
 */
const TRIALS = ["related", "taste", "bestPhoto"] as const;
export type Trial = (typeof TRIALS)[number];
export type Trials = Partial<Record<Trial, "used" | "control">>;

export interface ShownCard extends Trials {
  viewer: ObjectId;
  candidate: ObjectId;
  signals: Signals;
  arm: Arm;
  shownAt: Date;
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
}

type Arms = Record<"learned" | "holdout", ArmResult>;

export interface RankingModel {
  _id: string;
  claimedAt?: Date;
  trainedAt?: Date;
  /** Null while the standard weights are at least as good */
  weights?: Values | null;
  /** Half of the surprise calls made without learned weights score less than this */
  typical?: number;
  /** Learned weights are held back: the members who had them did worse */
  stopped?: "returns" | "reports" | null;
  examples?: number;
  /** How often the better one of a pair scored higher, on outcomes not learned from */
  standardAccuracy?: number | null;
  learnedAccuracy?: number | null;
  arms?: Arms;
  /** The same for each trial: "learned" had it count, "holdout" did not */
  trials?: Partial<Record<Trial, { arms: Arms; stopped: "returns" | "reports" | null }>>;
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
const goesWithout = (id: ObjectId, trial: Trial) => Math.floor(bucket(id) / 10) === TRIALS.indexOf(trial);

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
}

/** The weights to rank with. The same member, or search, always gets the same arm. */
export async function weightsFor(
  db: Db | undefined, id: ModelId, subject: ObjectId, off: Trial[] = [],
): Promise<Ranking> {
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
  const full = arm === "learned" ? model!.weights! : STANDARD[id];
  const weights = { ...full };
  const trials: Trials = {};
  const stopped = TRIALS.filter((trial) => model?.trials?.[trial]?.stopped);
  for (const trial of TRIALS) {
    if (!(trial in STANDARD[id])) continue;
    const on = !off.includes(trial) && !stopped.includes(trial);
    if (on) trials[trial] = goesWithout(subject, trial) ? "control" : "used";
    if (trials[trial] !== "used") weights[trial] = 0;
  }
  return {
    weights, full, arm, trials, stopped,
    ...(arm === "learned" ? { typical: model!.typical } : {}),
  };
}

/** Remembers what was shown, and counts how many members saw each profile. */
export async function recordShown(
  db: Db, viewer: ObjectId, arm: Arm,
  cards: { candidate: ObjectId; signals: Signals; first?: FirstPhoto }[], trials: Trials = {}, now = new Date(),
): Promise<void> {
  if (!cards.length) return;
  try {
    const result = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS).bulkWrite(
      cards.map(({ candidate, signals, first }) => ({
        updateOne: {
          filter: { viewer, candidate },
          update: {
            $set: { signals, arm, shownAt: now, ...trials, ...first },
            // Someone who comes round again gets a new decision.
            $unset: { decidedAt: "", liked: "", 
              ...Object.fromEntries([...TRIALS, "photo"].filter((key) => !(key in { ...trials, ...first }))
                .map((key) => [key, ""])),
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
    const first = Object.keys(result.upsertedIds).map((index) => cards[Number(index)]!.candidate);
    if (first.length) {
      await db.collection(COLLECTIONS.PROFILES)
        .updateMany({ userId: { $in: first } }, { $inc: { timesShown: 1 } });
    }
  } catch (error) {
    logger.warn({ error }, "Could not record the cards shown");
  }
}

export async function recordDecision(
  db: Db, viewer: ObjectId, candidate: ObjectId, liked: boolean, now = new Date(),
): Promise<void> {
  try {
    const before = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .findOneAndUpdate({ viewer, candidate }, { $set: { liked, decidedAt: now } }, { returnDocument: "before" });
    if (!before?.decidedAt) await countFirst(db.collection<Media>(COLLECTIONS.MEDIA), before, liked);
  } catch (error) {
    logger.warn({ error }, "Could not record a decision");
  }
}

/** "value" says how good it was, if it was */
interface Example { viewer: string; at: number; liked: boolean; value: number; signals: Values }
interface Pair { viewer: string; weight: number; difference: number[] }

/** Pairs what went well with what did not, closest in time, of the same member. */
function pairUp(examples: Example[], standard: Values): Pair[] {
  const names = Object.keys(standard);
  const viewers = new Map<string, Example[]>();
  for (const example of [...examples].sort((a, b) => b.at - a.at)) {
    const own = viewers.get(example.viewer) ?? [];
    if (own.length < PER_VIEWER) own.push(example);
    viewers.set(example.viewer, own);
  }
  const pairs: Pair[] = [];
  for (const [viewer, own] of viewers) {
    const passes = own.filter((item) => !item.liked);
    const mine = own.filter((item) => item.liked).flatMap((like) =>
      [...passes]
        .sort((a, b) => Math.abs(a.at - like.at) - Math.abs(b.at - like.at))
        .slice(0, 3)
        .map((pass) => ({
          viewer,
          weight: like.value,
          difference: names.map((name) =>
            (((like.signals[name] ?? 0) - (pass.signals[name] ?? 0)) * standard[name]!) / TEMPERATURE),
        })));
    // Someone who swipes all day does not outvote everyone else.
    const total = mine.reduce((sum, pair) => sum + pair.weight, 0);
    for (const pair of mine) pairs.push({ ...pair, weight: pair.weight * Math.min(1, MOST_PER_MEMBER / total) });
  }
  return pairs;
}

const margin = (pair: Pair, factors: number[]) =>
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
    entry.right += Math.abs(value) < 1e-9 ? 0.5 : value > 0 ? 1 : 0;
    entry.all++;
    tally.set(pair.viewer, entry);
  }
  return new Map([...tally].map(([viewer, { right, all }]) => [viewer, right / all]));
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Learns from the older four fifths, and is judged on the rest. */
export async function learnWeights(examples: Example[], base: Values = STANDARD_WEIGHTS) {
  const names = Object.keys(base);
  const none = { weights: null, standardAccuracy: null, learnedAccuracy: null };
  const sorted = [...examples].sort((a, b) => a.at - b.at);
  const cut = Math.floor(sorted.length * 0.8);
  const training = pairUp(sorted.slice(0, cut), base);
  const test = pairUp(sorted.slice(cut), base);
  if (training.length < MIN_PAIRS || new Set(test.map((pair) => pair.viewer)).size < MIN_TEST_VIEWERS) {
    return none;
  }
  const factors = await fit(training);
  const standard = accuracyByViewer(test, names.map(() => 1));
  const learned = accuracyByViewer(test, factors);
  const gains = [...standard].map(([viewer, accuracy]) => learned.get(viewer)! - accuracy);
  const gain = mean(gains);
  const error = Math.sqrt(mean(gains.map((value) => (value - gain) ** 2)) / (gains.length - 1));
  // Better by more than chance would explain (95%, one-sided).
  const better = gain > 1.64 * error;
  return {
    weights: better
      ? (Object.fromEntries(names.map((name, i) =>
          [name, Math.round(base[name]! * factors[i]! * 100) / 100])) as Values)
      : null,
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

function stopReason({ learned, holdout }: Arms): RankingModel["stopped"] {
  const reports = (arm: ArmResult) => ({ of: arm.total, count: arm.bad });
  const returns = (arm: ArmResult) => ({ of: arm.members ?? 0, count: arm.returned ?? 0 });
  if (clearlyLower(reports(holdout), reports(learned))) return "reports";
  if (clearlyLower(returns(learned), returns(holdout))) return "returns";
  return null;
}

const emptyArms = () => {
  const empty = (): ArmResult => ({ total: 0, good: 0, matches: 0, likes: 0, bad: 0 });
  return { learned: empty(), holdout: empty() };
};

const trialArm = (use?: "used" | "control") => use && (use === "used" ? "learned" : "holdout");
const emptyTrials = () => ({ related: emptyArms(), taste: emptyArms(), bestPhoto: emptyArms() }) satisfies Record<Trial, Arms>;

type Comparison = [Arms, keyof Arms | "standard" | undefined];

/** Adds one outcome to each comparison it was part of. */
function tally(
  comparisons: Comparison[], outcome: Record<"liked" | "match" | "good" | "bad", boolean>,
) {
  for (const [arms, name] of comparisons) {
    if (!name || name === "standard") continue;
    const arm = arms[name];
    arm.total++;
    if (outcome.liked) arm.likes++;
    if (outcome.match) arm.matches++;
    if (outcome.good) arm.good++;
    if (outcome.bad) arm.bad++;
  }
}

type Window = { $gte: Date; $lte: Date };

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

export async function activeMatches(db: Db, keys: string[]) {
  const matches = new Map<string, Pick<Match, "writers">>();
  for (let i = 0; i < keys.length; i += 1000) {
    const found = await db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ participantKey: { $in: keys.slice(i, i + 1000) }, status: "active" })
      .project<Pick<Match, "participantKey" | "writers">>({ participantKey: 1, writers: 1 }).toArray();
    for (const match of found) matches.set(match.participantKey, match);
  }
  return matches;
}

export const bothWrote = (match?: Pick<Match, "writers">) => (match?.writers?.length ?? 0) > 1;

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
) {
  const learned = await learnWeights(examples, STANDARD[id]);
  const stopped = stopReason(arms);
  const weights = stopped ? null : learned.weights;
  const scores = usual.map((signals) => scoreOf(signals, weights ?? STANDARD[id])).sort((a, b) => a - b);
  const model = {
    trainedAt: now, examples: examples.length, arms, ...learned, weights, stopped,
    trials: Object.fromEntries(TRIALS.map((trial) =>
      [trial, { arms: trials[trial], stopped: stopReason(trials[trial]) }])) as Required<RankingModel>["trials"],
    typical: scores[Math.floor(scores.length / 2)] ?? 0,
  };
  await db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS)
    .updateOne({ _id: id }, { $set: model }, { upsert: true });
  logger[stopped ? "warn" : "info"]({ id, ...model }, "Ranking trained");
  return { _id: id as string, ...model };
}

export async function trainRanking(db: Db, now = new Date()): Promise<RankingModel> {
  const recent = { $gte: new Date(now.getTime() - 60 * DAY_MS), $lte: now };
  const [cards, broken, calls] = await Promise.all([
    db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ decidedAt: recent }).sort({ decidedAt: -1 }).limit(MAX_EXAMPLES).toArray(),
    brokenPairs(db, recent),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ status: "completed", endedAt: recent, durationSeconds: { $gte: LONG_CALL_SECONDS } })
      .sort({ endedAt: -1 }).limit(MAX_EXAMPLES)
      .project<Pick<LiveSession, "participants">>({ participants: 1 }).toArray(),
  ]);
  const key = (card: ShownCard) => buildParticipantKey(card.viewer, card.candidate);
  const talked = new Set(calls.map(({ participants: [a, b] }) => buildParticipantKey(a!, b!)));
  const matches = await activeMatches(db, [...new Set(cards.filter((card) => card.liked).map(key))]);

  const arms = emptyArms();
  const trials = emptyTrials();
  const examples = cards.map((card): Example => {
    const id = key(card);
    const match = card.liked ? matches.get(id) : undefined;
    const bad = broken.has(id);
    const good = Boolean(match) && !bad && (bothWrote(match) || talked.has(id));
    tally([[arms, card.arm], ...TRIALS.map((trial) => [trials[trial], trialArm(card[trial])] as Comparison)],
      { liked: Boolean(card.liked), match: Boolean(match), good, bad: Boolean(card.liked) && bad });
    return {
      viewer: String(card.viewer),
      at: card.decidedAt!.getTime(),
      // A like that ended in a block or a report was no better than a pass.
      liked: Boolean(card.liked) && !bad,
      value: match && talked.has(id) ? 5 : bothWrote(match) ? 4 : match ? 2 : 1,
      signals: card.signals,
    };
  });
  await Promise.all([
    countReturns(db, arms, "arm", now),
    // Which photo came first differs per card, so it says nothing about who came back.
    ...TRIALS.filter((trial) => trial !== "bestPhoto").map((trial) => countReturns(db, trials[trial], trial, now)),
  ]);
  return save(db, "discovery", examples, arms, trials, now);
}

/** Learns which people have a good call, from both sides of each earlier one. */
export async function trainCalls(db: Db, now = new Date()): Promise<RankingModel> {
  const recent = { $gte: new Date(now.getTime() - 60 * DAY_MS), $lte: now };
  const [sessions, broken] = await Promise.all([
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ status: "completed", endedAt: recent, startedAt: { $gt: new Date(0) }, signals: { $exists: true } })
      .sort({ endedAt: -1 }).limit(MAX_EXAMPLES / 2).toArray(),
    brokenPairs(db, recent),
  ]);
  const key = ({ participants: [a, b] }: LiveSession) => buildParticipantKey(a!, b!);
  const matches = await activeMatches(db, [...new Set(sessions.map(key))]);
  const arms = emptyArms();
  const trials = emptyTrials();
  const examples = sessions.flatMap((session): Example[] => {
    const id = key(session);
    const decisions = Object.values(session.decisions ?? {});
    const added = decisions.filter((decision) => decision === "add").length === 2;
    const seconds = session.durationSeconds ?? 0;
    const bad = broken.has(id);
    const good = !bad && (added || (seconds >= LONG_CALL_SECONDS && !decisions.includes("skip")));
    tally([[arms, session.arm], [trials.related, trialArm(session.related)]], { liked: added, match: added, good, bad });
    // Neither short nor long, and nobody said anything: it could be either.
    if (!good && !bad && seconds >= SHORT_CALL_SECONDS && !decisions.includes("skip")) return [];
    return session.participants.map((member) => ({
      viewer: `${member}:${session.mode}`,
      at: session.endedAt!.getTime(),
      liked: good,
      value: added && bothWrote(matches.get(id)) ? 3 : added ? 2 : 1,
      signals: session.signals!,
    }));
  });
  // Calls that were already picked with care would raise the bar each time.
  const usual = sessions
    .filter((session) => session.mode === "random" && session.arm !== "learned")
    .map((session) => session.signals!);
  return save(db, "calls", examples, arms, trials, now, usual);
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
