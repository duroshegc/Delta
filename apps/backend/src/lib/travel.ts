import { ObjectId, type Db } from "mongodb";
import { z } from "zod";
import { COLLECTIONS } from "../types/database";
import type { Profile } from "../types/profile";
import type { Wallet, WalletTransaction } from "../types/wallet";
import { ConflictError, NotFoundError } from "../utils/errors";
import { planOf } from "./plans";
import { WalletService } from "./wallet-service";

export const TRAVEL_COST = 20;
const WEEK = 7 * 86_400_000;
export const travelRequest = z.object({
  destination: z.object({
    city: z.string().trim().min(1).max(100),
    country: z.string().regex(/^[A-Z]{2}$/),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).nullable(),
  agreedCost: z.number().int().nonnegative(),
  requestId: z.string().min(8).max(100),
});

export function trip(profile: Pick<Profile, "travelUntil" | "destination">, now = new Date()) {
  return profile.travelUntil && profile.travelUntil > now ? profile.destination : undefined;
}

export async function setTravel(db: Db, userId: ObjectId, request: z.infer<typeof travelRequest>, now = new Date()) {
  const profiles = db.collection<Profile>(COLLECTIONS.PROFILES);
  const ledger = db.collection<WalletTransaction>(COLLECTIONS.WALLET_TRANSACTIONS);
  const key = `travel:${userId}:${request.requestId}`;
  const place = request.destination;
  if (place && request.agreedCost) await new WalletService(db).ensureWallet(userId);

  // Changing or pausing a destination never resets the original expiry.
  // Commit the debit, receipt and entitlement together, even under retries.
  await db.client.withSession((session) => session.withTransaction(async () => {
    const profile = await profiles.findOne({ userId }, { session });
    if (!profile) throw new NotFoundError("Profile");
    if (await ledger.findOne({ idempotencyKey: key }, { session })) return;
    if (!place) {
      await profiles.updateOne({ userId }, { $unset: { destination: "" } }, { session });
      return;
    }
    let travelUntil = profile.travelUntil;
    let travelIncluded = profile.travelIncluded === true;
    if (!travelUntil || travelUntil <= now) {
      travelIncluded = planOf(profile, now)?.travel === true;
      if (travelIncluded) travelUntil = profile.plan!.until;
    }
    if (!travelUntil || travelUntil <= now) {
      travelIncluded = false;
      if (request.agreedCost !== TRAVEL_COST) throw new ConflictError("Confirm the Travel Mode price first.");
      const wallet = await db.collection<Wallet>(COLLECTIONS.WALLETS).findOneAndUpdate(
        { userId, balance: { $gte: TRAVEL_COST } },
        { $inc: { balance: -TRAVEL_COST, lifetimeSpent: TRAVEL_COST }, $set: { updatedAt: now } },
        { session, returnDocument: "after" },
      );
      if (!wallet) throw new ConflictError("You need 20 delts for Travel Mode.");
      await ledger.insertOne({
        _id: new ObjectId(), userId, type: "travel", status: "completed", amount: -TRAVEL_COST,
        balanceAfter: wallet.balance, idempotencyKey: key, createdAt: now, updatedAt: now,
      }, { session });
      travelUntil = new Date(now.getTime() + WEEK);
    }
    await profiles.updateOne({ userId }, { $set: {
      travelUntil,
      travelIncluded,
      destination: {
        city: place.city, country: place.country,
        location: { type: "Point", coordinates: [place.longitude, place.latitude].map(
          (n) => Math.round(n * 100) / 100,
        ) as [number, number] },
      },
    } }, { session });
  }));
}
