/**
 * Delta Plus and Pro, and money the stores give back.
 *
 * Apple tells us about renewals and refunds (POST /store/apple). Google Play is
 * asked instead, every ten minutes, so it needs no more than the service account
 * that also checks purchases.
 */

import type { Collection, Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Profile } from "../types/profile";
import {
  PLANS,
  type Plan,
  type PlanTier,
  type Subscription,
  type SubscriptionPayment,
} from "../types/subscription";
import { TOKEN_PACKAGES, type PurchasePlatform } from "../types/wallet";
import { ConflictError, ValidationError } from "../utils/errors";
import {
  appleTransaction,
  canAskGooglePlay,
  googlePlay,
  readApple,
  skipsStores,
  type AppleTransaction,
  type PurchaseVerifyDeps,
} from "./iap-verify";
import { runEvery } from "./jobs";
import { WalletService } from "./wallet-service";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The stores renew a little late now and then. */
const LEEWAY = HOUR;
const CHECK_EVERY = 10 * MINUTE;
const RECHECK = 12 * HOUR;

/** What a store says about a subscription at this moment. */
interface Status {
  id: string;
  platform: PurchasePlatform;
  plan: Plan;
  productId: string;
  paymentId?: string;
  paidAt: Date;
  expiresAt: Date;
  renews: boolean;
  /** Google Play may still bring it back, for example after a failed payment. */
  open: boolean;
  sandbox: boolean;
  /** Paid with the introductory offer */
  intro: boolean;
  priceCents?: number;
  /** The Google Play subscription this one replaced */
  replaces?: string;
}

interface GoogleSubscription {
  startTime?: string;
  subscriptionState?: string;
  latestOrderId?: string;
  linkedPurchaseToken?: string;
  testPurchase?: object;
  lineItems?: {
    productId?: string;
    expiryTime?: string;
    latestSuccessfulOrderId?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
    offerDetails?: { offerId?: string };
  }[];
}

interface VoidedPurchases {
  tokenPagination?: { nextPageToken?: string };
  voidedPurchases?: { purchaseToken: string; orderId: string }[];
}

const planFor = (productId?: string) =>
  PLANS.find((plan) => Object.values(plan.productIds).includes(productId ?? ""));

const isTokenPackage = (productId: string) =>
  TOKEN_PACKAGES.some((item) => item.platformProductIds.ios === productId);

export class SubscriptionService {
  private subscriptions: Collection<Subscription>;
  private payments: Collection<SubscriptionPayment>;
  private refunds: Collection<{ _id: string; at: Date }>;
  private profiles: Collection<Profile>;
  private wallets: WalletService;

  constructor(private db: Db, private deps: PurchaseVerifyDeps = {}) {
    this.subscriptions = db.collection<Subscription>(COLLECTIONS.SUBSCRIPTIONS);
    this.payments = db.collection<SubscriptionPayment>(COLLECTIONS.SUBSCRIPTION_PAYMENTS);
    this.refunds = db.collection<{ _id: string; at: Date }>(COLLECTIONS.STORE_REFUNDS);
    this.profiles = db.collection<Profile>(COLLECTIONS.PROFILES);
    this.wallets = new WalletService(db);
  }

  /** The subscription that counts for a member, or null. */
  async current(userId: ObjectId, now = new Date()): Promise<Subscription | null> {
    const running = (await this.subscriptions.find({ userId }).toArray()).filter(
      (item) => runsUntil(item) > now,
    );
    const rank = (tier: PlanTier) => PLANS.findIndex((plan) => plan.tier === tier);
    running.sort((a, b) => rank(b.tier) - rank(a.tier) || +b.expiresAt - +a.expiresAt);
    return running[0] ?? null;
  }

