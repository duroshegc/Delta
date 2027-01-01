/**
 * Evidence: what a report is about stays for moderators when a member deletes it
 * or their account. It is gone for everyone else at once.
 *
 * It waits in collections of its own, so that nothing else can come across it, and
 * files move to where only links that expire reach them. It goes 30 days after the
 * report was settled, at once if the report was dismissed, and a year after a
 * report to NCMEC, as US law asks (18 U.S.C. 2258A(h)).
 */

import type { Db, ObjectId } from "mongodb";
import { logger } from "../config/logger";
import type { Conversation, Message } from "../types/chat";
import { COLLECTIONS } from "../types/database";
import type { Like } from "../types/matching";
import type { Media } from "../types/media";
import type { Profile } from "../types/profile";
import type { KeptAccount, KeptMedia, Report, SignIn } from "../types/safety";
import { DAY_MS } from "./activity";
import { runEvery } from "./jobs";
import { signInsOf } from "./sign-ins";
import { deleteFile, moveToPrivate } from "./storage";

const SIGN_IN_MS = 90 * DAY_MS;
const AFTER_DECISION_MS = 30 * DAY_MS;
/** A year, leap years included */
const AFTER_NCMEC_MS = 366 * DAY_MS;

type DeleteFile = (fileId: string) => Promise<unknown>;
type MoveFile = (fileId: string, mimeType: string) => Promise<string>;

const sentToNcmec = (report: Report, now: Date) =>
  Boolean(report.ncmec && +report.ncmec.at + AFTER_NCMEC_MS > +now);

/** Whether what a report is about has to stay for now. */
export function mustKeep(report: Report, now = new Date()): boolean {
  if (sentToNcmec(report, now)) return true;
  if (report.status === "dismissed") return false;
  return report.status !== "resolved" || +report.updatedAt + AFTER_DECISION_MS > +now;
}

const reportsOf = (db: Db) => db.collection<Report>(COLLECTIONS.REPORTS);
const keptMediaOf = (db: Db) => db.collection<KeptMedia>(COLLECTIONS.KEPT_MEDIA);
const keptAccountsOf = (db: Db) => db.collection<KeptAccount>(COLLECTIONS.KEPT_ACCOUNTS);
const ids = (reports: Report[]) => reports.map((report) => report._id);

const against = async (db: Db, userId: ObjectId, now: Date) =>
  (await reportsOf(db).find({ reportedUserId: userId }).toArray()).filter((report) => mustKeep(report, now));

/** The reports that need a file, if its owner wants it gone. */
async function reportsNeeding(db: Db, media: Media, now: Date): Promise<Report[]> {
  const messages = await db.collection<Message>(COLLECTIONS.MESSAGES).find({ mediaIds: media._id }).toArray();
  const [theirs, aboutChat, attached] = await Promise.all([
    against(db, media.userId, now),
    messages.length
      ? reportsOf(db).find({ "context.conversationId": { $in: messages.map((m) => m.conversationId) } } as any).toArray()
      : [],
    reportsOf(db).find({ evidenceMediaIds: media._id }).toArray(),
  ]);
  const onProfile = media.mediaType.startsWith("profile_");
  return [
    // After a report to NCMEC everything they have, otherwise what others could see.
    ...theirs.filter((report) => onProfile || (sentToNcmec(report, now) && !media.mediaType.startsWith("verification_"))),
    ...[...aboutChat, ...attached].filter((report) => mustKeep(report, now)),
  ];
}

/** Puts a file away. The record comes first, so that it is never lost halfway. */
async function keepMedia(
  db: Db, media: Media, reports: Report[], now: Date, remove: DeleteFile, move: MoveFile,
): Promise<void> {
  const { _id, ...rest } = media;
  await keptMediaOf(db).updateOne(
    { _id }, { $setOnInsert: { ...rest, keptFor: ids(reports), keptAt: now } as any }, { upsert: true });
  await db.collection<Media>(COLLECTIONS.MEDIA).deleteOne({ _id });
  await lockFile(db, { ...media, keptFor: ids(reports), keptAt: now }, remove, move).catch((error) =>
    logger.error({ error, mediaId: String(_id) }, "Could not lock a kept file yet"));
}

const isPublic = (fileId: string) => /^(photos|videos)\//.test(fileId);

/** Takes a file away from the address others may still have. Safe to repeat. */
async function lockFile(db: Db, media: KeptMedia, remove: DeleteFile, move: MoveFile): Promise<void> {
  let { oldFileId } = media;
  if (!oldFileId && isPublic(media.fileId)) {
    oldFileId = media.fileId;
    const fileId = await move(media.fileId, media.mimeType);
    await keptMediaOf(db).updateOne({ _id: media._id }, { $set: { fileId, oldFileId, url: "", thumbnailUrl: "" } });
  }
  if (!oldFileId) return;
  await remove(oldFileId);
  await keptMediaOf(db).updateOne({ _id: media._id }, { $unset: { oldFileId: "" } });
}

/** True when a report needed the file, and it was put away instead of deleted. */
export async function keepIfReported(
  db: Db, media: Media, now = new Date(), remove: DeleteFile = deleteFile, move: MoveFile = moveToPrivate,
): Promise<boolean> {
  const reports = await reportsNeeding(db, media, now);
  if (!reports.length) return false;
  await keepMedia(db, media, reports, now, remove, move);
  return true;
}

/**
 * Before an account is erased: who it was, for the moderators of the reports
 * about them. Returns the chats that must stay although nobody reported them.
 */
