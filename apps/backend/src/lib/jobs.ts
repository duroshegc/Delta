import type { Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";

/** One server at a time, and another takes over if that one stops. */
async function claim(db: Db, id: string, every: number, now = new Date()): Promise<boolean> {
  try {
    await db.collection<{ _id: string; claimedAt?: Date }>(COLLECTIONS.JOBS).updateOne(
      {
        _id: id,
        $or: [
          { claimedAt: { $exists: false } },
          { claimedAt: { $lte: new Date(now.getTime() - every + 5_000) } },
        ],
      },
      { $set: { claimedAt: now } },
      { upsert: true },
    );
    return true;
  } catch (error: any) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/** Runs `work` now and then every so many milliseconds, on one server. */
export function runEvery(db: Db, id: string, every: number, work: () => Promise<unknown>): () => void {
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      if (await claim(db, id, every)) await work();
    } catch (error) {
      logger.warn({ error, job: id }, "A background job failed");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(check, every);
  void check();
  return () => clearInterval(timer);
}
