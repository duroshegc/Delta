import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";

describe("matching and discovery", () => {
  it("creates a mutual match and conversation when both users like each other", async () => {
    const { db, users } = await seedMatchingDb();
    const matchingService = new MatchingService(db as any);

    const firstLike = await matchingService.sendLike(users.alice, users.bob, "like");
    assert.equal(firstLike.matched, false);

    const mutualLike = await matchingService.sendLike(users.bob, users.alice, "super_like");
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
