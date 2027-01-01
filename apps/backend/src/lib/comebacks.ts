import type { Db, ObjectId } from "mongodb";
import { env } from "../config/env";
import { logger } from "../config/logger";
import type { Conversation } from "../types/chat";
import { COLLECTIONS } from "../types/database";
import type { Like, Match } from "../types/matching";
import type { Profile } from "../types/profile";
import { DAY_MS, dayOf } from "./activity";
import { discoveryParty, meetsDealbreakers } from "./dealbreakers";
import { runEvery } from "./jobs";
import { powerHourAt, type PowerHour } from "./power-hour";
import { PushService, type PushNotification } from "./push-service";
import { clearlyLower } from "./ranking-model";
import { SafetyService } from "./safety-service";
import type { ActiveDay } from "./reminder-timing";

/**
 * Comebacks: one notification for someone who stays away longer than they
 * usually do, and only if something waits for them: a message, a match or a like.
 *
 * What is usual is learned from the days each member was here. While there are
 * few of those, it leans on how long everyone else stays away. Nobody gets a
 * second one before they have been back. One member in ten gets none, to see
 * whether it helps.
 */

export type Reason = "message" | "match" | "like";

export interface Comeback {
  /** The member and when they were last here, so once per absence */
  _id: string;
  userId: ObjectId;
  reason: Reason;
  arm: "used" | "control";
  daysAway: number;
  sentAt: Date;
}

interface ArmResult {
  total: number;
  /** Here again within three days */
  back: number;
  /** Switched off this kind of notification since */
  off: number;
}

export interface ComebackModel {
  _id: "comebacks";
  trainedAt: Date;
  members: number;
  /** The share of all absences that are over after 1, 2, 3... days. Null with too few members. */
  everyone: number[] | null;
  arms: Record<Comeback["arm"], ArmResult>;
  /** Fewer came back with it, or more switched notifications off */
  stopped: boolean;
}

export const COMEBACK_TTL_SECONDS = 60 * 24 * 60 * 60;
const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
/** Nobody is missed before this many days, nor after that many. */
const SOONEST = 3;
const LATEST = 21;
/** Longer than this share of their absences is unusual. */
const USUALLY = 0.9;
/** How many absences of their own weigh as much as everyone's together */
const LEAN = 5;
const LOOK_BACK = 56;
const MIN_MEMBERS = 100;
const MAX_MEMBERS = 5_000;
const WITHIN = 3;
/** The clock on the phone: the first and last hour for it, and the one without a habit */
const FROM = 9;
const UNTIL = 21;
const WITHOUT_HABIT = 18;
const MAX_COMEBACKS = 50_000;
const BATCH = 500;
const AT_ONCE = 50;
const CHECK_EVERY = 30 * MINUTE_MS;
const TRAIN_EVERY = 6 * HOUR_MS;

/** Used until enough members were here: most are back within four days. */
const AT_FIRST = Array.from({ length: LATEST }, (_, i) => 1 - 0.56 ** (i + 1));

/** How many days passed between one visit and the next. */
export function absences(days: string[]): number[] {
  const sorted = [...new Set(days)].sort().map((day) => Date.parse(`${day}T00:00:00Z`) / DAY_MS);
  return sorted.slice(1).map((day, i) => day - sorted[i]!);
}

/** After how many days away someone is missed. */
export function missedAfter(own: number[], everyone: number[] = AT_FIRST): number {
  for (let days = SOONEST - 1; days < LATEST; days++) {
    const over = own.filter((gap) => gap <= days).length + LEAN * everyone[days - 1]!;
    if (over / (own.length + LEAN) >= USUALLY) return days + 1;
  }
  return LATEST;
}

