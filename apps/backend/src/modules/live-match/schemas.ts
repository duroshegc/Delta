import { z } from "zod";

export const helloSchema = z.object({
  userId: z.string().regex(/^[0-9a-f]{24}$/i, "Invalid user ID"),
  agreedCost: z.number().int().min(0).max(10).optional(),
  idempotencyKey: z.string().min(8).max(128),
});

const planTime = z.string().datetime({ offset: true }).transform((at) => new Date(at));

export const inviteSchema = z.object({
  userId: z.string().regex(/^[0-9a-f]{24}$/i, "Invalid user ID"),
  at: planTime.nullish(),
});

export const planTimeSchema = z.object({ at: planTime });

export const liveMatchCancelSchema = z.object({
  ticketId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128),
});

export const liveKitTokenSchema = z.object({
  sessionId: z.string().min(1),
});

export type HelloRequest = z.infer<typeof helloSchema>;
export type LiveMatchCancelRequest = z.infer<typeof liveMatchCancelSchema>;

// Made with Bob
