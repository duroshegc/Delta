import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { COLLECTIONS } from "../src/types/database.ts";
import { AccountService } from "../src/lib/account-service.ts";
import { CallPlanService, INVITES_A_DAY } from "../src/lib/call-plans.ts";
import { KnownPeopleService, emailHash } from "../src/lib/known-people.ts";
import { LiveMatchService } from "../src/lib/live-match-service.ts";
import { MatchingService } from "../src/lib/matching-service.ts";
import { SafetyService } from "../src/lib/safety-service.ts";
import type { PushNotification } from "../src/lib/push-service.ts";
import { approvePhoto, createProfile, sayHello, seedLiveMatchDb, useFreeCalls } from "./helpers/live.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const after = (ms: number, from = Date.now()) => new Date(from + ms);

async function setUp() {
  const { db, users } = await seedLiveMatchDb();
  const sent: { to: string; title: string }[] = [];
  const push = { notify: (to: ObjectId, { title }: PushNotification) => sent.push({ to: String(to), title }) };
  const plans = new CallPlanService(db as any, push as any);
  const live = new LiveMatchService(db as any);
  const { alice, bob } = users;
  const titles = (who: ObjectId) => sent.filter(({ to }) => to === String(who)).map(({ title }) => title);
  /** Alice invites Bob, and he says yes. */
  const agree = async (at = after(60 * MINUTE), now = new Date()) => {
    const { id } = await plans.invite(alice, bob, at, now);
    await plans.accept(bob, new ObjectId(id), at, now);
    return new ObjectId(id);
  };
  return { db, alice, bob, plans, live, sent, titles, agree };
}

