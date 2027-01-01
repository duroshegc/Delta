import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import type { Conversation, Message } from "../types/chat";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";
import type { ScamRisk } from "../types/safety";
import { DAY_MS } from "./activity";
import { runEvery } from "./jobs";
import { buildParticipantKey } from "./matching-service";
import { brokenPairs, clearlyLower, learnWeights, scoreOf } from "./ranking-model";

/**
 * Your turn: brings back a few chats in which the other person wrote last and
 * got no answer for a day. Many chats end because someone forgot.
 *
 * Which ones come first is learned from those that were answered, and went on.
 * It goes by who wrote when, never by what they wrote. One in ten is noted but
 * not brought back, to see whether it helps. The other person is told nothing.
 */

/** Each is between 0 and 1. These are the points a full one is worth. */
export const TURN_WEIGHTS = { recent: 15, both: 10, length: 10, called: 10, active: 10 };
type TurnSignals = typeof TURN_WEIGHTS;

export interface Turn {
  _id: ObjectId;
  viewer: ObjectId;
  other: ObjectId;
  conversationId: ObjectId;
  /** The message that waits for an answer */
  messageId: ObjectId;
  signals: TurnSignals;
  score: number;
  arm: "used" | "control";
  shownAt: Date;
  answeredAt?: Date;
  /** The other person wrote again after that */
  wentOnAt?: Date;
}

interface ArmResult {
  total: number;
  answered: number;
  wentOn: number;
  /** Ended in a block or report */
  bad: number;
}

export interface TurnModel {
  _id: "turns";
  trainedAt: Date;
  /** Null while the standard ones are at least as good */
  weights: Record<string, number> | null;
  standardAccuracy: number | null;
  learnedAccuracy: number | null;
  arms: Record<Turn["arm"], ArmResult>;
  /** Members did worse with it */
  stopped: boolean;
}

export const TURN_TTL_SECONDS = 60 * 24 * 60 * 60;
const MOST = 3;
const QUIET_FROM = DAY_MS;
const QUIET_UNTIL = 14 * DAY_MS;
/** Whoever does not answer by then does not want to. */
const SHOW_FOR = 3 * DAY_MS;
const LONG_CHAT = 20;
const LONG_CALL_SECONDS = 180;
const CONTROL = 0.1;
const MAX_TURNS = 20_000;
const TRAIN_EVERY = 6 * 60 * 60_000;
const CACHE = 5 * 60_000;

const turnsOf = (db: Db) => db.collection<Turn>(COLLECTIONS.CHAT_TURNS);

export const currentTurns = (db: Db) =>
  db.collection<TurnModel>(COLLECTIONS.RANKING_MODELS).findOne({ _id: "turns" });

const cached = new WeakMap<Db, { expires: number; model: Promise<TurnModel | null> }>();

function modelFor(db: Db) {
  let entry = cached.get(db);
  if (!entry || Date.now() >= entry.expires) {
    entry = { expires: Date.now() + CACHE, model: currentTurns(db) };
    // Asked again next time
    entry.model.catch(() => cached.delete(db));
    cached.set(db, entry);
  }
  return entry.model;
}

type Waiting = { chat: Conversation; message: Message; other: ObjectId };

