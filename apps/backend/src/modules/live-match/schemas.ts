import { z } from "zod";

export const liveMatchSearchSchema = z.object({
  mode: z.enum(["interests", "random"]).default("interests"),
  region: z.string().min(2).max(64),
  intent: z.enum(["serious", "casual", "friendship", "networking"]),
  interests: z.array(z.string().min(1).max(50)).max(10).default([]),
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
