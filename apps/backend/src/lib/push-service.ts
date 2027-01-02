/**
 * Push Service
 * Notifications for when the app is closed, through Firebase Cloud Messaging.
 * They never quote a message: anyone can see a locked phone.
 */

import type { Db, ObjectId } from "mongodb";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { UserPreferences } from "../types/preferences";
import { voipSender, type SendVoip } from "./apns";
import { googleAccessToken, parseServiceAccount } from "./google-auth";
import { generateDeclineToken } from "./jwt";

const SERVICE = "Firebase Cloud Messaging";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** Google's tokens last an hour. */
const TOKEN_MS = 50 * 60 * 1000;
const MAX_DEVICES = 10;

export type PushKind = "matches" | "messages" | "liveMatch" | "powerHour" | "callPlan" | "account";

/** Android channels, made in MainActivity.kt. Calls and messages pop up on the screen. */
const CHANNELS: Record<PushKind, string> = {
  liveMatch: "calls",
  messages: "messages",
  matches: "messages",
  callPlan: "messages",
  powerHour: "updates",
  account: "updates",
};

export interface PushNotification {
  kind: PushKind;
  title: string;
  body: string;
  /** Where a tap leads in the app */
  route: string;
  /** For a call: worthless once it stops ringing */
  ttlSeconds?: number;
  /** Replaces the last notification with the same tag */
  tag?: string;
  /** Notifications about the same thing, such as one chat, are shown together */
  thread?: string;
  /** Shows up without a sound */
  silent?: boolean;
}

/** A call that makes the phone ring, also when Delta is closed. */
export interface RingingCall {
  sessionId: string;
  callerName: string;
  /** When it stops by itself */
  until: Date;
}

/** What a phone needs for that. Older versions of the app send neither. */
export interface RingSupport {
  /** iPhones only: where Apple sends calls */
  voipToken?: string;
  /** Android: the app shows calls by itself */
  rings?: boolean;
}

let accessToken: { value: Promise<string>; until: number } | undefined;

export class PushService {
  constructor(
    private db: Db,
    private serviceAccountJson = env.FCM_SERVICE_ACCOUNT_JSON,
    private fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = fetch,
    private sendVoip: SendVoip | undefined = voipSender(),
  ) {}

