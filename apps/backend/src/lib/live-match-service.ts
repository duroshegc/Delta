/**
 * Live Match Service
 * Creates live match tickets, pairs compatible users, and manages session state.
 */

import { ObjectId, type Collection, type ClientSession, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Like, Match } from "../types/matching";
import type { Profile } from "../types/profile";
import type {
  LiveAvailability,
  LiveDecision,
  LiveMatchMode,
  LiveMatchTicket,
  LiveSession,
  LiveSessionEvent,
} from "../types/live-match";
import { WalletService } from "./wallet-service";
import { env } from "../config/env";
import { powerHourAt, type PowerHour } from "./power-hour";
import { LiveKitService } from "./livekit-service";
import { liveMatchEvents } from "./live-match-events";
import { logger } from "../config/logger";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";
import { ChatService, RING_MS } from "./chat-service";
import { calculateAge, calculateDistance, hasKnownLocation, profileCountry } from "./profile-service";
import { datingIntentSchema } from "../schemas/common";
import { languageSignal, shareLanguage } from "./languages";
import { connectionSignals, reciprocalScores } from "./recommendations";
import { relatedInterests } from "./related-interests";
import { isNewcomer, mutualLift, policyFor, SMALL_CALL_POOL, type Calibration } from "./matching-policy";
import { goesWithout, scoreOf, weightsFor, type Arm, type CallSignals, type Trials, type Values } from "./ranking-model";
import { personalWeights } from "./personal-weights";
import { callParty, meetsDealbreakers } from "./dealbreakers";
import { trip } from "./travel";
import { interestKey, interestSimilarities } from "./interest-model";
import { callHistory, conversationFit, type CallExperience } from "./conversation-fit";
import { bestPartner, MAX_PARTNERS, scarcity, unavailablePairs } from "./queue-pairing";
import { buildParticipantKey, MatchingService } from "./matching-service";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";

export const LIVE_MATCH_COST = 10;
/** A random call once the free ones of the day are used up */
export const EXTRA_RANDOM_COST = 3;
export const FREE_RANDOM_CALLS = 5;
export const FREE_RANDOM_CALLS_FIRST_DAY = 10;

export const currentPowerHour = (now = new Date()) =>
  powerHourAt(now, env.POWER_HOUR, env.POWER_HOUR_TIMEZONE);

const TICKET_TTL_SECONDS = 120;
/** The app asks every 4 seconds. Silence means it was closed or lost its connection. */
const SEARCH_SILENCE_MS = 12 * 1000;
/** Don't put the same two people together again straight away. */
const REMATCH_COOLDOWN_MS = 5 * 60 * 1000;
/** Someone who was skipped comes up again only if nobody else is there. */
const SKIPPED_MS = 7 * 24 * 60 * 60 * 1000;
/** At busy times a surprise call may wait this long for a better match, one check of the app. */
const HOLD_MS = 4_000;
/** How long a surprise call looks for someone who speaks a common language. */
const LANGUAGE_HOLD_MS = 8_000;
/** Busy: this many searches a minute, so that someone else is likely to turn up. */
const BUSY_SEARCHES = 20;
/** How long after a call someone can still add the other person. */
const DECISION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** An open call older than this lost its ending somewhere; ignore it. */
const LONGEST_CALL_MS = 4 * 60 * 60 * 1000;
/** How long a surprise call rings before the next person is tried. */
const SURPRISE_RING_MS = 20 * 1000;
/** The rest after "Not now". */
const QUIET_MS = 2 * 60 * 1000;
const ROOM_PREFIX = "delta-live-";
const OPEN_SESSION_STATUSES: LiveSession["status"][] = ["created", "waiting", "active"];

// A live search lasts two minutes. Never use an old discovery location
// or count an unrelated profile edit as a new device fix.
const MAX_LOCATION_AGE_MS = 5 * 60_000;
type LiveProfile = Pick<Profile, "userId" | "gender" | "lookingFor" | "ageRange" |
  "dateOfBirth" | "location" | "locationUpdatedAt" | "maxDistance" | "country" |
  "countryProvided" | "city" | "intent" | "interests" | "languages" | "dealbreakers">;

function freshLocation(profile: LiveProfile, now: Date): boolean {
  const age = now.getTime() - (profile.locationUpdatedAt?.getTime() ?? 0);
  return age >= 0 && age <= MAX_LOCATION_AGE_MS && hasKnownLocation(profile.location);
}

function accepts(viewer: LiveProfile, other: LiveProfile): boolean {
  const age = calculateAge(other.dateOfBirth);
  return age >= 18 && age >= viewer.ageRange?.min && age <= viewer.ageRange?.max
    && viewer.lookingFor?.includes(other.gender);
}

function compatible(a: LiveProfile, b: LiveProfile): boolean {
  if (!accepts(a, b) || !accepts(b, a)) return false;
  const [lonA, latA] = a.location.coordinates;
  const [lonB, latB] = b.location.coordinates;
  const limit = Math.min(a.maxDistance, b.maxDistance);
  return limit > 0 && calculateDistance(latA, lonA, latB, lonB, false) <= limit;
}

/** Random calls take no preferences into account, except those someone made a dealbreaker. */
const mayMeet = (a: LiveProfile, b: LiveProfile, now: Date) =>
  meetsDealbreakers(callParty(a, now), callParty(b, now));

