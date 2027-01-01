import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Like, Pass } from "../types/matching";
import { DAY_MS } from "./activity";

/**
 * Learns from likes alone who has the same taste, and suggests whom they like.
 *
 * It walks from the people someone liked to the others who liked them, on to
 * whom those liked, and so on. Three rounds reach well beyond the members who
 * liked the same person, which matters while there are few likes. Someone who
 * likes everyone hardly steers the walk, and being popular is no advantage.
 *
 * It is not used until it is better than chance at telling which of two people
 * a member liked, on later choices that it did not learn from.
 */

const MAX_LIKES = 50_000;
const LIKES_FROM = 60 * DAY_MS;
const ROUNDS = 3;
/** What a further round counts, compared with the one before */
const FADE = 0.7;
const MOST_SEEDS = 48;
/** Fewer likes, by a member or for someone, say too little. */
const ENOUGH = 3;
/** The same for everyone about whom nothing is known, so newcomers are not held back. */
export const NEUTRAL_TASTE = 0.5;
const REFRESH = 60 * 60_000;
const MIN_MEMBERS = 30;
const MAX_MEMBERS = 500;
const BATCH = 50;

type Edge = Pick<Like, "fromUserId" | "toUserId">;

export class TasteGraph {
  // Numbers instead of ids, which makes a walk several times faster.
  private ids: string[] = [];
  private index = new Map<string, number>();
  private likes: number[][] = [];
  private likedBy: number[][] = [];

  constructor(edges: Edge[]) {
    for (const { fromUserId, toUserId } of edges) {
      const [from, to] = [this.add(String(fromUserId)), this.add(String(toUserId))];
      this.likes[from]!.push(to);
      this.likedBy[to]!.push(from);
    }
  }

  private add(id: string): number {
    const known = this.index.get(id);
    if (known !== undefined) return known;
    this.index.set(id, this.ids.length);
    this.likes.push([]);
    this.likedBy.push([]);
    return this.ids.push(id) - 1;
  }

  likesOf(member: string): string[] {
    return (this.likes[this.index.get(member) ?? -1] ?? []).map((i) => this.ids[i]!);
  }

  /** Between 0 and 1 for each candidate. Above a half is more to the viewer's taste than the others are. */
  score(viewer: string, liked: string[], candidates: string[]): Map<string, number> {
    const scores = new Map(candidates.map((id) => [id, NEUTRAL_TASTE]));
    const seeds = [...new Set(liked)].map((id) => this.index.get(id) ?? -1)
      .filter((i) => this.likedBy[i]?.length).slice(0, MOST_SEEDS);
    if (seeds.length < ENOUGH) return scores;

    const without = this.index.get(viewer) ?? -1;
    const reached = new Float64Array(this.ids.length);
    let at = new Float64Array(this.ids.length);
    for (const seed of seeds) at[seed] = 1 / seeds.length;
    for (let round = 0, counts = 1; round < ROUNDS; round++, counts *= FADE) {
      const members = this.step(at, this.likedBy);
      // Their own likes say nothing new.
      if (without >= 0) members[without] = 0;
      at = this.step(members, this.likes);
      for (let i = 0; i < at.length; i++) reached[i]! += counts * at[i]!;
    }
    const values = candidates.flatMap((id) => {
      const i = this.index.get(id) ?? -1;
      const count = this.likedBy[i]?.length ?? 0;
      return count < ENOUGH ? [] : [[id, reached[i]! / count] as const];
    });
    const average = values.reduce((sum, [, value]) => sum + value, 0) / values.length;
    if (!average) return scores;
    // A few likes say less about someone's taste than many.
    const known = seeds.length / (seeds.length + ENOUGH);
    for (const [id, value] of values) {
      scores.set(id, NEUTRAL_TASTE + known * (value / (value + average) - NEUTRAL_TASTE));
    }
    return scores;
  }

  /** Everyone passes on what they got, in equal parts. */
  private step(from: Float64Array, along: number[][]) {
    const to = new Float64Array(from.length);
    for (let i = 0; i < from.length; i++) {
      if (!from[i]) continue;
      const next = along[i]!;
      const part = from[i]! / next.length;
      for (const other of next) to[other]! += part;
    }
    return to;
  }
}

export interface TasteCheck {
  _id: "taste";
  checkedAt: Date;
  /** Better than chance by more than luck explains */
  ready: boolean;
  /** How often it picked the one who was liked. A half is a coin toss. */
  accuracy: number | null;
  members: number;
  likes: number;
}

