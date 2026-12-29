import { googleAccessToken, parseServiceAccount } from "./google-auth";
import { verify, X509Certificate } from "node:crypto";
import { env } from "../config/env";
import type { PurchasePlatform } from "../types/wallet";
import { ExternalServiceError, ValidationError } from "../utils/errors";

export interface PurchaseVerifyInput {
  platform: PurchasePlatform;
  receipt: string;
  productId: string;
  transactionId: string;
  purchaseToken?: string;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface PurchaseVerifyDeps {
  fetchImpl?: FetchLike;
  skipProvider?: boolean;
  /** SHA-256 of the root certificate to trust. Only tests change it. */
  appleRoot?: string;
}

/** Apple Root CA - G3, from https://www.apple.com/certificateauthority/ */
const APPLE_ROOT =
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";
/**
 * Extensions Apple puts in the certificates it signs purchases with
 * (1.2.840.113635.100.6.11.1 and .6.2.1). Its developer certificates lead to
 * the same root, so the chain alone proves nothing.
 */
const RECEIPT_SIGNING = Buffer.from("060a2a864886f76364060b01", "hex");
const APPLE_INTERMEDIATE = Buffer.from("060a2a864886f76364060201", "hex");

/** Only for development: takes the app's word for it. */
export const skipsStores = (deps: PurchaseVerifyDeps = {}) =>
  deps.skipProvider ?? (env.APP_ENV !== "production" && env.IAP_SKIP_PROVIDER_VERIFY);

/** Test purchases cost nothing, so they do not count as sales. */
export async function verifyPurchaseWithProviders(
  input: PurchaseVerifyInput,
  deps: PurchaseVerifyDeps = {},
): Promise<{ sandbox: boolean }> {
  if (!input.receipt.trim()) {
    throw new ValidationError("Purchase receipt is required");
  }

  if (skipsStores(deps)) return { sandbox: false };

  if (input.platform === "ios") {
    // StoreKit 2 sends a signed transaction, older versions a receipt.
    if (input.receipt.split(".").length === 3) {
      return { sandbox: verifyAppleTransaction(input, deps).environment === "Sandbox" };
    }
    await verifyAppleReceipt(input, deps.fetchImpl ?? fetch);
    return { sandbox: false };
  }

  return { sandbox: await verifyGooglePlayPurchase(input, deps) };
}

/** What Apple signs about a purchase. Dates are in milliseconds. */
export interface AppleTransaction {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  bundleId: string;
  purchaseDate: number;
  expiresDate?: number;
  revocationDate?: number;
  /** 1 is the introductory offer */
  offerType?: number;
  environment?: string;
  price?: number;
  currency?: string;
}

/** Reads something that Apple signed. Needs no network. */
export function readApple<T>(signed: string, deps: PurchaseVerifyDeps = {}): T {
  let payload: T & { signedDate?: number };
  let genuine = false;
  try {
    const [header, body, signature] = signed.split(".") as [string, string, string];
    const { alg, x5c } = JSON.parse(Buffer.from(header, "base64url").toString());
    payload = JSON.parse(Buffer.from(body, "base64url").toString());
    const [leaf, intermediate, root] = (x5c as string[]).map(
      (der) => new X509Certificate(Buffer.from(der, "base64")),
    ) as [X509Certificate, X509Certificate, X509Certificate];
    const signedAt = payload.signedDate ?? 0;
    genuine =
      alg === "ES256" &&
      x5c.length === 3 &&
      root.fingerprint256 === (deps.appleRoot ?? APPLE_ROOT) &&
      intermediate.verify(root.publicKey) &&
      leaf.verify(intermediate.publicKey) &&
      intermediate.ca &&
      leaf.raw.includes(RECEIPT_SIGNING) &&
      intermediate.raw.includes(APPLE_INTERMEDIATE) &&
      [leaf, intermediate, root].every(
        (cert) => Date.parse(cert.validFrom) <= signedAt && signedAt <= Date.parse(cert.validTo),
      ) &&
      verify(
        "sha256",
        Buffer.from(`${header}.${body}`),
        { key: leaf.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      );
  } catch {
    throw new ValidationError("Apple purchase could not be read");
  }
  if (!genuine) throw new ValidationError("Apple purchase is not genuine");
  return payload;
}

/** A purchase in our own app. It may have been refunded since. */
export function appleTransaction(signed: string, deps: PurchaseVerifyDeps = {}): AppleTransaction {
  const transaction = readApple<AppleTransaction>(signed, deps);
  if (transaction.bundleId !== env.APPLE_BUNDLE_ID) {
    throw new ValidationError("Apple purchase does not match the app");
  }
  return transaction;
}

function verifyAppleTransaction(
  input: PurchaseVerifyInput, deps: PurchaseVerifyDeps,
): AppleTransaction {
  const transaction = appleTransaction(input.receipt, deps);
  if (
    transaction.productId !== input.productId ||
    transaction.transactionId !== input.transactionId
  ) {
    throw new ValidationError("Apple purchase does not match the product or transaction");
  }
  if (transaction.revocationDate) throw new ValidationError("Apple refunded this purchase");
  return transaction;
}

async function verifyAppleReceipt(
  input: PurchaseVerifyInput,
  fetchImpl: FetchLike,
): Promise<void> {
  if (!env.APPLE_IAP_SHARED_SECRET) {
    throw new ExternalServiceError(
      "Apple IAP",
      "APPLE_IAP_SHARED_SECRET is not configured",
    );
  }

  const payload = {
    "receipt-data": input.receipt,
    password: env.APPLE_IAP_SHARED_SECRET,
    "exclude-old-transactions": true,
  };

  let body = await postApple(
    "https://buy.itunes.apple.com/verifyReceipt",
    payload,
    fetchImpl,
  );
  if (body.status === 21007) {
    body = await postApple(
      "https://sandbox.itunes.apple.com/verifyReceipt",
      payload,
      fetchImpl,
    );
  }

  if (body.status !== 0) {
    throw new ExternalServiceError(
      "Apple IAP",
      `Apple rejected the receipt (status ${body.status})`,
    );
  }

  const receipts = [
    ...(Array.isArray(body.latest_receipt_info) ? body.latest_receipt_info : []),
    ...(Array.isArray(body.receipt?.in_app) ? body.receipt.in_app : []),
  ];
  const match = receipts.find(
    (entry) =>
      entry.product_id === input.productId &&
      (entry.transaction_id === input.transactionId ||
        entry.original_transaction_id === input.transactionId),
  );

  if (!match) {
    throw new ValidationError("Apple receipt does not match the product or transaction");
  }
}

async function postApple(
  url: string,
  payload: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<{
  status: number;
  latest_receipt_info?: Array<{
    product_id?: string;
    transaction_id?: string;
    original_transaction_id?: string;
  }>;
  receipt?: {
    in_app?: Array<{
      product_id?: string;
      transaction_id?: string;
      original_transaction_id?: string;
    }>;
  };
}> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new ExternalServiceError(
      "Apple IAP",
      `Apple verifyReceipt HTTP ${response.status}`,
    );
  }

  return (await response.json()) as {
    status: number;
    latest_receipt_info?: Array<{
      product_id?: string;
      transaction_id?: string;
      original_transaction_id?: string;
    }>;
    receipt?: {
      in_app?: Array<{
        product_id?: string;
        transaction_id?: string;
        original_transaction_id?: string;
      }>;
    };
  };
}

export const canAskGooglePlay = () =>
  Boolean(env.GOOGLE_PLAY_PACKAGE_NAME && env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);

/** Asks Google Play about purchases. Undefined when it does not know them (any more). */
export async function googlePlay<T>(
  path: string, deps: PurchaseVerifyDeps = {},
): Promise<T | undefined> {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME;
  const serviceAccountJson = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!packageName || !serviceAccountJson) {
    throw new ExternalServiceError(
      "Google Play Billing",
      "GOOGLE_PLAY_PACKAGE_NAME and GOOGLE_PLAY_SERVICE_ACCOUNT_JSON are required",
    );
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const accessToken = await googleAccessToken(
    parseServiceAccount(serviceAccountJson, "Google Play Billing"),
    "https://www.googleapis.com/auth/androidpublisher",
    "Google Play Billing",
    fetchImpl,
  );
  const response = await fetchImpl(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
      `${encodeURIComponent(packageName)}/purchases/${path}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (response.status === 404 || response.status === 410) return undefined;
  if (!response.ok) {
    throw new ExternalServiceError(
      "Google Play Billing",
      `Google Play rejected the purchase (HTTP ${response.status})`,
    );
  }
  return (await response.json()) as T;
}

/** Returns whether it was a test purchase. */
async function verifyGooglePlayPurchase(
  input: PurchaseVerifyInput, deps: PurchaseVerifyDeps,
): Promise<boolean> {
  const token = input.purchaseToken || input.receipt;
  if (!token.trim()) {
    throw new ValidationError("Google Play purchase token is required");
  }
  const purchase = await googlePlay<{ purchaseState?: number; purchaseType?: number }>(
    `products/${encodeURIComponent(input.productId)}/tokens/${encodeURIComponent(token)}`, deps);
  if (!purchase) {
    throw new ExternalServiceError("Google Play Billing", "Google Play does not know this purchase");
  }
  if (purchase.purchaseState !== 0) {
    throw new ValidationError("Google Play purchase is not completed");
  }
  return purchase.purchaseType === 0;
}
