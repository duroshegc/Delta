/** One-time recovery of conversation evidence after separating calls from
 * messages. Safe to repeat while chat is active. Never read message bodies. */
import type { AnyBulkWriteOperation } from "mongodb";
import { connectDatabase, disconnectDatabase } from "../config/database";
import { DAY_MS, dayOf } from "../lib/activity";
import type { Message } from "../types/chat";
import { COLLECTIONS } from "../types/database";
import type { Match } from "../types/matching";

async function backfill() {
  const db = await connectDatabase(true);
  const matches = db.collection<Match>(COLLECTIONS.MATCHES);
  const now = new Date();
  const messages = db.collection<Message>(COLLECTIONS.MESSAGES).find({
    createdAt: { $gte: new Date(+now - 60 * DAY_MS), $lte: now },
    type: { $in: ["text", "media", "mixed"] }, moderationStatus: "approved",
    aboutPhotoId: { $exists: false }, deletedAt: { $exists: false },
  }).sort({ createdAt: 1 }).project<Pick<Message, "senderId" | "matchId" | "createdAt">>({
    _id: 0, senderId: 1, matchId: 1, createdAt: 1,
  });
  let changed = 0;
  const batch: AnyBulkWriteOperation<Match>[] = [];
  async function flush() {
    if (!batch.length) return;
    changed += (await matches.bulkWrite(batch, { ordered: false })).modifiedCount;
    batch.length = 0;
  }
  for await (const { senderId, matchId, createdAt } of messages) {
    if (!senderId || !matchId) continue;
    const filter = { _id: matchId, participants: senderId, status: "active" as const };
    // Ignore any previous incarnation of a reopened match.
    batch.push({ updateOne: {
      filter: { ...filter, matchedAt: { $lte: createdAt } },
      update: { $addToSet: { messageAuthors: senderId } },
    } }, { updateOne: {
      filter: { ...filter, matchedAt: { $gt: new Date(+createdAt - 7 * DAY_MS), $lte: createdAt } },
      update: { $min: { [`messageTimes.${senderId}_${dayOf(createdAt)}`]: createdAt } },
    } });
    if (batch.length >= 500) await flush();
  }
  await flush();
  console.log("Conversation evidence updates", changed);
}

try {
  await backfill();
} finally {
  await disconnectDatabase();
}
