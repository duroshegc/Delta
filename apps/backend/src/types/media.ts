import type { ObjectId } from "mongodb";
import type { MediaType, ModerationStatus } from "./database";

/**
 * Media Type Definitions
 * See lib/storage.ts
 */

type Print = { wave: string; edge: string };

export interface Media {
  _id: ObjectId;
  userId: ObjectId;

  // Where it is kept
  fileId: string; // Path in the bucket
  /** Both are empty for private files: linksTo makes links that expire. */
  url: string;
  thumbnailUrl: string;

  // Media Details
  mediaType: MediaType;
  mimeType: string;
  size: number; // bytes
  width?: number;
  height?: number;
  duration?: number; // for videos and voice messages, in seconds
  /** What someone was asked to do in a verification video, in order */
  steps?: string[];

  /** Tells whether two profile photos are the same picture. Null when it is too plain to say. */
  fingerprint?: { whole: Print; trimmed: Print[] } | null;
  fingerprintBands?: string[];
  /** The same picture on other accounts */
  sameAs?: ObjectId[];
  /** How often it could not be fetched to compare */
  matchTries?: number;

  /** How often it came first on a card that someone decided on, and how often they liked it */
  timesFirst?: number;
  likesFirst?: number;

  // Moderation
  moderationStatus: ModerationStatus;
  moderationNotes?: string;
  moderatedAt?: Date;
  moderatedBy?: ObjectId;

  // Metadata
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Media validation limits
 */
export const MEDIA_LIMITS = {
  // Profile images
  PROFILE_IMAGE_MAX_SIZE: 10 * 1024 * 1024, // 10MB
  PROFILE_IMAGE_MIN_WIDTH: 800,
  PROFILE_IMAGE_MIN_HEIGHT: 800,
  PROFILE_IMAGE_MAX_COUNT: 6,

  // Profile videos
  PROFILE_VIDEO_MAX_SIZE: 100 * 1024 * 1024, // 100MB
  PROFILE_VIDEO_MIN_DURATION: 3, // seconds
  PROFILE_VIDEO_MAX_DURATION: 30, // seconds
  PROFILE_VIDEO_MAX_COUNT: 2,

  // Verification media
  VERIFICATION_IMAGE_MAX_SIZE: 5 * 1024 * 1024, // 5MB
  VERIFICATION_VIDEO_MAX_SIZE: 50 * 1024 * 1024, // 50MB
  VERIFICATION_VIDEO_MAX_DURATION: 45, // seconds: four steps, with time to read and do each

  // Chat media
  CHAT_IMAGE_MAX_SIZE: 10 * 1024 * 1024, // 10MB
  CHAT_VIDEO_MAX_SIZE: 100 * 1024 * 1024, // 100MB
  CHAT_VIDEO_MAX_DURATION: 60, // seconds
  CHAT_AUDIO_MAX_SIZE: 5 * 1024 * 1024, // 5MB
  CHAT_AUDIO_MAX_DURATION: 120, // seconds

  // Report evidence
  REPORT_IMAGE_MAX_SIZE: 5 * 1024 * 1024, // 5MB
  REPORT_VIDEO_MAX_SIZE: 50 * 1024 * 1024, // 50MB
} as const;

/**
 * Allowed MIME types by media type
 */
export const ALLOWED_MIME_TYPES: Record<string, string[]> = {
  profile_image: ["image/jpeg", "image/jpg", "image/png", "image/webp"],
  profile_video: ["video/mp4", "video/quicktime", "video/webm"],
  verification_selfie: ["image/jpeg", "image/jpg", "image/png"],
  verification_video: ["video/mp4", "video/quicktime", "video/webm"],
  chat_image: [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
  ],
  chat_video: ["video/mp4", "video/quicktime", "video/webm"],
  chat_audio: ["audio/mp4"],
  report_evidence: [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "video/mp4",
    "video/quicktime",
  ],
};

// Made with Bob