describe("inviting someone to a call later", () => {
  it("reaches someone who is not here, who can say yes", async () => {
    const { alice, bob, plans, titles } = await setUp();
    const at = after(3 * 60 * MINUTE);
    const mine = await plans.invite(alice, bob, at);
    assert.equal(mine.person.displayName, "Bob");
    assert.deepEqual([mine.status, mine.yourTurn, mine.yours], ["open", false, true]);
    const [theirs] = await plans.list(bob);
    assert.deepEqual([theirs!.person.displayName, theirs!.yourTurn, theirs!.yours, +theirs!.at!], ["Alice", true, false, +at]);
    assert.deepEqual(titles(bob), ["Alice invites you to a video call"]);

    const agreed = await plans.accept(bob, new ObjectId(mine.id), at);
    assert.deepEqual([agreed.status, agreed.canStart], ["agreed", false]);
    assert.deepEqual(titles(alice), ["Bob said yes to your call"]);
  });

  it("can leave the time to them, and each new time needs a yes", async () => {
    const { alice, bob, plans, titles } = await setUp();
    const id = new ObjectId((await plans.invite(alice, bob, null)).id);
    await assert.rejects(plans.accept(bob, id, new Date()), /has changed/);
    const first = after(DAY), second = after(2 * DAY);
    await plans.suggest(bob, id, first);
    await assert.rejects(plans.accept(bob, id, first), /has changed/, "nobody says yes to their own time");
    await plans.accept(alice, id, first);
    // Another time for a call both agreed on.
    await plans.suggest(alice, id, second);
    assert.deepEqual((await plans.list(alice)).map((plan) => plan.status), ["open"]);
    await assert.rejects(plans.accept(bob, id, first), /has changed/, "not to a time that is gone");
    assert.equal((await plans.accept(bob, id, second)).status, "agreed");
    assert.deepEqual(titles(bob).filter((title) => /suggests/.test(title)).length, 1);
  });

  it("does not notify again when the time changes before they answered", async () => {
    const { alice, bob, plans, titles } = await setUp();
    const id = new ObjectId((await plans.invite(alice, bob, after(DAY))).id);
    await plans.suggest(alice, id, after(2 * DAY));
    assert.equal(titles(bob).length, 1);
  });

  it("takes a time between 15 minutes and two weeks away", async () => {
    const { alice, bob, plans } = await setUp();
    await assert.rejects(plans.invite(alice, bob, after(5 * MINUTE)), /15 minutes/);
    await assert.rejects(plans.invite(alice, bob, after(15 * DAY)), /two weeks/);
    await assert.rejects(plans.invite(alice, bob, new Date(NaN)), /15 minutes/);
    await assert.rejects(plans.invite(alice, alice, null), /yourself/);
  });

  it("keeps a no private, and does not let them ask again soon", async () => {
    const { alice, bob, plans, titles } = await setUp();
    const { id } = await plans.invite(alice, bob, null);
    await plans.end(bob, new ObjectId(id));
    assert.deepEqual([await plans.list(alice), await plans.list(bob)], [[], []]);
    assert.deepEqual(titles(alice), []);
    await assert.rejects(plans.invite(alice, bob, null), /You invited them already/);
    // The one who said no may change their mind.
    assert.equal((await plans.invite(bob, alice, null)).status, "open");
  });

  it("cannot be used to ask the same person over and over", async () => {
    const { alice, bob, plans } = await setUp();
    const { id } = await plans.invite(alice, bob, null);
    await assert.rejects(plans.invite(alice, bob, null), /You invited them already/);
    await assert.rejects(plans.invite(bob, alice, null), /They invited you already/);
    await plans.end(alice, new ObjectId(id));
    await assert.rejects(plans.invite(alice, bob, null), /You invited them already/);
  });

  it("is limited to a few new people a day, and matches do not count", async () => {
    const { db, alice, bob, plans } = await setUp();
    const others = Array.from({ length: INVITES_A_DAY + 1 }, () => new ObjectId());
    await db.collection(COLLECTIONS.PROFILES).insertMany(others.map((id) => createProfile(id, "Cam", "serious", [])));
    await approvePhoto(db, ...others);
    for (const id of others.slice(1)) await plans.invite(alice, id, null);
    await assert.rejects(plans.invite(alice, others[0]!, null), /new people a day/);
    await new MatchingService(db as any).matchAfterCall(alice, bob);
    assert.ok((await plans.invite(alice, bob, null)).conversationId);
  });

  it("does not put two calls at the same time", async () => {
    const { db, alice, plans, agree } = await setUp();
    const at = after(DAY);
    await agree(at);
    const cam = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(cam, "Cam", "serious", []));
    await approvePhoto(db, cam);
    const near = after(10 * MINUTE, +at);
    const { id } = await plans.invite(cam, alice, near);
    await assert.rejects(plans.accept(alice, new ObjectId(id), near), /already have a call/);
  });

  it("only lets the two of them touch it", async () => {
    const { db, alice, bob, plans } = await setUp();
    const eve = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(eve, "Eve", "serious", []));
    const at = after(DAY);
    const id = new ObjectId((await plans.invite(alice, bob, at)).id);
    await assert.rejects(plans.accept(eve, id, at), /not found/);
    await assert.rejects(plans.suggest(eve, id, at), /not found/);
    await plans.end(eve, id);
    assert.equal((await plans.list(bob)).length, 1);
  });
});

