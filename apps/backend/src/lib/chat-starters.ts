import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import type { Conversation } from "../types/chat";
import { COLLECTIONS } from "../types/database";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";
import { DAY_MS } from "./activity";
import { interestKey } from "./interest-model";
import { brokenPairs, clearlyLower, MemberRates } from "./ranking-model";
import { INTEREST_GROUPS } from "./related-interests";
import { beta } from "./sampling";

/**
 * Learns which suggested first messages get an answer.
 *
 * Every empty chat offers three. Each suggestion keeps how often it was
 * offered, and how often it was sent and answered. New ones still get turns
 * (Thompson sampling). One chat in ten gets the usual three, to see whether
 * it helps. It never looks at what people write: the app says which
 * suggestion was picked.
 */

export interface Starter {
  id: string;
  text: string;
}

export interface StarterOffer {
  _id: ObjectId;
  conversationId: ObjectId;
  matchId: ObjectId;
  viewer: ObjectId;
  other: ObjectId;
  starters: string[];
  arm: "used" | "control";
  shownAt: Date;
  used?: string;
  usedAt?: Date;
  answeredAt?: Date;
}

export const OFFER_TTL_SECONDS = 60 * 24 * 60 * 60;
/** How long the other person has to answer */
const ANSWER_MS = 3 * DAY_MS;
const OFFERED = 3;
const MAX_OFFERS = 20_000;
const CACHE = 60 * 60_000;
const RETRY = 5 * 60_000;
/** A suggestion starts out as if it had been offered this often, with the usual result. */
const START = 20;
const USUAL = { shown: 40, answered: 4 };
/** Something about this very person is the better guess until the numbers say otherwise. */
const PERSONAL = 2;

/** The first three are the ones the app has always shown. */
const GENERAL: Starter[] = [
  { id: "meal", text: "What's the best thing you've eaten this month?" },
  { id: "sunday", text: "What does your ideal Sunday look like?" },
  { id: "for-hours", text: "What's something you could talk about for hours?" },
  { id: "smile", text: "What's a small thing that made you smile this week?" },
  { id: "place", text: "Beach, mountains or a big city?" },
  { id: "show", text: "What's the last show or film you couldn't stop thinking about?" },
  { id: "two-truths", text: "Two truths and a lie. You go first?" },
  { id: "song", text: "What song is stuck in your head right now?" },
  { id: "ticket", text: "You get a free ticket to anywhere tomorrow. Where are you going?" },
  { id: "food-opinion", text: "What's your most unpopular opinion about food?" },
  { id: "owl", text: "Early bird or night owl?" },
  { id: "age-ten", text: "What did you want to be when you were ten?" },
  { id: "video-call", text: "Want to say hi on a quick video call sometime?" },
];

/** By interest group, in the order of INTEREST_GROUPS */
const SHARED: Starter[] = [
  { id: "shared-outdoors", text: "We both like {}! What's your favorite spot for it?" },
  { id: "shared-food", text: "We both like {}! What's your favorite spot or recipe?" },
  { id: "shared-music", text: "We both like {}! What have you had on repeat lately?" },
  { id: "shared-active", text: "We both like {}! How did you get into it?" },
  { id: "shared-creative", text: "We both like {}! What's inspiring you lately?" },
  { id: "shared-culture", text: "We both like {}! What should I try next?" },
  { id: "shared-games", text: "We both like {}! What are you hooked on right now?" },
  { id: "shared-everyday", text: "We both like {}! Tell me more about that?" },
];
const SHARED_OTHER: Starter = { id: "shared-other", text: "I'm into {} too! What got you started?" };
const groupOf = new Map(INTEREST_GROUPS.flatMap((group, i) => group.map((name) => [interestKey(name), i] as const)));

/** "Road trips" becomes "road trips", and "DIY" stays */
const midSentence = (name: string) =>
  /^\p{Lu}\p{Lu}/u.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);

type Person = Pick<Profile, "interests" | "prompts">;