/** The hour (UTC) at which someone is here most often, among those allowed. */
export function usualHour(days: ActiveDay[], utcOffset: number, taken: Set<number>): number | null {
  const there = new Array<number>(24).fill(0);
  for (const { hours } of days) for (const hour of new Set(hours)) there[hour]!++;
  const local = (hour: number) => Math.floor((((hour * 60 + utcOffset) % 1440) + 1440) % 1440 / 60);
  const allowed = there.map((_, hour) => hour)
    .filter((hour) => local(hour) >= FROM && local(hour) < UNTIL && !taken.has(hour));
  // With equal hours, or none, the one closest to early evening.
  return allowed.sort((a, b) => there[b]! - there[a]!
    || Math.abs(local(a) - WITHOUT_HABIT) - Math.abs(local(b) - WITHOUT_HABIT))[0] ?? null;
}

export function invitation(reason: Reason, count: number): PushNotification {
  const many = count > 1;
  return {
    message: {
      kind: "messages" as const, route: "/matches", title: many ? `${count} messages are waiting for you` : "A message is waiting for you",
      body: "Open Delta to read and answer.",
    },
    match: {
      kind: "matches" as const, route: "/matches", title: many ? `You have ${count} new matches` : "You have a new match",
      body: "Say hello while you're both here.",
    },
    like: {
      kind: "matches" as const, route: "/discover", title: many ? `${count} people like you` : "Someone likes you",
      body: "If you like them too, it's a match.",
    },
  }[reason];
}

/** The same member is always in the same group. */
const inControl = (userId: ObjectId) => parseInt(String(userId).slice(-4), 16) % 10 === 7;

/** What is waiting for someone. Nothing from people who are gone, blocked, or may be scammers,
 * and no likes that Discovery would not show them. */
async function waitingFor(
  db: Db, userId: ObjectId, lastHere: Date, wants: (reason: Reason) => boolean, now: Date,
): Promise<{ reason: Reason; count: number } | null> {
  const [chats, matches, likes, blocks] = await Promise.all([
    wants("message") ? db.collection<Conversation>(COLLECTIONS.CONVERSATIONS)
      .find({ participants: userId, status: "active", [`unreadCounts.${userId}`]: { $gt: 0 } }).limit(50).toArray() : [],
    wants("match") ? db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ participants: userId, status: "active", matchedAt: { $gt: lastHere } }).limit(50).toArray() : [],
    wants("like") ? db.collection<Like>(COLLECTIONS.LIKES)
      .find({ toUserId: userId, status: "active", createdAt: { $gt: lastHere } }).limit(50).toArray() : [],
    db.collection(COLLECTIONS.BLOCKS)
      .find({ $or: [{ blockerUserId: userId }, { blockedUserId: userId }] }).toArray(),
  ]);
  const other = (participants: ObjectId[]) => participants.find((id) => !id.equals(userId))!;
  const found = [
    ...chats.map((chat) => ({ reason: "message" as const, from: other(chat.participants), count: chat.unreadCounts[String(userId)] ?? 0 })),
    ...matches.map((match) => ({ reason: "match" as const, from: other(match.participants), count: 1 })),
    ...likes.map((like) => ({ reason: "like" as const, from: like.fromUserId, count: 1 })),
  ].filter(({ from }) => from);
  if (!found.length) return null;

  const people = { $in: found.map(({ from }) => from) };
  const [users, profiles, suspects, own, apart] = await Promise.all([
    db.collection(COLLECTIONS.USERS).find({ _id: people, status: "active" }).project({ _id: 1 }).toArray(),
    // A like from someone who left themselves leads nowhere.
    db.collection<Profile>(COLLECTIONS.PROFILES)
      .find({ userId: people, visibility: "active", lastActiveAt: { $gte: new Date(now.getTime() - 14 * DAY_MS) } })
      .toArray(),
    db.collection(COLLECTIONS.SCAM_RISKS).find({ userId: people, open: true }).project({ userId: 1 }).toArray(),
    likes.length ? db.collection<Profile>(COLLECTIONS.PROFILES).findOne({ userId }) : null,
    likes.length ? new SafetyService(db).pairingExclusions(userId) : [],
  ]);
  const active = new Set(users.map((user) => String(user._id)));
  const party = own && discoveryParty(own, now);
  const here = new Set(profiles.filter((profile) => party && meetsDealbreakers(party, discoveryParty(profile, now)))
    .map((profile) => String(profile.userId)));
  for (const id of apart) here.delete(String(id));
  const not = new Set([
    ...suspects.map((risk) => String(risk.userId)),
    ...blocks.flatMap((block) => [String(block.blockerUserId), String(block.blockedUserId)]),
  ]);
  const good = found.filter(({ reason, from }) =>
    active.has(String(from)) && !not.has(String(from)) && (reason !== "like" || here.has(String(from))));
  for (const reason of ["message", "match", "like"] as const) {
    const count = good.filter((item) => item.reason === reason).reduce((sum, item) => sum + item.count, 0);
    if (count) return { reason, count };
  }
  return null;
}

