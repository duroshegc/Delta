/**
 * Discovery Service
 * Business logic for profile discovery and matching algorithms
 */

import { ObjectId, type Collection, type Db } from "mongodb";
import type { Profile } from "../types/profile";
import type { Media } from "../types/media";
import type { Like, Match, Pass } from "../types/matching";
import type {
  DiscoveryFilters,
  DiscoveryCandidate,
  DiscoveryFeed,
} from "../types/discovery";
import { DEFAULT_DISCOVERY_CONFIG } from "../types/discovery";
import { calculateDistance, hasKnownLocation } from "./profile-service";
import { logger } from "../config/logger";
import { collaborativeScores, diverseTop, reciprocalScores } from "./recommendations";
import { STANDARD_WEIGHTS, goesWithout, recordDecision, recordShown, scoreOf, weightsFor, type Signals } from "./ranking-model";
import { putBestFirst } from "./best-photo";
import { notePickSeen, pickFor } from "./daily-picks";
import { relatedInterests } from "./related-interests";
import { topicAffinity } from "./topic-affinity";
import { NEUTRAL_TASTE, tasteGraph } from "./taste-groups";
import { interestKey, interestSimilarities } from "./interest-model";
import { conversationFit } from "./conversation-fit";
import { dealbreakerQuery, discoveryParty, meetsDealbreakers } from "./dealbreakers";
import { deckFatigue, recentCards, type RecentCard } from "./deck-fatigue";
import { personalWeights } from "./personal-weights";
import { preferenceShift } from "./preference-shift";
import { rhythmScores } from "./reply-rhythm";
import {
  availability, connectionDays, explore, isNewcomer, mutualLift, policyFor, quickExit, SMALL_DECK_POOL, WEEK,
} from "./matching-policy";
import { DAY_MS } from "./activity";
import { languageSignal } from "./languages";
import { trip } from "./travel";
import { SafetyService } from "./safety-service";

interface Preference {
  id: ObjectId;
  weight: number;
  at: Date;
  talked: boolean;
}

/**
 * Discovery Service Class
 */
export class DiscoveryService {
  constructor(
    private profilesCollection: Collection<Profile>,
    private mediaCollection: Collection<Media>,
    private likesCollection: Collection<Like>,
    private matchesCollection: Collection<Match>,
    private safetyService?: SafetyService,
    private passesCollection?: Collection<Pass>,
    private usersCollection?: Collection,
    private db?: Db,
  ) {}

  /**
   * Hide someone from the user's feed for a while
   */
  async pass(fromUserId: ObjectId, toUserId: ObjectId): Promise<void> {
    await this.passesCollection?.updateOne(
      { fromUserId, toUserId },
      { $set: { passedAt: new Date() } },
      { upsert: true },
    );
    if (this.db) await recordDecision(this.db, fromUserId, toUserId, false);
  }

