/**
 * Matching Validation Schemas
 * Zod schemas for likes and matches endpoints
 */

import { z } from "zod";
import { ObjectId } from "mongodb";
import { objectIdSchema } from "../../schemas/common";

/** The app counts down to the same number. */
export const MAX_COMMENT = 150;

export const createLikeSchema = z.object({
  targetUserId: objectIdSchema,
  agreedCost: z.literal(3).optional(),
  type: z.enum(["like", "super_like"]).optional().default("like"),
  comment: z.object({
    photoId: objectIdSchema,
    // Counted as people see them: some emoji are many characters long.
    text: z.string().trim().min(1).max(2000).refine(
      (text) => [...new Intl.Segmenter().segment(text)].length <= MAX_COMMENT,
      { message: `A comment can have up to ${MAX_COMMENT} characters` },
    ),
  }).optional(),
});

export const matchesQuerySchema = z.object({
  limit: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val, 10) : 20))
    .pipe(z.number().int().min(1).max(50)),
  cursor: z
    .string()
    .optional()
    .refine((val) => !val || ObjectId.isValid(val), {
      message: "Invalid cursor",
    }),
});

export type CreateLikeRequest = z.infer<typeof createLikeSchema>;
export type MatchesQuery = z.infer<typeof matchesQuerySchema>;

// Made with Bob
