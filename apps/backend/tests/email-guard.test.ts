import "./helpers/env.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { env } from "../src/config/env.ts";
import { canReceiveEmail, requireRealEmail, whyNotEmail } from "../src/lib/email-guard.ts";

const servers = (...names: string[]) => async () => names.map((exchange) => ({ exchange }));
const fails = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};
const never = async () => {
  throw new Error("should not be looked up");
};

/** Counts like the real one, without a time window. */
function counter() {
  const counts = new Map<string, number>();
  return {
    check: async (key: string, { max }: { max: number }) => {
      const count = counts.get(key) ?? 0;
      if (count < max) counts.set(key, count + 1);
      return { success: count < max, limit: max, remaining: 0, reset: 0 };
    },
  };
}

describe("email guard", () => {
  it("never emails addresses made for examples and tests", async () => {
    for (const domain of ["example.com", "mail.example.org", "demo.delta.test", "a.invalid", "localhost", "EXAMPLE.com."]) {
      assert.equal(await canReceiveEmail(`ada@${domain}`, never), false, domain);
    }
    assert.equal(await canReceiveEmail("ada@notexample.com", servers("mx.a.com")), true);
  });

  it("refuses domains without a mail server, and remembers the answer", async () => {
    assert.equal(await canReceiveEmail("a@typo-1.com", fails("ENOTFOUND")), false);
    assert.equal(await canReceiveEmail("b@typo-1.com", never), false);
    assert.equal(await canReceiveEmail("a@typo-2.com", fails("ENODATA")), false);
    assert.equal(await canReceiveEmail("a@no-mail.com", servers("")), false);
    assert.equal(await canReceiveEmail("a@real-1.com", servers("mx.real-1.com")), true);
    assert.equal(await canReceiveEmail("b@real-1.com", never), true);
  });

  it("keeps nobody out over our own DNS trouble, and asks again next time", async () => {
    assert.equal(await canReceiveEmail("a@later.com", fails("ESERVFAIL")), true);
    assert.equal(await canReceiveEmail("a@later.com", fails("ENOTFOUND")), false);
  });

  it("stops a flood to one address without stopping the others", async () => {
    const limiter = counter();
    const send = (to: string) => whyNotEmail(to, servers("mx.real-2.com"), limiter);
    for (let i = 0; i < 6; i++) assert.equal(await send("ada@real-2.com"), null);
    assert.equal(await send("ADA@real-2.com "), "too many to this address");
    assert.equal(await send("ben@real-2.com"), null);
  });

  it("stops everything at the hourly limit", async () => {
    const limiter = counter();
    const send = (i: number) => whyNotEmail(`p${i}@real-3.com`, servers("mx.real-3.com"), limiter);
    for (let i = 0; i < env.EMAIL_HOURLY_LIMIT; i++) assert.equal(await send(i), null);
    assert.equal(await send(9999), "too many in total");
  });

  it("turns made-up addresses away in production only", async () => {
    await requireRealEmail("ada@example.com");
    const before = env.APP_ENV;
    try {
      env.APP_ENV = "production";
      await assert.rejects(requireRealEmail("ada@example.com"), /can't receive email/);
    } finally {
      env.APP_ENV = before;
    }
  });
});
