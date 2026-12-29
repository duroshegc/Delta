import "./helpers/env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { env } from "../src/config/env.ts";
import {
  verifyPurchaseWithProviders,
  type FetchLike,
} from "../src/lib/iap-verify.ts";

function appleResponse(body: unknown): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
}

const signed = JSON.parse(
  readFileSync(new URL("./helpers/apple-transactions.json", import.meta.url), "utf8"),
);

function verifySigned(receipt: string, appleRoot?: string, transactionId = "2000000001") {
  return verifyPurchaseWithProviders(
    { platform: "ios", receipt, productId: "com.delta.tokens.100", transactionId },
    { skipProvider: false, appleRoot },
  );
}

describe("signed Apple transactions", () => {
  // The samples were signed for this app ID
  const bundleId = env.APPLE_BUNDLE_ID;
  before(() => { env.APPLE_BUNDLE_ID = "com.delta.mobile"; });
  after(() => { env.APPLE_BUNDLE_ID = bundleId; });

  it("accepts a genuine one", async () => {
    assert.deepEqual(await verifySigned(signed.valid, signed.root), { sandbox: true });
  });

  it("rejects every other kind", async () => {
    const [header, body, signature] = signed.valid.split(".");
    const changed = JSON.parse(Buffer.from(body, "base64url").toString());
    changed.transactionId = "2000000002";
    const forged = Buffer.from(JSON.stringify(changed)).toString("base64url");

    // Signed by a root that is not Apple's
    await assert.rejects(verifySigned(signed.valid), /not genuine/);
    await assert.rejects(
      verifySigned(`${header}.${forged}.${signature}`, signed.root, "2000000002"),
      /not genuine/,
    );
    await assert.rejects(verifySigned(signed.developerCertificate, signed.root), /not genuine/);
    await assert.rejects(verifySigned(signed.valid, signed.root, "other"), /does not match/);
    await assert.rejects(verifySigned(signed.otherApp, signed.root), /does not match/);
    await assert.rejects(verifySigned(signed.refunded, signed.root), /refunded/);
    await assert.rejects(verifySigned("a.b.c", signed.root), /could not be read/);
  });
});

describe("IAP verification", () => {
  it("rejects an empty receipt", async () => {
    await assert.rejects(
      () =>
        verifyPurchaseWithProviders({
          platform: "ios",
          receipt: "  ",
          productId: "com.delta.tokens.100",
          transactionId: "txn-1",
        }),
      /receipt is required/,
    );
  });

  it("rejects a failed Apple receipt from the provider", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ status: 21003 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    await assert.rejects(
      () =>
        verifyPurchaseWithProviders(
          {
            platform: "ios",
            receipt: "base64-receipt",
            productId: "com.delta.tokens.100",
            transactionId: "txn-1",
          },
          { skipProvider: false, fetchImpl },
        ),
      /Apple rejected the receipt/,
    );
  });

  it("rejects an accepted Apple receipt that has no matching purchase", async () => {
    await assert.rejects(
      () =>
        verifyPurchaseWithProviders(
          {
            platform: "ios",
            receipt: "base64-receipt",
            productId: "com.delta.tokens.100",
            transactionId: "txn-1",
          },
          {
            skipProvider: false,
            fetchImpl: appleResponse({ status: 0, receipt: { in_app: [] } }),
          },
        ),
      /does not match the product or transaction/,
    );
  });

  it("ignores IAP_SKIP_PROVIDER_VERIFY in production", async () => {
    const previous = {
      appEnv: env.APP_ENV,
      skip: env.IAP_SKIP_PROVIDER_VERIFY,
    };
    env.APP_ENV = "production";
    env.IAP_SKIP_PROVIDER_VERIFY = true;
    let providerCalls = 0;
    const fetchImpl: FetchLike = async (...args) => {
      providerCalls += 1;
      return appleResponse({ status: 21003 })(...args);
    };

    try {
      await assert.rejects(
        () =>
          verifyPurchaseWithProviders(
            {
              platform: "ios",
              receipt: "base64-receipt",
              productId: "com.delta.tokens.100",
              transactionId: "txn-1",
            },
            { fetchImpl },
          ),
        /Apple rejected the receipt/,
      );
      assert.equal(providerCalls, 1);
    } finally {
      env.APP_ENV = previous.appEnv;
      env.IAP_SKIP_PROVIDER_VERIFY = previous.skip;
    }
  });
});
