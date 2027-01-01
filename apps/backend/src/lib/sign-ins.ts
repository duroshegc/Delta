/**
 * The internet address someone signed up or in from, for the police and NCMEC when
 * a member did something serious. It goes after 90 days, or with the last report
 * about the member that is not settled. Only shown on critical reports.
 */

import { isIP } from "node:net";
import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { SignIn } from "../types/safety";

/** Nobody is kept out because this failed. */
export async function rememberSignIn(db: Db, userId: ObjectId, ip?: string, at = new Date()): Promise<void> {
  if (!ip || !isIP(ip)) return;
  try {
    await db.collection(COLLECTIONS.SIGN_INS).insertOne({ userId, ip, at });
  } catch (error) {
    logger.warn({ error, userId: String(userId) }, "Could not remember a sign-in");
  }
}

/** The newest first */
export async function signInsOf(db: Db, userId: ObjectId): Promise<Array<{ ip: string; at: Date }>> {
  const all = await db.collection<SignIn>(COLLECTIONS.SIGN_INS).find({ userId }).sort({ at: -1 }).toArray();
  return all.map(({ ip, at }) => ({ ip, at }));
}
