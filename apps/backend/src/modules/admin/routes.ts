import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { RATE_LIMITS } from "../../config/rate-limits";
import { requireAuth, requireRole } from "../../middleware/auth";
import { userRateLimit } from "../../middleware/rate-limit";
import { AdminService, MODERATOR_ROLES } from "../../lib/admin-service";
import { sendTeamEmail } from "../../lib/email";
import { InsightsService, getSettings } from "../../lib/insights-service";
import { CallCheckService } from "../../lib/call-checks";
import { ScamRiskService } from "../../lib/scam-risk";
import { MemberCareService } from "../../lib/member-care-service";
import {
  adminListQuerySchema,
  adminMessageSchema,
  adminReportActionSchema,
  adminReportsQuerySchema,
  adminSessionsQuerySchema,
  adminUserActionSchema,
  adminUsersQuerySchema,
  appealDecisionSchema,
  createAdminAccountSchema,
  callCheckDecisionSchema,
  scamDecisionSchema,
  updateAdminAccountSchema,
} from "./schemas";
import { AuthorizationError, ValidationError } from "../../utils/errors";
import { validatePasswordStrength } from "../../lib/password";

export const adminRoutes = new Elysia({ prefix: "/admin" })
  .use(requireAuth)
  .use(requireRole("admin", "super_admin", "trust_safety_manager", "moderator", "support", "finance", "analyst"))
  .get(
    "/users",
    async ({ query }) => {
      const validated = adminUsersQuerySchema.parse(query);
      const admin = new AdminService(getDatabase());
      return { success: true, data: await admin.describeUsers(await admin.listUsers(validated)) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({
        q: t.Optional(t.String()),
        status: t.Optional(t.String()),
        limit: t.Optional(t.String()),
      }),
      detail: { tags: ["Admin"], summary: "List users" },
    },
  )
  .get(
    "/reports",
    async (context) => {
      const { user, query } = context as any;
      const validated = adminReportsQuerySchema.parse(query);
      allow(user, ...MODERATOR_ROLES, "support");
      const admin = new AdminService(getDatabase());
      const reports = await admin.listReports(validated);
      return {
        success: true,
        data: await admin.describeReports(reports, MODERATOR_ROLES.includes(user.role)),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({
        status: t.Optional(t.String()),
        severity: t.Optional(t.String()),
        limit: t.Optional(t.String()),
      }),
      detail: { tags: ["Admin"], summary: "List reports" },
    },
  )
  .get(
    "/sessions",
    async ({ query }) => {
      const validated = adminSessionsQuerySchema.parse(query);
      const admin = new AdminService(getDatabase());
      return {
        success: true,
        data: await admin.describeSessions(await admin.listSessions(validated)),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({
        status: t.Optional(t.String()),
        limit: t.Optional(t.String()),
      }),
      detail: { tags: ["Admin"], summary: "List live sessions" },
    },
  )
  .get(
    "/media",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new AdminService(getDatabase()).listMedia(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List photos and videos to review" },
    },
  )
  .get(
    "/cases",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new AdminService(getDatabase()).listCases(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List moderation cases" },
    },
  )
  .get(
    "/trust-scores",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new AdminService(getDatabase()).listTrustScores(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List trust scores" },
    },
  )
  .get(
    "/scam-risks",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new ScamRiskService(getDatabase()).list(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List people who behave like scammers" },
    },
  )
  .post(
    "/scam-risks/:id",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, ...MODERATOR_ROLES);
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid user ID");
      await new AdminService(getDatabase()).decideScam({
        actorId: new ObjectId(user.userId),
        actorRole: user.role,
        userId: new ObjectId(params.id),
        ...scamDecisionSchema.parse(body),
      });
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ isScam: t.Boolean(), reason: t.String() }),
      detail: { tags: ["Admin"], summary: "Decide whether someone is a scammer" },
    },
  )
  .get(
    "/call-checks",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new CallCheckService(getDatabase()).list(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List calls where a phone may have seen nudity" },
    },
  )
  .post(
    "/call-checks/:id",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, ...MODERATOR_ROLES);
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid camera check ID");
      const reportId = await new CallCheckService(getDatabase()).decide({
        id: new ObjectId(params.id),
        actorId: new ObjectId(user.userId),
        ...callCheckDecisionSchema.parse(body),
      });
      return { success: true, data: { reportId: reportId?.toString() ?? null } };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ nudity: t.Boolean(), reason: t.String() }),
      detail: { tags: ["Admin"], summary: "Decide whether it was nudity. Then it becomes a report" },
    },
  )
  .get(
    "/wallets",
    async (context) => {
      const { user, query } = context as any;
      allow(user, "super_admin", "admin", "finance", "support");
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new AdminService(getDatabase()).listWallets(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List wallets" },
    },
  )
  .get(
    "/audit-logs",
    async (context) => {
      const { user, query } = context as any;
      allow(user, "super_admin", "admin", "trust_safety_manager");
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new AdminService(getDatabase()).listAuditLogs(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List audit logs" },
    },
  )
  .patch(
    "/reports/:id",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, ...MODERATOR_ROLES);
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid report ID");
      const admin = new AdminService(getDatabase());
      const report = await admin.actOnReport({
        actorId: new ObjectId(user.userId),
        actorRole: user.role,
        reportId: new ObjectId(params.id),
        ...adminReportActionSchema.parse(body),
      });
      return { success: true, data: (await admin.describeReports([report], true))[0] };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ action: t.String(), reason: t.String(), number: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "Act on a report" },
    },
  )
  .get(
    "/admins",
    async (context) => {
      allow((context as any).user, "super_admin", "admin");
      const admins = await new AdminService(getDatabase()).listAdmins();
      return { success: true, data: admins.map(serializeAdminAccount) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      detail: { tags: ["Admin"], summary: "List admin accounts" },
    },
  )
  .patch(
    "/admins/:id",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, "super_admin");
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid admin ID");
      const updated = await new AdminService(getDatabase()).updateAdmin({
        actorId: new ObjectId(user.userId),
        adminId: new ObjectId(params.id),
        ...updateAdminAccountSchema.parse(body),
      });
      return { success: true, data: serializeAdminAccount(updated) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({
        role: t.Optional(t.String()),
        status: t.Optional(t.String()),
        reason: t.String(),
      }),
      detail: { tags: ["Admin"], summary: "Change or revoke an admin account" },
    },
  )
  .patch(
    "/users/:id",
    async (context) => {
      const { user, params, body } = context as any;
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid user ID");
      allow(user, ...MODERATOR_ROLES, "support");
      const validated = adminUserActionSchema.parse(body);
      const admin = new AdminService(getDatabase());
      const updated = await admin.updateUser({
        actorId: new ObjectId(user.userId),
        actorRole: user.role,
        targetUserId: new ObjectId(params.id),
        status: validated.status,
        verificationStatus: validated.verificationStatus,
        reason: validated.reason,
      });
      return { success: true, data: (await admin.describeUsers([updated]))[0] };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({
        status: t.Optional(
          t.Union([
            t.Literal("active"),
            t.Literal("suspended"),
            t.Literal("banned"),
          ]),
        ),
        verificationStatus: t.Optional(
          t.Union([
            t.Literal("none"),
            t.Literal("pending"),
            t.Literal("verified"),
            t.Literal("rejected"),
          ]),
        ),
        reason: t.String(),
      }),
      detail: { tags: ["Admin"], summary: "Update user" },
    },
  )
  .post(
    "/admins",
    async (context) => {
      const { user, body } = context as any;
      if (user.role !== "super_admin") {
        throw new AuthorizationError("Only a super admin can create admin accounts");
      }

      const validated = createAdminAccountSchema.parse(body);
      const passwordValidation = validatePasswordStrength(validated.password);
      if (!passwordValidation.isValid) {
        throw new ValidationError(passwordValidation.error || "Invalid password");
      }

      const created = await new AdminService(getDatabase()).createAdminAccount({
        actorId: new ObjectId(user.userId),
        email: validated.email,
        password: validated.password,
        name: validated.name,
        role: validated.role,
        reason: validated.reason,
      });

      return { success: true, data: serializeAdminAccount(created) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      body: t.Object({
        email: t.String({ format: "email" }),
        password: t.String({ minLength: 8, maxLength: 128 }),
        name: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
        role: t.Optional(
          t.Union([
            t.Literal("super_admin"),
            t.Literal("admin"),
            t.Literal("trust_safety_manager"),
            t.Literal("moderator"),
            t.Literal("support"),
            t.Literal("finance"),
            t.Literal("analyst"),
          ]),
        ),
        reason: t.String({ minLength: 3, maxLength: 500 }),
      }),
      detail: { tags: ["Admin"], summary: "Create admin account" },
    },
  )
  .post(
    "/users/:id/notes",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, ...MODERATOR_ROLES, "support");
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid user ID");
      const message = adminMessageSchema.parse(body).body;
      await new MemberCareService(getDatabase()).addNote(
        new ObjectId(user.userId),
        new ObjectId(params.id),
        message,
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ body: t.String() }),
      detail: { tags: ["Admin"], summary: "Write a note only staff can see" },
    },
  )
  .post(
    "/users/:id/warnings",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, ...MODERATOR_ROLES, "support");
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid user ID");
      const message = adminMessageSchema.parse(body).body;
      await new MemberCareService(getDatabase()).warn(
        new ObjectId(user.userId),
        new ObjectId(params.id),
        message,
        (email, text) => sendTeamEmail(email, "A warning about your account", text),
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ body: t.String() }),
      detail: { tags: ["Admin"], summary: "Warn a member by email" },
    },
  )
  .get(
    "/appeals",
    async (context) => {
      const { user, query } = context as any;
      allow(user, ...MODERATOR_ROLES);
      const { limit } = adminListQuerySchema.parse(query);
      return { success: true, data: await new MemberCareService(getDatabase()).listAppeals(limit) };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { tags: ["Admin"], summary: "List appeals" },
    },
  )
  .patch(
    "/appeals/:id",
    async (context) => {
      const { user, params, body } = context as any;
      allow(user, "super_admin", "admin", "trust_safety_manager");
      if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid appeal ID");
      await new MemberCareService(getDatabase()).decideAppeal({
        actorId: new ObjectId(user.userId),
        actorRole: user.role,
        appealId: new ObjectId(params.id),
        ...appealDecisionSchema.parse(body),
        mail: (email, text) => sendTeamEmail(email, "Your appeal", text),
      });
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      params: t.Object({ id: t.String() }),
      body: t.Object({ decision: t.String(), answer: t.String() }),
      detail: { tags: ["Admin"], summary: "Decide an appeal" },
    },
  )
  .get("/settings", () => ({ success: true, data: getSettings() }), {
    beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
    detail: { tags: ["Admin"], summary: "Show the limits and prices in force" },
  })
  .get(
    "/analytics",
    async () => {
      const analytics = await new InsightsService(getDatabase()).getAnalytics();
      return { success: true, data: analytics };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.ADMIN),
      detail: { tags: ["Admin"], summary: "Get dashboard analytics" },
    },
  );

function allow(user: { role?: string }, ...roles: string[]): void {
  if (!roles.includes(user.role ?? "")) {
    throw new AuthorizationError("Your role does not allow this");
  }
}

function serializeAdminAccount(user: any) {
  return {
    id: user._id.toString(),
    name: user.name || user.email.split("@")[0],
    email: user.email,
    role: user.role,
    status: ["active", "verified"].includes(user.status) ? "active" : "revoked",
    mfaEnabled: false,
    lastActiveAt: user.lastActiveAt || user.updatedAt || user.createdAt,
  };
}