const wanted = (push: PushService, user: Record<string, any>) => (reason: Reason) =>
  push.wants(user, reason === "message" ? "messages" : "matches")
  && (reason !== "like" || user.preferences?.notifications?.likes !== false);

/** Hours of the day at which Power Hour already sends something, or is on. */
function powerHourHours(hour: PowerHour | null): number[] {
  if (!hour) return [];
  const hours: number[] = [new Date(hour.startsAt.getTime() - 3 * HOUR_MS).getUTCHours()];
  for (let at = hour.startsAt.getTime() - 10 * MINUTE_MS; at < hour.endsAt.getTime(); at += 10 * MINUTE_MS) {
    hours.push(new Date(at).getUTCHours());
  }
  return hours;
}

/** Writes to those who are missed, if this is their hour. Returns how many. */
export async function sendComebacks(
  db: Db, push = new PushService(db), now = new Date(),
  hour = powerHourAt(now, env.POWER_HOUR, env.POWER_HOUR_TIMEZONE),
): Promise<number> {
  if (!push.enabled) return 0;
  const model = await currentComebacks(db);
  if (model?.stopped) return 0;
  const busy = powerHourHours(hour);
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  let sent = 0;
  let last: ObjectId | undefined;
  while (true) {
    const profiles = await db.collection<Profile>(COLLECTIONS.PROFILES)
      .find({ ...(last ? { _id: { $gt: last } } : {}), lastActiveAt: { $gte: ago(LATEST + 1), $lte: ago(SOONEST) } })
      .project<{ _id: ObjectId; userId: ObjectId; lastActiveAt: Date }>({ userId: 1, lastActiveAt: 1 })
      .sort({ _id: 1 }).limit(BATCH).toArray();
    if (!profiles.length) break;
    last = profiles.at(-1)!._id;
    const key = (profile: { userId: ObjectId; lastActiveAt: Date }) => `${profile.userId}:${profile.lastActiveAt.toISOString()}`;
    const members = { $in: profiles.map((profile) => profile.userId) };
    const [done, users, devices, days, plans] = await Promise.all([
      db.collection<Comeback>(COLLECTIONS.COMEBACKS).find({ _id: { $in: profiles.map(key) } }).toArray(),
      db.collection(COLLECTIONS.USERS).find({ _id: members, status: "active" }).project({ preferences: 1 }).toArray(),
      db.collection(COLLECTIONS.DEVICES).find({ userId: members, utcOffset: { $exists: true } }).sort({ updatedAt: -1 }).toArray(),
      db.collection(COLLECTIONS.DAILY_ACTIVITY).find({ userId: members, day: { $gte: dayOf(ago(LOOK_BACK)) } })
        .project<ActiveDay & { userId: ObjectId }>({ userId: 1, day: 1, hours: 1 }).toArray(),
      // Not in the same hour as their Power Hour reminder
      db.collection(COLLECTIONS.REMINDER_PLANS).find({ userId: members, sendAt: { $gte: ago(3) } }).toArray(),
    ]);
    const already = new Set(done.map((row) => row._id));
    const userOf = new Map(users.map((user) => [String(user._id), user]));
    const offsetOf = new Map<string, number>();
    for (const device of devices) {
      if (!offsetOf.has(String(device.userId))) offsetOf.set(String(device.userId), device.utcOffset);
    }
    const daysOf = new Map<string, ActiveDay[]>();
    for (const day of days) {
      const list = daysOf.get(String(day.userId));
      if (list) list.push(day);
      else daysOf.set(String(day.userId), [day]);
    }
    const takenBy = new Map<string, number[]>();
    for (const plan of plans) {
      const id = String(plan.userId);
      takenBy.set(id, [...(takenBy.get(id) ?? []), (plan.sendAt as Date).getUTCHours()]);
    }

    const due = profiles.filter((profile) => {
      const id = String(profile.userId);
      const offset = offsetOf.get(id);
      if (already.has(key(profile)) || !userOf.has(id) || offset === undefined) return false;
      const own = daysOf.get(id) ?? [];
      const away = (now.getTime() - profile.lastActiveAt.getTime()) / DAY_MS;
      return away >= missedAfter(absences(own.map(({ day }) => day)), model?.everyone ?? undefined)
        && usualHour(own, offset, new Set([...busy, ...(takenBy.get(id) ?? [])])) === now.getUTCHours();
    });
    for (let i = 0; i < due.length; i += AT_ONCE) {
      const results = await Promise.allSettled(due.slice(i, i + AT_ONCE).map(async (profile) => {
        const { userId, lastActiveAt } = profile;
        const waiting = await waitingFor(db, userId, lastActiveAt, wanted(push, userOf.get(String(userId))!), now);
        if (!waiting) return 0;
        const arm = inControl(userId) ? "control" : "used";
        // Written down first: better none than two.
        await db.collection<Comeback>(COLLECTIONS.COMEBACKS).insertOne({
          _id: key(profile), userId, reason: waiting.reason, arm,
          daysAway: Math.floor((now.getTime() - lastActiveAt.getTime()) / DAY_MS), sentAt: now,
        });
        return arm === "used" && await push.send(userId, { ...invitation(waiting.reason, waiting.count), tag: "comeback" }) ? 1 : 0;
      }));
      for (const result of results) {
        if (result.status === "fulfilled") sent += result.value;
        else logger.warn({ error: result.reason }, "Could not invite someone back");
      }
    }
  }
  if (sent) logger.info({ sent }, "Members invited back");
  return sent;
}

