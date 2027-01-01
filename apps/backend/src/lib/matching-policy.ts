import { createHash } from "node:crypto";
import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Match } from "../types/matching";
import type { LiveMatchTicket, LiveSession } from "../types/live-match";
import { DAY_MS, dayOf } from "./activity";
import { logger } from "../config/logger";
import { interestKey } from "./interest-model";

export type Policy = "baseline" | "current";
export const WEEK = 7 * DAY_MS;

// Keep both sides of a queue on the same policy for half-hour windows.
// A ticket keeps its original assignment across polls and window boundaries.
export function policyFor(subject: ObjectId | Date): Policy {
  const key = subject instanceof Date ? "queue:" + Math.floor(+subject / 1800000) : "deck:" + subject;
  const bucket = createHash("sha256").update("matching-v1:" + key).digest().readUInt32BE() % 100;
  return process.env.MATCHING_BASELINE !== "off" && bucket < 10 ? "baseline" : "current";
}

export function quickExit(match: Match) {
  return match.unmatchedAt && +match.unmatchedAt - +match.matchedAt <= DAY_MS;
}

/** Less than this apart is still the same conversation, also across midnight.
 * Longer than any sitting, and shorter than from one evening to an earlier one. */
const APART_MS = DAY_MS / 2;

/** On how many separate occasions both were in touch. An exchange is dated at the
 * second participant's reply. */
export function connectionDays(match: Match | undefined, calls: Date[], start: number, end = start + WEEK) {
  const events = Object.entries(match?.messageTimes ?? {})
    .filter(([, at]) => +at >= start && +at < end)
    .map(([key, at]) => ({ author: key.split("_")[0], at: +at }))
    .sort((a, b) => a.at - b.at);
  const contacts = calls.map(Number).filter(at => at >= start && at < end);
  let previous: typeof events[number] | undefined;
  for (const event of events) {
    if (previous && previous.author !== event.author && event.at - previous.at < DAY_MS) {
      contacts.push(event.at);
      previous = undefined;
    } else previous = event;
  }
  let count = 0, last = -Infinity;
  for (const time of contacts.sort((a,b) => a-b)) {
    if (time - last < APART_MS) continue;
    last = time;
    count++;
  }
  return count;
}

// Estimate P(two-way contact within a week | forward fit, reverse fit).
// Only score cells with support across members. Shrink toward the overall rate.
export interface Cell { count: number; wins: number }
export type Calibration = Record<string, Cell>;
export function cell(signals: Record<string, number>) {
  const forward = signals.interests ?? signals.topics ?? 0;
  const reverse = signals.reciprocal ?? 0;
  return [forward < 0.2 ? 0 : forward < 0.6 ? 1 : 2, Math.sign(reverse)].join("/");
}

export function mutualLift(table: Calibration | undefined, signals: Record<string, number>) {
  const group = table?.[cell(signals)], all = table?.all;
  if (!group || group.count < 30 || !all?.count) return 0;
  const usual = all.wins / all.count;
  const difference = group.wins / group.count - usual;
  if (!difference) return 0;
  // A difference that chance explains counts for nothing, a certain one almost in full.
  const chance = usual * (1 - usual) / group.count;
  const sure = Math.max(0, 1 - chance / difference ** 2);
  return sure * difference * group.count / (group.count + 50);
}

export function calibration() {
  const table: Calibration = {};
  const seen = new Map<string, Set<string>>();
  return {
    table,
    add(viewer: ObjectId, signals: Record<string, number>, success: boolean) {
      const key = cell(signals);
      const members = seen.get(key) ?? new Set<string>();
      if (members.has(String(viewer))) return;
      members.add(String(viewer));
      seen.set(key, members);
      for (const id of ["all", key]) {
        const row = table[id] ??= { count: 0, wins: 0 };
        row.count++;
        row.wins += Number(success);
      }
    },
  };
}

/** Share of recent active days overlapping the viewer's usual hours.
 * No exact times leave the service, and sparse histories are neutral. */
export async function availability(db: Db, viewer: ObjectId, ids: ObjectId[], now: Date) {
  const result = new Map<string, number>();
  try {
    const rows = await db.collection(COLLECTIONS.DAILY_ACTIVITY).find({
      userId: { $in: [viewer, ...ids] },
      day: { $gte: dayOf(new Date(+now - 14 * DAY_MS)), $lt: dayOf(now) },
    }, { maxTimeMS: 150 }).limit((ids.length + 1) * 14)
      .project<{ userId: ObjectId; hours: number[] }>({ userId: 1, hours: 1 }).toArray();
    const days = new Map<string, number[][]>();
    for (const row of rows) {
      if (!row.hours?.length) continue;
      const id = String(row.userId);
      const list = days.get(id) ?? [];
      list.push(row.hours);
      days.set(id, list);
    }
    const own = days.get(String(viewer));
    if (!own || own.length < 3) return result;
    const common = new Set(own.flat().filter((hour) => own.filter((day) => day.includes(hour)).length >= 3));
    if (!common.size) return result;
    for (const [id, history] of days) {
      if (history.length < 3 || id === String(viewer)) continue;
      const hits = history.filter((hours) => hours.some((h) => common.has(h))).length;
      result.set(id, hits / (history.length + 5));
    }
  } catch (error) { logger.warn({ error }, "Activity overlap unavailable"); }
  return result;
}

/** One lower slot on one deck in five. Stay within four points of
 * the displaced card, require a new topic and preserve explicit filters. */
