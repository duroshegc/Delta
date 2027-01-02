import { env } from "./env";

/**
 * Rate limit configurations for different endpoint types
 * All windows are in seconds
 */

export interface RateLimitConfig {
  max: number; // Maximum requests
  window: number; // Time window in seconds
  message?: string; // Custom error message
}

export const RATE_LIMITS = {
  // Per IP address, for all requests. Phones on one mobile network often share an
  // address, so this only stops floods; the limits below are the strict ones
  GLOBAL: {
    max: 10_000,
    window: 3600, // 1 hour
    message: "Too many requests from this IP, please try again later",
  },

  // Authentication endpoints (stricter limits)
  AUTH: {
    max: env.AUTH_RATE_LIMIT_MAX,
    window: env.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    message: "Too many authentication attempts, please try again later",
  },

  // Password reset emails, per address they go to
  PASSWORD_RESET: {
    max: 3,
    window: 3600, // 1 hour
    message: "Too many password reset attempts, please try again later",
  },

  // Password resets and email confirmations, per IP address. Phones share those,
  // and the links hold a token nobody can guess
  EMAIL_LINKS: {
    max: 60,
    window: 3600, // 1 hour
    message: "Too many attempts, please try again later",
  },

  // Each one sends an email to an address of the user's choice
  EMAIL_CHANGE: {
    max: 5,
    window: 3600, // 1 hour
    message: "Too many email changes, please try again later",
  },

  CONFIRM_EMAIL: {
    max: 3,
    window: 3600, // 1 hour
    message: "We already sent it a few times. Check your spam folder, or try again in an hour",
  },

  KNOWN_PEOPLE: {
    max: 30,
    window: 3600, // 1 hour
    message: "Too many changes, please try again later",
  },

  // Everything we email to one address, whoever caused it
  EMAIL_TO_ADDRESS: {
    max: 6,
    window: 3600, // 1 hour
  },

  // All our email together. A flood stops here before our mail provider blocks us
  EMAIL_TOTAL: {
    max: env.EMAIL_HOURLY_LIMIT,
    window: 3600, // 1 hour
  },

  // Standard API endpoints (per user)
  API: {
    max: 100,
    window: 900, // 15 minutes
    message: "Rate limit exceeded, please slow down",
  },

  // Media upload endpoints
  MEDIA_UPLOAD: {
    max: 20,
    window: 3600, // 1 hour
    message: "Too many upload attempts, please try again later",
  },

  // Photos and voice messages. Apart from the rest, so that a lively chat does not
  // keep someone from adding a profile photo
  CHAT_MEDIA: {
    max: 80,
    window: 3600, // 1 hour
    message: "Too many photos and voice messages, please try again later",
  },

  // The camera check sends one picture per call at most
  CALL_CHECK: {
    max: 30,
    window: 3600, // 1 hour
    message: "Too many pictures, please try again later",
  },

  // Getting instructions for a verification video. Few, so that nobody can keep
  // asking until they fit a video they already have
  VERIFICATION: {
    max: 10,
    window: 86_400, // 1 day
    message: "Too many attempts today, please try again tomorrow",
  },

  // Live matching endpoints
  // Saying hello, answering, taking it back and leaving all count
  LIVE_MATCH: {
    max: 300,
    window: 3600, // 1 hour
    message: "Too many live match requests, please try again later",
  },

  // The app asks every few seconds while searching, so this needs far more room
  // than ordinary requests, and its own counter
  LIVE_STATUS: {
    max: 600,
    window: 900, // 15 minutes
    message: "Rate limit exceeded, please slow down",
  },

  // Calling a match. Low, because every call makes someone's phone ring
  DIRECT_CALL: {
    max: 40,
    window: 3600, // 1 hour
    message: "Too many calls, please try again later",
  },

  // Inviting to a call, and agreeing on a time
  CALL_PLANS: {
    max: 40,
    window: 3600, // 1 hour
    message: "That was a lot of changes. Try again in a while.",
  },

  // Calling the same match again and again
  CALL_SAME_MATCH: {
    max: 5,
    window: 900, // 15 minutes
    message: "You called a few times already. Give them a moment to call back",
  },

  // Messaging endpoints
  MESSAGING: {
    max: 200,
    window: 3600, // 1 hour
    message: "Too many messages sent, please slow down",
  },

  // Reactions, unsending and saying that something was read
  CHAT_ACTIONS: {
    max: 400,
    window: 900, // 15 minutes
    message: "Rate limit exceeded, please slow down",
  },

  // The app says so every few seconds while someone writes
  TYPING: {
    max: 450,
    window: 900, // 15 minutes
    message: "Rate limit exceeded, please slow down",
  },

  // Profile discovery/swiping
  DISCOVERY: {
    max: 500,
    window: 3600, // 1 hour
    message: "Too many profile views, please take a break",
  },
  DECK_VIEW: { max: 1500, window: 3600 },
  PASS: {
    max: 1000,
    window: 3600, // 1 hour
    message: "Too many profile views, please take a break",
  },

  // Admin endpoints (higher limits)
  // The dashboard loads nine lists every minute
  ADMIN: {
    max: 2000,
    window: 3600, // 1 hour
    message: "Admin rate limit exceeded",
  },

  // Report submission
  REPORTS: {
    max: 10,
    window: 3600, // 1 hour
    message: "Too many reports submitted, please try again later",
  },
} as const;

export type RateLimitType = keyof typeof RATE_LIMITS;

// Made with Bob
