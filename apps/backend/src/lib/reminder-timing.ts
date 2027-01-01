import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import { DAY_MS, dayOf } from "./activity";
import type { PowerHour } from "./power-hour";
import { clearlyLower } from "./ranking-model";

/**
 * Learns at which hour each member usually opens Delta, and sends the early
 * Power Hour reminder then instead of three hours before. It moves a reminder,
 * and never adds one. One member in ten keeps the usual time, to see whether
 * more people come to Power Hour with it.
 */

export interface ReminderPlan {
  /** The start of the hour and the member */
  _id: string;
  userId: ObjectId;
  startsAt: Date;
  sendAt: Date;
  arm: "used" | "control";
  sentAt?: Date;
}

export interface ActiveDay {
  day: string;
  /** In UTC. Missing on days from before this was kept. */
  hours?: number[];
}

const HOUR_MS = 60 * 60_000;
/** How far ahead a reminder still helps */
export const EARLIEST = 12;
export const PLAN_TTL_SECONDS = 60 * 24 * 60 * 60;
const USUAL = 3;
const LOOK_BACK = 28;
/** With fewer days there is no habit to speak of. */
const MIN_DAYS = 5;
/** Someone is there at that hour on at least this share of their days... */
const LEAST = 0.3;
/** ...and on this much more of them than at the usual time. */
const BETTER = 0.15;
const MAX_PLANS = 50_000;

/** How many hours before Power Hour to remind someone, or null without a clear habit. */
export function bestLead(days: ActiveDay[], startsAt: Date, allowed: (lead: number) => boolean): number | null {
  const known = days.filter((day) => day.hours?.length);
  if (known.length < MIN_DAYS) return null;
  const weekday = startsAt.getUTCDay();
  let total = 0;
  const there = new Array<number>(24).fill(0);
  for (const { day, hours } of known) {
    const date = new Date(`${day}T00:00:00Z`);
    const age = Math.max(0, (startsAt.getTime() - date.getTime()) / DAY_MS);
    // Recent weeks count more, and so does the same day of the week.
    const weight = 0.5 ** (age / 14) * (date.getUTCDay() === weekday ? 2 : 1);
    total += weight;
    for (const hour of new Set(hours)) there[hour]! += weight;
  }
  const share = (lead: number) =>
    there[new Date(startsAt.getTime() - lead * HOUR_MS).getUTCHours()]! / total;
  let best = USUAL;
  for (let lead = 1; lead <= EARLIEST; lead++) {
    if (allowed(lead) && share(lead) > share(best)) best = lead;
  }
  return best !== USUAL && share(best) >= LEAST && share(best) - share(USUAL) >= BETTER ? best : null;
}

/** The same member is always in the same group. */
const inControl = (userId: ObjectId) => parseInt(String(userId).slice(-4), 16) % 10 === 3;

/** Plans the early reminder of these members, for those with a habit. */
export async function planReminders(
  db: Db, hour: PowerHour, members: { userId: ObjectId; allowed: (lead: number) => boolean }[],
): Promise<number> {
  const rows = await db.collection(COLLECTIONS.DAILY_ACTIVITY)
    .find({
      userId: { $in: members.map((member) => member.userId) },
      day: { $gte: dayOf(new Date(hour.startsAt.getTime() - LOOK_BACK * DAY_MS)) },
    })
    .project<ActiveDay & { userId: ObjectId }>({ userId: 1, day: 1, hours: 1 }).toArray();
  const daysOf = new Map<string, ActiveDay[]>();
  for (const row of rows) {
    const id = String(row.userId);
    daysOf.set(id, [...(daysOf.get(id) ?? []), row]);
  }
  const plans = members.flatMap(({ userId, allowed }): ReminderPlan[] => {
    const lead = bestLead(daysOf.get(String(userId)) ?? [], hour.startsAt, allowed);
    if (lead === null) return [];
    const control = inControl(userId);
    return [{
      _id: `${hour.startsAt.toISOString()}:${userId}`, userId, startsAt: hour.startsAt,
      sendAt: new Date(hour.startsAt.getTime() - (control ? USUAL : lead) * HOUR_MS),
      arm: control ? "control" : "used",
    }];
  });
  if (plans.length) await db.collection<ReminderPlan>(COLLECTIONS.REMINDER_PLANS).insertMany(plans);
  return plans.length;
}

export interface TimingResult {
  arms: Record<ReminderPlan["arm"], { total: number; came: number }>;
  /** Fewer came with it than without */
  stopped: boolean;
}

/** Of those who were reminded, how many were there during Power Hour. */
export async function timingResult(db: Db, now = new Date()): Promise<TimingResult> {
  const plans = await db.collection<ReminderPlan>(COLLECTIONS.REMINDER_PLANS)
    .find({
      // It has to be over.
      startsAt: { $gte: new Date(now.getTime() - PLAN_TTL_SECONDS * 1000), $lte: new Date(now.getTime() - 2 * HOUR_MS) },
      sentAt: { $exists: true },
    })
    .sort({ startsAt: -1 }).limit(MAX_PLANS).toArray();
  const arms: TimingResult["arms"] = { used: { total: 0, came: 0 }, control: { total: 0, came: 0 } };
  const latest = new Map<string, ReminderPlan>();
  // Once per member, or a few loyal ones would decide.
  for (const plan of plans) if (!latest.has(String(plan.userId))) latest.set(String(plan.userId), plan);
  const members = [...latest.values()];
  for (let i = 0; i < members.length; i += 1000) {
    const batch = members.slice(i, i + 1000);
    const there = await db.collection(COLLECTIONS.DAILY_ACTIVITY)
      .find({
        userId: { $in: batch.map((plan) => plan.userId) },
        day: { $in: [...new Set(batch.map((plan) => dayOf(plan.startsAt)))] },
      })
      .project<ActiveDay & { userId: ObjectId }>({ userId: 1, day: 1, hours: 1 }).toArray();
    const hours = new Set(there.flatMap((row) => (row.hours ?? []).map((hour) => `${row.userId}:${row.day}:${hour}`)));
    for (const { userId, startsAt, arm } of batch) {
      arms[arm].total++;
      if (hours.has(`${userId}:${dayOf(startsAt)}:${startsAt.getUTCHours()}`)) arms[arm].came++;
    }
  }
  const rate = ({ total, came }: { total: number; came: number }) => ({ of: total, count: came });
  return { arms, stopped: clearlyLower(rate(arms.used), rate(arms.control)) };
}
