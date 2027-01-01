import { Elysia, t } from "elysia";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../config/database";
import { RATE_LIMITS } from "../../config/rate-limits";
import { PostService } from "../../lib/post-service";
import { preparePicture, storePicture } from "../../lib/storage";
import { requireAuth, requireRole } from "../../middleware/auth";
import { userRateLimit } from "../../middleware/rate-limit";
import { ValidationError } from "../../utils/errors";
import { postSchema } from "./schemas";

const posts = () => new PostService(getDatabase());

/** For the website. Only what is published. */
export const postRoutes = new Elysia({ prefix: "/posts" })
  .get("/", async () => ({ success: true, data: await posts().listPublished() }), {
    detail: { tags: ["Blog"], summary: "List published posts" },
  })
  .get("/:slug", async ({ params }) => ({ success: true, data: await posts().getPublished(params.slug) }), {
    params: t.Object({ slug: t.String() }),
    detail: { tags: ["Blog"], summary: "Read a published post" },
  });

const beforeHandle = userRateLimit(RATE_LIMITS.ADMIN);
const params = t.Object({ id: t.String() });
const body = t.Object({
  title: t.String(),
  slug: t.Optional(t.String()),
  description: t.Optional(t.String()),
  body: t.Optional(t.String()),
  status: t.String(),
});

const actorOf = (context: unknown) => new ObjectId((context as { user: { userId: string } }).user.userId);

function idOf(id: string) {
  if (!ObjectId.isValid(id)) throw new ValidationError("Invalid post ID");
  return new ObjectId(id);
}

export const adminPostRoutes = new Elysia({ prefix: "/admin/posts" })
  .use(requireAuth)
  .use(requireRole("super_admin", "admin"))
  .get("/", async () => ({ success: true, data: await posts().list() }), {
    beforeHandle,
    detail: { tags: ["Admin"], summary: "List posts and drafts" },
  })
  .post("/", async (context) => ({ success: true, data: await posts().save(actorOf(context), postSchema.parse(context.body)) }), {
    beforeHandle,
    body,
    detail: { tags: ["Admin"], summary: "Write a post" },
  })
  .post(
    "/images",
    async (context) => {
      const picture = await preparePicture(Buffer.from(await context.body.file.arrayBuffer()));
      const { url } = await storePicture("blog_image", picture);
      return { success: true, data: { url } };
    },
    {
      beforeHandle,
      body: t.Object({ file: t.File({ maxSize: "15m" }) }),
      detail: { tags: ["Admin"], summary: "Upload a picture for a post" },
    },
  )
  .put(
    "/:id",
    async (context) => ({
      success: true,
      data: await posts().save(actorOf(context), postSchema.parse(context.body), idOf(context.params.id)),
    }),
    { beforeHandle, params, body, detail: { tags: ["Admin"], summary: "Change a post" } },
  )
  .delete(
    "/:id",
    async (context) => {
      await posts().remove(actorOf(context), idOf(context.params.id));
      return { success: true };
    },
    { beforeHandle, params, detail: { tags: ["Admin"], summary: "Delete a post" } },
  );
