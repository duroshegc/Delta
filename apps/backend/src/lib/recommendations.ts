import { ObjectId, type Collection, type Db } from "mongodb";
import type { Like, Match } from "../types/matching";
import type { Profile } from "../types/profile";
import { COLLECTIONS } from "../types/database";
import { topicAffinity } from "./topic-affinity";
import { interestKey, interestSimilarities } from "./interest-model";
import { logger } from "../config/logger";

const DAY = 86_400_000;

/**
 * User-based collaborative filtering over recent active likes. Use a bounded
 * neighborhood, discount broad voting and require independent support.
 * The result is an internal ranking signal, never a list of who liked whom.
 */
export async function collaborativeScores(
  likes: Collection<Like>,
  profiles: Collection<Profile>,
  viewer: ObjectId,
  seeds: ObjectId[],
  candidates: ObjectId[],
  blocked: ObjectId[],
  now = Date.now(),
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  if (seeds.length < 2 || candidates.length < 2) return scores;
  const omit = new Set([viewer, ...blocked].map(String));
  const recent = { $gte: new Date(now - 60 * DAY), $lte: new Date(now) };
  try {
    const edges = await likes
      .find({ toUserId: { $in: seeds }, status: "active", createdAt: recent })
      .sort({ createdAt: -1 }).limit(600)
      .project<Pick<Like, "fromUserId" | "toUserId">>({ fromUserId: 1, toUserId: 1 })
      .toArray();
    const overlap = new Map<string, { id: ObjectId; shared: Set<string> }>();
    for (const edge of edges) {
      const id = String(edge.fromUserId);
      if (omit.has(id)) continue;
      if (!overlap.has(id)) overlap.set(id, { id: edge.fromUserId, shared: new Set() });
      overlap.get(id)!.shared.add(String(edge.toUserId));
    }
    const peers = [...overlap.values()]
      .filter((p) => p.shared.size >= 2)
      .sort((a, b) => b.shared.size - a.shared.size)
      .slice(0, 32).map((p) => p.id);
    if (peers.length < 3) return scores;

    const visible = await profiles.find({ userId: { $in: peers }, visibility: "active" })
      .project<Pick<Profile, "userId">>({ userId: 1 }).toArray();
    if (visible.length < 3) return scores;
    const votes = await likes.find({
      fromUserId: { $in: visible.map((p) => p.userId) },
      toUserId: { $in: candidates }, status: "active", createdAt: recent,
    }).limit(1600).project<Pick<Like, "fromUserId" | "toUserId" | "createdAt">>({
      fromUserId: 1, toUserId: 1, createdAt: 1,
    }).toArray();

    const breadth = new Map<string, number>();
    for (const vote of votes) {
      const id = String(vote.fromUserId);
      breadth.set(id, (breadth.get(id) ?? 0) + 1);
    }
    const support = new Map<string, Map<string, number>>();
    for (const vote of votes) {
      const peer = String(vote.fromUserId);
      const target = String(vote.toUserId);
      const shared = overlap.get(peer)!.shared.size;
      const similarity = shared / Math.sqrt(seeds.length * (shared + breadth.get(peer)!));
      const decay = 2 ** (-(now - vote.createdAt.getTime()) / (21 * DAY));
      if (!support.has(target)) support.set(target, new Map());
      support.get(target)!.set(peer, similarity * decay);
    }
    for (const [id, weights] of support) {
      if (weights.size < 3) continue;
      const mass = [...weights.values()].reduce((sum, w) => sum + w, 0);
      scores.set(id, mass / (mass + 2));
    }
  } catch (error) {
    logger.warn({ error }, "Collaborative ranking unavailable");
  }
  return scores;
}

/**
 * How well the viewer fits what each candidate usually likes, compared with the
 * other candidates. A like that is likely to be returned is worth more to both.
 * Center on the pool, then shrink sparse or stale evidence toward neutral.
 * A direct like, duplicate or inaccessible profile cannot supply support.
 */
export async function reciprocalScores(
  likes: Collection<Like>, profiles: Collection<Profile>,
  viewer: ObjectId, own: string[], candidates: ObjectId[], now = Date.now(),
  blocked: ObjectId[] = [],
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  if (!own.length || candidates.length < 2) return scores;
  try {
    const recent = await likes
      .find({ fromUserId: { $in: candidates }, status: "active",
        createdAt: { $gte: new Date(now - 60 * DAY), $lte: new Date(now) } })
      .sort({ createdAt: -1 }).limit(1200)
      .project<Pick<Like, "fromUserId" | "toUserId" | "createdAt">>({
        fromUserId: 1, toUserId: 1, createdAt: 1,
      }).toArray();
    const omit = new Set([viewer, ...blocked].map(String));
    const choices = new Map<string, Map<string, number>>();
    const targets = new Map<string, ObjectId>();
    for (const like of recent) {
      const id = String(like.fromUserId);
      const target = String(like.toUserId);
      if (omit.has(target) || target === id) continue;
      const list = choices.get(id) ?? new Map<string, number>();
      if (list.size >= 12 || list.has(target)) continue;
      list.set(target, 2 ** (-(now - like.createdAt.getTime()) / (30 * DAY)));
      choices.set(id, list);
      targets.set(target, like.toUserId);
    }
    if (choices.size < 2 || targets.size < 3) return scores;
    const liked = await profiles
      .find({ userId: { $in: [...targets.values()] }, visibility: "active" })
      .project<Pick<Profile, "userId" | "interests">>({ userId: 1, interests: 1 }).toArray();
    const topics = new Map(liked.map((profile) => [String(profile.userId), profile.interests]));
    const evidence = new Map<string, number>();
    let sum = 0;
    let total = 0;
    for (const [id, ids] of choices) {
      const examples = [...ids].flatMap(([other, weight]) => {
        const interests = topics.get(other);
        return interests?.length ? [{ interests, weight }] : [];
      });
      if (examples.length < 3) continue;
      const [fit] = interestSimilarities([], [own], examples) ?? [];
      if (fit === undefined) continue;
      // Three recent examples give half strength. Unknown histories stay at zero.
      const mass = examples.reduce((value, item) => value + item.weight, 0);
      const confidence = mass / (mass + 3);
      scores.set(id, fit);
      evidence.set(id, confidence);
      sum += fit * confidence;
      total += confidence;
    }
    if (scores.size < 2) return new Map();
    for (const [id, value] of scores) scores.set(id, (value - sum / total) * evidence.get(id)!);
  } catch (error) {
    logger.warn({ error }, "Reciprocal ranking unavailable");
    scores.clear();
  }
  return scores;
}

