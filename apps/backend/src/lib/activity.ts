/** Which members were here on which day. Active users and retention come from this. */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);

let today = "";
const seen = new Set<string>();

/** One write per member per day (and per server), however much they do. */
export function recordActivity(db: Db, userId: ObjectId, now = new Date()): void {
  const day = dayOf(now);
  if (day !== today) {
    today = day;
    seen.clear();
  }
  const id = userId.toString();
  if (seen.has(id)) return;
  seen.add(id);
  Promise.all([
    db
      .collection(COLLECTIONS.DAILY_ACTIVITY)
      .updateOne({ day, userId }, { $setOnInsert: { createdAt: now } }, { upsert: true }),
    db.collection(COLLECTIONS.PROFILES).updateOne({ userId }, { $set: { lastActiveAt: now } }),
  ]).catch((error) => {
    seen.delete(id);
    logger.warn({ error }, "Could not record activity");
  });
}
