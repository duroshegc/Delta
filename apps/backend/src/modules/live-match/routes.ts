/**
 * Live Match and LiveKit Routes
 */

import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { logger } from "../../config/logger";
import { RATE_LIMITS } from "../../config/rate-limits";
import { requireAuth } from "../../middleware/auth";
import { userRateLimit } from "../../middleware/rate-limit";
import { LiveKitService } from "../../lib/livekit-service";
import { LiveMatchService } from "../../lib/live-match-service";
import {
  liveMatchEvents,
  serializeSession as serializeSessionEvent,
  serializeTicket as serializeTicketEvent,
} from "../../lib/live-match-events";
import { verifyAccessToken, verifyDeclineToken } from "../../lib/jwt";
import {
  liveKitTokenSchema,
  liveMatchCancelSchema,
  liveMatchSearchSchema,
} from "./schemas";
import { ValidationError } from "../../utils/errors";

export const liveMatchRoutes = new Elysia({ prefix: "/live-match" })
  .use(requireAuth)
  .get("/allowance", async ({ user }) => ({
    success: true,
    data: await new LiveMatchService(getDatabase()).allowance(new ObjectId(user.userId)),
  }), {
    beforeHandle: userRateLimit(RATE_LIMITS.LIVE_STATUS),
    detail: { tags: ["Live Match"], summary: "Free calls left today, and when Power Hour is" },
  })
  .post(
    "/search",
    async (context) => {
      const { user, body } = context as any;
      const validatedBody = liveMatchSearchSchema.parse(body);
      const service = new LiveMatchService(getDatabase());
      const result = await service.search({
        userId: new ObjectId(user.userId),
        mode: validatedBody.mode,
        agreedCost: validatedBody.agreedCost,
        scope: validatedBody.scope,
        interests: validatedBody.interests,
        idempotencyKey: validatedBody.idempotencyKey,
      });

      logger.info(
        {
          userId: user.userId,
          ticketId: result.ticket._id.toString(),
          matched: Boolean(result.session),
        },
        "Live match search updated",
      );

      return {
        success: true,
        data: serializeLiveMatchResult(result),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({
        // What the app showed. The search is refused if it would cost more.
        agreedCost: t.Optional(t.Integer({ minimum: 0, maximum: 10 })),
        scope: t.Optional(t.Union([t.Literal("country"), t.Literal("worldwide")])),
        // Older clients send both. Validation strips them before matching.
        region: t.Optional(t.String()),
        intent: t.Optional(t.String()),
        interests: t.Optional(t.Array(t.String())),
        mode: t.Optional(t.Union([t.Literal("interests"), t.Literal("random")])),
        idempotencyKey: t.String(),
      }),
      detail: {
        tags: ["Live Match"],
        summary: "Start live match search",
        description:
          "Search by interest (reserves 10 delts) or at random (free calls first, then 3 delts). Free during Power Hour.",
      },
    },
  )
  .post(
    "/cancel",
    async (context) => {
      const { user, body } = context as any;
      const validatedBody = liveMatchCancelSchema.parse(body);

      if (!ObjectId.isValid(validatedBody.ticketId)) {
        throw new ValidationError("Invalid ticket ID");
      }

      const service = new LiveMatchService(getDatabase());
      const ticket = await service.cancel({
        userId: new ObjectId(user.userId),
        ticketId: new ObjectId(validatedBody.ticketId),
        idempotencyKey: validatedBody.idempotencyKey,
      });

      return {
        success: true,
        message: "Live match search cancelled",
        data: serializeTicket(ticket),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({
        ticketId: t.String(),
        idempotencyKey: t.String(),
      }),
      detail: {
        tags: ["Live Match"],
        summary: "Cancel live match search",
        description: "Cancel a search ticket and refund reserved tokens",
      },
    },
  )
  .post(
    "/leave",
    async (context) => {
      const { user, body } = context as any;
      const session = await new LiveMatchService(getDatabase()).leave(
        new ObjectId(user.userId),
        body.sessionId,
      );
      return { success: true, data: serializeSession(session) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({ sessionId: t.String() }),
      detail: {
        tags: ["Live Match"],
        summary: "Leave or turn down a live call",
        description: "Ends the call for both people. Refunds both if it never started.",
      },
    },
  )
  .post(
    "/decision",
    async (context) => {
      const { user, body } = context as any;
      const connection = await new LiveMatchService(getDatabase()).decide(
        new ObjectId(user.userId),
        body.sessionId,
        body.decision,
      );
      return { success: true, data: connection };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({
        sessionId: t.String(),
        decision: t.Union([t.Literal("add"), t.Literal("skip")]),
      }),
      detail: {
        tags: ["Live Match"],
        summary: "Add or skip the other person",
        description: "Two adds make a match, which opens a chat. Skips stay private.",
      },
    },
  )
  .get(
    "/connection/:sessionId",
    async (context) => {
      const { user, params } = context as any;
      const connection = await new LiveMatchService(getDatabase()).getConnection(
        new ObjectId(user.userId),
        params.sessionId,
      );
      return { success: true, data: connection };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_STATUS),
      params: t.Object({ sessionId: t.String() }),
      detail: {
        tags: ["Live Match"],
        summary: "Your choice after a call, and the match if both added",
      },
    },
  )
  .get(
    "/incoming",
    async (context) => {
      const { user, query } = context as any;
      const userId = new ObjectId(user.userId);
      const service = new LiveMatchService(getDatabase());
      const [incoming, { openUntil, surprise }] = await Promise.all([
        service.getIncomingCall(userId),
        service.checkIn(userId, query.ready === "true"),
      ]);
      return {
        success: true,
        data: {
          call: incoming && { ...incoming, session: serializeSession(incoming.session) },
          openUntil,
          surprise,
        },
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_STATUS),
      // Sent while the app is open and its user is not in a call or search.
      query: t.Object({ ready: t.Optional(t.String()) }),
      detail: {
        tags: ["Live Match"],
        summary: "What is ringing now: a call from a match, or a surprise call",
      },
    },
  )
  .post(
    "/availability",
    async (context) => {
      const { user, body } = context as any;
      const openUntil = await new LiveMatchService(getDatabase()).setAvailability(
        new ObjectId(user.userId),
        body.minutes,
      );
      return { success: true, data: { openUntil } };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({
        minutes: t.Union([t.Literal(0), t.Literal(30), t.Literal(60), t.Literal(120)]),
      }),
      detail: {
        tags: ["Live Match"],
        summary: "Be open to surprise calls for a while, or stop with 0",
        description: "Only rings while the app is open. Never sends a push notification.",
      },
    },
  )
  .post(
    "/surprise/answer",
    async (context) => {
      const { user, body } = context as any;
      if (!ObjectId.isValid(body.ticketId)) throw new ValidationError("Invalid ticket ID");
      const session = await new LiveMatchService(getDatabase()).answerSurprise(
        new ObjectId(user.userId),
        new ObjectId(body.ticketId),
      );
      return { success: true, data: serializeSession(session) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({ ticketId: t.String() }),
      detail: { tags: ["Live Match"], summary: "Answer a surprise call. Free" },
    },
  )
  .post(
    "/surprise/decline",
    async (context) => {
      const { user, body } = context as any;
      if (!ObjectId.isValid(body.ticketId)) throw new ValidationError("Invalid ticket ID");
      await new LiveMatchService(getDatabase()).declineSurprise(
        new ObjectId(user.userId),
        new ObjectId(body.ticketId),
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_MATCH),
      body: t.Object({ ticketId: t.String() }),
      detail: {
        tags: ["Live Match"],
        summary: "Not now. The caller is not told",
      },
    },
  )
  .get(
    "/status/:ticketId",
    async (context) => {
      const { user, params } = context as any;

      if (!ObjectId.isValid(params.ticketId)) {
        throw new ValidationError("Invalid ticket ID");
      }

      const service = new LiveMatchService(getDatabase());
      const result = await service.getStatus(
        new ObjectId(user.userId),
        new ObjectId(params.ticketId),
      );

      return {
        success: true,
        data: serializeLiveMatchResult(result),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.LIVE_STATUS),
      params: t.Object({ ticketId: t.String() }),
      detail: {
        tags: ["Live Match"],
        summary: "Get live match status",
        description: "Poll live match ticket/session status",
      },
    },
  );

export const liveKitRoutes = new Elysia({ prefix: "/livekit" })
  // Called by LiveKit, not by a signed-in user, so it must stay above
  // requireAuth. LiveKit signs the exact body, which is why it is read as text.
  .post(
    "/webhook",
    async ({ body, headers }) => {
      const event = await new LiveKitService().verifyWebhook(
        body as string,
        headers.authorization,
      );
      const session = await new LiveMatchService(getDatabase()).handleLiveKitEvent({
        id: event.id,
        event: event.event,
        roomName: event.room?.name,
        identity: event.participant?.identity,
      });

      return { success: true, handled: Boolean(session) };
    },
    {
      parse: "text",
      detail: {
        tags: ["Live Match"],
        summary: "LiveKit webhook",
        description: "Handle signed LiveKit participant events",
      },
    },
  )
  // A phone that rings while Delta is closed is not signed in. The token only
  // turns down that one call.
  .post(
    "/decline",
    async ({ query }) => {
      const { userId, sessionId } = verifyDeclineToken(query.token);
      const service = new LiveMatchService(getDatabase());
      await service.decline(new ObjectId(userId), sessionId);
      return { success: true };
    },
    {
      query: t.Object({ token: t.String() }),
      detail: { tags: ["Live Match"], summary: "Turn down a ringing call from its notification" },
    },
  )
  .use(requireAuth)
  .post(
    "/token",
    async (context) => {
      const { user, body } = context as any;
      const validatedBody = liveKitTokenSchema.parse(body);
      const service = new LiveMatchService(getDatabase());
      const token = await service.createParticipantToken(
        new ObjectId(user.userId),
        validatedBody.sessionId,
      );

      return {
        success: true,
        data: token,
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      body: t.Object({ sessionId: t.String() }),
      detail: {
        tags: ["Live Match"],
        summary: "Create LiveKit participant token",
        description: "Create a LiveKit token for a matched live session",
      },
    },
  );

export const liveMatchWebSocketRoutes = new Elysia()
  .ws("/live-match/events", {
    query: t.Object({
      token: t.String(),
      ticketId: t.Optional(t.String()),
      sessionId: t.Optional(t.String()),
    }),
    open(ws) {
      const query = (ws.data as any).query;
      let userId: string;

      try {
        userId = verifyAccessToken(query.token).userId;
      } catch {
        ws.send({
          type: "error",
          message: "Authentication required",
          timestamp: new Date().toISOString(),
        });
        ws.close();
        return;
      }

      const unsubscribers: Array<() => void> = [];
      const subscriber = (event: any) => ws.send(event);

      unsubscribers.push(
        liveMatchEvents.subscribe(liveMatchEvents.topicForUser(userId), subscriber),
      );

      if (query.ticketId) {
        unsubscribers.push(
          liveMatchEvents.subscribe(
            liveMatchEvents.topicForTicket(query.ticketId),
            subscriber,
          ),
        );
      }

      if (query.sessionId) {
        unsubscribers.push(
          liveMatchEvents.subscribe(
            liveMatchEvents.topicForSession(query.sessionId),
            subscriber,
          ),
        );
      }

      (ws.data as any).liveMatchUnsubscribers = unsubscribers;
      (ws.data as any).liveMatchUserId = userId;
      ws.send({
        type: "connected",
        timestamp: new Date().toISOString(),
      });
    },
    message(ws, message) {
      const data = typeof message === "object" && message ? (message as any) : {};
      const unsubscribers = ((ws.data as any).liveMatchUnsubscribers || []) as Array<
        () => void
      >;
      const subscriber = (event: any) => ws.send(event);

      if (data.type === "subscribe" && data.ticketId) {
        unsubscribers.push(
          liveMatchEvents.subscribe(
            liveMatchEvents.topicForTicket(String(data.ticketId)),
            subscriber,
          ),
        );
      }

      if (data.type === "subscribe" && data.sessionId) {
        unsubscribers.push(
          liveMatchEvents.subscribe(
            liveMatchEvents.topicForSession(String(data.sessionId)),
            subscriber,
          ),
        );
      }

      (ws.data as any).liveMatchUnsubscribers = unsubscribers;
    },
    close(ws) {
      const unsubscribers = ((ws.data as any).liveMatchUnsubscribers || []) as Array<
        () => void
      >;
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    },
    detail: {
      tags: ["Live Match"],
      summary: "Live match event stream",
      description:
        "Authenticated WebSocket stream for live match ticket and session updates",
    },
  });

function serializeLiveMatchResult(result: any) {
  return {
    ticket: serializeTicket(result.ticket),
    session: result.session ? serializeSession(result.session) : undefined,
  };
}

function serializeTicket(ticket: any) {
  return serializeTicketEvent(ticket);
}

function serializeSession(session: any) {
  return serializeSessionEvent(session);
}

// Made with Bob
