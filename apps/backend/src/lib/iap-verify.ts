import { createSign, verify, X509Certificate } from "node:crypto";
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

export async function verifyPurchaseWithProviders(
  input: PurchaseVerifyInput,
  deps: PurchaseVerifyDeps = {},
): Promise<void> {
  if (!input.receipt.trim()) {
    throw new ValidationError("Purchase receipt is required");
  }

  const skipProvider =
    deps.skipProvider ??
    (env.APP_ENV !== "production" && env.IAP_SKIP_PROVIDER_VERIFY);
  if (skipProvider) {
    return;
  }

  if (input.platform === "ios") {
    // StoreKit 2 sends a signed transaction, older versions a receipt.
    if (input.receipt.split(".").length === 3) {
      verifyAppleTransaction(input, deps.appleRoot ?? APPLE_ROOT);
      return;
    }
    await verifyAppleReceipt(input, deps.fetchImpl ?? fetch);
    return;
  }

  await verifyGooglePlayPurchase(input, deps.fetchImpl ?? fetch);
}

/** Checks a StoreKit 2 transaction, which Apple signed. Needs no network. */
function verifyAppleTransaction(input: PurchaseVerifyInput, trustedRoot: string): void {
  const [header, body, signature] = input.receipt.split(".") as [string, string, string];
  let transaction: {
    transactionId?: string;
    productId?: string;
    bundleId?: string;
    signedDate?: number;
    revocationDate?: number;
  };
  let genuine = false;
  try {
    const { alg, x5c } = JSON.parse(Buffer.from(header, "base64url").toString());
    transaction = JSON.parse(Buffer.from(body, "base64url").toString());
    const [leaf, intermediate, root] = (x5c as string[]).map(
      (der) => new X509Certificate(Buffer.from(der, "base64")),
    ) as [X509Certificate, X509Certificate, X509Certificate];
    const signedAt = transaction.signedDate ?? 0;
    genuine =
      alg === "ES256" &&
      x5c.length === 3 &&
      root.fingerprint256 === trustedRoot &&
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
  if (
    transaction.bundleId !== env.APPLE_BUNDLE_ID ||
    transaction.productId !== input.productId ||
    transaction.transactionId !== input.transactionId
  ) {
    throw new ValidationError("Apple purchase does not match the product or transaction");
  }
  if (transaction.revocationDate) throw new ValidationError("Apple refunded this purchase");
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

async function verifyGooglePlayPurchase(
  input: PurchaseVerifyInput,
  fetchImpl: FetchLike,
): Promise<void> {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME;
  const serviceAccountJson = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  const token = input.purchaseToken || input.receipt;

  if (!packageName || !serviceAccountJson) {
    throw new ExternalServiceError(
      "Google Play Billing",
      "GOOGLE_PLAY_PACKAGE_NAME and GOOGLE_PLAY_SERVICE_ACCOUNT_JSON are required",
    );
  }

  if (!token.trim()) {
    throw new ValidationError("Google Play purchase token is required");
  }

  const accessToken = await googleAccessToken(serviceAccountJson, fetchImpl);
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
    `${encodeURIComponent(packageName)}/purchases/products/` +
    `${encodeURIComponent(input.productId)}/tokens/${encodeURIComponent(token)}`;

  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new ExternalServiceError(
      "Google Play Billing",
      `Google Play rejected the purchase (HTTP ${response.status})`,
    );
  }

  const body = (await response.json()) as {
    purchaseState?: number;
    orderId?: string;
  };

  if (body.purchaseState !== 0) {
    throw new ValidationError("Google Play purchase is not completed");
  }
}

async function googleAccessToken(
  serviceAccountJson: string,
  fetchImpl: FetchLike,
): Promise<string> {
  let serviceAccount: { client_email?: string; private_key?: string };
  try {
    serviceAccount = JSON.parse(serviceAccountJson) as {
      client_email?: string;
      private_key?: string;
    };
  } catch {
    throw new ExternalServiceError(
      "Google Play Billing",
      "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not valid JSON",
    );
  }

  if (!serviceAccount.client_email || !serviceAccount.private_key) {
    throw new ExternalServiceError(
      "Google Play Billing",
      "Service account JSON is missing client_email or private_key",
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${signer.sign(serviceAccount.private_key, "base64url")}`;

  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${jwt}`,
  });

  if (!response.ok) {
    throw new ExternalServiceError(
      "Google Play Billing",
      `Google OAuth token HTTP ${response.status}`,
    );
  }

  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) {
    throw new ExternalServiceError("Google Play Billing", "Google OAuth did not return a token");
  }
  return body.access_token;
}

function base64Url(value: string): string {
  return Buffer.from(value).toString("base64url");
}
