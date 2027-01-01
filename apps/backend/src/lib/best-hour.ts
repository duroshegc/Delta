import type { Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import { DAY_MS, dayOf } from "./activity";
import { powerHourAt } from "./power-hour";
import type { ActiveDay } from "./reminder-timing";

/**
 * At which hour most members are in Delta, to choose the time of Power Hour by.
 * It only advises. Changing the time stays with the team, as it is a promise to
 * members, and free calls at a good hour for sales cost money.
 */

export interface BestHour {
  timeZone: string;
  members: number;
  /** By hour of the day in that zone: the share of members who are there on a day they use Delta */
  hours: { hour: number; share: number; paidCalls: number }[];
  /** The hour Power Hour starts in */
  current: number | null;
  busiest: number | null;
  /** "waiting" for enough members and days, "good" when nothing is clearly better */
  advice: "waiting" | "good" | "move";
}

const LOOK_BACK = 28;
const MAX_DAYS = 200_000;
const MAX_CALLS = 50_000;
/** Of a member, and of all together */
const MIN_OWN_DAYS = 3;
const MIN_DAYS = 14;
const MIN_MEMBERS = 100;
/** A new time confuses people, so it has to be worth it. */
const WORTH = 1.15;
const DAY_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** "day" and UTC hour to the hour on the clock of a zone, daylight saving included. */
function clockOf(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  const known = new Map<number, number>();
  return (time: number) => {
    const start = Math.floor(time / 3_600_000) * 3_600_000;
    if (!known.has(start)) known.set(start, Number(format.format(start)) % 24);
    return known.get(start)!;
  };
}

export async function bestHour(
  db: Db, powerHours: string, timeZone: string, now = new Date(),
): Promise<BestHour> {
  const since = new Date(now.getTime() - LOOK_BACK * DAY_MS);
  const [rows, calls] = await Promise.all([
    db.collection(COLLECTIONS.DAILY_ACTIVITY)
      // Today is not over, which would make the evening look quiet.
      .find({ day: { $gte: dayOf(since), $lt: dayOf(now) }, hours: { $exists: true } })
      .sort({ day: -1 }).limit(MAX_DAYS)
      .project<ActiveDay & { userId: unknown }>({ userId: 1, day: 1, hours: 1 }).toArray(),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ billingStatus: "settled", createdAt: { $gte: since } })
      .sort({ createdAt: -1 }).limit(MAX_CALLS)
      .project<Pick<LiveSession, "createdAt">>({ createdAt: 1 }).toArray(),
  ]);
  const clock = clockOf(timeZone);
  const members = new Map<string, { days: number; there: number[] }>();
  for (const { userId, day, hours } of rows) {
    const id = String(userId);
    const member = members.get(id) ?? { days: 0, there: new Array<number>(24).fill(0) };
    member.days++;
    const start = Date.parse(`${day}T00:00:00Z`);
    for (const hour of new Set(hours!.map((hour) => clock(start + hour * 3_600_000)))) member.there[hour]!++;
    members.set(id, member);
  }
  const paidCalls = new Array<number>(24).fill(0);
  for (const { createdAt } of calls) paidCalls[clock(createdAt.getTime())]!++;

  const window = powerHourAt(now, powerHours, timeZone);
  const current = window ? clock(window.startsAt.getTime()) : null;
  const length = window ? Math.ceil((window.endsAt.getTime() - window.startsAt.getTime()) / 3_600_000) : 0;
  const during = new Set(Array.from({ length: Math.min(length, 20) }, (_, i) => (current! + i) % 24));
  // Everyone counts the same, however often they come.
  const shares = [...members.values()].filter(({ days }) => days >= MIN_OWN_DAYS).map(({ days, there }) => {
    const own = there.map((count) => count / days);
    if (current === null) return own;
    // Power Hour itself draws people. Without it the hour would be about like the ones around it.
    const around = (own[(current + 23) % 24]! + own[(current + during.size) % 24]!) / 2;
    return own.map((share, hour) => (during.has(hour) ? around : share));
  });
  const average = DAY_HOURS.map((hour) =>
    shares.reduce((sum, own) => sum + own[hour]!, 0) / (shares.length || 1));
  const busiest = shares.length ? average.indexOf(Math.max(...average)) : null;
  const days = new Set(rows.map(({ day }) => day)).size;
  return {
    timeZone, members: shares.length, current, busiest,
    hours: DAY_HOURS.map((hour) => ({ hour, share: average[hour]!, paidCalls: paidCalls[hour]! })),
    advice: shares.length < MIN_MEMBERS || days < MIN_DAYS || busiest === null ? "waiting"
      : current === null || clearlyBusier(shares, busiest, current) ? "move" : "good",
  };
}

/** By enough to be worth it, and by far more than chance, as the best of 24 always looks good. */
function clearlyBusier(shares: number[][], best: number, current: number): boolean {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const gains = shares.map((own) => own[best]! - own[current]!);
  const gain = mean(gains);
  const error = Math.sqrt(mean(gains.map((value) => (value - gain) ** 2)) / (gains.length - 1));
  return mean(shares.map((own) => own[best]!)) >= WORTH * mean(shares.map((own) => own[current]!)) && gain > 3.5 * error;
}
