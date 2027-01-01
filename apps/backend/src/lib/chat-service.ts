/**
 * Chat Service
 * Business logic for conversations, messages, and media authorization.
 */

import { DAY_MS, dayOf } from "./activity";
import { noteWritten, startersFor, type Starter } from "./chat-starters";
import { connectionScores } from "./recommendations";
import { logger } from "../config/logger";
import { liveMatchEvents } from "./live-match-events";
import { ObjectId, type Collection, type Db } from "mongodb";
import { COLLECTIONS, type ModerationStatus } from "../types/database";
import type {
  CallOutcome,
  Conversation,
  ConversationFeed,
  ConversationListItem,
  Message,
  MessageListItem,
  MessagesFeed,
  MessageType,
  Reaction,
} from "../types/chat";
import type { LiveSession } from "../types/live-match";
import type { Like, Match } from "../types/matching";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import { UNVERIFIED_MESSAGES } from "./verification-service";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";
import { runEvery } from "./jobs";
import { noteTurn, yourTurn } from "./your-turn";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";
import { deleteFile, isChatMedia, linksTo } from "./storage";

interface SendMessageInput {
  text?: string;
  mediaIds: ObjectId[];
  replyToId?: ObjectId;
  metadata?: Record<string, unknown>;
  /** The suggested first message it began with */
  starterId?: string;
}

/** How long an unsent message can still be reported. The privacy policy says so too. */
const KEEP_UNSENT_MS = 30 * DAY_MS;

/** How long a call rings. The worker's JOIN_TIMEOUT_SECONDS ends it for good. */
export const RING_MS = 45 * 1000;

const FLAGGED_TEXT_PATTERNS = [
  /\b(?:kill yourself|kys)\b/i,
  /\b(?:nude|nudes)\b/i,
  /\b(?:cashapp|wire transfer)\b/i,
];

const UNSENT = "Message deleted";
const BLOCKED_MEDIA: ModerationStatus[] = ["rejected", "flagged"];

export class ChatService {
  private conversationsCollection: Collection<Conversation>;
  private messagesCollection: Collection<Message>;
  private matchesCollection: Collection<Match>;
  private mediaCollection: Collection<Media>;
  private profilesCollection: Collection<Profile>;

  constructor(private db: Db) {
    this.conversationsCollection = db.collection<Conversation>(
      COLLECTIONS.CONVERSATIONS,
    );
    this.messagesCollection = db.collection<Message>(COLLECTIONS.MESSAGES);
    this.matchesCollection = db.collection<Match>(COLLECTIONS.MATCHES);
    this.mediaCollection = db.collection<Media>(COLLECTIONS.MEDIA);
    this.profilesCollection = db.collection<Profile>(COLLECTIONS.PROFILES);
  }