export function explore<T extends { interests: string[]; priority: number }>(
  selected: T[], pool: T[], known: string[], random = Math.random,
) {
  if (selected.length < 5 || random() >= 0.2) return;
  const familiar = new Set([...known, ...selected.flatMap((p) => p.interests)].map(interestKey));
  const eligible = pool.filter((p) => !selected.includes(p) && p.priority >= selected.at(-1)!.priority - 4 &&
    p.interests.some((tag) => !familiar.has(interestKey(tag))));
  if (!eligible.length) return;
  const pick = eligible[Math.floor(random() * eligible.length)]!;
  selected[selected.length - 1] = pick;
  return { pick, probability: 0.2 / eligible.length };
}

export interface PolicyStats {
  total: number;
  good: number;
  abandoned: number;
  unanswered: number;
  missedRings: number;
  waitP90: number | null;
}
/** Averages can hide that someone is worse off, so these are compared on their own. */
export const SEGMENTS = ["new", "established", "smallPool", "largePool"] as const;
export type Segment = (typeof SEGMENTS)[number];
export type Segments = Record<Segment, Record<Policy, Cell>>;
const NEW_MEMBER_MS = 14 * DAY_MS;
/** Fewer people than this to choose from, in a deck or among those searching. */
export const SMALL_DECK_POOL = 40;
export const SMALL_CALL_POOL = 4;

/** What is stored with a card or a search, as it was at that moment. */
export interface Situation { newcomer?: boolean; smallPool?: boolean }
export const isNewcomer = (createdAt: Date | undefined, now: Date) =>
  createdAt !== undefined && +now - +createdAt < NEW_MEMBER_MS;

/** Counts each member once per segment and policy, by their best outcome. */
export function segmentTally() {
  const table = Object.fromEntries(SEGMENTS.map((name) =>
    [name, { current: { count: 0, wins: 0 }, baseline: { count: 0, wins: 0 } }])) as Segments;
  const known = new Map<string, boolean>();
  return {
    table,
    add(member: string, policy: Policy, { newcomer, smallPool }: Situation, success: boolean) {
      const own: Segment[] = [
        ...(newcomer === undefined ? [] : [newcomer ? "new" : "established"] as const),
        ...(smallPool === undefined ? [] : [smallPool ? "smallPool" : "largePool"] as const),
      ];
      for (const name of own) {
        const key = `${name}:${policy}:${member}`;
        const before = known.get(key);
        if (before === undefined) table[name][policy].count++;
        if (success && !before) table[name][policy].wins++;
        known.set(key, success || !!before);
      }
    },
  };
}

export const stats = (): PolicyStats => ({ total: 0, good: 0, abandoned: 0, unanswered: 0, missedRings: 0, waitP90: null });
export const groups = () => ({ current: stats(), baseline: stats() });

/** Tickets expire a day after search. Include unsuccessful attempts, give
 * recent searches 15 minutes to settle and exclude recipients of surprise calls. */
export async function recentSearches(db: Db, now: Date) {
  const tickets = await db.collection<LiveMatchTicket>(COLLECTIONS.LIVE_MATCH_TICKETS)
    .find({ createdAt: { $gte: new Date(+now - DAY_MS), $lte: new Date(+now - 900000) },
      policy: { $in: ["baseline", "current"] }, answering: { $ne: true } })
    .sort({ createdAt: -1 }).limit(20000)
    .project<LiveMatchTicket>({ userId: 1, newcomer: 1, smallPool: 1, createdAt: 1, updatedAt: 1, expiresAt: 1, status: 1, rung: 1, sessionId: 1, policy: 1 }).toArray();
  const sessions = new Map<string, LiveSession>();
  const ids = [...new Set(tickets.flatMap((t) => t.sessionId ?? []))];
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ sessionId: { $in: ids.slice(i, i + 1000) } })
      .project<LiveSession>({ sessionId: 1, startedAt: 1, endedAt: 1, status: 1, answeredBy: 1,
        participants: 1, decisions: 1, durationSeconds: 1 }).toArray();
    for (const row of rows) sessions.set(row.sessionId, row);
  }
  return { tickets, sessions };
}

export function searchQuality({ tickets, sessions }: Awaited<ReturnType<typeof recentSearches>>,
  good: (session: LiveSession) => boolean) {
  const result = groups();
  const waits: Record<Policy, number[]> = { baseline: [], current: [] };
  const segments = segmentTally();
  const counted = new Set<string>();
  for (const ticket of tickets) {
    const group = result[ticket.policy!];
    const session = sessions.get(ticket.sessionId ?? "");
    group.total++;
    group.missedRings += Math.max(0, (ticket.rung?.length ?? 0) - Number(!!session?.answeredBy));
    if (!session) group.abandoned++;
    else if (!session.startedAt) group.unanswered++;
    else if (session.status === "completed" && good(session)) group.good++;
    // The latest search of each member. More searches would mean more chances.
    const key = `${ticket.policy}:${ticket.userId}`;
    if (!counted.has(key)) {
      counted.add(key);
      segments.add(String(ticket.userId), ticket.policy!, ticket,
        Boolean(session?.startedAt && session.status === "completed" && good(session)));
    }
    const expired = ticket.status === "searching" || ticket.status === "expired";
    const end = session?.startedAt ?? session?.endedAt ?? (expired && ticket.expiresAt ? ticket.expiresAt : ticket.updatedAt);
    waits[ticket.policy!].push(Math.max(0, Math.round((+end - +ticket.createdAt) / 1000)));
  }
  for (const key of ["baseline", "current"] as const) {
    const times = waits[key].sort((a,b) => a-b);
    result[key].waitP90 = times[Math.ceil(times.length * 0.9) - 1] ?? null;
  }
  return { policy: result, segments: segments.table };
}