  /**
   * Get discovery feed with filtered and ranked candidates
   */
  async getDiscoveryFeed(
    currentUserId: ObjectId,
    filters: DiscoveryFilters,
    limit: number = DEFAULT_DISCOVERY_CONFIG.defaultPageSize,
    cursor?: string,
    deck = false,
  ): Promise<DiscoveryFeed> {
    try {
      const requestedAt = new Date();
      const policy = deck && !cursor && !filters.likedYou && this.db ? policyFor(currentUserId) : undefined;
      const baseline = policy === "baseline";
      const [{ excludedUserIds, history, passes, outcomes }, blockedUserIds, viewer, cards] = await Promise.all([
        this.discoveryHistory(currentUserId),
        this.safetyService?.pairingExclusions(currentUserId) ?? [],
        this.profilesCollection.findOne({ userId: currentUserId }),
        this.db && !baseline ? recentCards(this.db, currentUserId) : [],
      ]);
      const party = viewer ? discoveryParty(viewer, requestedAt) : undefined;
      const query = this.buildDiscoveryQuery(
        currentUserId,
        filters,
        [...excludedUserIds, ...blockedUserIds],
      );
      if (party) query.$and = dealbreakerQuery(party);
      const allowed = (profile: Profile) => !party || meetsDealbreakers(party, discoveryParty(profile, requestedAt));

      if (filters.likedYou) {
        const incoming = await this.likesCollection.find({ toUserId: currentUserId, status: "active" })
          .project<Pick<Like, "fromUserId">>({ fromUserId: 1 }).toArray();
        query.userId.$in = incoming.map(like => like.fromUserId);
      }
      // Mobile refreshes after swipes. A cursor client must still receive
      // every item in its page, so only widen the pool for a fresh deck.
      const refresh = deck && !cursor;
      const poolSize = refresh ? Math.min(120, limit * 12) : limit;
      const retrieve = (criteria: typeof query, count: number, maxTimeMS?: number) => filters.location && filters.maxDistance
        ? this.getProfilesNearLocation(criteria, filters.location, filters.maxDistance, count, cursor, maxTimeMS)
        : this.getProfilesWithoutLocation(criteria, count, cursor, maxTimeMS);
      const [pool, preferences] = await Promise.all([
        retrieve(query, poolSize + 1),
        this.preferences(currentUserId, history, passes, blockedUserIds),
      ]);
      const hasMore = pool.length > limit;
      const page = pool.slice(0, poolSize);
      let profiles = page.filter(allowed);

      // Each source competes in the same ranking. Never loosen a search filter
      // or displace the original pool before scoring, even in dense cities.
      if (refresh && !baseline && !filters.likedYou && pool.length > poolSize) {
        const outside = { $nin: [...query.userId.$nin, ...page.map((p) => p.userId)] };
        const more = (criteria: object) => retrieve({ ...query, userId: outside, ...criteria }, 16, 250);
        const fans = this.likesCollection.find(
          { toUserId: currentUserId, status: "active", fromUserId: outside }, { maxTimeMS: 150 },
        )
          .sort({ createdAt: -1 }).limit(96)
          .project<Pick<Like, "fromUserId">>({ fromUserId: 1 }).toArray()
          .then((likes) => likes.length ? more({ userId: { ...outside, $in: likes.map((l) => l.fromUserId) } }) : []);
        const byTopic = (tags: string[]) =>
          !query.interests && tags.length ? more({ interests: { $in: tags } }) : [];
        const extras = await Promise.allSettled([
          fans, byTopic(preferences.own), byTopic(preferences.favoriteTopics),
          more({ lastActiveAt: { $gte: new Date(Date.now() - 7 * DAY_MS) },
            $and: [...(query.$and ?? []), { $or: [{ timesViewed: { $exists: false } }, { timesViewed: { $lt: 20 } }] }] }),
        ]);
        const seen = new Set(profiles.map((p) => String(p.userId)));
        for (const source of extras) {
          if (source.status === "rejected") {
            logger.warn({ error: source.reason }, "Extra discovery candidates unavailable");
            continue;
          }
          for (const candidate of source.value) {
            if (seen.has(String(candidate.userId)) || !allowed(candidate)) continue;
            profiles.push(candidate);
            seen.add(String(candidate.userId));
          }
        }
      }

      // Only where nothing else was asked for
      const plain = !filters.likedYou && !filters.verifiedOnly && !filters.intent && !filters.interests
        && !filters.genderPreference && !filters.minCompletion;
      const pick = refresh && plain ? await this.todaysPick(currentUserId, query, filters, allowed) : null;
      if (pick) profiles = [pick, ...profiles.filter((profile) => !profile.userId.equals(pick.userId))];

      // A page can be empty because of dealbreakers while later ones are not.
      const nextCursor = !refresh && hasMore && page.length > 0 ? page[page.length - 1]!._id.toString() : undefined;
      if (!profiles.length) return { candidates: [], cursor: nextCursor, hasMore: nextCursor !== undefined };

      // Fetch media only for finalists.
      const userIds = profiles.map((p) => p.userId);
      const graph = this.db ? await tasteGraph(this.db) : null;
      const [hidingDistance, signals, affinity, links, ranking, overlap, rhythm, tired, incoming] = await Promise.all([
        this.getUsersHidingDistance(userIds),
        preferences.score(profiles),
        this.db ? topicAffinity(this.db) : undefined,
        this.db ? relatedInterests(this.db) : undefined,
        weightsFor(this.db, "discovery", currentUserId, graph ? [] : ["taste"], baseline),
        this.db && !baseline ? availability(this.db, currentUserId, userIds, requestedAt) : new Map<string, number>(),
        this.db && !baseline ? rhythmScores(this.db, currentUserId, userIds, requestedAt) : new Map<string, number>(),
        this.db && !baseline ? deckFatigue(this.db, cards, +requestedAt) : () => 0,
        this.likesCollection
          .find({
            fromUserId: { $in: userIds },
            toUserId: currentUserId,
            status: "active",
          })
          .project<Pick<Like, "fromUserId" | "comment">>({ fromUserId: 1, comment: 1 })
          .toArray(),
      ]);

      const { arm, stopped, calibration } = ranking;
      const own = baseline || stopped.includes("personal") ? undefined
        : personalWeights(this.decisions(cards, outcomes), ranking.weights, +requestedAt, preferences.keep);
      // Only members who could have weights of their own are compared.
      const personal = own && (goesWithout(currentUserId, "personal") ? "control" as const : "used" as const);
      const weights = personal === "used" ? own! : ranking.weights;
      const trials = { ...ranking.trials, ...(personal ? { personal } : {}) };

      const likedViewer = new Set(incoming.map((like) => String(like.fromUserId)));
      const taste = graph?.score(
        String(currentUserId), signals.liked.map(String), userIds.map(String),
      );
      const ranked = profiles.map((profile, index) => {
        const id = String(profile.userId);
        const distance = this.visibleDistance(profile, filters, hidingDistance.has(id));
        const compatibility = this.matchSignals(profile, filters, distance, signals.similarity?.[index]);
        const values: Signals = {
          ...compatibility, availability: overlap.get(id) ?? 0, mutual: 0,
          rhythm: rhythm.get(id) ?? 0, fatigue: tired(id, profile.interests),
          reciprocal: signals.reciprocal.get(id) ?? 0,
          conversation: preferences.fit(profile.interests),
          affinity: affinity?.(signals.own, profile.interests) ?? 0,
          collaborative: signals.collaborative.get(id) ?? 0,
          avoid: signals.avoid?.[index] ?? 0,
          language: languageSignal(signals.languages, profile.languages),
          related: links?.score(signals.own, profile.interests) ?? 0,
          taste: taste?.get(id) ?? NEUTRAL_TASTE,
        };
        values.mutual = mutualLift(calibration, values);
        // Everyone sees the same compatibility score. What is learned, and
        // private feedback, affect the order only.
        const matchScore = Math.round(scoreOf(compatibility, STANDARD_WEIGHTS));
        const { min, max } = profile.ageRange ?? {};
        const outsideTheirRange = filters.viewerAge !== undefined &&
          (filters.viewerAge < (min ?? 0) || filters.viewerAge > (max ?? Infinity));
        const priority = scoreOf(values, weights)
          + (profile.boostUntil && profile.boostUntil > new Date() ? 20 : 0)
          + (likedViewer.has(id) ? 5 : 0)
          // Stated intent is useful immediately and fades as evidence arrives.
          + (!baseline && preferences.intent && profile.intent === preferences.intent ? 4 / (1 + signals.liked.length / 4) : 0)
          - (outsideTheirRange ? 10 : 0)
          // Shown less until someone checked that they are who their photos show.
          - (profile.verificationStatus === "verified" ? 0 : 10)
          // New faces get a chance, and nobody is shown to everyone.
          + (baseline ? 0 : 6 / (1 + (profile.timesViewed ?? 0) / 20));
        return { profile, interests: profile.interests, priority, matchScore, distance, values };
      });
      const first = ranked.filter(({ profile }) => pick?.userId.equals(profile.userId));
      const others = ranked.filter((item) => !first.includes(item));
      const chosen = diverseTop(others, (item) => item.priority, limit - first.length);
      const exploration = policy === "current"
        ? explore(chosen, others, [...preferences.own, ...preferences.favoriteTopics]) : undefined;
      const selected = [...first, ...chosen];
      const media = await this.getMediaForProfiles(selected.map((item) => item.profile.userId));
      // People who liked them already say little about taste, and a pick comes first whatever its score.
      if (refresh && this.db && !filters.likedYou) {
        const photos = baseline || stopped.includes("bestPhoto") ? undefined
          : await putBestFirst(this.db, currentUserId, media, chosen.map((item) => item.profile.userId));
        await recordShown(this.db, currentUserId, arm, chosen.map((item) => ({
          candidate: item.profile.userId, signals: item.values, first: photos?.get(String(item.profile.userId)),
          explorationProbability: exploration?.pick === item ? exploration.probability : undefined,
        })), trials, requestedAt, policy, {
          newcomer: isNewcomer(viewer?.createdAt, requestedAt), smallPool: profiles.length < SMALL_DECK_POOL,
        });
      }
      const candidates = selected.map(({ profile, distance, matchScore }) =>
        this.profileToCandidate(profile, media.get(String(profile.userId)) ?? [], distance, matchScore),
      );
      if (pick) candidates[0]!.pick = true;

      if (filters.seesLikes) await this.addComments(currentUserId, candidates, incoming);

      return {
        candidates,
        cursor: nextCursor,
        hasMore,
      };
    } catch (error) {
      logger.error({ error, filters }, "Failed to get discovery feed");
      throw error;
    }
  }

