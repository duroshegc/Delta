import "./helpers/env.ts";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { approvePhoto } from "./helpers/live.ts";
import { COLLECTIONS as C } from "../src/types/database.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { DiscoveryService } from "../src/lib/discovery-service.ts";
import { KnownPeopleService, MOST_BY_HAND } from "../src/lib/known-people.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const mail = (name: string) => sha(`mailto:${name}@mail.test`);
const tel = (number: string) => sha(`tel:${number}`);

async function town(...names: string[]) {
  const db = new InMemoryDb();
  const service = new KnownPeopleService(db as any);
  const ids: Record<string, ObjectId> = {};
  for (const name of names) {
    const userId = ids[name] = new ObjectId();
    await db.collection(C.USERS).insertOne({ _id: userId, email: `${name}@mail.test`, status: "active" });
    await db.collection(C.PROFILES).insertOne({
      _id: new ObjectId(), userId, displayName: name, dateOfBirth: new Date("1996-01-01"), age: 30, gender: "female",
      lookingFor: ["female"], bio: "Hello", intent: "serious", country: "US", locationUpdatedAt: new Date(),
      location: { type: "Point", coordinates: [-97.74, 30.27] }, ageRange: { min: 18, max: 60 }, maxDistance: 50,
      interests: ["music"], prompts: [], photos: [], videos: [], verificationStatus: "verified", visibility: "active",
      completionScore: 80, createdAt: new Date(0), updatedAt: new Date(), lastActiveAt: new Date(),
    });
    await service.setEmail(userId, `${name}@Mail.test`);
    await approvePhoto(db, userId);
  }
  const apart = (a: string, b: string) => new SafetyService(db as any).areKeptApart(ids[a]!, ids[b]!);
  const at = (name: string) => db.collection(name) as any;
  const deck = async (name: string) => (await new DiscoveryService(at(C.PROFILES), at(C.MEDIA), at(C.LIKES), at(C.MATCHES),
    new SafetyService(db as any), at(C.PASSES), at(C.USERS), db as any)
    .getDiscoveryFeed(ids[name]!, {}, 10, undefined, true)).candidates.map((c) => c.displayName);
  return { db, ids, service, apart, deck };
}