const recentLikes = (db: Db, now: number) =>
  db.collection<Like>(COLLECTIONS.LIKES)
    .find({ status: "active", createdAt: { $gte: new Date(now - LIKES_FROM), $lte: new Date(now) } })
    .sort({ createdAt: -1 }).limit(MAX_LIKES)
    .project<Edge & Pick<Like, "createdAt">>({ fromUserId: 1, toUserId: 1, createdAt: 1 }).toArray();

/** Learns from the older four fifths of the likes, and is judged on later choices. */
export async function checkTaste(db: Db, now = new Date()): Promise<TasteCheck> {
  const likes = (await recentLikes(db, now.getTime())).reverse();
  const cut = likes[Math.floor(likes.length * 0.8)]?.createdAt ?? now;
  const graph = new TasteGraph(likes.filter((like) => like.createdAt < cut));
  const later = new Map<string, { member: ObjectId; liked: string[] }>();
  for (const like of likes) {
    const id = String(like.fromUserId);
    if (like.createdAt < cut || graph.likesOf(id).length < ENOUGH) continue;
    if (!later.has(id)) later.set(id, { member: like.fromUserId, liked: [] });
    later.get(id)!.liked.push(String(like.toUserId));
  }
  const members = [...later.values()].slice(0, MAX_MEMBERS);
  const passed = new Map<string, string[]>();
  if (members.length) {
    const passes = await db.collection<Pass>(COLLECTIONS.PASSES)
      .find({ fromUserId: { $in: members.map(({ member }) => member) }, passedAt: { $gte: cut, $lte: now } })
      .limit(MAX_LIKES)
      .project<Pick<Pass, "fromUserId" | "toUserId">>({ fromUserId: 1, toUserId: 1 }).toArray();
    for (const pass of passes) {
      const id = String(pass.fromUserId);
      passed.set(id, [...(passed.get(id) ?? []), String(pass.toUserId)]);
    }
  }
  const results: number[] = [];
  for (const [i, { member, liked }] of members.entries()) {
    const id = String(member);
    const others = passed.get(id) ?? [];
    if (others.length) {
      const scores = graph.score(id, graph.likesOf(id).slice(-MOST_SEEDS), [...liked, ...others]);
      let right = 0;
      for (const yes of liked) {
        for (const no of others) {
          const difference = scores.get(yes)! - scores.get(no)!;
          right += difference > 0 ? 1 : difference === 0 ? 0.5 : 0;
        }
      }
      results.push(right / (liked.length * others.length));
    }
    // Requests are answered in between.
    if (i % BATCH === BATCH - 1) await new Promise((resolve) => setImmediate(resolve));
  }
  const accuracy = results.length ? results.reduce((sum, value) => sum + value, 0) / results.length : null;
  const variance = results.reduce((sum, value) => sum + (value - accuracy!) ** 2, 0) / (results.length - 1);
  const check: TasteCheck = {
    _id: "taste", checkedAt: now, accuracy, members: results.length, likes: likes.length,
    // 99%, one-sided, as it is checked several times a day.
    ready: results.length >= MIN_MEMBERS && accuracy! - 0.5 > 2.33 * Math.sqrt(variance / results.length),
  };
  const { _id, ...rest } = check;
  await db.collection<TasteCheck>(COLLECTIONS.RANKING_MODELS).updateOne({ _id }, { $set: rest }, { upsert: true });
  logger.info(rest, "Taste checked");
  return check;
}

export const currentTaste = (db: Db) =>
  db.collection<TasteCheck>(COLLECTIONS.RANKING_MODELS).findOne({ _id: "taste" });

const graphs = new WeakMap<Db, { expires: number; graph: Promise<TasteGraph | null> }>();

/** One rebuild an hour per process. Null while it has not shown that it helps. */
export function tasteGraph(db: Db, now = Date.now()): Promise<TasteGraph | null> {
  const known = graphs.get(db);
  if (known && now < known.expires) return known.graph;
  const graph = currentTaste(db)
    .then(async (check) => (check?.ready ? new TasteGraph(await recentLikes(db, now)) : null))
    .catch((error) => {
      logger.warn({ error }, "Taste groups unavailable");
      return null;
    });
  graphs.set(db, { expires: now + REFRESH, graph });
  return graph;
}
