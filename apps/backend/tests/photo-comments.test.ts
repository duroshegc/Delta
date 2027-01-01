import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { ChatService } from "../src/lib/chat-service.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { ScamRiskService } from "../src/lib/scam-risk.ts";
import { createLikeSchema } from "../src/modules/matches/schemas.ts";
import { COLLECTIONS } from "../src/types/database.ts";

async function setUp() {
  const db = new InMemoryDb();
  const member = async (name: string, gender: string, likes: string) => {
    const userId = new ObjectId();
    await db.collection(COLLECTIONS.USERS)
      .insertOne({ _id: userId, email: name, status: "active", createdAt: new Date(0) });
    await db.collection(COLLECTIONS.PROFILES).insertOne({
      _id: new ObjectId(), userId, displayName: name, age: 30, gender, lookingFor: [likes], visibility: "active",
      verificationStatus: "verified", completionScore: 90, ageRange: { min: 18, max: 60 }, interests: [],
      prompts: [], country: "US", intent: "serious", lastActiveAt: new Date(), updatedAt: new Date(),
    });
    const photoId = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne({
      _id: photoId, userId, mediaType: "profile_image", moderationStatus: "approved", url: `https://img/${name}`,
      createdAt: new Date(),
    });
    return { userId, photoId };
  };
  const ada = await member("Ada", "female", "male");
  const ben = await member("Ben", "male", "female");
  const matching = new MatchingService(db as any);
  const like = (from: ObjectId, to: ObjectId, photoId?: ObjectId, text = "") =>
    matching.sendLike(from, to, "like", new Date(), undefined, photoId && { photoId, text });
  const feed = async (viewer: ObjectId, seesLikes: boolean) => (await new DiscoveryService(
    db.collection(COLLECTIONS.PROFILES) as any, db.collection(COLLECTIONS.MEDIA) as any,
    db.collection(COLLECTIONS.LIKES) as any, db.collection(COLLECTIONS.MATCHES) as any,
  ).getDiscoveryFeed(viewer, { seesLikes })).candidates;
  const messages = async (viewer: ObjectId) => {
    const chat = await db.collection(COLLECTIONS.CONVERSATIONS).findOne({ participants: viewer });
    return chat ? (await new ChatService(db as any).listMessages(viewer, chat._id as any, 20)).messages : [];
  };
  return { db, member, ada, ben, matching, like, feed, messages };
}

describe("a new match", () => {
  it("is told at once to whoever liked first, and a like alone tells nothing", async () => {
    const { ada, ben, like } = await setUp();
    const events: string[] = [];
    const stop = [ada, ben].map(({ userId }, i) =>
      liveMatchEvents.subscribe(liveMatchEvents.topicForUser(userId), ({ type }) => events.push(`${i}:${type}`)));
    await like(ada.userId, ben.userId);
    assert.deepEqual(events, []);
    await like(ben.userId, ada.userId);
    assert.deepEqual(events, ["0:match"]);
    stop.forEach((off) => off());
  });
});