  /** What the member chose, and what came of it. Valued like in ranking-model.ts. */
  private decisions(cards: RecentCard[], outcomes: Map<string, number>) {
    return cards.flatMap(({ candidate, signals, decidedAt, liked, shownAt }) => {
      if (!decidedAt || !signals) return [];
      const value = liked ? outcomes.get(String(candidate)) ?? 1 : 0;
      return [{ at: +decidedAt, deck: shownAt?.getTime(), liked: value > 0, value, signals }];
    });
  }

  /** Whom the viewer was paired with today, if they still suit and were not decided on. */
  private async todaysPick(
    viewer: ObjectId, query: any, filters: DiscoveryFilters, allowed: (profile: Profile) => boolean,
  ): Promise<Profile | null> {
    const pick = this.db && await pickFor(this.db, viewer);
    if (!pick) return null;
    const profile = await this.profilesCollection.findOne({
      ...query, userId: { ...query.userId, $in: [pick.other] }, verificationStatus: "verified",
    });
    if (!profile || !allowed(profile)) return null;
    if (filters.location && filters.maxDistance) {
      const [[lon, lat], [otherLon, otherLat]] =
        [filters.location.coordinates, (trip(profile)?.location ?? profile.location).coordinates];
      if (calculateDistance(lat, lon, otherLat, otherLon) > filters.maxDistance) return null;
    }
    await notePickSeen(this.db!, pick);
    return pick.arm === "used" ? profile : null;
  }

