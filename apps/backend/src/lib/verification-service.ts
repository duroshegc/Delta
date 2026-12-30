/**
 * Verification: someone films themselves doing what the app asks, in a random
 * order they cannot know beforehand, and a moderator compares the video with
 * their photos. The video is deleted as soon as that is decided.
 *
 * Every decision goes through `decided`, so a service that checks videos could
 * call it too.
 */

import { randomInt } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import { ConflictError, NotFoundError, ValidationError } from "../utils/errors";
import { PushService } from "./push-service";
import { SafetyService } from "./safety-service";

type DeleteFile = (fileId: string) => Promise<unknown>;

/** What someone can do before they are verified. Live calls stay open to them. */
export const UNVERIFIED_LIKES = 5;
export const UNVERIFIED_MESSAGES = 20;

/** Long enough to read and film it, too short to have a video made. */
const CHALLENGE_MS = 5 * 60 * 1000;

/** Nothing that keeps someone from reading the next step, such as closing their eyes. */
const HEAD = [
  "Turn your head to the left",
  "Turn your head to the right",
  "Look up",
  "Smile and show your teeth",
  "Open your mouth wide",
];
/** A hand across the face breaks most filters and face swaps. */
const HAND = ["Touch your nose", "Cover one eye with your hand", "Put your hand on your chin"];

interface Challenge {
  _id: ObjectId;
  userId: ObjectId;
  steps: string[];
  usedAt?: Date;
  expiresAt: Date;
  createdAt: Date;
}

export const isVerification = (type: Media["mediaType"]) =>
  type === "verification_video" || type === "verification_selfie";

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export function randomSteps(): string[] {
  const fingers = randomInt(1, 6);
  return shuffle([
    ...shuffle(HEAD).slice(0, 2),
    HAND[randomInt(HAND.length)]!,
    `Hold up ${fingers} finger${fingers === 1 ? "" : "s"} next to your face`,
  ]);
}

export class VerificationService {
  constructor(private db: Db) {}

  private get profiles() {
    return this.db.collection<Profile>(COLLECTIONS.PROFILES);
  }

  private get media() {
    return this.db.collection<Media>(COLLECTIONS.MEDIA);
  }

  private get challenges() {
    return this.db.collection<Challenge>(COLLECTIONS.VERIFICATION_CHALLENGES);
  }

  /** Before an upload counts: who may ask, and with what. */
  async assertCanSubmit(userId: ObjectId): Promise<void> {
    const profile = await this.profiles.findOne({ userId });
    if (!profile) throw new NotFoundError("Profile");
    if (profile.verificationStatus === "verified") {
      throw new ConflictError("Your profile is already verified");
    }
    if (profile.verificationStatus === "pending") {
      throw new ConflictError("Your video is already being checked");
    }
    const photos = await this.media.countDocuments({
      userId, mediaType: "profile_image", moderationStatus: { $ne: "rejected" },
    });
    if (photos === 0) {
      throw new ValidationError("Add a photo to your profile first, so there is something to compare");
    }
  }

  /** Says what to do in the video. A new one replaces the last. */
  async start(userId: ObjectId, now = new Date()) {
    await this.assertCanSubmit(userId);
    await this.challenges.deleteMany({ userId });
    const challenge: Challenge = {
      _id: new ObjectId(),
      userId,
      steps: randomSteps(),
      expiresAt: new Date(now.getTime() + CHALLENGE_MS),
      createdAt: now,
    };
    await this.challenges.insertOne(challenge);
    return { id: challenge._id.toString(), steps: challenge.steps, expiresAt: challenge.expiresAt };
  }

  /** Each challenge is good for one video. Returns what should be in it. */
  async claim(userId: ObjectId, challengeId: string | undefined, now = new Date()): Promise<string[]> {
    await this.assertCanSubmit(userId);
    const challenge = challengeId && ObjectId.isValid(challengeId)
      ? await this.challenges.findOneAndUpdate(
          {
            _id: new ObjectId(challengeId), userId,
            usedAt: { $exists: false }, expiresAt: { $gt: now },
          },
          { $set: { usedAt: now } },
        )
      : null;
    if (!challenge) throw new ConflictError("That took too long. Start again to get new instructions.");
    return challenge.steps;
  }

  async submitted(userId: ObjectId): Promise<void> {
    await this.setStatus(userId, "pending");
  }

  /** Took the video back before it was checked. */
  async withdrawn(userId: ObjectId): Promise<void> {
    await this.profiles.updateOne(
      { userId, verificationStatus: "pending" },
      { $set: { verificationStatus: "none", updatedAt: new Date() } },
    );
  }

  /** The badge says that the photos others see were compared, so there must be some. */
  async assertCanApprove(userId: ObjectId): Promise<void> {
    if (!(await this.approvedPhotos(userId)).length) {
      throw new ConflictError("Approve one of their profile photos first");
    }
  }

  /** After the decision on a video. */
  async decided(proof: Media, approved: boolean, deleteFile: DeleteFile): Promise<void> {
    const { userId } = proof;
    await this.setStatus(userId, approved ? "verified" : "rejected");
    if (approved) {
      const photos = await this.approvedPhotos(userId);
      await this.profiles.updateOne(
        { userId },
        { $set: { verifiedPhotos: photos.map((photo) => photo._id) } },
      );
    }
    try {
      await deleteFile(proof.fileId);
      await this.media.deleteOne({ _id: proof._id });
    } catch (error) {
      // Keep the record: it is the only trace of where the file is.
      logger.error({ error, fileId: proof.fileId }, "Could not delete a verification video");
    }
    const safety = new SafetyService(this.db);
    await safety.recalculateTrustScore(userId);
    if (approved) await safety.reporterVerified(userId);
    new PushService(this.db).notify(userId, {
      kind: "account",
      title: approved ? "You're verified" : "We couldn't verify you",
      body: approved
        ? "Your profile now has the verified badge."
        : "Try again in good light, with your whole face in view.",
      route: "/profile",
    });
  }

  /** A moderator compared a new photo with the verified ones, and it is the same person. */
  async photoApproved(photo: Media): Promise<void> {
    await this.profiles.updateOne(
      { userId: photo.userId, verificationStatus: "verified", verifiedPhotos: { $exists: true } },
      { $addToSet: { verifiedPhotos: photo._id } },
    );
  }

  /** Without this someone could be verified and then swap in another person's photos. */
  async photoRemoved(userId: ObjectId): Promise<void> {
    const profile = await this.profiles.findOne({ userId });
    if (profile?.verificationStatus !== "verified") return;
    const checked = profile.verifiedPhotos?.map(String);
    const left = (await this.approvedPhotos(userId))
      .filter((photo) => !checked || checked.includes(String(photo._id)));
    if (left.length) return;
    await this.profiles.updateOne(
      { userId },
      { $set: { verificationStatus: "none", updatedAt: new Date() }, $unset: { verifiedPhotos: "" } },
    );
    await new SafetyService(this.db).recalculateTrustScore(userId);
    new PushService(this.db).notify(userId, {
      kind: "account",
      title: "Verify your new photos",
      body: "The photos we checked are gone, so your badge is too. It takes a minute to get it back.",
      route: "/profile",
    });
  }

  private approvedPhotos(userId: ObjectId): Promise<Media[]> {
    return this.media
      .find({ userId, mediaType: "profile_image", moderationStatus: "approved" })
      .toArray();
  }

  private async setStatus(userId: ObjectId, status: Profile["verificationStatus"]) {
    await this.profiles.updateOne(
      { userId },
      { $set: { verificationStatus: status, updatedAt: new Date() } },
    );
  }
}