describe("comments on photos", () => {
  it("opens the chat with both comments once both like each other", async () => {
    const { db, ada, ben, like, messages } = await setUp();
    await like(ada.userId, ben.userId, ben.photoId, "Where is that lake?");
    assert.deepEqual(await messages(ben.userId), []);
    const { matched } = await like(ben.userId, ada.userId, ada.photoId, "Great smile");
    assert.equal(matched, true);

    const chat = await db.collection(COLLECTIONS.CONVERSATIONS).findOne({}) as any;
    assert.equal(chat.lastMessagePreview, "Great smile");
    assert.equal(chat.unreadCounts[String(ada.userId)], 1);
    const shown = await messages(ada.userId);
    assert.deepEqual(shown.map((m) => [m.senderId, m.text, m.aboutPhoto?.url]), [
      [String(ada.userId), "Where is that lake?", "https://img/Ben"],
      [String(ben.userId), "Great smile", "https://img/Ada"],
    ]);
    assert.deepEqual(shown.map((m) => m.media), [[], []]);

    // Not taken for a chat in which both wrote.
    const match = await db.collection(COLLECTIONS.MATCHES).findOne({}) as any;
    assert.equal(match.writers, undefined);
    assert.equal((await db.collection(COLLECTIONS.LIKES).find({}).toArray()).some((l: any) => l.comment), false);
  });

  it("delivers a waiting comment after a call, and only once", async () => {
    const { ada, ben, like, matching, messages } = await setUp();
    await like(ada.userId, ben.userId, ben.photoId, "Nice dog");
    await matching.matchAfterCall(ada.userId, ben.userId);
    await matching.matchAfterCall(ada.userId, ben.userId);
    assert.deepEqual((await messages(ben.userId)).map((m) => m.text), ["Nice dog"]);
  });

  it("shows a waiting comment only to who may see who liked them", async () => {
    const { ada, ben, like, feed } = await setUp();
    await like(ada.userId, ben.userId, ben.photoId, "Nice dog");
    assert.deepEqual((await feed(ben.userId, true))[0]?.comment, { text: "Nice dog", photoUrl: "https://img/Ben" });
    const [card] = await feed(ben.userId, false);
    assert.equal(card?.displayName, "Ada");
    assert.equal("comment" in card!, false);
  });

  it("shows only the text once the photo is gone", async () => {
    const { db, ada, ben, like, feed, messages } = await setUp();
    await like(ada.userId, ben.userId, ben.photoId, "Nice dog");
    await db.collection(COLLECTIONS.MEDIA).deleteOne({ _id: ben.photoId });
    assert.deepEqual((await feed(ben.userId, true))[0]?.comment, { text: "Nice dog" });
    await like(ben.userId, ada.userId);
    const [message] = await messages(ben.userId);
    assert.equal(message?.text, "Nice dog");
    assert.equal(message?.aboutPhoto, undefined);
  });

  it("refuses what does not belong, without using up a like", async () => {
    const { db, ada, ben, like } = await setUp();
    for (const text of ["send nudes", "Add me on WhatsApp", "call +1 512 555 0147", "Can you send me $50?"]) {
      await assert.rejects(like(ada.userId, ben.userId, ben.photoId, text), /cannot be sent/, text);
    }
    await assert.rejects(like(ada.userId, ben.userId, ada.photoId, "Nice"), /Photo/);
    await db.collection(COLLECTIONS.MEDIA).updateOne({ _id: ben.photoId }, { $set: { moderationStatus: "rejected" } });
    await assert.rejects(like(ada.userId, ben.userId, ben.photoId, "Nice"), /Photo/);
    assert.equal(await db.collection(COLLECTIONS.LIKES).countDocuments(), 0);

    const body = (text: string) =>
      createLikeSchema.safeParse({ targetUserId: String(ben.userId), comment: { photoId: String(ben.photoId), text } });
    assert.equal(body("  ").success, false);
    assert.equal(body("a".repeat(151)).success, false);
    // The app counts an emoji as one.
    assert.equal(body("👩‍👩‍👧".repeat(150)).success, true);
    assert.equal(body(" Nice ").data?.comment?.text, "Nice");
  });

  it("counts for scam signs and reaches the moderator of a report", async () => {
    const { db, member, ada, ben, like } = await setUp();
    const text = "You look so lovely in this one, tell me everything";
    await like(ada.userId, ben.userId, ben.photoId, text);
    for (let i = 0; i < 9; i++) {
      const one = await member(`M${i}`, "male", "female");
      await like(ada.userId, one.userId, one.photoId, text);
    }
    const risk = await new ScamRiskService(db as any).score(ada.userId);
    assert.deepEqual(risk?.signs.map((sign) => sign.code), ["same_message"]);
    assert.equal(risk?.open, false);
    await db.collection(COLLECTIONS.SCAM_RISKS).updateOne({ userId: ada.userId }, { $set: { open: true } });
    assert.equal((await new ScamRiskService(db as any).list(5))[0]?.messages[0]?.text, text);

    const report = {
      _id: new ObjectId(), reporterUserId: ben.userId, reportedUserId: ada.userId, category: "harassment",
      status: "open", createdAt: new Date(), updatedAt: new Date(),
    };
    await db.collection(COLLECTIONS.REPORTS).insertOne(report);
    const [shown] = await new AdminService(db as any).describeReports([report], true);
    assert.deepEqual(shown?.context.messages.map((m) => [m.author, m.body]), [["Ada", `About a photo: ${text}`]]);
  });
});