  /** After someone bought or restored a subscription in the app. Safe to repeat. */
  async confirm(input: {
    userId: ObjectId;
    platform: PurchasePlatform;
    productId: string;
    transactionId: string;
    receipt: string;
    purchaseToken?: string;
  }, now = new Date()): Promise<Subscription | null> {
    const plan = planFor(input.productId);
    if (!plan) throw new ValidationError("Unknown subscription");
    let status: Status | undefined;
    if (skipsStores(this.deps)) {
      status = {
        id: `${input.platform}:${input.purchaseToken ?? input.transactionId}`,
        platform: input.platform, plan, productId: input.productId, paymentId: input.transactionId,
        paidAt: now, expiresAt: new Date(+now + 30 * 24 * HOUR),
        renews: true, open: true, sandbox: true, intro: false,
      };
    } else if (input.platform === "ios") {
      const transaction = appleTransaction(input.receipt, this.deps);
      if (transaction.productId !== input.productId) {
        throw new ValidationError("Apple purchase does not match the product");
      }
      if (transaction.revocationDate) throw new ValidationError("Apple refunded this purchase");
      status = appleStatus(transaction);
    } else {
      status = await this.askGoogle(input.purchaseToken || input.receipt, now);
    }
    if (!status) throw new ValidationError("This subscription has not been paid for");
    await this.save(status, input.userId, now);
    return this.current(input.userId, now);
  }

  /** What Apple sends to POST /store/apple. Throwing makes Apple send it again. */
  async appleNotification(signedPayload: string, now = new Date()): Promise<void> {
    const notification = readApple<{
      notificationType?: string;
      data?: { bundleId?: string; signedTransactionInfo?: string; signedRenewalInfo?: string };
    }>(signedPayload, this.deps);
    const { notificationType, data } = notification;
    if (!data?.signedTransactionInfo) return; // Such as a test from App Store Connect
    const transaction = appleTransaction(data.signedTransactionInfo, this.deps);
    const paymentId = `ios:${transaction.transactionId}`;
    logger.info({ notificationType, productId: transaction.productId }, "Apple store notification");

    if (isTokenPackage(transaction.productId)) {
      if (notificationType === "REFUND") {
        // Also stops it from being added later, if the app never told us about it.
        await this.refunds.updateOne({ _id: paymentId }, { $set: { at: now } }, { upsert: true });
        await this.wallets.takeBack({ providerReference: paymentId }, now);
      } else if (notificationType === "REFUND_REVERSED") {
        await this.refunds.deleteOne({ _id: paymentId });
        await this.wallets.giveBack({ providerReference: paymentId }, now);
      }
      return;
    }

    if (!planFor(transaction.productId)) return;
    if (notificationType === "REFUND" || notificationType === "REVOKE") {
      await this.refundPayment(paymentId, now);
      const id = `ios:${transaction.originalTransactionId}`;
      const subscription = await this.subscriptions.findOne({ _id: id });
      // A refund of an earlier month does not end the one that is running.
      if (subscription && +subscription.paidAt <= +transaction.purchaseDate) {
        await this.end(subscription, now);
      }
      return;
    }
    if (notificationType === "REFUND_REVERSED") {
      await this.payments.updateOne({ _id: paymentId }, { $unset: { refundedAt: "" } });
      await this.wallets.giveBack({ idempotencyKey: `plan:${paymentId}` }, now);
    }
    const status = appleStatus(transaction);
    if (!status) return;
    if (data.signedRenewalInfo) {
      const renewal = readApple<{ autoRenewStatus?: number; gracePeriodExpiresDate?: number }>(
        data.signedRenewalInfo, this.deps);
      status.renews = renewal.autoRenewStatus === 1;
      // Apple is still trying to collect the payment.
      if ((renewal.gracePeriodExpiresDate ?? 0) > +status.expiresAt) {
        status.expiresAt = new Date(renewal.gracePeriodExpiresDate!);
      }
    }
    await this.save(status, undefined, now);
  }

  /** Renewals, cancellations and refunds at Google Play, and plans that ran out. */
  async check(now = new Date()): Promise<void> {
    if (canAskGooglePlay()) {
      const due = await this.subscriptions
        .find({ platform: "android", nextCheckAt: { $lte: now } })
        .limit(500)
        .toArray();
      for (const subscription of due) await this.recheck(subscription, now);
      await this.checkVoided(now);
    }
    const over = await this.profiles.find({ "plan.until": { $lte: now } }).limit(500).toArray();
    for (const profile of over) await this.applyPlan(profile.userId, now);
  }

  private async recheck(subscription: Subscription, now: Date): Promise<void> {
    try {
      const status = await this.askGoogle(subscription._id.slice("android:".length), now);
      if (status) await this.save(status, undefined, now);
      else await this.end(subscription, now);
    } catch (error) {
      logger.warn({ error, userId: subscription.userId }, "Could not check a subscription");
    }
  }