  /** A phone belongs to whoever signed in on it last. */
  async registerDevice(
    userId: ObjectId,
    token: string,
    platform: "ios" | "android",
    utcOffset?: number,
    { voipToken, rings }: RingSupport = {},
  ) {
    const devices = this.db.collection(COLLECTIONS.DEVICES);
    const now = new Date();
    await devices.updateOne(
      { token },
      {
        $set: {
          userId,
          platform,
          updatedAt: now,
          ...(utcOffset === undefined ? {} : { utcOffset }),
          ...(voipToken ? { voipToken } : {}),
          ...(rings === undefined ? {} : { rings }),
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    // Left over from before the app was installed again, maybe by someone else.
    if (voipToken) await devices.deleteMany({ voipToken, token: { $ne: token } });
    const old = (await devices.find({ userId }).sort({ updatedAt: -1 }).toArray()).slice(MAX_DEVICES);
    if (old.length) await devices.deleteMany({ _id: { $in: old.map((device) => device._id) } });
  }

  async removeDevice(userId: ObjectId, token: string) {
    await this.db.collection(COLLECTIONS.DEVICES).deleteOne({ userId, token });
  }

  /** Sends without making anyone wait or fail for it. */
  notify(userId: ObjectId, notification: PushNotification): void {
    void this.send(userId, notification).catch((error) => {
      logger.warn({ error, kind: notification.kind }, "Could not send a push notification");
    });
  }

  get enabled(): boolean {
    return Boolean(this.serviceAccountJson);
  }

  /** Whether they left this kind switched on. */
  wants(user: Record<string, any> | null, kind: PushKind): boolean {
    if (kind === "account") return true;
    const wanted = user?.preferences?.notifications as
      | Partial<UserPreferences["notifications"]>
      | undefined;
    // Invitations to calls go with the calls in Settings.
    return wanted?.push !== false && wanted?.[kind === "callPlan" ? "liveMatch" : kind] !== false;
  }

  /** Returns how many phones it went to. */
  async send(userId: ObjectId, notification: PushNotification): Promise<number> {
    if (!this.serviceAccountJson) return 0;
    const devices = await this.db.collection(COLLECTIONS.DEVICES).find({ userId }).toArray();
    if (!devices.length) return 0;

    const user = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId });
    if (!this.wants(user, notification.kind)) return 0;

    const sent = await Promise.all(devices.map((device) => this.deliver(device, notification)));
    return sent.filter(Boolean).length;
  }

  /** Rings every phone of theirs. Those that cannot ring get [notification]. */
  async ring(userId: ObjectId, call: RingingCall, notification: PushNotification): Promise<number> {
    const devices = await this.db.collection(COLLECTIONS.DEVICES).find({ userId }).toArray();
    if (!devices.length) return 0;
    const user = await this.db.collection(COLLECTIONS.USERS).findOne({ _id: userId });
    if (!this.wants(user, notification.kind)) return 0;

    const decline = generateDeclineToken({ userId: userId.toString(), sessionId: call.sessionId });
    const data = {
      type: "call",
      sessionId: call.sessionId,
      callerName: call.callerName,
      until: String(call.until.getTime()),
      // Lets the phone turn the call down without starting the whole app.
      declineUrl: `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/livekit/decline?token=${decline}`,
    };
    const rung = await Promise.all(
      devices.map(async (device) =>
        (await this.toRinger(device, data, call.until)) || this.deliver(device, notification),
      ),
    );
    return rung.filter(Boolean).length;
  }

  /** The caller gave up. */
  async stopRinging(userId: ObjectId, sessionId: string): Promise<void> {
    const devices = await this.db.collection(COLLECTIONS.DEVICES).find({ userId }).toArray();
    const until = new Date(Date.now() + 30_000);
    await Promise.all(
      devices.map((device) => this.toRinger(device, { type: "call_ended", sessionId }, until)),
    );
  }

  /** To the part of the app that rings. False if that phone has none, or it failed. */
  private async toRinger(
    device: Record<string, any>,
    data: Record<string, string>,
    until: Date,
  ): Promise<boolean> {
    try {
      if (device.voipToken && this.sendVoip) {
        const { status, reason } = await this.sendVoip(device.voipToken, data, until);
        if (status === 200) return true;
        logger.warn({ status, reason }, "Apple did not take a call");
        // 410 means the app was removed. A new token comes when it is opened again.
        if (status === 410 || reason === "BadDeviceToken") {
          await this.db
            .collection(COLLECTIONS.DEVICES)
            .updateOne({ _id: device._id }, { $unset: { voipToken: "" } });
        }
        return false;
      }
      if (!device.rings || !this.serviceAccountJson) return false;
      const ttl = Math.max(1, Math.round((until.getTime() - Date.now()) / 1000));
      // Without a "notification" in it, Android leaves showing it to the app.
      return await this.post(device, { data, android: { priority: "HIGH", ttl: `${ttl}s` } }, "liveMatch");
    } catch (error) {
      logger.warn({ error, platform: device.platform }, "Could not ring a phone");
      return false;
    }
  }

  /** Sends to one phone without looking at what its owner wants. */
  async deliver(device: Record<string, any>, notification: PushNotification): Promise<boolean> {
    const { title, body, route, kind, ttlSeconds, tag, thread, silent } = notification;
    return this.post(
      device,
      {
        notification: { title, body },
        data: { route, kind },
        android: {
          priority: silent ? "NORMAL" : "HIGH",
          ...(ttlSeconds ? { ttl: `${ttlSeconds}s` } : {}),
          ...(tag ? { collapse_key: tag } : {}),
          notification: {
            channel_id: silent ? "reminders" : CHANNELS[kind],
            ...(silent ? {} : { sound: "default" }),
            // Not a collapse key: a phone that is off only gets the last few of those.
            ...((tag ?? thread) ? { tag: tag ?? thread } : {}),
          },
        },
        apns: {
          headers: {
            ...(ttlSeconds
              ? { "apns-expiration": String(Math.floor(Date.now() / 1000) + ttlSeconds) }
              : {}),
            ...(tag ? { "apns-collapse-id": tag } : {}),
          },
          payload: {
            aps: {
              ...(silent ? { "interruption-level": "passive" } : { sound: "default" }),
              ...(thread ? { "thread-id": thread } : {}),
            },
          },
        },
      },
      kind,
    );
  }

  private async post(
    device: Record<string, any>,
    message: Record<string, unknown>,
    kind: PushKind,
  ): Promise<boolean> {
    if (!this.serviceAccountJson) return false;
    const account = parseServiceAccount(this.serviceAccountJson, SERVICE);
    if (!accessToken || accessToken.until < Date.now()) {
      const value = googleAccessToken(account, SCOPE, SERVICE, this.fetchImpl);
      accessToken = { value, until: Date.now() + TOKEN_MS };
      value.catch(() => (accessToken = undefined));
    }
    const authorization = `Bearer ${await accessToken.value}`;
    const response = await this.fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify({ message: { token: device.token, ...message } }),
      },
    );
    if (response.ok) return true;
    // The app was removed from that phone.
    if (response.status === 404) {
      await this.db.collection(COLLECTIONS.DEVICES).deleteOne({ _id: device._id });
    } else {
      const reason = await refusal(response);
      // THIRD_PARTY_AUTH_ERROR is also a 401: Firebase has no working key for iPhones.
      if (response.status === 401 && reason !== "THIRD_PARTY_AUTH_ERROR") accessToken = undefined;
      logger.warn(
        { status: response.status, reason, platform: device.platform, kind },
        "Firebase did not take a notification",
      );
    }
    return false;
  }
}

/** Firebase's own code for what is wrong. */
async function refusal(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => undefined)) as any;
  const details: any[] = body?.error?.details ?? [];
  return details.find((detail) => detail.errorCode)?.errorCode ?? body?.error?.status;
}
