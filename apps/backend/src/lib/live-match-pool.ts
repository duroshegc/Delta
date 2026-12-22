import { env } from "../config/env";
import { getRedis } from "../config/redis";
import { logger } from "../config/logger";
import type { LiveMatchTicket } from "../types/live-match";

const TICKET_TTL_SECONDS = 180;

function redisConfigured(): boolean {
  try {
    return new URL(env.UPSTASH_REDIS_REST_URL).hostname !== "example.com";
  } catch {
    return env.APP_ENV === "production";
  }
}

export async function addTicketToPools(ticket: LiveMatchTicket): Promise<void> {
  if (!redisConfigured()) return;
  await withRedis("add", async (redis) => {
    const score = ticket.createdAt.getTime();
    const member = ticket._id.toString();
    for (const key of ticket.poolKeys) {
      await redis.zadd(key, { score, member });
      await redis.expire(key, TICKET_TTL_SECONDS);
    }
  });
}

export async function removeTicketFromPools(ticket: LiveMatchTicket): Promise<void> {
  if (!redisConfigured()) return;
  await withRedis("remove", async (redis) => {
    const member = ticket._id.toString();
    for (const key of ticket.poolKeys) {
      await redis.zrem(key, member);
    }
  });
}

async function withRedis(
  action: string,
  work: (redis: ReturnType<typeof getRedis>) => Promise<void>,
): Promise<void> {
  try {
    await work(getRedis());
  } catch (err) {
    logger.warn({ err, action }, "Live match Redis pool update failed");
    if (env.APP_ENV === "production") {
      throw err;
    }
  }
}
