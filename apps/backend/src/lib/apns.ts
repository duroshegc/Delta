/**
 * Rings iPhones through Apple's push service. Firebase cannot send the kind of
 * push that starts a closed app and shows the iPhone's own call screen.
 */

import { createPrivateKey, sign } from "node:crypto";
import { connect } from "node:http2";
import { env } from "../config/env";

const HOST = "https://api.push.apple.com";
const TIMEOUT_MS = 10_000;
/** Apple takes a token for an hour, and wants no new one within 20 minutes. */
const TOKEN_MS = 45 * 60 * 1000;

export interface ApnsKey {
  /** What is in the .p8 file */
  key: string;
  keyId: string;
  teamId: string;
}

export type SendVoip = (
  deviceToken: string,
  payload: Record<string, string>,
  expiresAt: Date,
) => Promise<{ status: number; reason?: string }>;

export function apnsToken({ key, keyId, teamId }: ApnsKey, now = Date.now()): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "ES256", kid: keyId })}.${part({ iss: teamId, iat: Math.floor(now / 1000) })}`;
  const privateKey = createPrivateKey(key.replaceAll("\\n", "\n"));
  const signature = sign("sha256", Buffer.from(body), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}

let token: { value: string; until: number } | undefined;

/** Undefined without the APNS_ settings: iPhones then get an ordinary notification. */
export function voipSender(): SendVoip | undefined {
  const { APNS_KEY: key, APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId, APPLE_BUNDLE_ID } = env;
  if (!key || !keyId || !teamId) return undefined;

  return (deviceToken, payload, expiresAt) =>
    new Promise((resolve, reject) => {
      if (!token || token.until < Date.now()) {
        token = { value: apnsToken({ key, keyId, teamId }), until: Date.now() + TOKEN_MS };
      }
      const client = connect(HOST);
      const fail = (error: Error) => {
        client.destroy();
        reject(error);
      };
      client.on("error", fail);
      const request = client.request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(deviceToken)}`,
        authorization: `bearer ${token.value}`,
        "apns-topic": `${APPLE_BUNDLE_ID}.voip`,
        "apns-push-type": "voip",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(expiresAt.getTime() / 1000)),
      });
      let status = 0;
      let body = "";
      request.setEncoding("utf8");
      request.setTimeout(TIMEOUT_MS, () => fail(new Error("Apple did not answer in time")));
      request.on("response", (headers) => (status = Number(headers[":status"])));
      request.on("data", (chunk) => (body += chunk));
      request.on("error", fail);
      request.on("end", () => {
        client.close();
        let reason: string | undefined;
        try {
          reason = JSON.parse(body).reason;
        } catch {
          // Empty when it worked.
        }
        if (reason === "ExpiredProviderToken") token = undefined;
        resolve({ status, reason });
      });
      request.end(JSON.stringify({ aps: {}, ...payload }));
    });
}
