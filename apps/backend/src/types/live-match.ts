import type { ObjectId } from "mongodb";
import type { Arm, CallSignals, Trials } from "../lib/ranking-model";

/**
 * "hello": both chose the other from the people who were ready to talk.
 * "direct": free, one match calling another from their chat.
 * The others are calls from before, when Delta still put two people together.
 */
export type LiveSessionMode = "hello" | "direct" | "interests" | "random";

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

/** One person saying hello to another, or answering that. */
export interface LiveMatchTicket {
  _id: ObjectId;
  userId: ObjectId;
  /** Who it is for */
  to?: ObjectId;
  status: LiveMatchTicketStatus;
  mode: "hello";
  /** Made by saying hello back. Always free: the one who asked first is the one who counts. */
  answering?: boolean;
  /** "Not now". Whoever asked is not told. */
  declinedAt?: Date;
  /** What they have in common */
  interests: string[];
  policy?: import("../lib/matching-policy").Policy;
  /** To compare the policies for new members and quiet moments on their own */
  newcomer?: boolean;
  smallPool?: boolean;
  /** How the person was ranked in the list, to learn from */
  ranking?: { arm: Arm; signals: CallSignals; trials: Trials };
  /** For a call both agreed on earlier: free, and it does not need either to be "ready to talk" */
  planId?: ObjectId;
  /** Said during Power Hour: the call is free */
  powerHour?: boolean;
  /** Only when the call costs delts */
  reservationId?: ObjectId;
  matchedTicketId?: ObjectId;
  sessionId?: string;
  /** The last time the app asked whether there is an answer */
  lastSeenAt: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Someone who said they are ready to talk for a while. Others see them only
 * while their app is open, and no push notification is sent.
 */
export interface LiveAvailability {
  _id: ObjectId;
  userId: ObjectId;
  /** When the period they chose ends */
  until: Date;
  /** The last time their app was open and they were free */
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * An invitation to a call, and the time for it once both agreed. It never
 * starts a call by itself: then, too, both have to say hello.
 */
export interface CallPlan {
  _id: ObjectId;
  /** Both people, in a fixed order. They have one plan at a time. */
  pairKey: string;
  participants: ObjectId[];
  /** Who invited the other */
  from: ObjectId;
  to: ObjectId;
  /** Declined is private: whoever invited them only sees that it is gone. */
  status: "open" | "agreed" | "declined" | "cancelled" | "expired" | "done";
  /** Only while open or agreed */
  live?: true;
  /** The time that was suggested or agreed on. Null while nobody suggested one. */
  at: Date | null;
  /** Who has to answer, while open */
  waitingFor?: ObjectId;
  /** They were matched already, so it is not one of the invitations of the day */
  met?: boolean;
  /** Both said yes at some point, so they hear about it when it is called off */
  wasAgreed?: boolean;
  /** Reminders that went out */
  soonSentAt?: Date;
  startSentAt?: Date;
  expiresAt: Date;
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
  /** Who said hello back. It is not one of their free calls of the day. */
  answeredBy?: ObjectId;
  /** Agreed on earlier. Free for both, and not one of the free calls of the day. */
  planId?: ObjectId;
  /** Only on direct calls: the chat it was made from */
  conversationId?: ObjectId;
  /** Something both like */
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