  async ensureConversationForMatch(match: Match): Promise<Conversation> {
    const now = new Date();
    const unreadCounts = Object.fromEntries(
      match.participants.map((participant) => [participant.toString(), 0]),
    );

    const conversation = await this.conversationsCollection.findOneAndUpdate(
      { matchId: match._id },
      {
        $setOnInsert: {
          matchId: match._id,
          participants: match.participants,
          status: "active",
          unreadCounts,
          createdAt: now,
        },
        $set: {
          updatedAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );

    if (!conversation) {
      throw new ValidationError("Unable to create conversation");
    }

    return conversation;
  }

  /** What these two wrote about each other's photos with their likes opens the chat. */
  async deliverComments(conversation: Conversation, now = new Date()): Promise<void> {
    const likes = this.db.collection<Like>(COLLECTIONS.LIKES);
    const [a, b] = conversation.participants as [ObjectId, ObjectId];
    const waiting = await likes
      .find({
        $or: [{ fromUserId: a, toUserId: b }, { fromUserId: b, toUserId: a }],
        status: "active",
        comment: { $exists: true },
      })
      .sort({ createdAt: 1 })
      .toArray();
    for (const [index, { _id }] of waiting.entries()) {
      // Taken off the like first, so that two likes at once do not send it twice.
      const like = await likes.findOneAndUpdate(
        { _id, comment: { $exists: true } },
        { $unset: { comment: "" } },
        { returnDocument: "before" },
      );
      if (!like?.comment) continue;
      const { photoId, text } = like.comment;
      // One after the other, in the order they were written.
      const at = new Date(now.getTime() + index);
      const message: Message = {
        _id: new ObjectId(),
        conversationId: conversation._id,
        matchId: conversation.matchId,
        senderId: like.fromUserId,
        recipientIds: [like.toUserId],
        type: "text",
        text,
        mediaIds: [],
        aboutPhotoId: photoId,
        moderationStatus: "approved",
        deliveryStatus: "sent",
        readBy: [like.fromUserId],
        createdAt: at,
        updatedAt: at,
      };
      await this.messagesCollection.insertOne(message);
      await this.updateConversation(conversation, message._id, like.fromUserId, message.recipientIds, text, at);
      liveMatchEvents.publishMessage(await this.messageToListItem(message));
    }
  }

  async listConversations(
    userId: ObjectId,
    limit: number,
    cursor?: string,
  ): Promise<ConversationFeed> {
    const blocked = await new SafetyService(this.db).getBlockedUserIds(userId);
    const query: any = {
      participants: blocked.length > 0 ? { $eq: userId, $nin: blocked } : userId,
      status: "active",
    };

    if (cursor) {
      query._id = { $lt: new ObjectId(cursor) };
    }

    const conversations = await this.conversationsCollection
      .find(query)
      .sort({ lastMessageAt: -1, updatedAt: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();

    const hasMore = conversations.length > limit;
    const page = hasMore ? conversations.slice(0, limit) : conversations;
    const items = await Promise.all(
      page.map((conversation) => this.conversationToListItem(conversation, userId)),
    );
    if (!cursor) {
      const reachable = page.filter((_, index) => items[index]!.otherUser);
      for (const [index, id] of (await yourTurn(this.db, userId, reachable)).entries()) {
        items.find((item) => item.id === String(id))!.yourTurn = index + 1;
      }
    }

    // Only reorder the new-match carousel. Keep every existing chat in
    // its chronological slot, including unread and call conversations.
    const fresh = items.filter((item) => !item.lastMessageAt && item.otherUser);
    if (fresh.length > 1) {
      const scores = await connectionScores(
        this.db, userId, fresh.map((item) => new ObjectId(item.otherUser!.userId)), blocked,
      );
      const score = (item: ConversationListItem) => scores.get(item.otherUser!.userId) ?? 0;
      fresh.sort((a, b) => score(b) - score(a));
      let next = 0;
      items.forEach((item, index) => {
        if (!item.lastMessageAt && item.otherUser) items[index] = fresh[next++]!;
      });
    }

    return {
      conversations: items,
      cursor:
        hasMore && page.length > 0
          ? page[page.length - 1]!._id.toString()
          : undefined,
      hasMore,
    };
  }

  async listMessages(
    userId: ObjectId,
    conversationId: ObjectId,
    limit: number,
    cursor?: string,
  ): Promise<MessagesFeed> {
    const conversation = await this.getConversationForParticipant(
      conversationId,
      userId,
    );

    const query: any = { conversationId: conversation._id };
    if (cursor) {
      query._id = { $lt: new ObjectId(cursor) };
    }

    const messages = await this.messagesCollection
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();

    const hasMore = messages.length > limit;
    const page = hasMore ? messages.slice(0, limit) : messages;
    const items = await Promise.all(
      page.map((message) => this.messageToListItem(message)),
    );

    await this.markConversationRead(conversation, userId);

    return {
      messages: items.reverse(),
      cursor:
        hasMore && page.length > 0
          ? page[page.length - 1]!._id.toString()
          : undefined,
      hasMore,
    };
  }

  async sendMessage(
    senderId: ObjectId,
    conversationId: ObjectId,
    input: SendMessageInput,
  ): Promise<MessageListItem> {
    const conversation = await this.requireOpenChat(senderId, conversationId);
    await new SafetyService(this.db).assertCanMessage(senderId);
    const own = await this.db.collection<Profile>(COLLECTIONS.PROFILES).findOne({ userId: senderId });
    if (own?.verificationStatus !== "verified") {
      const sent = await this.messagesCollection.countDocuments({
        senderId, createdAt: { $gte: new Date(Date.now() - 86_400_000) },
        // Sent with a like, which has its own limit.
        aboutPhotoId: { $exists: false },
      });
      if (sent >= UNVERIFIED_MESSAGES) {
        throw new ConflictError(
          `You can send ${UNVERIFIED_MESSAGES} messages a day until you are verified. It takes a minute, under Profile.`,
        );
      }
    }
    const media = await this.validateMessageMedia(senderId, input.mediaIds);
    const mediaIds = input.mediaIds;
    if (input.replyToId) await this.getMessage(conversation, input.replyToId);
    const moderation = moderateMessageText(input.text);
    const recipientIds = conversation.participants.filter(
      (participant) => !participant.equals(senderId),
    );
    const now = new Date();
    const message: Omit<Message, "_id"> = {
      conversationId: conversation._id,
      matchId: conversation.matchId,
      senderId,
      recipientIds,
      type: getMessageType(input.text, mediaIds),
      text: input.text,
      mediaIds,
      ...(input.replyToId ? { replyToId: input.replyToId } : {}),
      metadata: input.metadata,
      moderationStatus: moderation.status,
      moderationReasons: moderation.reasons,
      deliveryStatus: "sent",
      readBy: [senderId],
      createdAt: now,
      updatedAt: now,
    };

    const result = await this.messagesCollection.insertOne(message as Message);
    await this.updateConversationAfterMessage(
      conversation,
      result.insertedId,
      senderId,
      recipientIds,
      input.text ?? describeMedia(media.map((item) => item.mediaType)),
      now, moderation.status === "approved", conversation.matchStart,
    );

    await noteWritten(this.db, conversation, senderId, input.starterId, now).catch((error) =>
      logger.warn({ error }, "Could not note a chat starter"));

    const created = await this.messagesCollection.findOne({
      _id: result.insertedId,
    });

    if (!created) {
      throw new ValidationError("Unable to create message");
    }

    const item = await this.messageToListItem(created);
    liveMatchEvents.publishMessage(item);
    const what = mediaIds.length ? describeMedia(media.map((entry) => entry.mediaType)) : "Message";
    this.notifyOthers(conversation, senderId, own?.displayName, `Sent you a ${what.toLowerCase()}`);
    return item;
  }

  /** Suggestions for the first message of a chat. */
  async starters(userId: ObjectId, conversationId: ObjectId): Promise<Starter[]> {
    return startersFor(this.db, userId, await this.requireOpenChat(userId, conversationId));
  }

  /** Puts an emoji on a message, or takes it off again with null. */
  async react(
    userId: ObjectId,
    conversationId: ObjectId,
    messageId: ObjectId,
    emoji: Reaction | null,
  ): Promise<MessageListItem> {
    const conversation = await this.requireOpenChat(userId, conversationId);
    await new SafetyService(this.db).assertCanMessage(userId);
    const message = await this.getMessage(conversation, messageId);
    const field = `reactions.${userId.toString()}`;
    const updated = await this.messagesCollection.findOneAndUpdate(
      { _id: messageId, deletedAt: { $exists: false } },
      emoji
        ? { $set: { [field]: emoji, updatedAt: new Date() } }
        : { $unset: { [field]: "" }, $set: { updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!updated) throw new NotFoundError("Message");
    const item = await this.messageToListItem(updated);
    liveMatchEvents.publishMessageUpdate(item);

    // Once per message: changing the emoji is no news.
    if (emoji && !message.reactions?.[userId.toString()] && !message.senderId.equals(userId)) {
      const own = await this.profilesCollection.findOne({ userId });
      this.notifyOthers(conversation, userId, own?.displayName, `Reacted ${emoji} to your message`);
    }
    return item;
  }

  /** Takes back a message for both people. */
  async unsend(
    userId: ObjectId,
    conversationId: ObjectId,
    messageId: ObjectId,
  ): Promise<MessageListItem> {
    const conversation = await this.getConversationForParticipant(conversationId, userId);
    const message = await this.getMessage(conversation, messageId);
    if (!message.senderId.equals(userId)) {
      throw new AuthorizationError("You can only unsend your own messages");
    }
    const now = new Date();
    const updated = await this.messagesCollection.findOneAndUpdate(
      { _id: messageId },
      { $set: { deletedAt: now, updatedAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) throw new NotFoundError("Message");
    await this.conversationsCollection.updateOne(
      { _id: conversation._id, lastMessageId: messageId },
      { $set: { lastMessagePreview: UNSENT } },
    );
    const item = await this.messageToListItem(updated);
    liveMatchEvents.publishMessageUpdate(item);
    return item;
  }

  async markRead(userId: ObjectId, conversationId: ObjectId): Promise<void> {
    const conversation = await this.getConversationForParticipant(conversationId, userId);
    await this.markConversationRead(conversation, userId);
  }

  async showTyping(userId: ObjectId, conversationId: ObjectId, typing: boolean): Promise<void> {
    const conversation = await this.requireOpenChat(userId, conversationId);
    liveMatchEvents.publishChat("typing", othersIn(conversation, userId), {
      conversationId: conversation._id.toString(),
      userId: userId.toString(),
      typing,
    });
  }

  private notifyOthers(
    conversation: Conversation,
    from: ObjectId,
    name: string | undefined,
    body: string,
  ): void {
    for (const recipient of othersIn(conversation, from)) {
      new PushService(this.db).notify(recipient, {
        kind: "messages",
        title: name ?? "Delta",
        body,
        // The app finds a chat by its conversation.
        route: `/matches/chat/${conversation._id.toString()}`,
        thread: `chat-${conversation._id.toString()}`,
      });
    }
  }

  /** One that can still be answered, reacted to or unsent. */
  private async getMessage(conversation: Conversation, messageId: ObjectId): Promise<Message> {
    const message = await this.messagesCollection.findOne({
      _id: messageId,
      conversationId: conversation._id,
      deletedAt: { $exists: false },
    });
    if (!message || message.type === "call") throw new NotFoundError("Message");
    return message;
  }

  /** The conversation, when these two may still write to and call each other. */
  async requireOpenChat(userId: ObjectId, conversationId: ObjectId): Promise<Conversation & { matchStart: Date }> {
    const conversation = await this.getConversationForParticipant(conversationId, userId);

    const match = await this.matchesCollection.findOne({
      _id: conversation.matchId,
      status: "active",
      participants: userId,
    });

    if (!match) {
      throw new AuthorizationError("You can only reach active matches");
    }

    const blocked = await new SafetyService(this.db).getBlockedUserIds(userId);
    if (
      conversation.participants.some((participant) =>
        blocked.some((id) => id.equals(participant)),
      )
    ) {
      throw new AuthorizationError("This interaction is blocked");
    }

    return { ...conversation, matchStart: match.matchedAt };
  }

  async rateConnection(userId: ObjectId, conversationId: ObjectId, enjoyed: boolean | null) {
    const chat = await this.requireOpenChat(userId, conversationId);
    const field = `feedback.${userId}`;
    const result = await this.matchesCollection.updateOne(
      { _id: chat.matchId, participants: userId, status: "active", matchedAt: chat.matchStart },
      enjoyed === null ? { $unset: { [field]: "" } } : { $set: { [field]: { enjoyed, at: new Date() } } },
    );
    if (!result.matchedCount) throw new AuthorizationError("Match is no longer active");
  }

  /** Leaves a trace of the call in the chat, so a missed one is not lost. */
  async recordCall(
    conversation: Conversation,
    callerId: ObjectId,
    sessionId: string,
  ): Promise<void> {
    const recipientIds = conversation.participants.filter((id) => !id.equals(callerId));
    const now = new Date();
    const text = "Video call";
    const { insertedId } = await this.messagesCollection.insertOne({
      conversationId: conversation._id,
      matchId: conversation.matchId,
      senderId: callerId,
      recipientIds,
      type: "call",
      text,
      mediaIds: [],
      callSessionId: sessionId,
      moderationStatus: "approved",
      deliveryStatus: "sent",
      readBy: [callerId],
      createdAt: now,
      updatedAt: now,
    } as Omit<Message, "_id"> as Message);
    await this.updateConversation(
      conversation,
      insertedId,
      callerId,
      recipientIds,
      text,
      now,
    );
    // Calling back is an answer too, though not a message to learn from.
    await noteTurn(this.db, conversation._id, callerId, now);
  }

  private async getCall(sessionId: string): Promise<MessageListItem["call"]> {
    const session = await this.db
      .collection<LiveSession>(COLLECTIONS.LIVE_SESSIONS)
      .findOne({ sessionId });
    const outcome: CallOutcome = session?.startedAt
      ? session.status === "active"
        ? "active"
        : "ended"
      : session &&
          ["created", "waiting"].includes(session.status) &&
          Date.now() - session.createdAt.getTime() < RING_MS
        ? "ringing"
        : "missed";
    return { outcome, durationSeconds: session?.durationSeconds };
  }

  private async getConversationForParticipant(
    conversationId: ObjectId,
    userId: ObjectId,
  ): Promise<Conversation> {
    const conversation = await this.conversationsCollection.findOne({
      _id: conversationId,
    });

    if (!conversation) {
      throw new NotFoundError("Conversation");
    }

    if (!conversation.participants.some((participant) => participant.equals(userId))) {
      throw new AuthorizationError("You can only access your conversations");
    }

    if (conversation.status !== "active") {
      throw new AuthorizationError("Conversation is not active");
    }

    return conversation;
  }

  private async validateMessageMedia(
    senderId: ObjectId,
    mediaIds: ObjectId[],
  ): Promise<Media[]> {
    if (mediaIds.length === 0) {
      return [];
    }

    const media = await this.mediaCollection
      .find({ _id: { $in: mediaIds } })
      .toArray();

    if (media.length !== mediaIds.length) {
      throw new NotFoundError("Media");
    }

    for (const item of media) {
      if (!item.userId.equals(senderId)) {
        throw new AuthorizationError("You can only send media you uploaded");
      }

      if (!isChatMedia(item.mediaType)) {
        throw new ValidationError("Only chat media can be sent in messages");
      }

      if (BLOCKED_MEDIA.includes(item.moderationStatus)) {
        throw new ValidationError("This media cannot be sent");
      }
    }

    return media;
  }

  private async updateConversationAfterMessage(
    conversation: Conversation,
    messageId: ObjectId,
    senderId: ObjectId,
    recipientIds: ObjectId[],
    text: string,
    now: Date, approved: boolean, matchStart: Date,
  ): Promise<void> {
    await this.updateConversation(conversation, messageId, senderId, recipientIds, text, now);
    // Shows which matches talk, so a comment that came with a like does not count.
    await this.matchesCollection.updateOne(
      { _id: conversation.matchId, matchedAt: matchStart, status: "active" },
      {
        $set: { lastMessageAt: now, updatedAt: now },
        $addToSet: { writers: senderId, ...(approved ? { messageAuthors: senderId } : {}) },
        ...(approved && +now - +matchStart < 7 * DAY_MS ? {
          $min: { [`messageTimes.${senderId}_${dayOf(now)}`]: now },
        } : {}),
      },
    );
    await noteTurn(this.db, conversation._id, senderId, now);
  }

  private async updateConversation(
    conversation: Conversation,
    messageId: ObjectId,
    senderId: ObjectId,
    recipientIds: ObjectId[],
    text: string,
    now: Date,
  ): Promise<void> {
    const unreadIncrements = Object.fromEntries(
      recipientIds.map((recipientId) => [
        `unreadCounts.${recipientId.toString()}`,
        1,
      ]),
    );

    await this.conversationsCollection.updateOne(
      { _id: conversation._id },
      {
        $set: {
          lastMessageId: messageId,
          lastMessageAt: now,
          lastMessagePreview: createMessagePreview(text),
          updatedAt: now,
          [`unreadCounts.${senderId.toString()}`]: 0,
        },
        $inc: unreadIncrements,
      },
    );
  }

  private async markConversationRead(conversation: Conversation, userId: ObjectId): Promise<void> {
    const conversationId = conversation._id;
    const [, read] = await Promise.all([
      this.conversationsCollection.updateOne(
        { _id: conversationId },
        {
          $set: {
            [`unreadCounts.${userId.toString()}`]: 0,
            updatedAt: new Date(),
          },
        },
      ),
      this.messagesCollection.updateMany(
        {
          conversationId,
          recipientIds: userId,
          readBy: { $ne: userId },
        },
        {
          $addToSet: { readBy: userId },
          $set: { deliveryStatus: "read", updatedAt: new Date() },
        },
      ),
    ]);
    if (read.matchedCount) {
      liveMatchEvents.publishChat("read", othersIn(conversation, userId), {
        conversationId: conversationId.toString(),
        userId: userId.toString(),
      });
    }
  }

  private async conversationToListItem(
    conversation: Conversation,
    viewerUserId: ObjectId,
  ): Promise<ConversationListItem> {
    const otherUserId = conversation.participants.find(
      (participant) => !participant.equals(viewerUserId),
    );
    const otherUser = otherUserId
      ? await this.getConversationProfileSummary(otherUserId)
      : null;

    return {
      id: conversation._id.toString(),
      matchId: conversation.matchId.toString(),
      participants: conversation.participants.map((id) => id.toString()),
      status: conversation.status,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: conversation.lastMessagePreview,
      unreadCount: conversation.unreadCounts[viewerUserId.toString()] || 0,
      otherUser,
    };
  }

  private async messageToListItem(message: Message): Promise<MessageListItem> {
    const deleted = Boolean(message.deletedAt);
    const media = message.mediaIds.length && !deleted
      ? await this.mediaCollection
          .find({ _id: { $in: message.mediaIds } })
          .toArray()
      : [];
    const aboutPhoto = message.aboutPhotoId && !deleted
      ? await this.mediaCollection.findOne({ _id: message.aboutPhotoId, moderationStatus: "approved" })
      : null;
    const mediaById = new Map(media.map((item) => [item._id.toString(), item]));
    const fallback = deleted
      ? UNSENT
      : message.text || !message.mediaIds.length
        ? undefined
        : `${describeMedia(media.map((item) => item.mediaType))}. Update the app to open it.`;

    return {
      id: message._id.toString(),
      conversationId: message.conversationId.toString(),
      senderId: message.senderId.toString(),
      recipientIds: message.recipientIds.map((id) => id.toString()),
      type: message.type,
      text: fallback ?? message.text,
      ...(fallback ? { textIsFallback: true } : {}),
      ...(deleted ? { deleted } : {}),
      ...(message.replyToId && !deleted ? { replyTo: await this.getQuote(message.replyToId) } : {}),
      ...(aboutPhoto ? { aboutPhoto: { id: aboutPhoto._id.toString(), url: aboutPhoto.url } } : {}),
      reactions: deleted
        ? []
        : Object.entries(message.reactions ?? {}).map(([userId, emoji]) => ({ userId, emoji })),
      media: message.mediaIds
        .map((id) => mediaById.get(id.toString()))
        .filter((item): item is Media => Boolean(item))
        .map((item) => ({
          id: item._id.toString(),
          ...(BLOCKED_MEDIA.includes(item.moderationStatus)
            ? { url: "", thumbnailUrl: "" }
            : linksTo(item)),
          mediaType: item.mediaType,
          mimeType: item.mimeType,
          width: item.width,
          height: item.height,
          duration: item.duration,
        })),
      ...(message.callSessionId ? { call: await this.getCall(message.callSessionId) } : {}),
      metadata: message.metadata,
      moderationStatus: message.moderationStatus,
      deliveryStatus: message.deliveryStatus,
      readBy: message.readBy.map((id) => id.toString()),
      createdAt: message.createdAt,
    };
  }

  /** What an answer shows of the message it is about. Nothing once that was unsent. */
  private async getQuote(messageId: ObjectId): Promise<MessageListItem["replyTo"]> {
    const message = await this.messagesCollection.findOne({
      _id: messageId,
      deletedAt: { $exists: false },
    });
    if (!message) return undefined;
    const media = message.mediaIds[0]
      ? await this.mediaCollection.findOne({ _id: message.mediaIds[0] })
      : null;
    return {
      id: message._id.toString(),
      senderId: message.senderId.toString(),
      type: message.type,
      text: message.text && createMessagePreview(message.text),
      mediaType: media?.mediaType,
    };
  }

  async getConversationProfileSummary(userId: ObjectId) {
    const profile = await this.profilesCollection.findOne({ userId });

    if (!profile) {
      return null;
    }

    const photo = await this.mediaCollection.findOne(
      {
        userId,
        mediaType: "profile_image",
        moderationStatus: "approved",
      },
      { sort: { createdAt: 1 } },
    );

    return {
      userId: userId.toString(),
      displayName: profile.displayName,
      age: profile.age,
      city: profile.city,
      country: profile.country,
      photoUrl: photo?.url,
    };
  }
}

function getMessageType(text: string | undefined, mediaIds: ObjectId[]): MessageType {
  if (text && mediaIds.length > 0) {
    return "mixed";
  }
  return mediaIds.length > 0 ? "media" : "text";
}

function createMessagePreview(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function describeMedia(types: string[]): string {
  if (types.includes("chat_audio")) return "Voice message";
  return types.includes("chat_video") ? "Video" : "Photo";
}

const othersIn = (conversation: Conversation, userId: ObjectId) =>
  conversation.participants.filter((participant) => !participant.equals(userId));

/**
 * Deletes unsent messages for good, with what was attached. Chats that were
 * reported keep theirs, as they do when an account is closed.
 */
export async function purgeUnsent(
  db: Db,
  now = new Date(),
  removeFile: (fileId: string) => Promise<unknown> = deleteFile,
): Promise<number> {
  const messages = db.collection<Message>(COLLECTIONS.MESSAGES);
  const media = db.collection<Media>(COLLECTIONS.MEDIA);
  const old = await messages
    .find({ deletedAt: { $lt: new Date(now.getTime() - KEEP_UNSENT_MS) } })
    .toArray();
  if (!old.length) return 0;
  const reports = await db
    .collection(COLLECTIONS.REPORTS)
    .find({ "context.conversationId": { $in: old.map((message) => message.conversationId) } })
    .toArray();
  const reported = new Set(reports.map((report) => String(report.context?.conversationId)));
  let purged = 0;
  for (const message of old) {
    if (reported.has(message.conversationId.toString())) continue;
    for (const item of await media.find({ _id: { $in: message.mediaIds } }).toArray()) {
      // Stops here if that fails, so that the record of the file stays for the next try.
      await removeFile(item.fileId);
      await media.deleteOne({ _id: item._id });
    }
    await messages.deleteOne({ _id: message._id });
    purged += 1;
  }
  return purged;
}

export function startUnsentPurge(db: Db): () => void {
  return runEvery(db, "unsent-messages", DAY_MS / 4, () => purgeUnsent(db));
}

export function moderateMessageText(text?: string): {
  status: ModerationStatus;
  reasons?: string[];
} {
  if (!text) {
    return { status: "approved" };
  }

  const reasons = FLAGGED_TEXT_PATTERNS.filter((pattern) =>
    pattern.test(text),
  ).map((pattern) => pattern.source);

  return reasons.length > 0
    ? { status: "flagged", reasons }
    : { status: "approved" };
}

// Made with Bob
