import { ObjectId } from "mongodb";
import { InMemoryDb } from "./in-memory-db.ts";
import { COLLECTIONS } from "../../src/types/database.ts";
import { WalletService } from "../../src/lib/wallet-service.ts";
import type { LiveMatchService } from "../../src/lib/live-match-service.ts";

/** Nobody is shown for calls before the team approved a photo of them. */
export async function approvePhoto(db: InMemoryDb, ...userIds: ObjectId[]) {
  await db.collection(COLLECTIONS.MEDIA).insertMany(userIds.map((userId) => ({
    _id: new ObjectId(), userId, mediaType: "profile_image", moderationStatus: "approved",
    url: `https://photos.test/${userId}`, createdAt: new Date(0),
  })));
}

export const sayHello = (service: LiveMatchService, userId: ObjectId, to: ObjectId, agreedCost?: number) =>
  service.hello({ userId, to, agreedCost, idempotencyKey: String(new ObjectId()) });

/** Both are ready, the first says hello and the second says it back. */
export async function talk(service: LiveMatchService, asks: ObjectId, answers: ObjectId, agreedCost?: number) {
  for (const userId of [asks, answers]) await service.setAvailability(userId, 30);
  const { ticket } = await sayHello(service, asks, answers, agreedCost);
  return service.answerHello(answers, ticket._id);
}

/** Uses up today's free calls. */
export async function useFreeCalls(db: InMemoryDb, userId: ObjectId, count = 5, extra = {}) {
  await db.collection(COLLECTIONS.LIVE_SESSIONS).insertMany(Array.from({ length: count }, () => ({
    _id: new ObjectId(), sessionId: String(new ObjectId()), mode: "hello", status: "completed",
    participants: [userId, new ObjectId()], createdAt: new Date(0), startedAt: new Date(), ...extra,
  })));
}

export async function seedLiveMatchDb() {
  const db = new InMemoryDb();
  const users = {
    alice: new ObjectId(),
    bob: new ObjectId(),
  };
  const walletService = new WalletService(db as any);

  await db.collection(COLLECTIONS.PROFILES).insertMany([
    createProfile(users.alice, "Alice", "serious", ["music", "travel"]),
    createProfile(users.bob, "Bob", "serious", ["music", "food"]),
  ]);

  // Everyone starts with 30 delts.
  for (const userId of Object.values(users)) await walletService.ensureWallet(userId);
  await approvePhoto(db, ...Object.values(users));

  return { db, users };
}

export function createProfile(
  userId: ObjectId,
  displayName: string,
  intent: string,
  interests: string[],
) {
  const now = new Date();
  return {
    _id: new ObjectId(),
    userId,
    displayName,
    dateOfBirth: new Date("1995-01-01"),
    age: 31,
    gender: "female",
    bio: `${displayName} profile`,
    location: { type: "Point", coordinates: [-97.7431, 30.2672] },
    country: "US",
    intent,
    lookingFor: ["female"],
    locationUpdatedAt: now,
    ageRange: { min: 18, max: 40 },
    maxDistance: 50,
    interests,
    prompts: [],
    photos: [],
    videos: [],
    verificationStatus: "verified",
    visibility: "active",
    completionScore: 80,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
  };
}

// Made with Bob
