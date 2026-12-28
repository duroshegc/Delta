/** Signs in to Google's APIs as a service account. */

import { createSign } from "node:crypto";
import { ExternalServiceError } from "../utils/errors";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

export function parseServiceAccount(json: string, service: string): ServiceAccount {
  let account: Partial<ServiceAccount>;
  try {
    account = JSON.parse(json) as Partial<ServiceAccount>;
  } catch {
    throw new ExternalServiceError(service, "The service account is not valid JSON");
  }
  if (!account.client_email || !account.private_key) {
    throw new ExternalServiceError(
      service,
      "Service account JSON is missing client_email or private_key",
    );
  }
  return account as ServiceAccount;
}

export async function googleAccessToken(
  account: ServiceAccount,
  scope: string,
  service: string,
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${signer.sign(account.private_key, "base64url")}`;

  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${jwt}`,
  });
  if (!response.ok) {
    throw new ExternalServiceError(service, `Google OAuth token HTTP ${response.status}`);
  }
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) {
    throw new ExternalServiceError(service, "Google OAuth did not return a token");
  }
  return body.access_token;
}

const base64Url = (value: string) => Buffer.from(value).toString("base64url");
