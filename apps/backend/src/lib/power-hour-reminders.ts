/**
 * Tells people about Power Hour on their phones: a few hours before, ten minutes
 * before, and when it starts. Only the last one makes a sound, and each replaces
 * the one before it, so there is never more than one on a phone. Members with a
 * habit get the first at the hour they usually come; see reminder-timing.ts.
 *
 * Phones do not show these while the app is open. The app has its own alert.
 */

import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import { currentPowerHour } from "./live-match-service";
import type { PowerHour } from "./power-hour";
import { PushService, type PushNotification } from "./push-service";
import { EARLIEST, planReminders, timingResult, type ReminderPlan } from "./reminder-timing";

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
const PLAN_LATE = 20 * MINUTE;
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

/** True for one server, once. */
async function claimStage(db: Db, _id: string, now: Date): Promise<boolean> {
  try {
    const before = await db
      .collection<{ _id: string; createdAt: Date }>(COLLECTIONS.POWER_HOUR_REMINDERS)
      .findOneAndUpdate(
        { _id },
        { $setOnInsert: { createdAt: now } },
        { upsert: true, returnDocument: "before" },
      );
    return !before;
  } catch (error: any) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/** Phones that may be reminded at this moment, a batch at a time. */
async function* reachable(
  db: Db, push: PushService, hour: PowerHour, now: Date, at: Date, only: object = {},
) {
  let last: ObjectId | undefined;
  while (true) {
    const devices = await db
      .collection(COLLECTIONS.DEVICES)
      .find({
        ...only,
        ...(last ? { _id: { $gt: last } } : {}),
        updatedAt: { $gte: new Date(now.getTime() - DORMANT) },
        // Apps from before Power Hour do not send it.
        utcOffset: { $exists: true },
      })
      .sort({ _id: 1 })
      .limit(BATCH)
      .toArray();
    if (!devices.length) return;
    last = devices.at(-1)!._id;

    const awake = devices.filter(
      ({ utcOffset }) => !atNight(at, utcOffset) && !atNight(hour.startsAt, utcOffset),
    );
    const users = await db
      .collection(COLLECTIONS.USERS)
      .find({ _id: { $in: awake.map((device) => device.userId) }, status: "active" })
      .project({ preferences: 1 })
      .toArray();
    const wanted = new Set(
      users.filter((user) => push.wants(user, "powerHour")).map((user) => String(user._id)),
    );
    yield awake.filter((device) => wanted.has(String(device.userId)));
  }
}

async function deliverAll(
  push: PushService, devices: Record<string, any>[], stage: Stage, hour: PowerHour, now: Date,
): Promise<number> {
  let sent = 0;
  for (let i = 0; i < devices.length; i += AT_ONCE) {
    const results = await Promise.allSettled(
      devices.slice(i, i + AT_ONCE).map((device) =>
        push.deliver(device, reminder(stage, hour, now, device.utcOffset)),
      ),
    );
    sent += results.filter((result) => result.status === "fulfilled" && result.value).length;
  }
  return sent;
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
  if (!(await claimStage(db, `${hour.startsAt.toISOString()}:${stage}`, now))) return 0;

  let sent = 0;
  for await (const devices of reachable(db, push, hour, now, now)) {
    // Members with a habit get the early one at their own time.
    const planned = new Set(stage !== "early" ? [] : (await db
      .collection<ReminderPlan>(COLLECTIONS.REMINDER_PLANS)
      .find({ _id: { $in: devices.map((device) => planId(hour, device.userId)) } })
      .toArray()).map((plan) => String(plan.userId)));
    sent += await deliverAll(push, devices.filter((device) => !planned.has(String(device.userId))), stage, hour, now);
  }
  logger.info({ stage, sent }, "Power Hour reminders sent");
  return sent;
}

const planId = (hour: PowerHour, userId: ObjectId) => `${hour.startsAt.toISOString()}:${userId}`;

/** Once per Power Hour, half a day ahead: decides who gets the early reminder at their own time. */
export async function planEarlyReminders(
  db: Db,
  push = new PushService(db),
  hour = currentPowerHour(),
  now = new Date(),
): Promise<number> {
  if (!push.enabled || !hour) return 0;
  const ahead = hour.startsAt.getTime() - now.getTime();
  const usual = REMINDERS[0].before;
  // Not close to the usual time, so that nobody is reminded twice.
  if (ahead > EARLIEST * 60 * MINUTE || ahead < usual + 10 * MINUTE) return 0;
  if (!(await claimStage(db, `${hour.startsAt.toISOString()}:plan`, now))) return 0;
  if ((await timingResult(db, now)).stopped) return 0;

  let planned = 0;
  const seen = new Set<string>();
  // Only those who would get it at the usual time too.
  const usualTime = new Date(hour.startsAt.getTime() - usual);
  for await (const devices of reachable(db, push, hour, now, usualTime)) {
    const members = devices.filter(({ userId }) => !seen.has(String(userId)) && seen.add(String(userId)));
    planned += await planReminders(db, hour, members.map(({ userId, utcOffset }) => ({
      userId: userId as ObjectId,
      allowed: (lead: number) => {
        const at = hour.startsAt.getTime() - lead * 60 * MINUTE;
        return at > now.getTime() && !atNight(new Date(at), utcOffset);
      },
    })));
  }
  logger.info({ planned }, "Power Hour reminders planned");
  return planned;
}

/** Sends the early reminder to those whose own time has come. */
export async function sendPlannedReminders(
  db: Db,
  push = new PushService(db),
  hour = currentPowerHour(),
  now = new Date(),
): Promise<number> {
  if (!push.enabled || !hour) return 0;
  const plans = db.collection<ReminderPlan>(COLLECTIONS.REMINDER_PLANS);
  const due = await plans
    .find({
      startsAt: hour.startsAt,
      sendAt: { $lte: now, $gt: new Date(now.getTime() - PLAN_LATE) },
      sentAt: { $exists: false },
    })
    .limit(BATCH)
    .toArray();
  let sent = 0;
  for (let i = 0; i < due.length; i += AT_ONCE) {
    const mine = await Promise.all(due.slice(i, i + AT_ONCE).map((plan) =>
      plans.findOneAndUpdate({ _id: plan._id, sentAt: { $exists: false } }, { $set: { sentAt: now } })));
    const userIds = mine.flatMap((plan) => plan?.userId ?? []);
    if (!userIds.length) continue;
    // They may have switched it off since it was planned.
    for await (const devices of reachable(db, push, hour, now, now, { userId: { $in: userIds } })) {
      sent += await deliverAll(push, devices, "early", hour, now);
    }
  }
  if (sent) logger.info({ sent }, "Planned Power Hour reminders sent");
  return sent;
}

export function startPowerHourReminders(db: Db): () => void {
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      await planEarlyReminders(db);
      await sendPlannedReminders(db);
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
