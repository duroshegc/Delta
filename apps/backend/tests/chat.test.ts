import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { addOldMember } from "./helpers/old-member.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { ChatService, purgeUnsent } from "../src/lib/chat-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { PushService } from "../src/lib/push-service.ts";
import { liveMatchEvents } from "../src/lib/live-match-events.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { UNVERIFIED_MESSAGES } from "../src/lib/verification-service.ts";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../src/utils/errors.ts";

describe("chat", () => {
  it("sends messages only inside active matched conversations and tracks unread state", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chatService = new ChatService(db as any);

    const delivered: string[] = [];
    const stops = [users.alice, users.bob].map((id) =>
      liveMatchEvents.subscribe(liveMatchEvents.topicForUser(id), (event) =>
        delivered.push(`${id.equals(users.bob) ? "Bob" : "Alice"}: ${event.message?.text}`),
      ),
    );
    const message = await chatService.sendMessage(users.alice, conversationId, {
      text: "Hey Bob",
      mediaIds: [],
    });
    stops.forEach((stop) => stop());
    assert.deepEqual(delivered, ["Bob: Hey Bob"]);

    assert.equal(message.text, "Hey Bob");
    assert.equal(message.type, "text");

    const conversations = await chatService.listConversations(users.bob, 10);
    assert.equal(conversations.conversations[0]?.unreadCount, 1);

    const messages = await chatService.listMessages(users.bob, conversationId, 20);
    assert.equal(messages.messages.length, 1);
    assert.equal(messages.messages[0]?.readBy.includes(users.bob.toString()), false);

    const afterRead = await chatService.listConversations(users.bob, 10);
    assert.equal(afterRead.conversations[0]?.unreadCount, 0);

    await assert.rejects(
      () =>
        chatService.sendMessage(users.mallory, conversationId, {
          text: "Let me in",
          mediaIds: [],
        }),
      AuthorizationError,
    );
  });

  it("stops someone with serious reports from writing, but not the others", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const safety = new SafetyService(db as any);
    const say = (from: ObjectId) => chat.sendMessage(from, conversationId, { text: "Hey", mediaIds: [] });
    const report = async () =>
      safety.submitReport({
        reporterUserId: await addOldMember(db), reportedUserId: users.alice, category: "scam",
        description: "Scam", evidenceMediaIds: [],
      });
    await report();
    await say(users.alice);
    await report();
    await assert.rejects(() => say(users.alice), AuthorizationError);
    await say(users.bob);
    assert.equal((await chat.listMessages(users.alice, conversationId, 20)).messages.length, 2);
  });

  it("limits messages until the sender is verified", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chatService = new ChatService(db as any);
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const send = () =>
      chatService.sendMessage(users.alice, conversationId, { text: "Hey", mediaIds: [] });

    await profiles.updateOne({ userId: users.alice }, { $set: { verificationStatus: "pending" } });
    for (let i = 0; i < UNVERIFIED_MESSAGES; i++) await send();
    await assert.rejects(send, ConflictError);
    await chatService.sendMessage(users.bob, conversationId, { text: "Hi", mediaIds: [] });

    await profiles.updateOne({ userId: users.alice }, { $set: { verificationStatus: "verified" } });
    await send();
  });

  it("authorizes chat media ownership and media type", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const ownedChatImage = new ObjectId();
    const wrongOwnerImage = new ObjectId();
    const profileImage = new ObjectId();
    const now = new Date();

    await db.collection(COLLECTIONS.MEDIA).insertMany([
      createMedia(ownedChatImage, users.alice, "chat_image", now),
      createMedia(wrongOwnerImage, users.bob, "chat_image", now),
      createMedia(profileImage, users.alice, "profile_image", now),
    ]);

    const chatService = new ChatService(db as any);
    const message = await chatService.sendMessage(users.alice, conversationId, {
      text: "Photo",
      mediaIds: [ownedChatImage],
    });

    assert.equal(message.type, "mixed");
    assert.equal(message.media[0]?.id, ownedChatImage.toString());

    await assert.rejects(
      () =>
        chatService.sendMessage(users.alice, conversationId, {
          mediaIds: [wrongOwnerImage],
        }),
      AuthorizationError,
    );

    await assert.rejects(
      () =>
        chatService.sendMessage(users.alice, conversationId, {
          mediaIds: [profileImage],
        }),
      ValidationError,
    );
  });

  /** What the other person's phone hears while `work` runs. */
  async function heardBy(userId: ObjectId, work: () => Promise<unknown>) {
    const events: any[] = [];
    const stop = liveMatchEvents.subscribe(liveMatchEvents.topicForUser(userId), (event) => events.push(event));
    await work();
    stop();
    return events;
  }

  /** The notifications that `work` sends, without Firebase. */
  async function notified(work: () => Promise<unknown>) {
    const sent: any[] = [];
    const original = PushService.prototype.notify;
    PushService.prototype.notify = (to, notification) => void sent.push({ to: String(to), ...notification });
    try {
      await work();
      return sent;
    } finally {
      PushService.prototype.notify = original;
    }
  }

  it("answers a message of the same chat, until that is unsent", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const question = await chat.sendMessage(users.alice, conversationId, { text: "Tea or coffee?", mediaIds: [] });
    const replyToId = new ObjectId(question.id);
    const answer = await chat.sendMessage(users.bob, conversationId, { text: "Tea", mediaIds: [], replyToId });
    assert.equal(answer.replyTo?.text, "Tea or coffee?");
    assert.equal(answer.replyTo?.senderId, String(users.alice));
    await assert.rejects(
      () => chat.sendMessage(users.bob, conversationId, { text: "Huh", mediaIds: [], replyToId: new ObjectId() }),
      NotFoundError,
    );

    await chat.unsend(users.alice, conversationId, replyToId);
    const { messages } = await chat.listMessages(users.bob, conversationId, 20);
    assert.equal(messages[1]?.replyTo, undefined);
  });

  it("keeps one reaction per person, and notifies about the first", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const { id } = await chat.sendMessage(users.alice, conversationId, { text: "Hey", mediaIds: [] });
    const messageId = new ObjectId(id);
    const pushes = await notified(async () => {
      const events = await heardBy(users.alice, () => chat.react(users.bob, conversationId, messageId, "❤️"));
      assert.equal(events[0].type, "message_update");
      // Apps from before reactions would show it as a new message.
      assert.equal(events[0].message, undefined);
      const changed = await chat.react(users.bob, conversationId, messageId, "😂");
      assert.deepEqual(changed.reactions, [{ userId: String(users.bob), emoji: "😂" }]);
      assert.deepEqual((await chat.react(users.bob, conversationId, messageId, null)).reactions, []);
    });
    assert.deepEqual(pushes.map((push) => [push.to, push.title, push.body]), [
      [String(users.alice), "Bob", "Reacted ❤️ to your message"],
    ]);
    await assert.rejects(() => chat.react(users.mallory, conversationId, messageId, "❤️"), AuthorizationError);
  });

  it("notifies about messages without quoting them, and opens the right chat", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const [photo, voice] = [new ObjectId(), new ObjectId()];
    await db.collection(COLLECTIONS.MEDIA).insertMany([
      createMedia(photo, users.alice, "chat_image", new Date()),
      createMedia(voice, users.alice, "chat_audio", new Date()),
    ]);
    const pushes = await notified(async () => {
      await chat.sendMessage(users.alice, conversationId, { text: "A secret", mediaIds: [] });
      await chat.sendMessage(users.alice, conversationId, { mediaIds: [photo] });
      await chat.sendMessage(users.alice, conversationId, { mediaIds: [voice] });
    });
    assert.deepEqual(pushes.map((push) => push.body), [
      "Sent you a message", "Sent you a photo", "Sent you a voice message",
    ]);
    for (const push of pushes) {
      assert.equal(push.to, String(users.bob));
      assert.equal(push.route, `/matches/chat/${conversationId}`);
      assert.equal(push.thread, `chat-${conversationId}`);
    }
    const [chatItem] = (await chat.listConversations(users.bob, 10)).conversations;
    assert.equal(chatItem?.lastMessagePreview, "Voice message");
    const { messages } = await chat.listMessages(users.bob, conversationId, 20);
    assert.match(messages[1]!.text!, /^Photo\. Update/);
    assert.equal(messages[1]!.textIsFallback, true);
  });

  it("tells the sender once that messages were read, and who is writing", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    await chat.sendMessage(users.alice, conversationId, { text: "Hey", mediaIds: [] });
    const events = await heardBy(users.alice, async () => {
      await chat.markRead(users.bob, conversationId);
      await chat.markRead(users.bob, conversationId);
      await chat.showTyping(users.bob, conversationId, true);
    });
    const about = { conversationId: String(conversationId), userId: String(users.bob) };
    assert.deepEqual(events.map((event) => [event.type, event.chat]), [
      ["read", about],
      ["typing", { ...about, typing: true }],
    ]);
    assert.equal((await chat.listConversations(users.bob, 10)).conversations[0]?.unreadCount, 0);
    await assert.rejects(() => chat.showTyping(users.mallory, conversationId, true), AuthorizationError);
    await new SafetyService(db as any).blockUser({ blockerUserId: users.alice, blockedUserId: users.bob });
    await assert.rejects(() => chat.showTyping(users.bob, conversationId, true), AuthorizationError);
  });

  it("unsends only your own, hides it at once and deletes it after 30 days", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const photo = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne(createMedia(photo, users.alice, "chat_image", new Date()));
    const { id } = await chat.sendMessage(users.alice, conversationId, { text: "Oops", mediaIds: [photo] });
    const messageId = new ObjectId(id);
    await assert.rejects(() => chat.unsend(users.bob, conversationId, messageId), AuthorizationError);

    const [event] = await heardBy(users.bob, () => chat.unsend(users.alice, conversationId, messageId));
    assert.equal(event.updated.deleted, true);
    assert.equal(event.updated.media.length, 0);
    assert.doesNotMatch(JSON.stringify(event), /Oops/);
    const { messages } = await chat.listMessages(users.bob, conversationId, 20);
    assert.doesNotMatch(JSON.stringify(messages), /Oops/);
    assert.equal((await chat.listConversations(users.bob, 10)).conversations[0]?.lastMessagePreview, "Message deleted");
    await assert.rejects(() => chat.react(users.bob, conversationId, messageId, "❤️"), NotFoundError);

    const removed: string[] = [];
    const purge = (days: number) =>
      purgeUnsent(db as any, new Date(Date.now() + days * 86_400_000), async (file) => removed.push(file));
    assert.equal(await purge(29), 0);
    assert.equal(await purge(31), 1);
    assert.deepEqual(removed, [String(photo)]);
    assert.equal(await db.collection(COLLECTIONS.MEDIA).countDocuments(), 0);
  });

  it("shows moderators what was sent, even if unsent, once a chat is reported", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const photo = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne(createMedia(photo, users.alice, "chat_image", new Date()));
    const { id } = await chat.sendMessage(users.alice, conversationId, { mediaIds: [photo] });
    await chat.unsend(users.alice, conversationId, new ObjectId(id));
    const { report } = await new SafetyService(db as any).submitReport({
      reporterUserId: users.bob, reportedUserId: users.alice, category: "harassment",
      description: "Rude photo", evidenceMediaIds: [], context: { conversationId },
    });
    const media = await db.collection(COLLECTIONS.MEDIA).findOne({ _id: photo });
    assert.equal(media?.moderationStatus, "under_review");
    const [described] = await new AdminService(db as any).describeReports([report], true);
    assert.match(described!.context.messages[0]!.body, /unsent later/);
    assert.equal(described!.context.messages[0]!.media[0]?.mediaType, "chat_image");
    const later = new Date(Date.now() + 40 * 86_400_000);
    assert.equal(await purgeUnsent(db as any, later, async () => assert.fail("must stay")), 0);
  });

  it("no longer opens a photo that a moderator rejected", async () => {
    const { db, users, conversationId } = await seedChatDb();
    const chat = new ChatService(db as any);
    const photo = new ObjectId();
    await db.collection(COLLECTIONS.MEDIA).insertOne(createMedia(photo, users.alice, "chat_image", new Date()));
    await chat.sendMessage(users.alice, conversationId, { mediaIds: [photo] });
    await db.collection(COLLECTIONS.MEDIA).updateOne({ _id: photo }, { $set: { moderationStatus: "rejected" } });
    const { messages } = await chat.listMessages(users.bob, conversationId, 20);
    assert.equal(messages[0]?.media[0]?.url, "");
  });
});

