import { z } from "zod";

export const adminRoleSchema = z.enum([
  "super_admin",
  "admin",
  "trust_safety_manager",
  "moderator",
  "support",
  "finance",
  "analyst",
]);

export const adminUsersQuerySchema = z.object({
  q: z.string().max(200).optional(),
  status: z.string().optional(),
  limit: z
    .string()
    .optional()
    .transform((value) => (value ? parseInt(value, 10) : 50))
    .pipe(z.number().int().min(1).max(100)),
});

export const adminReportsQuerySchema = z.object({
  status: z.string().optional(),
  severity: z.string().optional(),
  limit: z
    .string()
    .optional()
    .transform((value) => (value ? parseInt(value, 10) : 50))
    .pipe(z.number().int().min(1).max(100)),
});

export const adminSessionsQuerySchema = z.object({
  status: z.string().optional(),
  limit: z
    .string()
    .optional()
    .transform((value) => (value ? parseInt(value, 10) : 50))
    .pipe(z.number().int().min(1).max(100)),
});

export const adminUserActionSchema = z.object({
  status: z.enum(["active", "suspended", "banned"]).optional(),
  verificationStatus: z.enum(["none", "pending", "verified", "rejected"]).optional(),
  reason: z.string().min(3).max(500),
});

export const adminListQuerySchema = adminUsersQuerySchema.pick({ limit: true });

export const scamDecisionSchema = z.object({
  isScam: z.boolean(),
  reason: z.string().trim().min(3).max(500),
});

export const callCheckDecisionSchema = z.object({
  nudity: z.boolean(),
  reason: z.string().trim().min(3).max(400),
});

export const adminReportActionSchema = z.object({
  action: z.enum(["assign", "escalate", "resolve", "dismiss", "suspend_user", "sent_to_ncmec"]),
  reason: z.string().min(3).max(500),
  /** What NCMEC gave it */
  number: z.string().trim().regex(/^\d{4,20}$/, "Enter the number of the CyberTipline report, digits only").optional(),
}).refine(({ action, number }) => action !== "sent_to_ncmec" || number, "Enter the number of the CyberTipline report");

export const adminMessageSchema = z.object({ body: z.string().trim().min(3).max(2000) });

export const appealDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  answer: z.string().trim().min(3).max(2000),
});

export const updateAdminAccountSchema = z
  .object({
    role: adminRoleSchema.optional(),
    status: z.enum(["active", "suspended"]).optional(),
    reason: z.string().min(3).max(500),
  })
  .refine((body) => body.role || body.status, "Nothing to change");

export const createAdminAccountSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(100).optional(),
  role: adminRoleSchema.default("admin"),
  reason: z.string().min(3).max(500),
});

// Made with Bob
