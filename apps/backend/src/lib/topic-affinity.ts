import type { Db } from "mongodb";
import { interestKey } from "./interest-model";
import { logger } from "../config/logger";
import { buildParticipantKey } from "./matching-service";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";

type Affinity = (left: string[], right: string[]) => number;
const neutral: Affinity = () => 0;
const refreshMs = 5 * 60_000;
const windowMs = 90 * 86_400_000;
/** A call this long went well, whether or not they matched. */
const GOOD_CALL_SECONDS = 180;
const tags = (values: string[]) =>
  [...new Set(values.map(interestKey).filter(Boolean))];

/**
 * Unsupervised association mining. Compare observed cross-profile topic pairs
 * to independent pairing, so ubiquitous topics don't win just by being common.
 * Learns from matches that talk and from calls that lasted.
 * A match contributes at most once per unordered pair.
 */
function fit(pairs: [string[], string[]][]): Affinity {
  const frequency = new Map<string, number>();
  const counts = new Map<string, number>();
  const key = (a: string, b: string) => JSON.stringify(a < b ? [a, b] : [b, a]);
  for (const [left, right] of pairs) {
    for (const tag of [...left, ...right]) frequency.set(tag, (frequency.get(tag) ?? 0) + 1);
    const seen = new Set<string>();
    for (const a of left) for (const b of right) {
      if (a !== b) seen.add(key(a, b));
    }
    for (const id of seen) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const weights = new Map<string, number>();
  for (const [id, count] of counts) {
    if (count < 5) continue;
    const [a, b] = JSON.parse(id) as [string, string];
    const expected = frequency.get(a)! * frequency.get(b)! / (2 * pairs.length);
    if (count > expected) weights.set(id, (count - expected) / (count + 10));
  }

  // Only aggregate weights survive training. Never infer a shared interest
  // for display or use this score to relax a search filter.
  return (left, right) => {
    const other = tags(right);
    let best = 0;
    for (const a of tags(left)) for (const b of other) {
      best = Math.max(best, weights.get(key(a, b)) ?? 0);
    }
    return best;
  };
}

async function train(db: Db, now: number): Promise<Affinity> {
  const recent = { $gte: new Date(now - windowMs), $lte: new Date(now) };
  const [chats, calls] = await Promise.all([
    db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ status: "active", lastMessageAt: recent })
      .sort({ lastMessageAt: -1 }).limit(1500)
      .project<Pick<Match, "participants" | "participantKey" | "feedback">>({
        participants: 1, participantKey: 1, feedback: 1,
      }).toArray(),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ status: "completed", endedAt: recent, durationSeconds: { $gte: GOOD_CALL_SECONDS },
        mode: { $in: ["random", "interests"] } })
      .sort({ endedAt: -1 }).limit(1500)
      .project<Pick<LiveSession, "participants" | "decisions">>({ participants: 1, decisions: 1 }).toArray(),
  ]);
  const key = (call: Pick<LiveSession, "participants">) => buildParticipantKey(call.participants[0]!, call.participants[1]!);
  const after = calls.length ? await db.collection<Match>(COLLECTIONS.MATCHES)
    .find({ participantKey: { $in: [...new Set(calls.map(key))] } })
    .project<Pick<Match, "participantKey" | "feedback">>({ participantKey: 1, feedback: 1 }).toArray() : [];
  // A pair that one of them did not enjoy is no example of topics that go together.
  const disliked = new Set([...chats, ...after]
    .filter((match) => Object.values(match.feedback ?? {}).some((answer) => !answer.enjoyed))
    .map((match) => match.participantKey));
  const matches = [...chats.filter((match) => !disliked.has(match.participantKey)),
    ...calls.filter((call) => !Object.values(call.decisions ?? {}).includes("skip") && !disliked.has(key(call)))];
  if (matches.length < 5) return neutral;
  const profiles = await db.collection<Profile>(COLLECTIONS.PROFILES)
    .find({ visibility: "active", userId: { $in: matches.flatMap((m) => m.participants) } })
    .project<Pick<Profile, "userId" | "interests">>({ userId: 1, interests: 1 }).toArray();
  const topics = new Map(profiles.map((p) => [String(p.userId), tags(p.interests)]));
  const used = new Set<string>();
  const pairs: [string[], string[]][] = [];
  for (const match of matches) {
    const [a, b] = match.participants.map(String);
    if (!a || !b || a === b || used.has(a) || used.has(b)) continue;
    const left = topics.get(a);
    const right = topics.get(b);
    if (!left?.length || !right?.length) continue;
    // Each member can support only one example per training window.
    used.add(a);
    used.add(b);
    pairs.push([left, right]);
  }
  return fit(pairs);
}

const models = new WeakMap<Db, { expires: number; model: Promise<Affinity> }>();

/** Share one rebuild per database per process. Rebuild from stored interactions
 * after restarts and age out removed matches and changed profile interests. */
export function topicAffinity(db: Db, now = Date.now()): Promise<Affinity> {
  const cached = models.get(db);
  if (cached && now < cached.expires) return cached.model;
  const model = train(db, now).catch((error) => {
    logger.warn({ error }, "Topic learning unavailable");
    return neutral;
  });
  models.set(db, { expires: now + refreshMs, model });
  return model;
}
