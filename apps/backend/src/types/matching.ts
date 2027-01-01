import type { ObjectId } from "mongodb";
import type { Gender, DatingIntent } from "./database";

/**
 * Likes and matches domain types.
 */

export type LikeType = "like" | "super_like";
export type LikeStatus = "active" | "withdrawn";
export type MatchStatus = "active" | "unmatched";

/** Someone passed on; hidden from discovery until it expires */
export interface Pass {
  fromUserId: ObjectId;
  toUserId: ObjectId;
  passedAt: Date;
}

/** How long a pass hides someone: 30 days */
export const PASS_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface Like {
  _id: ObjectId;
  fromUserId: ObjectId;
  toUserId: ObjectId;
  type: LikeType;
  status: LikeStatus;
  /** What they wrote about a photo of the other. Becomes a message, and leaves here, once they match. */
  comment?: { photoId: ObjectId; text: string };
  createdAt: Date;
  updatedAt: Date;
}

export interface Match {
  _id: ObjectId;
  participants: ObjectId[];
  participantKey: string;
  likeIds: ObjectId[];
  status: MatchStatus;
  matchedAt: Date;
  unmatchedAt?: Date;
  unmatchedBy?: ObjectId;
  lastMessageAt?: Date;
  /** Approved chat messages only. */
  messageAuthors?: ObjectId[];
  /** First approved message per author per UTC date in the first week. */
  messageTimes?: Record<string, Date>;
  feedback?: Record<string, { enjoyed: boolean; at: Date }>;
  /** Activity for abuse detection. Older rows include missed calls. */
  writers?: ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

export interface MatchProfileSummary {
  userId: string;
  displayName: string;
  age: number;
  gender: Gender;
  intent: DatingIntent;
  bio?: string;
  city?: string;
  country: string;
  interests: string[];
  verificationStatus: string;
  media: {
    id: string;
    url: string;
    type: "profile_image" | "profile_video";
    order: number;
  }[];
}

export interface MatchListItem {
  id: string;
  matchedAt: Date;
  lastMessageAt?: Date;
  status: MatchStatus;
  otherUser: MatchProfileSummary | null;
}

export interface MatchesFeed {
  matches: MatchListItem[];
  cursor?: string;
  hasMore: boolean;
}

// Made with Bob
