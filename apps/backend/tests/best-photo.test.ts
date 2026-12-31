import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { pickPhoto } from "../src/lib/best-photo.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { buyPerk } from "../src/lib/discovery-perks.ts";
import { trainRanking } from "../src/lib/ranking-model.ts";
import { InsightsService } from "../src/lib/insights-service.ts";

function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const photo = () => ({ _id: new ObjectId(), mediaType: "profile_image" as const });

async function setUp(photos = 3) {
  const db = new InMemoryDb();
  const at = (name: string) => db.collection(name) as any;
  const person = (userId: ObjectId, gender: string) => ({
    _id: new ObjectId(), userId, displayName: "X", age: 30, gender, lookingFor: ["male", "female"], bio: "Hello",
    intent: "serious", country: "US", location: { type: "Point", coordinates: [-97.7, 30.2] },
    ageRange: { min: 18, max: 60 }, maxDistance: 50, interests: ["music"], prompts: [], photos: [], videos: [],
    verificationStatus: "verified", visibility: "active", completionScore: 80,
    createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(),
  });
  // Their last digits decide which cards show the member's own order.
  const id = (end: number) => new ObjectId("a".repeat(20) + end.toString(16).padStart(4, "0"));
  const [viewer, control, bob] = [id(1), id(0), id(10)];
  await at(COLLECTIONS.PROFILES).insertMany(
    [person(viewer, "female"), person(control, "female"), person(bob, "male")]);
  await at(COLLECTIONS.USERS).insertMany([viewer, control, bob].map((_id) => ({ _id, status: "active" })));
  const media = Array.from({ length: photos }, (_, i) => ({
    ...photo(), userId: bob, url: `photo-${i}`, moderationStatus: "approved", createdAt: new Date(1000 * (i + 1)),
  }));
  await at(COLLECTIONS.MEDIA).insertMany([
    { ...media[0]!, _id: new ObjectId(), mediaType: "profile_video", url: "video", createdAt: new Date(0) }, ...media]);
  const service = new DiscoveryService(at(COLLECTIONS.PROFILES), at(COLLECTIONS.MEDIA), at(COLLECTIONS.LIKES),
    at(COLLECTIONS.MATCHES), undefined, at(COLLECTIONS.PASSES), at(COLLECTIONS.USERS), db as any);
  const deck = async (who: ObjectId, filters = {}) =>
    (await service.getDiscoveryFeed(who, { genders: ["male"], ...filters }, 10, undefined, true)).candidates[0]!;
  const favour = async (index: number) => {
    for (const [i, { _id }] of media.entries()) {
      await at(COLLECTIONS.MEDIA).updateOne({ _id }, { $set: { timesFirst: 4000, likesFirst: i === index ? 3600 : 400 } });
    }
  };
  const counts = async (index: number) => {
    const found = await at(COLLECTIONS.MEDIA).findOne({ _id: media[index]!._id });
    return [found.timesFirst ?? 0, found.likesFirst ?? 0];
  };
  return { db, at, viewer, control, bob, media, service, deck, favour, counts };
}

