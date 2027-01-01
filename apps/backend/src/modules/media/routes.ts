import type { Blob as BufferBlob } from "node:buffer";
import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { logger } from "../../config/logger";
import { keepIfReported } from "../../lib/evidence";
import { checkNewPhoto } from "../../lib/scam-risk";
import { AdminService, MODERATOR_ROLES } from "../../lib/admin-service";
import { requireAuth, requireRole } from "../../middleware/auth";
import { userRateLimit } from "../../middleware/rate-limit";
import { RATE_LIMITS } from "../../config/rate-limits";
import {
  NotFoundError,
  ValidationError,
  AuthorizationError,
} from "../../utils/errors";
import { COLLECTIONS } from "../../types/database";
import {
  moderationStatusSchema,
  validateMediaConstraints,
} from "./schemas";
import {
  deleteFile,
  isChatMedia,
  isVoice,
  linksTo,
  openPublic,
  preparePicture,
  storePicture,
  storeVideo,
  videoType,
} from "../../lib/storage";
import { isVerification, VerificationService } from "../../lib/verification-service";
import type { Media } from "../../types/media";
import type { Profile } from "../../types/profile";
import { MEDIA_LIMITS } from "../../types/media";

/**
 * Media management routes
 *
 * Endpoints:
 * - GET /media/files/:name - A photo or profile video, for anyone with its address
 * - POST /media/upload - Upload a photo or video
 * - GET /media/me - List user's media
 * - DELETE /media/:mediaId - Delete media
 * - PATCH /media/:mediaId/status - Update moderation status (admin)
 */

