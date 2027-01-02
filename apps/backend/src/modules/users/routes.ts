import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { logger } from "../../config/logger";
import { RATE_LIMITS } from "../../config/rate-limits";
import { userRateLimit } from "../../middleware/rate-limit";
import { requireAuth } from "../../middleware/auth";
import { ConflictError, ExternalServiceError, NotFoundError } from "../../utils/errors";
import {
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
} from "../../lib/password";
import { resendConfirmation, revokeAllUserSessions } from "../../lib/auth-service";
import { PushService } from "../../lib/push-service";
import { AccountService } from "../../lib/account-service";
import { CallPlanService } from "../../lib/call-plans";
import { LiveMatchService } from "../../lib/live-match-service";
import { sendEmailChangeEmail } from "../../lib/email";
import { deleteFile } from "../../lib/storage";
import { DEFAULT_PREFERENCES } from "../../types/preferences";
import { updatePreferencesSchema } from "./schemas";
import { COLLECTIONS } from "../../types/database";

/**
 * User management routes
 *
 * Endpoints:
 * - GET /me - Get current user profile
 * - PATCH /me - Update current user
 * - DELETE /me - Delete current user account
 * - PATCH /me/password - Change password
 * - PATCH /me/email - Change email (requires verification)
 * - GET /me/preferences - Get user preferences
 * - PATCH /me/preferences - Update user preferences
 * - GET /me/status - Get account status
 * - GET /me/stats - Get user statistics
 */

