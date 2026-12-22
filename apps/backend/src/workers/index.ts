import { Elysia } from "elysia";
import { env, logger, connectDatabase, getDatabase, getRedis } from "../config";
import { LiveMatchService } from "../lib/live-match-service";
import { WalletService } from "../lib/wallet-service";

const LOOP_MS = 5000;
let lastTickAt: string | null = null;
let lastError: string | null = null;
let lastExpiredTickets = 0;
let lastTimedOutSessions = 0;
let lastExpiredReservations = 0;
let ticking = false;

async function tick(): Promise<void> {
  const db = getDatabase();
  const liveMatch = new LiveMatchService(db);
  const wallet = new WalletService(db);
  lastExpiredTickets = await liveMatch.expireSearchingTickets();
  lastTimedOutSessions = await liveMatch.timeoutUnjoinedSessions();
  lastExpiredReservations = await wallet.releaseExpiredReservations();
  lastTickAt = new Date().toISOString();
  lastError = null;
  logger.info(
    {
      lastExpiredTickets,
      lastTimedOutSessions,
      lastExpiredReservations,
    },
    "Worker tick complete",
  );
}

// Overlapping ticks would release the same reservation twice, so a slow tick blocks the next one.
async function runTick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tick();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "Worker tick failed");
  } finally {
    ticking = false;
  }
}

async function start(): Promise<void> {
  await connectDatabase();
  getRedis();

  const app = new Elysia().get("/health", () => ({
    status: lastError ? "degraded" : "ok",
    worker: "combined",
    environment: env.APP_ENV,
    lastTickAt,
    lastError,
    lastExpiredTickets,
    lastTimedOutSessions,
    lastExpiredReservations,
  }));

  app.listen(env.WORKER_PORT, () => {
    logger.info({ port: env.WORKER_PORT }, "Delta worker health server started");
  });

  await runTick();
  setInterval(() => void runTick(), LOOP_MS);
}

start().catch((err) => {
  logger.error({ err }, "Worker failed to start");
  process.exit(1);
});
