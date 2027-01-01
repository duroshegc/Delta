/**
 * Discovery Routes
 * Profile discovery and matching endpoints
 */

import { Elysia, t } from "elysia";
import { ObjectId, type Db } from "mongodb";
import { getDatabase } from "../../config/database";
import { COLLECTIONS } from "../../types/database";
import type { Profile } from "../../types/profile";
import type { Media } from "../../types/media";
import type { Like, Match, Pass } from "../../types/matching";
import { requireAuth } from "../../middleware/auth";
import { buyPerk, perkRequest } from "../../lib/discovery-perks";
import { trip } from "../../lib/travel";
import { DiscoveryService } from "../../lib/discovery-service";
import { recordView } from "../../lib/ranking-model";
import { discoveryFeedQuerySchema } from "./schemas";
import { ValidationError } from "../../utils/errors";
import { logger } from "../../config/logger";
import { userRateLimit } from "../../middleware/rate-limit";
import { RATE_LIMITS } from "../../config/rate-limits";
import { SafetyService } from "../../lib/safety-service";
import { hasKnownLocation } from "../../lib/profile-service";
import { getLikeAllowance } from "../../lib/like-allowance";
import { hasFilters, seesLikes } from "../../lib/plans";

function createDiscoveryService(db: Db) {
  return new DiscoveryService(
    db.collection<Profile>(COLLECTIONS.PROFILES),
    db.collection<Media>(COLLECTIONS.MEDIA),
    db.collection<Like>(COLLECTIONS.LIKES),
    db.collection<Match>(COLLECTIONS.MATCHES),
    new SafetyService(db),
    db.collection<Pass>(COLLECTIONS.PASSES),
    db.collection(COLLECTIONS.USERS),
    db,
  );
}

export const discoveryRoutes = new Elysia({ prefix: "/discovery" })
  .use(requireAuth)
  .post("/view", async ({ user, body }) => {
    await recordView(getDatabase(), new ObjectId(user.userId), new ObjectId(body.targetUserId));
    return { success: true };
  }, {
    beforeHandle: userRateLimit(RATE_LIMITS.DECK_VIEW),
    body: t.Object({ targetUserId: t.String({ pattern: "^[0-9a-fA-F]{24}$" }) }),
  })
  .post("/perks", async ({ user, body }) => {
    await buyPerk(getDatabase(), new ObjectId(user.userId), perkRequest.parse(body));
    return { success: true, data: { applied: true } };
  }, { beforeHandle: userRateLimit(RATE_LIMITS.DISCOVERY) })
  /**
   * GET /discovery/feed
   * Get discovery feed with filtered and ranked candidates
   */
  .get(
    "/feed",
    async (context) => {
      const { query } = context as any;
      const { user } = context as any;

      try {
        // Validate query parameters
        const validatedQuery = discoveryFeedQuerySchema.parse(query);

        // Validate location parameters
        if (
          (validatedQuery.latitude !== undefined ||
            validatedQuery.longitude !== undefined) &&
          (validatedQuery.latitude === undefined ||
            validatedQuery.longitude === undefined)
        ) {
          throw new ValidationError(
            "Both latitude and longitude must be provided together",
          );
        }

        // Get user's profile to use their preferences
        const db = getDatabase();
        const profilesCollection = db.collection<Profile>(COLLECTIONS.PROFILES);

        const userProfile = await profilesCollection.findOne({
          userId: new ObjectId(user.userId),
        });

        if (!userProfile) {
          throw new ValidationError(
            "Please complete your profile before discovering others",
          );
        }

        // Build filters from query and user preferences
        const filters: any = {};
        const now = new Date();
        filters.seesLikes = seesLikes(userProfile, now);
        if (validatedQuery.likedYou) {
          if (!filters.seesLikes)
            throw new ValidationError("Unlock Likes You first.");
          filters.likedYou = true;
        }
        if ((validatedQuery.verifiedOnly || validatedQuery.minCompletion || validatedQuery.intent ||
            validatedQuery.interests || validatedQuery.maxDistance) &&
            !hasFilters(userProfile, now)) {
          throw new ValidationError("Unlock advanced filters first.");
        }

        // Only a server-confirmed trip can replace the saved search origin.
        const destination = trip(userProfile);
        filters.traveling = Boolean(destination);
        const origin = destination?.location ?? userProfile.location;
        if (hasKnownLocation(origin)) {
          filters.location = origin;
          filters.maxDistance = validatedQuery.maxDistance || userProfile.maxDistance;
        }

        // Age range filter (use query params or user preferences)
        filters.minAge = validatedQuery.minAge || userProfile.ageRange.min;
        filters.maxAge = validatedQuery.maxAge || userProfile.ageRange.max;

        // Intent filter
        if (validatedQuery.intent) {
          filters.intent = validatedQuery.intent;
        }

        // Gender preference filter
        if (validatedQuery.genderPreference) {
          filters.genderPreference = validatedQuery.genderPreference;
        } else if (userProfile.lookingFor.length > 0) {
          filters.genders = userProfile.lookingFor;
        }

        filters.viewerGender = userProfile.gender;
        filters.viewerAge = userProfile.age;

        // Interests filter
        if (validatedQuery.interests) {
          filters.interests = validatedQuery.interests;
        }

        // Quality filters
        if (validatedQuery.minCompletion) {
          filters.minCompletion = validatedQuery.minCompletion;
        }
        if (validatedQuery.verifiedOnly) {
          filters.verifiedOnly = validatedQuery.verifiedOnly;
        }

        // Get discovery feed
        const discoveryService = createDiscoveryService(db);

        const userId = new ObjectId(user.userId);
        const { used: _used, ...likes } = await getLikeAllowance(
          db.collection<Like>(COLLECTIONS.LIKES),
          userId,
          userProfile,
        );
        // Nobody to show to someone who cannot like them: they return tomorrow.
        if (likes.left === 0 && !filters.likedYou) {
          return { success: true, data: { candidates: [], hasMore: false, likes } };
        }
        const feed = await discoveryService.getDiscoveryFeed(
          userId,
          filters,
          validatedQuery.limit,
          validatedQuery.cursor,
          validatedQuery.mode === "deck",
        );

        logger.info(
          {
            userId: user.userId,
            filters,
            candidatesCount: feed.candidates.length,
          },
          "Discovery feed retrieved",
        );

        return {
          success: true,
          data: { ...feed, likes },
        };
      } catch (error) {
        logger.error(
          { error, userId: user.userId },
          "Failed to get discovery feed",
        );
        throw error;
      }
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.DISCOVERY),
      detail: {
        tags: ["Discovery"],
        summary: "Get discovery feed",
        description:
          "Get a personalized feed of profile candidates based on preferences and filters. Uses geospatial queries and ranking algorithms.",
      },
    },
  )
  /**
   * POST /discovery/pass
   * Hide someone from the feed for 30 days
   */
  .post(
    "/pass",
    async (context) => {
      const { body, user } = context as any;
      await createDiscoveryService(getDatabase()).pass(
        new ObjectId(user.userId),
        new ObjectId(body.targetUserId),
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.PASS),
      body: t.Object({ targetUserId: t.String({ pattern: "^[0-9a-fA-F]{24}$" }) }),
      detail: {
        tags: ["Discovery"],
        summary: "Pass on someone",
        description: "Hide someone from the discovery feed for 30 days.",
      },
    },
  );

// Made with Bob
