import { ObjectId, type Db, type ClientSession } from "mongodb";
import { z } from "zod";
import { COLLECTIONS } from "../types/database";
import type { Profile } from "../types/profile";
import type { Pass } from "../types/matching";
import type { Wallet, WalletTransaction } from "../types/wallet";
import { ConflictError, NotFoundError } from "../utils/errors";
import { WalletService } from "./wallet-service";
import type { Media } from "../types/media";
import { countFirst } from "./best-photo";
import type { ShownCard } from "./ranking-model";
import { likeDay } from "./like-allowance";
import { hasFilters, hasFreeBoost, planOf, seesLikes } from "./plans";

export const PERK_PRICES = { likes: 5, undo: 2, reveal: 10, filters: 10, boost: 15, super_like: 3 };
export const perkRequest = z.object({
  perk: z.enum(["likes", "undo", "reveal", "filters", "boost"]),
  agreedCost: z.number().int(),
  requestId: z.string().min(8).max(100),
});

export async function spend(db: Db, session: ClientSession, userId: ObjectId,
  perk: keyof typeof PERK_PRICES, key: string, now: Date, amount = PERK_PRICES[perk]) {
  const wallet = await db.collection<Wallet>(COLLECTIONS.WALLETS).findOneAndUpdate(
    // Someone who owes delts can still use what costs none.
    { userId, ...(amount ? { balance: { $gte: amount } } : {}) },
    { $inc: { balance: -amount, lifetimeSpent: amount }, $set: { updatedAt: now } },
    { session, returnDocument: "after" },
  );
  if (!wallet) throw new ConflictError(`You need ${amount} delts for this.`);
  await db.collection<WalletTransaction>(COLLECTIONS.WALLET_TRANSACTIONS).insertOne({
    _id: new ObjectId(), userId, type: "perk", status: "completed", amount: -amount,
    balanceAfter: wallet.balance, idempotencyKey: key, metadata: { action: perk },
    createdAt: now, updatedAt: now,
  }, { session });
}

export async function buyPerk(db: Db, userId: ObjectId, request: z.infer<typeof perkRequest>, now = new Date()) {
  const { perk, agreedCost, requestId } = request;
  await new WalletService(db).ensureWallet(userId);
  const profiles = db.collection<Profile>(COLLECTIONS.PROFILES);
  const key = `perk:${userId}:${perk}:${requestId}`;
  return db.client.withSession(session => session.withTransaction(async () => {
    const profile = await profiles.findOne({ userId }, { session });
    if (!profile) throw new NotFoundError("Profile");
    const receipt = await db.collection(COLLECTIONS.WALLET_TRANSACTIONS)
      .findOne({ idempotencyKey: key }, { session });
    if (receipt) return;
    const freeBoost = perk === "boost" && hasFreeBoost(profile, now);
    const included = freeBoost || (perk === "undo" && planOf(profile, now) !== undefined);
    // Older apps ask with the full price. They pay nothing either.
    if (agreedCost !== PERK_PRICES[perk] && !(included && agreedCost === 0)) {
      throw new ConflictError("Confirm the current price first.");
    }
    if ((perk === "reveal" && seesLikes(profile, now)) || (perk === "filters" && hasFilters(profile, now))) return;
    if ((perk === "likes" || perk === "boost") && profile.verificationStatus !== "verified") {
      throw new ConflictError("Verify your profile first. It takes a minute, under Profile.");
    }
    if (perk === "undo") {
      const passes = db.collection<Pass>(COLLECTIONS.PASSES);
      const [last] = await passes.find({ fromUserId: userId,
        passedAt: { $gte: new Date(+now - 30 * 86400000) } }, { session })
        .sort({ passedAt: -1 }).limit(1).toArray();
      if (!last) throw new ConflictError("No recent pass to undo.");
      await passes.deleteOne({ _id: last._id }, { session });
      const card = await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS).findOneAndUpdate(
        { viewer: userId, candidate: last.toUserId },
        { $unset: { decidedAt: "", liked: "" } }, { session, returnDocument: "before" });
      if (card?.decidedAt) await countFirst(db.collection<Media>(COLLECTIONS.MEDIA), card, false, -1, session);
    } else if (perk === "likes") {
      const prior = profile.extraLikesUntil && profile.extraLikesUntil > now ? profile.extraLikes ?? 0 : 0;
      await profiles.updateOne({ userId }, { $set: {
        extraLikes: prior + 10, extraLikesUntil: likeDay(profile, now).end,
      } }, { session });
    } else {
      const field = { boost: "boostUntil", filters: "filtersUntil", reveal: "revealUntil" } as const;
      const expiry = profile[field[perk]];
      if (expiry && expiry > now) return;
      if (perk === "boost" && profile.visibility !== "active") throw new ConflictError("Make your profile visible first.");
      const minutes = { boost: 30, filters: 10080, reveal: 1440 };
      await profiles.updateOne({ userId }, { $set: {
        [field[perk]]: new Date(+now + minutes[perk] * 60000),
        ...(freeBoost ? { freeBoostAt: now } : {}),
      } }, { session });
    }
    await spend(db, session, userId, perk, key, now, included ? 0 : undefined);
  }));
}
