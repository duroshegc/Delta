import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import { buildParticipantKey } from "./matching-service";

/** For each possible partner, optimize the disjoint pairs left behind.
 * The caller is always matched. Prefer more viable pairs, then higher
 * combined fit. Stable ties keep the existing queue order. */
export const MAX_PARTNERS = 11;
export function bestPartner(scores: number[], fit: (i: number, j: number) => number | null): number {
  if (scores.length < 2 || scores.length > MAX_PARTNERS) return 0;
  const edges = scores.map((_, i) => scores.map((_, j) => i < j ? fit(i, j) : null));
  type Plan = { pairs: number; quality: number };
  const better = (a: Plan, b: Plan) => a.pairs > b.pairs || (a.pairs === b.pairs && a.quality > b.quality);
  const memo = new Map<number, Plan>([[0, { pairs: 0, quality: 0 }]]);
  const remaining = (mask: number): Plan => {
    const known = memo.get(mask);
    if (known) return known;
    const first = mask & -mask;
    const i = 31 - Math.clz32(first);
    const rest = mask ^ first;
    let best = remaining(rest);
    for (let j = i + 1; j < scores.length; j++) {
      const value = edges[i]![j];
      if (value == null || !(rest & (1 << j))) continue;
      const next = remaining(rest ^ (1 << j));
      const plan = { pairs: next.pairs + 1, quality: next.quality + value };
      if (better(plan, best)) best = plan;
    }
    memo.set(mask, best);
    return best;
  };
  const all = (1 << scores.length) - 1;
  const options = scores.map((score, i) => {
    const rest = remaining(all ^ (1 << i));
    return { pairs: rest.pairs + 1, quality: rest.quality + score };
  });
  return options.reduce((best, option, i) => better(option, options[best]!) ? i : best, 0);
}

/** Points for someone nobody else here can talk to. Half with one other person, a third with two. */
const SCARCE = 6;

/** Someone who can talk to few of those waiting goes first when two fit about
 * equally. The other one will find somebody else. */
export function scarcity(count: number, viable: (i: number, j: number) => boolean): number[] {
  const others = Array.from({ length: count }, () => 0);
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
    if (!viable(i, j)) continue;
    others[i]!++;
    others[j]!++;
  }
  return others.map((number) => SCARCE / (1 + number));
}

/** Batch exclusions for hypothetical pairs only. If the history exceeds
 * the bound, keep the ordinary caller ranking instead of guessing. */
export async function unavailablePairs(db: Db, ids: ObjectId[], since: Date, cooldown: Date) {
  const members = { $in: ids };
  const [blocks, reports, recent] = await Promise.all([
    db.collection(COLLECTIONS.BLOCKS).find({ blockerUserId: members, blockedUserId: members }, { maxTimeMS: 150 })
      .project({ blockerUserId: 1, blockedUserId: 1 }).limit(501).toArray(),
    db.collection(COLLECTIONS.REPORTS).find({ reporterUserId: members, reportedUserId: members }, { maxTimeMS: 150 })
      .project({ reporterUserId: 1, reportedUserId: 1 }).limit(501).toArray(),
    db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ participants: members, createdAt: { $gte: since } }, { maxTimeMS: 150 })
      .project<Pick<LiveSession, "participants" | "decisions" | "createdAt">>({
        participants: 1, decisions: 1, createdAt: 1,
      }).limit(501).toArray(),
  ]);
  if (blocks.length > 500 || reports.length > 500 || recent.length > 500) return null;
  return new Set([
    ...blocks.map((b) => buildParticipantKey(b.blockerUserId, b.blockedUserId)),
    ...reports.map((r) => buildParticipantKey(r.reporterUserId, r.reportedUserId)),
    ...recent.filter((s) => s.createdAt >= cooldown || Object.values(s.decisions ?? {}).includes("skip"))
      .map((s) => buildParticipantKey(s.participants[0]!, s.participants[1]!)),
  ]);
}