/** Apart from the rest, as pictures load without signing in. */
export const mediaFileRoutes = new Elysia({ prefix: "/media/files" }).get(
  "/:name",
  async ({ params }) => {
    const file = await openPublic(params.name);
    if ("link" in file) {
      return new Response(null, {
        status: 302,
        headers: { Location: file.link, "Cache-Control": "private, max-age=600" },
      });
    }
    return new Response(new Uint8Array(file.picture), {
      headers: {
        "Content-Type": "image/jpeg",
        // A day, so that a deleted photo does not stay in caches for long.
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
  {
    params: t.Object({ name: t.String({ maxLength: 60 }) }),
    detail: { tags: ["Media"], summary: "Get a photo or profile video" },
  },
);

export const mediaRoutes = new Elysia({ prefix: "/media" })
  .use(requireAuth)

  // What to do in the verification video
  .post(
    "/verification",
    async (context) => {
      const { user } = context as any;
      return {
        success: true,
        data: await new VerificationService(getDatabase()).start(new ObjectId(user.userId)),
      };
    },
    {
      beforeHandle: userRateLimit(RATE_LIMITS.VERIFICATION),
      detail: {
        tags: ["Media"],
        summary: "Start verification",
        description: "Random instructions for a video, good for one upload within five minutes",
      },
    },
  )

  // Upload a photo or video
  .post(
    "/upload",
    async (context) => {
      const { user, body } = context as any;
      const db = getDatabase();
      const file = body.file as Blob;
      const mediaType = body.mediaType as Media["mediaType"];

      // By what is in the file, not by what the sender calls it.
      const bytes = file as unknown as BufferBlob;
      const isAudio = mediaType === "chat_audio";
      if (isAudio && file.size <= MEDIA_LIMITS.CHAT_AUDIO_MAX_SIZE && !isVoice(new Uint8Array(await bytes.arrayBuffer()))) {
        throw new ValidationError("This recording could not be opened");
      }
      const film = isAudio
        ? "audio/mp4"
        : videoType(new Uint8Array(await bytes.slice(0, 12).arrayBuffer()));
      const check = (more: { width?: number; height?: number } = {}) => {
        const result = validateMediaConstraints({
          mediaType,
          mimeType: film ?? file.type.split(";")[0]!,
          size: file.size,
          duration: body.duration,
          ...more,
        });
        if (!result.valid) throw new ValidationError(result.error!);
      };
      if (!film && file.type.startsWith("video/")) {
        throw new ValidationError("This video could not be opened");
      }
      check();

      // One picture proves little: it can be a photo of a photo.
      if (mediaType === "verification_selfie") {
        throw new ValidationError("Update Delta to verify your profile with a short video");
      }
      // Before the challenge is used up, so that a bad file can be replaced.
      const picture = film ? undefined : await preparePicture(Buffer.from(await file.arrayBuffer()));
      if (picture) check(picture);

      const isProof = mediaType === "verification_video";
      const verification = new VerificationService(db);
      const steps = isProof
        ? await verification.claim(new ObjectId(user.userId), body.challengeId)
        : undefined;

      // Check media count limits for profile media
      if (
        mediaType === "profile_image" ||
        mediaType === "profile_video"
      ) {
        const profile = await db
          .collection<Profile>(COLLECTIONS.PROFILES)
          .findOne({ userId: new ObjectId(user.userId) });

        if (!profile) {
          throw new NotFoundError("Profile not found. Create a profile first.");
        }

        // Check photo limit
        if (mediaType === "profile_image") {
          const photoCount = await db
            .collection<Media>(COLLECTIONS.MEDIA)
            .countDocuments({
              userId: new ObjectId(user.userId),
              mediaType: "profile_image",
            });

          if (photoCount >= MEDIA_LIMITS.PROFILE_IMAGE_MAX_COUNT) {
            throw new ValidationError(
              `Maximum ${MEDIA_LIMITS.PROFILE_IMAGE_MAX_COUNT} profile photos allowed`,
            );
          }
        }

        // Check video limit
        if (mediaType === "profile_video") {
          const videoCount = await db
            .collection<Media>(COLLECTIONS.MEDIA)
            .countDocuments({
              userId: new ObjectId(user.userId),
              mediaType: "profile_video",
            });

          if (videoCount >= MEDIA_LIMITS.PROFILE_VIDEO_MAX_COUNT) {
            throw new ValidationError(
              `Maximum ${MEDIA_LIMITS.PROFILE_VIDEO_MAX_COUNT} profile videos allowed`,
            );
          }
        }
      }

      const stored = film
        ? await storeVideo(mediaType, file, film)
        : await storePicture(mediaType, picture!);

      // Create media document
      const now = new Date();
      const media: Omit<Media, "_id"> = {
        userId: new ObjectId(user.userId),
        ...stored,
        mediaType,
        ...(picture ? { width: picture.width, height: picture.height } : {}),
        ...(body.duration ? { duration: body.duration } : {}),
        ...(steps ? { steps } : {}),
        // Private, so nobody reviews it unless the chat is reported.
        moderationStatus: isChatMedia(mediaType) ? "approved" : "pending",
        createdAt: now,
        updatedAt: now,
      };

      const result = await db
        .collection<Media>(COLLECTIONS.MEDIA)
        .insertOne(media as any)
        .catch(async (error) => {
          await deleteFile(stored.fileId).catch(() => undefined);
          throw error;
        });

      if (mediaType === "profile_image") {
        void checkNewPhoto(db, { ...media, _id: result.insertedId }).catch((error) =>
          logger.warn({ error }, "Could not compare a new photo"),
        );
      }
      if (isProof) await verification.submitted(new ObjectId(user.userId));

      // If profile media, add to profile
      if (
        mediaType === "profile_image" ||
        mediaType === "profile_video"
      ) {
        const field =
          mediaType === "profile_image" ? "photos" : "videos";
        await db.collection<Profile>(COLLECTIONS.PROFILES).updateOne(
          { userId: new ObjectId(user.userId) },
          {
            $push: { [field]: result.insertedId },
            $set: { updatedAt: now },
          },
        );
      }

      logger.info(
        {
          userId: user.userId,
          mediaId: result.insertedId.toString(),
          mediaType: mediaType,
        },
        "Media upload completed",
      );

      return {
        success: true,
        message: "Media uploaded successfully",
        data: {
          id: result.insertedId.toString(),
          ...linksTo(media),
          moderationStatus: media.moderationStatus,
        },
      };
    },
    {
      body: t.Object({
        file: t.File(),
        mediaType: t.Union([
          t.Literal("profile_image"),
          t.Literal("profile_video"),
          t.Literal("verification_selfie"),
          t.Literal("verification_video"),
          t.Literal("chat_image"),
          t.Literal("chat_video"),
          t.Literal("chat_audio"),
          t.Literal("report_evidence"),
        ]),
        duration: t.Optional(t.Numeric({ minimum: 0 })),
        challengeId: t.Optional(t.String()),
      }),
      beforeHandle: (context: any) =>
        userRateLimit(
          isChatMedia(context.body.mediaType) ? RATE_LIMITS.CHAT_MEDIA : RATE_LIMITS.MEDIA_UPLOAD,
        )(context),
      detail: {
        tags: ["Media"],
        summary: "Upload a photo, video or voice message",
        description: "Checks the file, makes photos smaller and keeps it",
      },
    },
  )

  // List user's media
  .get(
    "/me",
    async (context) => {
      const { user, query } = context as any;
      const db = getDatabase();

      const mediaType = query.mediaType;
      const filter: any = { userId: new ObjectId(user.userId) };

      if (mediaType) {
        filter.mediaType = mediaType;
      }

      const media = await db
        .collection<Media>(COLLECTIONS.MEDIA)
        .find(filter)
        .sort({ createdAt: -1 })
        .toArray();

      logger.debug(
        { userId: user.userId, count: media.length },
        "User media retrieved",
      );

      return {
        success: true,
        data: media.map((m) => ({
          id: m._id.toString(),
          ...linksTo(m),
          mediaType: m.mediaType,
          mimeType: m.mimeType,
          size: m.size,
          width: m.width,
          height: m.height,
          duration: m.duration,
          moderationStatus: m.moderationStatus,
          createdAt: m.createdAt,
        })),
      };
    },
    {
      query: t.Object({
        mediaType: t.Optional(t.String()),
      }),
      detail: {
        tags: ["Media"],
        summary: "List user's media",
        description: "Retrieve all media uploaded by the authenticated user",
      },
    },
  )

  // Delete media
  .delete(
    "/:mediaId",
    async (context) => {
      const { user, params } = context as any;
      const db = getDatabase();

      if (!ObjectId.isValid(params.mediaId)) {
        throw new ValidationError("Invalid media ID");
      }

      const media = await db.collection<Media>(COLLECTIONS.MEDIA).findOne({
        _id: new ObjectId(params.mediaId),
      });

      if (!media) {
        throw new NotFoundError("Media not found");
      }

      // Check ownership
      if (media.userId.toString() !== user.userId) {
        throw new AuthorizationError("You can only delete your own media");
      }

      // Delete the file, unless a report needs it. Either way it is gone for members.
      const kept = await keepIfReported(db, media);
      if (!kept) try {
        await deleteFile(media.fileId);
      } catch (error) {
        logger.error(
          { error, fileId: media.fileId },
          "Failed to delete the file",
        );
        // Continue with database deletion even if that fails
      }

      // Remove from profile if profile media
      if (
        media.mediaType === "profile_image" ||
        media.mediaType === "profile_video"
      ) {
        const field = media.mediaType === "profile_image" ? "photos" : "videos";
        await db.collection<Profile>(COLLECTIONS.PROFILES).updateOne(
          { userId: new ObjectId(user.userId) },
          {
            $pull: { [field]: media._id },
            $set: { updatedAt: new Date() },
          },
        );
      }

      // Delete from database
      await db
        .collection<Media>(COLLECTIONS.MEDIA)
        .deleteOne({ _id: new ObjectId(params.mediaId) });

      const verification = new VerificationService(db);
      if (isVerification(media.mediaType)) await verification.withdrawn(media.userId);
      else if (media.mediaType === "profile_image") await verification.photoRemoved(media.userId);

      logger.info(
        { userId: user.userId, mediaId: params.mediaId },
        "Media deleted",
      );

      return {
        success: true,
        message: "Media deleted successfully",
      };
    },
    {
      params: t.Object({
        mediaId: t.String(),
      }),
      detail: {
        tags: ["Media"],
        summary: "Delete media",
        description: "Delete a media file",
      },
    },
  )

  // Update moderation status (moderators only)
  .use(requireRole(...MODERATOR_ROLES))
  .patch(
    "/:mediaId/status",
    async (context) => {
      const { user, params, body } = context as any;
      const db = getDatabase();

      if (!ObjectId.isValid(params.mediaId)) {
        throw new ValidationError("Invalid media ID");
      }

      const validatedData = moderationStatusSchema.parse(body);

      const result = await new AdminService(db).moderateMedia({
        actorId: new ObjectId(user.userId),
        mediaId: new ObjectId(params.mediaId),
        status: validatedData.status,
        notes: validatedData.notes,
        deleteFile,
      });

      logger.info(
        {
          moderatorId: user.userId,
          mediaId: params.mediaId,
          status: validatedData.status,
        },
        "Media moderation status updated",
      );

      return {
        success: true,
        message: "Moderation status updated successfully",
        data: {
          id: result._id.toString(),
          moderationStatus: result.moderationStatus,
          moderatedAt: result.moderatedAt,
        },
      };
    },
    {
      params: t.Object({
        mediaId: t.String(),
      }),
      body: t.Object({
        status: t.Union([
          t.Literal("pending"),
          t.Literal("approved"),
          t.Literal("rejected"),
          t.Literal("flagged"),
          t.Literal("under_review"),
        ]),
        notes: t.Optional(t.String({ maxLength: 500 })),
      }),
      detail: {
        tags: ["Media"],
        summary: "Update moderation status",
        description:
          "Update the moderation status of a media file (admin only)",
      },
    },
  );

// Made with Bob