describe("hide me from people I know", () => {
  it("keeps both away from each other, even when only one saved the other", async () => {
    const { db, ids, service, deck } = await town("ann", "ben", "cat");
    assert.deepEqual((await deck("ann")).sort(), ["ben", "cat"]);
    await service.setContacts(ids.ann!, [mail("ben"), mail("nobody")]);
    assert.deepEqual(await deck("ann"), ["cat"]);
    assert.deepEqual(await deck("ben"), ["cat"]);
    for (const [from, to] of [["ann", "ben"], ["ben", "ann"]] as const) {
      await assert.rejects(new MatchingService(db as any).sendLike(ids[from]!, ids[to]!, "like"), /Profile not found/i);
    }
    const live = new LiveMatchService(db as any);
    for (const id of Object.values(ids)) await live.setAvailability(id, 30);
    assert.deepEqual((await live.people(ids.ben!)).people.map((p) => p.displayName), ["cat"]);
  });

  it("does nothing for members who did not turn it on", async () => {
    const { apart } = await town("ann", "ben");
    assert.equal(await apart("ann", "ben"), false);
  });

  it("finds someone by their own number, and by someone added by hand", async () => {
    const { ids, service, apart } = await town("ann", "ben", "cat");
    await assert.rejects(service.setPhone(ids.ben!, tel("+15550001")), /Turn this on first/);
    await assert.rejects(service.addByHand(ids.ann!, [mail("cat")]), /Turn this on first/);
    await service.setContacts(ids.ann!, [tel("+15550001")]);
    await service.setContacts(ids.ben!, []);
    assert.equal(await apart("ann", "ben"), false);
    await service.setPhone(ids.ben!, tel("+15550001"));
    assert.equal(await apart("ann", "ben"), true);
    await service.setPhone(ids.ben!, tel("+15550002"));
    assert.equal(await apart("ben", "ann"), false, "another number");

    await service.addByHand(ids.ann!, [mail("cat")]);
    await service.setContacts(ids.ann!, []);
    assert.equal(await apart("cat", "ann"), true, "stays when the contacts change");
    assert.deepEqual(await service.status(ids.ann!), { on: true, contacts: 0, addedByHand: 1, hasPhone: false });
    await service.clearByHand(ids.ann!);
    assert.equal(await apart("cat", "ann"), false);
  });

  it("also finds people who join later or change their address", async () => {
    const { db, ids, service, apart } = await town("ann", "ben");
    await service.setContacts(ids.ann!, [mail("ben"), mail("new")]);
    const late = new ObjectId();
    await service.setEmail(late, "new@mail.test");
    assert.equal(await service.areKnown(late, ids.ann!), true);
    const accounts = new AccountService(db as any);
    await db.collection(C.VERIFICATION_TOKENS).insertOne({ token: "t", type: "email_change", userId: ids.ben,
      newEmail: "other@mail.test", expiresAt: new Date(Date.now() + 1000) });
    await accounts.confirmEmailChange("t");
    assert.equal(await apart("ann", "ben"), false);
  });

  it("keeps someone apart as long as one way to reach them is left", async () => {
    const { ids, service, apart } = await town("ann", "ben");
    await service.setContacts(ids.ben!, []);
    await service.setPhone(ids.ben!, tel("+15550001"));
    await service.setContacts(ids.ann!, [mail("ben"), tel("+15550001")]);
    await service.setPhone(ids.ben!, null);
    assert.equal(await apart("ann", "ben"), true);
  });

  it("deletes everything when it is turned off or the account is closed", async () => {
    for (const end of ["off", "erase"]) {
      const { db, ids, service, apart } = await town("ann", "ben");
      await service.setContacts(ids.ann!, [mail("ben")]);
      await service.setContacts(ids.ben!, [mail("ann")]);
      await service.addByHand(ids.ann!, [tel("+15550009")]);
      await service.setPhone(ids.ann!, tel("+15550001"));
      if (end === "off") await service.turnOff(ids.ann!);
      else await new AccountService(db as any).erase(ids.ann!, async () => {});
      assert.equal(await db.collection(C.KNOWN_PEOPLE).countDocuments({ userId: ids.ann }), 0);
      const left = db.collection(C.MEMBER_CONTACTS).docs.filter((way) => way.userId.equals(ids.ann));
      assert.deepEqual(left.map((way) => way.kind), end === "off" ? ["email"] : []);
      assert.equal(await apart("ann", "ben"), end === "off", "ben still hides from ann");
    }
  });

  it("stores nothing that came from the phone as it was", async () => {
    const { db, ids, service } = await town("ann", "ben");
    await service.setContacts(ids.ann!, [mail("ben")]);
    const stored = JSON.stringify([db.collection(C.KNOWN_PEOPLE).docs, db.collection(C.MEMBER_CONTACTS).docs]);
    assert.doesNotMatch(stored, /mail\.test/);
    assert.equal(stored.includes(mail("ben")), false);
  });

  it("leaves people who matched already alone", async () => {
    const { db, ids, service } = await town("ann", "ben");
    await service.setContacts(ids.ann!, [mail("ben")]);
    assert.equal(await service.isHidden(ids.ben!, ids.ann!), true);
    await db.collection(C.MATCHES).insertOne({ participants: [ids.ann, ids.ben], status: "active" });
    assert.equal(await service.isHidden(ids.ben!, ids.ann!), false);
  });

  it("adds the addresses of earlier members once, and limits what can be typed in", async () => {
    const { db, ids, service } = await town("ann", "ben");
    db.collection(C.MEMBER_CONTACTS).docs.length = 0;
    assert.equal(await service.addMissingEmails(), 2);
    assert.equal(await service.addMissingEmails(), 0);
    await service.setContacts(ids.ann!, [mail("ann")]);
    assert.deepEqual(await service.of(ids.ann!), [], "not themselves");
    await service.addByHand(ids.ann!, Array.from({ length: MOST_BY_HAND }, (_, i) => tel(`+1${i}`)));
    await assert.rejects(service.addByHand(ids.ann!, [tel("+2")]), /up to 200/);
  });
});
