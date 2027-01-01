import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Match } from "../types/matching";
import { DAY_MS } from "./activity";

const MIN_CHATS = 3;
const MOST_CHATS = 12;
/** Answering sixty times faster or slower than the other is as different as it gets. */
const WIDEST = Math.log(60);

type Chat = Pick<Match, "participants" | "messageTimes">;
interface Rhythm { chats: number; delay?: number; days: number; answers: number }

/**
 * How someone chats: how soon they write back, on how many days, and whether
 * they answer at all. Made from when people first wrote each day in the first
 * week of a match. What they wrote is never read.
 */
export function rhythmOf(member: string, chats: Chat[]): Rhythm | undefined {
  const delays: number[] = [];
  let received = 0, answered = 0, days = 0;
  for (const chat of chats.slice(0, MOST_CHATS)) {
    const events = Object.entries(chat.messageTimes ?? {})
      .map(([key, at]) => ({ own: key.split("_")[0] === member, at: +at }))
      .sort((a, b) => a.at - b.at);
    if (!events.some((event) => !event.own)) continue;
    received++;
    const own = events.filter((event) => event.own).length;
    if (!own) continue;
    answered++;
    days += Math.min(1, own / 7);
    events.forEach((event, i) => {
      const before = events[i - 1];
      if (event.own && before && !before.own && event.at - before.at < DAY_MS) {
        delays.push(Math.log1p((event.at - before.at) / 60_000));
      }
    });
  }
  if (received < MIN_CHATS) return undefined;
  delays.sort((a, b) => a - b);
  return {
    chats: received, days: answered ? days / answered : 0, answers: (answered + 1) / (received + 2),
    ...(delays.length ? { delay: delays[Math.floor(delays.length / 2)] } : {}),
  };
}

export function rhythmFit(viewer: Rhythm, other: Rhythm): number {
  const pace = viewer.delay === undefined || other.delay === undefined ? 0.5
    : 1 - Math.min(1, Math.abs(viewer.delay - other.delay) / WIDEST);
  return (pace + 1 - Math.abs(viewer.days - other.days) + other.answers) / 3;
}

/** Centered on the candidates at hand, and smaller the less is known. Zero without enough chats. */
export async function rhythmScores(db: Db, viewer: ObjectId, ids: ObjectId[], now = new Date()) {
  const scores = new Map<string, number>();
  if (ids.length < 2) return scores;
  try {
    const since = { $gte: new Date(+now - 60 * DAY_MS) };
    const load = (participants: ObjectId | { $in: ObjectId[] }, limit: number) =>
      db.collection<Match>(COLLECTIONS.MATCHES)
        .find({ participants, matchedAt: since }, { maxTimeMS: 150 }).sort({ matchedAt: -1 }).limit(limit)
        .project<Chat>({ participants: 1, messageTimes: 1 }).toArray();
    const own = rhythmOf(String(viewer), await load(viewer, 2 * MOST_CHATS));
    if (!own) return scores;
    const candidates = new Set(ids.map(String));
    const chats = new Map<string, Chat[]>();
    for (const match of await load({ $in: ids }, 1200)) {
      for (const id of match.participants.map(String)) {
        if (candidates.has(id)) chats.set(id, [...chats.get(id) ?? [], match]);
      }
    }
    const found = [...chats].flatMap(([id, list]) => {
      const rhythm = rhythmOf(id, list);
      if (!rhythm) return [];
      const known = Math.min(own.chats, rhythm.chats);
      return [{ id, fit: rhythmFit(own, rhythm), confidence: known / (known + 3) }];
    });
    if (found.length < 2) return scores;
    const mass = found.reduce((sum, item) => sum + item.confidence, 0);
    const usual = found.reduce((sum, item) => sum + item.fit * item.confidence, 0) / mass;
    for (const { id, fit, confidence } of found) scores.set(id, (fit - usual) * confidence);
  } catch (error) {
    logger.warn({ error }, "Reply rhythm unavailable");
    scores.clear();
  }
  return scores;
}
