import type { ObjectId } from "mongodb";

// ============================================================================
// Collection Names
// ============================================================================

export const COLLECTIONS = {
  USERS: "users",
  SESSIONS: "sessions",
  VERIFICATION_TOKENS: "verification_tokens",
  PROFILES: "profiles",
  MEDIA: "media",
  LIKES: "likes",
  PASSES: "passes",
  MATCHES: "matches",
  CONVERSATIONS: "conversations",
  MESSAGES: "messages",
  WALLETS: "wallets",
  WALLET_TRANSACTIONS: "wallet_transactions",
  TOKEN_RESERVATIONS: "token_reservations",
  SUBSCRIPTIONS: "subscriptions",
  SUBSCRIPTION_PAYMENTS: "subscription_payments",
  STORE_REFUNDS: "store_refunds",
  LIVE_MATCH_TICKETS: "live_match_tickets",
  LIVE_AVAILABILITY: "live_availability",
  CALL_PLANS: "call_plans",
  LIVE_SESSIONS: "live_sessions",
  LIVE_SESSION_EVENTS: "live_session_events",
  REPORTS: "reports",
  SIGN_INS: "sign_ins",
  KEPT_MEDIA: "kept_media",
  KEPT_ACCOUNTS: "kept_accounts",
  BLOCKS: "blocks",
  KNOWN_PEOPLE: "known_people",
  MEMBER_CONTACTS: "member_contacts",
  MODERATION_CASES: "moderation_cases",
  TRUST_SCORES: "trust_scores",
  SCAM_RISKS: "scam_risks",
  JOBS: "jobs",
  AUDIT_LOGS: "audit_logs",
  ANALYTICS_EVENTS: "analytics_events",
  DASHBOARD_METRICS: "dashboard_metrics",
  WAITLIST: "waitlist",
  POSTS: "posts",
  DEVICES: "devices",
  MEMBER_PHONES: "member_phones",
  SHOWN_CARDS: "shown_cards",
  RANKING_MODELS: "ranking_models",
  CHAT_STARTERS: "chat_starters",
  CHAT_TURNS: "chat_turns",
  POWER_HOUR_REMINDERS: "power_hour_reminders",
  REMINDER_PLANS: "reminder_plans",
  COMEBACKS: "comebacks",
  DAILY_PICKS: "daily_picks",
  DAILY_ACTIVITY: "daily_activity",
  STAFF_NOTES: "staff_notes",
  APPEALS: "appeals",
  VERIFICATION_CHALLENGES: "verification_challenges",
  CALL_CHECKS: "call_checks",
} as const;

// ============================================================================
// Base Types
// ============================================================================

export interface BaseDocument {
  _id: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ============================================================================
// Common Enums
// ============================================================================

export type AccountStatus = "active" | "suspended" | "banned" | "deleted";
export type DatingIntent = "serious" | "casual" | "friendship" | "networking";
export type Gender =
  | "male"
  | "female"
  | "non-binary"
  | "other"
  | "prefer-not-to-say";
export type VerificationStatus = "none" | "pending" | "verified" | "rejected";
export type ProfileVisibility = "active" | "paused" | "hidden" | "restricted";
export type ModerationStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "flagged"
  | "under_review";
export type MediaType =
  | "profile_image"
  | "profile_video"
  | "verification_selfie"
  | "verification_video"
  | "chat_image"
  | "chat_video"
  | "chat_audio"
  | "report_evidence"
  | "call_check";

// ============================================================================
// GeoJSON Types
// ============================================================================

export interface GeoLocation {
  type: "Point";
  coordinates: [number, number]; // [longitude, latitude]
}

// Made with Bob
