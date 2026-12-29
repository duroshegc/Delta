import "./helpers/env.ts";

import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { env } from "../src/config/env.ts";
import { buyPerk } from "../src/lib/discovery-perks.ts";
import { InsightsService } from "../src/lib/insights-service.ts";
import { getLikeAllowance } from "../src/lib/like-allowance.ts";
import { hasFilters, hasFreeBoost, planOf, seesLikes } from "../src/lib/plans.ts";
import { SubscriptionService } from "../src/lib/subscription-service.ts";
import { setTravel, trip } from "../src/lib/travel.ts";
import { WalletService } from "../src/lib/wallet-service.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import type { Profile } from "../src/types/profile.ts";
import { InMemoryDb } from "./helpers/in-memory-db.ts";

const DAY = 86_400_000;
const chain = JSON.parse(readFileSync(new URL("./helpers/apple-chain.json", import.meta.url), "utf8"));
const key = createPrivateKey({ key: Buffer.from(chain.key, "base64"), type: "pkcs8", format: "der" });

/** Signs like Apple does. */
function apple(payload: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const text = `${part({ alg: "ES256", x5c: chain.x5c })}.${part({ signedDate: Date.now(), ...payload })}`;
  return `${text}.${sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

async function setUp(deps: object = {}) {
  const db = new InMemoryDb();
  const member = async (name: string) => {
    const _id = new ObjectId();
    await db.collection(COLLECTIONS.USERS).insertOne({ _id, status: "active", createdAt: new Date() });
    await db.collection(COLLECTIONS.PROFILES).insertOne({
      userId: _id, displayName: name, verificationStatus: "verified", visibility: "active",
      location: { type: "Point", coordinates: [0, 0] },
    });
    return _id;
  };
  const service = new SubscriptionService(db as any, { skipProvider: false, appleRoot: chain.root, ...deps });
  const wallets = new WalletService(db as any);
  return {
    db, member, service, wallets,
    balance: async (id: ObjectId) => (await wallets.getWallet(id)).wallet.balance,
    profile: async (id: ObjectId) =>
      (await db.collection(COLLECTIONS.PROFILES).findOne({ userId: id })) as unknown as Profile,
  };
}

const PLUS = "com.delta.plus.monthly";
const PRO = "com.delta.pro.monthly";

function month(id: string, productId: string, start: number, extra: object = {}) {
  return {
    transactionId: id, originalTransactionId: "sub-1", productId, bundleId: env.APPLE_BUNDLE_ID,
    purchaseDate: start, expiresDate: start + 30 * DAY, environment: "Production", ...extra,
  };
}

const notify = (type: string, transaction: object, renewal?: object) =>
  apple({
    notificationType: type,
    data: {
      signedTransactionInfo: apple(transaction),
      ...(renewal ? { signedRenewalInfo: apple(renewal) } : {}),
    },
  });

describe("Apple subscriptions", () => {
  const start = Date.now() - DAY;
  const confirm = (service: SubscriptionService, userId: ObjectId, transaction: any) =>
    service.confirm({
      userId, platform: "ios", productId: transaction.productId,
      transactionId: transaction.transactionId, receipt: apple(transaction),
    });

  it("unlocks what a plan includes, and nothing more", async () => {
    const { db, member, service, balance, profile } = await setUp();
    const [ann, ben] = [await member("Ann"), await member("Ben")];
    await confirm(service, ann, month("t1", PLUS, start));
    const plus = await profile(ann);
    assert.equal(planOf(plus)?.name, "Delta Plus");
    assert.deepEqual([hasFilters(plus), seesLikes(plus), hasFreeBoost(plus)], [true, true, false]);
    const likes = async (id: ObjectId) =>
      (await getLikeAllowance(db.collection(COLLECTIONS.LIKES) as any, id, await profile(id))).limit;
    assert.equal(await likes(ann), 2 * (await likes(ben)));
    assert.equal(await balance(ann), 30);

    await db.collection(COLLECTIONS.PASSES).insertOne(
      { fromUserId: ann, toUserId: ben, passedAt: new Date() });
    await buyPerk(db as any, ann, { perk: "undo", agreedCost: 0, requestId: "undo-once" });
    await buyPerk(db as any, ann, { perk: "undo", agreedCost: 0, requestId: "undo-once" });
    assert.equal(await balance(ann), 30);
    await assert.rejects(
      buyPerk(db as any, ann, { perk: "boost", agreedCost: 0, requestId: "boost-1" }), /current price/);
    await assert.rejects(
      buyPerk(db as any, ben, { perk: "undo", agreedCost: 0, requestId: "undo-ben" }), /current price/);
    await assert.rejects(setTravel(db as any, ann, {
      destination: { city: "Lisbon", country: "PT", latitude: 38.7, longitude: -9.1 },
      agreedCost: 0, requestId: "trip-ann",
    }), /price first/);
  });

  it("gives Pro delts with each payment, one boost a week and trips", async () => {
    const { db, member, service, balance, profile } = await setUp();
    const ann = await member("Ann");
    await confirm(service, ann, month("t1", PRO, start));
    await confirm(service, ann, month("t1", PRO, start));
    assert.equal(await balance(ann), 130);

    const boost = (id: string, cost: number, now?: Date) =>
      buyPerk(db as any, ann, { perk: "boost", agreedCost: cost, requestId: id }, now);
    await boost("boost-1", 0);
    assert.equal(await balance(ann), 130);
    const later = new Date(Date.now() + 2 * 3_600_000);
    await assert.rejects(boost("boost-2", 0, later), /current price/);
    await boost("boost-2", 15, later);
    assert.equal(await balance(ann), 115);
    assert.equal(hasFreeBoost(await profile(ann), new Date(Date.now() + 8 * DAY)), true);

    await setTravel(db as any, ann, {
      destination: { city: "Lisbon", country: "PT", latitude: 38.7, longitude: -9.1 },
      agreedCost: 0, requestId: "trip-ann",
    });
    assert.equal(trip(await profile(ann))?.city, "Lisbon");

    // The next month arrives from Apple. The trip goes on.
    const next = month("t2", PRO, start + 30 * DAY);
    await service.appleNotification(notify("DID_RENEW", next, { autoRenewStatus: 1 }));
    await service.appleNotification(notify("DID_RENEW", next, { autoRenewStatus: 1 }));
    assert.equal(await balance(ann), 215);
    const { plan, travelUntil } = await profile(ann);
    assert.ok(+plan!.until > start + 59 * DAY);
    assert.deepEqual(travelUntil, plan!.until);
    // The receipt of the first month comes late and changes nothing.
    await confirm(service, ann, month("t1", PRO, start));
    assert.deepEqual((await profile(ann)).plan, plan);
  });

  it("runs until the end after cancelling, and then stops", async () => {
    const { member, service, profile } = await setUp();
    const ann = await member("Ann");
    const paid = month("t1", PLUS, start);
    await confirm(service, ann, paid);
    await service.appleNotification(
      notify("DID_CHANGE_RENEWAL_STATUS", paid, { autoRenewStatus: 0 }));
    assert.equal((await service.current(ann))?.renews, false);
    assert.equal((await profile(ann)).plan?.tier, "plus");
    await service.check(new Date(paid.expiresDate + 1000));
    assert.equal((await profile(ann)).plan, undefined);
  });

  it("ends a refunded plan with what came with it, and no old receipt brings it back", async () => {
    const { db, member, service, balance, profile } = await setUp();
    const ann = await member("Ann");
    const paid = month("t1", PRO, start);
    await confirm(service, ann, paid);
    await setTravel(db as any, ann, {
      destination: { city: "Lisbon", country: "PT", latitude: 38.7, longitude: -9.1 },
      agreedCost: 0, requestId: "trip-ann",
    });
    const refund = notify("REFUND", { ...paid, revocationDate: Date.now() });
    await service.appleNotification(refund);
    await service.appleNotification(refund);
    assert.equal(await balance(ann), 30);
    assert.equal((await profile(ann)).plan, undefined);
    assert.equal(trip(await profile(ann), new Date(Date.now() + 1000)), undefined);
    await confirm(service, ann, paid);
    await service.appleNotification(notify("DID_RENEW", paid, { autoRenewStatus: 1 }));
    assert.equal((await profile(ann)).plan, undefined);
    assert.equal(await balance(ann), 30);

    await service.appleNotification(notify("REFUND_REVERSED", paid));
    assert.equal((await profile(ann)).plan?.tier, "pro");
    assert.equal(await balance(ann), 130);
  });

  it("belongs to one account, until that one is deleted", async () => {
    const { db, member, service, profile } = await setUp();
    const [ann, ben] = [await member("Ann"), await member("Ben")];
    await confirm(service, ann, month("t1", PRO, start));
    await assert.rejects(confirm(service, ben, month("t1", PRO, start)), /another Delta account/);
    await db.collection(COLLECTIONS.USERS).updateOne({ _id: ann }, { $set: { status: "deleted" } });
    await confirm(service, ben, month("t1", PRO, start));
    assert.equal((await profile(ben)).plan?.tier, "pro");
    assert.equal((await profile(ann)).plan, undefined);
  });

  it("only listens to Apple, about our own app", async () => {
    const { service } = await setUp();
    const strict = new SubscriptionService(new InMemoryDb() as any, { skipProvider: false });
    await assert.rejects(strict.appleNotification(notify("TEST", {})), /not genuine/);
    await assert.rejects(
      service.appleNotification(notify("DID_RENEW", month("t1", PRO, start, { bundleId: "other.app" }))),
      /does not match the app/);
    await service.appleNotification(apple({ notificationType: "TEST", data: {} }));
  });
});

describe("refunded delts", () => {
  const start = Date.now() - DAY;

  it("leaves a debt when they were spent, which blocks what costs delts", async () => {
    const { db, member, service, wallets, balance } = await setUp();
    const ann = await member("Ann");
    await wallets.creditPurchase({
      userId: ann, platform: "ios", productId: "com.delta.tokens.100", transactionId: "buy-1",
      receipt: "receipt", idempotencyKey: "purchase-buy-1",
    });
    for (const [i, perk] of (["filters", "reveal", "boost"] as const).entries()) {
      await buyPerk(db as any, ann, { perk, agreedCost: [10, 10, 15][i]!, requestId: `request-${i}` });
    }
    assert.equal(await balance(ann), 105);
    await db.collection(COLLECTIONS.WALLETS).updateOne({ userId: ann }, { $inc: { balance: -100 } });

    const bought = { ...month("buy-1", "com.delta.tokens.100", start), expiresDate: undefined };
    const insights = () => new InsightsService(db as any).getAnalytics();
    assert.equal((await insights()).revenue.month, 4.99);
    await service.appleNotification(notify("REFUND", bought));
    await service.appleNotification(notify("REFUND", bought));
    assert.equal(await balance(ann), -105);
    await assert.rejects(
      buyPerk(db as any, ann, { perk: "likes", agreedCost: 5, requestId: "request-9" }), /You need 5/);
    const { revenue } = await insights();
    assert.deepEqual(
      [revenue.month, revenue.refunds, revenue.refunded, revenue.owingMembers], [0, 1, 4.99, 1]);

    await service.appleNotification(notify("REFUND_REVERSED", bought));
    assert.equal(await balance(ann), 5);
    assert.equal((await insights()).revenue.month, 4.99);
  });

  it("does not add a purchase that was refunded before we heard of it", async () => {
    const { member, service, wallets, balance } = await setUp();
    const ann = await member("Ann");
    await service.appleNotification(notify("REFUND", month("buy-1", "com.delta.tokens.100", start)));
    await assert.rejects(wallets.creditPurchase({
      userId: ann, platform: "ios", productId: "com.delta.tokens.100", transactionId: "buy-1",
      receipt: "receipt", idempotencyKey: "purchase-buy-1",
    }), /refunded/);
    assert.equal(await balance(ann), 30);
  });
});

describe("Google Play", () => {
  const settings = { name: env.GOOGLE_PLAY_PACKAGE_NAME, account: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON };
  before(() => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    env.GOOGLE_PLAY_PACKAGE_NAME = "app.crosswirex.delta";
    env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: "test@example.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    });
  });
  after(() => {
    env.GOOGLE_PLAY_PACKAGE_NAME = settings.name;
    env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = settings.account;
  });

  /** Google Play as we know it: subscriptions by token, and what was refunded. */
  async function play() {
    const subscriptions = new Map<string, object>();
    const voided: object[] = [];
    const fetchImpl = async (input: any) => {
      const url = String(input);
      if (url.includes("oauth2")) return Response.json({ access_token: "token" });
      if (url.includes("voidedpurchases")) return Response.json({ voidedPurchases: voided });
      const found = subscriptions.get(url.split("/").at(-1)!);
      return found ? Response.json(found) : new Response("", { status: 410 });
    };
    const base = await setUp({ fetchImpl });
    const put = (token: string, productId: string, order: string, expires: number, extra: object = {}) =>
      subscriptions.set(token, {
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [{
          productId, expiryTime: new Date(expires).toISOString(), latestSuccessfulOrderId: order,
          autoRenewingPlan: { autoRenewEnabled: true },
        }],
        ...extra,
      });
    const confirm = (userId: ObjectId, token: string, productId: string) =>
      base.service.confirm({
        userId, platform: "android", productId, transactionId: "GPA.1", receipt: "{}", purchaseToken: token,
      });
    return { ...base, subscriptions, voided, put, confirm };
  }

  const now = Date.now();
  const end = now + 30 * DAY;

  it("notices renewals, failed payments and the end by asking", async () => {
    const { member, service, balance, profile, put, confirm } = await play();
    const ann = await member("Ann");
    put("one", "delta_pro", "GPA.1", end);
    await confirm(ann, "one", "delta_pro");
    assert.equal(await balance(ann), 130);

    put("one", "delta_pro", "GPA.1..0", end + 30 * DAY);
    await service.check(new Date(end + 2 * 60_000));
    assert.equal(await balance(ann), 230);
    assert.ok(+(await profile(ann)).plan!.until > end + 29 * DAY);

    put("one", "delta_pro", "GPA.1..0", end + 30 * DAY, { subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" });
    await service.check(new Date(end + 31 * DAY));
    assert.equal((await profile(ann)).plan, undefined);
    put("one", "delta_pro", "GPA.1..1", end + 62 * DAY);
    await service.check(new Date(end + 32 * DAY));
    assert.equal((await profile(ann)).plan?.tier, "pro");
    assert.equal(await balance(ann), 330);
  });

  it("moves from Plus to Pro without keeping both, and back at the end of the month", async () => {
    const { db, member, service, balance, profile, put, confirm } = await play();
    const ann = await member("Ann");
    put("one", "delta_plus", "GPA.1", end);
    await confirm(ann, "one", "delta_plus");
    put("two", "delta_pro", "GPA.2", end + DAY, { linkedPurchaseToken: "one" });
    await confirm(ann, "two", "delta_pro");
    assert.equal((await profile(ann)).plan?.tier, "pro");
    assert.equal(await balance(ann), 130);
    const running = await db.collection(COLLECTIONS.SUBSCRIPTIONS).countDocuments({ expiresAt: { $gt: new Date() } });
    assert.equal(running, 1);

    // Down again: Pro goes on, and the order of the next plan brings no delts.
    put("three", "delta_pro", "GPA.2", end + DAY, { linkedPurchaseToken: "two" });
    await confirm(ann, "three", "delta_plus");
    assert.equal((await profile(ann)).plan?.tier, "pro");
    put("three", "delta_plus", "GPA.3", end + 31 * DAY);
    await service.check(new Date(end + DAY + 2 * 60_000));
    assert.equal((await profile(ann)).plan?.tier, "plus");
    assert.equal(await balance(ann), 130);
  });

  it("takes back refunded delts and plans once", async () => {
    const { member, service, wallets, balance, profile, put, confirm, voided, subscriptions } = await play();
    const ann = await member("Ann");
    await wallets.creditPurchase({
      userId: ann, platform: "android", productId: "delta_tokens_100", transactionId: "GPA.9",
      receipt: "{}", idempotencyKey: "purchase-GPA.9", metadata: { purchaseToken: "delts" },
    });
    put("one", "delta_pro", "GPA.1", end);
    await confirm(ann, "one", "delta_pro");
    assert.equal(await balance(ann), 240);
    voided.push({ purchaseToken: "delts", orderId: "GPA.9" }, { purchaseToken: "one", orderId: "GPA.1" });
    subscriptions.set("one", {
      ...subscriptions.get("one"), subscriptionState: "SUBSCRIPTION_STATE_EXPIRED",
    });
    await service.check();
    await service.check();
    assert.equal(await balance(ann), 30);
    assert.equal((await profile(ann)).plan, undefined);
  });

  it("refuses what was not paid", async () => {
    const { member, put, confirm } = await play();
    const ann = await member("Ann");
    await assert.rejects(confirm(ann, "unknown", "delta_plus"), /not been paid/);
    put("one", "delta_plus", "GPA.1", end, { subscriptionState: "SUBSCRIPTION_STATE_PENDING" });
    await assert.rejects(confirm(ann, "one", "delta_plus"), /not been paid/);
    await assert.rejects(confirm(ann, "one", "delta_gold"), /Unknown subscription/);
  });
});
