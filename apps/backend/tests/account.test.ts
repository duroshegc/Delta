import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { AccountService } from "../src/lib/account-service.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { InMemoryDb } from "./helpers/in-memory-db.ts";

async function seed() {
  const db = new InMemoryDb();
  const ada = new ObjectId();
  const ben = new ObjectId();
  const cleo = new ObjectId();
  const reportedChat = new ObjectId();
  const otherChat = new ObjectId();
  const add = (name: string, ...docs: any[]) => db.collection(name).insertMany(docs);

  await add(
    COLLECTIONS.USERS,
    { _id: ada, email: "ada@example.com", name: "Ada", passwordHash: "hash", status: "verified" },
    { _id: ben, email: "ben@example.com", status: "active" },
    { _id: cleo, email: "cleo@example.com", status: "active" },
  );
  await add(COLLECTIONS.PROFILES, { userId: ada }, { userId: ben });
  await add(COLLECTIONS.MEDIA, { userId: ada, fileId: "a1", mediaType: "chat_image" }, { userId: ada, fileId: "a2", mediaType: "chat_image" }, { userId: ben, fileId: "b1", mediaType: "profile_image" });
  await add(COLLECTIONS.MATCHES, { participants: [ada, ben], status: "active" }, { participants: [ben, cleo], status: "active" });
  await add(COLLECTIONS.LIKES, { fromUserId: ada, toUserId: ben }, { fromUserId: ben, toUserId: ada }, { fromUserId: ben, toUserId: cleo });
  await add(
    COLLECTIONS.CONVERSATIONS,
    { _id: reportedChat, participants: [ada, ben], status: "active" },
    { _id: otherChat, participants: [ada, cleo], status: "active" },
  );
  await add(COLLECTIONS.MESSAGES, { conversationId: reportedChat, text: "evidence" }, { conversationId: otherChat, text: "hello" });
  await add(COLLECTIONS.REPORTS, { reporterUserId: ben, reportedUserId: ada, evidenceMediaIds: [], context: { conversationId: reportedChat } });
  await add(COLLECTIONS.WALLETS, { userId: ada, balance: 120, nextAllowanceAt: new Date() });
  return { db, ada, ben, cleo, service: new AccountService(db as any) };
}

describe("accounts", () => {
  it("erases a person but keeps what a report is about", async () => {
    const { db, ada, service } = await seed();
    const deleted: string[] = [];
    await service.erase(ada, async (fileId) => {
      if (fileId === "a2") throw new Error("The storage is down");
      deleted.push(fileId);
    });

    const user = await db.collection(COLLECTIONS.USERS).findOne({ _id: ada });
    assert.equal(user?.status, "deleted");
    assert.ok(!JSON.stringify(user).match(/ada@example|"Ada"|hash/));
    assert.deepEqual(deleted, ["a1"]);

    const left = async (name: string) => (await db.collection(name).find().toArray()).length;
    assert.equal(await left(COLLECTIONS.PROFILES), 1);
    assert.equal(await left(COLLECTIONS.MATCHES), 1);
    assert.equal(await left(COLLECTIONS.LIKES), 1);
    // Ben's photo, and the one that could not be deleted, now hidden
    const media = await db.collection(COLLECTIONS.MEDIA).find().toArray();
    assert.deepEqual(media.map((item) => item.fileId), ["a2", "b1"]);
    assert.equal(media[0]?.moderationStatus, "rejected");
    const messages = await db.collection(COLLECTIONS.MESSAGES).find().toArray();
    assert.deepEqual(messages.map((message) => message.text), ["evidence"]);
    const wallet = await db.collection(COLLECTIONS.WALLETS).findOne({ userId: ada });
    assert.equal(wallet?.balance, 120);
    assert.equal(wallet?.nextAllowanceAt, undefined);
  });

  it("hides someone during a break, and brings them back with everything", async () => {
    const { db, ada, ben, service } = await seed();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const visibility = async () => (await profiles.findOne({ userId: ada }))?.visibility;
    await profiles.updateOne({ userId: ada }, { $set: { visibility: "active" } });
    await db.collection(COLLECTIONS.DEVICES).insertMany([{ userId: ada, token: "a" }, { userId: ben, token: "b" }]);
    const count = async (name: string) => (await db.collection(name).find().toArray()).length;
    const before = await Promise.all([COLLECTIONS.MATCHES, COLLECTIONS.LIKES, COLLECTIONS.MESSAGES, COLLECTIONS.MEDIA].map(count));

    assert.equal(await service.resume(ada), false);
    await service.pause(ada);
    assert.equal(await visibility(), "paused");
    assert.deepEqual((await db.collection(COLLECTIONS.DEVICES).find().toArray()).map((device) => device.token), ["b"]);
    assert.equal(await service.resume(ada), true);
    assert.equal(await visibility(), "active");
    assert.equal(await service.resume(ada), false);
    assert.deepEqual(
      await Promise.all([COLLECTIONS.MATCHES, COLLECTIONS.LIKES, COLLECTIONS.MESSAGES, COLLECTIONS.MEDIA].map(count)), before);
  });

  it("does not undo a restriction or show an unfinished profile by taking a break", async () => {
    const { db, ada, service } = await seed();
    const profiles = db.collection(COLLECTIONS.PROFILES);
    const look = async () => {
      const profile = await profiles.findOne({ userId: ada });
      return [profile?.visibility, profile?.visibilityBefore];
    };
    await profiles.updateOne({ userId: ada }, { $set: { visibility: "hidden" } });
    await service.pause(ada);
    assert.equal(await service.resume(ada), true);
    assert.deepEqual(await look(), ["hidden", undefined]);

    await profiles.updateOne({ userId: ada }, { $set: { visibility: "restricted", visibilityBefore: "active" } });
    await service.pause(ada);
    assert.deepEqual(await look(), ["restricted", "paused"]);
    await service.resume(ada);
    assert.deepEqual(await look(), ["restricted", "active"]);
  });

  it("changes the email only once the link is opened, and only once", async () => {
    const { db, ada, service } = await seed();
    const email = async () => (await db.collection(COLLECTIONS.USERS).findOne({ _id: ada }))?.email;

    await assert.rejects(service.requestEmailChange(ada, "Ben@example.com"), /already in use/);
    const first = await service.requestEmailChange(ada, "typo@example.com");
    const second = await service.requestEmailChange(ada, "New@Example.com");
    assert.equal(await email(), "ada@example.com");

    assert.equal(await service.confirmEmailChange(first), null);
    assert.deepEqual(await service.confirmEmailChange(second), {
      oldEmail: "ada@example.com",
      newEmail: "new@example.com",
    });
    assert.equal(await email(), "new@example.com");
    assert.equal(await service.confirmEmailChange(second), null);
  });

  it("refuses an address someone else took while the link was waiting", async () => {
    const { db, ada, ben, service } = await seed();
    const token = await service.requestEmailChange(ada, "new@example.com");
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: ben }, { $set: { email: "new@example.com" } });
    await assert.rejects(service.confirmEmailChange(token), /already in use/);
  });

  it("counts real activity", async () => {
    const { ada, service } = await seed();
    assert.deepEqual(await service.getStats(ada), {
      matches: 1,
      likesReceived: 1,
      conversations: 2,
      calls: 0,
      delts: 120,
    });
  });
});
