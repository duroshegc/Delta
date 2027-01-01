/**
 * Chat Routes
 * Conversation and messaging endpoints for matched users
 */

import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { logger } from "../../config/logger";
import { RATE_LIMITS } from "../../config/rate-limits";
import { requireAuth } from "../../middleware/auth";
import { rateLimit, userRateLimit } from "../../middleware/rate-limit";
import { ChatService } from "../../lib/chat-service";
import { serializeSession } from "../../lib/live-match-events";
import { LiveMatchService } from "../../lib/live-match-service";
import {
  conversationsQuerySchema,
  messagesQuerySchema,
  reactionSchema,
  sendMessageSchema,
} from "./schemas";
import { ValidationError } from "../../utils/errors";

/** The ids in the address, checked. */
function idsIn(params: Record<string, string>) {
  const read = (name: string, label: string) => {
    if (!ObjectId.isValid(params[name]!)) throw new ValidationError(`Invalid ${label} ID`);
    return new ObjectId(params[name]);
  };
  return {
    conversationId: read("conversationId", "conversation"),
    get messageId() {
      return read("messageId", "message");
    },
  };
}

const messageParams = t.Object({ conversationId: t.String(), messageId: t.String() });

export const chatRoutes = new Elysia()
  .use(requireAuth)
  .get(
    "/conversations",
    async (context) => {
      const { user, query } = context as any;
      const validatedQuery = conversationsQuerySchema.parse(query);

      const chatService = new ChatService(getDatabase());
      const conversations = await chatService.listConversations(
        new ObjectId(user.userId),
        validatedQuery.limit,
        validatedQuery.cursor,
      );

      logger.debug(
        { userId: user.userId, count: conversations.conversations.length },
        "Conversations retrieved",
      );

      return {
        success: true,
        data: conversations,
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      query: t.Object({
        limit: t.Optional(t.String()),
        cursor: t.Optional(t.String()),
      }),
      detail: {
        tags: ["Chat"],
        summary: "List conversations",
        description: "List active conversations for the authenticated user",
      },
    },
  )
  .get(
    "/conversations/:conversationId/messages",
    async (context) => {
      const { user, params, query } = context as any;

      if (!ObjectId.isValid(params.conversationId)) {
        throw new ValidationError("Invalid conversation ID");
      }

      const validatedQuery = messagesQuerySchema.parse(query);
      const chatService = new ChatService(getDatabase());
      const messages = await chatService.listMessages(
        new ObjectId(user.userId),
        new ObjectId(params.conversationId),
        validatedQuery.limit,
        validatedQuery.cursor,
      );

      logger.debug(
        {
          userId: user.userId,
          conversationId: params.conversationId,
          count: messages.messages.length,
        },
        "Conversation messages retrieved",
      );

      return {
        success: true,
        data: messages,
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      params: t.Object({
        conversationId: t.String(),
      }),
      query: t.Object({
        limit: t.Optional(t.String()),
        cursor: t.Optional(t.String()),
      }),
      detail: {
        tags: ["Chat"],
        summary: "Get conversation messages",
        description: "Get paginated messages for a conversation",
      },
    },
  )
  .post(
    "/conversations/:conversationId/feedback",
    async (context) => {
      const { user, params, body } = context as any;
      await new ChatService(getDatabase()).rateConnection(
        new ObjectId(user.userId), idsIn(params).conversationId, body.enjoyed,
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      params: t.Object({ conversationId: t.String() }),
      body: t.Object({ enjoyed: t.Union([t.Boolean(), t.Null()]) }),
      detail: { tags: ["Chat"], summary: "Set or clear private matching feedback" },
    },
  )
  .get(
    "/conversations/:conversationId/starters",
    async (context) => {
      const { user, params } = context as any;
      const starters = await new ChatService(getDatabase()).starters(
        new ObjectId(user.userId), idsIn(params).conversationId,
      );
      return { success: true, data: { starters } };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      params: t.Object({ conversationId: t.String() }),
      detail: {
        tags: ["Chat"],
        summary: "Suggest first messages",
        description: "Up to three, for a chat without messages. Send the id along as starterId when one is used.",
      },
    },
  )
  .post(
    "/conversations/:conversationId/messages",
    async (context) => {
      const { user, params, body } = context as any;

      if (!ObjectId.isValid(params.conversationId)) {
        throw new ValidationError("Invalid conversation ID");
      }

      const validatedBody = sendMessageSchema.parse(body);
      const chatService = new ChatService(getDatabase());
      const message = await chatService.sendMessage(
        new ObjectId(user.userId),
        new ObjectId(params.conversationId),
        {
          text: validatedBody.text,
          mediaIds: validatedBody.mediaIds.map((id) => new ObjectId(id)),
          replyToId: validatedBody.replyToId ? new ObjectId(validatedBody.replyToId) : undefined,
          metadata: validatedBody.metadata,
          starterId: validatedBody.starterId,
        },
      );

      logger.info(
        {
          userId: user.userId,
          conversationId: params.conversationId,
          messageId: message.id,
          type: message.type,
        },
        "Message sent",
      );

      return {
        success: true,
        message: "Message sent successfully",
        data: message,
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.MESSAGING),
      params: t.Object({
        conversationId: t.String(),
      }),
      body: t.Object({
        text: t.Optional(t.String()),
        mediaIds: t.Optional(t.Array(t.String())),
        replyToId: t.Optional(t.String()),
        metadata: t.Optional(t.Record(t.String(), t.Unknown())),
        starterId: t.Optional(t.String()),
      }),
      detail: {
        tags: ["Chat"],
        summary: "Send message",
        description:
          "Send a text and/or media message to an active matched conversation",
      },
    },
  )
  .put(
    "/conversations/:conversationId/messages/:messageId/reaction",
    async (context) => {
      const { user, params, body } = context as any;
      const { conversationId, messageId } = idsIn(params);
      const { emoji } = reactionSchema.parse(body);
      const chat = new ChatService(getDatabase());
      return {
        success: true,
        data: await chat.react(new ObjectId(user.userId), conversationId, messageId, emoji),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.CHAT_ACTIONS),
      params: messageParams,
      body: t.Object({ emoji: t.String() }),
      detail: { tags: ["Chat"], summary: "React to a message with an emoji" },
    },
  )
  .delete(
    "/conversations/:conversationId/messages/:messageId/reaction",
    async (context) => {
      const { user, params } = context as any;
      const { conversationId, messageId } = idsIn(params);
      const chat = new ChatService(getDatabase());
      return {
        success: true,
        data: await chat.react(new ObjectId(user.userId), conversationId, messageId, null),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.CHAT_ACTIONS),
      params: messageParams,
      detail: { tags: ["Chat"], summary: "Take back a reaction" },
    },
  )
  .delete(
    "/conversations/:conversationId/messages/:messageId",
    async (context) => {
      const { user, params } = context as any;
      const { conversationId, messageId } = idsIn(params);
      const chat = new ChatService(getDatabase());
      return {
        success: true,
        data: await chat.unsend(new ObjectId(user.userId), conversationId, messageId),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.CHAT_ACTIONS),
      params: messageParams,
      detail: {
        tags: ["Chat"],
        summary: "Unsend a message",
        description: "For both people. Kept for 30 days in case it is reported.",
      },
    },
  )
  .post(
    "/conversations/:conversationId/read",
    async (context) => {
      const { user, params } = context as any;
      const { conversationId } = idsIn(params);
      await new ChatService(getDatabase()).markRead(new ObjectId(user.userId), conversationId);
      return { success: true, data: null };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.CHAT_ACTIONS),
      params: t.Object({ conversationId: t.String() }),
      detail: { tags: ["Chat"], summary: "Mark everything in a conversation as read" },
    },
  )
  .post(
    "/conversations/:conversationId/typing",
    async (context) => {
      const { user, params, body } = context as any;
      const { conversationId } = idsIn(params);
      const chat = new ChatService(getDatabase());
      await chat.showTyping(new ObjectId(user.userId), conversationId, body.typing);
      return { success: true, data: null };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.TYPING),
      params: t.Object({ conversationId: t.String() }),
      body: t.Object({ typing: t.Boolean() }),
      detail: {
        tags: ["Chat"],
        summary: "Say that someone is writing",
        description: "Repeat every few seconds; it stops showing after six",
      },
    },
  )
  .post(
    "/conversations/:conversationId/call",
    async (context) => {
      const { user, params } = context as any;

      if (!ObjectId.isValid(params.conversationId)) {
        throw new ValidationError("Invalid conversation ID");
      }

      const session = await new LiveMatchService(getDatabase()).call(
        new ObjectId(user.userId),
        new ObjectId(params.conversationId),
      );
      logger.info(
        { userId: user.userId, sessionId: session.sessionId },
        "Calling a match",
      );
      return { success: true, data: serializeSession(session) };
    },
    {
      beforeHandle: [
        userRateLimit(RATE_LIMITS.DIRECT_CALL),
        rateLimit({
          config: RATE_LIMITS.CALL_SAME_MATCH,
          keyGenerator: ({ user, params }) => `call:${user.userId}:${params.conversationId}`,
        }),
      ],
      params: t.Object({ conversationId: t.String() }),
      detail: {
        tags: ["Chat"],
        summary: "Video call the other person",
        description:
          "Free. Rings for 45 seconds. Join with /livekit/token; hang up or decline with /live-match/leave.",
      },
    },
  );

// Made with Bob