/** Whether either of them pays for this call. During Power Hour nobody does. */
const isPaid = (a: LiveMatchTicket, b: LiveMatchTicket) =>
  !a.powerHour && !b.powerHour && Boolean(a.reservationId || b.reservationId);

/** Someone is on a call already, or about to be. Found while starting another one. */
class OnCallError extends ConflictError {
  constructor(readonly members: Set<string>) {
    super("They are on another call right now");
  }
}

interface SearchInput {
  userId: ObjectId;
  agreedCost?: number;
  mode?: LiveMatchMode;
  scope?: "country" | "worldwide";
  interests: string[];
  idempotencyKey: string;
}

export interface CallerHint {
  age: number;
  city?: string;
  country?: string;
  intent?: string;
  interests: string[];
  languages: string[];
  verified: boolean;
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
  private availabilityCollection: Collection<LiveAvailability>;
  private profilesCollection: Collection<Profile>;
  private walletService: WalletService;
  private liveKitService: LiveKitService;

  constructor(
    private db: Db,
    private powerHour: () => PowerHour | null = currentPowerHour,
  ) {
    this.ticketsCollection = db.collection<LiveMatchTicket>(
      COLLECTIONS.LIVE_MATCH_TICKETS,
    );
    this.sessionsCollection = db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS);
    this.eventsCollection = db.collection<LiveSessionEvent>(
      COLLECTIONS.LIVE_SESSION_EVENTS,
    );
    this.availabilityCollection = db.collection<LiveAvailability>(
      COLLECTIONS.LIVE_AVAILABILITY,
    );
    this.profilesCollection = db.collection<Profile>(COLLECTIONS.PROFILES);
    this.walletService = new WalletService(db);
    this.liveKitService = new LiveKitService();
  }

  async allowance(userId: ObjectId, now = new Date(), session?: ClientSession) {
    // UTC keeps the reset stable when travelling or changing device settings.
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    const account = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId },
      { projection: { createdAt: 1 }, session });
    const limit = account?.createdAt >= start ? FREE_RANDOM_CALLS_FIRST_DAY : FREE_RANDOM_CALLS;
    const used = await this.sessionsCollection.countDocuments({
      mode: "random", participants: userId, startedAt: { $gte: start }, powerHour: { $ne: true },
      answeredBy: { $ne: userId },
    }, { session });
    return {
      limit,
      left: Math.max(0, limit - used),
      resetsAt: new Date(+start + 86400000),
      powerHour: this.powerHour(),
    };
  }

  async search(input: SearchInput): Promise<{
    ticket: LiveMatchTicket;
    session?: LiveSession;
  }> {
    const mode = input.mode ?? "interests";
    // Worldwide random matching never applies paid filters.
    const interests = mode === "random" ? [] : input.interests;
    if (mode === "interests" && interests.length === 0) {
      throw new ValidationError("Pick at least one interest");
    }
    const profile = await this.profilesCollection.findOne({
      userId: input.userId,
      visibility: "active",
    });

    if (!profile) {
      throw new ValidationError("Please complete your profile before live matching");
    }
    await new SafetyService(this.db).assertCanLiveMatch(input.userId);

    if (!(calculateAge(profile.dateOfBirth) >= 18)) {
      throw new ValidationError("Live calls require an adult profile");
    }
    if (mode !== "random" && !freshLocation(profile, new Date())) {
      throw new ValidationError("Update your device location before starting a live search.");
    }
    const country = profileCountry(profile);
    if (mode !== "random" && input.scope === "country" && !country) {
      throw new ValidationError("Update your location or choose Across borders.");
    }
    if (mode === "random" && profile.dealbreakers?.includes("distance") && !callParty(profile).place) {
      throw new ValidationError("Share your location, or turn off your distance dealbreaker, before calling.");
    }
    const region = mode === "random" || input.scope === "worldwide" ? "worldwide" : country ?? "worldwide";
    const preference = datingIntentSchema.safeParse(profile.intent);
    if (!preference.success) {
      throw new ValidationError("Choose what you are looking for in your profile before calling.");
    }
    const intent = preference.data;
    const poolKeys = buildPoolKeys(mode, region, intent, interests);

    const active = await this.sessionsCollection.findOne({
      participants: input.userId, status: "active", createdAt: { $gte: new Date(Date.now() - LONGEST_CALL_MS) },
    });
    if (active) throw new ConflictError("Finish your other call first");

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

    const powerHour = this.powerHour()?.active ?? false;
    const cost = powerHour
      ? 0
      : mode === "interests"
        ? LIVE_MATCH_COST
        : (await this.allowance(input.userId)).left
          ? 0
          : EXTRA_RANDOM_COST;
    // Never charge more than the app showed: Power Hour or the free calls may
    // have ended since. Older apps always show 10 delts for shared interests.
    if (cost > (input.agreedCost ?? (mode === "random" ? 0 : LIVE_MATCH_COST))) {
      throw new ConflictError(
        mode === "random"
          ? `Your free calls for today are used up. Another call costs ${cost} delts.`
          : `Power Hour has ended. This call costs ${cost} delts.`,
      );
    }
    const reservationId =
      cost === 0
        ? undefined
        : (
            await this.walletService.createReservation({
              userId: input.userId,
              amount: cost,
              action: "live_match",
              idempotencyKey: `live-match:${input.userId}:${input.idempotencyKey}`,
              ttlSeconds: TICKET_TTL_SECONDS + 60,
            })
          ).reservation._id;
    const now = new Date();
    const others = await this.ticketsCollection.countDocuments({
      status: "searching", poolKeys: { $in: poolKeys }, expiresAt: { $gt: now },
      lastSeenAt: { $gt: new Date(now.getTime() - SEARCH_SILENCE_MS) },
    }, { limit: SMALL_CALL_POOL });
    const ticket: Omit<LiveMatchTicket, "_id"> = {
      policy: policyFor(now),
      newcomer: isNewcomer(profile.createdAt, now),
      smallPool: others < SMALL_CALL_POOL,
      userId: input.userId,
      status: "searching",
      mode,
      region,
      intent,
      interests,
      poolKeys,
      ...(powerHour ? { powerHour } : {}),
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

  /** Before they take a break */
  async stopSearching(userId: ObjectId): Promise<void> {
    for (const ticket of await this.ticketsCollection.find({ userId, status: "searching" }).toArray()) {
      await this.closeTicket(ticket, "cancelled", "live-match-pause");
    }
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
      // People who are searching come first, then those who are open to a call.
      if (!(await this.tryToPair(ticket)) && ticket.mode === "random") {
        await this.ringSomeone(ticket);
      }
      ticket = (await this.ticketsCollection.findOne({ _id: ticketId }))!;
    }

    const session = ticket.sessionId
      ? await this.sessionsCollection.findOne({ sessionId: ticket.sessionId })
      : undefined;

    return { ticket, session: session || undefined };
  }

  /** Opens someone to surprise calls for a while. Zero minutes stops it. */
  async setAvailability(userId: ObjectId, minutes: number): Promise<Date | null> {
    if (minutes <= 0) {
      await this.availabilityCollection.deleteOne({ userId });
      return null;
    }
    await this.assertCanAnswer(userId);
    const now = new Date();
    const until = new Date(now.getTime() + minutes * 60_000);
    await this.availabilityCollection.updateOne(
      { userId },
      {
        $set: { until, lastSeenAt: now, updatedAt: now },
        $unset: { quietUntil: "" },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    return until;
  }

  /**
   * The app calls this every few seconds while it is open. `ready` means its
   * user is free; without it they are not rung.
   */
  async checkIn(userId: ObjectId, ready: boolean): Promise<{
    openUntil: Date | null;
    surprise: { ticketId: string; expiresAt: Date; caller: CallerHint | null } | null;
  }> {
    const now = new Date();
    const open = await this.availabilityCollection.findOne({ userId, until: { $gt: now } });
    if (!open) return { openUntil: null, surprise: null };
    if (!ready) return { openUntil: open.until, surprise: null };

    await this.availabilityCollection.updateOne({ _id: open._id }, { $set: { lastSeenAt: now } });
    const ring = open.ring && open.ring.expiresAt > now ? open.ring : null;
    const waiting = ring && (await this.waitingCaller(ring.ticketId, now));
    return {
      openUntil: open.until,
      surprise: waiting
        ? {
            ticketId: ring.ticketId.toString(),
            expiresAt: ring.expiresAt,
            caller: await this.callerHint(waiting.userId),
          }
        : null,
    };
  }

  /** What the other person is like, without a name or photo: those stay a surprise. */
  private async callerHint(userId: ObjectId): Promise<CallerHint | null> {
    const profile = await this.profilesCollection.findOne({ userId, visibility: "active" });
    if (!profile) return null;
    const { city, country } = trip(profile) ?? profile;
    return {
      age: calculateAge(profile.dateOfBirth),
      city,
      country,
      intent: profile.intent,
      interests: profile.interests ?? [],
      languages: profile.languages ?? [],
      verified: profile.verificationStatus === "verified",
    };
  }

  async declineSurprise(userId: ObjectId, ticketId: ObjectId): Promise<void> {
    await this.availabilityCollection.updateOne(
      { userId, "ring.ticketId": ticketId },
      { $set: { quietUntil: new Date(Date.now() + QUIET_MS) }, $unset: { ring: "" } },
    );
  }

  /** Free for the person who was rung, and not one of their free calls. */
  async answerSurprise(userId: ObjectId, ticketId: ObjectId): Promise<LiveSession> {
    await this.assertCanAnswer(userId);
    const now = new Date();
    // Taking the ring first means two taps cannot start two calls.
    const open = await this.availabilityCollection.findOneAndUpdate(
      { userId, until: { $gt: now }, "ring.ticketId": ticketId, "ring.expiresAt": { $gt: now } },
      { $unset: { ring: "" } },
      { returnDocument: "before" },
    );
    const caller = open && (await this.waitingCaller(ticketId, now));
    const gone = () => new ConflictError("They are no longer waiting. We'll let you know when someone else calls.");
    if (!caller) throw gone();
    if ((await this.peopleOnCalls([userId], now)).size) {
      throw new ConflictError("Finish your other call first");
    }
    const safety = new SafetyService(this.db);
    if (await safety.areKeptApart(userId, caller.userId)) throw gone();
    await safety.assertCanMatch(userId, caller.userId);
    // Either of them may have changed their profile since it rang.
    const [own, other] = await Promise.all([userId, caller.userId].map((id) =>
      this.profilesCollection.findOne({ userId: id, visibility: "active" })));
    if (!own || !other || !mayMeet(own, other, now) || shareLanguage(own.languages, other.languages) === false) throw gone();

    // In no pool, so that only this caller can be paired with it.
    const answer: Omit<LiveMatchTicket, "_id"> = {
      userId,
      status: "searching",
      mode: "random",
      answering: true,
      region: caller.region,
      intent: caller.intent,
      interests: [],
      poolKeys: [],
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SURPRISE_RING_MS),
      createdAt: now,
      updatedAt: now,
    };
    const { insertedId } = await this.ticketsCollection.insertOne(answer as LiveMatchTicket);
    const ticket = { ...answer, _id: insertedId } as LiveMatchTicket;
    const sessionId = new ObjectId().toString();
    try {
      if ((await this.claimPair(ticket, caller, sessionId)) !== true) throw gone();
      const ranking = open?.ring?.ranking;
      return await this.createSession(caller, ticket, sessionId, ranking?.arm ?? "standard", ranking?.signals, ranking?.trials);
    } catch (error) {
      await this.closeTicket(ticket, "cancelled", "surprise-call-failed");
      throw error;
    }
  }

  private async assertCanAnswer(userId: ObjectId): Promise<void> {
    const profile = await this.profilesCollection.findOne({ userId, visibility: "active" });
    if (!profile) {
      throw new ValidationError("Please complete your profile before live matching");
    }
    if (!(calculateAge(profile.dateOfBirth) >= 18)) {
      throw new ValidationError("Live calls require an adult profile");
    }
    await new SafetyService(this.db).assertCanLiveMatch(userId);
  }

  private waitingCaller(ticketId: ObjectId, now: Date): Promise<LiveMatchTicket | null> {
    return this.ticketsCollection.findOne({
      _id: ticketId,
      mode: "random",
      status: "searching",
      expiresAt: { $gt: now },
      lastSeenAt: { $gt: new Date(now.getTime() - SEARCH_SILENCE_MS) },
    });
  }

  private async peopleOnCalls(userIds: ObjectId[], now: Date, session?: ClientSession): Promise<Set<string>> {
    const sessions = await this.sessionsCollection
      .find({
        participants: { $in: userIds },
        status: { $in: OPEN_SESSION_STATUSES },
        createdAt: { $gte: new Date(now.getTime() - LONGEST_CALL_MS) },
      }, { session })
      .toArray();
    return new Set(
      sessions
        // One that never started and was not cleaned up yet holds nobody.
        .filter((s) => s.status === "active" ||
          now.getTime() - s.createdAt.getTime() < (s.mode === "direct" ? RING_MS : 60_000))
        .flatMap((s) => s.participants.map(String)),
    );
  }

  /**
   * One call at a time. Every new call writes to both profiles first, so of two
   * that start together one has to wait, and then sees the other.
   */
  private async admit(members: ObjectId[], sessionId: string, now: Date, tx: ClientSession): Promise<void> {
    for (const userId of [...members].sort((a, b) => String(a).localeCompare(String(b)))) {
      await this.profilesCollection.updateOne({ userId }, { $set: { lastRoom: sessionId } }, { session: tx });
    }
    const onCalls = await this.peopleOnCalls(members, now, tx);
    const busy = new Set(members.map(String).filter((id) => onCalls.has(id)));
    if (busy.size) throw new OnCallError(busy);
  }

  /** Rings one person who is open to surprise calls, and the next if they don't answer. */
  private async ringSomeone(ticket: LiveMatchTicket): Promise<void> {
    const now = new Date();
    const ringing = await this.availabilityCollection.findOne({ "ring.ticketId": ticket._id });
    if (ringing?.ring) {
      if (ringing.ring.expiresAt > now) return;
      // Nobody picked up, so they are not there after all.
      await this.availabilityCollection.deleteOne({
        _id: ringing._id,
        "ring.ticketId": ticket._id,
      });
    }

    const { avoid, skipped, blocked } = await this.peopleToAvoid(ticket, now);
    for (const id of [...skipped, ...(ticket.rung ?? []).map(String)]) avoid.add(id);
    const open = (
      await this.availabilityCollection
        .find({
          until: { $gt: now },
          lastSeenAt: { $gt: new Date(now.getTime() - SEARCH_SILENCE_MS) },
        })
        .sort({ lastSeenAt: -1 })
        .limit(200)
        .toArray()
    ).filter(
      (o) =>
        !avoid.has(String(o.userId)) &&
        !(o.quietUntil && o.quietUntil > now) &&
        !(o.ring && o.ring.expiresAt > now),
    );
    if (!open.length) return;

    const ids = open.map((o) => o.userId);
    const [onCalls, found] = await Promise.all([
      this.peopleOnCalls(ids, now),
      this.profilesCollection
        .find({ userId: { $in: [ticket.userId, ...ids] }, visibility: "active" })
        .toArray(),
    ]);
    const profiles = new Map<string, LiveProfile>(
      found.filter((p) => calculateAge(p.dateOfBirth) >= 18).map((p) => [String(p.userId), p]),
    );
    const viewer = profiles.get(String(ticket.userId));
    if (!viewer) return;
    // Never interrupt someone for a call in which they cannot talk.
    const free = open.filter((o) => {
      const other = profiles.get(String(o.userId));
      return other && !onCalls.has(String(o.userId)) && mayMeet(viewer, other, now) &&
        shareLanguage(viewer.languages, other.languages) !== false;
    });
    if (!free.length) return;

    const ranking = await weightsFor(this.db, "calls", ticket._id, [], ticket.policy === "baseline");
    const { signals, history } = await this.callSignals(
      ticket, viewer, free.map((o) => ({ userId: o.userId, interests: [] })), profiles, blocked, ranking.calibration,
    );
    const { weights, trials } = this.personalize(ticket, ranking, history);
    const { arm } = ranking;
    const score = (o: LiveAvailability) => scoreOf(signals.get(String(o.userId)) ?? {}, weights);
    free.sort((a, b) => score(b) - score(a));

    for (const { _id, userId } of free) {
      // Another search may have just rung them.
      const rung = await this.availabilityCollection.findOneAndUpdate(
        {
          _id,
          until: { $gt: now },
          $or: [{ ring: { $exists: false } }, { "ring.expiresAt": { $lte: now } }],
        },
        {
          $set: {
            ring: {
              ticketId: ticket._id, expiresAt: new Date(now.getTime() + SURPRISE_RING_MS),
              ranking: { arm, trials, signals: signals.get(String(userId))! },
            },
          },
        },
      );
      if (!rung) continue;
      await this.ticketsCollection.updateOne({ _id: ticket._id }, { $addToSet: { rung: userId } });
      liveMatchEvents.publishSurpriseCall(userId);
      return;
    }
  }

  /** Calls the other person in a chat. Free, since they already matched. */
  async call(userId: ObjectId, conversationId: ObjectId): Promise<LiveSession> {
    const chat = new ChatService(this.db);
    const conversation = await chat.requireOpenChat(userId, conversationId);
    await new SafetyService(this.db).assertCanLiveMatch(userId);
    const calleeId = conversation.participants.find((id) => !id.equals(userId))!;

    const now = new Date();
    // They may be calling us at this very moment: join them.
    const ours = async () => (await this.sessionsCollection
      .find({
        participants: calleeId,
        mode: "direct",
        status: { $in: OPEN_SESSION_STATUSES },
        createdAt: { $gte: new Date(now.getTime() - LONGEST_CALL_MS) },
      })
      .toArray()
    ).find((s) => s.participants.some((id) => id.equals(userId)) &&
      (s.status === "active" || now.getTime() - s.createdAt.getTime() < RING_MS));
    const refuse = (busy: Set<string>) => new ConflictError(
      busy.has(String(userId)) ? "Finish your other call first" : "They are on another call right now");
    const known = await ours();
    if (known) return known;
    const onCalls = await this.peopleOnCalls([userId, calleeId], now);
    if (onCalls.size) throw refuse(onCalls);
    // They are taking a break, and no phone would ring.
    if (await this.db.collection(COLLECTIONS.USERS).findOne({ _id: calleeId, pausedAt: { $exists: true } })) {
      throw new ConflictError("They can't take calls right now. You can still write to them.");
    }

    const sessionId = new ObjectId().toString();
    const roomName = `${ROOM_PREFIX}${sessionId}`;
    await this.liveKitService.ensureRoom(roomName);
    const call = {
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
    } as Omit<LiveSession, "_id"> as LiveSession;
    try {
      await this.db.client.withSession((session) => session.withTransaction(async () => {
        await this.admit([userId, calleeId], sessionId, now, session);
        await this.sessionsCollection.insertOne(call, { session });
      }));
    } catch (error) {
      if (!(error instanceof OnCallError)) throw error;
      const theirs = await ours();
      if (theirs) return theirs;
      throw refuse(error.members);
    }
    await this.recordEvent(sessionId, "session_created", userId, { mode: "direct" });
    await chat.recordCall(conversation, userId, sessionId);

    const created = (await this.sessionsCollection.findOne({ sessionId }))!;
    liveMatchEvents.publishSession(created);
    const caller = await this.db.collection(COLLECTIONS.PROFILES).findOne({ userId });
    const callerName = caller?.displayName ?? "Your match";
    // Nobody waits for it, and the call goes on without.
    void new PushService(this.db)
      .ring(
        calleeId,
        { sessionId, callerName, until: new Date(now.getTime() + RING_MS) },
        {
          kind: "liveMatch",
          title: `${callerName} is calling`,
          body: "Open Delta to answer",
          route: "/matches",
          ttlSeconds: RING_MS / 1000,
        },
      )
      .catch((error) => logger.warn({ error }, "Could not ring anyone"));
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
          ? {
              status: "active",
              startedAt: current.startedAt || now,
              // Free for people who were already waiting when it began, too.
              ...(this.powerHour()?.active ? { powerHour: true } : {}),
            }
          : { status: "waiting" },
      },
    );
    await this.recordEvent(input.sessionId, "participant_joined", input.userId, input.payload);

    const updated = (await this.sessionsCollection.findOne({ _id: session._id }))!;
    if (updated.status === "active" && updated.billingStatus === "reserved") {
      if (updated.powerHour) await this.waiveReservations(updated);
      else await this.settleSessionReservations(updated);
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
    const safety = new SafetyService(this.db);
    if (decision === "add") await safety.assertCanMatch(userId, otherUserId);

    const updated = await this.sessionsCollection.findOneAndUpdate(
      { _id: session._id },
      { $set: { [`decisions.${userId.toString()}`]: decision } },
      { returnDocument: "after" },
    );
    // After a block or report it looks as if the other person has not added them.
    if (updated?.participants.every((id) => updated.decisions?.[id.toString()] === "add")
      && !(await safety.areKeptApart(userId, otherUserId))) {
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

  /** From the ringing phone itself. Too late once the call was answered. */
  async decline(userId: ObjectId, sessionId: string): Promise<void> {
    const { session } = await this.requireCall(userId, sessionId);
    if (session.joinedParticipants.some((id) => id.equals(userId))) return;
    await this.leave(userId, sessionId);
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

    // The caller hung up before it was answered: silence the other phone.
    const [caller, callee] = session.participants;
    if (
      session.mode === "direct" &&
      caller!.equals(input.userId) &&
      !session.joinedParticipants.some((id) => id.equals(callee!))
    ) {
      void new PushService(this.db)
        .stopRinging(callee!, session.sessionId)
        .catch((error) => logger.warn({ error }, "Could not stop a phone ringing"));
    }
    return updated;
  }

  /**
   * Favors the longest wait, and among people who came at about the same time
   * those likely to have a good call. See ranking-model.ts.
   */
  private async tryToPair(ticket: LiveMatchTicket): Promise<LiveSession | null> {
    const now = new Date();
    const [candidates, { avoid, skipped, blocked }] = await Promise.all([
      this.ticketsCollection
        .find({
          status: "searching",
          poolKeys: { $in: ticket.poolKeys },
          expiresAt: { $gt: now },
          lastSeenAt: { $gt: new Date(now.getTime() - SEARCH_SILENCE_MS) },
        })
        .sort({ createdAt: 1 })
        .toArray(),
      this.peopleToAvoid(ticket, now),
    ]);
    // Nobody pays to meet someone they skipped.
    if (ticket.mode !== "random") for (const id of skipped) avoid.add(id);
    const available = candidates.filter((c) => !avoid.has(String(c.userId)));
    if (!available.length) return null;

    // Read both sides again on each pairing attempt so changes during the
    // wait take effect. Never copy coordinates into a ticket or call event.
    const profiles = await this.profilesCollection.find({
      userId: { $in: [ticket.userId, ...available.map((c) => c.userId)] },
      visibility: "active",
      ...(ticket.mode === "random" ? {} : { intent: ticket.intent }),
    }).project<LiveProfile>({
      userId: 1, gender: 1, lookingFor: 1, dateOfBirth: 1, ageRange: 1,
      maxDistance: 1, location: 1, locationUpdatedAt: 1, country: 1,
      countryProvided: 1, city: 1, intent: 1, interests: 1, languages: 1, dealbreakers: 1,
    }).toArray();
    const onCalls = await this.peopleOnCalls([ticket.userId, ...available.map((c) => c.userId)], now);
    if (onCalls.has(String(ticket.userId))) return null;
    const current = new Map(profiles
      .filter((p) => calculateAge(p.dateOfBirth) >= 18 && (ticket.mode === "random" ||
        (freshLocation(p, now) && (ticket.region === "worldwide" || profileCountry(p) === ticket.region))))
      .map((p) => [String(p.userId), p]));
    const viewer = current.get(String(ticket.userId));
    if (!viewer) return null;
    const canTalk = (c: LiveMatchTicket) =>
      shareLanguage(viewer.languages, current.get(String(c.userId))?.languages) !== false;
    const eligible = available.filter((c) => {
      const other = current.get(String(c.userId));
      if (!other || onCalls.has(String(c.userId)) || !mayMeet(viewer, other, now)) return false;
      if (ticket.mode !== "random") return compatible(viewer, other) && canTalk(c);
      // Nobody pays for a call in which they cannot talk, or to meet someone they skipped.
      return !isPaid(ticket, c) || (canTalk(c) && !skipped.has(String(c.userId)));
    });
    if (!eligible.length) return null;

    const fresh = eligible.filter((c) => !skipped.has(String(c.userId)));
    const talkable = fresh.filter(canTalk);
    const group = talkable.length ? talkable : fresh;
    // Only reorder arrivals within one polling interval of the oldest.
    const cutoff = (group[0]?.createdAt.getTime() ?? 0) + 4_000;
    const cohort = group.slice(0, 32).filter((c) => c.createdAt.getTime() <= cutoff);
    const ranking = await weightsFor(this.db, "calls", ticket._id, [], ticket.policy === "baseline");
    const { full, arm, calibration, fastQueue, typical = 0 } = ranking;
    const { signals, history } = await this.callSignals(ticket, viewer, cohort, current, blocked, calibration);
    const { weights, trials } = this.personalize(ticket, ranking, history);
    const score = (c: LiveMatchTicket) => scoreOf(signals.get(String(c.userId)) ?? {}, weights);
    cohort.sort((a, b) => score(b) - score(a));

    // Look ahead only within the same four-second group. The rest of the
    // plan is advisory. Every other pair still needs its own checks and claim.
    if (ticket.policy !== "baseline" && cohort.length >= 2 && talkable.length) {
      const options = cohort.slice(0, MAX_PARTNERS);
      // Everyone else who waits, to see who has few others to talk to.
      const queue = [...options, ...group.filter((c) => !options.includes(c))].slice(0, 32);
      const [excluded, links] = await Promise.all([
        unavailablePairs(this.db, queue.map((c) => c.userId),
          new Date(+now - SKIPPED_MS), new Date(+now - REMATCH_COOLDOWN_MS))
          .catch((error) => { logger.warn({ error }, "Queue lookahead unavailable"); return null; }),
        relatedInterests(this.db),
      ]);
      if (excluded) {
        const random = ticket.mode === "random";
        const viable = (i: number, j: number) => {
          const a = queue[i]!, b = queue[j]!;
          const left = current.get(String(a.userId))!, right = current.get(String(b.userId))!;
          return !a.userId.equals(b.userId) && !excluded.has(buildParticipantKey(a.userId, b.userId)) &&
            shareLanguage(left.languages, right.languages) !== false && mayMeet(left, right, now) &&
            (random || (a.poolKeys.some((key) => b.poolKeys.includes(key)) && compatible(left, right)));
        };
        const scarce = scarcity(queue.length, viable);
        const choice = bestPartner(options.map((c, i) => score(c) + scarce[i]!), (i, j) => {
          if (!viable(i, j)) return null;
          const a = options[i]!, b = options[j]!;
          const left = current.get(String(a.userId))!, right = current.get(String(b.userId))!;
          const x = random ? left.interests ?? [] : a.interests;
          const y = random ? right.interests ?? [] : b.interests;
          return scoreOf({
            topics: interestSimilarities(x, [y])?.[0] ?? 0,
            language: languageSignal(left.languages, right.languages), related: links.score(x, y),
          }, ranking.weights);
        });
        if (choice) cohort.unshift(...cohort.splice(choice, 1));
      }
    }

    const waited = (t: LiveMatchTicket) => now.getTime() - t.createdAt.getTime();
    if (fresh.length && !talkable.length && [ticket, ...fresh].every((t) => waited(t) < LANGUAGE_HOLD_MS)) {
      return null;
    }
    if (
      !fastQueue && ticket.mode === "random" && arm === "learned" && cohort[0] &&
      scoreOf(signals.get(String(cohort[0].userId)) ?? {}, full) < typical &&
      [ticket, ...cohort].every((t) => waited(t) < HOLD_MS) && (await this.isBusy(now))
    ) {
      return null;
    }

    const order = [...cohort, ...group.filter((c) => !cohort.includes(c)),
      ...fresh.filter((c) => !group.includes(c)),
      ...eligible.filter((c) => skipped.has(String(c.userId)))];
    for (const candidate of order) {
      const sessionId = new ObjectId().toString();
      const claimed = await this.claimPair(ticket, candidate, sessionId);
      if (claimed === "self-taken") {
        return null;
      }
      if (claimed) {
        try {
          return await this.createSession(ticket, candidate, sessionId, arm, signals.get(String(candidate.userId)), trials);
        } catch (error) {
          // Another call began in the meantime. Both tickets are searching again.
          if (!(error instanceof OnCallError)) throw error;
          if (error.members.has(String(ticket.userId))) return null;
        }
      }
    }
    return null;
  }

  /** Blocked, reported, met a moment ago, or themselves. Skipped people are listed apart. */
  private async peopleToAvoid(ticket: LiveMatchTicket, now: Date) {
    const [blocked, recent] = await Promise.all([
      new SafetyService(this.db).pairingExclusions(ticket.userId),
      this.sessionsCollection
        .find({
          participants: ticket.userId,
          createdAt: { $gte: new Date(now.getTime() - SKIPPED_MS) },
        })
        .sort({ createdAt: -1 })
        .limit(500)
        .project<Pick<LiveSession, "participants" | "createdAt" | "decisions">>({
          participants: 1, createdAt: 1, decisions: 1,
        })
        .toArray(),
    ]);
    // Includes the searcher, who takes part in all of their own calls.
    const avoid = new Set(
      [
        ticket.userId,
        ...blocked,
        ...recent
          .filter((s) => now.getTime() - s.createdAt.getTime() <= REMATCH_COOLDOWN_MS)
          .flatMap((s) => s.participants),
      ].map(String),
    );
    const skipped = new Set(
      recent
        .filter((s) => Object.values(s.decisions ?? {}).includes("skip"))
        .flatMap((s) => s.participants.map(String)),
    );
    return { avoid, skipped, blocked };
  }

  private async callSignals(
    ticket: LiveMatchTicket,
    viewer: LiveProfile,
    others: Pick<LiveMatchTicket, "userId" | "interests">[],
    profiles: Map<string, LiveProfile>,
    blocked: ObjectId[], calibration?: Calibration,
  ): Promise<{ signals: Map<string, CallSignals>; history: CallExperience[] }> {
    // Surprise calls go by the interests on both profiles.
    const surprise = ticket.mode === "random";
    const own = surprise ? viewer.interests ?? [] : ticket.interests;
    const theirs = others.map((c) => surprise ? profiles.get(String(c.userId))?.interests ?? [] : c.interests);
    const topics = interestSimilarities(own, theirs);
    if (!others.length) return { signals: new Map(), history: [] };
    const ids = others.map((c) => c.userId);
    const [connections, links, reciprocal, history] = await Promise.all([
      connectionSignals(this.db, ticket.userId, ids, blocked, own),
      relatedInterests(this.db),
      reciprocalScores(this.db.collection<Like>(COLLECTIONS.LIKES), this.profilesCollection,
        ticket.userId, own, ids, Date.now(), blocked),
      callHistory(this.db, ticket.userId, ticket.mode ?? "interests", [...blocked, ...ids]),
    ]);
    const fit = conversationFit(own, history);
    const signals = new Map(others.map((c, i) => [String(c.userId), {
      topics: topics?.[i] ?? 0,
      mutual: mutualLift(calibration, { topics: topics?.[i] ?? 0, reciprocal: reciprocal.get(String(c.userId)) ?? 0 }),
      conversation: fit(theirs[i]!),
      reciprocal: reciprocal.get(String(c.userId)) ?? 0,
      language: languageSignal(viewer.languages, profiles.get(String(c.userId))?.languages),
      related: links.score(own, theirs[i]!),
      ...(connections.get(String(c.userId)) ?? { history: 0, collaborative: 0, affinity: 0 }),
    }]));
    return { signals, history };
  }

  /** The caller's own weights, once their earlier calls say enough. */
  private personalize(
    ticket: LiveMatchTicket, { weights, trials, stopped }: { weights: Values; trials: Trials; stopped: string[] },
    history: CallExperience[],
  ): { weights: Values; trials: Trials } {
    if (ticket.policy === "baseline" || stopped.includes("personal")) return { weights, trials };
    const own = personalWeights(history.map(({ at, success, signals }) =>
      ({ at: +at, liked: success, value: success ? 4 : 0, signals })), weights);
    if (!own) return { weights, trials };
    const use = goesWithout(ticket._id, "personal") ? "control" : "used";
    return { weights: use === "used" ? own : weights, trials: { ...trials, personal: use } };
  }

  private async isBusy(now: Date): Promise<boolean> {
    const searches = await this.ticketsCollection.countDocuments(
      { mode: "random", createdAt: { $gte: new Date(now.getTime() - 60_000) } },
      { limit: BUSY_SEARCHES },
    );
    return searches >= BUSY_SEARCHES;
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
    arm: Arm,
    signals?: CallSignals,
    trials?: Trials,
  ): Promise<LiveSession> {
    const now = new Date();
    const mode = ticketA.mode ?? "interests";
    // One of them was promised a free call, so neither pays.
    const powerHour = Boolean(ticketA.powerHour || ticketB.powerHour);
    const answer = [ticketA, ticketB].find((t) => t.answering);
    const commonInterest = ticketA.interests.find((interest) =>
      ticketB.interests.some((other) => interestKey(other) === interestKey(interest)),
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
      reservationOwners: [ticketA, ticketB].filter(t => t.reservationId).map(t => t.userId),
      reservationIds: [ticketA, ticketB].flatMap((t) => t.reservationId ?? []),
      status: "created",
      billingStatus: ticketA.reservationId || ticketB.reservationId ? "reserved" : "free",
      ...(powerHour ? { powerHour } : {}),
      mode,
      ...(answer ? { answeredBy: answer.userId } : {}),
      region: ticketA.region,
      intent: ticketA.intent,
      interest: commonInterest,
      ...(signals ? { signals, arm, ...trials } : {}),
      joinedParticipants: [],
      createdAt: now,
      updatedAt: now,
    };

    // Calls are serialized per member. A pending room blocks a second
    // admission but never consumes a call if the other member fails to join.
    const result = await this.db.client.withSession(tx => tx.withTransaction(async () => {
      await this.admit([ticketA.userId, ticketB.userId], sessionId, now, tx);
      if (mode === "random" && !powerHour) {
        for (const ticket of [ticketA, ticketB]) {
          if (ticket.reservationId || ticket.answering) continue;
          const pending = await this.sessionsCollection.findOne({
            participants: ticket.userId, mode, status: { $in: ["created", "waiting"] },
          }, { session: tx });
          if (pending || !(await this.allowance(ticket.userId, now, tx)).left) {
            throw new ConflictError("Finish your pending call or refresh your free calls.");
          }
        }
      }
      return this.sessionsCollection.insertOne(session as LiveSession, { session: tx });
    })).catch(async error => {
      await this.reopenTickets(sessionId);
      throw error;
    });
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
          (session.reservationOwners ?? session.participants)[index]!,
          reservationId,
          `${reason}:${session.sessionId}:${reservationId.toString()}`,
        );
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }
  }

  /** A call during Power Hour: gives the delts back that were held before it began. */
  private async waiveReservations(session: LiveSession): Promise<void> {
    const claimed = await this.sessionsCollection.findOneAndUpdate(
      { _id: session._id, billingStatus: "reserved" },
      { $set: { billingStatus: "free", updatedAt: new Date() } },
    );
    if (claimed) await this.releaseSessionReservations(session, "live-power-hour");
  }

  private async settleSessionReservations(session: LiveSession): Promise<void> {
    if ((session.mode !== "random" && session.reservationIds.length !== 2) ||
        new Set(session.reservationIds.map(String)).size !== session.reservationIds.length) {
      throw new ConflictError("Missing live call reservations");
    }
    // The call and both ledgers transition together, even if both join
    // notifications arrive concurrently. Retries see an already settled call.
    await this.db.client.withSession((tx) => tx.withTransaction(async () => {
      const claimed = await this.sessionsCollection.findOneAndUpdate(
        { _id: session._id, billingStatus: "reserved" },
        { $set: { billingStatus: "settled", updatedAt: new Date() } },
        { session: tx },
      );
      if (!claimed) return;
      for (const [index, id] of session.reservationIds.entries()) {
        await this.walletService.settleLiveHold(tx, (session.reservationOwners ?? session.participants)[index]!, id,
          session.sessionId, session.mode === "random" ? EXTRA_RANDOM_COST : LIVE_MATCH_COST);
      }
    }));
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
  if (mode === "random") return ["pool:worldwide:random"];
  return interests.map((interest) => `${pool}:${intent}:${interestKey(interest)}`);
}

function dedupeObjectIds(ids: ObjectId[]): ObjectId[] {
  const map = new Map<string, ObjectId>();
  for (const id of ids) {
    map.set(id.toString(), id);
  }
  return Array.from(map.values());
}

// Made with Bob
