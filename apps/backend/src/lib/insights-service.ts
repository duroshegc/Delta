/**
 * The dashboard's figures. Everything here is counted from what is stored; a
 * figure that cannot be known yet is null, never zero.
 */

import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import { TOKEN_PACKAGES } from "../types/wallet";
import { DAY_MS, dayOf } from "./activity";
import { getRequestMetrics } from "./request-metrics";
import { WEEKDAY_LIKES, WEEKEND_LIKES } from "./like-allowance";
import { RATE_LIMITS } from "../config/rate-limits";
import { WELCOME_DELTS } from "../types/wallet";
import { env } from "../config/env";
import { clearlyLower, currentModel, type RankingModel, type Trial } from "./ranking-model";
import { SEGMENTS } from "./matching-policy";
import { learnStarters } from "./chat-starters";
import { timingResult } from "./reminder-timing";
import { picksResult } from "./daily-picks";
import { currentTurns } from "./your-turn";
import { currentComebacks } from "./comebacks";
import { bestHour } from "./best-hour";
import { currentTaste } from "./taste-groups";
import { relatedInterests } from "./related-interests";
import { PLANS, type Subscription, type SubscriptionPayment } from "../types/subscription";
import { TRAVEL_COST } from "./travel";
import { PERK_PRICES } from "./discovery-perks";
import {
  EXTRA_RANDOM_COST,
  FREE_RANDOM_CALLS,
  FREE_RANDOM_CALLS_FIRST_DAY,
  LIVE_MATCH_COST,
} from "./live-match-service";

/** Rates are taken from this many of the latest records, which keeps them quick. */
const SAMPLE = 2000;
const TREND_DAYS = 14;
const MEMBER = { role: { $nin: ["super_admin", "admin", "trust_safety_manager", "moderator", "support", "finance", "analyst"] }, status: { $ne: "deleted" } };

const share = (part: number, whole: number) => (whole ? part / whole : null);
const average = (values: number[]) =>
  values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

function top(values: Array<string | undefined>, count = 8) {
  const totals = new Map<string, number>();
  for (const value of values) if (value) totals.set(value, (totals.get(value) ?? 0) + 1);
  return [...totals]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, count);
}

export class InsightsService {
  constructor(private db: Db, private now = new Date()) {}

  private count(name: string, query: object = {}) {
    return this.db.collection(name).countDocuments(query);
  }

  private daysAgo(days: number) {
    return new Date(this.now.getTime() - days * DAY_MS);
  }

  private startOfToday() {
    return new Date(`${dayOf(this.now)}T00:00:00.000Z`);
  }

  async getAnalytics() {
    const [growth, datingFunnel, liveMatchFunnel, revenue, safety, trends, right, ranking, hours] = await Promise.all([
      this.growth(),
      this.dating(),
      this.live(),
      this.revenue(),
      this.safety(),
      this.trends(),
      this.rightNow(),
      this.ranking(),
      bestHour(this.db, env.POWER_HOUR, env.POWER_HOUR_TIMEZONE, this.now),
    ]);
    const { topInterests, ...rest } = growth;
    return {
      growth: rest,
      datingFunnel,
      liveMatchFunnel,
      revenue,
      safety,
      trends,
      rightNow: right,
      ranking,
      bestHour: hours,
      topInterests,
      operational: getRequestMetrics(),
    };
  }

