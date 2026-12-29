/**
 * Tells people about Power Hour on their phones: a few hours before, ten minutes
 * before, and when it starts. Only the last one makes a sound, and each replaces
 * the one before it, so there is never more than one on a phone.
 *
 * Phones do not show these while the app is open. The app has its own alert.
 */

import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { currentPowerHour } from "./live-match-service";
import type { PowerHour } from "./power-hour";
import { PushService, type PushNotification } from "./push-service";

const MINUTE = 60_000;
/** Kept in step with power_hour_alert.dart */
export const REMINDERS = [
  { stage: "early", before: 180 * MINUTE },
  { stage: "soon", before: 10 * MINUTE },
  { stage: "start", before: 0 },
] as const;
type Stage = (typeof REMINDERS)[number]["stage"];

/** After a restart: better not at all than this late. */
const LATE = 3 * MINUTE;
const CHECK_EVERY = 20_000;
/** Phones where nobody opened the app for this long are left alone. */
const DORMANT = 14 * 24 * 60 * MINUTE;
/** No reminders between these hours on the phone's own clock. */
const NIGHT_FROM = 22;
const NIGHT_UNTIL = 9;
const BATCH = 500;
const AT_ONCE = 50;

export function dueReminder(hour: PowerHour | null, now: Date): Stage | null {
  if (!hour) return null;
  const due = REMINDERS.find(({ before }) => {
    const late = now.getTime() - (hour.startsAt.getTime() - before);
    return late >= 0 && late < LATE;
  });
  return due?.stage ?? null;
}

const localTime = (date: Date, utcOffset: number) => new Date(date.getTime() + utcOffset * MINUTE);

function atNight(date: Date, utcOffset: number): boolean {
  const hour = localTime(date, utcOffset).getUTCHours();
  return hour >= NIGHT_FROM || hour < NIGHT_UNTIL;
}

export function reminder(stage: Stage, hour: PowerHour, now: Date, utcOffset: number): PushNotification {
  const clock = (date: Date) =>
    localTime(date, utcOffset).toLocaleTimeString("en-US", {
      hour: "numeric", minute: "2-digit", timeZone: "UTC",
    });
  const [from, until] = [clock(hour.startsAt), clock(hour.endsAt)];
  const minutes = Math.max(1, Math.round((hour.startsAt.getTime() - now.getTime()) / MINUTE));
  const text = {
    early: [`Power Hour is at ${from}`, `Every call is free until ${until}. No delts needed.`],
    soon: [
      `Power Hour starts in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`,
      `Every call is free from ${from} to ${until}.`,
    ],
    start: ["Power Hour is on", `Every call is free until ${until}. No delts needed.`],
  }[stage] as [string, string];
  // Gone once the next one is due, or the hour is over.
  const next = {
    early: hour.startsAt.getTime() - 10 * MINUTE,
    soon: hour.startsAt.getTime(),
    start: hour.endsAt.getTime(),
  }[stage];
  return {
    kind: "powerHour",
    title: text[0],
    body: text[1],
    route: "/live",
    ttlSeconds: Math.max(1, Math.floor((next - now.getTime()) / 1000)),
    tag: "power-hour",
    silent: stage !== "start",
  };
}

/** Sends what is due. Safe on several servers: one of them claims each reminder. */
export async function sendPowerHourReminders(
  db: Db,
  push = new PushService(db),
  hour = currentPowerHour(),
  now = new Date(),
): Promise<number> {
  const stage = push.enabled ? dueReminder(hour, now) : null;
  if (!hour || !stage) return 0;

  const _id = `${hour.startsAt.toISOString()}:${stage}`;
  try {
    const before = await db
      .collection<{ _id: string; createdAt: Date }>(COLLECTIONS.POWER_HOUR_REMINDERS)
      .findOneAndUpdate(
        { _id },
        { $setOnInsert: { createdAt: now } },
        { upsert: true, returnDocument: "before" },
      );
    if (before) return 0;
  } catch (error: any) {
    if (error?.code === 11000) return 0;
    throw error;
  }

  let sent = 0;
  let last: ObjectId | undefined;
  while (true) {
    const devices = await db
      .collection(COLLECTIONS.DEVICES)
      .find({
        ...(last ? { _id: { $gt: last } } : {}),
        updatedAt: { $gte: new Date(now.getTime() - DORMANT) },
        // Apps from before Power Hour do not send it.
        utcOffset: { $exists: true },
      })
      .sort({ _id: 1 })
      .limit(BATCH)
      .toArray();
    if (!devices.length) break;
    last = devices.at(-1)!._id;

    const awake = devices.filter(
      ({ utcOffset }) => !atNight(now, utcOffset) && !atNight(hour.startsAt, utcOffset),
    );
    const users = await db
      .collection(COLLECTIONS.USERS)
      .find({ _id: { $in: awake.map((device) => device.userId) }, status: "active" })
      .project({ preferences: 1 })
      .toArray();
    const wanted = new Set(
      users.filter((user) => push.wants(user, "powerHour")).map((user) => String(user._id)),
    );
    const to = awake.filter((device) => wanted.has(String(device.userId)));
    for (let i = 0; i < to.length; i += AT_ONCE) {
      const results = await Promise.allSettled(
        to.slice(i, i + AT_ONCE).map((device) =>
          push.deliver(device, reminder(stage, hour, now, device.utcOffset)),
        ),
      );
      sent += results.filter((result) => result.status === "fulfilled" && result.value).length;
    }
  }
  logger.info({ stage, sent }, "Power Hour reminders sent");
  return sent;
}

export function startPowerHourReminders(db: Db): () => void {
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      await sendPowerHourReminders(db);
    } catch (error) {
      logger.warn({ error }, "Could not send Power Hour reminders");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(check, CHECK_EVERY);
  void check();
  return () => clearInterval(timer);
}
