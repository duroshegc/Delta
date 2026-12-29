/**
 * Learns how much each ranking signal should count, from what members decide
 * about the cards they are shown. Nobody labels anything.
 *
 * Every card is stored with its signals. A like, and then a match and a chat,
 * says it was a better choice than the cards the same member passed on. The
 * weights are fitted to those pairs, so how picky someone is plays no part.
 *
 * New weights are used only if they predict later decisions better than the
 * standard ones do. One member in ten always keeps the standard ones, which
 * shows whether it helps for real.
 */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { DEFAULT_RANKING_WEIGHTS } from "../types/discovery";
import type { Match } from "../types/matching";
import { buildParticipantKey } from "./matching-service";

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
};
export type Weights = typeof STANDARD_WEIGHTS;
export type Signals = Weights;
const NAMES = Object.keys(STANDARD_WEIGHTS) as (keyof Weights)[];

/** "holdout" keeps the standard weights while the others get learned ones. */
export type Arm = "standard" | "learned" | "holdout";

export interface ShownCard {
  viewer: ObjectId;
  candidate: ObjectId;
  signals: Signals;
  arm: Arm;
  shownAt: Date;
  decidedAt?: Date;
  liked?: boolean;
}

interface ArmResult { decisions: number; likes: number; matches: number; chats: number }

export interface RankingModel {
  _id: string;
  claimedAt?: Date;
  trainedAt?: Date;
  /** Null while the standard weights are at least as good */
  weights?: Weights | null;
  decisions?: number;
  /** How often the liked card of a pair scored higher, on decisions not learned from */
  standardAccuracy?: number | null;
  learnedAccuracy?: number | null;
  arms?: Record<"learned" | "holdout", ArmResult>;
}

const DAY = 86_400_000;
const MODEL_ID = "discovery";
export const CARD_TTL_SECONDS = 60 * 24 * 60 * 60;
const TRAIN_EVERY = 6 * 60 * 60_000;
const CACHE = 5 * 60_000;
const MAX_CARDS = 20_000;
const PER_VIEWER = 60;
/** Points that make a like about 2.7 times as likely */
const TEMPERATURE = 10;
/** No signal is ever switched off, or left to decide alone. */
const [LEAST, MOST] = [0.25, 3];
const MIN_PAIRS = 300;
const MIN_TEST_VIEWERS = 30;

export const scoreOf = (signals: Signals, weights: Weights) =>
  NAMES.reduce((sum, name) => sum + signals[name] * weights[name], 0);

const inHoldout = (viewer: ObjectId) => parseInt(String(viewer).slice(-4), 16) % 10 === 0;

const cached = new WeakMap<Db, { expires: number; model: Promise<RankingModel | null> }>();

/** The weights to rank this member's cards with. */
export async function weightsFor(db: Db | undefined, viewer: ObjectId): Promise<{ weights: Weights; arm: Arm }> {
  const standard = { weights: STANDARD_WEIGHTS, arm: "standard" as Arm };
  if (!db) return standard;
  let entry = cached.get(db);
  if (!entry || Date.now() >= entry.expires) {
    const model = db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS)
      .findOne({ _id: MODEL_ID })
      .catch((error) => {
        logger.warn({ error }, "Ranking weights unavailable");
        return null;
      });
    entry = { expires: Date.now() + CACHE, model };
    cached.set(db, entry);
  }
  const weights = (await entry.model)?.weights;
  if (!weights) return standard;
  return inHoldout(viewer) ? { ...standard, arm: "holdout" } : { weights, arm: "learned" };
}

/** Remembers what was shown, and counts how many members saw each profile. */
export async function recordShown(
  db: Db, viewer: ObjectId, arm: Arm,
  cards: { candidate: ObjectId; signals: Signals }[], now = new Date(),
): Promise<void> {
  if (!cards.length) return;
  try {
    const result = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS).bulkWrite(
      cards.map(({ candidate, signals }) => ({
        updateOne: {
          filter: { viewer, candidate },
          update: {
            $set: { signals, arm, shownAt: now },
            // Someone who comes round again gets a new decision.
            $unset: { decidedAt: "", liked: "" },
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
    await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .updateOne({ viewer, candidate }, { $set: { liked, decidedAt: now } });
  } catch (error) {
    logger.warn({ error }, "Could not record a decision");
  }
}

interface Example { viewer: string; at: number; liked: boolean; value: number; signals: Signals }
interface Pair { viewer: string; weight: number; difference: number[] }

/** Pairs each like with the passes closest to it in time, by the same member. */
function pairUp(examples: Example[]): Pair[] {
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
          difference: NAMES.map((name) =>
            ((like.signals[name] - pass.signals[name]) * STANDARD_WEIGHTS[name]) / TEMPERATURE),
        })));
    // Someone who swipes all day does not outvote everyone else.
    const total = mine.reduce((sum, pair) => sum + pair.weight, 0);
    for (const pair of mine) pairs.push({ ...pair, weight: pair.weight * Math.min(1, 10 / total) });
  }
  return pairs;
}

