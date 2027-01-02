import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { env, logger, connectDatabase, getDatabase, getRedis } from "./config";
import { errorHandler } from "./middleware/error-handler";
import { globalRateLimit } from "./middleware/rate-limit";
import { authRoutes } from "./modules/auth/routes";
import { userRoutes } from "./modules/users/routes";
import { profileRoutes } from "./modules/profiles/routes";
import { mediaFileRoutes, mediaRoutes } from "./modules/media/routes";
import { discoveryRoutes } from "./modules/discovery/routes";
import { likeRoutes, matchRoutes } from "./modules/matches/routes";
import { chatRoutes } from "./modules/chat/routes";
import { walletRoutes } from "./modules/wallet/routes";
import {
  liveKitRoutes,
  liveMatchRoutes,
  liveMatchWebSocketRoutes,
} from "./modules/live-match/routes";
import { callPlanRoutes } from "./modules/live-match/plan-routes";
import { knownPeopleRoutes } from "./modules/users/known-people-routes";
import { moderationRoutes } from "./modules/moderation/routes";
import { adminRoutes } from "./modules/admin/routes";
import { storeRoutes } from "./modules/store/routes";
import { adminPostRoutes, postRoutes } from "./modules/posts/routes";
import { waitlistRoutes } from "./modules/waitlist/routes";
import { startEventRelay, type RelayRedis } from "./lib/event-relay";
import { startPowerHourReminders } from "./lib/power-hour-reminders";
import { startCallReminders } from "./lib/call-plans";
import { startRankingTraining } from "./lib/ranking-model";
import { startDailyPicks } from "./lib/daily-picks";
import { startTurnTraining } from "./lib/your-turn";
import { startComebacks } from "./lib/comebacks";
import { startUnsentPurge } from "./lib/chat-service";
import { startEvidencePurge } from "./lib/evidence";
import { startCallCheckPurge } from "./lib/call-checks";
import { startScamChecks } from "./lib/scam-risk";
import { startStoreChecks } from "./lib/subscription-service";
import { recordRequest } from "./lib/request-metrics";
import { ServiceUnavailableError } from "./utils/errors";

function corsOriginConfig(): true | string[] {
  if (env.APP_ENV === "development") return true;
  const origins = new Set<string>([
    env.API_PUBLIC_URL,
    "http://localhost:8081",
    "http://127.0.0.1:8081",
    "http://localhost:19006",
    "http://127.0.0.1:19006",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://localhost:3002",
    "http://127.0.0.1:3002",
    ...env.CORS_ALLOWED_ORIGINS,
  ]);
  return [...origins];
}

/** Single in-flight connection; awaited by every HTTP route (avoids serverless races with /health). */
const mongoReady = connectDatabase();

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const startedAt = new WeakMap<Request, number>();

/** A list of every endpoint, which strangers do not need. */
const hasDocs = env.APP_ENV !== "production";
const apiDocs = hasDocs
  ? swagger({
    documentation: {
      info: {
        title: "Delta API",
        version: "1.0.0",
        description: "Dating and Live Social Discovery Platform API",
      },
      tags: [
        { name: "Health", description: "Health check endpoints" },
        { name: "Auth", description: "Authentication endpoints" },
        { name: "Users", description: "User management endpoints" },
        { name: "Profiles", description: "Profile management endpoints" },
        { name: "Discovery", description: "Profile discovery endpoints" },
        { name: "Matches", description: "Match management endpoints" },
        { name: "Chat", description: "Chat and messaging endpoints" },
        {
          name: "Media",
          description: "Media upload and management endpoints",
        },
        { name: "Wallet", description: "Delt token wallet endpoints" },
        { name: "Live Match", description: "Live matching endpoints" },
        {
          name: "Moderation",
          description: "Moderation and safety endpoints",
        },
        { name: "Admin", description: "Admin dashboard endpoints" },
      ],
    },
  })
  : new Elysia();