/** Everything one could suggest to someone who matched with "other". What is about them comes first. */
export function possibleStarters(own: Person, other: Person): Starter[] {
  const mine = new Set((own.interests ?? []).map(interestKey));
  const shared = new Map<string, Starter>();
  for (const name of other.interests ?? []) {
    if (!mine.has(interestKey(name))) continue;
    const group = groupOf.get(interestKey(name));
    const { id, text } = group === undefined ? SHARED_OTHER : SHARED[group]!;
    if (!shared.has(id)) shared.set(id, { id, text: text.replace("{}", () => midSentence(name.trim())) });
  }
  const prompt = (other.prompts ?? []).find(({ answer }) => answer.trim() && answer.length <= 120);
  return [
    ...shared.values(),
    ...(prompt
      ? [
          { id: "prompt-story", text: `I have to ask: “${prompt.answer.trim()}” What's the story there?` },
          { id: "prompt-more", text: `“${prompt.answer.trim()}” made me smile. Tell me more?` },
        ]
      : []),
    ...GENERAL,
  ];
}

/** Of these, only one is offered at a time. */
const kindOf = (id: string) => /^(shared|prompt)-/.exec(id)?.[1];

function onePerKind(starters: Starter[]): Starter[] {
  const kinds = new Set<string>();
  return starters.filter(({ id }) => {
    const kind = kindOf(id);
    if (!kind) return true;
    if (kinds.has(kind)) return false;
    return Boolean(kinds.add(kind));
  }).slice(0, OFFERED);
}

export type Counts = Map<string, { shown: number; answered: number }>;

export function pickStarters(possible: Starter[], counts: Counts, random = Math.random): Starter[] {
  const total = { ...USUAL };
  for (const { shown, answered } of counts.values()) {
    total.shown += shown;
    total.answered += answered;
  }
  const usual = total.answered / total.shown;
  const picked = onePerKind(
    possible
      .map((starter) => {
        const { shown, answered } = counts.get(starter.id) ?? { shown: 0, answered: 0 };
        const guess = Math.min(0.5, usual * (kindOf(starter.id) ? PERSONAL : 1));
        return { starter, value: beta(START * guess + answered, START * (1 - guess) + shown - answered, random) };
      })
      .sort((a, b) => b.value - a.value)
      .map(({ starter }) => starter),
  );
  // In any order, as the one on top is picked more often whatever it says.
  for (let i = picked.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [picked[i], picked[j]] = [picked[j]!, picked[i]!];
  }
  return picked;
}

interface ArmResult {
  /** Chats that could be followed for long enough */
  total: number;
  /** ...in which both wrote */
  good: number;
  /** ...that ended in a block or report */
  bad: number;
}

export interface StarterModel {
  counts: Counts;
  arms: Record<StarterOffer["arm"], ArmResult>;
  /** Members did worse with it */
  stopped: boolean;
  offers: number;
}

export async function learnStarters(db: Db, now = new Date()): Promise<StarterModel> {
  // Only those with enough time for an answer, or new ones would look bad.
  const recent = {
    $gte: new Date(now.getTime() - OFFER_TTL_SECONDS * 1000),
    $lte: new Date(now.getTime() - ANSWER_MS),
  };
  const offers = await db.collection<StarterOffer>(COLLECTIONS.CHAT_STARTERS)
    .find({ shownAt: recent }).sort({ shownAt: -1 }).limit(MAX_OFFERS).toArray();
  const counts: Counts = new Map();
  const chats = new Map<string, StarterOffer>();
  for (const offer of offers) {
    chats.set(String(offer.matchId), offer);
    // The usual three are always in the same order, which says too little about each.
    if (offer.arm === "control") continue;
    const answered = offer.usedAt && offer.answeredAt
      && offer.answeredAt.getTime() - offer.usedAt.getTime() <= ANSWER_MS;
    for (const id of offer.starters) {
      const count = counts.get(id) ?? { shown: 0, answered: 0 };
      count.shown++;
      if (answered && offer.used === id) count.answered++;
      counts.set(id, count);
    }
  }

  const arms: StarterModel["arms"] = {
    used: { total: 0, good: 0, bad: 0 }, control: { total: 0, good: 0, bad: 0 },
  };
  const rates = { used: new MemberRates(), control: new MemberRates() };
  if (chats.size) {
    const all = [...chats.values()];
    const broken = await brokenPairs(db, { $gte: recent.$gte, $lte: now });
    for (let i = 0; i < all.length; i += 1000) {
      const matches = await db.collection<Match>(COLLECTIONS.MATCHES)
        .find({ _id: { $in: all.slice(i, i + 1000).map((offer) => offer.matchId) } })
        .project<Pick<Match, "_id" | "participantKey" | "messageAuthors">>({ participantKey: 1, messageAuthors: 1 }).toArray();
      for (const match of matches) {
        const offer = chats.get(String(match._id))!;
        rates[offer.arm].add(offer.viewer, (match.messageAuthors?.length ?? 0) > 1, broken.has(match.participantKey));
        const arm = arms[offer.arm];
        arm.total++;
        if ((match.messageAuthors?.length ?? 0) > 1) arm.good++;
        if (broken.has(match.participantKey)) arm.bad++;
      }
    }
  }
  const { used, control } = rates;
  return {
    counts, arms, offers: offers.length,
    stopped: clearlyLower(used.rate("good"), control.rate("good"))
      || clearlyLower(control.rate("bad"), used.rate("bad")),
  };
}