/** The chats to bring back, best first. Once brought back, they stay for three days or until an answer. */
export async function yourTurn(
  db: Db, viewer: ObjectId, chats: Conversation[], now = new Date(), random = Math.random,
): Promise<ObjectId[]> {
  try {
    const quiet = chats.filter(({ lastMessageAt, lastMessageId }) => {
      const age = now.getTime() - (lastMessageAt?.getTime() ?? 0);
      return lastMessageId && age >= QUIET_FROM && age <= QUIET_UNTIL;
    });
    if (!quiet.length) return [];
    const model = await modelFor(db);
    if (model?.stopped) return [];
    const last = new Map((await db.collection<Message>(COLLECTIONS.MESSAGES)
      .find({ _id: { $in: quiet.map((chat) => chat.lastMessageId!) } }).toArray())
      .map((message) => [String(message._id), message]));
    // No hurry to answer someone who takes a break
    const paused = new Set((await db.collection(COLLECTIONS.USERS)
      .find({ _id: { $in: quiet.flatMap((chat) => chat.participants) }, pausedAt: { $exists: true } })
      .project({ _id: 1 }).toArray()).map((user) => String(user._id)));
    const waiting = quiet.flatMap((chat): Waiting[] => {
      const message = last.get(String(chat.lastMessageId));
      const other = chat.participants.find((id) => !id.equals(viewer));
      return message && other && !paused.has(String(other)) && message.senderId.equals(other) && message.type !== "call"
        && !message.deletedAt && message.moderationStatus === "approved" ? [{ chat, message, other }] : [];
    });
    if (!waiting.length) return [];

    const known = new Map((await turnsOf(db)
      .find({ viewer, messageId: { $in: waiting.map(({ message }) => message._id) } }).toArray())
      .map((turn) => [String(turn.messageId), turn]));
    const shown = [...known.values()].filter((turn) => now.getTime() - turn.shownAt.getTime() < SHOW_FOR);
    const fresh = waiting.filter(({ message }) => !known.has(String(message._id)));
    if (shown.length < MOST && fresh.length) {
      const weights = model?.weights ?? TURN_WEIGHTS;
      const ranked = (await withSignals(db, viewer, fresh, now))
        .map((item) => ({ ...item, score: scoreOf(item.signals, weights) }))
        .sort((a, b) => b.score - a.score).slice(0, MOST - shown.length);
      for (const { chat, message, other, signals, score } of ranked) {
        const key = { viewer, conversationId: chat._id, messageId: message._id };
        const turn = await turnsOf(db).findOneAndUpdate(key, {
          $setOnInsert: { other, signals, score, arm: random() < CONTROL ? "control" : "used", shownAt: now },
        }, { upsert: true, returnDocument: "after" }).catch((error) => {
          // Asked twice at once: the first one counts.
          if (error?.code !== 11000) throw error;
          return turnsOf(db).findOne(key);
        });
        if (turn) shown.push(turn);
      }
    }
    return shown.filter((turn) => turn.arm === "used").sort((a, b) => b.score - a.score)
      .map((turn) => turn.conversationId);
  } catch (error) {
    logger.warn({ error }, "Could not tell whose turn it is");
    return [];
  }
}

async function withSignals(db: Db, viewer: ObjectId, waiting: Waiting[], now: Date) {
  const others = { $in: waiting.map(({ other }) => other) };
  const [profiles, suspects, matches, calls, lengths] = await Promise.all([
    db.collection<Profile>(COLLECTIONS.PROFILES).find({ userId: others })
      .project<Pick<Profile, "userId" | "lastActiveAt">>({ userId: 1, lastActiveAt: 1 }).toArray(),
    db.collection<ScamRisk>(COLLECTIONS.SCAM_RISKS).find({ userId: others, open: true })
      .project<Pick<ScamRisk, "userId">>({ userId: 1 }).toArray(),
    db.collection<Match>(COLLECTIONS.MATCHES).find({ _id: { $in: waiting.map(({ chat }) => chat.matchId) } })
      .project<Pick<Match, "_id" | "writers">>({ writers: 1 }).toArray(),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ participants: viewer, status: "completed", durationSeconds: { $gte: LONG_CALL_SECONDS } })
      .sort({ createdAt: -1 }).limit(200)
      .project<Pick<LiveSession, "participants">>({ participants: 1 }).toArray(),
    Promise.all(waiting.map(({ chat }) =>
      db.collection<Message>(COLLECTIONS.MESSAGES).countDocuments({ conversationId: chat._id }, { limit: LONG_CHAT }))),
  ]);
  const suspect = new Set(suspects.map(({ userId }) => String(userId)));
  const activeAt = new Map(profiles.map((profile) => [String(profile.userId), profile.lastActiveAt]));
  const writers = new Map(matches.map((match) => [String(match._id), match.writers?.length ?? 0]));
  const talked = new Set(calls.flatMap(({ participants }) => participants.map(String)));
  return waiting.map((item, i) => {
    const id = String(item.other);
    const away = now.getTime() - (activeAt.get(id)?.getTime() ?? 0);
    const signals: TurnSignals = {
      recent: 1 - (now.getTime() - item.message.createdAt.getTime()) / QUIET_UNTIL,
      both: (writers.get(String(item.chat.matchId)) ?? 0) > 1 ? 1 : 0,
      length: Math.min(1, lengths[i]! / LONG_CHAT),
      called: talked.has(id) ? 1 : 0,
      active: Math.max(0, 1 - away / (7 * DAY_MS)),
    };
    return { ...item, signals };
  // Nobody is asked to answer someone who may be a scammer.
  }).filter(({ other }) => !suspect.has(String(other)));
}

