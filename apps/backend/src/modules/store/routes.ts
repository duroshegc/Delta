import { Elysia, t } from "elysia";
import { getDatabase } from "../../config/database";
import { SubscriptionService } from "../../lib/subscription-service";

export const storeRoutes = new Elysia({ prefix: "/store" }).post(
  "/apple",
  async ({ body }) => {
    await new SubscriptionService(getDatabase()).appleNotification(body.signedPayload);
    return { success: true };
  },
  {
    body: t.Object({ signedPayload: t.String() }),
    detail: {
      tags: ["Wallet"],
      summary: "App Store Server Notifications, version 2",
      description: "Renewals and refunds. Only takes what Apple signed.",
    },
  },
);
