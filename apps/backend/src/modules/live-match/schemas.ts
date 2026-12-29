import { z } from "zod";

export const liveMatchSearchSchema = z.object({
  agreedCost: z.number().int().min(0).max(10).optional(),
  mode: z.enum(["interests", "random"]).default("interests"),
  scope: z.enum(["country", "worldwide"]).optional(),
  interests: z.array(z.string().trim().min(1).max(50)).max(10).default([]),
  idempotencyKey: z.string().min(8).max(128),
});

export const liveMatchCancelSchema = z.object({
  ticketId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128),
});

export const liveKitTokenSchema = z.object({
  sessionId: z.string().min(1),
});

export type LiveMatchSearchRequest = z.infer<typeof liveMatchSearchSchema>;
export type LiveMatchCancelRequest = z.infer<typeof liveMatchCancelSchema>;

// Made with Bob
