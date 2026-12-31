import { resolveMx } from "node:dns/promises";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { RATE_LIMITS } from "../config/rate-limits";
import { ValidationError } from "../utils/errors";
import { rateLimiter } from "./rate-limiter";

/**
 * Keeps us from sending email that bounces or that nobody asked for. Too much of
 * either and our mail provider blocks the account.
 */

type ResolveMx = (domain: string) => Promise<{ exchange: string }[]>;
type Limiter = Pick<typeof rateLimiter, "check">;

const REMEMBER_MS = 60 * 60 * 1000;
const MAX_REMEMBERED = 5000;
const DNS_TIMEOUT_MS = 3000;
const known = new Map<string, { receives: boolean; until: number }>();

const domainOf = (email: string) =>
  email.trim().toLowerCase().split("@").pop()!.replace(/\.$/, "");

/** Domains set aside for examples and tests (RFC 2606 and 6761). */
export function isReservedDomain(domain: string): boolean {
  return (
    !domain.includes(".") ||
    /(^|\.)example\.(com|net|org)$/.test(domain) ||
    /\.(test|example|invalid|localhost|local)$/.test(domain)
  );
}

/** Whether the address's domain takes email at all. Says nothing about the person. */
export async function canReceiveEmail(
  email: string,
  lookup: ResolveMx = resolveMx,
): Promise<boolean> {
  const domain = domainOf(email);
  if (isReservedDomain(domain)) return false;
  const remembered = known.get(domain);
  if (remembered && remembered.until > Date.now()) return remembered.receives;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let receives: boolean;
  try {
    const servers = await Promise.race([
      lookup(domain),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS took too long")), DNS_TIMEOUT_MS);
      }),
    ]);
    // A single empty name is how a domain says that it takes no email (RFC 7505).
    receives = servers.some(({ exchange }) => exchange !== "" && exchange !== ".");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "ENOTFOUND" && code !== "ENODATA") {
      // Our own DNS trouble should not keep anyone out.
      logger.warn({ error, domain }, "Could not look up a mail server");
      return true;
    }
    receives = false;
  } finally {
    clearTimeout(timer);
  }
  if (known.size >= MAX_REMEMBERED) known.clear();
  known.set(domain, { receives, until: Date.now() + REMEMBER_MS });
  return receives;
}

/** For addresses people type in. Test addresses stay possible outside production. */
export async function requireRealEmail(email: string): Promise<void> {
  if (env.APP_ENV !== "production") return;
  if (!(await canReceiveEmail(email))) {
    throw new ValidationError("This email address can't receive email. Check it for typos.");
  }
}

/** Why this email must not go out, or null when it may. Counts the ones that may. */
export async function whyNotEmail(
  to: string,
  lookup: ResolveMx = resolveMx,
  limiter: Limiter = rateLimiter,
): Promise<"undeliverable" | "too many to this address" | "too many in total" | null> {
  if (!(await canReceiveEmail(to, lookup))) return "undeliverable";
  const address = `email:to:${to.trim().toLowerCase()}`;
  if (!(await limiter.check(address, RATE_LIMITS.EMAIL_TO_ADDRESS)).success) {
    return "too many to this address";
  }
  if (!(await limiter.check("email:total", RATE_LIMITS.EMAIL_TOTAL)).success) {
    return "too many in total";
  }
  return null;
}
