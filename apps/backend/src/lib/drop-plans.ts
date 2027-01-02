import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { CallPlan } from "../types/live-match";
import { liveMatchEvents } from "./live-match-events";

/** Calls two people planned, when they are kept apart or end their match. Nobody is told why. */
export async function dropPlans(db: Db, a: ObjectId, b: ObjectId): Promise<void> {
  await db.collection<CallPlan>(COLLECTIONS.CALL_PLANS).updateMany(
    { participants: { $all: [a, b] }, live: true },
    { $set: { status: "cancelled", updatedAt: new Date() }, $unset: { live: "" } });
  for (const id of [a, b]) liveMatchEvents.publishPlans(id);
}
