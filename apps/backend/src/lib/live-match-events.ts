/**
 * Live Match Event Bus
 * Hands events to the WebSockets on this server, and through `relay` to the others.
 */

import type { ObjectId } from "mongodb";
import type { MessageListItem } from "../types/chat";
import type { LiveMatchTicket, LiveSession } from "../types/live-match";

export type LiveMatchEventType =
  | "connected"
  | "ticket_update"
  | "session_update"
  | "hello"
  | "plans"
  | "match"
  | "message"
  | "message_update"
  | "read"
  | "typing";

export interface LiveMatchEvent {
  type: LiveMatchEventType;
  ticket?: ReturnType<typeof serializeTicket>;
  session?: ReturnType<typeof serializeSession>;
  message?: MessageListItem;
  /** Apart from `message`, which older apps take for something new */
  updated?: MessageListItem;
  /** Who read everything, or is writing (or stopped) */
  chat?: { conversationId: string; userId: string; typing?: boolean };
  timestamp: string;
}

type Subscriber = (event: LiveMatchEvent) => void;

const subscribers = new Map<string, Set<Subscriber>>();

export const liveMatchEvents = {
  topicForUser(userId: ObjectId | string): string {
    return `live-match:user:${userId.toString()}`;
  },

  topicForTicket(ticketId: ObjectId | string): string {
    return `live-match:ticket:${ticketId.toString()}`;
  },

  topicForSession(sessionId: string): string {
    return `live-match:session:${sessionId}`;
  },

  subscribe(topic: string, subscriber: Subscriber): () => void {
    if (!subscribers.has(topic)) {
      subscribers.set(topic, new Set());
    }
    subscribers.get(topic)!.add(subscriber);

    return () => {
      subscribers.get(topic)?.delete(subscriber);
      if (subscribers.get(topic)?.size === 0) {
        subscribers.delete(topic);
      }
    };
  },

  /** Set by the event relay when there is more than one API server. */
  relay: undefined as ((topic: string, event: LiveMatchEvent) => void) | undefined,

  publish(topic: string, event: LiveMatchEvent): void {
    this.deliver(topic, event);
    this.relay?.(topic, event);
  },

  /** Only to the people connected to this server. */
  deliver(topic: string, event: LiveMatchEvent): void {
    const topicSubscribers = subscribers.get(topic);
    if (!topicSubscribers) {
      return;
    }

    for (const subscriber of topicSubscribers) {
      subscriber(event);
    }
  },

  publishTicket(ticket: LiveMatchTicket, session?: LiveSession): void {
    const event = {
      type: "ticket_update" as const,
      ticket: serializeTicket(ticket),
      session: session ? serializeSession(session) : undefined,
      timestamp: new Date().toISOString(),
    };

    this.publish(this.topicForUser(ticket.userId), event);
    this.publish(this.topicForTicket(ticket._id), event);
    if (ticket.sessionId) {
      this.publish(this.topicForSession(ticket.sessionId), event);
    }
  },

  publishSession(session: LiveSession): void {
    const event = {
      type: "session_update" as const,
      session: serializeSession(session),
      timestamp: new Date().toISOString(),
    };

    for (const participant of session.participants) {
      this.publish(this.topicForUser(participant), event);
    }
    this.publish(this.topicForSession(session.sessionId), event);
  },

  /** Tells the app to ask who said hello. */
  publishHello(userId: ObjectId): void {
    this.publish(this.topicForUser(userId), { type: "hello", timestamp: new Date().toISOString() });
  },

  /** An invitation to a call came, changed or is gone. The app asks what there is now. */
  publishPlans(userId: ObjectId): void {
    this.publish(this.topicForUser(userId), { type: "plans", timestamp: new Date().toISOString() });
  },

  /** Tells the app to get its matches again. */
  publishMatch(userId: ObjectId): void {
    this.publish(this.topicForUser(userId), { type: "match", timestamp: new Date().toISOString() });
  },

  /** So a message shows up without the other person having to ask for it. */
  publishMessage(message: MessageListItem): void {
    const event = { type: "message" as const, message, timestamp: new Date().toISOString() };
    for (const recipient of message.recipientIds) {
      this.publish(this.topicForUser(recipient), event);
    }
  },

  /** A reaction, or a message that was unsent. Also for the other devices of whoever did it. */
  publishMessageUpdate(updated: MessageListItem): void {
    const event = { type: "message_update" as const, updated, timestamp: new Date().toISOString() };
    for (const userId of [updated.senderId, ...updated.recipientIds]) {
      this.publish(this.topicForUser(userId), event);
    }
  },

  publishChat(
    type: "read" | "typing",
    to: ObjectId[],
    chat: NonNullable<LiveMatchEvent["chat"]>,
  ): void {
    for (const userId of to) {
      this.publish(this.topicForUser(userId), { type, chat, timestamp: new Date().toISOString() });
    }
  },

  reset(): void {
    subscribers.clear();
    this.relay = undefined;
  },
};

export function serializeTicket(ticket: LiveMatchTicket) {
  return {
    id: ticket._id.toString(),
    userId: ticket.userId.toString(),
    status: ticket.status,
    mode: ticket.mode,
    to: ticket.to?.toString(),
    powerHour: ticket.powerHour ?? false,
    reservationId: ticket.reservationId?.toString(),
    matchedTicketId: ticket.matchedTicketId?.toString(),
    sessionId: ticket.sessionId,
    expiresAt: ticket.expiresAt,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  };
}

export function serializeSession(session: LiveSession) {
  return {
    id: session._id.toString(),
    sessionId: session.sessionId,
    roomName: session.roomName,
    participants: session.participants.map((id) => id.toString()),
    ticketIds: session.ticketIds.map((id) => id.toString()),
    reservationIds: session.reservationIds.map((id) => id.toString()),
    status: session.status,
    billingStatus: session.billingStatus,
    powerHour: session.powerHour ?? false,
    mode: session.mode ?? "interests",
    interest: session.interest,
    joinedParticipants: session.joinedParticipants.map((id) => id.toString()),
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    durationSeconds: session.durationSeconds,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

// Made with Bob