describe("people who are kept apart", () => {
  const knowsEmail = async (db: any, who: ObjectId, other: ObjectId) => {
    await new KnownPeopleService(db).setEmail(other, "other@delta.test");
    await new KnownPeopleService(db).setContacts(who, [emailHash("other@delta.test")]);
  };
  const ways: [string, (db: any, alice: ObjectId, bob: ObjectId) => Promise<unknown>][] = [
    ["by a block", (db, alice, bob) => new SafetyService(db).blockUser({ blockerUserId: bob, blockedUserId: alice })],
    ["by a report", (db, alice, bob) => new SafetyService(db).submitReport({
      reporterUserId: bob, reportedUserId: alice, category: "harassment", description: "x", evidenceMediaIds: [] } as any)],
    ["as the inviter knows them", (db, alice, bob) => knowsEmail(db, alice, bob)],
    ["as they know the inviter", (db, alice, bob) => knowsEmail(db, bob, alice)],
    ["by a hidden profile", (db, _alice, bob) => db.collection(COLLECTIONS.PROFILES)
      .updateOne({ userId: bob }, { $set: { visibility: "hidden" } })],
    ["by a dealbreaker", (db, _alice, bob) => db.collection(COLLECTIONS.PROFILES)
      .updateOne({ userId: bob }, { $set: { ageRange: { min: 18, max: 20 } } })],
  ];
  for (const [name, separate] of ways) {
    it(`${name} cannot invite, and lose what they planned`, async () => {
      const before = await setUp();
      await separate(before.db, before.alice, before.bob);
      assert.deepEqual(await before.live.peopleToInvite(before.alice), []);
      await assert.rejects(before.plans.invite(before.alice, before.bob, null), /can't invite them right now/);

      const { db, alice, bob, plans, live, sent, agree } = await setUp();
      const at = after(60 * MINUTE);
      const id = await agree(at);
      await separate(db, alice, bob);
      sent.length = 0;
      assert.deepEqual([await plans.list(alice), await plans.list(bob)], [[], []]);
      await assert.rejects(plans.suggest(alice, id, after(DAY)), /not found/);
      await db.collection(COLLECTIONS.CALL_PLANS).updateOne({ _id: id }, { $set: { at: new Date() } });
      assert.equal(await plans.remind(), 0);
      assert.deepEqual(sent, []);
      await assert.rejects(sayHello(live, alice, bob), /no longer possible|ready to talk first/);
    });
  }

  it("cannot invite someone who does not want invitations, unless they matched", async () => {
    const { db, alice, bob, plans, live } = await setUp();
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: bob, preferences: { privacy: { callInvites: false } } });
    assert.deepEqual(await live.peopleToInvite(alice), []);
    await assert.rejects(plans.invite(alice, bob, null), /can't invite them right now/);
    await new MatchingService(db as any).matchAfterCall(alice, bob);
    assert.ok(await plans.invite(alice, bob, null));
  });

  it("lose their plans with the match", async () => {
    const { db, alice, bob, plans } = await setUp();
    const matching = new MatchingService(db as any);
    await matching.matchAfterCall(alice, bob);
    await plans.invite(alice, bob, null);
    const match = (await db.collection(COLLECTIONS.MATCHES).findOne({ participants: alice }))!;
    await matching.unmatch(bob, match._id);
    assert.deepEqual(await plans.list(alice), []);
    await assert.rejects(plans.invite(alice, bob, null), /can't invite them right now/);
  });
});

describe("people to invite", () => {
  it("need not be here, and go once invited, passed or matched", async () => {
    const { db, alice, bob, plans, live } = await setUp();
    const names = async () => (await live.peopleToInvite(alice)).map((person) => person.displayName);
    assert.deepEqual(await names(), ["Bob"]);
    await db.collection(COLLECTIONS.PASSES).insertOne({ fromUserId: alice, toUserId: bob });
    assert.deepEqual(await names(), []);
    await db.collection(COLLECTIONS.PASSES).deleteMany({});
    await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: bob }, { $set: { lastActiveAt: after(-40 * DAY) } });
    assert.deepEqual(await names(), [], "left long ago");
    await db.collection(COLLECTIONS.PROFILES).updateOne({ userId: bob }, { $set: { lastActiveAt: new Date() } });
    await plans.invite(alice, bob, null);
    assert.deepEqual(await names(), []);
  });
});