export const currentComebacks = (db: Db) =>
  db.collection<ComebackModel>(COLLECTIONS.RANKING_MODELS).findOne({ _id: "comebacks" });

/** Learns how long members stay away, and whether the invitations help. */
export async function trainComebacks(db: Db, now = new Date(), random = Math.random): Promise<ComebackModel> {
  const since = new Date(now.getTime() - LOOK_BACK * DAY_MS);
  const profiles = await db.collection(COLLECTIONS.PROFILES).find({ lastActiveAt: { $gte: since } })
    .project<{ userId: ObjectId }>({ userId: 1 }).limit(20 * MAX_MEMBERS).toArray();
  // A random part says as much as everyone.
  const part = Math.min(1, MAX_MEMBERS / (profiles.length || 1));
  const members = profiles.filter(() => part === 1 || random() < part).map((profile) => profile.userId);
  const sum = new Array<number>(LATEST).fill(0);
  let counted = 0;
  for (let i = 0; i < members.length; i += BATCH) {
    const rows = await db.collection(COLLECTIONS.DAILY_ACTIVITY)
      .find({ userId: { $in: members.slice(i, i + BATCH) }, day: { $gte: dayOf(since) } })
      .project<{ userId: ObjectId; day: string }>({ userId: 1, day: 1 }).toArray();
    const daysOf = new Map<string, string[]>();
    for (const { userId, day } of rows) {
      const list = daysOf.get(String(userId));
      if (list) list.push(day);
      else daysOf.set(String(userId), [day]);
    }
    for (const days of daysOf.values()) {
      const gaps = absences(days);
      if (!gaps.length) continue;
      counted++;
      // Everyone counts the same, however often they come.
      for (let d = 0; d < LATEST; d++) sum[d]! += gaps.filter((gap) => gap <= d + 1).length / gaps.length;
    }
  }

  const arms = await results(db, now);
  const rate = (arm: ArmResult, count: number) => ({ of: arm.total, count });
  const { used, control } = arms;
  const model = {
    trainedAt: now, members: counted,
    everyone: counted >= MIN_MEMBERS ? sum.map((value) => value / counted) : null,
    arms,
    stopped: clearlyLower(rate(used, used.back), rate(control, control.back))
      || clearlyLower(rate(control, control.off), rate(used, used.off)),
  };
  await db.collection<ComebackModel>(COLLECTIONS.RANKING_MODELS)
    .updateOne({ _id: "comebacks" }, { $set: model }, { upsert: true });
  logger[model.stopped ? "warn" : "info"]({ members: counted, arms, stopped: model.stopped }, "Comebacks trained");
  return { _id: "comebacks", ...model };
}

