import type { ObjectId } from "mongodb";
import type { Media } from "./media";
import type { ProfilePrompt } from "./profile";

export type ReportCategory =
  | "harassment"
  | "spam"
  | "fake_profile"
  | "inappropriate_content"
  | "scam"
  | "underage"
  | "other";

export type ReportSeverity = "low" | "medium" | "high" | "critical";
export type ReportStatus = "open" | "in_review" | "resolved" | "dismissed";
export type ModerationCaseStatus = "open" | "assigned" | "resolved" | "closed";
export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface Report {
  _id: ObjectId;
  reporterUserId: ObjectId;
  reportedUserId: ObjectId;
  category: ReportCategory;
  severity: ReportSeverity;
  status: ReportStatus;
  description: string;
  evidenceMediaIds: ObjectId[];
  /** Verified, or a member for a week when they reported. Only then does it limit anyone by itself. */
  reporterEstablished?: boolean;
  /** Phones the reporter signed in on. Accounts that share one count as one person. */
  reporterPhones?: string[];
  context?: {
    matchId?: ObjectId;
    conversationId?: ObjectId;
    messageId?: ObjectId;
    liveSessionId?: string;
  };
  /** Passed on to the CyberTipline of NCMEC, with the number they gave it */
  ncmec?: { number: string; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

/** A file its owner deleted while a report needed it. Same id as it had before. See lib/evidence.ts */
export interface KeptMedia extends Media {
  keptFor: ObjectId[];
  keptAt: Date;
  /** Still to be deleted, from before it was locked away */
  oldFileId?: string;
}

/** Who a reported member was who deleted their account. The id is that of the user. */
export interface KeptAccount {
  _id: ObjectId;
  reportIds: ObjectId[];
  name?: string;
  email?: string;
  phone?: string;
  dateOfBirth?: Date;
  gender?: string;
  city?: string;
  country?: string;
  bio?: string;
  prompts?: ProfilePrompt[];
  joinedAt?: Date;
  /** What they wrote about photos of those who reported them */
  comments: Array<{ toUserId: ObjectId; text: string; createdAt: Date }>;
  /** All their chats, after a report to NCMEC. Chats that were reported stay anyway. */
  conversationIds: ObjectId[];
  signIns?: Array<{ ip: string; at: Date }>;
  deletedAt: Date;
}

/** From where someone signed up or in. See lib/sign-ins.ts */
export interface SignIn {
  _id: ObjectId;
  userId: ObjectId;
  ip: string;
  at: Date;
}

/** An account that signed in on a phone. The id is random, made by the app. */
export interface MemberPhone {
  _id: ObjectId;
  userId: ObjectId;
  phoneId: string;
  createdAt: Date;
  lastSeenAt: Date;
}

/** A picture that a phone took of its own camera on a call, as it may show nudity. See lib/call-checks.ts */
export interface CallCheck {
  _id: ObjectId;
  sessionId: string;
  /** Whose camera it was */
  userId: ObjectId;
  /** How sure the phone was, from 0 to 1 */
  score: number;
  status: "open" | "nudity" | "clear";
  /** Gone once it was decided */
  fileId?: string;
  mimeType: string;
  size: number;
  decidedBy?: ObjectId;
  decidedAt?: Date;
  reportId?: ObjectId;
  createdAt: Date;
}

export interface Block {
  _id: ObjectId;
  blockerUserId: ObjectId;
  blockedUserId: ObjectId;
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModerationCase {
  _id: ObjectId;
  reportId: ObjectId;
  targetUserId: ObjectId;
  reporterUserId: ObjectId;
  category: ReportCategory;
  severity: ReportSeverity;
  status: ModerationCaseStatus;
  assignedTo?: ObjectId;
  notes?: string;
  /** What admins did, newest last */
  history?: Array<{ action: string; actorId: ObjectId; reason: string; createdAt: Date }>;
  createdAt: Date;
  updatedAt: Date;
}

export interface TrustScore {
  _id: ObjectId;
  userId: ObjectId;
  score: number;
  riskLevel: RiskLevel;
  restrictions: {
    canLiveMatch: boolean;
    canMessage: boolean;
    canLike: boolean;
    requiresReview: boolean;
  };
  factors: {
    verificationStatus: number;
    reportCount: number;
    highSeverityReports: number;
    blockCount: number;
    accountAge: number;
  };
  lastCalculatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ScamSign {
  code:
    | "money" | "leaving" | "same_message" | "reports" | "blocks"
    | "same_photo" | "short_calls" | "new_account" | "unusual";
  /** For moderators */
  text: string;
  points: number;
}

/** How much someone behaves like a scammer. Only moderators see it. */
export interface ScamRisk {
  _id: ObjectId;
  userId: ObjectId;
  score: number;
  signs: ScamSign[];
  /** What they wrote that counted */
  messageIds: ObjectId[];
  /** Stays for a week, as it is about one day and someone has to see it */
  unusual?: { sign: ScamSign; at: Date };
  /** Waits for a moderator */
  open: boolean;
  /** The last one, with the score and signs it was based on */
  decision?: { isScam: boolean; actorId: ObjectId; score: number; signs: ScamSign[]; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLog {
  _id: ObjectId;
  actorId: ObjectId;
  targetUserId?: ObjectId;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

/** What staff wrote about a member, or (a warning) to them. */
export interface StaffNote {
  _id: ObjectId;
  userId: ObjectId;
  authorId: ObjectId;
  kind: "note" | "warning";
  body: string;
  createdAt: Date;
}

export interface Appeal {
  _id: ObjectId;
  userId: ObjectId;
  /** What they appeal against */
  accountStatus: "suspended" | "banned";
  message: string;
  status: "open" | "approved" | "rejected";
  answer?: string;
  decidedBy?: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface AnalyticsEvent {
  _id: ObjectId;
  eventName: string;
  userId?: ObjectId;
  sessionId?: string;
  properties?: Record<string, unknown>;
  createdAt: Date;
}

// Made with Bob
