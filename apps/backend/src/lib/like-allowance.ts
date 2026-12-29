/**
 * How many likes someone may send a day. Few, so that a like means something,
 * and some more at the weekend, when people have time to meet.
 */

import type { ObjectId, Collection, ClientSession } from "mongodb";
import type { Like } from "../types/matching";
import type { Profile } from "../types/profile";
import { planOf } from "./plans";
import { hasKnownLocation } from "./profile-service";
import { UNVERIFIED_LIKES } from "./verification-service";

export const WEEKDAY_LIKES = 20;
export const WEEKEND_LIKES = 30;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export interface LikeAllowance {
  limit: number;
  left: number;
  resetsAt: Date;
}

/** The day it is where someone lives, within an hour or so, from their longitude. */
export function likeDay(profile: Pick<Profile, "location">, now: Date) {
  const longitude = hasKnownLocation(profile.location) ? profile.location.coordinates[0] : 0;
  const offset = Math.round(longitude / 15) * HOUR;
  const local = now.getTime() + offset;
  const start = new Date(Math.floor(local / DAY) * DAY - offset);
  const weekday = new Date(local).getUTCDay();
  return {
    start,
    end: new Date(start.getTime() + DAY),
    limit: weekday === 0 || weekday === 6 ? WEEKEND_LIKES : WEEKDAY_LIKES,
  };
}

export async function getLikeAllowance(
  likes: Collection<Like>,
  userId: ObjectId,
  profile: Pick<Profile, "location" | "extraLikesUntil" | "extraLikes" | "verificationStatus" | "plan">,
  now = new Date(),
  session?: ClientSession,
): Promise<LikeAllowance & { used: number }> {
  const { start, end, limit: base } = likeDay(profile, now);
  // Bought likes wait too, or anyone could pay their way around the check.
  const limit = profile.verificationStatus !== "verified"
    ? UNVERIFIED_LIKES
    : base * (planOf(profile, now)?.likesTimes ?? 1) + (profile.extraLikesUntil && profile.extraLikesUntil > now ? profile.extraLikes ?? 0 : 0);
  const used = await likes.countDocuments({ fromUserId: userId, createdAt: { $gte: start } }, { session });
  return { used, limit, left: Math.max(0, limit - used), resetsAt: end };
}
