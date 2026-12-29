/** What a subscription includes. The profile holds the plan that is running. */

import type { Profile } from "../types/profile";
import { PLANS, type Plan } from "../types/subscription";

const WEEK = 7 * 24 * 60 * 60 * 1000;

export function planOf(profile: Pick<Profile, "plan">, now = new Date()): Plan | undefined {
  const { plan } = profile;
  return plan && plan.until > now ? PLANS.find((item) => item.tier === plan.tier) : undefined;
}

export function hasFilters(profile: Pick<Profile, "plan" | "filtersUntil">, now = new Date()): boolean {
  return Boolean(planOf(profile, now) || (profile.filtersUntil && profile.filtersUntil > now));
}

export function seesLikes(profile: Pick<Profile, "plan" | "revealUntil">, now = new Date()): boolean {
  return Boolean(planOf(profile, now) || (profile.revealUntil && profile.revealUntil > now));
}

/** Whether the boost of this week is still there. */
export function hasFreeBoost(profile: Pick<Profile, "plan" | "freeBoostAt">, now = new Date()): boolean {
  if (!planOf(profile, now)?.weeklyBoost) return false;
  return !profile.freeBoostAt || +now - +profile.freeBoostAt >= WEEK;
}
