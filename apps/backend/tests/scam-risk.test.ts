import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { PNG } from "pngjs";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { AdminService } from "../src/lib/admin-service.ts";
import { matchNewPhotos } from "../src/lib/photo-match.ts";
import { checkForScams, ScamRiskService } from "../src/lib/scam-risk.ts";
import { asksForMoney, asksToLeave, templateOf } from "../src/lib/scam-signs.ts";
import { SafetyService } from "../src/lib/safety-service.ts";

const DAY = 86_400_000;

async function setUp() {
  const db = new InMemoryDb();
  const member = async (
    name: string,
    { status = "active", verified = false, age = 60 * DAY } = {},
  ) => {
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.USERS)
      .insertOne({ _id, email: `${name}@example.com`, status, createdAt: new Date(Date.now() - age) });
    await db.collection(COLLECTIONS.PROFILES).insertOne({
      userId: _id, displayName: name, verificationStatus: verified ? "verified" : "none",
    });
    return _id;
  };
  const admin = new ObjectId();
  await db.collection(COLLECTIONS.USERS).insertOne({ _id: admin, email: "mod", status: "active", role: "moderator" });
  /** One new chat with each text. */
  const write = async (from: ObjectId, to: ObjectId, ...texts: string[]) => {
    const conversationId = new ObjectId();
    const createdAt = new Date(Date.now() - 1000);
    await db.collection(COLLECTIONS.CONVERSATIONS)
      .insertOne({ _id: conversationId, participants: [from, to], createdAt });
    for (const text of texts) {
      await db.collection(COLLECTIONS.MESSAGES)
        .insertOne({ conversationId, senderId: from, recipientIds: [to], text, createdAt });
    }
  };
  return { db, member, admin, write, service: new ScamRiskService(db as any) };
}

/** A made-up picture: soft waves in random directions. `zoom` shows only its middle. */
const picture = (
  seed: number,
  { change = (value: number, _x: number, _y: number) => value, flip = false, zoom = 1 } = {},
) => {
  let state = seed * 7919;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const waves = Array.from({ length: 8 }, () => [random() * 9 - 4.5, random() * 9 - 4.5, random() * 6.3]);
  const png = new PNG({ width: 64, height: 64 });
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const at = [flip ? 63 - x : x, y].map((n) => ((n + 0.5) / 64 - 0.5) * zoom);
      const value = 128 + waves.reduce(
        (sum, [across, down, shift]) =>
          sum + 22 * Math.sin(6.3 * (at[0]! * across! + at[1]! * down!) + shift!), 0);
      const i = (y * 64 + x) * 4;
      png.data.fill(Math.max(0, Math.min(255, change(value, x, y))), i, i + 3);
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
};

let clock = Date.now();
const addPhoto = async (db: InMemoryDb, userId: ObjectId, name: string) => {
  const _id = new ObjectId();
  await db.collection(COLLECTIONS.MEDIA).insertOne({
    _id, userId, mediaType: "profile_image", moderationStatus: "pending", fileId: name,
    url: `https://img/${name}`, createdAt: new Date(clock++),
  });
  return _id;
};

describe("signs of a scam", () => {
  it("knows ways to ask for money and to leave the app", () => {
    for (const text of [
      "Can you send me $200 for the ticket?", "please buy me a gift card", "I need to borrow some money",
      "I make good profit trading bitcoin, let me show you", "My CashApp is down",
      "a crypto platform with great returns",
    ]) assert.equal(asksForMoney(text), true, text);
    for (const text of [
      "I work with money all day, so boring", "Let's trade recipes", "I sent the cat to my mum",
      "I spent 20 dollars on tacos", "My invested weekend was great",
    ]) assert.equal(asksForMoney(text), false, text);
    for (const text of [
      "Add me on WhatsApp", "text me on w h a t s @ p p", "my Tele-gram is better", "+1 (512) 555-0147",
      "write to anna.b@mail.com", "look at https://example.com/me",
    ]) assert.equal(asksToLeave(text), true, text);
    for (const text of [
      "What's up?", "Meet at 7 pm on 12/05/2026?", "I have 3 cats and 2 dogs", "Shall we have a call here?",
    ]) assert.equal(asksToLeave(text), false, text);
    assert.equal(templateOf("Hi Ana! You look so lovely today, 10/10", "Ana"),
      templateOf("hi eva you look so LOVELY today", "Eva Maria"));
    assert.equal(templateOf("Hey, how are you?"), "");
  });
});