describe("best photo first", () => {
  it("finds the photo that is liked most, and gives the others a chance first", () => {
    const roll = dice(1);
    let [likes, first] = [0, 0];
    for (let member = 0; member < 200; member++) {
      const rates = [0.2, 0.3, 0.2, 0.15];
      const photos = rates.map(() => ({ ...photo(), timesFirst: 0, likesFirst: 0 }));
      for (let i = 0; i < 500; i++) {
        const picked = pickPhoto(photos, roll);
        const liked = roll() < rates[photos.indexOf(picked)]!;
        picked.timesFirst++;
        if (liked) picked.likesFirst++;
        likes += Number(liked);
      }
      first += photos[1]!.timesFirst;
      assert.ok(photos.every((one) => one.timesFirst > 0));
    }
    assert.ok(first / 200 / 500 > 0.6, String(first / 1e5));
    // 0.2 is what the member's own first photo gets.
    assert.ok(likes / 200 / 500 > 0.2 * 1.25, String(likes / 1e5));
  });

  it("puts it first on the card, keeps it there until they decide, and counts the decision once", async () => {
    const { at, viewer, bob, deck, favour, counts, service, media } = await setUp();
    await favour(2);
    const card = await deck(viewer);
    assert.deepEqual(card.media.map((item) => item.url), ["photo-2", "video", "photo-0", "photo-1"]);
    assert.deepEqual(card.media.map((item) => item.order), [0, 1, 2, 3]);
    // Another one is better by now, but they are looking at this one.
    await at(COLLECTIONS.MEDIA).updateOne({ _id: media[2]!._id }, { $set: { timesFirst: 4000, likesFirst: 0 } });
    assert.equal((await deck(viewer)).media[0]!.url, "photo-2");
    await service.pass(viewer, bob);
    await service.pass(viewer, bob);
    assert.deepEqual(await counts(2), [4001, 0]);
  });

  it("counts likes, and takes back an undone pass", async () => {
    const { db, viewer, bob, deck, favour, counts, service, at } = await setUp();
    await favour(1);
    await deck(viewer);
    await service.pass(viewer, bob);
    assert.deepEqual(await counts(1), [4001, 3600]);
    await at(COLLECTIONS.WALLETS).insertOne({ userId: viewer, balance: 100 });
    await buyPerk(db as any, viewer, { perk: "undo", agreedCost: 2, requestId: "undo-photo" });
    assert.deepEqual(await counts(1), [4000, 3600]);
    assert.equal((await deck(viewer)).media[0]!.url, "photo-1");
    await new MatchingService(db as any).sendLike(viewer, bob, "like");
    assert.deepEqual(await counts(1), [4001, 3601]);
  });

  it("leaves the member's own order on one card in ten, elsewhere, and when they switch it off", async () => {
    const { at, viewer, control, bob, deck, favour } = await setUp();
    await favour(2);
    const stored = (who: ObjectId) => at(COLLECTIONS.SHOWN_CARDS).findOne({ viewer: who, candidate: bob });
    assert.equal((await deck(control)).media[0]!.url, "video");
    assert.deepEqual([(await stored(control)).bestPhoto, (await stored(control)).photo], ["control", undefined]);
    await at(COLLECTIONS.LIKES).insertOne({ fromUserId: bob, toUserId: viewer, status: "active", createdAt: new Date() });
    assert.equal((await deck(viewer, { likedYou: true })).media[0]!.url, "video");
    await deck(viewer);
    assert.equal((await stored(viewer)).bestPhoto, "used");
    await at(COLLECTIONS.USERS).updateOne({ _id: bob }, { $set: { preferences: { privacy: { bestPhotoFirst: false } } } });
    assert.equal((await deck(viewer)).media[0]!.url, "video");
    const card = await stored(viewer);
    assert.deepEqual([card.photo, card.bestPhoto], [undefined, undefined]);
  });

  it("does nothing for someone with one photo", async () => {
    const { at, viewer, deck } = await setUp(1);
    assert.equal((await deck(viewer)).media[0]!.url, "video");
    assert.equal((await at(COLLECTIONS.SHOWN_CARDS).findOne({ viewer })).photo, undefined);
  });

  it("shows whether it brings more likes", async () => {
    const { db } = await setUp();
    const now = new Date();
    await db.collection(COLLECTIONS.SHOWN_CARDS).insertMany(Array.from({ length: 200 }, (_, i) => ({
      viewer: new ObjectId(), candidate: new ObjectId(), arm: "standard", signals: {}, shownAt: now, decidedAt: now,
      photo: new ObjectId(), bestPhoto: i < 100 ? "used" : "control", liked: i < 100 ? i < 40 : i < 125 })));
    await trainRanking(db as any, now);
    const { ranking } = await new InsightsService(db as any).getAnalytics();
    assert.equal(ranking.discovery.bestPhoto?.used.likeRate, 0.4);
    assert.equal(ranking.discovery.bestPhoto?.control.likeRate, 0.25);
  });
});
