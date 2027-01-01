/** Which members were here on which day, and at which hours. Active users, retention and reminder times come from this. */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);

let thisHour = "";
const seen = new Set<string>();

/** One write per member per hour (and per server), however much they do. */
export function recordActivity(db: Db, userId: ObjectId, now = new Date()): void {
  const day = dayOf(now);
  const hour = now.getUTCHours();
  if (`${day}T${hour}` !== thisHour) {
    thisHour = `${day}T${hour}`;
    seen.clear();
  }
  const id = userId.toString();
  if (seen.has(id)) return;
  seen.add(id);
  Promise.all([
    db
      .collection(COLLECTIONS.DAILY_ACTIVITY)
      .updateOne({ day, userId }, { $setOnInsert: { createdAt: now }, $addToSet: { hours: hour } }, { upsert: true }),
    db.collection(COLLECTIONS.PROFILES).updateOne({ userId }, { $set: { lastActiveAt: now } }),
  ]).catch((error) => {
    seen.delete(id);
    logger.warn({ error }, "Could not record activity");
  });
}
