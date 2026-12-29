import type { ObjectId } from "mongodb";
import type { PurchasePlatform } from "./wallet";

export type PlanTier = "plus" | "pro";

export interface Plan {
  tier: PlanTier;
  name: string;
  productIds: Record<PurchasePlatform, string>;
  /** A month, in US cents. What people pay is set in the stores, so keep these in step. */
  priceCents: number;
  /** The first month, as an introductory offer in both stores */
  introPriceCents: number;
  /** How many times the free likes of the day */
  likesTimes: number;
  /** Added with every payment */
  monthlyDelts: number;
  weeklyBoost: boolean;
  travel: boolean;
}

/** Both include undo, who liked you and the advanced filters. The best comes last. */
export const PLANS: Plan[] = [
  {
    tier: "plus",
    name: "Delta Plus",
    productIds: { ios: "com.delta.plus.monthly", android: "delta_plus" },
    priceCents: 399,
    introPriceCents: 199,
    likesTimes: 2,
    monthlyDelts: 0,
    weeklyBoost: false,
    travel: false,
  },
  {
    tier: "pro",
    name: "Delta Pro",
    productIds: { ios: "com.delta.pro.monthly", android: "delta_pro" },
    priceCents: 799,
    introPriceCents: 399,
    likesTimes: 4,
    monthlyDelts: 100,
    weeklyBoost: true,
    travel: true,
  },
];

/** One subscription at a store. Renewals and changes of plan update it. */
export interface Subscription {
  /** "ios:" with the original transaction, or "android:" with the purchase token */
  _id: string;
  userId: ObjectId;
  platform: PurchasePlatform;
  tier: PlanTier;
  productId: string;
  /** When the current month was paid */
  paidAt: Date;
  expiresAt: Date;
  renews: boolean;
  sandbox: boolean;
  /** Google Play only: when to ask how it is going */
  nextCheckAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** One month that someone paid for */
export interface SubscriptionPayment {
  /** The platform with the transaction or order id */
  _id: string;
  subscriptionId: string;
  userId: ObjectId;
  tier: PlanTier;
  priceCents: number;
  sandbox: boolean;
  paidAt: Date;
  refundedAt?: Date;
}
