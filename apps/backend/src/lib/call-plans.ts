/**
 * Calls for later. Someone invites a person who is not around, with or without a
 * time, and the two agree on one. Nothing happens by itself: at that time both
 * get a reminder, and the call starts once both say hello, as always.
 * See helloAsAgreed in live-match-service.ts.
 */

import { ObjectId, type Collection, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { CallPlan } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";
import { ConflictError, NotFoundError, ValidationError } from "../utils/errors";
import { runEvery } from "./jobs";
import { liveMatchEvents } from "./live-match-events";
import { LiveMatchService, PLAN_EARLY_MS, PLAN_LATE_MS, type LivePerson } from "./live-match-service";
import { buildParticipantKey } from "./matching-service";
import { PushService } from "./push-service";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** So that there is time to answer and be reminded. */
const SOONEST = 15 * MINUTE;
const LATEST = 14 * DAY;
/** How long an invitation without a time waits. */
const OPEN_FOR = 7 * DAY;
/** People they have not matched with, in 24 hours. */
export const INVITES_A_DAY = 5;
/** Nobody is asked again by the same person for this long. */
const ASK_AGAIN = 30 * DAY;
/** Two calls closer together than this get in each other's way. */
const APART = 30 * MINUTE;
const SOON = 10 * MINUTE;
const CHECK_EVERY = 30_000;

/** A plan, as one of the two sees it. */
export interface CallPlanView {
  id: string;
  person: LivePerson;
  status: "open" | "agreed";
  at: Date | null;
  /** They wait for this member's answer */
  yourTurn: boolean;
  /** Whether this member invited the other */
  yours: boolean;
  /** Around the time itself, when either can say hello */
  canStart: boolean;
  /** Matches call each other from their chat */
  conversationId: string | null;
}

export class CallPlanService {
  private plans: Collection<CallPlan>;
  private live: LiveMatchService;

  constructor(private db: Db, private push = new PushService(db)) {
    this.plans = db.collection<CallPlan>(COLLECTIONS.CALL_PLANS);
    this.live = new LiveMatchService(db);
  }

  /** Everything open or agreed, the ones to answer first and then by time. */
  async list(userId: ObjectId, now = new Date()): Promise<CallPlanView[]> {
    const plans = await this.plans
      .find({ participants: userId, live: true, expiresAt: { $gt: now } }).sort({ createdAt: 1 }).limit(100).toArray();
    const views = await Promise.all(plans.map((plan) => this.view(plan, userId, now)));
    return views.filter((view) => view !== null)
      .sort((a, b) => Number(b.yourTurn) - Number(a.yourTurn) || +(a.at ?? LATEST + +now) - +(b.at ?? LATEST + +now));
  }

  /** Invites someone, with a time or leaving that to them. */
  async invite(userId: ObjectId, to: ObjectId, at: Date | null, now = new Date()): Promise<CallPlanView> {
    if (userId.equals(to)) throw new ValidationError("You cannot invite yourself");
    if (at) assertTime(at, now);
    await this.live.assertCanTalk(userId);
    const match = await this.matchOf(userId, to);
    const met = match?.status === "active";
    // Not once one of them ended the match.
    const person = match && !met ? null : await this.live.personFor(userId, to, now, met);
    const notNow = () => new ConflictError("You can't invite them right now.");
    if (!person) throw notNow();

    const pairKey = buildParticipantKey(userId, to);
    await this.plans.updateMany({ pairKey, live: true, expiresAt: { $lte: now } }, ended("expired", now));
    const current = await this.plans.findOne({ pairKey, live: true });
    if (current) {
      throw new ConflictError(current.from.equals(userId)
        ? "You invited them already. Give them some time to answer."
        : "They invited you already. You find it under Talk now.");
    }
    if (!met) {
      const other = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: to });
      if (other?.preferences?.privacy?.callInvites === false) throw notNow();
      // The same words as above: they are not told that someone said no.
      const before = await this.plans.findOne({
        from: userId, to, wasAgreed: { $ne: true }, createdAt: { $gt: new Date(+now - ASK_AGAIN) },
      });
      if (before) throw new ConflictError("You invited them already. Give them some time to answer.");
      if (await this.plans.countDocuments({
        from: userId, met: { $ne: true }, createdAt: { $gt: new Date(+now - DAY) },
      }) >= INVITES_A_DAY) {
        throw new ConflictError(`You can invite ${INVITES_A_DAY} new people a day. Try again tomorrow.`);
      }
    }

    const plan: CallPlan = {
      _id: new ObjectId(), pairKey, participants: [userId, to], from: userId, to, status: "open", live: true, at,
      waitingFor: to, ...(met ? { met } : {}),
      expiresAt: at ?? new Date(+now + OPEN_FOR), createdAt: now, updatedAt: now,
    };
    try {
      await this.plans.insertOne(plan);
    } catch (error: any) {
      // They invited each other at the same moment.
      if (error?.code === 11000) throw new ConflictError("They invited you already. You find it under Talk now.");
      throw error;
    }
    await this.tell(plan, to, (name) => [`${name} invites you to a video call`, "Open Delta to see who it is and answer."]);
    return (await this.view(plan, userId, now))!;
  }

  /** Suggests a time, also a new one for a call that was agreed on. The other has to say yes to it. */
  async suggest(userId: ObjectId, planId: ObjectId, at: Date, now = new Date()): Promise<CallPlanView> {
    assertTime(at, now);
    const plan = await this.mine(userId, planId, now);
    await this.live.assertCanTalk(userId);
    const other = otherOf(plan, userId);
    const updated = await this.change(plan, {
      $set: { status: "open", at, waitingFor: other, expiresAt: at, updatedAt: now },
      $unset: { soonSentAt: "", startSentAt: "" },
    });
    // Changing it again before they answered is no reason for another notification.
    if (plan.status === "agreed" || plan.waitingFor?.equals(userId)) {
      await this.tell(updated, other, (name) => [`${name} suggests a time for your call`, "Open Delta to see if it suits you."]);
    } else {
      liveMatchEvents.publishPlans(other);
    }
    return (await this.view(updated, userId, now))!;
  }

  /** Says yes to the time the member saw. */
  async accept(userId: ObjectId, planId: ObjectId, at: Date, now = new Date()): Promise<CallPlanView> {
    const plan = await this.mine(userId, planId, now);
    if (plan.status !== "open" || !plan.waitingFor?.equals(userId) || !plan.at || +plan.at !== +at) {
      throw new ConflictError("This invitation has changed. Have another look at it.");
    }
    await this.live.assertCanTalk(userId);
    const other = otherOf(plan, userId);
    const near = await this.plans.findOne({
      _id: { $ne: plan._id }, status: "agreed", participants: { $in: [userId, other] },
      at: { $gt: new Date(+at - APART), $lt: new Date(+at + APART) },
    });
    if (near) {
      throw new ConflictError(near.participants.some((id) => id.equals(userId))
        ? "You already have a call around that time. Suggest another one."
        : "That time no longer suits them. Suggest another one.");
    }
    const updated = await this.change(plan, {
      $set: { status: "agreed", wasAgreed: true, expiresAt: new Date(+at + PLAN_LATE_MS), updatedAt: now },
      $unset: { waitingFor: "" },
    });
    await this.tell(updated, other, (name) => [`${name} said yes to your call`, "We'll remind you both before it starts."]);
    return (await this.view(updated, userId, now))!;
  }

  /** Says no, takes an invitation back, or calls off what was agreed on. */
  async end(userId: ObjectId, planId: ObjectId, now = new Date()): Promise<void> {
    const plan = await this.plans.findOne({ _id: planId, participants: userId, live: true });
    if (!plan) return;
    await this.close(plan, userId, now);
  }

  /** Before they take a break or delete their account. */
  async leaveAll(userId: ObjectId, now = new Date()): Promise<void> {
    for (const plan of await this.plans.find({ participants: userId, live: true }).toArray()) {
      await this.close(plan, userId, now);
    }
  }

  private async close(plan: CallPlan, userId: ObjectId, now: Date): Promise<void> {
    const said = plan.to.equals(userId) && !plan.wasAgreed ? "declined" : "cancelled";
    const closed = await this.plans.findOneAndUpdate({ _id: plan._id, live: true }, ended(said, now));
    if (!closed) return;
    const other = otherOf(plan, userId);
    // Nobody is told about a "no". Someone who counts on a call is.
    if (plan.wasAgreed && plan.expiresAt > now) {
      await this.tell(plan, other, (name) => [`${name} can't make your call`, "You can invite them again for another time."]);
    } else {
      liveMatchEvents.publishPlans(other);
    }
  }

  /** Sends what is due, and closes what nobody answered. Safe on several servers. */
  async remind(now = new Date()): Promise<number> {
    await this.plans.updateMany({ live: true, expiresAt: { $lte: now } }, ended("expired", now));
    const due = await this.plans.find({
      status: "agreed", at: { $lte: new Date(+now + SOON), $gt: new Date(+now - SOON) },
    }).toArray();
    let sent = 0;
    for (const plan of due) {
      const left = +plan.at! - +now;
      const started = left <= 0;
      const field = started ? "startSentAt" : "soonSentAt";
      // Not two right after each other.
      if (plan[field] || (!started && left < 2 * MINUTE)) continue;
      // Only if nobody changed it since.
      const mine = await this.plans.findOneAndUpdate(
        { _id: plan._id, status: "agreed", at: plan.at, [field]: { $exists: false } }, { $set: { [field]: now } });
      if (!mine) continue;
      if (!(await this.view(mine, mine.from, now)) || !(await this.view(mine, mine.to, now))) continue;
      const minutes = Math.round(left / MINUTE);
      for (const id of mine.participants) {
        await this.tell(mine, id, (name) => started
          ? [`It's time for your call with ${name}`, "Open Delta and say hello."]
          : [`Your call with ${name} is in ${minutes} minutes`, "Open Delta when you are ready."]);
        sent++;
      }
    }
    return sent;
  }

  private async mine(userId: ObjectId, planId: ObjectId, now: Date): Promise<CallPlan> {
    const plan = await this.plans.findOne({ _id: planId, participants: userId, live: true, expiresAt: { $gt: now } });
    // Someone who blocked them, was reported, or hides from them is gone for them.
    if (!plan || !(await this.view(plan, userId, now))) throw new NotFoundError("This invitation");
    return plan;
  }

  /** Fails when the other one changed it in the meantime. */
  private async change(plan: CallPlan, update: object): Promise<CallPlan> {
    const updated = await this.plans.findOneAndUpdate(
      { _id: plan._id, status: plan.status, at: plan.at, updatedAt: plan.updatedAt }, update, { returnDocument: "after" });
    if (!updated) throw new ConflictError("This invitation has changed. Have another look at it.");
    return updated;
  }

  private async view(plan: CallPlan, userId: ObjectId, now: Date): Promise<CallPlanView | null> {
    const other = otherOf(plan, userId);
    const match = await this.matchOf(userId, other);
    const met = match?.status === "active";
    if (match && !met) return null;
    const person = await this.live.personFor(userId, other, now, met);
    if (!person) return null;
    const chat = met && await this.db.collection(COLLECTIONS.CONVERSATIONS).findOne({ matchId: match!._id, status: "active" });
    return {
      id: String(plan._id),
      person,
      status: plan.status === "agreed" ? "agreed" : "open",
      at: plan.at,
      yourTurn: plan.status === "open" && Boolean(plan.waitingFor?.equals(userId)),
      yours: plan.from.equals(userId),
      canStart: plan.status === "agreed" && +plan.at! - PLAN_EARLY_MS <= +now && +plan.at! + PLAN_LATE_MS > +now,
      conversationId: chat ? String(chat._id) : null,
    };
  }

  private matchOf(a: ObjectId, b: ObjectId): Promise<Match | null> {
    return this.db.collection<Match>(COLLECTIONS.MATCHES).findOne({ participantKey: buildParticipantKey(a, b) });
  }

  /** On their phone, and in the app if it is open. The name is the other person's. */
  private async tell(plan: CallPlan, userId: ObjectId, words: (name: string) => [string, string]): Promise<void> {
    liveMatchEvents.publishPlans(userId);
    const other = await this.db.collection<Profile>(COLLECTIONS.PROFILES).findOne({ userId: otherOf(plan, userId) });
    const [title, body] = words(other?.displayName ?? "Someone");
    this.push.notify(userId, { kind: "callPlan", title, body, route: "/live/plans", tag: `call-plan:${plan._id}` });
  }
}

const otherOf = (plan: CallPlan, userId: ObjectId) => plan.participants.find((id) => !id.equals(userId))!;

const ended = (status: CallPlan["status"], now: Date) => ({ $set: { status, updatedAt: now }, $unset: { live: "" as const } });

function assertTime(at: Date, now: Date): void {
  const ahead = +at - +now;
  // A minute of grace for the time it takes to choose.
  if (!(ahead >= SOONEST - MINUTE)) throw new ValidationError("Choose a time at least 15 minutes from now.");
  if (ahead > LATEST) throw new ValidationError("Choose a time in the next two weeks.");
}

export const startCallReminders = (db: Db) =>
  runEvery(db, "call-reminders", CHECK_EVERY, async () => {
    const sent = await new CallPlanService(db).remind();
    if (sent) logger.info({ sent }, "Call reminders sent");
  });