  /** Purchases that Google Play refunded or took back in the last 30 days. */
  private async checkVoided(now: Date): Promise<void> {
    let page: string | undefined;
    do {
      const query = new URLSearchParams({ type: "1", maxResults: "1000", ...(page ? { token: page } : {}) });
      const answer = await googlePlay<VoidedPurchases>(`voidedpurchases?${query}`, this.deps);
      for (const { orderId, purchaseToken } of answer?.voidedPurchases ?? []) {
        const id = `android:${orderId}`;
        if (await this.refunds.findOne({ _id: id })) continue;
        await this.wallets.takeBack({ providerReference: `android:${purchaseToken}` }, now);
        await this.refundPayment(id, now);
        const subscription = await this.subscriptions.findOne({ _id: `android:${purchaseToken}` });
        if (subscription) await this.recheck(subscription, now);
        // Last, so that it is done again if anything above failed.
        await this.refunds.updateOne({ _id: id }, { $set: { at: now } }, { upsert: true });
      }
      page = answer?.tokenPagination?.nextPageToken;
    } while (page);
  }

  /** Undefined when nothing was paid, or Google Play no longer knows it. */
  private async askGoogle(token: string, now: Date): Promise<Status | undefined> {
    const answer = await googlePlay<GoogleSubscription>(
      `subscriptionsv2/tokens/${encodeURIComponent(token)}`, this.deps);
    const state = answer?.subscriptionState?.replace("SUBSCRIPTION_STATE_", "") ?? "";
    if (!answer || !state || state.startsWith("PENDING")) return undefined;
    // A change of plan at the end of the month lists the next plan too, without an end.
    const items = (answer.lineItems ?? [])
      .flatMap((item) => {
        const plan = planFor(item.productId);
        return plan && item.expiryTime ? [{ item, plan, expiresAt: new Date(item.expiryTime) }] : [];
      })
      .sort((a, b) => +b.expiresAt - +a.expiresAt);
    const latest = items[0];
    if (!latest) return undefined;
    const { item, plan } = latest;
    const pays = ["ACTIVE", "IN_GRACE_PERIOD", "CANCELED"].includes(state);
    return {
      id: `android:${token}`,
      platform: "android",
      plan,
      productId: item.productId!,
      // The latest order may still be unpaid, or belong to the next plan.
      paymentId: item.latestSuccessfulOrderId ??
        (["ACTIVE", "CANCELED"].includes(state) && answer.lineItems!.length === 1
          ? answer.latestOrderId
          : undefined),
      paidAt: now,
      expiresAt: pays || latest.expiresAt < now ? latest.expiresAt : now,
      renews: pays && state !== "CANCELED" && item.autoRenewingPlan?.autoRenewEnabled === true,
      open: state !== "EXPIRED",
      sandbox: Boolean(answer.testPurchase),
      intro: Boolean(item.offerDetails?.offerId),
      replaces: answer.linkedPurchaseToken && `android:${answer.linkedPurchaseToken}`,
    };
  }

