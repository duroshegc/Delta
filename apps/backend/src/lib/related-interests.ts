import type { Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Profile } from "../types/profile";
import { interestKey } from "./interest-model";

/**
 * Learns which interests are related from the profiles alone, so it works
 * before there are likes, matches or calls. Someone who likes hiking then
 * gets some credit with someone who likes camping.
 *
 * Each interest is described by the others it is chosen with more often than
 * chance would explain. Two interests are related when those descriptions are
 * alike, which also finds the ones people see as either-or.
 *
 * It starts from the groups in the app's own list, as a weak guess. Profiles
 * confirm that, take it back, or add links between the groups.
 */

/** The same groups as in interest_picker.dart. A test compares them. */
export const INTEREST_GROUPS = [
  // Outdoors
  ["Hiking", "Camping", "Travel", "Road trips", "Kayaking", "Beaches", "Stargazing", "Gardening", "Skiing",
    "Birdwatching"],
  // Food & drink
  ["Food", "Cooking", "Coffee", "Baking", "Brunch", "Street food", "Sushi", "Tea", "Farmers markets",
    "Trying new restaurants"],
  // Music
  ["Music", "Live music", "Festivals", "Karaoke", "Indie", "Hip-hop", "Jazz", "Electronic music",
    "Playing guitar", "Vinyl"],
  // Active
  ["Fitness", "Running", "Yoga", "Pilates", "Climbing", "Cycling", "Tennis", "Pickleball", "Swimming",
    "Basketball", "Soccer", "Dancing"],
  // Creative
  ["Art", "Design", "Photography", "Pottery", "Painting", "Drawing", "Writing", "Fashion", "Knitting",
    "DIY"],
  // Culture
  ["Movies", "Books", "Museums", "Comedy", "Theater", "Anime", "Podcasts", "Documentaries", "Poetry",
    "Languages"],
  // Games & tech
  ["Gaming", "Board games", "Chess", "Trivia", "Puzzles", "Coding", "Tabletop RPGs", "Escape rooms",
    "Science"],
  // Everyday
  ["Dogs", "Cats", "Volunteering", "Thrifting", "Meditation", "Plants", "Picnics", "Mindfulness",
    "Family time", "Long walks"],
];

export interface RelatedInterests {
  /** How many it learned from */
  profiles: number;
  /** How related the interests are that two people do not share, between 0 and 1 */
  score(own: string[], other: string[]): number;
  /** The closest pairs, for the dashboard */
  strongest(count: number): [string, string][];
}

const MAX_PROFILES = 5000;
/** Rarer interests that are not in the list say too little, and could point to one person. */
const MIN_CHOSEN = 10;
const MIN_TOGETHER = 5;
const MAX_INTERESTS = 300;
/** The guess: how much more often than chance interests of one group go together... */
const GROUP_LIFT = 1.4;
/** ...and how many expected pairs it takes for profiles to count as much as the guess. */
const GUESS = 10;
/** Standard errors above chance, for links between groups. Strict, as thousands of pairs are compared. */
const SURE = 3;
/** Weaker links are left out. */
const LEAST = 0.2;
const REFRESH = 60 * 60_000;
const RETRY = 5 * 60_000;

const keys = (values: string[] = []) => new Set(values.map(interestKey).filter(Boolean));
const listed = new Map(INTEREST_GROUPS.flatMap((group, i) => group.map((name) => [interestKey(name), i] as const)));