  /** What discovery and live calls learned, and whether it helps those who get it. */
  private async ranking() {
    const [links, taste, starters, timing, picks, turns, comebacks] = await Promise.all([
      relatedInterests(this.db), currentTaste(this.db), learnStarters(this.db, this.now),
      timingResult(this.db, this.now), picksResult(this.db, this.now),
      currentTurns(this.db), currentComebacks(this.db),
    ]);
    const [discovery, calls] = await Promise.all(
      (["discovery", "calls"] as const).map(async (id) => {
        const model = await currentModel(this.db, id);
        const arm = (name: "learned" | "holdout", arms: RankingModel["arms"]) => {
          const result = arms?.[name];
          return {
            total: result?.total ?? 0,
            goodRate: share(result?.good ?? 0, result?.total ?? 0),
            likeRate: share(result?.likes ?? 0, result?.total ?? 0),
            badRate: share(result?.bad ?? 0, result?.total ?? 0),
            returnRate: share(result?.returned ?? 0, result?.members ?? 0),
          };
        };
        const trial = (name: Trial) => ({
          status: model?.trials?.[name]?.stopped ? "stopped" : name === "taste" && !taste?.ready ? "waiting" : "on",
          used: arm("learned", model?.trials?.[name]?.arms),
          control: arm("holdout", model?.trials?.[name]?.arms),
        });
        return {
          status: model?.weights ? "learned" : model?.stopped ? "stopped" : "standard",
          trainedAt: model?.trainedAt ?? null,
          examples: model?.examples ?? 0,
          standardAccuracy: model?.standardAccuracy ?? null,
          learnedAccuracy: model?.learnedAccuracy ?? null,
          learned: arm("learned", model?.arms),
          control: arm("holdout", model?.arms),
          related: trial("related"),
          reciprocal: trial("reciprocal"),
          conversation: trial("conversation"),
          personal: trial("personal"),
          segments: model?.segments ? SEGMENTS.map((name) => {
            const { current, baseline } = model.segments![name];
            const [now, before] = [{ of: current.count, count: current.wins }, { of: baseline.count, count: baseline.wins }];
            return {
              name, members: { current: current.count, baseline: baseline.count },
              current: share(current.wins, current.count), baseline: share(baseline.wins, baseline.count),
              verdict: clearlyLower(now, before) ? "worse" : clearlyLower(before, now) ? "better" : "unclear",
            };
          }) : null,
          topThree: model?.topThree ?? null,
          frontViews: model?.frontViews ?? null,
          policy: model?.policy ?? null,
          ...(id === "discovery" ? {
            taste: trial("taste"), bestPhoto: trial("bestPhoto"), rhythm: trial("rhythm"), fatigue: trial("fatigue"),
          } : {}),
        };
      }),
    );
    const chats = (arm: { total: number; good: number; bad: number }) =>
      ({ goodRate: share(arm.good, arm.total), badRate: share(arm.bad, arm.total), returnRate: null });
    const returning = (arm: "used" | "control") => {
      const { total = 0, back = 0 } = comebacks?.arms[arm] ?? {};
      return { goodRate: share(back, total), badRate: null, returnRate: null };
    };
    return {
      discovery: discovery!, calls: calls!,
      comebacks: {
        members: comebacks?.arms.used.total ?? 0,
        offRate: {
          used: share(comebacks?.arms.used.off ?? 0, comebacks?.arms.used.total ?? 0),
          control: share(comebacks?.arms.control.off ?? 0, comebacks?.arms.control.total ?? 0),
        },
        status: comebacks?.stopped ? "stopped" : "on",
        used: returning("used"),
        control: returning("control"),
      },
      relatedInterests: { profiles: links.profiles, strongest: links.strongest(8) },
      taste: { accuracy: taste?.accuracy ?? null, members: taste?.members ?? 0, likes: taste?.likes ?? 0 },
      yourTurn: {
        chats: turns?.arms.used.total ?? 0,
        learned: Boolean(turns?.weights),
        wentOnRate: {
          used: share(turns?.arms.used.wentOn ?? 0, turns?.arms.used.total ?? 0),
          control: share(turns?.arms.control.wentOn ?? 0, turns?.arms.control.total ?? 0),
        },
        status: turns?.stopped ? "stopped" : "on",
        used: {
          goodRate: share(turns?.arms.used.answered ?? 0, turns?.arms.used.total ?? 0),
          badRate: share(turns?.arms.used.bad ?? 0, turns?.arms.used.total ?? 0), returnRate: null,
        },
        control: {
          goodRate: share(turns?.arms.control.answered ?? 0, turns?.arms.control.total ?? 0),
          badRate: share(turns?.arms.control.bad ?? 0, turns?.arms.control.total ?? 0), returnRate: null,
        },
      },
      dailyPicks: {
        seen: picks.arms.used.total,
        chatRate: share(picks.arms.used.good, picks.arms.used.total),
        status: picks.stopped ? "stopped" : "on",
        used: {
          goodRate: share(picks.arms.used.matched, picks.arms.used.total),
          badRate: share(picks.bad, picks.likes),
          returnRate: share(picks.arms.used.returned, picks.arms.used.total),
        },
        control: {
          goodRate: share(picks.arms.control.matched, picks.arms.control.total),
          badRate: picks.badRateElsewhere,
          returnRate: share(picks.arms.control.returned, picks.arms.control.total),
        },
      },
      reminders: {
        members: timing.arms.used.total + timing.arms.control.total,
        status: timing.stopped ? "stopped" : "on",
        used: { goodRate: share(timing.arms.used.came, timing.arms.used.total), badRate: null, returnRate: null },
        control: { goodRate: share(timing.arms.control.came, timing.arms.control.total), badRate: null, returnRate: null },
      },
      chatStarters: {
        offers: starters.offers,
        best: [...starters.counts]
          .filter(([, { shown }]) => shown >= 50)
          .map(([id, { shown, answered }]) => ({ id, rate: answered / shown }))
          .sort((a, b) => b.rate - a.rate).slice(0, 3),
        status: starters.stopped ? "stopped" : "on",
        used: chats(starters.arms.used),
        control: chats(starters.arms.control),
      },
    };
  }

