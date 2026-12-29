import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { InMemoryDb } from "./helpers/in-memory-db.ts";
import { WalletService } from "../src/lib/wallet-service.ts";

describe("wallet", () => {
  it("restricts live reservations to the call service and rejects reuse", async () => {
    const db = new InMemoryDb();
    const service = new WalletService(db as any);
    const request = { userId: new ObjectId(), action: "live_match" as const,
      amount: 10, idempotencyKey: "test-live-key", ttlSeconds: 120 };
    const { reservation } = await service.createReservation(request);
    await assert.rejects(service.assertManualReservation(request.userId, reservation._id), /managed by live/);
    await service.releaseReservation(request.userId, reservation._id, "cancel-live");
    await assert.rejects(service.createReservation(request), /already used/);
    assert.equal((await service.getWallet(request.userId)).wallet.balance, 30);
  });

  it("starts everyone with 30 delts, once", async () => {
    const db = new InMemoryDb();
    const userId = new ObjectId();
    const walletService = new WalletService(db as any);
    await walletService.ensureWallet(userId);
    const { wallet, ledgerBalance, transactions } = await walletService.getWallet(userId);

    assert.equal(wallet.balance, 30);
    assert.equal(ledgerBalance, 30);
    assert.equal(transactions.length, 1);
    assert.ok(wallet.nextAllowanceAt! > new Date());
  });

  it("credits purchases idempotently and reports ledger balance", async () => {
    const db = new InMemoryDb();
    const userId = new ObjectId();
    const walletService = new WalletService(db as any);

    const first = await walletService.creditPurchase({
      userId,
      platform: "ios",
      productId: "com.delta.tokens.100",
      transactionId: "txn-1",
      receipt: "receipt",
      idempotencyKey: "purchase-key-1",
    });
    const second = await walletService.creditPurchase({
      userId,
      platform: "ios",
      productId: "com.delta.tokens.100",
      transactionId: "txn-1",
      receipt: "receipt",
      idempotencyKey: "purchase-key-1",
    });
    const summary = await walletService.getWallet(userId);

    assert.equal(first.wallet.balance, 140);
    assert.equal(second.wallet.balance, 140);
    assert.equal(summary.transactions.length, 2);
    assert.equal(summary.ledgerBalance, 140);
  });

  it("credits a store purchase once even under a new idempotency key", async () => {
    const db = new InMemoryDb();
    const owner = new ObjectId();
    const attacker = new ObjectId();
    const walletService = new WalletService(db as any);
    const purchase = {
      platform: "ios" as const,
      productId: "com.delta.tokens.100",
      transactionId: "txn-replay",
      receipt: "receipt",
    };

    await walletService.creditPurchase({
      ...purchase,
      userId: owner,
      idempotencyKey: "replay-key-1",
    });
    const retried = await walletService.creditPurchase({
      ...purchase,
      userId: owner,
      idempotencyKey: "replay-key-2",
    });
    await assert.rejects(
      () =>
        walletService.creditPurchase({
          ...purchase,
          userId: attacker,
          idempotencyKey: "replay-key-3",
        }),
      /already been credited/,
    );

    assert.equal(retried.wallet.balance, 140);
    assert.equal((await walletService.getWallet(owner)).transactions.length, 2);
    assert.equal((await walletService.getWallet(attacker)).wallet.balance, 30);
  });

  it("reserves, settles, and refunds tokens with idempotent ledger entries", async () => {
    const db = new InMemoryDb();
    const userId = new ObjectId();
    const walletService = new WalletService(db as any);

    await walletService.creditPurchase({
      userId,
      platform: "android",
      productId: "delta_tokens_250",
      transactionId: "txn-2",
      receipt: "receipt",
      idempotencyKey: "purchase-key-2",
    });

    const reservation = await walletService.createReservation({
      userId,
      amount: 10,
      action: "live_match",
      sessionId: "session-1",
      idempotencyKey: "reserve-key-1",
      ttlSeconds: 900,
    });

    assert.equal(reservation.wallet.balance, 295);
    assert.equal(reservation.wallet.reservedBalance, 10);

    const settled = await walletService.settleReservation(
      userId,
      reservation.reservation._id,
      "settle-key-1",
    );
    const settledAgain = await walletService.settleReservation(
      userId,
      reservation.reservation._id,
      "settle-key-1",
    );

    assert.equal(settled.wallet.balance, 295);
    assert.equal(settled.wallet.reservedBalance, 0);
    assert.equal(settled.wallet.lifetimeSpent, 10);
    assert.equal(settledAgain.wallet.balance, 295);

    const secondReservation = await walletService.createReservation({
      userId,
      amount: 5,
      action: "super_like",
      idempotencyKey: "reserve-key-2",
      ttlSeconds: 900,
    });
    const refunded = await walletService.releaseReservation(
      userId,
      secondReservation.reservation._id,
      "refund-key-1",
    );

    assert.equal(refunded.wallet.balance, 295);
    assert.equal(refunded.wallet.reservedBalance, 0);

    const summary = await walletService.getWallet(userId, 20);
    assert.equal(summary.wallet.balance, 295);
    assert.equal(summary.ledgerBalance, 295);
  });
});

// Made with Bob
