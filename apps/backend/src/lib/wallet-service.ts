/**
 * Wallet Service
 * Ledger-backed token wallet operations.
 */

import { ObjectId, type ClientSession, type Collection, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type {
  PurchasePlatform,
  TokenPackage,
  TokenReservation,
  Wallet,
  WalletTransaction,
} from "../types/wallet";
import { ALLOWANCE_INTERVAL_MS, TOKEN_PACKAGES, WELCOME_DELTS } from "../types/wallet";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../utils/errors";
import { verifyPurchaseWithProviders } from "./iap-verify";

interface CreditPurchaseInput {
  userId: ObjectId;
  platform: PurchasePlatform;
  productId: string;
  transactionId: string;
  receipt: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}

interface CreateReservationInput {
  userId: ObjectId;
  amount: number;
  action: TokenReservation["action"];
  sessionId?: string;
  idempotencyKey: string;
  ttlSeconds: number;
}

export class WalletService {
  private walletsCollection: Collection<Wallet>;
  private transactionsCollection: Collection<WalletTransaction>;
  private reservationsCollection: Collection<TokenReservation>;

  constructor(private db: Db) {
    this.walletsCollection = db.collection<Wallet>(COLLECTIONS.WALLETS);
    this.transactionsCollection = db.collection<WalletTransaction>(
      COLLECTIONS.WALLET_TRANSACTIONS,
    );
    this.reservationsCollection = db.collection<TokenReservation>(
      COLLECTIONS.TOKEN_RESERVATIONS,
    );
  }

  getPackages(): TokenPackage[] {
    return TOKEN_PACKAGES;
  }

  async getWallet(
    userId: ObjectId,
    historyLimit = 20,
  ): Promise<{
    wallet: Wallet;
    transactions: WalletTransaction[];
    ledgerBalance: number;
  }> {
    const wallet = await this.ensureWallet(userId);
    const transactions = await this.transactionsCollection
      // Leaves out extras that were part of a plan.
      .find({ userId, $or: [{ type: { $ne: "perk" } }, { amount: { $ne: 0 } }] })
      .sort({ createdAt: -1, _id: -1 })
      .limit(historyLimit)
      .toArray();
    const ledgerBalance = await this.calculateLedgerBalance(userId);

    return { wallet, transactions, ledgerBalance };
  }

  async creditPurchase(input: CreditPurchaseInput): Promise<{
    wallet: Wallet;
    transaction: WalletTransaction;
    package: TokenPackage;
  }> {
    const existing = await this.transactionsCollection.findOne({
      idempotencyKey: input.idempotencyKey,
    });

    if (existing) {
      if (!existing.userId.equals(input.userId)) {
        throw new ConflictError("Purchase has already been credited");
      }
      const wallet = await this.ensureWallet(input.userId);
      const tokenPackage = this.getPackageForPlatformProduct(
        input.platform,
        existing.productId || input.productId,
      );
      return { wallet, transaction: existing, package: tokenPackage };
    }

    const tokenPackage = this.getPackageForPlatformProduct(
      input.platform,
      input.productId,
    );
    const purchaseToken =
      typeof input.metadata?.purchaseToken === "string"
        ? input.metadata.purchaseToken
        : undefined;
    // One provider purchase can only ever be credited once, whatever idempotency key the client sends.
    const providerReference =
      input.platform === "android"
        ? `android:${purchaseToken || input.receipt}`
        : `ios:${input.transactionId}`;

    const alreadyCredited = await this.transactionsCollection.findOne({
      providerReference,
    });
    if (alreadyCredited) {
      if (!alreadyCredited.userId.equals(input.userId)) {
        throw new ConflictError("Purchase has already been credited");
      }
      const wallet = await this.ensureWallet(input.userId);
      return { wallet, transaction: alreadyCredited, package: tokenPackage };
    }

    const { sandbox } = await verifyPurchaseWithProviders({
      platform: input.platform,
      receipt: input.receipt,
      productId: input.productId,
      transactionId: input.transactionId,
      purchaseToken,
    });
    if (await this.db.collection<{ _id: string }>(COLLECTIONS.STORE_REFUNDS)
      .findOne({ _id: providerReference })) {
      throw new ValidationError("The store refunded this purchase");
    }

    const totalTokens = tokenPackage.tokens + tokenPackage.bonusTokens;
    const now = new Date();
    await this.ensureWallet(input.userId);

    const ledger = await this.insertLedger({
      userId: input.userId,
      type: "purchase",
      status: "completed",
      amount: totalTokens,
      paidAmount: tokenPackage.tokens,
      bonusAmount: tokenPackage.bonusTokens,
      balanceAfter: 0,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.transactionId,
      providerReference,
      platform: input.platform,
      productId: input.productId,
      metadata: {
        ...input.metadata,
        packageId: tokenPackage.id,
        priceCents: tokenPackage.priceCents,
        currency: tokenPackage.currency,
        ...(sandbox ? { sandbox } : {}),
      },
    });

    if (!ledger.created) {
      if (!ledger.transaction.userId.equals(input.userId)) {
        throw new ConflictError("Purchase has already been credited");
      }
      const existingWallet = await this.ensureWallet(input.userId);
      return {
        wallet: existingWallet,
        transaction: ledger.transaction,
        package: tokenPackage,
      };
    }

    const wallet = await this.walletsCollection.findOneAndUpdate(
      { userId: input.userId },
      {
        $inc: {
          balance: totalTokens,
          paidBalance: tokenPackage.tokens,
          bonusBalance: tokenPackage.bonusTokens,
          lifetimePurchased: totalTokens,
        },
        $set: {
          lastRechargeAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );

    if (!wallet) {
      throw new NotFoundError("Wallet");
    }

    await this.transactionsCollection.updateOne(
      { _id: ledger.transaction._id },
      { $set: { balanceAfter: wallet.balance, updatedAt: now } },
    );

    return {
      wallet,
      transaction: { ...ledger.transaction, balanceAfter: wallet.balance },
      package: tokenPackage,
    };
  }

  async createReservation(input: CreateReservationInput): Promise<{
    wallet: Wallet;
    reservation: TokenReservation;
    transaction: WalletTransaction;
  }> {
    const existingReservation = await this.reservationsCollection.findOne({
      idempotencyKey: input.idempotencyKey,
    });

    if (existingReservation) {
      if (!existingReservation.userId.equals(input.userId) || existingReservation.action !== input.action ||
          existingReservation.amount !== input.amount || input.action === "live_match") {
        throw new ConflictError("Reservation key already used");
      }
      const wallet = await this.ensureWallet(input.userId);
      const transaction = await this.transactionsCollection.findOne({
        reservationId: existingReservation._id,
        type: "reservation",
      });
      if (!transaction) {
        throw new ConflictError("Reservation exists without ledger transaction");
      }
      return { wallet, reservation: existingReservation, transaction };
    }

    await this.ensureWallet(input.userId);
    return this.db.client.withSession((session) => session.withTransaction(async () => {
      const now = new Date();
      const reservation: TokenReservation = {
        _id: new ObjectId(), userId: input.userId, amount: input.amount, status: "active",
        sessionId: input.sessionId, action: input.action, idempotencyKey: input.idempotencyKey,
        expiresAt: new Date(now.getTime() + input.ttlSeconds * 1000), createdAt: now, updatedAt: now,
      };
      await this.reservationsCollection.insertOne(reservation, { session });
      const wallet = await this.walletsCollection.findOneAndUpdate(
        { userId: input.userId, balance: { $gte: input.amount } },
        { $inc: { balance: -input.amount, reservedBalance: input.amount }, $set: { updatedAt: now } },
        { session, returnDocument: "after" },
      );
      if (!wallet) throw new ConflictError("Insufficient token balance");
      const transaction: WalletTransaction = {
        _id: new ObjectId(), userId: input.userId, type: "reservation", status: "completed",
        amount: -input.amount, balanceAfter: wallet.balance,
        idempotencyKey: `reservation:${input.idempotencyKey}`,
        reservationId: reservation._id, referenceId: input.sessionId,
        metadata: { action: input.action }, createdAt: now, updatedAt: now,
      };
      await this.transactionsCollection.insertOne(transaction, { session });
      return { wallet, reservation, transaction };
    }));
  }

  /** Only the live service may finish a call hold. */
  async assertManualReservation(userId: ObjectId, reservationId: ObjectId): Promise<void> {
    const hold = await this.reservationsCollection.findOne({ _id: reservationId, userId });
    if (!hold) throw new NotFoundError("Reservation");
    if (hold.action === "live_match") throw new ConflictError("Reservation managed by live matching");
  }

  async settleLiveHold(session: ClientSession, userId: ObjectId, reservationId: ObjectId,
    callId: string, amount: number) {
    const now = new Date();
    const hold = await this.reservationsCollection.findOneAndUpdate(
      { _id: reservationId, userId, action: "live_match", amount, status: "active" },
      { $set: { status: "settled", settledAt: now, updatedAt: now, sessionId: callId } },
      { session },
    );
    if (!hold) throw new ConflictError("Live call hold unavailable");
    const wallet = await this.walletsCollection.findOneAndUpdate(
      { userId, reservedBalance: { $gte: amount } },
      { $inc: { reservedBalance: -amount, lifetimeSpent: amount }, $set: { updatedAt: now } },
      { session, returnDocument: "after" },
    );
    if (!wallet) throw new ConflictError("Reserved token balance is unavailable");
    await this.transactionsCollection.insertOne({
      _id: new ObjectId(), userId, type: "settlement", status: "completed", amount: 0,
      balanceAfter: wallet.balance, reservationId, referenceId: callId,
      idempotencyKey: `live-session-settle:${callId}:${reservationId}`,
      metadata: { action: "live_match" }, createdAt: now, updatedAt: now,
    }, { session });
  }

  async settleReservation(
    userId: ObjectId,
    reservationId: ObjectId,
    idempotencyKey: string,
  ): Promise<{
    wallet: Wallet;
    reservation: TokenReservation;
    transaction: WalletTransaction;
  }> {
    return this.completeReservation(
      userId,
      reservationId,
      idempotencyKey,
      "settled",
    );
  }

  async releaseReservation(
    userId: ObjectId,
    reservationId: ObjectId,
    idempotencyKey: string,
  ): Promise<{
    wallet: Wallet;
    reservation: TokenReservation;
    transaction: WalletTransaction;
  }> {
    return this.completeReservation(
      userId,
      reservationId,
      idempotencyKey,
      "released",
    );
  }

  async adminAdjustBalance(input: {
    userId: ObjectId;
    amount: number;
    reason: string;
    actorId: ObjectId;
    idempotencyKey: string;
  }): Promise<{ wallet: Wallet; transaction: WalletTransaction }> {
    const existing = await this.transactionsCollection.findOne({
      idempotencyKey: input.idempotencyKey,
    });

    if (existing) {
      const wallet = await this.ensureWallet(input.userId);
      return { wallet, transaction: existing };
    }

    await this.ensureWallet(input.userId);
    const now = new Date();
    const wallet = await this.walletsCollection.findOneAndUpdate(
      {
        userId: input.userId,
        ...(input.amount < 0 ? { balance: { $gte: Math.abs(input.amount) } } : {}),
      },
      {
        $inc: {
          balance: input.amount,
          bonusBalance: input.amount > 0 ? input.amount : 0,
        },
        $set: { updatedAt: now },
      },
      { returnDocument: "after" },
    );

    if (!wallet) {
      throw new ConflictError("Insufficient token balance for adjustment");
    }

    const transaction = await this.createTransaction({
      userId: input.userId,
      type: "admin_adjustment",
      status: "completed",
      amount: input.amount,
      balanceAfter: wallet.balance,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.actorId.toString(),
      metadata: { reason: input.reason },
    });

    return { wallet, transaction };
  }

  /** Adds free delts once for each key. */
  async grant(userId: ObjectId, amount: number, key: string, reason: string): Promise<void> {
    await this.ensureWallet(userId);
    await this.db.client.withSession((session) => session.withTransaction(async () => {
      if (await this.transactionsCollection.findOne({ idempotencyKey: key }, { session })) return;
      await this.move(session, userId, { amount, bonusAmount: amount }, {
        type: "bonus", idempotencyKey: key, metadata: { reason },
      });
    }));
  }

  /**
   * After a store refunded a purchase. What was already spent leaves the balance
   * below zero, and nothing that costs delts works until it is made up.
   */
  async takeBack(credit: { providerReference: string } | { idempotencyKey: string }, now = new Date()) {
    return this.undo(credit, true, now);
  }

  /** The store changed its mind about a refund. */
  async giveBack(credit: { providerReference: string } | { idempotencyKey: string }, now = new Date()) {
    return this.undo(credit, false, now);
  }

  private undo(credit: object, refunded: boolean, now: Date): Promise<boolean> {
    return this.db.client.withSession((session) => session.withTransaction(async () => {
      // The mark makes sure that it happens once, however often the store says so.
      const found = await this.transactionsCollection.findOneAndUpdate(
        { ...credit, refundedAt: { $exists: !refunded } } as any,
        refunded
          ? { $set: { refundedAt: now, updatedAt: now } }
          : { $unset: { refundedAt: "" }, $set: { updatedAt: now } },
        { session },
      );
      if (!found) return false;
      const sign = refunded ? -1 : 1;
      await this.move(session, found.userId, {
        amount: sign * found.amount,
        paidAmount: sign * (found.paidAmount ?? 0),
        bonusAmount: sign * (found.bonusAmount ?? 0),
      }, {
        type: "store_refund",
        idempotencyKey: `store-refund:${found._id}:${refunded}:${+now}`,
        referenceId: found._id.toString(),
        metadata: { reason: refunded ? "refunded" : "refund_reversed" },
      }, found.type === "purchase" ? sign * found.amount : 0);
      return true;
    }));
  }

  private async move(
    session: ClientSession,
    userId: ObjectId,
    delts: { amount: number; paidAmount?: number; bonusAmount?: number },
    entry: Pick<WalletTransaction, "type" | "idempotencyKey" | "referenceId" | "metadata">,
    purchased = 0,
  ): Promise<void> {
    const now = new Date();
    const wallet = await this.walletsCollection.findOneAndUpdate(
      { userId },
      {
        $inc: {
          balance: delts.amount,
          paidBalance: delts.paidAmount ?? 0,
          bonusBalance: delts.bonusAmount ?? 0,
          lifetimePurchased: purchased,
        },
        $set: { updatedAt: now },
      },
      { session, returnDocument: "after" },
    );
    if (!wallet) throw new NotFoundError("Wallet");
    await this.transactionsCollection.insertOne({
      _id: new ObjectId(), userId, status: "completed", ...delts, ...entry,
      balanceAfter: wallet.balance, createdAt: now, updatedAt: now,
    }, { session });
  }

  private async completeReservation(
    userId: ObjectId,
    reservationId: ObjectId,
    idempotencyKey: string,
    nextStatus: "settled" | "released",
  ): Promise<{
    wallet: Wallet;
    reservation: TokenReservation;
    transaction: WalletTransaction;
  }> {
    const existing = await this.transactionsCollection.findOne({
      idempotencyKey,
    });

    if (existing) {
      const wallet = await this.ensureWallet(userId);
      const reservation = await this.reservationsCollection.findOne({
        _id: reservationId,
      });
      if (!reservation) {
        throw new NotFoundError("Reservation");
      }
      return { wallet, reservation, transaction: existing };
    }

    const now = new Date();
    const reservationUpdate =
      nextStatus === "settled"
        ? { status: nextStatus, settledAt: now, updatedAt: now }
        : { status: nextStatus, releasedAt: now, updatedAt: now };

    const reservation = await this.reservationsCollection.findOneAndUpdate(
      { _id: reservationId, userId, status: "active" },
      { $set: reservationUpdate },
      { returnDocument: "before" },
    );

    if (!reservation) {
      const current = await this.reservationsCollection.findOne({
        _id: reservationId,
        userId,
      });
      if (!current) {
        throw new NotFoundError("Reservation");
      }
      if (
        current.status === nextStatus ||
        (nextStatus === "released" && current.status === "settled")
      ) {
        const wallet = await this.ensureWallet(userId);
        const transaction =
          (await this.transactionsCollection.findOne({ idempotencyKey })) ||
          (await this.transactionsCollection.findOne({
            reservationId,
            type: nextStatus === "settled" ? "settlement" : "refund",
          }));
        if (!transaction) {
          throw new ConflictError(`Reservation is already ${current.status}`);
        }
        return { wallet, reservation: current, transaction };
      }
      throw new ConflictError(`Reservation is already ${current.status}`);
    }

    const walletUpdate =
      nextStatus === "settled"
        ? {
            $inc: {
              reservedBalance: -reservation.amount,
              lifetimeSpent: reservation.amount,
            },
            $set: { updatedAt: now },
          }
        : {
            $inc: {
              reservedBalance: -reservation.amount,
              balance: reservation.amount,
            },
            $set: { updatedAt: now },
          };

    const wallet = await this.walletsCollection.findOneAndUpdate(
      {
        userId,
        reservedBalance: { $gte: reservation.amount },
      },
      walletUpdate,
      { returnDocument: "after" },
    );

    if (!wallet) {
      throw new ConflictError("Reserved token balance is unavailable");
    }

    const transaction = await this.createTransaction({
      userId,
      type: nextStatus === "settled" ? "settlement" : "refund",
      status: "completed",
      amount: nextStatus === "settled" ? 0 : reservation.amount,
      balanceAfter: wallet.balance,
      idempotencyKey,
      reservationId: reservation._id,
      referenceId: reservation.sessionId,
      metadata: { action: reservation.action },
    });

    const updatedReservation = await this.reservationsCollection.findOne({
      _id: reservation._id,
    });

    if (!updatedReservation) {
      throw new NotFoundError("Reservation");
    }

    return { wallet, reservation: updatedReservation, transaction };
  }

  /** Returns the member's wallet. A new one starts with the welcome delts. */
  async ensureWallet(userId: ObjectId): Promise<Wallet> {
    const existing = await this.walletsCollection.findOne({ userId });
    if (existing) return existing;

    // Ledger first: if this stops halfway, the next call finishes the job.
    await this.insertLedger({
      userId,
      type: "bonus",
      status: "completed",
      amount: WELCOME_DELTS,
      bonusAmount: WELCOME_DELTS,
      balanceAfter: WELCOME_DELTS,
      idempotencyKey: `welcome:${userId.toString()}`,
      metadata: { reason: "welcome" },
    });

    const now = new Date();
    try {
      await this.walletsCollection.insertOne({
        userId,
        balance: WELCOME_DELTS,
        paidBalance: 0,
        bonusBalance: WELCOME_DELTS,
        reservedBalance: 0,
        lifetimePurchased: 0,
        lifetimeSpent: 0,
        freeSpendThreshold: WELCOME_DELTS,
        nextAllowanceAt: new Date(now.getTime() + ALLOWANCE_INTERVAL_MS),
        createdAt: now,
        updatedAt: now,
      } as Wallet);
    } catch (error: any) {
      // Another request opened it at the same moment.
      if (error?.code !== 11000) throw error;
    }

    const wallet = await this.walletsCollection.findOne({ userId });
    if (!wallet) {
      throw new ValidationError("Unable to initialize wallet");
    }
    return wallet;
  }

  private async createTransaction(
    transaction: Omit<WalletTransaction, "_id" | "createdAt" | "updatedAt">,
  ): Promise<WalletTransaction> {
    const inserted = await this.insertLedger(transaction);
    return inserted.transaction;
  }

  private async insertLedger(
    transaction: Omit<WalletTransaction, "_id" | "createdAt" | "updatedAt">,
  ): Promise<{ transaction: WalletTransaction; created: boolean }> {
    const now = new Date();
    try {
      const result = await this.transactionsCollection.insertOne({
        ...transaction,
        createdAt: now,
        updatedAt: now,
      } as WalletTransaction);

      const created = await this.transactionsCollection.findOne({
        _id: result.insertedId,
      });

      if (!created) {
        throw new ValidationError("Unable to create wallet transaction");
      }

      return { transaction: created, created: true };
    } catch (error: any) {
      if (error?.code === 11000) {
        const existing =
          (await this.transactionsCollection.findOne({
            idempotencyKey: transaction.idempotencyKey,
          })) ||
          (transaction.providerReference
            ? await this.transactionsCollection.findOne({
                providerReference: transaction.providerReference,
              })
            : null);
        if (existing) {
          return { transaction: existing, created: false };
        }
      }
      throw error;
    }
  }

  private async calculateLedgerBalance(userId: ObjectId): Promise<number> {
    const [result] = await this.transactionsCollection
      .aggregate<{ balance: number }>([
        {
          $match: {
            userId,
            status: "completed",
            type: { $ne: "settlement" },
          },
        },
        { $group: { _id: null, balance: { $sum: "$amount" } } },
      ])
      .toArray();

    return result?.balance || 0;
  }

  private getPackageForPlatformProduct(
    platform: PurchasePlatform,
    productId: string,
  ): TokenPackage {
    const tokenPackage = TOKEN_PACKAGES.find(
      (pkg) =>
        pkg.productId === productId || pkg.platformProductIds[platform] === productId,
    );

    if (!tokenPackage) {
      throw new ValidationError("Unknown token package");
    }

    return tokenPackage;
  }
}

// Made with Bob