  private async activeSince(days: number): Promise<number> {
    const from = dayOf(this.daysAgo(days - 1));
    const [row] = await this.db
      .collection(COLLECTIONS.DAILY_ACTIVITY)
      .aggregate<{ total: number }>([
        { $match: { day: { $gte: from } } },
        { $group: { _id: "$userId" } },
        { $count: "total" },
      ])
      .toArray();
    return row?.total ?? 0;
  }

  /** Of the people who joined, how many were here exactly n days later. */
  private async retention(days: number): Promise<number | null> {
    const activity = this.db.collection(COLLECTIONS.DAILY_ACTIVITY);
    const [first] = await activity.find({}).sort({ day: 1 }).limit(1).toArray();
    if (!first) return null;
    // Nothing is known about people who joined before days were recorded.
    const from = new Date(
      Math.max(this.daysAgo(days + 30).getTime(), new Date(`${first.day}T00:00:00Z`).getTime()),
    );
    // The day itself has to be over.
    const until = new Date(this.startOfToday().getTime() - days * DAY_MS);
    if (from >= until) return null;
    const joined = await this.db
      .collection(COLLECTIONS.USERS)
      .find({ ...MEMBER, createdAt: { $gte: from, $lt: until } })
      .sort({ createdAt: -1 })
      .limit(SAMPLE)
      .project<{ _id: ObjectId; createdAt: Date }>({ _id: 1, createdAt: 1 })
      .toArray();
    if (!joined.length) return null;
    const active = new Set(
      (
        await activity
          .find({ userId: { $in: joined.map((user) => user._id) }, day: { $gte: dayOf(from) } })
          .project<{ userId: ObjectId; day: string }>({ userId: 1, day: 1 })
          .toArray()
      ).map((entry) => `${entry.userId}:${entry.day}`),
    );
    const back = joined.filter((user) =>
      active.has(`${user._id}:${dayOf(new Date(user.createdAt.getTime() + days * DAY_MS))}`),
    );
    return back.length / joined.length;
  }

  private async growth() {
    const [users, profiles, verified, complete, today, week, dau, wau, mau, d1, d7, d30, recent] =
      await Promise.all([
        this.count(COLLECTIONS.USERS, MEMBER),
        this.count(COLLECTIONS.PROFILES),
        this.count(COLLECTIONS.PROFILES, { verificationStatus: "verified" }),
        this.count(COLLECTIONS.PROFILES, { completionScore: { $gte: 80 } }),
        this.count(COLLECTIONS.USERS, { ...MEMBER, createdAt: { $gte: this.startOfToday() } }),
        this.count(COLLECTIONS.USERS, { ...MEMBER, createdAt: { $gte: this.daysAgo(7) } }),
        this.activeSince(1),
        this.activeSince(7),
        this.activeSince(30),
        this.retention(1),
        this.retention(7),
        this.retention(30),
        this.db
          .collection(COLLECTIONS.PROFILES)
          .find({})
          .sort({ createdAt: -1 })
          .limit(SAMPLE)
          .project<{ country?: string; interests?: string[] }>({ country: 1, interests: 1 })
          .toArray(),
      ]);
    return {
      users,
      profiles,
      signupsToday: today,
      signupsWeek: week,
      dau,
      wau,
      mau,
      profileCompletionRate: share(complete, profiles),
      verificationRate: share(verified, profiles),
      retentionD1: d1,
      retentionD7: d7,
      retentionD30: d30,
      regions: top(recent.map((profile) => profile.country)),
      topInterests: top(recent.flatMap((profile) => profile.interests ?? [])),
    };
  }