const app = new Elysia()
  .onRequest(({ request }) => {
    startedAt.set(request, performance.now());
  })
  .onAfterResponse({ as: "global" }, ({ request, route, set }) => {
    const start = startedAt.get(request);
    if (start === undefined || route === "/health" || request.method === "OPTIONS") return;
    recordRequest(`${request.method} ${route}`, Number(set.status ?? 200), performance.now() - start);
  })
  .use(
    cors({
      origin: corsOriginConfig(),
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Cookie"],
    }),
  )
  .use(apiDocs)
  // Enhanced error handling middleware
  .use(errorHandler)
  .onBeforeHandle(async ({ request }) => {
    if (request.method === "OPTIONS") return;

    const path = new URL(request.url).pathname;
    const isHealthProbe = path === "/health" || path === "/";

    try {
      await mongoReady;
    } catch (err) {
      if (isHealthProbe) {
        // Let /health report degraded JSON; still block until we know connection outcome.
        return;
      }
      logger.error({ err }, "Core services are not ready");
      throw new ServiceUnavailableError(
        "Core services are not ready. Verify MongoDB, Redis, and environment variables.",
        { database: "required", redis: "required" },
        err instanceof Error ? err : undefined,
      );
    }
    getRedis();
  })
  .onBeforeHandle(async (context) => {
    if (env.APP_ENV !== "production") return;
    const path = new URL(context.request.url).pathname;
    if (path === "/health" || path === "/") return;
    // One screen shows many photos, and each count is a request to Redis.
    if (path.startsWith("/media/files/")) return;
    await globalRateLimit()(context);
  })
  .get(
    "/health",
    async () => {
      const health = {
        status: "ok",
        timestamp: new Date().toISOString(),
        environment: env.APP_ENV,
        services: {
          api: "ok",
          database: "unknown",
          redis: "unknown",
        },
      };

      try {
        const db = getDatabase();
        await withTimeout(db.command({ ping: 1 }), 2000, "MongoDB ping");
        health.services.database = "ok";
      } catch (err) {
        health.services.database = "error";
        health.status = "degraded";
        logger.error({ err }, "MongoDB health check failed");
      }

      try {
        const redis = getRedis();
        await withTimeout(redis.ping(), 2000, "Redis ping");
        health.services.redis = "ok";
      } catch (err) {
        health.services.redis = "error";
        health.status = "degraded";
        logger.error({ err }, "Redis health check failed");
      }

      return health;
    },
    {
      detail: {
        tags: ["Health"],
        summary: "Health check",
        description: "Check the health status of the API and its dependencies",
      },
    },
  )
  .get(
    "/",
    () => ({
      name: "Delta API",
      version: "1.0.0",
      description: "Dating and Live Social Discovery Platform",
      ...(hasDocs ? { documentation: "/swagger" } : {}),
      health: "/health",
    }),
    {
      detail: {
        tags: ["Health"],
        summary: "API information",
        description: "Get basic information about the API",
      },
    },
  )
  .use(waitlistRoutes)
  .use(postRoutes)
  .use(storeRoutes)
  .use(mediaFileRoutes)
  // Mount authentication routes
  .use(authRoutes)
  // Mount user management routes
  .use(userRoutes)
  // Mount profile management routes
  .use(profileRoutes)
  // Mount media management routes
  .use(mediaRoutes)
  // Mount discovery routes
  .use(discoveryRoutes)
  // Mount likes and matches routes
  .use(likeRoutes)
  .use(matchRoutes)
  // Mount chat routes
  .use(chatRoutes)
  // Mount wallet routes
  .use(walletRoutes)
  // Mount live match and LiveKit routes
  .use(callPlanRoutes)
  .use(liveMatchRoutes)
  .use(liveKitRoutes)
  .use(liveMatchWebSocketRoutes)
  // Mount safety and admin routes
  .use(knownPeopleRoutes)
  .use(moderationRoutes)
  .use(adminPostRoutes)
  .use(adminRoutes);

// Initialize database connection before starting server
async function startServer() {
  try {
    await mongoReady;
    const redis = getRedis();
    if (env.EVENT_RELAY) startEventRelay(redis as unknown as RelayRedis);
    startPowerHourReminders(getDatabase());
    startCallReminders(getDatabase());
    startRankingTraining(getDatabase());
    startDailyPicks(getDatabase());
    startTurnTraining(getDatabase());
    startComebacks(getDatabase());
    startScamChecks(getDatabase());
    startUnsentPurge(getDatabase());
    startEvidencePurge(getDatabase());
    startCallCheckPurge(getDatabase());
    startStoreChecks(getDatabase());

    // Start server
    app.listen(env.PORT, () => {
      logger.info(
        {
          port: env.PORT,
          environment: env.APP_ENV,
          url: `http://localhost:${env.PORT}`,
          ...(hasDocs ? { swagger: `http://localhost:${env.PORT}/swagger` } : {}),
        },
        "🚀 Delta API server started",
      );
    });
  } catch (err) {
    logger.error({ err }, "Failed to start server");
    process.exit(1);
  }
}

startServer();

export default app;

// Made with Bob
