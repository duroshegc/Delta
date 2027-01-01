import type { ObjectId } from "mongodb";
import type { DatingIntent } from "./database";
import type { Arm, CallSignals, Trials } from "../lib/ranking-model";

/**
 * "interests": pick what to talk about, for delts.
 * "random": with whoever is there. A few a day are free, then 3 delts.
 */
export type LiveMatchMode = "interests" | "random";

/** "direct": free, one match calling another from their chat. */
export type LiveSessionMode = LiveMatchMode | "direct";

/** After (or during) a call. Two "add"s make a match. */
export type LiveDecision = "add" | "skip";

export type LiveMatchTicketStatus =
  | "searching"
  | "matched"
  | "cancelled"
  | "expired";

export type LiveSessionStatus =
  | "created"
  | "waiting"
  | "active"
  | "completed"
  | "cancelled"
  | "timeout";

export type LiveSessionBillingStatus =
  | "reserved"
  | "settled"
  | "refunded"
  | "failed"
  | "free";

export interface LiveMatchTicket {
  _id: ObjectId;
  userId: ObjectId;
  status: LiveMatchTicketStatus;
  /** Missing on tickets from before random calls */
  mode?: LiveMatchMode;
  region: string;
  intent: DatingIntent;
  interests: string[];
  poolKeys: string[];
  policy?: import("../lib/matching-policy").Policy;
  /** To compare the policies for new members and small queues on their own */
  newcomer?: boolean;
  smallPool?: boolean;
  /** Started during Power Hour: the call is free for both people */
  powerHour?: boolean;
  /** Made by answering a surprise call. Always free: the caller's search is the one that counts. */
  answering?: boolean;
  /** Who was rung for this search, so that nobody is rung twice */
  rung?: ObjectId[];
  /** Only when the call costs delts */
  reservationId?: ObjectId;
  matchedTicketId?: ObjectId;
  sessionId?: string;
  /** The last time the app asked how the search is going */
  lastSeenAt: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Someone who said they are open to surprise calls for a while. They are rung
 * only while their app is open, and never by push notification.
 */
export interface LiveAvailability {
  _id: ObjectId;
  userId: ObjectId;
  /** When the period they chose ends */
  until: Date;
  /** The last time their app was open and they were free */
  lastSeenAt: Date;
  /** Set after "Not now" */
  quietUntil?: Date;
  /** The search that is ringing them */
  ring?: {
    ticketId: ObjectId;
    expiresAt: Date;
    /** Snapshot of the selection, kept until answered or cleared. */
    ranking?: { arm: Arm; signals: CallSignals; trials: Trials };
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface LiveSession {
  _id: ObjectId;
  sessionId: string;
  roomName: string;
  /** In a direct call the caller comes first. */
  participants: ObjectId[];
  ticketIds: ObjectId[];
  reservationIds: ObjectId[];
  reservationOwners?: ObjectId[];
  status: LiveSessionStatus;
  billingStatus: LiveSessionBillingStatus;
  /** Free for both, and not counted as one of the free calls of the day */
  powerHour?: boolean;
  mode?: LiveSessionMode;
  /** Who was rung for this surprise call. It is not one of their free calls of the day. */
  answeredBy?: ObjectId;
  /** Only on direct calls: the chat it was made from */
  conversationId?: ObjectId;
  /** Missing on direct calls, which nobody searched for */
  region?: string;
  intent?: DatingIntent;
  interest?: string;
  /** Why these two were put together, to learn from. Never sent to the app. */
  signals?: Record<string, number>;
  arm?: "standard" | "learned" | "holdout";
  /** Whether related interests counted. "control" goes without, to compare. */
  related?: "used" | "control";
  reciprocal?: "used" | "control";
  conversation?: "used" | "control";
  personal?: "used" | "control";
  joinedParticipants: ObjectId[];
  /** By user id. Private: never tell someone they were skipped. */
  decisions?: Record<string, LiveDecision>;
  startedAt?: Date;
  endedAt?: Date;
  durationSeconds?: number;
  endReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LiveSessionEvent {
  _id: ObjectId;
  sessionId: string;
  type: string;
  userId?: ObjectId;
  payload?: Record<string, unknown>;
  createdAt: Date;
}

// Made with Bob
