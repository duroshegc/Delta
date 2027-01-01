import type { Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { LiveSession } from "../types/live-match";
import type { Match } from "../types/matching";
import type { Profile } from "../types/profile";
import { DAY_MS } from "./activity";
import { interestKey } from "./interest-model";
import { buildParticipantKey } from "./matching-service";
import { quickExit } from "./matching-policy";
import { preferenceShift } from "./preference-shift";
import { logger } from "../config/logger";

export interface Experience {
  interests: string[];
  at: Date;
  success: boolean;
}

const topics = (values: string[]) => new Set(values.map(interestKey).filter(Boolean));

/** Personal topic evidence relative to this member's own success rate.
 * Two weeks halve the influence. Three prior observations at the base rate
 * shrink noisy estimates, especially when all the examples are old. Evidence
 * from before a change of taste counts less. */
export function conversationFit(
  own: string[], history: Experience[], now = Date.now(),
  keep = preferenceShift(history.filter((example) => example.success)),
) {
  const stated = topics(own);
  const counts = new Map<string, { total: number; good: number; wins: number; misses: number }>();
  let total = 0, good = 0;
  for (const example of history) {
    const age = (now - example.at.getTime()) / DAY_MS;
    if (!(age >= 1 && age <= 60)) continue;
    const tags = topics(example.interests);
    if (!tags.size) continue;
    const weight = 2 ** (-age / 14) * keep(example.at);
    total += weight;
    if (example.success) good += weight;
    for (const tag of tags) {
      const entry = counts.get(tag) ?? { total: 0, good: 0, wins: 0, misses: 0 };
      entry.total += weight;
      if (example.success) {
        entry.good += weight;
        entry.wins++;
      } else entry.misses++;
      counts.set(tag, entry);
    }
  }
  const baseline = (good + 1) / (total + 2);
  const lift = new Map<string, number>();
  for (const [tag, entry] of counts) {
    const delta = (entry.good - entry.total * baseline) / (entry.total + 3);
    if (delta > 0 ? entry.wins >= 3 : entry.misses >= 3 && !stated.has(tag)) lift.set(tag, delta);
  }
  return (interests: string[]) => {
    let best = 0, worst = 0;
    for (const tag of topics(interests)) {
      const value = lift.get(tag) ?? 0;
      best = Math.max(best, value);
      worst = Math.min(worst, value);
    }
    return best + worst;
  };
}

export interface CallExperience extends Experience { signals: Record<string, number> }

/** One settled call per distinct partner, within the same search mode. What the
 * member said about the match afterwards counts for more than the call itself. */
export async function callHistory(
  db: Db, viewer: ObjectId, mode: "random" | "interests", excluded: ObjectId[], now = Date.now(),
): Promise<CallExperience[]> {
  try {
    const sessions = await db.collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .find({ participants: viewer, mode, status: "completed", startedAt: { $gt: new Date(0) },
        endedAt: { $gte: new Date(now - 60 * DAY_MS), $lte: new Date(now - DAY_MS) } }, { maxTimeMS: 150 })
      .sort({ endedAt: -1 }).limit(60)
      .project<Pick<LiveSession, "participants" | "decisions" | "durationSeconds" | "endedAt" | "signals">>({
        participants: 1, decisions: 1, durationSeconds: 1, endedAt: 1, signals: 1,
      }).toArray();
    const omit = new Set([viewer, ...excluded].map(String));
    const calls = new Map<string, { id: ObjectId; call: typeof sessions[number] }>();
    for (const call of sessions) {
      const id = call.participants.find((p) => !p.equals(viewer));
      if (id && !omit.has(String(id)) && !calls.has(String(id))) calls.set(String(id), { id, call });
    }
    if (calls.size < 3) return [];
    const ids = [...calls.values()].map((entry) => entry.id);
    const [matches, profiles] = await Promise.all([
      db.collection<Match>(COLLECTIONS.MATCHES)
        .find({ participantKey: { $in: ids.map((id) => buildParticipantKey(viewer, id)) } }, { maxTimeMS: 150 })
        .project<Match>({ participantKey: 1, matchedAt: 1, unmatchedAt: 1, unmatchedBy: 1,
          // Never read the other person's answer for this member's suggestions.
          [`feedback.${viewer}`]: 1 }).toArray(),
      db.collection<Profile>(COLLECTIONS.PROFILES)
        .find({ userId: { $in: ids }, visibility: "active" }, { maxTimeMS: 150 })
        .project<Pick<Profile, "userId" | "interests">>({ userId: 1, interests: 1 }).toArray(),
    ]);
    const known = new Map(matches.map((match) => [match.participantKey, match]));
    return profiles.flatMap((profile): CallExperience[] => {
      const { call } = calls.get(String(profile.userId))!;
      const match = known.get(buildParticipantKey(viewer, profile.userId));
      const rating = match?.feedback?.[String(viewer)]?.enjoyed;
      const left = match && quickExit(match);
      const decisions = Object.values(call.decisions ?? {});
      const skipped = decisions.includes("skip");
      const seconds = call.durationSeconds ?? 60;
      const success = !skipped && (seconds >= 180 || decisions.filter((v) => v === "add").length === 2);
      let outcome: boolean | undefined = success ? true : skipped || seconds < 60 ? false : undefined;
      if (left) outcome = match.unmatchedBy?.equals(viewer) ? false : undefined;
      if (rating !== undefined) outcome = rating;
      if (outcome === undefined) return [];
      return [{ interests: profile.interests ?? [], at: call.endedAt!, success: outcome, signals: call.signals ?? {} }];
    });
  } catch (error) {
    logger.warn({ error }, "Call history unavailable");
    return [];
  }
}

export async function liveConversationFit(
  db: Db, viewer: ObjectId, mode: "random" | "interests", own: string[], excluded: ObjectId[], now = Date.now(),
) {
  return conversationFit(own, await callHistory(db, viewer, mode, excluded, now), now);
}
