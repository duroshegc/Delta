import type { ObjectId } from "mongodb";
import type { ModerationStatus } from "./database";

/**
 * Chat and conversation domain types.
 */

export type ConversationStatus = "active" | "archived" | "closed";
export type MessageType = "text" | "media" | "mixed" | "call";
/** "missed" covers declined calls too: the caller is not told which it was. */
export type CallOutcome = "ringing" | "active" | "missed" | "ended";
export type MessageDeliveryStatus = "sent" | "delivered" | "read";

export interface Conversation {
  _id: ObjectId;
  matchId: ObjectId;
  participants: ObjectId[];
  status: ConversationStatus;
  lastMessageId?: ObjectId;
  lastMessageAt?: Date;
  lastMessagePreview?: string;
  unreadCounts: Record<string, number>;
  createdAt: Date;
  updatedAt: Date;
}

export interface Message {
  _id: ObjectId;
  conversationId: ObjectId;
  matchId: ObjectId;
  senderId: ObjectId;
  recipientIds: ObjectId[];
  type: MessageType;
  text?: string;
  mediaIds: ObjectId[];
  /** Only on "call" messages. What became of the call is read from the session. */
  callSessionId?: string;
  /** The message this one answers, in the same conversation */
  replyToId?: ObjectId;
  /** The profile photo this comment came with a like for. Not in mediaIds: it is not the sender's. */
  aboutPhotoId?: ObjectId;
  /** One emoji per person, by user id */
  reactions?: Record<string, string>;
  /** Unsent. Kept for a while in case someone reports it; see purgeUnsent. */
  deletedAt?: Date;
  metadata?: Record<string, unknown>;
  moderationStatus: ModerationStatus;
  moderationReasons?: string[];
  deliveryStatus: MessageDeliveryStatus;
  readBy: ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ConversationListItem {
  id: string;
  matchId: string;
  participants: string[];
  status: ConversationStatus;
  lastMessageAt?: Date;
  lastMessagePreview?: string;
  unreadCount: number;
  /** Waits for an answer of the viewer. 1 is the one to answer first. */
  yourTurn?: number;
  otherUser: {
    userId: string;
    displayName: string;
    age: number;
    city?: string;
    country: string;
    photoUrl?: string;
  } | null;
}

export interface ConversationFeed {
  conversations: ConversationListItem[];
  cursor?: string;
  hasMore: boolean;
}

/** The emoji people can put on a message. The app shows the same ones. */
export const REACTIONS = ["❤️", "😂", "😮", "😢", "🔥", "👍"] as const;
export type Reaction = (typeof REACTIONS)[number];

export interface MessageListItem {
  id: string;
  conversationId: string;
  senderId: string;
  recipientIds: string[];
  type: MessageType;
  text?: string;
  /** The text only explains the message to versions of the app that cannot show it */
  textIsFallback?: boolean;
  deleted?: boolean;
  replyTo?: { id: string; senderId: string; type: MessageType; text?: string; mediaType?: string };
  /** Only on a comment about a profile photo, while its owner still has it */
  aboutPhoto?: { id: string; url: string };
  reactions: { userId: string; emoji: string }[];
  media: {
    id: string;
    /** Empty when a moderator took it down */
    url: string;
    thumbnailUrl: string;
    mediaType: string;
    mimeType: string;
    width?: number;
    height?: number;
    duration?: number;
  }[];
  call?: { outcome: CallOutcome; durationSeconds?: number };
  metadata?: Record<string, unknown>;
  moderationStatus: ModerationStatus;
  deliveryStatus: MessageDeliveryStatus;
  readBy: string[];
  createdAt: Date;
}

export interface MessagesFeed {
  messages: MessageListItem[];
  cursor?: string;
  hasMore: boolean;
}

// Made with Bob