  private async save(status: Status, userId: ObjectId | undefined, now: Date): Promise<void> {
    const { id, platform, plan, productId, expiresAt, renews, sandbox } = status;
    const paymentId = status.paymentId && `${platform}:${status.paymentId}`;
    const paid = paymentId ? await this.payments.findOne({ _id: paymentId }) : null;
    // An old receipt must not bring back what Apple refunded. Google Play itself knows.
    if (platform === "ios" && paid?.refundedAt) return;

    const existing = await this.subscriptions.findOne({ _id: id });
    const replaced = status.replaces
      ? await this.subscriptions.findOne({ _id: status.replaces })
      : null;
    const before = existing?.userId ?? replaced?.userId;
    const owner = userId ?? before;
    if (!owner) return; // The app will tell us whose it is.
    if (before && !before.equals(owner)) {
      const other = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: before });
      if (other && other.status !== "deleted") {
        throw new ConflictError("This subscription belongs to another Delta account");
      }
    }

    if (paymentId && !paid) {
      const first = !(await this.payments.findOne({ subscriptionId: id }));
      await this.payments.updateOne(
        { _id: paymentId },
        {
          $setOnInsert: {
            subscriptionId: id, userId: owner, tier: plan.tier, sandbox, paidAt: status.paidAt,
            priceCents: status.priceCents ??
              (status.intro && first ? plan.introPriceCents : plan.priceCents),
          },
        },
        { upsert: true },
      );
    }
    // Also when the payment is known, in case we stopped before this. It counts once.
    if (paymentId && !paid?.refundedAt && plan.monthlyDelts) {
      await this.wallets.grant(owner, plan.monthlyDelts, `plan:${paymentId}`, "plan");
    }

    // Apple's receipts can come late, after a newer one.
    if (!existing || platform === "android" || +existing.paidAt <= +status.paidAt) {
      const justOver = +now - +expiresAt < HOUR;
      const nextCheckAt = platform !== "android" || !status.open
        ? undefined
        : new Date(+expiresAt > +now
            ? Math.min(+expiresAt + MINUTE, +now + RECHECK)
            : +now + (justOver ? CHECK_EVERY : RECHECK));
      await this.subscriptions.updateOne(
        { _id: id },
        {
          $set: {
            userId: owner, platform, tier: plan.tier, productId, expiresAt, renews, sandbox,
            paidAt: platform === "android" && paid ? paid.paidAt : status.paidAt,
            ...(nextCheckAt ? { nextCheckAt } : {}),
            updatedAt: now,
          },
          ...(nextCheckAt ? {} : { $unset: { nextCheckAt: "" } }),
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
    }
    if (replaced) await this.end(replaced, now);
    await this.applyPlan(owner, now);
    if (before && !before.equals(owner)) await this.applyPlan(before, now);
  }

  private async end(subscription: Subscription, now: Date): Promise<void> {
    await this.subscriptions.updateOne(
      { _id: subscription._id },
      {
        $set: {
          expiresAt: subscription.expiresAt < now ? subscription.expiresAt : now,
          renews: false,
          updatedAt: now,
        },
        $unset: { nextCheckAt: "" },
      },
    );
    await this.applyPlan(subscription.userId, now);
  }

  private async refundPayment(paymentId: string, now: Date): Promise<void> {
    await this.wallets.takeBack({ idempotencyKey: `plan:${paymentId}` }, now);
    await this.payments.updateOne(
      { _id: paymentId, refundedAt: { $exists: false } },
      { $set: { refundedAt: now } },
    );
  }

  /** Puts the running plan on the profile, where every feature looks for it. */
  private async applyPlan(userId: ObjectId, now: Date): Promise<void> {
    const subscription = await this.current(userId, now);
    const plan = subscription && PLANS.find((item) => item.tier === subscription.tier);
    const until = subscription ? runsUntil(subscription) : now;
    await this.profiles.updateOne(
      { userId },
      plan ? { $set: { plan: { tier: plan.tier, until } } } : { $unset: { plan: "" } },
    );
    // A trip that came with the plan lasts as long as the plan.
    await this.profiles.updateOne(
      { userId, travelIncluded: true },
      plan?.travel
        ? { $set: { travelUntil: until } }
        : { $set: { travelUntil: now }, $unset: { travelIncluded: "" } },
    );
  }
}

const runsUntil = (item: Subscription) =>
  new Date(+item.expiresAt + (item.renews ? LEEWAY : 0));

function appleStatus(transaction: AppleTransaction): Status | undefined {
  const plan = planFor(transaction.productId);
  if (!plan || !transaction.expiresDate) return undefined;
  return {
    id: `ios:${transaction.originalTransactionId}`,
    platform: "ios",
    plan,
    productId: transaction.productId,
    paymentId: transaction.transactionId,
    paidAt: new Date(transaction.purchaseDate),
    expiresAt: new Date(transaction.expiresDate),
    renews: true,
    open: true,
    sandbox: transaction.environment === "Sandbox",
    intro: transaction.offerType === 1,
    // Apple counts in thousandths.
    priceCents: transaction.currency === "USD" && transaction.price !== undefined
      ? Math.round(transaction.price / 10)
      : undefined,
  };
}

export function startStoreChecks(db: Db): () => void {
  return runEvery(db, "stores", CHECK_EVERY, () => new SubscriptionService(db).check());
}

