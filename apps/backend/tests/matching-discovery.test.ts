import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { WEEKDAY_LIKES, WEEKEND_LIKES, getLikeAllowance, likeDay } from "../src/lib/like-allowance.ts";
import { setTravel, trip } from "../src/lib/travel.ts";
import { buyPerk } from "../src/lib/discovery-perks.ts";
import { WalletService } from "../src/lib/wallet-service.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { collaborativeScores, diverseTop } from "../src/lib/recommendations.ts";
import { buildPoolKeys } from "../src/lib/live-match-service.ts";
import { topicAffinity } from "../src/lib/topic-affinity.ts";
import { profileUpdateSchema } from "../src/modules/profiles/schemas.ts";
import { interestSimilarities } from "../src/lib/interest-model.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";

describe("matching and discovery", () => {
  it("bills one week once, allows pause and city changes, and requires new consent on expiry", async () => {
    const { db, users } = await seedMatchingDb();
    const service = new WalletService(db as any);
    const profile = () => db.collection(COLLECTIONS.PROFILES).findOne({ userId: users.alice }) as any;
    const now = new Date();
    const end = new Date(now.getTime() + 7 * 86_400_000);
    const destination = { city: "Paris", country: "FR", latitude: 48.86, longitude: 2.35 };
    const start = { destination, agreedCost: 20, requestId: "travel-1" };
    const save = (request: Parameters<typeof setTravel>[2], date = now) =>
      setTravel(db as any, users.alice, request, date);
    await save(start);
    await save(start);
    assert.equal((await service.getWallet(users.alice)).wallet.balance, 10);
    const active = await profile();
    assert.deepEqual(active.location.coordinates, [-97.7431, 30.2672]);
    assert.equal(trip(active, now)?.city, "Paris");
    assert.equal(trip(active, end), undefined);
    await save({ destination: null, agreedCost: 0, requestId: "pause-trip" });
    assert.equal(trip(await profile(), now), undefined);
    const change = { destination: { ...destination, city: "Lyon", latitude: 45.76, longitude: 4.84 },
      agreedCost: 0, requestId: "change-1" };
    await save(change, new Date(now.getTime() + 10000));
    assert.equal(trip(await profile(), now)?.city, "Lyon");
    assert.deepEqual((await profile()).travelUntil, end);
    await assert.rejects(save(change, end), /Confirm/);
    const wallet = await service.getWallet(users.alice);
    assert.equal(wallet.ledgerBalance, 10);
    assert.equal(wallet.wallet.lifetimeSpent, 20);
  });

  it("shows a visitor only at the chosen destination and hides device distance", async () => {
    const { db, users } = await seedMatchingDb();
    const discovery = discoveryFor(db);
    await setTravel(db as any, users.bob, {
      destination: { city: "Paris", country: "FR", latitude: 48.86, longitude: 2.35 },
      agreedCost: 20, requestId: "trip-paris",
    });
    const feed = async (coordinates: [number, number]) => (await discovery.getDiscoveryFeed(
      users.alice, { location: { type: "Point", coordinates }, maxDistance: 50 },
    )).candidates;
    assert.ok(!(await feed([-97.74, 30.27])).some((card) => card.displayName === "Bob"));
    const [visitor] = await feed([2.35, 48.86]);
    assert.equal(visitor?.traveling, true);
    assert.equal(visitor?.location.city, "Paris");
    assert.equal(visitor?.distance, undefined);
  });

  it("rejects a travel purchase with insufficient delts without activating a trip", async () => {
    const { db, users } = await seedMatchingDb();
    await db.collection(COLLECTIONS.WALLETS).insertOne({ userId: users.alice, balance: 19 });
    await assert.rejects(setTravel(db as any, users.alice, {
      destination: { city: "Paris", country: "FR", latitude: 48.86, longitude: 2.35 },
      agreedCost: 20, requestId: "not-enough",
    }), /need 20/);
    assert.equal((await db.collection(COLLECTIONS.PROFILES).findOne({ userId: users.alice }))?.destination, undefined);
    assert.equal(await db.collection(COLLECTIONS.WALLET_TRANSACTIONS).countDocuments(), 0);
  });

  it("learns cross-topic associations, refreshes, and forgets inactive matches", async () => {
    const db = new InMemoryDb();
    const now = Date.now();
    const model = (minute: number) => topicAffinity(db as any, now + minute * 60_000);
    const pair = async (a = new ObjectId()) => {
      const b = new ObjectId();
      if (!await db.collection(COLLECTIONS.PROFILES).findOne({ userId: a })) {
        await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(a, "A", "female", ["male"], ["Pottery", "Music"]));
      }
      await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(b, "B", "male", ["female"], ["Painting", "Music"]));
      await db.collection(COLLECTIONS.MATCHES).insertOne({
        participants: [a, b], status: "active", lastMessageAt: new Date(now),
      });
      return a;
    };
    const first = await pair();
    await pair(first);
    for (let i = 0; i < 3; i++) await pair();
    const score = async (minute: number) => (await model(minute))(["pottery"], [" Painting "]);
    assert.equal(await score(0), 0);
    const fifth = await pair();
    assert.equal(await score(4), 0);
    assert.ok(await score(5) > 0);
    assert.equal((await model(5))(["music"], ["Painting"]), 0);
    await db.collection(COLLECTIONS.MATCHES).updateOne({ participants: fifth }, { $set: { status: "unmatched" } });
    assert.equal(await score(10), 0);
    assert.equal(await score(91 * 1440), 0);
  });

  it("uses the same topic keys in live search and discovery", () => {
    const pool = (tag: string) => buildPoolKeys("interests", "US", "serious", [tag]);
    assert.deepEqual(pool("  LIVE   music"), pool("Live music"));
    assert.equal(interestSimilarities(["Live   music"], [["live music"]])?.[0], 1);
  });

  it("normalizes profile topics and requires three distinct nonblank choices", () => {
    const parse = (...interests: string[]) => profileUpdateSchema.safeParse({ interests });
    assert.equal(parse("Music", " music ", "Hiking").success, false);
    assert.equal(parse("Music", " ", "Hiking").success, false);
    assert.deepEqual(parse(" Live  music ", "Hiking", "Art", "art").data?.interests,
      ["Live music", "Hiking", "Art"]);
  });

  it("learns from active peers with shared likes and discounts stale votes", async () => {
    const { db, users } = await seedMatchingDb();
    const seeds = [users.bob, users.charlie];
    const peers = [new ObjectId(), new ObjectId(), new ObjectId()];
    const now = Date.now();
    await db.collection(COLLECTIONS.PROFILES).insertMany(
      peers.map((id) => createProfile(id, "Peer", "female", ["male"], ["music"])),
    );
    await db.collection(COLLECTIONS.LIKES).insertMany(peers.flatMap((fromUserId) =>
      [...seeds, users.dana].map((toUserId) => ({
        _id: new ObjectId(), fromUserId, toUserId, status: "active", createdAt: new Date(now),
      })),
    ));
    const score = async (blocked: ObjectId[] = [], days = 0) => (await collaborativeScores(
      db.collection(COLLECTIONS.LIKES) as any, db.collection(COLLECTIONS.PROFILES) as any,
      users.alice, seeds, [users.dana, new ObjectId()], blocked, now + days * 86_400_000,
    )).get(String(users.dana)) ?? 0;
    assert.ok(await score() > await score([], 21));
    assert.equal(await score([], 61), 0);
    assert.equal(await score([peers[0]!]), 0);
    await db.collection(COLLECTIONS.LIKES).updateOne(
      { fromUserId: peers[0], toUserId: users.dana }, { $set: { status: "withdrawn" } },
    );
    assert.equal(await score(), 0);
  });

  it("waits for repeated passes and protects explicitly stated interests", async () => {
    const { db, users } = await seedMatchingDb();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const discovery = discoveryFor(db);
    const update = (userId: ObjectId, interests: string[], updatedAt: Date) =>
      profiles.updateOne({ userId }, { $set: { interests, updatedAt } });
    await update(users.alice, ["books"], new Date());
    await update(users.bob, ["music"], new Date(3000));
    await update(users.charlie, ["art"], new Date(2000));
    await discovery.pass(users.alice, users.dana);
    const first = async () => (await discovery.getDiscoveryFeed(users.alice, {})).candidates[0]?.displayName;
    assert.equal(await first(), "Bob");
    for (let i = 0; i < 2; i++) {
      const id = new ObjectId();
      await profiles.insertOne(createProfile(id, "Passed", "male", ["female"], ["music"]));
      await discovery.pass(users.alice, id);
    }
    assert.equal(await first(), "Charlie");
    await update(users.alice, ["music"], new Date());
    assert.equal(await first(), "Bob");
  });

  it("diversifies close recommendations while preserving the strongest choice", () => {
    const pool = [
      { interests: ["music"], score: 91 },
      { interests: [" Music "], score: 90 },
      { interests: ["travel"], score: 87 },
    ];
    assert.deepEqual(diverseTop(pool, (p) => p.score, 2), [pool[0], pool[2]]);
  });

  it("finds a stronger profile beyond the first mobile page and respects passes", async () => {
    const { db, users } = await seedMatchingDb();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId: users.charlie }, {
      $set: { updatedAt: new Date(0), interests: ["music", "travel"] },
    });
    const service = discoveryFor(db);
    const deck = () => service.getDiscoveryFeed(users.alice, {}, 1, undefined, true);
    const feed = await deck();
    assert.deepEqual(feed.candidates.map((c) => c.displayName), ["Charlie"]);
    assert.equal(feed.cursor, undefined);
    assert.equal(feed.hasMore, true);
    await service.pass(users.alice, users.charlie);
    assert.notEqual((await deck()).candidates[0]?.displayName, "Charlie");
  });

  it("ranks unstarted conversations using shared interests", async () => {
    const { db, users } = await seedMatchingDb();
    const matching = new MatchingService(db as any);
    await db.collection(COLLECTIONS.PROFILES).updateOne(
      { userId: users.alice }, { $set: { interests: ["fitness"] } },
    );
    await matching.matchAfterCall(users.alice, users.bob);
    await matching.matchAfterCall(users.alice, users.charlie);
    const feed = await new ChatService(db as any).listConversations(users.alice, 10);
    assert.deepEqual(feed.conversations.map((c) => c.otherUser?.displayName), ["Bob", "Charlie"]);
  });

  it("gives more influence to strong recent examples while retaining stated preferences", () => {
    const [old, recent, own] = interestSimilarities(["art"], [["travel"], ["music"], ["art"]], [
      { interests: ["travel"], weight: 0.25 },
      { interests: ["music"], weight: 1.5 },
    ])!;
    assert.ok(own! > recent! && recent! > old!);
  });

  it("weights distinctive interests and handles duplicate or missing tags", () => {
    const pool = [["music"], ["hiking"], ["music"], []];
    const scores = interestSimilarities([" MUSIC ", "music", "hiking"], pool)!;
    assert.ok(scores[1]! > scores[0]!);
    assert.deepEqual(scores, interestSimilarities(["music", "hiking"], pool));
    assert.equal(scores[3], 0);
    assert.equal(interestSimilarities([], pool), undefined);
    assert.ok(interestSimilarities([], pool, [["music"]])![0]! > 0.99);
  });

  it("ranks by stated interests before any likes and uses visits for recency", async () => {
    const { db, users } = await seedMatchingDb();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId: users.alice }, { $set: { interests: ["fitness"] } });
    const feed = async () => (await discoveryFor(db).getDiscoveryFeed(users.alice, {})).candidates;
    const first = (await feed())[0]!;
    assert.equal(first.displayName, "Bob");
    await profiles.updateOne({ userId: users.bob }, { $set: { lastActiveAt: new Date(0) } });
    const inactive = (await feed()).find((c) => c.displayName === "Bob")!;
    assert.equal(first.matchScore - inactive.matchScore, 10);
  });

  it("prioritizes an eligible incoming like without exposing it in the score", async () => {
    const { db, users } = await seedMatchingDb();
    const discovery = discoveryFor(db);
    const feed = async () => (await discovery.getDiscoveryFeed(users.alice, {})).candidates;
    const before = await feed();
    const last = before.at(-1)!;
    const sender = new ObjectId(last.userId);
    await new MatchingService(db as any).sendLike(sender, users.alice, "like");
    assert.deepEqual((await feed())[0], last);
    await discovery.pass(users.alice, sender);
    assert.ok(!(await feed()).some((c) => c.userId === last.userId));
  });

  it("keeps approved photos with their owner after ranking", async () => {
    const { db, users } = await seedMatchingDb();
    await db.collection(COLLECTIONS.MEDIA).insertMany(
      [users.bob, users.charlie, users.dana].map((userId, index) => ({
        _id: new ObjectId(), userId, mediaType: "profile_image", createdAt: new Date(),
        url: String(userId), moderationStatus: index === 2 ? "pending" : "approved",
      })),
    );
    const { candidates } = await discoveryFor(db).getDiscoveryFeed(users.alice, {});
    assert.equal(candidates.length, 3);
    for (const candidate of candidates) {
      const expected = candidate.userId === String(users.dana) ? [] : [candidate.userId];
      assert.deepEqual(candidate.media.map((m) => m.url), expected);
    }
  });

  it("adapts to likes and live matches, forgetting withdrawn and unmatched history", async () => {
    const { db, users } = await seedMatchingDb();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    await profiles.updateOne({ userId: users.alice }, { $set: { interests: ["books"] } });
    await profiles.updateOne({ userId: users.bob }, { $set: { interests: ["art"] } });
    const matching = new MatchingService(db as any);
    const discovery = discoveryFor(db);
    const score = async () => (await discovery.getDiscoveryFeed(users.alice, {}))
      .candidates.find((c) => c.displayName === "Charlie")!.matchScore;
    const initial = await score();
    await matching.sendLike(users.alice, users.bob, "like");
    assert.ok(await score() > initial);
    await db.collection(COLLECTIONS.LIKES).updateOne(
      { fromUserId: users.alice }, { $set: { status: "withdrawn" } },
    );
    assert.equal(await score(), initial);
    await matching.matchAfterCall(users.alice, users.bob);
    assert.ok(await score() > initial);
    const match = await db.collection(COLLECTIONS.MATCHES).findOne({});
    await matching.unmatch(users.alice, match!._id);
    assert.equal(await score(), initial);
  });

  it("creates a mutual match and conversation when both users like each other", async () => {
    const { db, users } = await seedMatchingDb();
    const matchingService = new MatchingService(db as any);

    const firstLike = await matchingService.sendLike(users.alice, users.bob, "like");
    assert.equal(firstLike.matched, false);

    const mutualLike = await matchingService.sendLike(users.bob, users.alice, "super_like", new Date(), 3);
    assert.equal(mutualLike.matched, true);
    assert.ok(mutualLike.match?.id);

    assert.equal(await db.collection(COLLECTIONS.LIKES).countDocuments(), 2);
    assert.equal(await db.collection(COLLECTIONS.MATCHES).countDocuments(), 1);
    assert.equal(await db.collection(COLLECTIONS.CONVERSATIONS).countDocuments(), 1);
  });

  it("excludes already liked and actively matched profiles from discovery feed", async () => {
    const { db, users } = await seedMatchingDb();
    const matchingService = new MatchingService(db as any);

    await matchingService.sendLike(users.alice, users.bob, "like");
    await matchingService.sendLike(users.alice, users.charlie, "like");
    await matchingService.sendLike(users.charlie, users.alice, "like");

    const discoveryService = new DiscoveryService(
      db.collection(COLLECTIONS.PROFILES) as any,
      db.collection(COLLECTIONS.MEDIA) as any,
      db.collection(COLLECTIONS.LIKES) as any,
      db.collection(COLLECTIONS.MATCHES) as any,
    );
    const feed = await discoveryService.getDiscoveryFeed(
      users.alice,
      {
        location: { type: "Point", coordinates: [-97.7431, 30.2672] },
        maxDistance: 50,
        minAge: 18,
        maxAge: 40,
      },
      10,
    );

    assert.deepEqual(
      feed.candidates.map((candidate) => candidate.userId),
      [users.dana.toString()],
    );
  });

  it("keeps people the user passed on out of the feed", async () => {
    const { db, users } = await seedMatchingDb();
    const discovery = discoveryFor(db);
    await discovery.pass(users.alice, users.bob);

    const seenBy = async (userId: ObjectId) =>
      (await discovery.getDiscoveryFeed(userId, {}, 10)).candidates.map((c) => c.displayName);

    assert.ok(!(await seenBy(users.alice)).includes("Bob"));
    // Passing is private and one-way.
    assert.ok((await seenBy(users.bob)).includes("Alice"));
  });

  it("only shows genders the viewer wants, who are interested in the viewer too", async () => {
    const { db, users } = await seedMatchingDb();
    const erin = new ObjectId();
    const finn = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertMany([
      createProfile(erin, "Erin", "non-binary", ["female", "male"], ["music"]),
      createProfile(finn, "Finn", "male", ["male"], ["music"]),
    ]);

    const feed = await discoveryFor(db).getDiscoveryFeed(
      users.alice,
      { genders: ["male", "non-binary"] as any, viewerGender: "female" as any },
      10,
    );

    assert.deepEqual(
      feed.candidates.map((candidate) => candidate.displayName).sort(),
      ["Bob", "Charlie", "Erin"],
    );
  });

  it("gives no distance for members who have not shared a location", async () => {
    const { db, users } = await seedMatchingDb();
    await db
      .collection(COLLECTIONS.PROFILES)
      .updateOne(
        { userId: users.bob },
        { $set: { location: { type: "Point", coordinates: [0, 0] } } },
      );

    // Near 0,0 so the unknown location would otherwise look like a neighbour.
    const feed = await discoveryFor(db).getDiscoveryFeed(
      users.alice,
      { location: { type: "Point", coordinates: [0.01, 0.01] }, maxDistance: 50 },
      10,
    );

    const bob = feed.candidates.find((c) => c.userId === users.bob.toString());
    assert.ok(bob);
    assert.equal(bob.distance, undefined);
  });

  it("gives no distance for members who chose to hide it", async () => {
    const { db, users } = await seedMatchingDb();
    const here = { type: "Point" as const, coordinates: [-97.74, 30.27] as [number, number] };
    await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: users.bob }, { $set: { location: here } });
    const bobsDistance = async () =>
      (
        await discoveryFor(db).getDiscoveryFeed(users.alice, { location: here, maxDistance: 50 }, 10)
      ).candidates.find((c) => c.userId === users.bob.toString())!.distance;

    assert.equal(await bobsDistance(), 0);
    await db
      .collection(COLLECTIONS.USERS)
      .insertOne({ _id: users.bob, preferences: { privacy: { showDistance: false } } });
    assert.equal(await bobsDistance(), undefined);
  });
});