export function learnRelatedInterests(lists: string[][]): RelatedInterests {
  const people = lists.map(keys).filter((tags) => tags.size > 1);
  const chosen = new Map([...listed.keys()].map((tag) => [tag, 0]));
  for (const tags of people) for (const tag of tags) chosen.set(tag, (chosen.get(tag) ?? 0) + 1);
  const others = [...chosen].filter(([tag, count]) => !listed.has(tag) && count >= MIN_CHOSEN)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
  const names = [...listed.keys(), ...others].slice(0, MAX_INTERESTS);
  const index = new Map(names.map((tag, i) => [tag, i]));
  const size = names.length;
  const together = new Uint32Array(size * size);
  for (const tags of people) {
    const own = [...tags].flatMap((tag) => index.get(tag) ?? []);
    for (const a of own) for (const b of own) together[a * size + b]!++;
  }

  // Positive pointwise mutual information, held towards the guess while there is little to go by.
  const rows = names.map((tag, a) => {
    // As if 50 people had each chosen 5 at random before.
    const rarity = Math.log((people.length + 50) / (chosen.get(tag)! + 250 / size));
    const row = new Map<number, number>([[a, Math.max(rarity, 0.1)]]);
    for (let b = 0; b < size; b++) {
      if (a === b) continue;
      const other = names[b]!;
      const count = together[a * size + b]!;
      const expected = people.length ? (chosen.get(tag)! * chosen.get(other)!) / people.length : 0;
      const sameGroup = listed.has(tag) && listed.get(tag) === listed.get(other);
      if (!sameGroup && (count < MIN_TOGETHER || (count - expected) / Math.sqrt(expected) < SURE)) continue;
      const lift = Math.log((count + GUESS * (sameGroup ? GROUP_LIFT : 1)) / (expected + GUESS));
      if (lift > 0) row.set(b, lift);
    }
    return row;
  });
  const lengths = rows.map((row) => Math.sqrt([...row.values()].reduce((sum, value) => sum + value * value, 0)));
  const links = names.map(() => new Map<number, number>());
  for (let a = 0; a < size; a++) {
    for (let b = a + 1; b < size; b++) {
      let dot = 0;
      for (const [i, value] of rows[a]!) dot += value * (rows[b]!.get(i) ?? 0);
      const alike = dot ? Math.min(1, dot / (lengths[a]! * lengths[b]!)) : 0;
      if (alike < LEAST) continue;
      links[a]!.set(b, alike);
      links[b]!.set(a, alike);
    }
  }

  /** Per interest, so that a long list of them is no advantage. */
  const towards = (from: Set<string>, to: Set<string>) => {
    let sum = 0;
    for (const tag of from) {
      // The same interest already counts elsewhere.
      if (to.has(tag)) continue;
      const near = links[index.get(tag) ?? -1];
      if (!near) continue;
      let best = 0;
      for (const other of to) {
        if (!from.has(other)) best = Math.max(best, near.get(index.get(other) ?? -1) ?? 0);
      }
      sum += best;
    }
    return from.size ? sum / from.size : 0;
  };

  return {
    profiles: people.length,
    score(own, other) {
      const [a, b] = [keys(own), keys(other)];
      return (towards(a, b) + towards(b, a)) / 2;
    },
    strongest: (count) => links
      .flatMap((near, a) => [...near].filter(([b]) => b > a).map(([b, value]) => ({ a, b, value })))
      .sort((x, y) => y.value - x.value).slice(0, count)
      .map(({ a, b }) => [names[a]!, names[b]!]),
  };
}

const models = new WeakMap<Db, { expires: number; model: Promise<RelatedInterests> }>();

/** One rebuild an hour per process. Only the links between interests are kept. */
export function relatedInterests(db: Db, now = Date.now()): Promise<RelatedInterests> {
  const known = models.get(db);
  if (known && now < known.expires) return known.model;
  const entry = {
    expires: now + REFRESH,
    model: db.collection<Profile>(COLLECTIONS.PROFILES)
      .find({ visibility: "active" }).sort({ updatedAt: -1 }).limit(MAX_PROFILES)
      .project<Pick<Profile, "interests">>({ interests: 1 }).toArray()
      .then((profiles) => learnRelatedInterests(profiles.map((profile) => profile.interests ?? [])))
      .catch((error) => {
        logger.warn({ error }, "Could not learn related interests");
        entry.expires = now + RETRY;
        return known?.model ?? learnRelatedInterests([]);
      }),
  };
  models.set(db, entry);
  return entry.model;
}