describe("scam scoring", () => {
  it("puts someone who asks several people for money in front of a moderator", async () => {
    const { db, member, write, service } = await setUp();
    const scammer = await member("Rex");
    for (const name of ["Ana", "Eva", "Ida"]) {
      await write(scammer, await member(name),
        `Hello ${name}, you are the most beautiful person here. Write to me on WhatsApp`,
        "My wallet was stolen, can you send me $200?");
    }
    await checkForScams(db as any, new Date(), []);
    const [found, ...rest] = await service.list(10);
    assert.equal(rest.length, 0);
    assert.equal(found?.userName, "Rex");
    assert.deepEqual(found?.signs.map((sign) => sign.code), ["money", "leaving", "same_message"]);
    assert.ok(found!.messages.some((message) => message.text.includes("$200")));
    // It only asks for attention.
    const user = await db.collection(COLLECTIONS.USERS).findOne({ _id: scammer });
    assert.equal(user?.status, "active");
    assert.equal(await db.collection(COLLECTIONS.TRUST_SCORES).countDocuments(), 0);
  });

  it("leaves people alone who do such things now and then", async () => {
    const { db, member, write, service } = await setUp();
    const [ben, ana, eva] = [await member("Ben", { age: DAY }), await member("Ana"), await member("Eva")];
    await write(ben, ana, "Here is my number: +1 512 555 0147", "Can you lend me 20 dollars for the taxi?");
    await write(ben, eva, "Shall we meet for tacos on Saturday?");
    await new SafetyService(db as any).blockUser({ blockerUserId: ana, blockedUserId: ben });
    await checkForScams(db as any, new Date(), []);
    assert.deepEqual(await service.list(10), []);
    // Someone nothing at all is known about leaves no trace.
    await service.score(eva);
    assert.equal(await db.collection(COLLECTIONS.SCAM_RISKS).countDocuments({ userId: eva }), 0);
  });

  it("does not let one person get someone listed by reporting again and again", async () => {
    const { db, member, service } = await setUp();
    const [ben, ana] = [await member("Ben"), await member("Ana")];
    const report = (reporterUserId: ObjectId) =>
      new SafetyService(db as any).submitReport({
        reporterUserId, reportedUserId: ben, category: "scam", description: "Scam", evidenceMediaIds: [],
      });
    for (let i = 0; i < 5; i++) await report(ana);
    assert.equal((await service.score(ben))?.open, false);
    const second = await report(await member("Eva"));
    assert.equal((await service.score(ben))?.open, true);
    await db.collection(COLLECTIONS.REPORTS)
      .updateOne({ _id: second.report._id }, { $set: { status: "dismissed" } });
    assert.equal((await service.score(ben))?.open, false);
  });

  it("stays cleared unless it gets worse, and remembers what was decided", async () => {
    const { db, member, admin, write, service } = await setUp();
    const ben = await member("Ben");
    const ask = async (name: string) => write(ben, await member(name), "Please send me money, 50 euros");
    for (const name of ["Ana", "Eva", "Ida", "Zoe"]) await ask(name);
    assert.equal((await service.score(ben))?.open, true);
    const admins = new AdminService(db as any);
    const decide = (isScam: boolean) =>
      admins.decideScam({ actorId: admin, actorRole: "moderator", userId: ben, isScam, reason: "Checked" });
    await decide(false);
    await ask("Mia");
    assert.equal((await service.score(ben))?.open, false);
    for (const name of ["Ana", "Eva"]) {
      await new SafetyService(db as any).submitReport({
        reporterUserId: await member(name), reportedUserId: ben, category: "scam",
        description: "Scam", evidenceMediaIds: [],
      });
    }
    assert.equal((await service.score(ben))?.open, true);
    await decide(true);
    assert.equal((await db.collection(COLLECTIONS.USERS).findOne({ _id: ben }))?.status, "suspended");
    assert.deepEqual(await service.list(10), []);
    const risk = await db.collection(COLLECTIONS.SCAM_RISKS).findOne({ userId: ben });
    assert.equal(risk?.decision.isScam, true);
    assert.ok(risk?.decision.signs.length);
    assert.deepEqual(
      (await db.collection(COLLECTIONS.AUDIT_LOGS).find().toArray()).map((log) => log.action),
      ["moderation.scam.clear", "admin.user.update", "moderation.scam.confirm"],
    );
    await new AccountService(db as any).erase(ben, async () => undefined);
    assert.equal(await db.collection(COLLECTIONS.SCAM_RISKS).countDocuments(), 0);
  });
});