async function seedChatDb() {
  const db = new InMemoryDb();
  const users = {
    alice: new ObjectId(),
    bob: new ObjectId(),
    mallory: new ObjectId(),
  };
  const matchId = new ObjectId();
  const conversationId = new ObjectId();
  const now = new Date();

  await db.collection(COLLECTIONS.PROFILES).insertMany([
    createProfile(users.alice, "Alice"),
    createProfile(users.bob, "Bob"),
  ]);
  await db.collection(COLLECTIONS.MATCHES).insertOne({
    _id: matchId,
    participants: [users.alice, users.bob],
    participantKey: [users.alice.toString(), users.bob.toString()].sort().join(":"),
    likeIds: [],
    status: "active",
    matchedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection(COLLECTIONS.CONVERSATIONS).insertOne({
    _id: conversationId,
    matchId,
    participants: [users.alice, users.bob],
    status: "active",
    unreadCounts: {
      [users.alice.toString()]: 0,
      [users.bob.toString()]: 0,
    },
    createdAt: now,
    updatedAt: now,
  });

  return { db, users, conversationId };
}

function createProfile(userId: ObjectId, displayName: string) {
  const now = new Date();
  return {
    _id: new ObjectId(),
    userId,
    displayName,
    dateOfBirth: new Date("1995-01-01"),
    age: 31,
    gender: "female",
    bio: `${displayName} bio`,
    location: { type: "Point", coordinates: [-97.7431, 30.2672] },
    country: "US",
    intent: "serious",
    lookingFor: ["male"],
    ageRange: { min: 18, max: 40 },
    maxDistance: 50,
    interests: ["music"],
    prompts: [],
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

function createMedia(
  _id: ObjectId,
  userId: ObjectId,
  mediaType: string,
  now: Date,
) {
  return {
    _id,
    userId,
    fileId: _id.toString(),
    url: `https://cdn.example.com/${_id.toString()}`,
    thumbnailUrl: `https://cdn.example.com/${_id.toString()}/thumb`,
    mediaType,
    mimeType: "image/jpeg",
    size: 100,
    moderationStatus: "approved",
    createdAt: now,
    updatedAt: now,
  };
}

// Made with Bob