describe("a call both agreed on", () => {
  it("reminds both ten minutes before and when it is time, once each", async () => {
    const { alice, bob, plans, titles, sent, agree } = await setUp();
    const at = after(60 * MINUTE);
    await agree(at);
    sent.length = 0;
    assert.equal(await plans.remind(after(-20 * MINUTE, +at)), 0);
    assert.equal(await plans.remind(after(-10 * MINUTE, +at)), 2);
    assert.equal(await plans.remind(after(-9 * MINUTE, +at)), 0);
    assert.equal(await plans.remind(at), 2);
    assert.equal(await plans.remind(after(MINUTE, +at)), 0);
    assert.deepEqual(titles(alice), ["Your call with Bob is in 10 minutes", "It's time for your call with Bob"]);
    assert.deepEqual(titles(bob), ["Your call with Alice is in 10 minutes", "It's time for your call with Alice"]);
  });

  it("starts only when both say hello, without either being ready to talk, and is free", async () => {
    const { db, alice, bob, plans, live, agree } = await setUp();
    await useFreeCalls(db, alice);
    const id = await agree();
    assert.equal((await live.checkIn(bob, true)).hello, null);
    await assert.rejects(sayHello(live, alice, bob), /ready to talk first/, "too early");

    await db.collection(COLLECTIONS.CALL_PLANS).updateOne({ _id: id }, { $set: { at: after(4 * MINUTE) } });
    assert.equal((await plans.list(alice))[0]!.canStart, true);
    const { ticket, session: none } = await sayHello(live, alice, bob);
    assert.equal(none, undefined, "nothing starts by itself");
    assert.equal(await db.collection(COLLECTIONS.LIVE_SESSIONS).countDocuments({ planId: id }), 0);
    const { hello, openUntil } = await live.checkIn(bob, true);
    assert.equal(openUntil, null);
    assert.equal(hello!.from.displayName, "Alice");

    const session = await live.answerHello(bob, new ObjectId(hello!.ticketId));
    assert.deepEqual([session.billingStatus, session.reservationIds, String(session.planId)], ["free", [], String(id)]);
    assert.equal(String(session.ticketIds[0]), String(ticket._id));
    for (const userId of [alice, bob]) await live.handleParticipantJoined({ sessionId: session.sessionId, userId });
    assert.deepEqual(await plans.list(alice), []);
    assert.equal((await db.collection(COLLECTIONS.CALL_PLANS).findOne({ _id: id }))!.status, "done");
    assert.equal(await plans.remind(after(5 * MINUTE)), 0);
    assert.equal((await live.allowance(bob)).left, 5, "not one of the free calls of the day");
  });

  it("starts at once when both say hello at the same time", async () => {
    const { db, alice, bob, live, agree } = await setUp();
    const id = await agree();
    await db.collection(COLLECTIONS.CALL_PLANS).updateOne({ _id: id }, { $set: { at: new Date() } });
    await sayHello(live, alice, bob);
    assert.ok((await sayHello(live, bob, alice)).session);
  });

  it("does not open the door to anyone else", async () => {
    const { db, alice, bob, live, agree } = await setUp();
    const id = await agree();
    await db.collection(COLLECTIONS.CALL_PLANS).updateOne({ _id: id }, { $set: { at: new Date() } });
    const eve = new ObjectId();
    await db.collection(COLLECTIONS.PROFILES).insertOne(createProfile(eve, "Eve", "serious", []));
    await approvePhoto(db, eve);
    await live.setAvailability(eve, 30);
    await assert.rejects(sayHello(live, eve, bob), /not here any more/);
  });

  it("can be called off, which the other one hears about", async () => {
    const { alice, bob, plans, titles, agree } = await setUp();
    const id = await agree();
    await plans.end(alice, id);
    assert.deepEqual(titles(bob).at(-1), "Alice can't make your call");
    assert.deepEqual(await plans.list(bob), []);
    assert.ok(await plans.invite(alice, bob, null), "and they can find another time");
  });

  it("is called off by a break and by deleting the account", async () => {
    const first = await setUp();
    await first.agree();
    await first.plans.leaveAll(first.bob);
    assert.equal(first.titles(first.alice).at(-1), "Bob can't make your call");

    const { db, alice, bob, plans, agree } = await setUp();
    await agree();
    await db.collection(COLLECTIONS.USERS).insertOne({ _id: bob, email: "b@delta.test", status: "active" });
    await new AccountService(db as any).erase(bob, async () => {});
    assert.deepEqual(await plans.list(alice), []);
    assert.equal(await db.collection(COLLECTIONS.CALL_PLANS).countDocuments(), 0);
  });

  it("is over half an hour after its time, like an invitation nobody answered", async () => {
    const { db, alice, bob, plans, agree } = await setUp();
    const at = after(60 * MINUTE);
    await agree(at);
    const late = after(31 * MINUTE, +at);
    assert.deepEqual(await plans.list(alice, late), []);
    await plans.remind(late);
    assert.equal(await db.collection(COLLECTIONS.CALL_PLANS).countDocuments({ status: "expired" }), 1);
    assert.ok(await plans.invite(alice, bob, null, late), "nobody showed up, so they can try again");
    await plans.remind(after(8 * DAY, +late));
    assert.equal(await db.collection(COLLECTIONS.CALL_PLANS).countDocuments({ live: true }), 0);
  });
});