  /** What people wrote about the viewer's photos when they liked them. */
  private async addComments(
    viewer: ObjectId, candidates: DiscoveryCandidate[], likes: Pick<Like, "fromUserId" | "comment">[],
  ) {
    const written = new Map(likes.flatMap(({ fromUserId, comment }) =>
      comment ? [[String(fromUserId), comment] as const] : []));
    if (!written.size) return;
    const photos = await this.mediaCollection
      .find({ _id: { $in: [...written.values()].map((c) => c.photoId) }, userId: viewer, moderationStatus: "approved" })
      .toArray();
    for (const candidate of candidates) {
      const comment = written.get(candidate.userId);
      if (!comment) continue;
      const photoUrl = photos.find((photo) => photo._id.equals(comment.photoId))?.url;
      candidate.comment = { text: comment.text, ...(photoUrl ? { photoUrl } : {}) };
    }
  }

  /**
   * Build MongoDB query for discovery
   */
  private buildDiscoveryQuery(
    currentUserId: ObjectId,
    filters: DiscoveryFilters,
    excludedUserIds: ObjectId[],
  ): any {
    const query: any = {
      // Exclude current user
      userId: { $nin: [currentUserId, ...excludedUserIds] },
      // Only visible profiles
      visibility: "active",
      // Minimum completion threshold
      completionScore: {
        $gte:
          filters.minCompletion ||
          DEFAULT_DISCOVERY_CONFIG.minCompletionThreshold,
      },
    };

    // Age range filter
    if (filters.minAge || filters.maxAge) {
      query.age = {};
      if (filters.minAge) query.age.$gte = filters.minAge;
      if (filters.maxAge) query.age.$lte = filters.maxAge;
    }

    // Intent filter
    if (filters.intent) {
      query.intent = filters.intent;
    }

    // Gender preference filter
    if (filters.genderPreference && filters.genderPreference !== "all") {
      query.gender = filters.genderPreference;
    } else if (filters.genders?.length) {
      query.gender = { $in: filters.genders };
    }

    // Interest goes both ways
    if (filters.viewerGender) {
      query.lookingFor = filters.viewerGender;
    }

    // Interests filter (at least one common interest)
    if (filters.interests && filters.interests.length > 0) {
      query.interests = { $in: filters.interests };
    }

    // Verified only filter
    if (filters.verifiedOnly) {
      query.verificationStatus = "verified";
    }

    return query;
  }

