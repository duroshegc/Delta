import "./helpers/env.ts";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { AccountService } from "../src/lib/account-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { keepIfReported, purgeKept, purgeSignIns } from "../src/lib/evidence.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import { rememberSignIn } from "../src/lib/sign-ins.ts";
import { deleteFile, useBucket } from "../src/lib/storage.ts";
import { adminReportActionSchema } from "../src/modules/admin/schemas.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { InMemoryDb } from "./helpers/in-memory-db.ts";

const DAY = 24 * 60 * 60 * 1000;
const later = (days: number) => new Date(Date.now() + days * DAY);

describe("evidence", () => {
  let files: Set<string>;
  let broken: boolean;

  beforeEach(() => {
    files = new Set();
    broken = false;
    useBucket({
      write: async (key) => {
        if (broken) throw new Error("The storage is down");
        files.add(key);
      },
      read: async (key) => {
        if (!files.has(key)) throw Object.assign(new Error("gone"), { code: "NoSuchKey" });
        return Buffer.from(key);
      },
      delete: async (key) => void files.delete(key),
      link: (key) => `https://bucket.test/${key}?signature`,
    });
  });
  afterEach(() => useBucket(undefined));

  /** Mal wrote to Ann, who may report it, and to Bea. */
  async function seed() {
    const db = new InMemoryDb();
    const [mal, ann, bea, annChat, beaChat] = Array.from({ length: 5 }, () => new ObjectId()) as [
      ObjectId, ObjectId, ObjectId, ObjectId, ObjectId];
    const add = (name: string, ...docs: any[]) => db.collection(name).insertMany(docs);
    for (const [_id, name] of [[mal, "Mal"], [ann, "Ann"], [bea, "Bea"]] as const) {
      await add(COLLECTIONS.USERS, { _id, name, email: `${name}@delta.test`, phone: `+1${name}`, status: "active", createdAt: new Date() });
      await add(COLLECTIONS.PROFILES, { userId: _id, displayName: name, bio: `I am ${name}`, photos: [], dateOfBirth: new Date("1990-05-05") });
    }
    const media: Record<string, ObjectId> = {};
    const file = async (name: string, userId: ObjectId, mediaType: string, folder = "private") => {
      const fileId = `${folder}/${name}.jpg`;
      files.add(fileId).add(fileId.replace(".jpg", "-small.jpg"));
      const url = folder === "photos" ? `http://localhost:3000/media/files/${name}.jpg` : "";
      media[name] = (await db.collection(COLLECTIONS.MEDIA).insertOne({
        userId, fileId, url, thumbnailUrl: url, mediaType, mimeType: "image/jpeg", moderationStatus: "approved" })).insertedId;
      return media[name]!;
    };
    await file("face", mal, "profile_image", "photos");
    await add(COLLECTIONS.CONVERSATIONS,
      { _id: annChat, participants: [mal, ann], status: "active" },
      { _id: beaChat, participants: [mal, bea], status: "active" });
    await add(COLLECTIONS.MESSAGES,
      { conversationId: annChat, senderId: mal, text: "to Ann", mediaIds: [await file("toann", mal, "chat_image")], createdAt: new Date() },
      { conversationId: beaChat, senderId: mal, text: "to Bea", mediaIds: [await file("tobea", mal, "chat_image")], createdAt: new Date() });
    await add(COLLECTIONS.LIKES, { fromUserId: mal, toUserId: ann, comment: { text: "rude", mediaId: media.face }, createdAt: new Date() });

    const report = async (category = "harassment", evidenceMediaIds: ObjectId[] = []) => (await new SafetyService(db as any).submitReport({
      reporterUserId: ann, reportedUserId: mal, category: category as any, description: "Look at this", evidenceMediaIds,
    })).report;
    const act = (reportId: ObjectId, action: any, number?: string) => new AdminService(db as any).actOnReport({
      actorId: new ObjectId(), actorRole: "admin", reportId, action, reason: "Because", number });
    const erase = (userId: ObjectId) => new AccountService(db as any).erase(userId, deleteFile);
    const all = async (name: string) => await db.collection(name).find().toArray() as any[];
    const texts = async () => (await all(COLLECTIONS.MESSAGES)).map((message) => message.text).sort();
    const show = async (reportId: ObjectId, asModerator = true) => (await new AdminService(db as any).describeReports(
      await db.collection(COLLECTIONS.REPORTS).find({ _id: reportId }).toArray(), asModerator))[0] as any;
    return { db, mal, ann, bea, media, file, report, act, erase, all, texts, show };
  }

  const originals = (name: string) => [...files].filter((key) => key.startsWith("photos/") && key.includes(name));

  it("deletes everything of someone nobody reported", async () => {
    const { mal, erase, all, texts } = await seed();
    await erase(mal);
    assert.equal(files.size, 0);
    assert.deepEqual(await texts(), []);
    for (const name of [COLLECTIONS.MEDIA, COLLECTIONS.KEPT_MEDIA, COLLECTIONS.KEPT_ACCOUNTS]) {
      assert.deepEqual(await all(name), []);
    }
  });

  it("keeps who someone was and what was reported, out of reach of members", async () => {
    const { db, mal, report, erase, all, texts, show } = await seed();
    const { _id } = await report();
    await erase(mal);

    // Gone for everyone else
    const user = await db.collection(COLLECTIONS.USERS).findOne({ _id: mal }) as any;
    assert.equal(user.status, "deleted");
    assert.ok(!JSON.stringify(user).includes("Mal@"));
    assert.equal(await db.collection(COLLECTIONS.PROFILES).findOne({ userId: mal }), null);
    assert.deepEqual(await all(COLLECTIONS.MEDIA), []);
    assert.deepEqual(originals("face"), []);
    // The chat with Bea was not reported.
    assert.deepEqual(await texts(), ["to Ann"]);
    assert.ok(![...files].some((key) => key.includes("tobea")));

    const shown = await show(_id);
    assert.match(shown.reportedName, /^Mal \(deleted account\)$/);
    assert.equal(shown.kept.account.email, "Mal@delta.test");
    assert.equal(shown.kept.account.phone, "+1Mal");
    assert.equal(shown.kept.account.bio, "I am Mal");
    assert.equal(shown.kept.media.length, 2);
    assert.ok(shown.kept.media.every((item: any) => item.url.startsWith("https://bucket.test/private/")));
    assert.match(JSON.stringify(shown.context.messages), /to Ann/);
    assert.match(JSON.stringify(shown.context.messages), /rude/);
    assert.match(JSON.stringify(shown.context.messages), /private\/toann\.jpg/);

    // Staff who are no moderators see none of it.
    const other = await show(_id, false);
    assert.equal(other.kept, undefined);
    assert.ok(!JSON.stringify(other).match(/Mal|toann/));
  });

  it("keeps a reported member's photo when only that is deleted, and no other", async () => {
    const { db, bea, media, file, report, all } = await seed();
    await report();
    await file("bea", bea, "profile_image", "photos");
    const get = (id: ObjectId) => db.collection(COLLECTIONS.MEDIA).findOne({ _id: id }) as any;
    assert.equal(await keepIfReported(db as any, await get(media.bea!)), false);
    assert.equal(await keepIfReported(db as any, await get(media.tobea!)), false);
    assert.equal(await keepIfReported(db as any, await get(media.toann!)), true);
    assert.equal(await keepIfReported(db as any, await get(media.face!)), true);
    assert.deepEqual(originals("face"), []);
    assert.ok(files.has("private/face.jpg") && files.has("private/face-small.jpg"));
    assert.equal((await all(COLLECTIONS.KEPT_MEDIA)).length, 2);
  });

  it("lets go 30 days after the report was settled", async () => {
    const { db, mal, report, act, erase, all } = await seed();
    const { _id } = await report();
    await erase(mal);
    assert.equal(await purgeKept(db as any, later(400)), 0); // still open
    await act(_id, "resolve");
    assert.equal(await purgeKept(db as any, later(29)), 0);
    assert.equal(await purgeKept(db as any, later(31)), 3);
    assert.equal(files.size, 0);
    assert.deepEqual(await all(COLLECTIONS.KEPT_ACCOUNTS), []);
  });

  it("lets go at once when the report is dismissed", async () => {
    const { db, mal, report, act, erase } = await seed();
    const { _id } = await report();
    await erase(mal);
    await act(_id, "dismiss");
    assert.equal(await purgeKept(db as any), 3);
    assert.equal(files.size, 0);
  });

  it("keeps everything for a year after a report to NCMEC", async () => {
    const { db, mal, bea, report, act, erase, all, texts, show } = await seed();
    const { _id } = await report("underage");
    await assert.rejects(act(_id, "sent_to_ncmec"), /number/);
    await act(_id, "sent_to_ncmec", "12345678");
    // Changing one's mind does not undo what the law asks.
    await act(_id, "dismiss");
    await erase(mal);
    await erase(bea);

    assert.deepEqual(await texts(), ["to Ann", "to Bea"]);
    assert.equal((await show(_id)).kept.media.length, 3);
    assert.equal((await show(_id)).ncmec.number, "12345678");
    assert.equal(await purgeKept(db as any, later(365)), 0);
    assert.equal(await purgeKept(db as any, later(367)), 4);
    assert.equal(files.size, 0);
    // What was reported stays as text, as for every report.
    assert.deepEqual(await texts(), ["to Ann"]);
    assert.deepEqual(await all(COLLECTIONS.KEPT_MEDIA), []);
  });

  it("keeps and shows what a reporter attached, also after they left", async () => {
    const { ann, file, report, erase, show } = await seed();
    const { _id } = await report("harassment", [await file("proof", ann, "report_evidence")]);
    await erase(ann);
    const shown = await show(_id);
    assert.deepEqual(shown.kept.media.map((item: any) => item.mediaType), ["report_evidence"]);
    assert.equal(shown.kept.account, undefined);
  });

  it("tries again when the storage was down, and loses nothing meanwhile", async () => {
    const { db, mal, report, erase, all } = await seed();
    await report();
    broken = true;
    await erase(mal);
    assert.deepEqual(await all(COLLECTIONS.MEDIA), []);
    assert.equal(originals("face").length, 2);
    broken = false;
    assert.equal(await purgeKept(db as any), 0);
    assert.deepEqual(originals("face"), []);
    assert.ok(files.has("private/face.jpg"));
  });

  it("keeps sign-in addresses for 90 days, or as long as a report needs them", async () => {
    const { db, mal, ann, bea, report, act, all } = await seed();
    const d = db as any;
    for (const who of [mal, ann]) await rememberSignIn(d, who, "203.0.113.7", later(-91));
    await rememberSignIn(d, ann, "2001:db8::1");
    for (const wrong of [undefined, "", "unknown", "<script>"]) await rememberSignIn(d, bea, wrong);
    const left = async () => (await all(COLLECTIONS.SIGN_INS)).map((row) => [String(row.userId), row.ip]).sort();
    assert.equal((await left()).length, 3);

    const { _id } = await report();
    await purgeSignIns(d);
    assert.deepEqual(await left(), [[String(mal), "203.0.113.7"], [String(ann), "2001:db8::1"]].sort());
    await act(_id, "dismiss");
    await purgeSignIns(d);
    assert.deepEqual(await left(), [[String(ann), "2001:db8::1"]]);
  });

  it("shows sign-in addresses to moderators on critical reports only, also after the account is gone", async () => {
    const { db, mal, report, act, erase, all, show } = await seed();
    await rememberSignIn(db as any, mal, "203.0.113.7", later(-2));
    await rememberSignIn(db as any, mal, "203.0.113.8");
    const { _id } = await report();
    assert.equal((await show(_id)).signIns, undefined);
    await act(_id, "escalate");
    const ips = async () => (await show(_id)).signIns.map((row: any) => row.ip);
    assert.deepEqual(await ips(), ["203.0.113.8", "203.0.113.7"]);
    assert.equal((await show(_id, false)).signIns, undefined);
    await erase(mal);
    assert.deepEqual(await all(COLLECTIONS.SIGN_INS), []);
    assert.deepEqual(await ips(), ["203.0.113.8", "203.0.113.7"]);
  });

  it("asks for the number of the NCMEC report", () => {
    const ok = (body: object) => adminReportActionSchema.safeParse({ reason: "CSAM", ...body }).success;
    assert.equal(ok({ action: "sent_to_ncmec" }), false);
    assert.equal(ok({ action: "sent_to_ncmec", number: "abc" }), false);
    assert.equal(ok({ action: "sent_to_ncmec", number: " 12345678 " }), true);
    assert.equal(ok({ action: "resolve" }), true);
  });
});