  private async dating() {
    const [likes, matches, conversations] = await Promise.all([
      this.count(COLLECTIONS.LIKES),
      this.count(COLLECTIONS.MATCHES, { status: "active" }),
      this.db
        .collection(COLLECTIONS.CONVERSATIONS)
        .find({ lastMessageAt: { $gt: new Date(0) } })
        .sort({ lastMessageAt: -1 })
        .limit(200)
        .project<{ _id: ObjectId }>({ _id: 1 })
        .toArray(),
    ]);
    const messages = await this.db
      .collection(COLLECTIONS.MESSAGES)
      // A comment that came with a like is not yet a word in the chat.
      .find({ conversationId: { $in: conversations.map((item) => item._id) }, type: { $ne: "call" }, aboutPhotoId: { $exists: false } })
      .sort({ createdAt: -1 })
      .limit(20_000)
      .project<{ conversationId: ObjectId; senderId: ObjectId }>({ conversationId: 1, senderId: 1 })
      .toArray();
    const writers = new Map<string, Set<string>>();
    for (const message of messages) {
      const id = message.conversationId.toString();
      if (!writers.has(id)) writers.set(id, new Set());
      writers.get(id)!.add(message.senderId.toString());
    }
    const answered = [...writers.values()].filter((people) => people.size > 1).length;
    const chatsStarted = await this.count(COLLECTIONS.CONVERSATIONS, {
      lastMessageAt: { $gt: new Date(0) },
    });
    return {
      likes,
      matches,
      chatsStarted,
      matchRate: share(matches, likes),
      replyRate: share(answered, writers.size),
      steps: [
        { label: "Likes", value: likes },
        { label: "Matches", value: matches },
        { label: "Chats started", value: chatsStarted },
      ],
    };
  }

  private async live() {
    const sessions = this.db.collection(COLLECTIONS.LIVE_SESSIONS);
    const month = { createdAt: { $gte: this.daysAgo(30) } };
    const [total, searches, matched, recent, durations] = await Promise.all([
      this.count(COLLECTIONS.LIVE_SESSIONS),
      this.count(COLLECTIONS.LIVE_MATCH_TICKETS, { ...month, status: { $ne: "searching" } }),
      this.count(COLLECTIONS.LIVE_MATCH_TICKETS, { ...month, status: "matched" }),
      sessions.find(month).sort({ createdAt: -1 }).limit(500).toArray(),
      sessions.aggregate<{ seconds: number }>([
        { $match: { ...month, status: "completed", durationSeconds: { $gt: 0 } } },
        { $group: { _id: null, seconds: { $sum: "$durationSeconds" } } },
      ]).toArray(),
    ]);
    const tickets = await this.db
      .collection(COLLECTIONS.LIVE_MATCH_TICKETS)
      .find({ _id: { $in: recent.flatMap((session) => session.ticketIds ?? []) } })
      .toArray();
    const madeAt = new Map(recent.map((session) => [session.sessionId, session.createdAt.getTime()]));
    const waits = tickets
      .filter((ticket) => madeAt.has(ticket.sessionId))
      .map((ticket) => (madeAt.get(ticket.sessionId)! - ticket.createdAt.getTime()) / 1000);
    const talked = recent.filter((session) => session.durationSeconds > 0);
    const reports = await this.db
      .collection(COLLECTIONS.REPORTS)
      .find({ "context.liveSessionId": { $in: talked.map((session) => session.sessionId) } })
      .toArray();
    return {
      sessions: total,
      // Two people per connected call, across free, paid and direct modes.
      participantMinutes30d: ((durations[0]?.seconds ?? 0) * 2) / 60,
      searches,
      matchSuccessRate: share(matched, searches),
      averageWaitSeconds: average(waits),
      averageDurationSeconds: average(talked.map((session) => session.durationSeconds)),
      reportRate: share(
        new Set(reports.map((report) => report.context.liveSessionId)).size,
        talked.length,
      ),
    };
  }