describe("likes a day", () => {
  // A Wednesday evening and a Saturday noon in Austin, UTC-7 by longitude.
  const wednesday = new Date("2026-12-24T01:00:00Z");
  const saturday = new Date("2026-12-26T19:00:00Z");

  async function seedLikes(count: number, now: Date) {
    const { db, users } = await seedMatchingDb();
    if (count > 0) {
      await db.collection(COLLECTIONS.LIKES).insertMany(
        Array.from({ length: count }, () => ({
          _id: new ObjectId(),
          fromUserId: users.alice,
          toUserId: new ObjectId(),
          type: "like",
          status: "active",
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
    return { db, users, service: new MatchingService(db as any) };
  }

  for (const [name, now, limit] of [
    ["20 on a weekday", wednesday, WEEKDAY_LIKES],
    ["30 at the weekend", saturday, WEEKEND_LIKES],
  ] as const) {
    it(`allows ${name}, super likes included`, async () => {
      const { db, users, service } = await seedLikes(limit - 1, now);
      // Charlie likes Alice, so liking back would be a match.
      await service.sendLike(users.charlie, users.alice, "like", now);

      const last = await service.sendLike(users.alice, users.bob, "super_like", now, 3);
      assert.deepEqual({ limit: last.likes.limit, left: last.likes.left }, { limit, left: 0 });

      await assert.rejects(service.sendLike(users.alice, users.charlie, "like", now), {
        code: "LIKE_LIMIT_REACHED",
        statusCode: 429,
      });
      assert.equal(
        await db.collection(COLLECTIONS.LIKES).countDocuments({ fromUserId: users.alice }),
        limit,
      );
      assert.equal(await db.collection(COLLECTIONS.MATCHES).countDocuments(), 0);
      // Someone else's likes are their own.
      assert.equal((await service.sendLike(users.bob, users.charlie, "like", now)).likes.left, limit - 1);
    });
  }

  it("never goes over when likes arrive at the same moment", async () => {
    const { db, users, service } = await seedLikes(WEEKDAY_LIKES - 1, wednesday);
    await Promise.allSettled(
      [users.bob, users.charlie, users.dana].map((to) =>
        service.sendLike(users.alice, to, "like", wednesday),
      ),
    );
    const sent = await db.collection(COLLECTIONS.LIKES).countDocuments({ fromUserId: users.alice });
    assert.ok(sent <= WEEKDAY_LIKES, `${sent} likes`);
  });

  it("starts again at midnight where the member lives", async () => {
    const { db, users } = await seedLikes(WEEKDAY_LIKES, wednesday);
    const austin = createProfile(users.alice, "Alice", "female", [], []) as any;
    const at = (now: string) =>
      getLikeAllowance(db.collection(COLLECTIONS.LIKES) as any, users.alice, austin, new Date(now));

    const evening = await at("2026-12-24T06:59:00Z");
    assert.equal(evening.left, 0);
    assert.equal(evening.resetsAt.toISOString(), "2026-12-24T07:00:00.000Z");
    assert.equal((await at("2026-12-24T07:00:00Z")).left, WEEKDAY_LIKES);
  });

  it("follows the member's own weekend, and UTC without a location", () => {
    const limitAt = (longitude: number, latitude: number, now: string) =>
      likeDay(
        { location: { type: "Point", coordinates: [longitude, latitude] } } as any,
        new Date(now),
      ).limit;
    // Friday 20:00 UTC is already Saturday in Tokyo.
    assert.equal(limitAt(139.7, 35.7, "2026-12-25T20:00:00Z"), WEEKEND_LIKES);
    assert.equal(limitAt(0, 0, "2026-12-25T20:00:00Z"), WEEKDAY_LIKES);
    // Monday 03:00 UTC is still Sunday in Austin.
    assert.equal(limitAt(-97.7, 30.3, "2026-12-28T03:00:00Z"), WEEKEND_LIKES);
    assert.equal(limitAt(0, 0, "2026-12-28T03:00:00Z"), WEEKDAY_LIKES);
  });
});

describe("discovery extras", () => {
  async function setup() {
    const { db, users } = await seedMatchingDb();
    const wallets = new WalletService(db as any);
    let id = 0;
    const buy = (perk: any, agreedCost: number, now = new Date(), requestId = `request-${++id}`) =>
      buyPerk(db as any, users.alice, { perk, agreedCost, requestId }, now);
    const balance = async () => (await wallets.getWallet(users.alice)).wallet.balance;
    const profile = () => db.collection(COLLECTIONS.PROFILES).findOne({ userId: users.alice }) as any;
    return { db, users, buy, balance, profile };
  }

  it("charges a Super Like once, and only with consent", async () => {
    const { db, users, balance } = await setup();
    const service = new MatchingService(db as any);
    await assert.rejects(service.sendLike(users.alice, users.bob, "super_like"), /Confirm 3/);
    await service.sendLike(users.alice, users.bob, "super_like", new Date(), 3);
    assert.equal(await balance(), 27);
    await assert.rejects(
      service.sendLike(users.alice, users.bob, "super_like", new Date(), 3), /already liked/);
    assert.equal(await balance(), 27);
  });

  it("adds ten likes for today, and a retry is not charged again", async () => {
    const { db, users, buy, balance, profile } = await setup();
    const now = new Date("2026-12-23T18:00:00Z");
    await assert.rejects(buy("likes", 1, now), /current price/);
    await buy("likes", 5, now, "same-request");
    await buy("likes", 5, now, "same-request");
    assert.equal(await balance(), 25);
    const left = async (at: Date) => (await getLikeAllowance(
      db.collection(COLLECTIONS.LIKES) as any, users.alice, await profile(), at)).left;
    assert.equal(await left(now), WEEKDAY_LIKES + 10);
    assert.equal(await left(new Date(+now + 86_400_000)), WEEKDAY_LIKES);
  });

  it("undoes the last pass, and costs nothing when there is none", async () => {
    const { db, users, buy, balance } = await setup();
    await assert.rejects(buy("undo", 2), /No recent pass/);
    assert.equal(await balance(), 30);
    await db.collection(COLLECTIONS.PASSES).insertMany([users.bob, users.charlie].map((toUserId, i) => ({
      _id: new ObjectId(), fromUserId: users.alice, toUserId, passedAt: new Date(Date.now() - 5000 + i),
    })));
    await buy("undo", 2);
    assert.equal(await balance(), 28);
    const [left, ...rest] = db.collection(COLLECTIONS.PASSES).docs as any[];
    assert.ok(left.toUserId.equals(users.bob));
    assert.equal(rest.length, 0);
  });

  it("does not charge again while a boost, Likes You or filters are still on", async () => {
    const { buy, balance, profile } = await setup();
    const now = new Date();
    await buy("boost", 15, now);
    await buy("boost", 15, new Date(+now + 60_000));
    assert.equal(await balance(), 15);
    assert.deepEqual((await profile()).boostUntil, new Date(+now + 30 * 60_000));
    await buy("reveal", 10, now);
    assert.equal(await balance(), 5);
  });

  it("shows only people who liked the viewer", async () => {
    const { db, users } = await setup();
    await new MatchingService(db as any).sendLike(users.charlie, users.alice, "like");
    const { candidates } = await discoveryFor(db).getDiscoveryFeed(users.alice, { likedYou: true });
    assert.deepEqual(candidates.map((c) => c.displayName), ["Charlie"]);
  });
});

function discoveryFor(db: InMemoryDb) {
  return new DiscoveryService(
    db.collection(COLLECTIONS.PROFILES) as any,
    db.collection(COLLECTIONS.MEDIA) as any,
    db.collection(COLLECTIONS.LIKES) as any,
    db.collection(COLLECTIONS.MATCHES) as any,
    undefined,
    db.collection(COLLECTIONS.PASSES) as any,
    db.collection(COLLECTIONS.USERS) as any,
  );
}

async function seedMatchingDb() {
  const db = new InMemoryDb();
  const users = {
    alice: new ObjectId(),
    bob: new ObjectId(),
    charlie: new ObjectId(),
    dana: new ObjectId(),
  };

  await db.collection(COLLECTIONS.PROFILES).insertMany([
    createProfile(users.alice, "Alice", "female", ["male"], ["music", "travel"]),
    createProfile(users.bob, "Bob", "male", ["female"], ["music", "fitness"]),
    createProfile(users.charlie, "Charlie", "male", ["female"], ["art", "travel"]),
    createProfile(users.dana, "Dana", "female", ["male"], ["music", "food"]),
  ]);

  return { db, users };
}

function createProfile(
  userId: ObjectId,
  displayName: string,
  gender: string,
  lookingFor: string[],
  interests: string[],
) {
  const now = new Date();
  return {
    _id: new ObjectId(),
    userId,
    displayName,
    dateOfBirth: new Date("1995-01-01"),
    age: 31,
    gender,
    bio: `${displayName} bio is long enough`,
    location: { type: "Point", coordinates: [-97.7431, 30.2672] },
    city: "Austin",
    country: "US",
    intent: "serious",
    lookingFor,
    ageRange: { min: 18, max: 40 },
    maxDistance: 50,
    interests,
    prompts: [{ question: "My ideal first date", answer: "Coffee and a walk" }],
    photos: [],
    videos: [],
    verificationStatus: "verified",
    visibility: "active",
    completionScore: 80,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
  };
}

// Made with Bob