  /**
   * Exclude profiles the user has already liked, passed on or actively matched.
   */
  private async discoveryHistory(currentUserId: ObjectId) {
    const [likes, matches, passes] = await Promise.all([
      this.likesCollection
        .find({ fromUserId: currentUserId, status: "active" })
        .sort({ createdAt: -1 })
        .project<Pick<Like, "toUserId" | "createdAt">>({ toUserId: 1, createdAt: 1 })
        .toArray(),
      this.matchesCollection
        .find({ participants: currentUserId })
        .project<Match>({
          participants: 1, status: 1, matchedAt: 1, lastMessageAt: 1, messageAuthors: 1, messageTimes: 1, unmatchedBy: 1, unmatchedAt: 1,
          [`feedback.${currentUserId}`]: 1,
        })
        .toArray(),
      this.passesCollection
        ?.find({ fromUserId: currentUserId })
        .sort({ passedAt: -1 })
        .project<{ toUserId: ObjectId }>({ toUserId: 1 })
        .toArray() ?? [],
    ]);

    const excluded = new Map<string, ObjectId>();

    for (const { toUserId } of [...likes, ...passes]) {
      excluded.set(toUserId.toString(), toUserId);
    }

    const now = Date.now();
    // A month-old interaction contributes half as much. Conversations
    // strengthen an existing match without inspecting anything people wrote.
    const recency = (date: Date) => 2 ** (-Math.max(0, now - date.getTime()) / (30 * 86_400_000));
    const partners = new Map<string, Preference>();
    const unmatched = new Set<string>();
    const misses: ObjectId[] = [];
    const outcomes = new Map<string, number>();
    for (const match of matches) {
      for (const participant of match.participants) {
        if (!participant.equals(currentUserId)) {
          const id = participant.toString();
          if (match.status === "active") {
            excluded.set(id, participant);
            const rating = match.feedback?.[String(currentUserId)]?.enjoyed;
            const unanswered = match.messageAuthors?.length === 1 &&
              match.messageAuthors[0]!.equals(currentUserId) && +match.lastMessageAt! <= now - WEEK;
            if (rating === false || (rating === undefined && unanswered)) {
              misses.push(participant);
              unmatched.add(id);
              outcomes.set(id, rating === false ? 0 : 1);
              continue;
            }
            const talked = rating === true || (match.messageAuthors?.length ?? 0) >= 2;
            const sustained = connectionDays(match, [], +match.matchedAt) >= 2;
            outcomes.set(id, sustained ? 7 : talked ? 4 : 2);
            partners.set(id, { id: participant, talked, at: match.matchedAt,
              weight: (sustained || rating === true ? 3 : match.messageAuthors?.length ? 2 : 1.5) * recency(match.lastMessageAt ?? match.matchedAt) });
          } else {
            if (quickExit(match) && match.unmatchedBy?.equals(currentUserId) && +match.unmatchedAt! >= now - 30 * DAY_MS) {
              misses.push(participant);
            }
            if (quickExit(match)) outcomes.set(id, 0);
            unmatched.add(id);
          }
        }
      }
    }

    // Include matches made on calls. Count each partner only once.
    const history = [
      ...Array.from(partners.values()).sort((a, b) => b.weight - a.weight).slice(0, 16),
      ...likes.filter(({ toUserId }) => !partners.has(String(toUserId)) && !unmatched.has(String(toUserId)))
        .slice(0, 32).map((like) => ({
          id: like.toUserId, weight: recency(like.createdAt), at: like.createdAt, talked: false,
        })),
    ];
    return {
      excludedUserIds: Array.from(excluded.values()), history, outcomes,
      passes: [...misses.slice(0, 24), ...passes.slice(0, 24).map((pass) => pass.toUserId)],
    };
  }

