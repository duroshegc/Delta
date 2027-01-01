import { ObjectId, type Db } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Post } from "../types/post";
import { NotFoundError, ValidationError } from "../utils/errors";
import { AdminService } from "./admin-service";

type PostInput = Pick<Post, "title" | "description" | "body" | "status"> & { slug?: string };

/** "Why it's hard to say hello" as "why-its-hard-to-say-hello" */
export function slugOf(title: string) {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
}

/** The website's blog. */
export class PostService {
  constructor(private db: Db) {}

  private get posts() {
    return this.db.collection<Post>(COLLECTIONS.POSTS);
  }

  /** Newest first, without the texts */
  async listPublished() {
    const posts = await this.posts.find({ status: "published" }).sort({ publishedAt: -1 }).toArray();
    return posts.map((post) => {
      const { body: _, ...summary } = serializePublic(post);
      return summary;
    });
  }

  async getPublished(slug: string) {
    const post = await this.posts.findOne({ slug, status: "published" });
    if (!post) throw new NotFoundError("Post");
    return serializePublic(post);
  }

  async list() {
    return (await this.posts.find({}).sort({ updatedAt: -1 }).toArray()).map(serialize);
  }

  /** Changes the post with this id, or makes a new one. */
  async save(actorId: ObjectId, input: PostInput, id?: ObjectId) {
    const before = id ? await this.posts.findOne({ _id: id }) : null;
    if (id && !before) throw new NotFoundError("Post");

    const slug = input.slug || before?.slug || slugOf(input.title);
    if (!slug) throw new ValidationError("Enter an address for this post, in letters and numbers");
    // Search engines and other websites link to it
    if (before?.publishedAt && slug !== before.slug) {
      throw new ValidationError("The address cannot change after a post has been public");
    }
    const taken = await this.posts.findOne({ slug });
    if (taken && !(id && taken._id.equals(id))) throw new ValidationError(ADDRESS_TAKEN);

    const now = new Date();
    const fields = {
      slug,
      title: input.title,
      description: input.description,
      body: input.body,
      status: input.status,
      updatedBy: actorId,
      updatedAt: now,
      ...(input.status === "published" && !before?.publishedAt ? { publishedAt: now } : {}),
    };
    const _id = id ?? new ObjectId();
    try {
      if (id) await this.posts.updateOne({ _id }, { $set: fields });
      else await this.posts.insertOne({ _id, ...fields, createdAt: now });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ValidationError(ADDRESS_TAKEN);
      throw error;
    }
    await this.log(actorId, before?.status === input.status || (!before && input.status === "draft") ? "save" : input.status === "published" ? "publish" : "hide", _id, input.title);
    return serialize((await this.posts.findOne({ _id })) as Post);
  }

  async remove(actorId: ObjectId, id: ObjectId) {
    const post = await this.posts.findOne({ _id: id });
    if (!post) throw new NotFoundError("Post");
    await this.posts.deleteOne({ _id: id });
    await this.log(actorId, "delete", id, post.title);
  }

  private log(actorId: ObjectId, action: string, id: ObjectId, title: string) {
    return new AdminService(this.db).createAuditLog({
      actorId,
      action: `post.${action}`,
      resourceType: "post",
      resourceId: id.toString(),
      metadata: { reason: title },
    });
  }
}

const ADDRESS_TAKEN = "Another post has this address already";

const serializePublic = ({ slug, title, description, body, publishedAt, updatedAt }: Post) => ({
  slug, title, description, body, publishedAt, updatedAt,
});

const serialize = (post: Post) => ({ id: post._id.toString(), status: post.status, ...serializePublic(post) });