const margin = (pair: Pair, factors: number[]) =>
  pair.difference.reduce((sum, value, i) => sum + value * factors[i]!, 0);

/** Pairwise logistic regression, held towards the standard weights (a factor of 1). */
async function fit(pairs: Pair[]): Promise<number[]> {
  const factors = NAMES.map(() => 1);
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
export async function learnWeights(examples: Example[]) {
  const none = { weights: null, standardAccuracy: null, learnedAccuracy: null };
  const sorted = [...examples].sort((a, b) => a.at - b.at);
  const cut = Math.floor(sorted.length * 0.8);
  const training = pairUp(sorted.slice(0, cut));
  const test = pairUp(sorted.slice(cut));
  if (training.length < MIN_PAIRS || new Set(test.map((pair) => pair.viewer)).size < MIN_TEST_VIEWERS) {
    return none;
  }
  const factors = await fit(training);
  const standard = accuracyByViewer(test, NAMES.map(() => 1));
  const learned = accuracyByViewer(test, factors);
  const gains = [...standard].map(([viewer, accuracy]) => learned.get(viewer)! - accuracy);
  const gain = mean(gains);
  const error = Math.sqrt(mean(gains.map((value) => (value - gain) ** 2)) / (gains.length - 1));
  // Better by more than chance would explain (95%, one-sided).
  const better = gain > 1.64 * error;
  return {
    weights: better
      ? (Object.fromEntries(NAMES.map((name, i) =>
          [name, Math.round(STANDARD_WEIGHTS[name] * factors[i]! * 100) / 100])) as Weights)
      : null,
    standardAccuracy: mean([...standard.values()]),
    learnedAccuracy: mean([...learned.values()]),
  };
}

export async function trainRanking(db: Db, now = new Date()): Promise<RankingModel> {
  const cards = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
    .find({ decidedAt: { $gte: new Date(now.getTime() - 60 * DAY), $lte: now } })
    .sort({ decidedAt: -1 }).limit(MAX_CARDS).toArray();
  const key = (card: ShownCard) => buildParticipantKey(card.viewer, card.candidate);
  const matches = new Map<string, Pick<Match, "lastMessageAt">>();
  const liked = [...new Set(cards.filter((card) => card.liked).map(key))];
  for (let i = 0; i < liked.length; i += 1000) {
    const found = await db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ participantKey: { $in: liked.slice(i, i + 1000) }, status: "active" })
      .project<Pick<Match, "participantKey" | "lastMessageAt">>({ participantKey: 1, lastMessageAt: 1 })
      .toArray();
    for (const match of found) matches.set(match.participantKey, match);
  }

  const empty = (): ArmResult => ({ decisions: 0, likes: 0, matches: 0, chats: 0 });
  const arms = { learned: empty(), holdout: empty() };
  const examples = cards.map((card): Example => {
    const match = card.liked ? matches.get(key(card)) : undefined;
    if (card.arm !== "standard") {
      const arm = arms[card.arm];
      arm.decisions++;
      if (card.liked) arm.likes++;
      if (match) arm.matches++;
      if (match?.lastMessageAt) arm.chats++;
    }
    return {
      viewer: String(card.viewer),
      at: card.decidedAt!.getTime(),
      liked: Boolean(card.liked),
      value: match?.lastMessageAt ? 3 : match ? 2 : 1,
      signals: card.signals,
    };
  });
  const model = { trainedAt: now, decisions: cards.length, arms, ...(await learnWeights(examples)) };
  await db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS)
    .updateOne({ _id: MODEL_ID }, { $set: model }, { upsert: true });
  logger.info(model, "Ranking trained");
  return { _id: MODEL_ID, ...model };
}

/** One server takes each turn. */
export async function claimTraining(db: Db, now = new Date()): Promise<boolean> {
  try {
    await db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS).updateOne(
      { _id: MODEL_ID, $or: [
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

export const currentModel = (db: Db) =>
  db.collection<RankingModel>(COLLECTIONS.RANKING_MODELS).findOne({ _id: MODEL_ID });

export function startRankingTraining(db: Db): () => void {
  const check = async () => {
    try {
      if (await claimTraining(db)) await trainRanking(db);
    } catch (error) {
      logger.warn({ error }, "Could not train the ranking");
    }
  };
  const timer = setInterval(check, 10 * 60_000);
  void check();
  return () => clearInterval(timer);
}
