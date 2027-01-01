import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Profile } from "../types/profile";
import { DAY_MS } from "./activity";
import { interestKey } from "./interest-model";
import type { ShownCard } from "./ranking-model";

export type RecentCard = Pick<ShownCard, "candidate" | "signals" | "shownAt" | "viewedAt" | "decidedAt" | "liked">;

const SEEN_MS = 14 * DAY_MS;
const MOST_SEEN = 60;

/** The viewer's own latest cards. Used for fatigue and for personal weights. */
export async function recentCards(db: Db, viewer: ObjectId): Promise<RecentCard[]> {
  try {
    return await db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ viewer }, { maxTimeMS: 150 }).sort({ shownAt: -1 }).limit(300)
      .project<RecentCard>({ candidate: 1, signals: 1, shownAt: 1, viewedAt: 1, decidedAt: 1, liked: 1 }).toArray();
  } catch (error) {
    logger.warn({ error }, "Recent cards unavailable");
    return [];
  }
}

/** From one half shared interests upwards. Single topics are too common to call two people alike. */
function likeness(a: Set<string>, b: Set<string>): number {
  if (a.size < 2 || b.size < 2) return 0;
  let common = 0;
  for (const tag of a) if (b.has(tag)) common++;
  return Math.max(0, 2 * common / (a.size + b.size - common) - 1);
}

/**
 * How much a profile repeats what this member kept seeing without liking, from
 * 0 to 1. One look-alike says nothing. Likes of similar people take it back,
 * and so does time: after three days a card counts half.
 */
export function fatigue(
  seen: { id: string; interests: string[]; at: number; liked: boolean; decided: boolean }[], now = Date.now(),
) {
  const cards = seen.map((card) => ({ ...card, tags: new Set(card.interests.map(interestKey).filter(Boolean)) }));
  return (id: string, interests: string[]) => {
    const tags = new Set(interests.map(interestKey).filter(Boolean));
    let mass = 0;
    for (const card of cards) {
      const weight = 2 ** (-(now - card.at) / (3 * DAY_MS));
      // Seen before, and left without an answer.
      if (card.id === id) mass += card.decided || now - card.at < DAY_MS ? 0 : 2 * weight;
      else mass += (card.liked ? -2 : 1) * weight * likeness(card.tags, tags);
    }
    const repeated = Math.max(0, mass - 1);
    return repeated / (repeated + 3);
  };
}

export async function deckFatigue(db: Db, cards: RecentCard[], now = Date.now()) {
  const seen = cards
    .flatMap((card) => {
      const at = card.viewedAt ?? card.decidedAt;
      return at && now - +at <= SEEN_MS ? [{ card, at: +at }] : [];
    })
    .sort((a, b) => b.at - a.at).slice(0, MOST_SEEN);
  if (!seen.length) return () => 0;
  try {
    const profiles = await db.collection<Profile>(COLLECTIONS.PROFILES)
      .find({ userId: { $in: seen.map(({ card }) => card.candidate) } }, { maxTimeMS: 150 })
      .project<Pick<Profile, "userId" | "interests">>({ userId: 1, interests: 1 }).toArray();
    const interests = new Map(profiles.map((p) => [String(p.userId), p.interests ?? []]));
    return fatigue(seen.map(({ card, at }) => ({
      id: String(card.candidate), interests: interests.get(String(card.candidate)) ?? [], at,
      liked: Boolean(card.liked), decided: Boolean(card.decidedAt),
    })), now);
  } catch (error) {
    logger.warn({ error }, "Deck fatigue unavailable");
    return () => 0;
  }
}
