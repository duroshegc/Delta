import { z } from "zod";

export const postSchema = z.object({
  title: z.string().trim().min(3, "Write a title").max(120),
  slug: z
    .string()
    .trim()
    .max(80)
    .regex(/^([a-z0-9]+(-[a-z0-9]+)*)?$/, "Use small letters, numbers and single dashes in the address")
    .optional(),
  description: z.string().trim().max(200).default(""),
  body: z.string().trim().max(100_000).default(""),
  status: z.enum(["draft", "published"]),
}).refine(({ status, description, body }) => status === "draft" || (description.length >= 20 && body.length >= 100),
  "To publish, write a summary of at least 20 characters and a text of at least 100");
