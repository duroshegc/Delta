/**
 * Live Match Service
 * Creates live match tickets, pairs compatible users, and manages session state.
 */

import { ObjectId, type Collection, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";
import type {
  LiveDecision,
  LiveMatchMode,
  LiveMatchTicket,
  LiveSession,
  LiveSessionEvent,
} from "../types/live-match";
import { WalletService } from "./wallet-service";
import { LiveKitService } from "./livekit-service";
import { liveMatchEvents } from "./live-match-events";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";
import { ChatService, RING_MS } from "./chat-service";
import { buildParticipantKey, MatchingService } from "./matching-service";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";

export const LIVE_MATCH_COST = 10;
const TICKET_TTL_SECONDS = 120;
/** The app asks every 4 seconds. Silence means it was closed or lost its connection. */
const SEARCH_SILENCE_MS = 12 * 1000;
/** Don't put the same two people together again straight away. */
const REMATCH_COOLDOWN_MS = 5 * 60 * 1000;
/** How long after a call someone can still add the other person. */
const DECISION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** An open call older than this lost its ending somewhere; ignore it. */
const LONGEST_CALL_MS = 4 * 60 * 60 * 1000;
const ROOM_PREFIX = "delta-live-";
const OPEN_SESSION_STATUSES: LiveSession["status"][] = ["created", "waiting", "active"];

interface SearchInput {
  userId: ObjectId;
  mode?: LiveMatchMode;
  region: string;
  intent: Profile["intent"];
  interests: string[];
  idempotencyKey: string;
}

export interface LiveConnection {
  /** The caller's own choice */
  decision: LiveDecision | null;
  /** Set once both people added each other */
  matchId: string | null;
}

export interface LiveKitEvent {
  id?: string;
  event: string;
  roomName?: string;
  identity?: string;
}

export class LiveMatchService {
  private ticketsCollection: Collection<LiveMatchTicket>;
  private sessionsCollection: Collection<LiveSession>;
  private eventsCollection: Collection<LiveSessionEvent>;
  private profilesCollection: Collection<Profile>;
  private walletService: WalletService;
  private liveKitService: LiveKitService;

  constructor(private db: Db) {
    this.ticketsCollection = db.collection<LiveMatchTicket>(
      COLLECTIONS.LIVE_MATCH_TICKETS,
    );
    this.sessionsCollection = db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS);
    this.eventsCollection = db.collection<LiveSessionEvent>(
      COLLECTIONS.LIVE_SESSION_EVENTS,
    );
    this.profilesCollection = db.collection<Profile>(COLLECTIONS.PROFILES);
    this.walletService = new WalletService(db);
    this.liveKitService = new LiveKitService();
  }

  async search(input: SearchInput): Promise<{
    ticket: LiveMatchTicket;
    session?: LiveSession;
  }> {
    const mode = input.mode ?? "interests";
    // Random calls are free because nobody chooses: not even by interest.
    const interests = mode === "random" ? [] : input.interests;
    if (mode === "interests" && interests.length === 0) {
      throw new ValidationError("Pick at least one interest");
    }
    const poolKeys = buildPoolKeys(mode, input.region, input.intent, interests);

    const existingTicket = await this.ticketsCollection.findOne({
      userId: input.userId,
      status: "searching",
    });
    if (existingTicket) {
      if (
        existingTicket.expiresAt > new Date() &&
        existingTicket.poolKeys.join() === poolKeys.join()
      ) {
        return this.getStatus(input.userId, existingTicket._id);
      }
      // Left over from a different search.
      await this.closeTicket(existingTicket, "cancelled", "live-match-replaced");
    }

    const profile = await this.profilesCollection.findOne({
      userId: input.userId,
      visibility: "active",
    });

    if (!profile) {
      throw new ValidationError("Please complete your profile before live matching");
    }
    await new SafetyService(this.db).assertCanLiveMatch(input.userId);

    const reservationId =
      mode === "random"
        ? undefined
        : (
            await this.walletService.createReservation({
              userId: input.userId,
              amount: LIVE_MATCH_COST,
              action: "live_match",
              idempotencyKey: `live-match:${input.idempotencyKey}`,
              ttlSeconds: TICKET_TTL_SECONDS + 60,
            })
          ).reservation._id;
    const now = new Date();
    const ticket: Omit<LiveMatchTicket, "_id"> = {
      userId: input.userId,
      status: "searching",
      mode,
      region: input.region,
      intent: input.intent,
      interests,
      poolKeys,
      ...(reservationId ? { reservationId } : {}),
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + TICKET_TTL_SECONDS * 1000),
      createdAt: now,
      updatedAt: now,
    };
    const { insertedId } = await this.ticketsCollection.insertOne(ticket as LiveMatchTicket);
    const createdTicket = (await this.ticketsCollection.findOne({ _id: insertedId }))!;

    let session: LiveSession | null;
    try {
      session = await this.tryToPair(createdTicket);
    } catch (error) {
      await this.closeTicket(createdTicket, "cancelled", "live-match-failed");
      throw error;
    }
    const updatedTicket = (await this.ticketsCollection.findOne({ _id: insertedId }))!;
    if (!session) liveMatchEvents.publishTicket(updatedTicket);
    return { ticket: updatedTicket, session: session ?? undefined };
  }

  async cancel(input: {
    userId: ObjectId;
    ticketId: ObjectId;
    idempotencyKey: string;
  }): Promise<LiveMatchTicket> {
    const ticket = await this.ticketsCollection.findOne({ _id: input.ticketId });

    if (!ticket) {
      throw new NotFoundError("Live match ticket");
    }

    if (!ticket.userId.equals(input.userId)) {
      throw new AuthorizationError("You can only cancel your own live match ticket");
    }

    if (ticket.status !== "searching") {
      throw new ConflictError(`Ticket is already ${ticket.status}`);
    }

    if (!(await this.closeTicket(ticket, "cancelled", `live-match-cancel:${input.idempotencyKey}`))) {
      throw new ConflictError("Ticket is no longer searching");
    }

    const updatedTicket = (await this.ticketsCollection.findOne({ _id: ticket._id }))!;
    liveMatchEvents.publishTicket(updatedTicket);
    return updatedTicket;
  }

  /** Stops a search and gives the delts back. False when it already found someone. */
  private async closeTicket(
    ticket: LiveMatchTicket,
    status: "cancelled",
    reason: string,
  ): Promise<boolean> {
    const closed = await this.ticketsCollection.findOneAndUpdate(
      { _id: ticket._id, status: "searching" },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!closed) return false;
    if (ticket.reservationId) {
      await this.walletService.releaseReservation(
        ticket.userId,
        ticket.reservationId,
        `${reason}:${ticket._id.toString()}`,
      );
    }
    return true;
  }

  async getStatus(userId: ObjectId, ticketId: ObjectId): Promise<{
    ticket: LiveMatchTicket;
    session?: LiveSession;
  }> {
    let ticket = await this.ticketsCollection.findOne({ _id: ticketId });

    if (!ticket) {
      throw new NotFoundError("Live match ticket");
    }

    if (!ticket.userId.equals(userId)) {
      throw new AuthorizationError("You can only view your own live match ticket");
    }

    // Two people who start at the same moment can miss each other, so every
    // check looks again.
    if (ticket.status === "searching" && ticket.expiresAt > new Date()) {
      await this.ticketsCollection.updateOne(
        { _id: ticketId },
        { $set: { lastSeenAt: new Date() } },
      );
      await this.tryToPair(ticket);
      ticket = (await this.ticketsCollection.findOne({ _id: ticketId }))!;
    }

    const session = ticket.sessionId
      ? await this.sessionsCollection.findOne({ sessionId: ticket.sessionId })
      : undefined;

    return { ticket, session: session || undefined };
  }

  /** Calls the other person in a chat. Free, since they already matched. */
  async call(userId: ObjectId, conversationId: ObjectId): Promise<LiveSession> {
    const chat = new ChatService(this.db);
    const conversation = await chat.requireOpenChat(userId, conversationId);
    await new SafetyService(this.db).assertCanLiveMatch(userId);
    const calleeId = conversation.participants.find((id) => !id.equals(userId))!;

    const now = new Date();
    const open = (
      await this.sessionsCollection
        .find({
          participants: calleeId,
          status: { $in: OPEN_SESSION_STATUSES },
          createdAt: { $gte: new Date(now.getTime() - LONGEST_CALL_MS) },
        })
        .toArray()
    ).filter((s) => s.status === "active" || now.getTime() - s.createdAt.getTime() < RING_MS);
    // They may be calling us at this very moment: join them.
    const ours = open.find(
      (s) => s.mode === "direct" && s.participants.some((id) => id.equals(userId)),
    );
    if (ours) return ours;
    if (open.length > 0) throw new ConflictError("They are on another call right now");

    const sessionId = new ObjectId().toString();
    const roomName = `${ROOM_PREFIX}${sessionId}`;
    await this.liveKitService.ensureRoom(roomName);
    await this.sessionsCollection.insertOne({
      sessionId,
      roomName,
      participants: [userId, calleeId],
      ticketIds: [],
      reservationIds: [],
      status: "created",
      billingStatus: "free",
      mode: "direct",
      conversationId: conversation._id,
      joinedParticipants: [],
      createdAt: now,
      updatedAt: now,
    } as Omit<LiveSession, "_id"> as LiveSession);
    await this.recordEvent(sessionId, "session_created", userId, { mode: "direct" });
    await chat.recordCall(conversation, userId, sessionId);

    const created = (await this.sessionsCollection.findOne({ sessionId }))!;
    liveMatchEvents.publishSession(created);
    const caller = await this.db.collection(COLLECTIONS.PROFILES).findOne({ userId });
    new PushService(this.db).notify(calleeId, {
      kind: "liveMatch",
      title: `${caller?.displayName ?? "Your match"} is calling`,
      body: "Open Delta to answer",
      route: "/matches",
      ttlSeconds: RING_MS / 1000,
    });
    return created;
  }

  /** The call that is ringing for this person right now, if any. */
  async getIncomingCall(userId: ObjectId): Promise<{
    session: LiveSession;
    conversationId: string;
    caller: { userId: string; displayName: string; photoUrl?: string };
  } | null> {
    const ringing = await this.sessionsCollection
      .find({
        participants: userId,
        mode: "direct",
        status: { $in: ["created", "waiting"] },
        createdAt: { $gte: new Date(Date.now() - RING_MS) },
      })
      .toArray();
    const session = ringing.find(
      (s) =>
        !s.participants[0]!.equals(userId) &&
        !s.joinedParticipants.some((id) => id.equals(userId)),
    );
    if (!session) return null;

    const callerId = session.participants[0]!;
    const caller = await new ChatService(this.db).getConversationProfileSummary(callerId);
    if (!caller || !session.conversationId) return null;
    return {
      session,
      conversationId: session.conversationId.toString(),
      caller: {
        userId: caller.userId,
        displayName: caller.displayName,
        photoUrl: caller.photoUrl,
      },
    };
  }

  async createParticipantToken(userId: ObjectId, sessionId: string) {
    const session = await this.sessionsCollection.findOne({ sessionId });

    if (!session) {
      throw new NotFoundError("Live session");
    }

    if (!session.participants.some((participant) => participant.equals(userId))) {
      throw new AuthorizationError("You can only join your own live session");
    }

    if (!OPEN_SESSION_STATUSES.includes(session.status)) {
      throw new ConflictError("This call has already ended");
    }

    return this.liveKitService.createParticipantToken({
      roomName: session.roomName,
      userId: userId.toString(),
    });
  }

  /** Applies a verified LiveKit webhook event. Returns null when it is irrelevant. */
  async handleLiveKitEvent(event: LiveKitEvent): Promise<LiveSession | null> {
    const { roomName, identity } = event;
    if (!roomName?.startsWith(ROOM_PREFIX) || !identity || !ObjectId.isValid(identity)) {
      return null;
    }

    const input = {
      sessionId: roomName.slice(ROOM_PREFIX.length),
      userId: new ObjectId(identity),
      payload: { event: event.event, id: event.id },
    };
    switch (event.event) {
      case "participant_joined":
        return this.handleParticipantJoined(input);
      // Not "participant_connection_aborted": that is one failed attempt, and the
      // app tries again. The join timeout covers people who never make it.
      case "participant_left":
        return this.handleParticipantLeft(input);
      default:
        return null;
    }
  }

  async handleParticipantJoined(input: {
    sessionId: string;
    userId: ObjectId;
    payload?: Record<string, unknown>;
  }): Promise<LiveSession> {
    const session = await this.sessionsCollection.findOne({
      sessionId: input.sessionId,
    });

    if (!session) {
      throw new NotFoundError("Live session");
    }

    if (!session.participants.some((participant) => participant.equals(input.userId))) {
      throw new AuthorizationError("Participant is not part of this session");
    }

    // A late join must not revive a session that has already ended.
    if (!OPEN_SESSION_STATUSES.includes(session.status)) {
      return session;
    }

    // Both people usually join within the same moment, so add each one
    // atomically and decide the status from what is stored afterwards.
    const now = new Date();
    await this.sessionsCollection.updateOne(
      { _id: session._id, status: { $in: OPEN_SESSION_STATUSES } },
      {
        $addToSet: { joinedParticipants: input.userId },
        $set: { updatedAt: now },
      },
    );
    const current = (await this.sessionsCollection.findOne({ _id: session._id }))!;
    const everyoneJoined =
      dedupeObjectIds(current.joinedParticipants).length === current.participants.length;
    await this.sessionsCollection.updateOne(
      {
        _id: session._id,
        status: { $in: everyoneJoined ? OPEN_SESSION_STATUSES : ["created"] },
      },
      {
        $set: everyoneJoined
          ? { status: "active", startedAt: current.startedAt || now }
          : { status: "waiting" },
      },
    );
    await this.recordEvent(input.sessionId, "participant_joined", input.userId, input.payload);

    const updated = (await this.sessionsCollection.findOne({ _id: session._id }))!;
    if (updated.status === "active" && updated.billingStatus === "reserved") {
      await this.settleSessionReservations(updated);
      const settled = (await this.sessionsCollection.findOne({ _id: session._id }))!;
      liveMatchEvents.publishSession(settled);
      return settled;
    }

    liveMatchEvents.publishSession(updated);
    return updated;
  }

  /**
   * Says whether to stay in touch with the other person. When both add each
   * other they become a match and can write to each other.
   */
  async decide(
    userId: ObjectId,
    sessionId: string,
    decision: LiveDecision,
  ): Promise<LiveConnection> {
    const { session, otherUserId } = await this.requireCall(userId, sessionId);
    if (!session.startedAt) {
      throw new ConflictError("You can add someone once you have met");
    }
    if (Date.now() - session.startedAt.getTime() > DECISION_WINDOW_MS) {
      throw new ConflictError("This call was too long ago");
    }
    if (decision === "add") {
      await new SafetyService(this.db).assertUsersCanInteract(userId, otherUserId);
    }

    const updated = await this.sessionsCollection.findOneAndUpdate(
      { _id: session._id },
      { $set: { [`decisions.${userId.toString()}`]: decision } },
      { returnDocument: "after" },
    );
    if (updated?.participants.every((id) => updated.decisions?.[id.toString()] === "add")) {
      await new MatchingService(this.db).matchAfterCall(userId, otherUserId);
    }
    return this.getConnection(userId, sessionId);
  }

  /** Where the two people stand. Says nothing about the other one's choice. */
  async getConnection(userId: ObjectId, sessionId: string): Promise<LiveConnection> {
    const { session, otherUserId } = await this.requireCall(userId, sessionId);
    const match = await this.db.collection<Match>(COLLECTIONS.MATCHES).findOne({
      participantKey: buildParticipantKey(userId, otherUserId),
      status: "active",
    });
    return {
      decision: session.decisions?.[userId.toString()] ?? null,
      matchId: match?._id.toString() ?? null,
    };
  }

  private async requireCall(userId: ObjectId, sessionId: string) {
    const session = await this.sessionsCollection.findOne({ sessionId });
    if (!session) {
      throw new NotFoundError("Live session");
    }
    if (!session.participants.some((participant) => participant.equals(userId))) {
      throw new AuthorizationError("This is not your call");
    }
    const otherUserId = session.participants.find((id) => !id.equals(userId))!;
    return { session, otherUserId };
  }

  /** Turns down a call before joining it, or leaves it. */
  async leave(userId: ObjectId, sessionId: string): Promise<LiveSession> {
    const session = await this.sessionsCollection.findOne({ sessionId });
    if (!session) {
      throw new NotFoundError("Live session");
    }
    if (!session.participants.some((participant) => participant.equals(userId))) {
      throw new AuthorizationError("You can only leave your own live session");
    }
    return this.handleParticipantLeft({ sessionId, userId, payload: { event: "declined" } });
  }

  async handleParticipantLeft(input: {
    sessionId: string;
    userId: ObjectId;
    payload?: Record<string, unknown>;
  }): Promise<LiveSession> {
    const session = await this.sessionsCollection.findOne({
      sessionId: input.sessionId,
    });

    if (!session) {
      throw new NotFoundError("Live session");
    }

    const now = new Date();
    await this.recordEvent(input.sessionId, "participant_left", input.userId, input.payload);

    if (!OPEN_SESSION_STATUSES.includes(session.status)) {
      return session;
    }

    // Someone left before the call started: nobody pays for it.
    const refund = session.status !== "active" && session.billingStatus === "reserved";
    if (refund) {
      await this.releaseSessionReservations(session, "live-session-left");
    }

    const durationSeconds = session.startedAt
      ? Math.max(0, Math.round((now.getTime() - session.startedAt.getTime()) / 1000))
      : 0;
    await this.sessionsCollection.updateOne(
      { _id: session._id },
      {
        $set: {
          status: "completed",
          ...(refund ? { billingStatus: "refunded" as const } : {}),
          endedAt: now,
          durationSeconds,
          updatedAt: now,
        },
      },
    );
    // Calls are one-to-one, so don't leave the other person in an empty room.
    await this.liveKitService.closeRoom(session.roomName);

    const updated = (await this.sessionsCollection.findOne({ _id: session._id }))!;
    liveMatchEvents.publishSession(updated);
    return updated;
  }

  /** Pairs a searching ticket with the person who has waited longest, if any. */
  private async tryToPair(ticket: LiveMatchTicket): Promise<LiveSession | null> {
    const now = new Date();
    const [candidates, blocked, recent] = await Promise.all([
      this.ticketsCollection
        .find({
          status: "searching",
          poolKeys: { $in: ticket.poolKeys },
          expiresAt: { $gt: now },
          lastSeenAt: { $gt: new Date(now.getTime() - SEARCH_SILENCE_MS) },
        })
        .sort({ createdAt: 1 })
        .toArray(),
      new SafetyService(this.db).getBlockedUserIds(ticket.userId),
      this.sessionsCollection
        .find({
          participants: ticket.userId,
          createdAt: { $gte: new Date(now.getTime() - REMATCH_COOLDOWN_MS) },
        })
        .toArray(),
    ]);
    // Includes the searcher, who takes part in all of their own calls.
    const avoid = new Set(
      [ticket.userId, ...blocked, ...recent.flatMap((s) => s.participants)].map(String),
    );

    for (const candidate of candidates) {
      if (avoid.has(candidate.userId.toString())) continue;
      const sessionId = new ObjectId().toString();
      const claimed = await this.claimPair(ticket, candidate, sessionId);
      if (claimed === "self-taken") {
        return null;
      }
      if (claimed) return this.createSession(ticket, candidate, sessionId);
    }
    return null;
  }

  /**
   * Takes both tickets out of the search, or neither. Everyone claims the lower
   * id first, so two people who pick each other cannot block one another.
   */
  private async claimPair(
    ticket: LiveMatchTicket,
    candidate: LiveMatchTicket,
    sessionId: string,
  ): Promise<boolean | "self-taken"> {
    const claim = (own: LiveMatchTicket, other: LiveMatchTicket) =>
      this.ticketsCollection.findOneAndUpdate(
        { _id: own._id, status: "searching" },
        {
          $set: {
            status: "matched",
            sessionId,
            matchedTicketId: other._id,
            updatedAt: new Date(),
          },
        },
        { returnDocument: "after" },
      );

    const [first, second] = [ticket, candidate].sort((a, b) =>
      a._id.toString().localeCompare(b._id.toString()),
    ) as [LiveMatchTicket, LiveMatchTicket];
    if (!(await claim(first, second))) return first === ticket ? "self-taken" : false;
    if (await claim(second, first)) return true;

    await this.reopenTickets(sessionId);
    return second === ticket ? "self-taken" : false;
  }

  private async reopenTickets(sessionId: string): Promise<void> {
    await this.ticketsCollection.updateMany(
      { sessionId },
      {
        $set: { status: "searching", updatedAt: new Date() },
        $unset: { sessionId: "", matchedTicketId: "" },
      },
    );
  }

  private async createSession(
    ticketA: LiveMatchTicket,
    ticketB: LiveMatchTicket,
    sessionId: string,
  ): Promise<LiveSession> {
    const now = new Date();
    const mode = ticketA.mode ?? "interests";
    const commonInterest = ticketA.interests.find((interest) =>
      ticketB.interests.includes(interest),
    );
    const roomName = `${ROOM_PREFIX}${sessionId}`;
    try {
      await this.liveKitService.ensureRoom(roomName);
    } catch (error) {
      await this.reopenTickets(sessionId);
      throw error;
    }

    const session: Omit<LiveSession, "_id"> = {
      sessionId,
      roomName,
      participants: [ticketA.userId, ticketB.userId],
      ticketIds: [ticketA._id, ticketB._id],
      // Same order as the participants. Empty when the call is free.
      reservationIds: [ticketA, ticketB].flatMap((t) => t.reservationId ?? []),
      status: "created",
      billingStatus: mode === "random" ? "free" : "reserved",
      mode,
      region: ticketA.region,
      intent: ticketA.intent,
      interest: commonInterest,
      joinedParticipants: [],
      createdAt: now,
      updatedAt: now,
    };

    const result = await this.sessionsCollection.insertOne(session as LiveSession);
    await this.recordEvent(sessionId, "session_created", undefined, {
      ticketIds: [ticketA._id.toString(), ticketB._id.toString()],
    });

    const created = (await this.sessionsCollection.findOne({ _id: result.insertedId }))!;
    for (const { _id } of [ticketA, ticketB]) {
      const matched = await this.ticketsCollection.findOne({ _id });
      if (matched) liveMatchEvents.publishTicket(matched, created);
    }
    liveMatchEvents.publishSession(created);
    return created;
  }

  private async releaseSessionReservations(
    session: LiveSession,
    reason: string,
  ): Promise<void> {
    for (const [index, reservationId] of session.reservationIds.entries()) {
      try {
        await this.walletService.releaseReservation(
          session.participants[index]!,
          reservationId,
          `${reason}:${session.sessionId}:${reservationId.toString()}`,
        );
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }
  }

  private async settleSessionReservations(session: LiveSession): Promise<void> {
    for (const reservationId of session.reservationIds) {
      const userId = session.participants[session.reservationIds.indexOf(reservationId)]!;
      try {
        await this.walletService.settleReservation(
          userId,
          reservationId,
          `live-session-settle:${session.sessionId}:${reservationId.toString()}`,
        );
      } catch (error) {
        // The other participant's join event already settled it.
        if (!(error instanceof ConflictError)) throw error;
      }
    }

    await this.sessionsCollection.updateOne(
      { _id: session._id },
      {
        $set: {
          billingStatus: "settled",
          updatedAt: new Date(),
        },
      },
    );
  }

  private async recordEvent(
    sessionId: string,
    type: string,
    userId?: ObjectId,
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.eventsCollection.insertOne({
      sessionId,
      type,
      userId,
      payload,
      createdAt: new Date(),
    } as LiveSessionEvent);
  }
}

export function buildPoolKeys(
  mode: LiveMatchMode,
  region: string,
  intent: string,
  interests: string[],
): string[] {
  const pool = `pool:${region.toLowerCase()}`;
  if (mode === "random") return [`${pool}:random`];
  return interests.map((interest) => `${pool}:${intent}:${interest.trim().toLowerCase()}`);
}

function dedupeObjectIds(ids: ObjectId[]): ObjectId[] {
  const map = new Map<string, ObjectId>();
  for (const id of ids) {
    map.set(id.toString(), id);
  }
  return Array.from(map.values());
}

// Made with Bob
