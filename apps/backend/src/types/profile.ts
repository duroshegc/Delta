import type { ObjectId } from "mongodb";
import type { PlanTier } from "./subscription";
import type {
  Gender,
  DatingIntent,
  VerificationStatus,
  ProfileVisibility,
  GeoLocation,
} from "./database";

/**
 * Profile Type Definitions
 * User dating profiles with location, preferences, and media
 */

export interface Profile {
  swipeCount?: number;
  /** Legacy count of prefetched cards. */
  timesShown?: number;
  /** Distinct confirmed deck views, excluding prefetches. */
  timesViewed?: number;
  /** Written with every new call, so that two calls for one member cannot start at once. */
  lastRoom?: string;
  extraLikes?: number;
  extraLikesUntil?: Date;
  revealUntil?: Date;
  filtersUntil?: Date;
  boostUntil?: Date;
  /** Delta Plus or Pro, while it runs */
  plan?: { tier: PlanTier; until: Date };
  /** When the weekly boost of Delta Pro was last used */
  freeBoostAt?: Date;
  /** The trip is part of Delta Pro, and ends with it */
  travelIncluded?: boolean;
  _id: ObjectId;
  userId: ObjectId;

  // Basic Info
  displayName: string; // 2-50 characters
  dateOfBirth: Date;
  age: number; // Calculated from dateOfBirth
  gender: Gender;
  bio: string; // 10-500 characters

  // Location
  location: GeoLocation;
  locationUpdatedAt?: Date;
  travelUntil?: Date;
  destination?: { city: string; country: string; location: GeoLocation }; // GeoJSON Point [longitude, latitude]
  city?: string;
  country: string; // ISO 3166-1 alpha-2 code, empty if unknown
  countryProvided?: boolean; // Distinguishes an explicit country from legacy defaults.

  // Dating Preferences
  intent: DatingIntent;
  lookingFor: Gender[]; // Genders user is interested in
  ageRange: {
    min: number; // 18-100
    max: number; // 18-100
  };
  maxDistance: number; // in kilometers
  /** Preferences nobody may miss, in both directions. The others only affect the order. */
  dealbreakers?: ("age" | "distance" | "intent")[];

  // Interests & Prompts
  interests: string[]; // 3-10 tags
  /** ISO 639 codes, missing until they say */
  languages?: string[];
  prompts: ProfilePrompt[]; // Exactly 3 prompts

  // Media
  photos: ObjectId[]; // 2-6 photo IDs
  videos: ObjectId[]; // 0-2 video IDs

  // Verification
  verificationStatus: VerificationStatus;
  /** The approved photos that were compared with them. The badge goes with the last of these. */
  verifiedPhotos?: ObjectId[];
  verificationMedia?: ObjectId;

  // Visibility & Status
  /** Paused while they take a break: see AccountService.pause */
  visibility: ProfileVisibility;
  /** What it goes back to after a restriction */
  visibilityBefore?: ProfileVisibility;
  completionScore: number; // 0-100, calculated

  // Metadata
  createdAt: Date;
  updatedAt: Date;
  lastActiveAt: Date;
}

export interface ProfilePrompt {
  question: string;
  answer: string; // 10-300 characters
}

/**
 * Profile completion scoring
 */
export interface ProfileCompletionScore {
  total: number; // 0-100
  breakdown: {
    photos: number; // 30 points (min 2 photos)
    bio: number; // 20 points
    prompts: number; // 30 points (10 per prompt)
    interests: number; // 10 points (min 3)
    verification: number; // 10 points
  };
  missingFields: string[];
}

/**
 * Available prompt questions
 */
export const PROMPT_QUESTIONS = [
  "My ideal first date",
  "I'm looking for someone who",
  "My perfect weekend",
  "I'm passionate about",
  "My hidden talent",
  "The way to my heart",
  "I'm weirdly attracted to",
  "My simple pleasures",
  "I geek out on",
  "My go-to karaoke song",
  "I'm overly competitive about",
  "The best way to ask me out",
  "My most controversial opinion",
  "I want someone who",
  "My love language is",
] as const;

export type PromptQuestion = (typeof PROMPT_QUESTIONS)[number];

/**
 * Profile creation/update request
 */
export interface ProfileUpdateRequest {
  displayName?: string;
  dateOfBirth?: string; // ISO date string
  gender?: Gender;
  bio?: string;
  location?: {
    longitude: number;
    latitude: number;
  };
  city?: string;
  country?: string;
  intent?: DatingIntent;
  lookingFor?: Gender[];
  ageRange?: {
    min: number;
    max: number;
  };
  maxDistance?: number;
  dealbreakers?: Profile["dealbreakers"];
  interests?: string[];
  prompts?: ProfilePrompt[];
}

/**
 * Public profile view (for discovery/matching)
 */
export interface PublicProfile {
  id: string;
  displayName: string;
  age: number;
  gender: Gender;
  bio: string;
  distance?: number; // Distance from viewer in km
  city?: string;
  intent: DatingIntent;
  interests: string[];
  prompts: ProfilePrompt[];
  photos: string[]; // Photo URLs
  videos?: string[]; // Video URLs
  verificationStatus: VerificationStatus;
  completionScore: number;
  lastActiveAt: Date;
}

// Made with Bob
