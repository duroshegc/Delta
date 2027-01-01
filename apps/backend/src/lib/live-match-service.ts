/**
 * Live Match Service
 * Shows who is ready to talk, connects two people once both have said hello,
 * and manages call state. Nobody is ever put in a call with someone they did
 * not choose.
 */

import { ObjectId, type Collection, type ClientSession, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Like, Match } from "../types/matching";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type {
  CallPlan,
  LiveAvailability,
  LiveDecision,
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
import { calculateAge } from "./profile-service";
import { languageSignal, shareLanguage } from "./languages";
import { connectionSignals, reciprocalScores } from "./recommendations";
import { relatedInterests } from "./related-interests";
import { isNewcomer, mutualLift, policyFor, SMALL_CALL_POOL, type Calibration, type Policy } from "./matching-policy";
import { goesWithout, scoreOf, weightsFor, type Arm, type CallSignals, type Trials, type Values } from "./ranking-model";
import { personalWeights } from "./personal-weights";
import { callParty, meetsDealbreakers } from "./dealbreakers";
import { trip } from "./travel";
import { interestKey, interestSimilarities } from "./interest-model";
import { callHistory, conversationFit, type CallExperience } from "./conversation-fit";
import { buildParticipantKey, MatchingService } from "./matching-service";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";

/** Saying hello once the free ones of the day are used up. Only paid when the call starts. */
export const HELLO_COST = 10;
export const FREE_CALLS = 5;
export const FREE_CALLS_FIRST_DAY = 10;

export const currentPowerHour = (now = new Date()) =>
  powerHourAt(now, env.POWER_HOUR, env.POWER_HOUR_TIMEZONE);

/** How long a hello waits for an answer. */
const HELLO_SECONDS = 45;
/** The app asks every few seconds. Silence means it was closed or lost its connection. */
const SILENCE_MS = 12 * 1000;
/** For a call they agreed on, as they may have to open the app first. */
const PLANNED_HELLO_SECONDS = 120;
/** From when until when an agreed call can be started. */
export const PLAN_EARLY_MS = 5 * 60 * 1000;
export const PLAN_LATE_MS = 30 * 60 * 1000;
/** Invitations go to people who were here lately. */
const INVITABLE_MS = 30 * 24 * 60 * 60 * 1000;
const MOST_TO_INVITE = 20;
/** Someone who did not answer, or said no, is left alone by the same person for a while. */
const HELLO_AGAIN_MS = 10 * 60 * 1000;
/** Someone who was skipped after a call does not show up again for this long. */
const SKIPPED_MS = 7 * 24 * 60 * 60 * 1000;
/** The most people shown at a time. */
const MOST_PEOPLE = 50;
/** How long after a call someone can still add the other person. */
const DECISION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** An open call older than this lost its ending somewhere; ignore it. */
const LONGEST_CALL_MS = 4 * 60 * 60 * 1000;
const ROOM_PREFIX = "delta-live-";
const OPEN_SESSION_STATUSES: LiveSession["status"][] = ["created", "waiting", "active"];

type LiveProfile = Pick<Profile, "userId" | "displayName" | "gender" | "lookingFor" | "ageRange" |
  "dateOfBirth" | "location" | "locationUpdatedAt" | "maxDistance" | "country" |
  "countryProvided" | "city" | "intent" | "interests" | "languages" | "dealbreakers" |
  "verificationStatus" | "travelUntil" | "destination">;

function accepts(viewer: LiveProfile, other: LiveProfile): boolean {
  const age = calculateAge(other.dateOfBirth);
  return age >= 18 && age >= viewer.ageRange?.min && age <= viewer.ageRange?.max
    && viewer.lookingFor?.includes(other.gender);
}

/** Both are who the other is looking for, and they can understand each other. */
const mayMeet = (a: LiveProfile, b: LiveProfile, now: Date) =>
  accepts(a, b) && accepts(b, a) && meetsDealbreakers(callParty(a, now), callParty(b, now)) &&
  shareLanguage(a.languages, b.languages) !== false;

/** Someone is on a call already, or about to be. Found while starting another one. */
class OnCallError extends ConflictError {
  constructor(readonly members: Set<string>) {
    super("They are on another call right now");
  }
}

interface HelloInput {
  userId: ObjectId;
  to: ObjectId;
  /** What the app showed. Never charge more. */
  agreedCost?: number;
  idempotencyKey: string;
}

/** Who someone is, for a member who may talk to them. */
export interface LivePerson {
  userId: string;
  displayName: string;
  age: number;
  photos: string[];
  city?: string;
  country?: string;
  intent?: string;
  interests: string[];
  languages: string[];
  verified: boolean;
}

interface Candidate {
  profile: LiveProfile;
  photos: string[];
  signals: CallSignals;
}

interface Selection {
  people: Candidate[];
  arm: Arm;
  trials: Trials;
  policy: Policy;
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
    const limit = account?.createdAt >= start ? FREE_CALLS_FIRST_DAY : FREE_CALLS;
    const used = await this.sessionsCollection.countDocuments({
      mode: "hello", participants: userId, startedAt: { $gte: start }, powerHour: { $ne: true },
      answeredBy: { $ne: userId }, planId: { $exists: false },
    }, { session });
    return {
      limit,
      left: Math.max(0, limit - used),
      resetsAt: new Date(+start + 86400000),
      cost: HELLO_COST,
      powerHour: this.powerHour(),
    };
  }

  /** Everyone who is ready to talk right now and could suit this member, who has to be ready too. */
  async people(userId: ObjectId): Promise<{ openUntil: Date | null; people: LivePerson[] }> {
    const now = new Date();
    const open = await this.availabilityCollection.findOneAndUpdate(
      { userId, until: { $gt: now } }, { $set: { lastSeenAt: now } }, { returnDocument: "after" },
    );
    if (!open) return { openUntil: null, people: [] };
    const { people } = await this.whoIsHere(userId, now);
    return { openUntil: open.until, people: people.map(personOf) };
  }

  /**
   * Asks someone for a call. It starts once they say hello back, or at once
   * when they said hello first.
   */
  async hello(input: HelloInput): Promise<{ ticket: LiveMatchTicket; session?: LiveSession }> {
    const { userId, to } = input;
    if (userId.equals(to)) throw new ValidationError("You cannot call yourself");
    await this.assertCanTalk(userId);
    const now = new Date();
    if ((await this.peopleOnCalls([userId], now)).size) {
      throw new ConflictError("Finish your other call first");
    }

    const theirs = await this.ticketsCollection.findOne({ userId: to, ...this.waitingFor(userId, now) });
    if (theirs) {
      const session = await this.answerHello(userId, theirs._id);
      return { ticket: (await this.ticketsCollection.findOne({ _id: { $in: session.ticketIds }, userId }))!, session };
    }

    const own = await this.ticketsCollection.findOne({ userId, status: "searching" });
    if (own?.to?.equals(to) && own.expiresAt > now) return this.getStatus(userId, own._id);
    if (own) await this.closeTicket(own, "cancelled", "live-hello-replaced");

    const plan = await this.agreedCall(userId, to, now);
    if (plan) return { ticket: await this.helloAsAgreed(userId, to, plan, now) };

    const open = await this.availabilityCollection.findOne({ userId, until: { $gt: now } });
    if (!open) throw new ConflictError("Say that you are ready to talk first");
    const { people, arm, trials, policy } = await this.whoIsHere(userId, now);
    const person = people.find(({ profile }) => profile.userId.equals(to));
    if (!person) throw new ConflictError("They are not here any more. Say hello to someone else.");

    const powerHour = this.powerHour()?.active ?? false;
    const cost = powerHour || (await this.allowance(userId)).left ? 0 : HELLO_COST;
    // Never charge more than the app showed: Power Hour or the free calls may have ended since.
    if (cost > (input.agreedCost ?? 0)) {
      throw new ConflictError(`Your free calls for today are used up. Another call costs ${cost} delts.`);
    }
    const reservationId = cost === 0
      ? undefined
      : (await this.walletService.createReservation({
          userId,
          amount: cost,
          action: "live_match",
          idempotencyKey: `live-hello:${userId}:${input.idempotencyKey}`,
          ttlSeconds: HELLO_SECONDS + 60,
        })).reservation._id;
    const viewer = (await this.profilesCollection.findOne({ userId }))!;
    const ticket: LiveMatchTicket = {
      _id: new ObjectId(),
      userId,
      to,
      status: "searching",
      mode: "hello",
      policy,
      newcomer: isNewcomer(viewer.createdAt, now),
      smallPool: people.length < SMALL_CALL_POOL,
      interests: sharedTopics(viewer, person.profile),
      ranking: { arm, trials, signals: person.signals },
      ...(powerHour ? { powerHour } : {}),
      ...(reservationId ? { reservationId } : {}),
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + HELLO_SECONDS * 1000),
      createdAt: now,
      updatedAt: now,
    };
    await this.ticketsCollection.insertOne(ticket);
    liveMatchEvents.publishTicket(ticket);
    liveMatchEvents.publishHello(to);
    return { ticket };
  }

  /** A call both agreed on that can start around now. */
  private agreedCall(userId: ObjectId, other: ObjectId, now: Date): Promise<CallPlan | null> {
    return this.db.collection<CallPlan>(COLLECTIONS.CALL_PLANS).findOne({
      pairKey: buildParticipantKey(userId, other),
      status: "agreed",
      at: { $lte: new Date(now.getTime() + PLAN_EARLY_MS), $gt: new Date(now.getTime() - PLAN_LATE_MS) },
    });
  }

  /** Free, and it also reaches a closed app: they said yes to this call. */
  private async helloAsAgreed(userId: ObjectId, to: ObjectId, plan: CallPlan, now: Date): Promise<LiveMatchTicket> {
    const [me, them] = await Promise.all([this.personFor(to, userId, now), this.personFor(userId, to, now)]);
    if (!me || !them) throw new ConflictError("This call is no longer possible.");
    if ((await this.peopleOnCalls([to], now)).size) throw new ConflictError("They are on another call right now");
    const ticket: LiveMatchTicket = {
      _id: new ObjectId(),
      userId,
      to,
      status: "searching",
      mode: "hello",
      planId: plan._id,
      interests: [],
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + PLANNED_HELLO_SECONDS * 1000),
      createdAt: now,
      updatedAt: now,
    };
    await this.ticketsCollection.insertOne(ticket);
    liveMatchEvents.publishTicket(ticket);
    liveMatchEvents.publishHello(to);
    new PushService(this.db).notify(to, {
      kind: "callPlan",
      title: `${me.displayName} is ready for your call`,
      body: "Open Delta to say hello.",
      route: "/live",
      ttlSeconds: PLANNED_HELLO_SECONDS,
      tag: `call-plan:${plan._id}`,
    });
    return ticket;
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

  /** Takes a hello back and gives the delts back. False when it was answered already. */
  private async closeTicket(
    ticket: LiveMatchTicket,
    status: "cancelled" | "expired",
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

    if (ticket.status === "searching") {
      const now = new Date();
      if (ticket.expiresAt > now) {
        await this.ticketsCollection.updateOne({ _id: ticketId }, { $set: { lastSeenAt: now } });
      } else if (await this.closeTicket(ticket, "expired", "live-hello-expired")) {
        // Said they were ready, but did not react at all: they are not there.
        if (ticket.to && !ticket.declinedAt) {
          await this.availabilityCollection.deleteOne({ userId: ticket.to, until: { $gt: now } });
        }
      }
      ticket = (await this.ticketsCollection.findOne({ _id: ticketId }))!;
    }

    const session = ticket.sessionId
      ? await this.sessionsCollection.findOne({ sessionId: ticket.sessionId })
      : undefined;

    return { ticket, session: session || undefined };
  }

  /** Shows someone as ready to talk for a while. Zero minutes stops it. */
  async setAvailability(userId: ObjectId, minutes: number): Promise<Date | null> {
    if (minutes <= 0) {
      await this.availabilityCollection.deleteOne({ userId });
      return null;
    }
    await this.assertCanTalk(userId);
    const now = new Date();
    const until = new Date(now.getTime() + minutes * 60_000);
    await this.availabilityCollection.updateOne(
      { userId },
      {
        $set: { until, lastSeenAt: now, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    return until;
  }

  /**
   * The app calls this every few seconds while it is open. `ready` means its
   * user is free; without it nobody else sees them.
   */
  async checkIn(userId: ObjectId, ready: boolean): Promise<{
    openUntil: Date | null;
    hello: { ticketId: string; expiresAt: Date; from: LivePerson } | null;
  }> {
    const now = new Date();
    const open = await this.availabilityCollection.findOne({ userId, until: { $gt: now } });
    const openUntil = open?.until ?? null;
    if (!ready) return { openUntil, hello: null };

    if (open) await this.availabilityCollection.updateOne({ _id: open._id }, { $set: { lastSeenAt: now } });
    const waiting = await this.ticketsCollection
      // Someone who is not "ready to talk" only hears from those they agreed on a call with.
      .find({ ...this.waitingFor(userId, now), ...(open ? {} : { planId: { $exists: true } }) }).sort({ createdAt: 1 }).limit(10).toArray();
    for (const ticket of waiting) {
      const from = await this.personFor(userId, ticket.userId, now);
      if (from) {
        return { openUntil, hello: { ticketId: ticket._id.toString(), expiresAt: ticket.expiresAt, from } };
      }
    }
    return { openUntil, hello: null };
  }

  /** "Not now". Whoever said hello only sees that nobody answered. */
  async declineHello(userId: ObjectId, ticketId: ObjectId): Promise<void> {
    await this.ticketsCollection.updateOne(
      { _id: ticketId, to: userId, status: "searching" }, { $set: { declinedAt: new Date() } });
  }

  /** Free for whoever answers, and not one of their free calls. */
  async answerHello(userId: ObjectId, ticketId: ObjectId): Promise<LiveSession> {
    await this.assertCanTalk(userId);
    const now = new Date();
    const gone = () => new ConflictError("They are no longer waiting. We'll let you know when someone else says hello.");
    const caller = await this.ticketsCollection.findOne({ _id: ticketId, ...this.waitingFor(userId, now) });
    if (!caller) throw gone();
    if ((await this.peopleOnCalls([userId], now)).size) {
      throw new ConflictError("Finish your other call first");
    }
    // Either of them may have changed their profile, or blocked the other, since.
    if (!(await this.personFor(userId, caller.userId, now))) throw gone();
    await new SafetyService(this.db).assertCanMatch(userId, caller.userId);

    const answer: LiveMatchTicket = {
      _id: new ObjectId(),
      userId,
      to: caller.userId,
      status: "searching",
      mode: "hello",
      answering: true,
      interests: [],
      lastSeenAt: now,
      expiresAt: caller.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    await this.ticketsCollection.insertOne(answer);
    try {
      const sessionId = new ObjectId().toString();
      // Only one of two taps gets the caller's ticket.
      if (!(await this.claimPair(answer, caller, sessionId))) throw gone();
      return await this.createSession(caller, answer, sessionId);
    } catch (error) {
      await this.closeTicket(answer, "cancelled", "live-hello-failed");
      throw error;
    }
  }

  /** Hellos to this member that still wait for an answer. */
  private waitingFor(userId: ObjectId, now: Date) {
    return {
      to: userId,
      status: "searching" as const,
      answering: { $ne: true },
      declinedAt: { $exists: false },
      expiresAt: { $gt: now },
      lastSeenAt: { $gt: new Date(now.getTime() - SILENCE_MS) },
    };
  }

  async assertCanTalk(userId: ObjectId): Promise<void> {
    const profile = await this.profilesCollection.findOne({ userId, visibility: "active" });
    if (!profile) {
      throw new ValidationError("Please complete your profile before live matching");
    }
    if (!(calculateAge(profile.dateOfBirth) >= 18)) {
      throw new ValidationError("Live calls require an adult profile");
    }
    await new SafetyService(this.db).assertCanLiveMatch(userId);
    if (profile.dealbreakers?.includes("distance") && !callParty(profile).place) {
      throw new ValidationError("Share your location, or turn off your distance dealbreaker, before calling.");
    }
    if (!(await this.photosOf([userId])).size) {
      throw new ValidationError("Our team checks photos before others see them. You can talk to people as soon as one of yours is approved.");
    }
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

  /** The approved photos of each. Nobody is shown without one. */
  private async photosOf(userIds: ObjectId[]): Promise<Map<string, string[]>> {
    const photos = await this.db.collection<Media>(COLLECTIONS.MEDIA)
      .find({ userId: { $in: userIds }, mediaType: "profile_image", moderationStatus: "approved" })
      .sort({ createdAt: 1, _id: 1 }).toArray();
    const found = new Map<string, string[]>();
    for (const { userId, url } of photos) found.set(String(userId), [...(found.get(String(userId)) ?? []), url]);
    return found;
  }

  /** Who someone is, or null when these two may not meet. Matches chose each other already. */
  async personFor(userId: ObjectId, otherId: ObjectId, now: Date, matched = false): Promise<LivePerson | null> {
    const [profiles, photos, apart] = await Promise.all([
      this.profilesCollection.find({ userId: { $in: [userId, otherId] }, visibility: "active" }).toArray(),
      this.photosOf([otherId]),
      new SafetyService(this.db).areKeptApart(userId, otherId),
    ]);
    const own = profiles.find((profile) => profile.userId.equals(userId));
    const profile = profiles.find((item) => item.userId.equals(otherId));
    const theirs = photos.get(String(otherId));
    return !apart && own && profile && theirs && (matched || mayMeet(own, profile, now)) ? personOf({ profile, photos: theirs }) : null;
  }

  /**
   * People with a shared interest first, and within those the ones this member
   * is likely to have a good call with. See ranking-model.ts.
   */
  private async whoIsHere(userId: ObjectId, now: Date): Promise<Selection> {
    const policy = policyFor(userId);
    const nobody: Selection = { people: [], arm: "standard", trials: {}, policy };
    const [open, { avoid, blocked }] = await Promise.all([
      this.availabilityCollection
        .find({ until: { $gt: now }, lastSeenAt: { $gt: new Date(now.getTime() - SILENCE_MS) } })
        .sort({ lastSeenAt: -1 }).limit(500).toArray(),
      this.peopleToAvoid(userId, now),
    ]);
    const ids = open.map((item) => item.userId).filter((id) => !avoid.has(String(id)));
    if (!ids.length) return nobody;
    const [onCalls, photos, found] = await Promise.all([
      this.peopleOnCalls(ids, now),
      this.photosOf(ids),
      this.profilesCollection.find({ userId: { $in: [userId, ...ids] }, visibility: "active" }).toArray(),
    ]);
    const viewer = found.find((profile) => profile.userId.equals(userId));
    if (!viewer) return nobody;
    const here = found.filter((profile) => {
      const id = String(profile.userId);
      return !profile.userId.equals(userId) && photos.has(id) && !onCalls.has(id) && mayMeet(viewer, profile, now);
    });
    return here.length ? this.rank(viewer, here, photos, blocked, policy) : nobody;
  }

  /** People who could suit this member, to invite to a call later. They need not be here now. */
  async peopleToInvite(userId: ObjectId): Promise<LivePerson[]> {
    await this.assertCanTalk(userId);
    const now = new Date();
    const viewer = (await this.profilesCollection.findOne({ userId }))!;
    const [{ avoid, blocked }, matches, passes, plans] = await Promise.all([
      this.peopleToAvoid(userId, now),
      this.db.collection<Match>(COLLECTIONS.MATCHES).find({ participants: userId }).toArray(),
      this.db.collection(COLLECTIONS.PASSES).find({ fromUserId: userId }).toArray(),
      this.db.collection<CallPlan>(COLLECTIONS.CALL_PLANS).find({ participants: userId }).toArray(),
    ]);
    const leaveOut = new Map([
      userId, ...blocked, ...passes.map((pass) => pass.toUserId as ObjectId),
      ...[...matches, ...plans].flatMap(({ participants }) => participants),
    ].map((id) => [String(id), id]));
    for (const id of avoid) leaveOut.set(id, new ObjectId(id));
    const found = await this.profilesCollection.find({
      userId: { $nin: [...leaveOut.values()] },
      visibility: "active",
      gender: { $in: viewer.lookingFor ?? [] },
      lookingFor: viewer.gender,
      lastActiveAt: { $gte: new Date(now.getTime() - INVITABLE_MS) },
    }).sort({ lastActiveAt: -1 }).limit(300).toArray();
    const fitting = found.filter((profile) => mayMeet(viewer, profile, now));
    const ids = fitting.map((profile) => profile.userId);
    const [photos, closed] = await Promise.all([
      this.photosOf(ids),
      this.db.collection(COLLECTIONS.USERS)
        .find({ _id: { $in: ids }, "preferences.privacy.callInvites": false }).project({ _id: 1 }).toArray(),
    ]);
    const no = new Set(closed.map(({ _id }) => String(_id)));
    const some = fitting.filter(({ userId: id }) => photos.has(String(id)) && !no.has(String(id)));
    if (!some.length) return [];
    const { people } = await this.rank(viewer, some, photos, blocked, policyFor(userId));
    return people.slice(0, MOST_TO_INVITE).map(personOf);
  }

  private async rank(
    viewer: Profile, here: Profile[], photos: Map<string, string[]>, blocked: ObjectId[], policy: Policy,
  ): Promise<Selection> {
    const { userId } = viewer;
    const ranking = await weightsFor(this.db, "calls", userId, [], policy === "baseline");
    const { signals, history } = await this.callSignals(viewer, here, blocked, ranking.calibration);
    const { weights, trials } = this.personalize(userId, policy, ranking, history);
    const people = here
      .map((profile) => ({
        profile, photos: photos.get(String(profile.userId))!, signals: signals.get(String(profile.userId))!,
        shares: sharedTopics(viewer, profile).length > 0,
      }))
      .sort((a, b) => Number(b.shares) - Number(a.shares) || scoreOf(b.signals, weights) - scoreOf(a.signals, weights))
      .slice(0, MOST_PEOPLE);
    return { people, arm: ranking.arm, trials, policy };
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
    if (updated.status === "active") {
      // They talk, so there is nothing left to remind them of.
      const [a, b] = updated.participants as [ObjectId, ObjectId];
      const plan = await this.agreedCall(a, b, now);
      if (plan) {
        await this.db.collection<CallPlan>(COLLECTIONS.CALL_PLANS).updateOne(
          { _id: plan._id, status: "agreed" }, { $set: { status: "done", updatedAt: now }, $unset: { live: "" } });
        for (const id of updated.participants) liveMatchEvents.publishPlans(id);
      }
    }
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

  /** Themselves, blocked, reported, known from outside Delta, skipped after a call, or just asked. */
  private async peopleToAvoid(userId: ObjectId, now: Date) {
    const [blocked, recent, asked] = await Promise.all([
      new SafetyService(this.db).pairingExclusions(userId),
      this.sessionsCollection
        .find({ participants: userId, createdAt: { $gte: new Date(now.getTime() - SKIPPED_MS) } })
        .sort({ createdAt: -1 })
        .limit(500)
        .project<Pick<LiveSession, "participants" | "decisions">>({ participants: 1, decisions: 1 })
        .toArray(),
      this.ticketsCollection
        .find({ userId, createdAt: { $gte: new Date(now.getTime() - HELLO_AGAIN_MS) }, status: "expired" })
        .project<Pick<LiveMatchTicket, "to">>({ to: 1 })
        .toArray(),
    ]);
    const avoid = new Set([
      userId,
      ...blocked,
      ...asked.flatMap(({ to }) => to ?? []),
      // Skips are private, so this goes both ways.
      ...recent.filter((s) => Object.values(s.decisions ?? {}).includes("skip")).flatMap((s) => s.participants),
    ].map(String));
    return { avoid, blocked };
  }

  private async callSignals(
    viewer: LiveProfile, others: LiveProfile[], blocked: ObjectId[], calibration?: Calibration,
  ): Promise<{ signals: Map<string, CallSignals>; history: CallExperience[] }> {
    const own = viewer.interests ?? [];
    const theirs = others.map((other) => other.interests ?? []);
    const topics = interestSimilarities(own, theirs);
    const ids = others.map((other) => other.userId);
    const [connections, links, reciprocal, history] = await Promise.all([
      connectionSignals(this.db, viewer.userId, ids, blocked, own),
      relatedInterests(this.db),
      reciprocalScores(this.db.collection<Like>(COLLECTIONS.LIKES), this.profilesCollection,
        viewer.userId, own, ids, Date.now(), blocked),
      callHistory(this.db, viewer.userId, [...blocked, ...ids]),
    ]);
    const fit = conversationFit(own, history);
    const signals = new Map(others.map((other, i) => [String(other.userId), {
      topics: topics?.[i] ?? 0,
      mutual: mutualLift(calibration, { topics: topics?.[i] ?? 0, reciprocal: reciprocal.get(String(other.userId)) ?? 0 }),
      conversation: fit(theirs[i]!),
      reciprocal: reciprocal.get(String(other.userId)) ?? 0,
      language: languageSignal(viewer.languages, other.languages),
      related: links.score(own, theirs[i]!),
      ...(connections.get(String(other.userId)) ?? { history: 0, collaborative: 0, affinity: 0 }),
    }]));
    return { signals, history };
  }

  /** The member's own weights, once their earlier calls say enough. */
  private personalize(
    userId: ObjectId, policy: Policy,
    { weights, trials, stopped }: { weights: Values; trials: Trials; stopped: string[] },
    history: CallExperience[],
  ): { weights: Values; trials: Trials } {
    if (policy === "baseline" || stopped.includes("personal")) return { weights, trials };
    const own = personalWeights(history.map(({ at, success, signals }) =>
      ({ at: +at, liked: success, value: success ? 4 : 0, signals })), weights);
    if (!own) return { weights, trials };
    const use = goesWithout(userId, "personal") ? "control" : "used";
    return { weights: use === "used" ? own : weights, trials: { ...trials, personal: use } };
  }

  /**
   * Takes both tickets, or neither. Everyone claims the lower id first, so two
   * people who answer each other cannot block one another.
   */
  private async claimPair(a: LiveMatchTicket, b: LiveMatchTicket, sessionId: string): Promise<boolean> {
    const claim = (own: LiveMatchTicket, other: LiveMatchTicket) =>
      this.ticketsCollection.findOneAndUpdate(
        { _id: own._id, status: "searching" },
        { $set: { status: "matched", sessionId, matchedTicketId: other._id, updatedAt: new Date() } },
        { returnDocument: "after" },
      );
    const [first, second] = [a, b].sort((x, y) => String(x._id).localeCompare(String(y._id))) as [LiveMatchTicket, LiveMatchTicket];
    if (!(await claim(first, second))) return false;
    if (await claim(second, first)) return true;
    await this.reopenTickets(sessionId);
    return false;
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
    asked: LiveMatchTicket,
    answered: LiveMatchTicket,
    sessionId: string,
  ): Promise<LiveSession> {
    const now = new Date();
    const { powerHour, ranking, planId } = asked;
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
      participants: [asked.userId, answered.userId],
      ticketIds: [asked._id, answered._id],
      reservationOwners: asked.reservationId ? [asked.userId] : [],
      reservationIds: asked.reservationId ? [asked.reservationId] : [],
      status: "created",
      billingStatus: asked.reservationId ? "reserved" : "free",
      ...(powerHour ? { powerHour } : {}),
      ...(planId ? { planId } : {}),
      mode: "hello",
      answeredBy: answered.userId,
      interest: asked.interests[0],
      ...(ranking ? { signals: ranking.signals, arm: ranking.arm, ...ranking.trials } : {}),
      joinedParticipants: [],
      createdAt: now,
      updatedAt: now,
    };

    // Calls are serialized per member. A pending room blocks a second
    // admission but never consumes a call if the other member fails to join.
    const result = await this.db.client.withSession(tx => tx.withTransaction(async () => {
      await this.admit([asked.userId, answered.userId], sessionId, now, tx);
      if (!powerHour && !planId && !asked.reservationId && !(await this.allowance(asked.userId, now, tx)).left) {
        throw new ConflictError("They used their free calls in the meantime.");
      }
      return this.sessionsCollection.insertOne(session as LiveSession, { session: tx });
    })).catch(async error => {
      await this.reopenTickets(sessionId);
      throw error;
    });
    await this.recordEvent(sessionId, "session_created", undefined, {
      ticketIds: [asked._id.toString(), answered._id.toString()],
    });

    const created = (await this.sessionsCollection.findOne({ _id: result.insertedId }))!;
    for (const { _id } of [asked, answered]) {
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
          session.sessionId, HELLO_COST);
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

/** What both have on their profile, in the words of the first. */
function sharedTopics(a: LiveProfile, b: LiveProfile): string[] {
  const keys = new Set((b.interests ?? []).map(interestKey));
  return (a.interests ?? []).filter((topic) => keys.has(interestKey(topic)));
}

function personOf({ profile, photos }: Pick<Candidate, "profile" | "photos">): LivePerson {
  const { city, country } = trip(profile) ?? profile;
  return {
    userId: profile.userId.toString(),
    displayName: profile.displayName,
    age: calculateAge(profile.dateOfBirth),
    photos,
    city,
    country,
    intent: profile.intent,
    interests: profile.interests ?? [],
    languages: profile.languages ?? [],
    verified: profile.verificationStatus === "verified",
  };
}

function dedupeObjectIds(ids: ObjectId[]): ObjectId[] {
  const map = new Map<string, ObjectId>();
  for (const id of ids) {
    map.set(id.toString(), id);
  }
  return Array.from(map.values());
}

// Made with Bob