/** Greedy maximal marginal relevance with a bounded penalty for repetition. */
export function diverseTop<T extends { interests: string[] }>(
  candidates: T[], priority: (candidate: T) => number, limit: number,
): T[] {
  const pool = candidates.map((candidate) => ({
    candidate, score: priority(candidate), overlap: 0,
    tags: new Set(candidate.interests.map(interestKey).filter(Boolean)),
  }));
  const selected: T[] = [];
  while (pool.length && selected.length < limit) {
    const value = (item: typeof pool[number]) => item.score - 6 * item.overlap;
    const best = pool.reduce((a, b) => value(b) > value(a) ? b : a);
    pool.splice(pool.indexOf(best), 1);
    selected.push(best.candidate);
    if (!best.tags.size) continue;
    for (const item of pool) {
      let common = 0;
      for (const tag of best.tags) if (item.tags.has(tag)) common++;
      const union = best.tags.size + item.tags.size - common;
      item.overlap = Math.max(item.overlap, common / union);
    }
  }
  return selected;
}

/**
 * Reuse active connections across live search and unstarted chats.
 * Hold out the people being ranked so a match cannot recommend itself.
 * For live calls, use the topics chosen for this search as the viewer seed.
 */
export async function connectionScores(
  db: Db, viewer: ObjectId, candidates: ObjectId[], blocked: ObjectId[],
): Promise<Map<string, number>> {
  if (candidates.length < 2) return new Map();
  const signals = await connectionSignals(db, viewer, candidates, blocked);
  return new Map([...signals].map(([id, { history, collaborative, affinity }]) =>
    [id, 0.6 * history + 0.3 * collaborative + 0.1 * affinity]));
}

/** What the score is made of, each between 0 and 1. */
export async function connectionSignals(
  db: Db, viewer: ObjectId, candidates: ObjectId[], blocked: ObjectId[],
  selectedTopics?: string[],
): Promise<Map<string, { history: number; collaborative: number; affinity: number }>> {
  try {
    const omit = new Set([viewer, ...blocked, ...candidates].map(String));
    const matches = await db.collection<Match>(COLLECTIONS.MATCHES)
      .find({ participants: viewer, status: "active" })
      .sort({ matchedAt: -1 }).limit(48)
      .project<Pick<Match, "participants" | "lastMessageAt" | "feedback">>({
        participants: 1, lastMessageAt: 1, [`feedback.${viewer}`]: 1,
      })
      .toArray();
    const seeds = matches.filter((m) => m.lastMessageAt && m.feedback?.[String(viewer)]?.enjoyed !== false)
      .flatMap((m) => m.participants).filter((id) => !omit.has(String(id))).slice(0, 16);
    const profiles = db.collection<Profile>(COLLECTIONS.PROFILES);
    const visible = await profiles
      .find({ userId: { $in: [viewer, ...seeds, ...candidates] }, visibility: "active" })
      .project<Pick<Profile, "userId" | "interests">>({ userId: 1, interests: 1 })
      .toArray();
    const tags = new Map(visible.map((p) => [String(p.userId), p.interests]));
    const history = seeds.filter((id) => tags.has(String(id)));
    const topics = (id: ObjectId) => tags.get(String(id)) ?? [];
    const similarity = interestSimilarities(
      selectedTopics ?? topics(viewer), candidates.map(topics), history.map(topics),
    );
    const [neighbors, affinity] = await Promise.all([
      collaborativeScores(db.collection<Like>(COLLECTIONS.LIKES), profiles, viewer, history, candidates, blocked),
      topicAffinity(db),
    ]);
    return new Map(candidates.map((id, i) => [
      String(id), {
        history: similarity?.[i] ?? 0,
        collaborative: neighbors.get(String(id)) ?? 0,
        affinity: affinity(selectedTopics ?? topics(viewer), topics(id)),
      },
    ]));
  } catch (error) {
    logger.warn({ error }, "Connection ranking unavailable");
    return new Map();
  }
}