export async function keepAccount(db: Db, userId: ObjectId, now = new Date()): Promise<ObjectId[]> {
  const reports = await against(db, userId, now);
  const chats = await db.collection<Conversation>(COLLECTIONS.CONVERSATIONS).find({ participants: userId }).toArray();
  const kept = await keptAccountsOf(db).find({ conversationIds: { $in: chats.map((chat) => chat._id) } }).toArray();
  // The other person's account was reported to NCMEC and is gone already.
  const alreadyKept = new Set(kept.flatMap((account) => account.conversationIds.map(String)));
  const everything = reports.some((report) => sentToNcmec(report, now));
  const stay = chats.map((chat) => chat._id).filter((id) => everything || alreadyKept.has(String(id)));
  if (!reports.length) return stay;

  const [user, profile, likes, signIns] = await Promise.all([
    db.collection(COLLECTIONS.USERS).findOne({ _id: userId }),
    db.collection<Profile>(COLLECTIONS.PROFILES).findOne({ userId }),
    db.collection<Like>(COLLECTIONS.LIKES).find({
      fromUserId: userId, toUserId: { $in: reports.map((report) => report.reporterUserId) }, comment: { $exists: true },
    }).toArray(),
    signInsOf(db, userId),
  ]);
  await keptAccountsOf(db).updateOne({ _id: userId }, {
    $setOnInsert: {
      reportIds: ids(reports),
      name: profile?.displayName ?? user?.name,
      email: user?.email,
      phone: user?.phone,
      dateOfBirth: profile?.dateOfBirth,
      gender: profile?.gender,
      city: profile?.city,
      country: profile?.country,
      bio: profile?.bio,
      prompts: profile?.prompts,
      joinedAt: user?.createdAt,
      comments: likes.map((like) => ({ toUserId: like.toUserId, text: like.comment!.text, createdAt: like.createdAt })),
      conversationIds: everything ? chats.map((chat) => chat._id) : [],
      signIns,
      deletedAt: now,
    },
  }, { upsert: true });
  return stay;
}

/** Deletes what no report needs any more. Returns how many files and accounts. */
export async function purgeKept(
  db: Db, now = new Date(), remove: DeleteFile = deleteFile, move: MoveFile = moveToPrivate,
): Promise<number> {
  const [media, accounts] = await Promise.all([
    keptMediaOf(db).find({}).toArray(), keptAccountsOf(db).find({}).toArray(),
  ]);
  if (!media.length && !accounts.length) return 0;
  const reports = (await reportsOf(db).find({ $or: [
    { _id: { $in: [...media.flatMap((item) => item.keptFor), ...accounts.flatMap((item) => item.reportIds)] } },
    { reportedUserId: { $in: [...media.map((item) => item.userId), ...accounts.map((item) => item._id)] } },
  ] }).toArray()).filter((report) => mustKeep(report, now));
  const needed = new Set(reports.map((report) => String(report._id)));
  const people = new Set(reports.map((report) => String(report.reportedUserId)));
  let gone = 0;

  for (const item of media) {
    try {
      if (people.has(String(item.userId)) || item.keptFor.some((id) => needed.has(String(id)))) {
        // Where it did not work the first time
        await lockFile(db, item, remove, move);
        continue;
      }
      // The record goes last, as the only trace of where the file is.
      for (const file of [item.oldFileId, item.fileId]) if (file) await remove(file);
      await keptMediaOf(db).deleteOne({ _id: item._id });
      gone++;
    } catch (error) {
      logger.error({ error, mediaId: String(item._id) }, "Could not lock or delete a kept file");
    }
  }

  for (const account of accounts) {
    if (people.has(String(account._id))) continue;
    const reported = new Set((await reportsOf(db)
      .find({ "context.conversationId": { $in: account.conversationIds } } as any).toArray())
      .map((report) => String(report.context?.conversationId)));
    const elsewhere = new Set(accounts.filter((other) => other !== account && people.has(String(other._id)))
      .flatMap((other) => other.conversationIds.map(String)));
    for (const id of account.conversationIds) {
      if (reported.has(String(id)) || elsewhere.has(String(id))) continue;
      await db.collection(COLLECTIONS.MESSAGES).deleteMany({ conversationId: id });
      await db.collection(COLLECTIONS.CONVERSATIONS).deleteOne({ _id: id });
    }
    await keptAccountsOf(db).deleteOne({ _id: account._id });
    gone++;
  }
  return gone;
}

/** Deletes where people signed in from after 90 days, unless a report about them needs it. */
export async function purgeSignIns(db: Db, now = new Date()): Promise<void> {
  const signIns = db.collection<SignIn>(COLLECTIONS.SIGN_INS);
  const old = { at: { $lt: new Date(+now - SIGN_IN_MS) } };
  const people = new Map((await signIns.find(old).toArray()).map(({ userId }) => [String(userId), userId]));
  if (!people.size) return;
  const reports = await reportsOf(db).find({ reportedUserId: { $in: [...people.values()] } }).toArray();
  const stay = reports.filter((report) => mustKeep(report, now)).map((report) => report.reportedUserId);
  await signIns.deleteMany({ ...old, userId: { $nin: stay } });
}

export function startEvidencePurge(db: Db): () => void {
  return runEvery(db, "kept-evidence", DAY_MS / 24, async () => {
    await purgeKept(db);
    await purgeSignIns(db);
  });
}
