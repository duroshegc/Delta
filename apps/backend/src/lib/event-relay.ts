/**
 * Passes calls and messages between API servers through Redis, so that they
 * arrive no matter which server each person is connected to.
 */

import { randomUUID } from "node:crypto";
import { logger } from "../config/logger";
import { liveMatchEvents, type LiveMatchEvent } from "./live-match-events";

const CHANNEL = "delta:events";

export interface RelayRedis {
  publish(channel: string, message: unknown): Promise<unknown>;
  subscribe(channel: string): {
    on(type: "message", listener: (event: { message: unknown }) => void): void;
    on(type: "error", listener: (error: Error) => void): void;
    unsubscribe(): Promise<unknown>;
  };
}

interface Envelope {
  from: string;
  /** Missing on a heartbeat */
  topic?: string;
  event?: LiveMatchEvent;
}

/**
 * The Redis client says nothing when its stream drops. Each server therefore
 * sends itself a heartbeat, and subscribes again when it stops hearing them.
 */
export function startEventRelay(redis: RelayRedis, heartbeatMs = 20_000): () => void {
  const from = randomUUID();
  let heardAt = Date.now();
  let subscription: ReturnType<RelayRedis["subscribe"]>;

  const send = (envelope: Omit<Envelope, "from">) =>
    void redis.publish(CHANNEL, { from, ...envelope }).catch((error) => {
      logger.warn({ error }, "Could not pass an event to the other servers");
    });

  const listen = () => {
    heardAt = Date.now();
    subscription = redis.subscribe(CHANNEL);
    subscription.on("error", (error) => logger.warn({ error }, "The event relay lost Redis"));
    subscription.on("message", ({ message }) => {
      heardAt = Date.now();
      const envelope = message as Envelope;
      if (envelope?.from === from || !envelope?.topic || !envelope.event) return;
      liveMatchEvents.deliver(envelope.topic, envelope.event);
    });
  };

  listen();
  liveMatchEvents.relay = (topic, event) => send({ topic, event });
  const timer = setInterval(() => {
    if (Date.now() - heardAt > heartbeatMs * 2.5) {
      logger.warn("The event relay went quiet, subscribing again");
      void subscription.unsubscribe().catch(() => undefined);
      listen();
    }
    send({});
  }, heartbeatMs);

  return () => {
    clearInterval(timer);
    liveMatchEvents.relay = undefined;
    void subscription.unsubscribe().catch(() => undefined);
  };
}
