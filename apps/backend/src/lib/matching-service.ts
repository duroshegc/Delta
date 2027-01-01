import { liveMatchEvents } from "./live-match-events";
import { dropPlans } from "./drop-plans";
import { spend } from "./discovery-perks";
import { WalletService } from "./wallet-service";
/**
 * Matching Service
 * Business logic for likes, mutual matches, and match lists
 */

import { ObjectId, type Collection, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Conversation } from "../types/chat";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type {
  Like,
  LikeType,
  Match,
  MatchListItem,
  MatchesFeed,
} from "../types/matching";
import {
  AuthorizationError,
  ConflictError,
  LikeLimitError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";
import { ChatService, moderateMessageText } from "./chat-service";
import { getLikeAllowance, type LikeAllowance } from "./like-allowance";
import { recordDecision } from "./ranking-model";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";
import { discoveryParty, meetsDealbreakers } from "./dealbreakers";
import { asksForMoney, asksToLeave } from "./scam-signs";

export interface SendLikeResult {
  like: {
    id: string;
    type: LikeType;
    targetUserId: string;
    createdAt: Date;
  };
  matched: boolean;
  match?: MatchListItem;
  /** What is left for today, after this one. */
  likes: LikeAllowance;
}

export class MatchingService {
  private likesCollection: Collection<Like>;
  private matchesCollection: Collection<Match>;
  private profilesCollection: Collection<Profile>;
  private mediaCollection: Collection<Media>;

  constructor(private db: Db) {
    this.likesCollection = db.collection<Like>(COLLECTIONS.LIKES);
    this.matchesCollection = db.collection<Match>(COLLECTIONS.MATCHES);
    this.profilesCollection = db.collection<Profile>(COLLECTIONS.PROFILES);
    this.mediaCollection = db.collection<Media>(COLLECTIONS.MEDIA);
  }

  async sendLike(
    fromUserId: ObjectId,
    toUserId: ObjectId,
    type: LikeType,
    now = new Date(),
    agreedCost?: number,
    comment?: Like["comment"],
  ): Promise<SendLikeResult> {
    if (fromUserId.equals(toUserId)) {
      throw new ValidationError("You cannot like your own profile");
    }

    const [fromProfile, targetProfile] = await Promise.all([
      this.profilesCollection.findOne({ userId: fromUserId }),
      this.profilesCollection.findOne({
        userId: toUserId,
        visibility: "active",
      }),
    ]);

    if (!fromProfile) {
      throw new ValidationError("Please complete your profile before liking");
    }

    if (!targetProfile) {
      throw new NotFoundError("Profile");
    }
    const safety = new SafetyService(this.db);
    // The deck may be older than a report or someone's dealbreakers. Say no more than for a hidden profile.
    if (await safety.areKeptApart(fromUserId, toUserId)
      || !meetsDealbreakers(discoveryParty(fromProfile, now), discoveryParty(targetProfile, now))) {
      throw new NotFoundError("Profile");
    }
    await safety.assertCanMatch(fromUserId, toUserId);

    const existingMatch = await this.matchesCollection.findOne({
      participantKey: buildParticipantKey(fromUserId, toUserId),
      status: "active",
    });

    if (existingMatch) {
      throw new ConflictError("You are already matched with this user");
    }

    const existingLike = await this.likesCollection.findOne({
      fromUserId,
      toUserId,
      status: "active",
    });

    if (existingLike) {
      throw new ConflictError("You have already liked this profile");
    }

    if (comment) await this.assertCanComment(fromUserId, toUserId, comment);

    if (type === "super_like") {
      if (agreedCost !== 3) throw new ConflictError("Confirm 3 delts for a Super Like.");
      await new WalletService(this.db).ensureWallet(fromUserId);
    }
    // Serialize concurrent swipes, including the final like of the day.
    const { likeResult, likes } = await this.db.client.withSession(session => session.withTransaction(async () => {
      const profile = await this.profilesCollection.findOneAndUpdate({ userId: fromUserId },
        { $inc: { swipeCount: 1 } }, { session, returnDocument: "after" });
      if (!profile) throw new NotFoundError("Profile");
      const { used, ...before } = await getLikeAllowance(this.likesCollection, fromUserId, profile, now, session);
      if (!before.left) throw new LikeLimitError(before);
      const like: Like = { _id: new ObjectId(), fromUserId, toUserId, type,
        status: "active", ...(comment ? { comment } : {}), createdAt: now, updatedAt: now };
      const likeResult = await this.likesCollection.insertOne(like, { session });
      if (type === "super_like") await spend(this.db, session, fromUserId, type, `super:${like._id}`, now);
      return { likeResult, likes: { ...before, left: before.left - 1 } };
    }));

    await recordDecision(this.db, fromUserId, toUserId, true, now);

    const reverseLike = await this.likesCollection.findOne({
      fromUserId: toUserId,
      toUserId: fromUserId,
      status: "active",
    });

    let matched = false;
    let matchItem: MatchListItem | undefined;

    if (reverseLike) {
      const match = await this.createMutualMatch(
        fromUserId,
        toUserId,
        [likeResult.insertedId, reverseLike._id],
        now,
      );
      const chat = new ChatService(this.db);
      await chat.deliverComments(await chat.ensureConversationForMatch(match), now);

      matched = true;
      matchItem = await this.matchToListItem(match, fromUserId);
      liveMatchEvents.publishMatch(toUserId);
      // The one who just liked sees it on the screen.
      new PushService(this.db).notify(toUserId, {
        kind: "matches",
        title: "It's a match",
        body: `You and ${fromProfile.displayName} like each other`,
        route: "/matches",
      });

      logger.info(
        {
          matchId: match._id.toString(),
          participants: match.participants.map((id) => id.toString()),
        },
        "Mutual match created",
      );
    }

    return {
      like: {
        id: likeResult.insertedId.toString(),
        type,
        targetUserId: toUserId.toString(),
        createdAt: now,
      },
      matched,
      match: matchItem,
      likes,
    };
  }

  /**
   * Two people who added each other after a call. Also brings back a match one
   * of them had ended: both have just asked for it.
   */
  async matchAfterCall(userA: ObjectId, userB: ObjectId): Promise<Match> {
    const now = new Date();
    let match = await this.createMutualMatch(userA, userB, [], now);
    if (match.status !== "active") {
      match = (await this.matchesCollection.findOneAndUpdate(
        { _id: match._id },
        {
          $set: { status: "active", matchedAt: now, updatedAt: now },
          $unset: { unmatchedAt: "", unmatchedBy: "", feedback: "", messageTimes: "", messageAuthors: "", writers: "", lastMessageAt: "" },
        },
        { returnDocument: "after" },
      ))!;
    }
    const chat = new ChatService(this.db);
    const conversation = await chat.ensureConversationForMatch(match);
    if (conversation.status !== "active") {
      await this.db
        .collection<Conversation>(COLLECTIONS.CONVERSATIONS)
        .updateOne({ _id: conversation._id }, { $set: { status: "active", updatedAt: now } });
    }
    await chat.deliverComments(conversation, now);
    return match;
  }

  /** Stricter than a chat: the other person has not agreed to hear from them yet. */
  private async assertCanComment(from: ObjectId, to: ObjectId, { photoId, text }: NonNullable<Like["comment"]>) {
    await new SafetyService(this.db).assertCanMessage(from);
    const photo = await this.mediaCollection.findOne({
      _id: photoId, userId: to, mediaType: "profile_image", moderationStatus: "approved",
    });
    if (!photo) throw new NotFoundError("Photo");
    if (moderateMessageText(text).status !== "approved" || asksToLeave(text) || asksForMoney(text)) {
      throw new ValidationError(
        "This comment cannot be sent. Leave out contact details, money and anything sexual or hurtful.",
      );
    }
  }

  async listMatches(
    userId: ObjectId,
    limit: number,
    cursor?: string,
  ): Promise<MatchesFeed> {
    const query: any = {
      participants: userId,
      status: "active",
    };

    if (cursor) {
      if (!ObjectId.isValid(cursor)) {
        throw new ValidationError("Invalid cursor");
      }
      query._id = { $lt: new ObjectId(cursor) };
    }

    const matches = await this.matchesCollection
      .find(query)
      .sort({ matchedAt: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();

    const hasMore = matches.length > limit;
    const page = hasMore ? matches.slice(0, limit) : matches;
    const items = await Promise.all(
      page.map((match) => this.matchToListItem(match, userId)),
    );

    return {
      matches: items,
      cursor:
        hasMore && page.length > 0
          ? page[page.length - 1]!._id.toString()
          : undefined,
      hasMore,
    };
  }

  async unmatch(
    userId: ObjectId,
    matchId: ObjectId,
  ): Promise<{ id: string; status: "unmatched"; unmatchedAt: Date }> {
    const match = await this.matchesCollection.findOne({ _id: matchId });

    if (!match) {
      throw new NotFoundError("Match");
    }

    if (!match.participants.some((participant) => participant.equals(userId))) {
      throw new AuthorizationError("You can only unmatch your own matches");
    }

    if (match.status === "unmatched") {
      throw new ConflictError("Match is already unmatched");
    }

    const unmatchedAt = new Date();
    await this.matchesCollection.updateOne(
      { _id: matchId },
      {
        $set: {
          status: "unmatched",
          unmatchedAt,
          unmatchedBy: userId,
          updatedAt: unmatchedAt,
        },
      },
    );
    await this.db
      .collection<Conversation>(COLLECTIONS.CONVERSATIONS)
      .updateOne(
        { matchId },
        { $set: { status: "closed", updatedAt: unmatchedAt } },
      );
    await dropPlans(this.db, match.participants[0]!, match.participants[1]!);

    return {
      id: matchId.toString(),
      status: "unmatched",
      unmatchedAt,
    };
  }

  private async createMutualMatch(
    userA: ObjectId,
    userB: ObjectId,
    likeIds: ObjectId[],
    now: Date,
  ): Promise<Match> {
    const participantKey = buildParticipantKey(userA, userB);
    const participants = [userA, userB].sort((a, b) =>
      a.toString().localeCompare(b.toString()),
    );

    const upsert = () => this.matchesCollection.findOneAndUpdate(
      { participantKey },
      {
        $setOnInsert: {
          participants,
          participantKey,
          likeIds,
          status: "active",
          matchedAt: now,
          createdAt: now,
        },
        $set: {
          updatedAt: now,
        },
      },
      {
        upsert: true,
        returnDocument: "after",
      },
    );
    // Both people can get here at once; the slower insert then finds the match.
    const result = await upsert().catch((error) => {
      if (error?.code === 11000) return upsert();
      throw error;
    });

    if (!result) {
      throw new ConflictError("Unable to create match");
    }

    return result;
  }

  private async matchToListItem(
    match: Match,
    viewerUserId: ObjectId,
  ): Promise<MatchListItem> {
    const otherUserId = match.participants.find(
      (participant) => !participant.equals(viewerUserId),
    );

    const otherUser = otherUserId
      ? await this.getProfileSummary(otherUserId)
      : null;

    return {
      id: match._id.toString(),
      matchedAt: match.matchedAt,
      lastMessageAt: match.lastMessageAt,
      status: match.status,
      otherUser,
    };
  }

  private async getProfileSummary(userId: ObjectId) {
    const profile = await this.profilesCollection.findOne({ userId });

    if (!profile) {
      return null;
    }

    const media = await this.mediaCollection
      .find({
        userId,
        mediaType: { $in: ["profile_image", "profile_video"] },
        moderationStatus: "approved",
      })
      .sort({ createdAt: 1 })
      .toArray();

    return {
      userId: userId.toString(),
      displayName: profile.displayName,
      age: profile.age,
      gender: profile.gender,
      intent: profile.intent,
      bio: profile.bio,
      city: profile.city,
      country: profile.country,
      interests: profile.interests,
      verificationStatus: profile.verificationStatus,
      media: media.map((item, index) => ({
        id: item._id.toString(),
        url: item.url,
        type: item.mediaType as "profile_image" | "profile_video",
        order: index,
      })),
    };
  }
}

export function buildParticipantKey(userA: ObjectId, userB: ObjectId): string {
  return [userA.toString(), userB.toString()].sort().join(":");
}

// Made with Bob