async function results(db: Db, now: Date): Promise<ComebackModel["arms"]> {
  const empty = (): ArmResult => ({ total: 0, back: 0, off: 0 });
  const arms = { used: empty(), control: empty() };
  const rows = await db.collection<Comeback>(COLLECTIONS.COMEBACKS)
    .find({ sentAt: {
      $gte: new Date(now.getTime() - COMEBACK_TTL_SECONDS * 1000),
      $lte: new Date(now.getTime() - (WITHIN + 1) * DAY_MS),
    } })
    .sort({ sentAt: -1 }).limit(MAX_COMEBACKS).toArray();
  // The latest of each member, or a few would decide.
  const latest = new Map<string, Comeback>();
  for (const row of rows) if (!latest.has(String(row.userId))) latest.set(String(row.userId), row);
  const members = [...latest.values()];
  for (let i = 0; i < members.length; i += BATCH) {
    const batch = members.slice(i, i + BATCH);
    const ids = { $in: batch.map((row) => row.userId) };
    const times = batch.map((row) => row.sentAt.getTime());
    const [days, users] = await Promise.all([
      db.collection(COLLECTIONS.DAILY_ACTIVITY).find({
        userId: ids,
        day: { $gte: dayOf(new Date(Math.min(...times))), $lte: dayOf(new Date(Math.max(...times) + WITHIN * DAY_MS)) },
      }).project<{ userId: ObjectId; day: string }>({ userId: 1, day: 1 }).toArray(),
      db.collection(COLLECTIONS.USERS).find({ _id: ids }).project({ preferences: 1 }).toArray(),
    ]);
    const here = new Set(days.map((row) => `${row.userId}:${row.day}`));
    const notificationsOf = new Map(users.map((user) => [String(user._id), user.preferences?.notifications]));
    for (const { userId, reason, arm, sentAt } of batch) {
      arms[arm].total++;
      // They were away for days, so being here on the same day is also coming back.
      if (Array.from({ length: WITHIN + 1 }, (_, d) => dayOf(new Date(sentAt.getTime() + d * DAY_MS)))
        .some((day) => here.has(`${userId}:${day}`))) arms[arm].back++;
      const settings = notificationsOf.get(String(userId));
      if (settings?.push === false || settings?.[reason === "message" ? "messages" : "matches"] === false) arms[arm].off++;
    }
  }
  return arms;
}

export function startComebacks(db: Db): () => void {
  const stop = [
    runEvery(db, "comebacks-training", TRAIN_EVERY, () => trainComebacks(db)),
    runEvery(db, "comebacks", CHECK_EVERY, () => sendComebacks(db)),
  ];
  return () => stop.forEach((end) => end());
}
