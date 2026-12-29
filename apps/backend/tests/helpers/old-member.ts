import { ObjectId } from "mongodb";
import { COLLECTIONS } from "../../src/types/database.ts";
import type { InMemoryDb } from "./in-memory-db.ts";

/** Someone whose reports count, unless they joined less than a week ago. */
export async function addOldMember(db: InMemoryDb, days = 30): Promise<ObjectId> {
  const _id = new ObjectId();
  await db.collection(COLLECTIONS.USERS).insertOne({
    _id, status: "active", createdAt: new Date(Date.now() - days * 86_400_000),
  });
  return _id;
}