describe("the same photo on several accounts", () => {
  it("finds copies that were compressed, brightened, mirrored or trimmed, and nothing else", async () => {
    const { db, member } = await setUp();
    const files: Record<string, Buffer> = {
      original: picture(3),
      noisy: picture(3, { change: (value, x, y) => value + ((x * 7 + y * 13) % 9) - 4 }),
      bright: picture(3, { change: (value) => value * 0.8 + 45 }),
      mirrored: picture(3, { flip: true }),
      trimmed: picture(3, { zoom: 0.88 }),
      plain: picture(3, { change: () => 200 }),
      plainToo: picture(3, { change: () => 201 }),
    };
    for (let seed = 4; seed < 124; seed++) files[`other${seed}`] = picture(seed);
    const ids: Record<string, ObjectId> = {};
    for (const name of Object.keys(files)) ids[name] = await addPhoto(db, await member(name), name);
    // The same one twice on one account is nobody else's business.
    const owner = await db.collection(COLLECTIONS.MEDIA).findOne({ _id: ids.original });
    files.again = files.original!;
    await addPhoto(db, owner!.userId, "again");

    await matchNewPhotos(db as any, 200, async (url) => files[url.split("/").at(-1)!]!);
    const sameAs = async (name: string) =>
      ((await db.collection(COLLECTIONS.MEDIA).findOne({ _id: ids[name] }))?.sameAs ?? []).length;
    assert.equal(await sameAs("original"), 4);
    for (const copy of ["noisy", "bright", "mirrored", "trimmed"]) assert.ok((await sameAs(copy)) >= 2, copy);
    for (const name of Object.keys(files).filter((file) => /^(plain|other)/.test(file))) {
      assert.equal(await sameAs(name), 0, name);
    }
  });

  it("suspects the copy and not the verified owner, and tells who reviews the photo", async () => {
    const { db, member, admin, service } = await setUp();
    const [real, fake] = [await member("Ana", { verified: true }), await member("Anna")];
    await addPhoto(db, real, "a");
    await addPhoto(db, fake, "b");
    const owners = await matchNewPhotos(db as any, 10, async () => picture(3));
    await checkForScams(db as any, new Date(), owners);
    const listed = await service.list(10);
    assert.deepEqual(listed.map((item) => item.userName), ["Anna"]);
    assert.equal(listed[0]?.samePhotos[0]?.name, "Ana");
    const waiting = await new AdminService(db as any).listMedia(10);
    assert.deepEqual(waiting.find((item) => item.userName === "Anna")?.sameOn.map((o) => o.name), ["Ana"]);

    // A photo of a closed account counts, whoever shows it next.
    const next = await member("Annie");
    await addPhoto(db, next, "c");
    await matchNewPhotos(db as any, 10, async () => picture(3));
    await db.collection(COLLECTIONS.PROFILES)
      .updateOne({ userId: next }, { $set: { verificationStatus: "verified" } });
    assert.equal((await service.score(next)), null);
    await new AdminService(db as any).decideScam({
      actorId: admin, actorRole: "moderator", userId: fake, isScam: true, reason: "Copied photos",
    });
    // Not Ana, who had it first and was copied.
    assert.deepEqual((await service.list(10)).map((item) => item.userName), ["Annie"]);
  });

  it("gives up on a photo it cannot fetch after three tries", async () => {
    const { db, member } = await setUp();
    await addPhoto(db, await member("Ana"), "gone");
    let tries = 0;
    for (let i = 0; i < 5; i++) {
      await matchNewPhotos(db as any, 10, async () => {
        tries++;
        throw new Error("Not there");
      });
    }
    assert.equal(tries, 3);
  });
});
