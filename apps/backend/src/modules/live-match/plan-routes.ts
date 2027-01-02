import { Elysia } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { RATE_LIMITS } from "../../config/rate-limits";
import { CallPlanService } from "../../lib/call-plans";
import { LiveMatchService } from "../../lib/live-match-service";
import { requireAuth } from "../../middleware/auth";
import { endpointRateLimit, userRateLimit } from "../../middleware/rate-limit";
import { ValidationError } from "../../utils/errors";
import { inviteSchema, planTimeSchema } from "./schemas";

/** Inviting someone to a call later. See lib/call-plans.ts. Times are in UTC; the app shows them in local time. */
export const callPlanRoutes = new Elysia({ prefix: "/live-match/plans" })
  .use(requireAuth)
  .get("/", async (context) => ({
    success: true,
    data: { plans: await plans().list(me(context)) },
  }), look("Invitations to a call, and calls that were agreed on"))
  .get("/people", async (context) => ({
    success: true,
    data: { people: await new LiveMatchService(getDatabase()).peopleToInvite(me(context)) },
  }), look("People to invite, who need not be here now"))
  .post("/", async (context) => {
    const { userId, at } = inviteSchema.parse(context.body);
    return { success: true, data: await plans().invite(me(context), new ObjectId(userId), at ?? null) };
  }, change("Invite someone to a call, with or without a time"))
  .post("/:id/time", async (context) => ({
    success: true,
    data: await plans().suggest(me(context), plan(context), planTimeSchema.parse(context.body).at),
  }), change("Suggest a time, or another one. The other person has to agree"))
  .post("/:id/accept", async (context) => ({
    success: true,
    data: await plans().accept(me(context), plan(context), planTimeSchema.parse(context.body).at),
  }), change("Agree to the suggested time"))
  .post("/:id/end", async (context) => {
    await plans().end(me(context), plan(context));
    return { success: true };
  }, change("Say no, take an invitation back or call off a call"));

const plans = () => new CallPlanService(getDatabase());
const me = (context: any) => new ObjectId(context.user.userId);

function plan({ params }: any): ObjectId {
  if (!ObjectId.isValid(params.id)) throw new ValidationError("Invalid invitation ID");
  return new ObjectId(params.id);
}

function look(summary: string) {
  return { beforeHandle: userRateLimit(RATE_LIMITS.LIVE_STATUS), detail: { tags: ["Live Match"], summary } };
}

function change(summary: string) {
  return {
    beforeHandle: endpointRateLimit("call-plans", RATE_LIMITS.CALL_PLANS),
    detail: { tags: ["Live Match"], summary },
  };
}
