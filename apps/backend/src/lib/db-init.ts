import { CARD_TTL_SECONDS } from "./ranking-model";
import { OFFER_TTL_SECONDS } from "./chat-starters";
import { PLAN_TTL_SECONDS } from "./reminder-timing";
import { PICK_TTL_SECONDS } from "./daily-picks";
import { TURN_TTL_SECONDS } from "./your-turn";
import { COMEBACK_TTL_SECONDS } from "./comebacks";
import { KnownPeopleService } from "./known-people";
import { Db } from "mongodb";
import type { IndexSpecification } from "mongodb";
import { logger } from "../config";
import { COLLECTIONS } from "../types/database";
import { PASS_TTL_SECONDS } from "../types/matching";

/**
 * Initialize MongoDB collections and indexes
 * Based on Section 9.1 of Delta Developer Documentation
 */
export async function initializeDatabase(db: Db): Promise<void> {
  logger.info("Initializing database collections and indexes...");

  try {
    // Users Collection
    await ensureCollection(db, COLLECTIONS.USERS);
    await createIndexes(db, COLLECTIONS.USERS, [
      { key: { email: 1 }, unique: true, sparse: true },
      { key: { phone: 1 }, unique: true, sparse: true },
      { key: { status: 1 } },
      { key: { createdAt: 1 } },
    ]);

    // Sessions Collection (for Better-auth)
    await ensureCollection(db, COLLECTIONS.SESSIONS);
    await createIndexes(db, COLLECTIONS.SESSIONS, [
      { key: { token: 1 }, unique: true },
      { key: { userId: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 }, // TTL index
    ]);

    // Verification Tokens Collection (for Better-auth)
    await ensureCollection(db, COLLECTIONS.VERIFICATION_TOKENS);
    await createIndexes(db, COLLECTIONS.VERIFICATION_TOKENS, [
      { key: { identifier: 1, token: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 }, // TTL index
    ]);

    // Profiles Collection
    await ensureCollection(db, COLLECTIONS.PROFILES);
    await createIndexes(db, COLLECTIONS.PROFILES, [
      { key: { userId: 1 }, unique: true },
      { key: { location: "2dsphere" } }, // Geospatial index
      { key: { "destination.location": "2dsphere" } },
      { key: { intent: 1 } },
      { key: { interests: 1 } },
      { key: { visibility: 1 } },
      { key: { visibility: 1, lastActiveAt: -1 } },
      { key: { "plan.until": 1 }, sparse: true },
      { key: { lastActiveAt: 1 } },
      { key: { updatedAt: 1 } },
      { key: { country: 1, visibility: 1 } },
    ]);

    // Media Collection
    await ensureCollection(db, COLLECTIONS.MEDIA);
    await createIndexes(db, COLLECTIONS.MEDIA, [
      { key: { userId: 1 } },
      { key: { mediaType: 1 } },
      { key: { moderationStatus: 1 } },
      { key: { fileId: 1 }, unique: true },
      { key: { createdAt: 1 } },
      { key: { userId: 1, mediaType: 1, moderationStatus: 1 } },
      { key: { fingerprintBands: 1 } },
    ]);

    // Likes Collection
    await ensureCollection(db, COLLECTIONS.LIKES);
    await createIndexes(db, COLLECTIONS.LIKES, [
      { key: { toUserId: 1, status: 1, createdAt: -1 } },
      { key: { fromUserId: 1, toUserId: 1 }, unique: true },
      { key: { toUserId: 1 } },
      { key: { fromUserId: 1, status: 1 } },
      { key: { fromUserId: 1, createdAt: 1 } },
      { key: { createdAt: 1 } },
    ]);

    // Passes Collection: people come round again after a while
    await ensureCollection(db, COLLECTIONS.PASSES);
    await createIndexes(db, COLLECTIONS.PASSES, [
      { key: { fromUserId: 1, passedAt: -1 } },
      { key: { fromUserId: 1, toUserId: 1 }, unique: true },
      { key: { passedAt: 1 }, expireAfterSeconds: PASS_TTL_SECONDS },
    ]);

    // Matches Collection
    await ensureCollection(db, COLLECTIONS.MATCHES);
    await createIndexes(db, COLLECTIONS.MATCHES, [
      { key: { participants: 1 } },
      { key: { participantKey: 1 }, unique: true, sparse: true },
      { key: { status: 1 } },
      { key: { participants: 1, status: 1, matchedAt: -1 } },
      { key: { participants: 1, matchedAt: -1 } },
      { key: { lastMessageAt: 1 } },
      { key: { status: 1, lastMessageAt: -1 } },
      { key: { matchedAt: 1 } },
    ]);

    // Conversations Collection
    await ensureCollection(db, COLLECTIONS.CONVERSATIONS);
    await createIndexes(db, COLLECTIONS.CONVERSATIONS, [
      { key: { matchId: 1 }, unique: true },
      { key: { participants: 1 } },
      { key: { participants: 1, status: 1, lastMessageAt: -1 } },
      { key: { updatedAt: 1 } },
    ]);

    // Messages Collection
    await ensureCollection(db, COLLECTIONS.MESSAGES);
    // MongoDB rejects every insert into a collection with an index over two
    // array fields, so remove the one earlier versions created.
    await db
      .collection(COLLECTIONS.MESSAGES)
      .dropIndex("recipientIds_1_readBy_1")
      .catch(() => undefined);
    await createIndexes(db, COLLECTIONS.MESSAGES, [
      { key: { conversationId: 1, createdAt: 1 } },
      { key: { conversationId: 1, _id: -1 } },
      { key: { senderId: 1 } },
      { key: { senderId: 1, createdAt: -1 } },
      { key: { createdAt: 1 } }, // Looking for scams
      { key: { deletedAt: 1 }, sparse: true },
      { key: { conversationId: 1, recipientIds: 1 } },
      { key: { moderationStatus: 1 } },
    ]);

    // Wallets Collection
    await ensureCollection(db, COLLECTIONS.WALLETS);
    await createIndexes(db, COLLECTIONS.WALLETS, [
      { key: { userId: 1 }, unique: true },
      { key: { nextAllowanceAt: 1 } }, // The weekly free delts
    ]);

    // Wallet Transactions Collection
    await ensureCollection(db, COLLECTIONS.WALLET_TRANSACTIONS);
    await createIndexes(db, COLLECTIONS.WALLET_TRANSACTIONS, [
      { key: { type: 1, status: 1, createdAt: -1 } },
      { key: { userId: 1, createdAt: 1 } },
      { key: { idempotencyKey: 1 }, unique: true },
      { key: { providerReference: 1 }, unique: true, sparse: true },
      { key: { referenceId: 1 } },
      { key: { type: 1 } },
      { key: { status: 1 } },
      { key: { userId: 1, status: 1 } },
    ]);

    // Delta Plus and Pro
    await ensureCollection(db, COLLECTIONS.SUBSCRIPTIONS);
    await createIndexes(db, COLLECTIONS.SUBSCRIPTIONS, [
      { key: { userId: 1 } },
      { key: { nextCheckAt: 1 }, sparse: true },
    ]);
    await ensureCollection(db, COLLECTIONS.SUBSCRIPTION_PAYMENTS);
    await createIndexes(db, COLLECTIONS.SUBSCRIPTION_PAYMENTS, [
      { key: { subscriptionId: 1 } },
      { key: { paidAt: 1 } },
    ]);
    await ensureCollection(db, COLLECTIONS.STORE_REFUNDS);

    // Token Reservations Collection
    await ensureCollection(db, COLLECTIONS.TOKEN_RESERVATIONS);
    await createIndexes(db, COLLECTIONS.TOKEN_RESERVATIONS, [
      { key: { userId: 1 } },
      { key: { idempotencyKey: 1 }, unique: true },
      { key: { sessionId: 1 } },
      { key: { status: 1 } },
      { key: { userId: 1, status: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 86400 },
    ]);

    // Live Match Tickets Collection
    await ensureCollection(db, COLLECTIONS.LIVE_MATCH_TICKETS);
    await createIndexes(db, COLLECTIONS.LIVE_MATCH_TICKETS, [
      { key: { userId: 1 } },
      { key: { userId: 1, status: 1 } },
      { key: { status: 1 } },
      { key: { to: 1, status: 1, expiresAt: 1 } },
      { key: { sessionId: 1 } },
      { key: { createdAt: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 86400 },
    ]);

    // People who are ready to talk. Each entry goes when its period ends
    await ensureCollection(db, COLLECTIONS.LIVE_AVAILABILITY);
    await createIndexes(db, COLLECTIONS.LIVE_AVAILABILITY, [
      { key: { userId: 1 }, unique: true },
      { key: { lastSeenAt: -1 } },
      { key: { until: 1 }, expireAfterSeconds: 0 },
    ]);

    // Invitations to a call, and the times people agreed on. Gone 30 days after they end
    await ensureCollection(db, COLLECTIONS.CALL_PLANS);
    await createIndexes(db, COLLECTIONS.CALL_PLANS, [
      { key: { pairKey: 1 }, unique: true, partialFilterExpression: { live: true }, name: "one_plan_per_pair" },
      { key: { participants: 1, live: 1 } },
      { key: { from: 1, createdAt: -1 } },
      { key: { status: 1, at: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 30 * 24 * 60 * 60 },
    ]);

    // Live Sessions Collection
    await ensureCollection(db, COLLECTIONS.LIVE_SESSIONS);
    await createIndexes(db, COLLECTIONS.LIVE_SESSIONS, [
      { key: { participants: 1, mode: 1, status: 1, endedAt: -1 } },
      { key: { createdAt: -1, status: 1 } },
      { key: { participants: 1 } },
      { key: { status: 1 } },
      { key: { billingStatus: 1 } },
      { key: { region: 1 } },
      { key: { interest: 1 } },
      { key: { startedAt: 1 } },
      { key: { status: 1, endedAt: -1 } },
      { key: { sessionId: 1 }, unique: true },
    ]);

    // Live Session Events Collection
    await ensureCollection(db, COLLECTIONS.LIVE_SESSION_EVENTS);
    await createIndexes(db, COLLECTIONS.LIVE_SESSION_EVENTS, [
      { key: { sessionId: 1, createdAt: 1 } },
      { key: { type: 1 } },
    ]);

    // What someone was asked to do in their verification video
    await ensureCollection(db, COLLECTIONS.VERIFICATION_CHALLENGES);
    await createIndexes(db, COLLECTIONS.VERIFICATION_CHALLENGES, [
      { key: { userId: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 86400 },
    ]);

    // Reports Collection
    await ensureCollection(db, COLLECTIONS.REPORTS);
    await createIndexes(db, COLLECTIONS.REPORTS, [
      { key: { reportedUserId: 1 } },
      { key: { reporterUserId: 1 } },
      { key: { severity: 1 } },
      { key: { status: 1 } },
      { key: { createdAt: 1 } },
      { key: { status: 1, severity: 1 } },
      { key: { "context.conversationId": 1 }, sparse: true },
      { key: { evidenceMediaIds: 1 } },
    ]);

    // What reports are about, after the member deleted it
    await ensureCollection(db, COLLECTIONS.KEPT_MEDIA);
    await createIndexes(db, COLLECTIONS.KEPT_MEDIA, [{ key: { userId: 1 } }]);
    await ensureCollection(db, COLLECTIONS.KEPT_ACCOUNTS);

    // Not by a TTL index, as the pictures have to go too
    await ensureCollection(db, COLLECTIONS.CALL_CHECKS);
    await createIndexes(db, COLLECTIONS.CALL_CHECKS, [
      { key: { sessionId: 1, userId: 1 }, unique: true }, { key: { status: 1, createdAt: 1 } }, { key: { userId: 1 } },
    ]);

    // Not by a TTL index, as those of reported members stay longer
    // Members who hide from people they know, scrambled
    await ensureCollection(db, COLLECTIONS.KNOWN_PEOPLE);
    await createIndexes(db, COLLECTIONS.KNOWN_PEOPLE, [
      { key: { userId: 1 }, unique: true }, { key: { members: 1 } }, { key: { contacts: 1 } }, { key: { byHand: 1 } },
    ]);
    await ensureCollection(db, COLLECTIONS.MEMBER_CONTACTS);
    await createIndexes(db, COLLECTIONS.MEMBER_CONTACTS, [{ key: { userId: 1, kind: 1 }, unique: true }, { key: { hash: 1 } }]);
    await new KnownPeopleService(db).addMissingEmails();

    await ensureCollection(db, COLLECTIONS.SIGN_INS);
    await createIndexes(db, COLLECTIONS.SIGN_INS, [{ key: { userId: 1, at: -1 } }, { key: { at: 1 } }]);

    // Blocks Collection
    await ensureCollection(db, COLLECTIONS.BLOCKS);
    await createIndexes(db, COLLECTIONS.BLOCKS, [
      { key: { blockerUserId: 1, blockedUserId: 1 }, unique: true },
      { key: { blockerUserId: 1 } },
      { key: { blockedUserId: 1 } },
      { key: { createdAt: 1 } },
    ]);

    // Moderation Cases Collection
    await ensureCollection(db, COLLECTIONS.MODERATION_CASES);
    await createIndexes(db, COLLECTIONS.MODERATION_CASES, [
      { key: { status: 1 } },
      { key: { severity: 1 } },
      { key: { assignedTo: 1 } },
      { key: { createdAt: 1 } },
      { key: { targetUserId: 1 } },
    ]);

    // Trust Scores Collection
    await ensureCollection(db, COLLECTIONS.TRUST_SCORES);
    await createIndexes(db, COLLECTIONS.TRUST_SCORES, [
      { key: { userId: 1 }, unique: true },
      { key: { score: 1 } },
      { key: { riskLevel: 1 } },
    ]);

    await ensureCollection(db, COLLECTIONS.SCAM_RISKS);
    await createIndexes(db, COLLECTIONS.SCAM_RISKS, [
      { key: { userId: 1 }, unique: true },
      { key: { open: 1, score: -1 } },
    ]);
    await ensureCollection(db, COLLECTIONS.JOBS);

    // Audit Logs Collection
    await ensureCollection(db, COLLECTIONS.AUDIT_LOGS);
    await createIndexes(db, COLLECTIONS.AUDIT_LOGS, [
      { key: { actorId: 1 } },
      { key: { targetUserId: 1 } },
      { key: { action: 1 } },
      { key: { createdAt: 1 } },
    ]);

    // Analytics Events Collection
    await ensureCollection(db, COLLECTIONS.ANALYTICS_EVENTS);
    await createIndexes(db, COLLECTIONS.ANALYTICS_EVENTS, [
      { key: { eventName: 1 } },
      { key: { userId: 1 } },
      { key: { sessionId: 1 } },
      { key: { createdAt: 1 } },
      { key: { eventName: 1, createdAt: 1 } },
    ]);

    // Dashboard Metrics Collection
    await ensureCollection(db, COLLECTIONS.DASHBOARD_METRICS);
    await createIndexes(db, COLLECTIONS.DASHBOARD_METRICS, [
      { key: { metricDate: 1 } },
      { key: { metricName: 1 } },
      { key: { metricDate: 1, metricName: 1 } },
      { key: { dimensions: 1 } },
    ]);

    await ensureCollection(db, COLLECTIONS.WAITLIST);
    await createIndexes(db, COLLECTIONS.WAITLIST, [
      { key: { email: 1 }, unique: true },
      { key: { createdAt: 1 } },
    ]);

    // The website's blog
    await ensureCollection(db, COLLECTIONS.POSTS);
    await createIndexes(db, COLLECTIONS.POSTS, [
      { key: { slug: 1 }, unique: true },
      { key: { status: 1, publishedAt: -1 } },
    ]);

    // Phones that get push notifications
    await ensureCollection(db, COLLECTIONS.DEVICES);
    await createIndexes(db, COLLECTIONS.DEVICES, [
      { key: { token: 1 }, unique: true },
      { key: { userId: 1, updatedAt: -1 } },
      { key: { voipToken: 1 }, sparse: true },
    ]);

    // Which accounts share a phone, for a year after it was last used
    await ensureCollection(db, COLLECTIONS.MEMBER_PHONES);
    await createIndexes(db, COLLECTIONS.MEMBER_PHONES, [
      { key: { userId: 1, phoneId: 1 }, unique: true },
      { key: { lastSeenAt: 1 }, expireAfterSeconds: 365 * 24 * 60 * 60 },
    ]);

    // Cards shown in discovery and what became of them, to learn the ranking from
    await ensureCollection(db, COLLECTIONS.SHOWN_CARDS);
    await createIndexes(db, COLLECTIONS.SHOWN_CARDS, [
      { key: { viewer: 1, candidate: 1 }, unique: true },
      { key: { candidate: 1 } },
      { key: { decidedAt: -1 } },
      { key: { viewedAt: -1, position: 1 } },
      { key: { viewer: 1, shownAt: -1 } },
      { key: { shownAt: 1 }, expireAfterSeconds: CARD_TTL_SECONDS },
    ]);
    await ensureCollection(db, COLLECTIONS.RANKING_MODELS);

    // Suggested first messages, and whether they were sent and answered
    await ensureCollection(db, COLLECTIONS.CHAT_STARTERS);
    await createIndexes(db, COLLECTIONS.CHAT_STARTERS, [
      { key: { conversationId: 1, viewer: 1 }, unique: true },
      { key: { viewer: 1 } },
      { key: { other: 1 } },
      { key: { shownAt: 1 }, expireAfterSeconds: OFFER_TTL_SECONDS },
    ]);

    // Which quiet chats were brought back
    await ensureCollection(db, COLLECTIONS.CHAT_TURNS);
    await createIndexes(db, COLLECTIONS.CHAT_TURNS, [
      { key: { viewer: 1, messageId: 1 }, unique: true },
      { key: { conversationId: 1 } },
      { key: { other: 1 } },
      { key: { shownAt: 1 }, expireAfterSeconds: TURN_TTL_SECONDS },
    ]);

    // Which Power Hour reminders went out
    await ensureCollection(db, COLLECTIONS.POWER_HOUR_REMINDERS);
    await createIndexes(db, COLLECTIONS.POWER_HOUR_REMINDERS, [
      { key: { createdAt: 1 }, expireAfterSeconds: 7 * 24 * 60 * 60 },
    ]);

    // When to remind members with a habit of it
    await ensureCollection(db, COLLECTIONS.REMINDER_PLANS);
    await createIndexes(db, COLLECTIONS.REMINDER_PLANS, [
      { key: { sendAt: 1 } },
      { key: { userId: 1 } },
      { key: { startsAt: 1 }, expireAfterSeconds: PLAN_TTL_SECONDS },
    ]);

    // Who was invited back after a while away
    await ensureCollection(db, COLLECTIONS.COMEBACKS);
    await createIndexes(db, COLLECTIONS.COMEBACKS, [
      { key: { userId: 1 } },
      { key: { sentAt: 1 }, expireAfterSeconds: COMEBACK_TTL_SECONDS },
    ]);

    // Who was picked for whom
    await ensureCollection(db, COLLECTIONS.DAILY_PICKS);
    await createIndexes(db, COLLECTIONS.DAILY_PICKS, [
      { key: { member: 1, createdAt: -1 } },
      { key: { other: 1 } },
      { key: { createdAt: 1 }, expireAfterSeconds: PICK_TTL_SECONDS },
    ]);

    // One entry per member per day, for active users and retention
    await ensureCollection(db, COLLECTIONS.DAILY_ACTIVITY);
    await createIndexes(db, COLLECTIONS.DAILY_ACTIVITY, [
      { key: { day: 1, userId: 1 }, unique: true },
      { key: { userId: 1, day: 1 } },
      { key: { createdAt: 1 }, expireAfterSeconds: 100 * 24 * 60 * 60 },
    ]);

    await ensureCollection(db, COLLECTIONS.STAFF_NOTES);
    await createIndexes(db, COLLECTIONS.STAFF_NOTES, [{ key: { userId: 1, createdAt: -1 } }]);

    await ensureCollection(db, COLLECTIONS.APPEALS);
    await createIndexes(db, COLLECTIONS.APPEALS, [
      { key: { userId: 1, status: 1 } },
      { key: { status: 1, createdAt: 1 } },
    ]);

    logger.info("Database initialization complete");
  } catch (error) {
    logger.error({ error }, "Failed to initialize database");
    throw error;
  }
}

async function ensureCollection(db: Db, collectionName: string): Promise<void> {
  const collections = await db
    .listCollections({ name: collectionName })
    .toArray();

  if (collections.length === 0) {
    await db.createCollection(collectionName);
    logger.info(`Created collection: ${collectionName}`);
  } else {
    logger.debug(`Collection already exists: ${collectionName}`);
  }
}

interface IndexOptions {
  key: IndexSpecification;
  unique?: boolean;
  sparse?: boolean;
  expireAfterSeconds?: number;
  partialFilterExpression?: object;
  name?: string;
}

async function createIndexes(
  db: Db,
  collectionName: string,
  indexes: IndexOptions[],
): Promise<void> {
  const collection = db.collection(collectionName);

  for (const indexSpec of indexes) {
    try {
      const { key, ...options } = indexSpec;
      await collection.createIndex(key, options);
      logger.debug(
        `Created index on ${collectionName}: ${JSON.stringify(key)}`,
      );
    } catch (error: any) {
      // Ignore duplicate index errors
      if (error.code !== 85 && error.code !== 86) {
        logger.warn(
          { error, collection: collectionName, index: indexSpec.key },
          "Failed to create index",
        );
      }
    }
  }
}

// Made with Bob