  private async preferences(
    viewer: ObjectId,
    history: Preference[],
    passes: ObjectId[],
    blocked: ObjectId[],
  ) {
    const omit = new Set(blocked.map(String));
    const profiles = await this.profilesCollection
      .find({
        userId: { $in: [viewer, ...history.map((item) => item.id), ...passes].filter((id) => !omit.has(String(id))) },
        visibility: "active",
      })
      .project<Pick<Profile, "userId" | "interests" | "languages" | "intent">>({
        userId: 1, interests: 1, languages: 1, intent: 1,
      })
      .toArray();
    const active = new Map(profiles.map((p) => [String(p.userId), p]));
    const resolve = (ids: ObjectId[]) => ids.flatMap((id) => {
      const profile = active.get(String(id));
      return profile ? [profile] : [];
    });
    const known = history.flatMap(({ id, weight, talked, at }) => {
      const profile = active.get(String(id));
      return profile ? [{ ...profile, weight, success: talked, at }] : [];
    });
    // Learn faster from someone whose taste changed.
    const keep = preferenceShift(known);
    const liked = known.map((item) => ({ ...item, weight: item.weight * keep(item.at) }));
    const skipped = resolve([...new Map(passes.map((id) => [String(id), id])).values()]);
    const own = active.get(String(viewer))?.interests ?? [];
    const favorites = new Map<string, number>();
    for (const item of liked) for (const tag of new Set(item.interests)) {
      if (!own.includes(tag)) favorites.set(tag, (favorites.get(tag) ?? 0) + item.weight);
    }
    const fit = conversationFit(own, liked, Date.now(), keep);
    const favoriteTopics = [...favorites].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([tag]) => tag);
    const protectedTags = new Set([...own, ...liked.flatMap((p) => p.interests)]
      .map(interestKey));
    // A single pass is ambiguous. Only repeated patterns contribute,
    // and never infer a dislike for a stated or positively observed topic.
    const counts = new Map<string, number>();
    const skippedTopics = skipped.map((p) =>
      [...new Set(p.interests.map(interestKey))]
        .filter((tag) => tag && !protectedTags.has(tag)),
    );
    for (const tags of skippedTopics) {
      for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    const negatives = skippedTopics.map((tags) => tags.filter((tag) => counts.get(tag)! >= 3))
      .filter((tags) => tags.length);
    const seeds = liked.map((p) => p.userId);
    const score = async (candidates: Profile[]) => {
      const topics = candidates.map((p) => p.interests);
      const ids = candidates.map((p) => p.userId);
      const [collaborative, reciprocal] = await Promise.all([
        collaborativeScores(this.likesCollection, this.profilesCollection, viewer, seeds, ids, blocked),
        reciprocalScores(this.likesCollection, this.profilesCollection, viewer, own, ids, Date.now(), blocked),
      ]);
      return {
        own, liked: seeds, languages: active.get(String(viewer))?.languages,
        similarity: interestSimilarities(own, topics, liked),
        // Three passes are a hint, a dozen are a pattern.
        avoid: negatives.length >= 3 ? interestSimilarities([], topics, negatives)
          ?.map((value) => value * negatives.length / (negatives.length + 3)) : undefined,
        collaborative, reciprocal,
      };
    };
    return { own, favoriteTopics, fit, keep, score, intent: active.get(String(viewer))?.intent };
  }

  /**
   * Get profiles near a location using geospatial query
   */
  private async getProfilesNearLocation(
    query: any,
    location: { type: "Point"; coordinates: [number, number] },
    maxDistance: number,
    limit: number,
    cursor?: string,
    maxTimeMS?: number,
  ): Promise<Profile[]> {
    const now = new Date();
    const base = cursor ? { ...query, _id: { $gt: new ObjectId(cursor) } } : query;
    // MongoDB permits one $near field per query. Merge the two disjoint
    // indexes by effective distance without ever changing the GPS record.
    const near = { $near: { $geometry: location, $maxDistance: maxDistance * 1000 } };
    const [local, visiting] = await Promise.all([
      this.profilesCollection.find({
        ...base, location: near,
        $or: [{ destination: { $exists: false } }, { travelUntil: { $lte: now } }],
      }, { maxTimeMS }).limit(limit).toArray(),
      this.profilesCollection.find({
        ...base, "destination.location": near, travelUntil: { $gt: now },
      }, { maxTimeMS }).limit(limit).toArray(),
    ]);
    const km = (p: Profile) => {
      const [lon, lat] = (trip(p, now)?.location ?? p.location).coordinates;
      return calculateDistance(location.coordinates[1], location.coordinates[0], lat, lon);
    };
    return [...local, ...visiting].sort((a, b) => km(a) - km(b)).slice(0, limit);
  }