const cached = new WeakMap<Db, { expires: number; model: Promise<StarterModel | null> }>();

function currentStarters(db: Db): Promise<StarterModel | null> {
  const known = cached.get(db);
  if (known && Date.now() < known.expires) return known.model;
  const entry = {
    expires: Date.now() + CACHE,
    model: learnStarters(db).catch((error) => {
      logger.warn({ error }, "Could not learn from chat starters");
      entry.expires = Date.now() + RETRY;
      return null;
    }),
  };
  cached.set(db, entry);
  return entry.model;
}

/** Both people in a chat are in the same group. */
const inControl = (conversationId: ObjectId) => parseInt(String(conversationId).slice(-4), 16) % 10 === 0;

/** What to suggest to someone who opens an empty chat. The same ones when they come back to it. */
export async function startersFor(
  db: Db, viewer: ObjectId, conversation: Conversation, now = new Date(), random = Math.random,
): Promise<Starter[]> {
  const other = conversation.participants.find((id) => !id.equals(viewer));
  if (!other || conversation.lastMessageAt) return [];
  const offers = db.collection<StarterOffer>(COLLECTIONS.CHAT_STARTERS);
  const [profiles, before] = await Promise.all([
    db.collection<Profile>(COLLECTIONS.PROFILES).find({ userId: { $in: [viewer, other] } }).toArray(),
    offers.findOne({ conversationId: conversation._id, viewer }),
  ]);
  const personOf = (id: ObjectId): Person =>
    profiles.find((profile) => profile.userId.equals(id)) ?? { interests: [], prompts: [] };
  const possible = possibleStarters(personOf(viewer), personOf(other));
  const usual = onePerKind(possible);
  if (before) {
    const same = before.starters.flatMap((id) => possible.find((starter) => starter.id === id) ?? []);
    return same.length ? same : usual;
  }
  const control = inControl(conversation._id);
  const model = control ? null : await currentStarters(db);
  if (model?.stopped) return usual;
  const starters = control ? usual : pickStarters(possible, model?.counts ?? new Map(), random);
  // Two requests at once: the first one counts.
  const offer = await offers.findOneAndUpdate(
    { conversationId: conversation._id, viewer },
    {
      $setOnInsert: {
        matchId: conversation.matchId, other, starters: starters.map(({ id }) => id),
        arm: control ? "control" as const : "used" as const, shownAt: now,
      },
    },
    { upsert: true, returnDocument: "after" },
  ).catch((error) => {
    if (error?.code !== 11000) throw error;
    return offers.findOne({ conversationId: conversation._id, viewer });
  });
  return offer?.starters.flatMap((id) => possible.find((starter) => starter.id === id) ?? []) ?? starters;
}

/** After a message: it may be a suggestion that was sent, or the answer to one. */
export async function noteWritten(
  db: Db, conversation: Conversation, sender: ObjectId, starterId?: string, now = new Date(),
): Promise<void> {
  const offers = db.collection<StarterOffer>(COLLECTIONS.CHAT_STARTERS);
  const conversationId = conversation._id;
  if (starterId && !conversation.lastMessageAt) {
    await offers.updateOne(
      { conversationId, viewer: sender, starters: starterId, usedAt: { $exists: false } },
      { $set: { used: starterId, usedAt: now } },
    );
  }
  await offers.updateOne(
    { conversationId, other: sender, usedAt: { $exists: true }, answeredAt: { $exists: false } },
    { $set: { answeredAt: now } },
  );
}
