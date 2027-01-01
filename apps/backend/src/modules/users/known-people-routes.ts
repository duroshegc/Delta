import { Elysia } from "elysia";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../config/database";
import { RATE_LIMITS } from "../../config/rate-limits";
import { KnownPeopleService, MOST_CONTACTS } from "../../lib/known-people";
import { requireAuth } from "../../middleware/auth";
import { endpointRateLimit } from "../../middleware/rate-limit";

const hash = z.string().regex(/^[0-9a-f]{64}$/, "Update Delta and try again");
const contactsSchema = z.object({ hashes: z.array(hash).max(MOST_CONTACTS) });
const byHandSchema = z.object({ hashes: z.array(hash).min(1).max(2) });
const phoneSchema = z.object({ hash: hash.nullable() });

/** "Hide me from people I know". See lib/known-people.ts. Every answer is the new state of the settings. */
export const knownPeopleRoutes = new Elysia({ prefix: "/users/me/known-people" })
  .use(requireAuth)
  .get("/", (context) => answer(context, async () => {}))
  .put("/contacts", (context) => answer(context, (service, userId) =>
    service.setContacts(userId, contactsSchema.parse(context.body).hashes)), limit())
  .post("/by-hand", (context) => answer(context, (service, userId) =>
    service.addByHand(userId, byHandSchema.parse(context.body).hashes)), limit())
  .delete("/by-hand", (context) => answer(context, (service, userId) => service.clearByHand(userId)))
  .put("/phone", (context) => answer(context, (service, userId) =>
    service.setPhone(userId, phoneSchema.parse(context.body).hash)), limit())
  .delete("/", (context) => answer(context, (service, userId) => service.turnOff(userId)));

/** Slow enough that nobody can use it to find out who is a member. */
function limit() {
  return {
    beforeHandle: endpointRateLimit("known-people", RATE_LIMITS.KNOWN_PEOPLE),
    detail: { tags: ["Users"], summary: "Hide me from people I know" },
  };
}

async function answer(context: any, change: (service: KnownPeopleService, userId: ObjectId) => Promise<void>) {
  const service = new KnownPeopleService(getDatabase());
  const userId = new ObjectId(context.user.userId);
  await change(service, userId);
  return { success: true, data: await service.status(userId) };
}