/** After a message or a call: it may be an answer, or what came after one. */
export async function noteTurn(db: Db, conversationId: ObjectId, sender: ObjectId, now = new Date()): Promise<void> {
  try {
    await turnsOf(db).updateMany(
      { conversationId, viewer: sender, answeredAt: { $exists: false } }, { $set: { answeredAt: now } });
    await turnsOf(db).updateMany(
      { conversationId, other: sender, answeredAt: { $exists: true }, wentOnAt: { $exists: false } },
      { $set: { wentOnAt: now } });
  } catch (error) {
    logger.warn({ error }, "Could not note an answer");
  }
}

export async function trainTurns(db: Db, now = new Date()): Promise<TurnModel> {
  const since = new Date(now.getTime() - TURN_TTL_SECONDS * 1000);
  const [turns, broken] = await Promise.all([
    // Only those with enough time for an answer, and one back.
    turnsOf(db).find({ shownAt: { $gte: since, $lte: new Date(now.getTime() - 2 * SHOW_FOR) } })
      .sort({ shownAt: -1 }).limit(MAX_TURNS).toArray(),
    brokenPairs(db, { $gte: since, $lte: now }),
  ]);
  const empty = (): ArmResult => ({ total: 0, answered: 0, wentOn: 0, bad: 0 });
  const arms: TurnModel["arms"] = { used: empty(), control: empty() };
  const examples = turns.map((turn) => {
    const arm = arms[turn.arm];
    const bad = broken.has(buildParticipantKey(turn.viewer, turn.other));
    const within = (from: Date, to?: Date) => Boolean(to && to.getTime() - from.getTime() <= SHOW_FOR);
    const answered = within(turn.shownAt, turn.answeredAt);
    const wentOn = answered && within(turn.answeredAt!, turn.wentOnAt);
    arm.total++;
    if (answered) arm.answered++;
    if (wentOn) arm.wentOn++;
    if (bad) arm.bad++;
    return {
      viewer: String(turn.viewer), at: turn.shownAt.getTime(), liked: answered && !bad, value: wentOn ? 3 : 1,
      signals: turn.signals,
    };
  });
  const rate = (arm: ArmResult, count: number) => ({ of: arm.total, count });
  const { used, control } = arms;
  const model = {
    trainedAt: now, ...await learnWeights(examples, TURN_WEIGHTS), arms,
    stopped: clearlyLower(rate(used, used.answered), rate(control, control.answered))
      || clearlyLower(rate(control, control.bad), rate(used, used.bad)),
  };
  await db.collection<TurnModel>(COLLECTIONS.RANKING_MODELS)
    .updateOne({ _id: "turns" }, { $set: model }, { upsert: true });
  logger[model.stopped ? "warn" : "info"](model, "Your turn trained");
  return { _id: "turns", ...model };
}

export function startTurnTraining(db: Db): () => void {
  return runEvery(db, "your-turn", TRAIN_EVERY, () => trainTurns(db));
}