  private async purchases(days: number) {
    const purchases = await this.db
      .collection(COLLECTIONS.WALLET_TRANSACTIONS)
      .find({
        type: "purchase",
        status: "completed",
        refundedAt: { $exists: false },
        "metadata.sandbox": { $ne: true },
        createdAt: { $gte: this.daysAgo(days) },
      })
      .project<{ userId: ObjectId; productId?: string; amount: number; createdAt: Date }>({
        userId: 1,
        productId: 1,
        amount: 1,
        createdAt: 1,
      })
      .toArray();
    const payments = await this.db
      .collection<SubscriptionPayment>(COLLECTIONS.SUBSCRIPTION_PAYMENTS)
      .find({ sandbox: false, refundedAt: { $exists: false }, paidAt: { $gte: this.daysAgo(days) } })
      .toArray();
    const plans = payments.map((payment) => ({
      userId: payment.userId,
      amount: 0,
      createdAt: payment.paidAt,
      name: PLANS.find((plan) => plan.tier === payment.tier)?.name,
      usd: payment.priceCents / 100,
    }));
    const packages = purchases.map((purchase) => {
      const found = TOKEN_PACKAGES.find((item) =>
        [item.productId, item.platformProductIds.ios, item.platformProductIds.android].includes(
          purchase.productId ?? "",
        ),
      );
      return { ...purchase, name: found?.name, usd: (found?.priceCents ?? 0) / 100 };
    });
    return [...packages, ...plans];
  }

  /** What the stores gave back in the last 30 days, and who has a plan. */
  private async plansAndRefunds() {
    const back = { refundedAt: { $gte: this.daysAgo(30) } };
    const [purchases, payments, running, owing] = await Promise.all([
      this.db.collection(COLLECTIONS.WALLET_TRANSACTIONS)
        .find({ ...back, type: "purchase", "metadata.sandbox": { $ne: true } }).toArray(),
      this.db.collection<SubscriptionPayment>(COLLECTIONS.SUBSCRIPTION_PAYMENTS)
        .find({ ...back, sandbox: false }).toArray(),
      this.db.collection<Subscription>(COLLECTIONS.SUBSCRIPTIONS)
        .find({ sandbox: false, expiresAt: { $gt: this.now } }).toArray(),
      this.count(COLLECTIONS.WALLETS, { balance: { $lt: 0 } }),
    ]);
    const cents = [
      ...purchases.map((purchase) => Number(purchase.metadata?.priceCents ?? 0)),
      ...payments.map((payment) => payment.priceCents),
    ];
    return {
      refunds: cents.length,
      refunded: cents.reduce((sum, value) => sum + value, 0) / 100,
      owingMembers: owing,
      subscribers: running.length,
      subscribersLeaving: running.filter((item) => !item.renews).length,
      byPlan: PLANS.map((plan) => ({
        label: plan.name, value: running.filter((item) => item.tier === plan.tier).length,
      })),
    };
  }

  private async sum(name: string, field: string): Promise<number> {
    const [row] = await this.db
      .collection(name)
      .aggregate<{ total: number }>([{ $group: { _id: null, total: { $sum: `$${field}` } } }])
      .toArray();
    return row?.total ?? 0;
  }

  /** List prices in dollars, before the stores take their part, without refunds. */
  private async revenue() {
    const [purchases, inWallets, reserved, users, plans] = await Promise.all([
      this.purchases(365),
      this.sum(COLLECTIONS.WALLETS, "balance"),
      this.sum(COLLECTIONS.WALLETS, "reservedBalance"),
      this.count(COLLECTIONS.USERS, MEMBER),
      this.plansAndRefunds(),
    ]);
    const since = (date: Date) =>
      purchases
        .filter((purchase) => purchase.createdAt >= date)
        .reduce((sum, purchase) => sum + purchase.usd, 0);
    const buyers = new Set<string>();
    const repeatBuyers = new Set<string>();
    for (const purchase of purchases) {
      const id = String(purchase.userId);
      if (buyers.has(id)) repeatBuyers.add(id);
      buyers.add(id);
    }
    const packages = top(purchases.map((purchase) => purchase.name));
    return {
      today: since(this.startOfToday()),
      week: since(this.daysAgo(7)),
      month: since(this.daysAgo(30)),
      year: since(this.daysAgo(365)),
      purchases: purchases.length,
      purchasedTokens: purchases.reduce((sum, purchase) => sum + purchase.amount, 0),
      deltsInWallets: inWallets,
      deltsReserved: reserved,
      buyerRate: share(buyers.size, users),
      repeatBuyerRate: share(repeatBuyers.size, buyers.size),
      byPackage: packages,
      ...plans,
    };
  }

