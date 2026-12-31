import { Elysia, t } from "elysia";
import { getDatabase } from "../../config/database";
import { RATE_LIMITS } from "../../config/rate-limits";
import { requireRealEmail } from "../../lib/email-guard";
import { endpointRateLimit } from "../../middleware/rate-limit";
import { COLLECTIONS } from "../../types/database";
import { ValidationError } from "../../utils/errors";

export const waitlistRoutes = new Elysia({ prefix: "/waitlist" }).post(
  "/",
  async ({ body }) => {
    const email = body.email.trim().toLowerCase();
    if (!email.includes("@")) {
      throw new ValidationError("A valid email is required");
    }

    const db = getDatabase();
    const collection = db.collection(COLLECTIONS.WAITLIST);
    const now = new Date();
    const existing = await collection.findOne({ email });
    if (existing) {
      return {
        success: true,
        message: "You are already on the waitlist",
        data: { email, createdAt: existing.createdAt },
      };
    }

    await requireRealEmail(email);
    try {
      await collection.insertOne({
        email,
        name: body.name?.trim() || undefined,
        region: body.region?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      });
    } catch (error: unknown) {
      if (typeof error === "object" && error && "code" in error && error.code === 11000) {
        return {
          success: true,
          message: "You are already on the waitlist",
          data: { email },
        };
      }
      throw error;
    }

    return {
      success: true,
      message: "Added to the waitlist",
      data: { email, createdAt: now },
    };
  },
  {
    beforeHandle: endpointRateLimit("waitlist", RATE_LIMITS.AUTH),
    body: t.Object({
      email: t.String(),
      name: t.Optional(t.String()),
      region: t.Optional(t.String()),
    }),
    detail: {
      tags: ["Health"],
      summary: "Join waitlist",
      description: "Store a marketing waitlist signup. Idempotent on email.",
    },
  },
);
