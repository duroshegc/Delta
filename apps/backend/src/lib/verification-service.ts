/**
 * Selfie verification: a moderator compares a selfie with someone's photos.
 * The selfie itself is deleted as soon as that is decided.
 */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import { ConflictError, NotFoundError, ValidationError } from "../utils/errors";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";

type DeleteFile = (fileId: string) => Promise<unknown>;

export class VerificationService {
  constructor(private db: Db) {}

  /** Before an upload counts: who may ask, and with what. */
  async assertCanSubmit(userId: ObjectId): Promise<void> {
    const profile = await this.db
      .collection<Profile>(COLLECTIONS.PROFILES)
      .findOne({ userId });
    if (!profile) throw new NotFoundError("Profile");
    if (profile.verificationStatus === "verified") {
      throw new ConflictError("Your profile is already verified");
    }
    if (profile.verificationStatus === "pending") {
      throw new ConflictError("Your selfie is already being checked");
    }
    const photos = await this.db
      .collection<Media>(COLLECTIONS.MEDIA)
      .countDocuments({ userId, mediaType: "profile_image", moderationStatus: { $ne: "rejected" } });
    if (photos === 0) {
      throw new ValidationError("Add a photo to your profile first, so there is something to compare");
    }
  }

  async submitted(userId: ObjectId): Promise<void> {
    await this.setStatus(userId, "pending");
  }

  /** After a moderator's decision on a selfie. */
  async decided(selfie: Media, approved: boolean, deleteFile: DeleteFile): Promise<void> {
    await this.setStatus(selfie.userId, approved ? "verified" : "rejected");
    try {
      await deleteFile(selfie.fileId);
      await this.db.collection(COLLECTIONS.MEDIA).deleteOne({ _id: selfie._id });
    } catch (error) {
      // Keep the record: it is the only trace of where the file is.
      logger.error({ error, fileId: selfie.fileId }, "Could not delete a verification selfie");
    }
    await new SafetyService(this.db).recalculateTrustScore(selfie.userId);
    new PushService(this.db).notify(selfie.userId, {
      kind: "account",
      title: approved ? "You're verified" : "We couldn't verify you",
      body: approved
        ? "Your profile now has the verified badge."
        : "Try again with a clear selfie in good light.",
      route: "/profile",
    });
  }

  private async setStatus(userId: ObjectId, status: Profile["verificationStatus"]) {
    await this.db
      .collection<Profile>(COLLECTIONS.PROFILES)
      .updateOne({ userId }, { $set: { verificationStatus: status, updatedAt: new Date() } });
  }
}