  private async safety() {
    const [reports, openReports, banned, suspended, recent] = await Promise.all([
      this.count(COLLECTIONS.REPORTS),
      this.count(COLLECTIONS.REPORTS, { status: "open" }),
      this.count(COLLECTIONS.USERS, { status: "banned" }),
      this.count(COLLECTIONS.USERS, { status: "suspended" }),
      this.db
        .collection(COLLECTIONS.REPORTS)
        .find({})
        .sort({ createdAt: -1 })
        .limit(SAMPLE)
        .project<{ category: string; reportedUserId: ObjectId }>({ category: 1, reportedUserId: 1 })
        .toArray(),
    ]);
    const perMember = top(recent.map((report) => report.reportedUserId.toString()), recent.length);
    return {
      reports,
      openReports,
      banned,
      suspended,
      repeatOffenders: perMember.filter((member) => member.value > 1).length,
      categoryBreakdown: top(recent.map((report) => report.category.replace(/_/g, " "))),
    };
  }

  private async trends() {
    const start = new Date(this.startOfToday().getTime() - (TREND_DAYS - 1) * DAY_MS);
    const purchases = this.purchases(TREND_DAYS);
    return Promise.all(
      Array.from({ length: TREND_DAYS }, async (_, index) => {
        const from = new Date(start.getTime() + index * DAY_MS);
        const during = { createdAt: { $gte: from, $lt: new Date(from.getTime() + DAY_MS) } };
        const day = dayOf(from);
        const [users, sessions, reports, bought] = await Promise.all([
          this.count(COLLECTIONS.USERS, { ...MEMBER, ...during }),
          this.count(COLLECTIONS.LIVE_SESSIONS, during),
          this.count(COLLECTIONS.REPORTS, during),
          purchases,
        ]);
        const revenue = bought
          .filter((purchase) => dayOf(purchase.createdAt) === day)
          .reduce((sum, purchase) => sum + purchase.usd, 0);
        return { label: day.slice(5), users, sessions, reports, revenue };
      }),
    );
  }

  private async rightNow() {
    const waiting = { moderationStatus: { $in: ["pending", "flagged", "under_review"] } };
    const [searching, calls, photosWaiting, selfiesWaiting, openAppeals, possibleScams] = await Promise.all([
      this.count(COLLECTIONS.LIVE_MATCH_TICKETS, {
        status: "searching",
        expiresAt: { $gt: this.now },
      }),
      // An old call that is still open lost its ending somewhere.
      this.count(COLLECTIONS.LIVE_SESSIONS, {
        status: "active",
        createdAt: { $gte: new Date(this.now.getTime() - 4 * 60 * 60 * 1000) },
      }),
      this.count(COLLECTIONS.MEDIA, { ...waiting, mediaType: { $nin: ["verification_selfie", "verification_video"] } }),
      this.count(COLLECTIONS.MEDIA, { ...waiting, mediaType: { $in: ["verification_selfie", "verification_video"] } }),
      this.count(COLLECTIONS.APPEALS, { status: "open" }),
      this.count(COLLECTIONS.SCAM_RISKS, { open: true }),
    ]);
    return { searching, calls, photosWaiting, selfiesWaiting, openAppeals, possibleScams };
  }
}

/** The rules the API works by. They are part of the code, so this only shows them. */
export function getSettings() {
  return {
    likes: { weekday: WEEKDAY_LIKES, weekend: WEEKEND_LIKES },
    delts: { welcome: WELCOME_DELTS, weekly: 10, weeklyUpTo: 30, interestCall: LIVE_MATCH_COST },
    calls: {
      freeFirstDay: FREE_RANDOM_CALLS_FIRST_DAY,
      freeDaily: FREE_RANDOM_CALLS,
      extraRandom: EXTRA_RANDOM_COST,
      powerHour: env.POWER_HOUR === "off" ? null : `${env.POWER_HOUR} ${env.POWER_HOUR_TIMEZONE}`,
    },
    perks: { ...PERK_PRICES, travel: TRAVEL_COST },
    packages: TOKEN_PACKAGES.map((item) => ({
      name: item.name,
      delts: item.tokens + item.bonusTokens,
      priceUsd: item.priceCents / 100,
    })),
    trust: [
      { label: "Photos and chats need a closer look", below: 70 },
      { label: "No live calls", below: 50 },
      { label: "No messages or likes", below: 40 },
    ],
    rateLimits: Object.entries(RATE_LIMITS).map(([key, limit]) => ({
      key,
      max: limit.max,
      windowSeconds: limit.window,
    })),
  };
}