  /**
   * Get profiles without location filter
   */
  private async getProfilesWithoutLocation(
    query: any,
    limit: number,
    cursor?: string,
    maxTimeMS?: number,
  ): Promise<Profile[]> {
    if (cursor) {
      query._id = { $gt: new ObjectId(cursor) };
    }

    return await this.profilesCollection
      .find(query, { maxTimeMS })
      .sort({ updatedAt: -1 }) // Most recently updated first
      .limit(limit)
      .toArray();
  }

  /**
   * Get media for multiple profiles
   */
  private async getMediaForProfiles(
    userIds: ObjectId[],
  ): Promise<Map<string, Media[]>> {
    const media = await this.mediaCollection
      .find({
        userId: { $in: userIds },
        mediaType: { $in: ["profile_image", "profile_video"] },
        moderationStatus: "approved",
      })
      .sort({ createdAt: 1, _id: 1 }) // The first photo is the cover, except where best-photo.ts tries another
      .toArray();

    const mediaMap = new Map<string, Media[]>();
    for (const item of media) {
      const id = item.userId.toString();
      if (!mediaMap.has(id)) mediaMap.set(id, []);
      mediaMap.get(id)!.push(item);
    }
    return mediaMap;
  }

  /**
   * Members who turned off "Show distance on profile"
   */
  private async getUsersHidingDistance(userIds: ObjectId[]): Promise<Set<string>> {
    const users = await this.usersCollection
      ?.find({ _id: { $in: userIds }, "preferences.privacy.showDistance": false })
      .project<{ _id: ObjectId }>({ _id: 1 })
      .toArray();
    return new Set(users?.map((user) => user._id.toString()));
  }

  /**
   * Convert profile to discovery candidate with ranking
   */
  private visibleDistance(profile: Profile, filters: DiscoveryFilters, hidden: boolean) {
    if (hidden || filters.traveling || trip(profile) || !filters.location || !hasKnownLocation(profile.location)) return undefined;
    return calculateDistance(
      filters.location.coordinates[1], filters.location.coordinates[0],
      profile.location.coordinates[1], profile.location.coordinates[0],
    );
  }

  private profileToCandidate(
    profile: Profile,
    media: Media[],
    distance: number | undefined,
    matchScore: number,
  ): DiscoveryCandidate {
    const destination = trip(profile);
    // Format prompts
    const prompts = profile.prompts.map((p) => ({
      question: p.question,
      answer: p.answer,
    }));

    return {
      userId: profile.userId.toString(),
      displayName: profile.displayName,
      age: profile.age,
      gender: profile.gender,
      intent: profile.intent,
      bio: profile.bio,
      media: media.map((m, index) => ({
        id: m._id.toString(),
        url: m.url,
        type: m.mediaType as "profile_image" | "profile_video",
        order: index,
      })),
      interests: profile.interests,
      languages: profile.languages ?? [],
      prompts,
      distance,
      completionScore: profile.completionScore,
      isVerified: profile.verificationStatus === "verified",
      traveling: Boolean(destination),
      location: {
        city: (destination ?? profile).city,
        country: (destination ?? profile).country,
      },
      matchScore,
    };
  }

  /** What the compatibility score is made of, each between 0 and 1 */
  private matchSignals(
    profile: Profile,
    filters: DiscoveryFilters,
    distance?: number,
    similarity?: number,
  ) {
    let interests = similarity ?? 0.5;
    if (filters.interests?.length) {
      const common = profile.interests.filter((i) => filters.interests!.includes(i)).length;
      const requested = Math.min(1, common / filters.interests.length);
      // Explicit search terms retain priority over inferred preferences.
      interests = similarity === undefined ? requested : 0.75 * requested + 0.25 * similarity;
    }
    // Use actual app visits, falling back to edits for legacy profiles.
    const lastVisit = profile.lastActiveAt ?? profile.updatedAt;
    const inactiveDays = Math.max(0, (Date.now() - lastVisit.getTime()) / 86_400_000);
    return {
      // Neutral without a location
      distance: distance !== undefined && filters.maxDistance
        ? Math.max(0, 1 - distance / filters.maxDistance)
        : 0.5,
      interests,
      completion: profile.completionScore / 100,
      verification: profile.verificationStatus === "verified" ? 1 : 0,
      activity: Math.max(0, 1 - inactiveDays / 20),
    };
  }
}

// Made with Bob