export const userRoutes = new Elysia({ prefix: "/users" })
  .use(requireAuth)

  // Get current user profile
  .get(
    "/me",
    async (context) => {
      const { user } = context as any;
      const db = getDatabase();

      const userDoc = await db.collection("users").findOne({
        _id: new ObjectId(user.userId),
      });

      if (!userDoc) {
        throw new NotFoundError("User not found");
      }

      logger.debug({ userId: user.userId }, "User profile retrieved");

      return {
        success: true,
        data: {
          id: userDoc._id.toString(),
          email: userDoc.email,
          name: userDoc.name,
          emailVerified: userDoc.emailVerified || false,
          status: userDoc.status,
          role: userDoc.role || "user",
          createdAt: userDoc.createdAt,
          updatedAt: userDoc.updatedAt,
        },
      };
    },
    {
      detail: {
        tags: ["Users"],
        summary: "Get current user profile",
        description: "Retrieve the authenticated user's profile information",
      },
    },
  )

  // Update current user profile
  .patch(
    "/me",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();

      const updateData: any = {
        updatedAt: new Date(),
      };

      if (body.name !== undefined) {
        updateData.name = body.name;
      }

      const result = await db
        .collection("users")
        .findOneAndUpdate(
          { _id: new ObjectId(user.userId) },
          { $set: updateData },
          { returnDocument: "after" },
        );

      if (!result) {
        throw new NotFoundError("User not found");
      }

      logger.info({ userId: user.userId }, "User profile updated");

      return {
        success: true,
        message: "Profile updated successfully",
        data: {
          id: result._id.toString(),
          email: result.email,
          name: result.name,
          emailVerified: result.emailVerified || false,
          status: result.status,
          role: result.role || "user",
          updatedAt: result.updatedAt,
        },
      };
    },
    {
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
      }),
      detail: {
        tags: ["Users"],
        summary: "Update current user profile",
        description: "Update the authenticated user's profile information",
      },
    },
  )

  // Change password
  .patch(
    "/me/password",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();

      // Get current user
      const userDoc = await db.collection("users").findOne({
        _id: new ObjectId(user.userId),
      });

      if (!userDoc) {
        throw new NotFoundError("User not found");
      }

      // Verify current password
      const isValidPassword = await verifyPassword(
        body.currentPassword,
        userDoc.passwordHash,
      );

      if (!isValidPassword) {
        throw new ConflictError("Current password is incorrect");
      }

      // Validate new password strength
      const validation = validatePasswordStrength(body.newPassword);
      if (!validation.isValid) {
        throw new ConflictError(validation.error || "Invalid password");
      }

      // Hash new password
      const newPasswordHash = await hashPassword(body.newPassword);

      // Update password
      await db.collection("users").updateOne(
        { _id: new ObjectId(user.userId) },
        {
          $set: {
            passwordHash: newPasswordHash,
            updatedAt: new Date(),
          },
        },
      );

      // Revoke all sessions for security (user will need to log in again)
      await revokeAllUserSessions(user.userId);

      logger.info({ userId: user.userId }, "Password changed successfully");

      return {
        success: true,
        message: "Password changed successfully. Please log in again.",
      };
    },
    {
      body: t.Object({
        currentPassword: t.String({ minLength: 1 }),
        newPassword: t.String({ minLength: 8 }),
      }),
      detail: {
        tags: ["Users"],
        summary: "Change password",
        description:
          "Change the authenticated user's password. All sessions will be revoked.",
      },
    },
  )

  // Send the "confirm your email" message again
  .post(
    "/me/email/confirmation",
    async (context) => {
      await resendConfirmation((context as any).user.userId);
      return { success: true, message: "Open the link we sent you to confirm your email." };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.CONFIRM_EMAIL),
      detail: { tags: ["Users"], summary: "Send the confirmation email again" },
    },
  )

  // The phone this app runs on, for push notifications
  .put(
    "/me/devices",
    async (context) => {
      const { user, body } = context as any;
      await new PushService(getDatabase()).registerDevice(
        new ObjectId(user.userId),
        body.token,
        body.platform,
        body.utcOffset,
        { voipToken: body.voipToken, rings: body.rings },
      );
      return { success: true };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.API),
      body: t.Object({
        token: t.String({ minLength: 10, maxLength: 4096 }),
        platform: t.Union([t.Literal("ios"), t.Literal("android")]),
        // Minutes ahead of UTC, so that reminders come at a decent hour
        utcOffset: t.Optional(t.Integer({ minimum: -840, maximum: 840 })),
        // For calls while the app is closed: iPhones send a token, Android says it can
        voipToken: t.Optional(t.String({ pattern: "^[0-9a-f]{32,400}$" })),
        rings: t.Optional(t.Boolean()),
      }),
      detail: { tags: ["Users"], summary: "Get push notifications on this phone" },
    },
  )
  .delete(
    "/me/devices",
    async (context) => {
      const { user, body } = context as any;
      await new PushService(getDatabase()).removeDevice(new ObjectId(user.userId), body.token);
      return { success: true };
    },
    {
      body: t.Object({ token: t.String({ minLength: 10, maxLength: 4096 }) }),
      detail: { tags: ["Users"], summary: "Stop push notifications on this phone" },
    },
  )

  // Request email change (sends verification to new email)
  .patch(
    "/me/email",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();

      // Get current user
      const userDoc = await db.collection("users").findOne({
        _id: new ObjectId(user.userId),
      });

      if (!userDoc) {
        throw new NotFoundError("User not found");
      }

      // Verify password
      const isValidPassword = await verifyPassword(
        body.password,
        userDoc.passwordHash,
      );

      if (!isValidPassword) {
        throw new ConflictError("Password is incorrect");
      }

      const token = await new AccountService(db).requestEmailChange(
        new ObjectId(user.userId),
        body.newEmail,
      );
      if (!(await sendEmailChangeEmail(body.newEmail, token))) {
        throw new ExternalServiceError("Email", "Could not send the email. Try again later.");
      }
      logger.info({ userId: user.userId }, "Email change requested");

      return {
        success: true,
        message: "Open the link we sent to your new address to finish.",
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.EMAIL_CHANGE),
      body: t.Object({
        newEmail: t.String({ format: "email" }),
        password: t.String({ minLength: 1 }),
      }),
      detail: {
        tags: ["Users"],
        summary: "Change email",
        description:
          "Sends a link to the new address. The change happens when it is opened.",
      },
    },
  )

  // Delete user account
  .delete(
    "/me",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();

      // Get user
      const userDoc = await db.collection("users").findOne({
        _id: new ObjectId(user.userId),
      });

      if (!userDoc) {
        throw new NotFoundError("User not found");
      }

      // Verify password
      const isValidPassword = await verifyPassword(
        body.password,
        userDoc.passwordHash,
      );

      if (!isValidPassword) {
        throw new ConflictError("Password is incorrect");
      }

      await revokeAllUserSessions(user.userId);
      await new AccountService(db).erase(new ObjectId(user.userId), deleteFile);

      logger.info({ userId: user.userId }, "User account deleted");

      return {
        success: true,
        message: "Account deleted successfully",
      };
    },
    {
      body: t.Object({
        password: t.String({ minLength: 1 }),
        confirmation: t.Literal("DELETE_MY_ACCOUNT"),
      }),
      detail: {
        tags: ["Users"],
        summary: "Delete account",
        description:
          "Permanently delete the authenticated user's account. Requires password and confirmation.",
      },
    },
  )

  // Get user preferences
  .get(
    "/me/preferences",
    async (context) => {
      const { user } = context as any;
      const db = getDatabase();

      // Try to get existing preferences
      const userDoc = await db
        .collection(COLLECTIONS.USERS)
        .findOne(
          { _id: new ObjectId(user.userId) },
          { projection: { preferences: 1 } },
        );

      // If no preferences exist, return defaults
      if (!userDoc || !userDoc.preferences) {
        logger.debug(
          { userId: user.userId },
          "No preferences found, returning defaults",
        );
        return {
          success: true,
          data: DEFAULT_PREFERENCES,
        };
      }

      logger.debug({ userId: user.userId }, "User preferences retrieved");

      return {
        success: true,
        data: userDoc.preferences,
      };
    },
    {
      detail: {
        tags: ["Users"],
        summary: "Get user preferences",
        description:
          "Retrieve the authenticated user's privacy, notification, and discovery preferences",
      },
    },
  )

  // Update user preferences
  .patch(
    "/me/preferences",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();

      // Validate the request body
      const validatedData = updatePreferencesSchema.parse(body);

      // Get current preferences or use defaults
      const currentUser = await db.collection(COLLECTIONS.USERS).findOne({
        _id: new ObjectId(user.userId),
      });

      if (!currentUser) {
        throw new NotFoundError("User not found");
      }

      const currentPreferences = currentUser.preferences || DEFAULT_PREFERENCES;

      // Merge updates with current preferences
      const updatedPreferences = {
        privacy: {
          ...currentPreferences.privacy,
          ...(validatedData.privacy || {}),
        },
        notifications: {
          ...currentPreferences.notifications,
          ...(validatedData.notifications || {}),
        },
        discovery: {
          ...currentPreferences.discovery,
          ...(validatedData.discovery || {}),
          ageRange:
            validatedData.discovery?.ageRange ||
            currentPreferences.discovery.ageRange,
          intents:
            validatedData.discovery?.intents ||
            currentPreferences.discovery.intents,
        },
      };

      // Update in database
      await db.collection(COLLECTIONS.USERS).updateOne(
        { _id: new ObjectId(user.userId) },
        {
          $set: {
            preferences: updatedPreferences,
            updatedAt: new Date(),
          },
        },
      );

      logger.info({ userId: user.userId }, "User preferences updated");

      return {
        success: true,
        message: "Preferences updated successfully",
        data: updatedPreferences,
      };
    },
    {
      body: t.Object({
        privacy: t.Optional(
          t.Object({
            showOnlineStatus: t.Optional(t.Boolean()),
            showLastSeen: t.Optional(t.Boolean()),
            showDistance: t.Optional(t.Boolean()),
            bestPhotoFirst: t.Optional(t.Boolean()),
            allowProfileViews: t.Optional(t.Boolean()),
            callInvites: t.Optional(t.Boolean()),
            callCheckAgreed: t.Optional(t.Literal(true)),
          }),
        ),
        notifications: t.Optional(
          t.Object({
            matches: t.Optional(t.Boolean()),
            messages: t.Optional(t.Boolean()),
            likes: t.Optional(t.Boolean()),
            liveMatch: t.Optional(t.Boolean()),
            powerHour: t.Optional(t.Boolean()),
            email: t.Optional(t.Boolean()),
            push: t.Optional(t.Boolean()),
          }),
        ),
        discovery: t.Optional(
          t.Object({
            showMe: t.Optional(t.Boolean()),
            ageRange: t.Optional(
              t.Object({
                min: t.Number({ minimum: 18, maximum: 100 }),
                max: t.Number({ minimum: 18, maximum: 100 }),
              }),
            ),
            maxDistance: t.Optional(t.Number({ minimum: 1, maximum: 500 })),
            intents: t.Optional(
              t.Array(
                t.Union([
                  t.Literal("serious"),
                  t.Literal("casual"),
                  t.Literal("friendship"),
                  t.Literal("networking"),
                ]),
              ),
            ),
          }),
        ),
      }),
      detail: {
        tags: ["Users"],
        summary: "Update user preferences",
        description:
          "Update the authenticated user's privacy, notification, and discovery preferences",
      },
    },
  )

  // Take a break, until the next sign-in
  .post(
    "/me/pause",
    async (context) => {
      const { user } = context as any;
      const db = getDatabase();
      const userId = new ObjectId(user.userId);
      await new LiveMatchService(db).stopSearching(userId);
      await new CallPlanService(db).leaveAll(userId);
      await new AccountService(db).pause(userId);
      await revokeAllUserSessions(user.userId);
      logger.info({ userId: user.userId }, "Member takes a break");
      return { success: true, message: "Your account is paused until you sign in again" };
    },
    {
      detail: {
        tags: ["Users"],
        summary: "Take a break",
        description: "Hides the profile, stops notifications and signs out everywhere. Signing in ends it.",
      },
    },
  )

  // Get account status
  .get(
    "/me/status",
    async (context) => {
      const { user } = context as any;
      const db = getDatabase();

      const userDoc = await db.collection(COLLECTIONS.USERS).findOne({
        _id: new ObjectId(user.userId),
      });

      if (!userDoc) {
        throw new NotFoundError("User not found");
      }

      // Build status response
      const statusResponse: any = {
        status: userDoc.status || "active",
      };

      // Add restrictions if any
      if (userDoc.restrictions && userDoc.restrictions.length > 0) {
        statusResponse.restrictions = userDoc.restrictions.map((r: any) => ({
          type: r.type,
          reason: r.reason,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
        }));
      }

      // Add warnings if any
      if (userDoc.warnings && userDoc.warnings.length > 0) {
        statusResponse.warnings = userDoc.warnings.map((w: any) => ({
          message: w.message,
          severity: w.severity,
          createdAt: w.createdAt,
        }));
      }

      logger.debug({ userId: user.userId }, "Account status retrieved");

      return {
        success: true,
        data: statusResponse,
      };
    },
    {
      detail: {
        tags: ["Users"],
        summary: "Get account status",
        description:
          "Retrieve the authenticated user's account status, restrictions, and warnings",
      },
    },
  )

  // Get user statistics
  .get(
    "/me/stats",
    async (context) => {
      const { user } = context as any;
      return {
        success: true,
        data: await new AccountService(getDatabase()).getStats(new ObjectId(user.userId)),
      };
    },
    {
      detail: {
        tags: ["Users"],
        summary: "Get user statistics",
        description: "Retrieve statistics for the authenticated user",
      },
    },
  );

// Made with Bob
