import "./helpers/env.ts";

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { ObjectId } from "mongodb";
import { PostService, slugOf } from "../src/lib/post-service.ts";
import { postSchema } from "../src/modules/posts/schemas.ts";
import { COLLECTIONS } from "../src/types/database.ts";
import { InMemoryDb } from "./helpers/in-memory-db.ts";

const actor = new ObjectId();
const text = { title: "Say hello", description: "Why a first hello is easier than it looks", body: "Hello. ".repeat(30) };

describe("blog posts", () => {
  let db: InMemoryDb;
  let posts: PostService;
  beforeEach(() => {
    db = new InMemoryDb();
    posts = new PostService(db as any);
  });

  it("makes an address from the title", () => {
    assert.equal(slugOf("Why it’s hard to say “hello” (at a café)"), "why-its-hard-to-say-hello-at-a-cafe");
    assert.equal(slugOf("你好"), "");
  });

  it("shows the website only what is published", async () => {
    const draft = await posts.save(actor, { ...text, status: "draft" });
    assert.deepEqual(await posts.listPublished(), []);
    await assert.rejects(posts.getPublished("say-hello"), /not found/i);

    await posts.save(actor, { ...text, status: "published" }, new ObjectId(draft.id));
    const [listed] = await posts.listPublished();
    assert.equal(listed!.slug, "say-hello");
    assert.ok(!("body" in listed!) && !("updatedBy" in listed!) && !("status" in listed!));
    assert.equal((await posts.getPublished("say-hello")).body, text.body);

    await posts.save(actor, { ...text, status: "draft" }, new ObjectId(draft.id));
    await assert.rejects(posts.getPublished("say-hello"), /not found/i);
    const logs = await db.collection(COLLECTIONS.AUDIT_LOGS).find({}).toArray();
    assert.deepEqual(logs.map((log: any) => log.action), ["post.save", "post.publish", "post.hide"]);
  });

  it("keeps the address and the first date of a post that has been public", async () => {
    const first = await posts.save(actor, { ...text, status: "published" });
    const id = new ObjectId(first.id);
    await assert.rejects(posts.save(actor, { ...text, slug: "other", status: "published" }, id), /cannot change/);
    const changed = await posts.save(actor, { ...text, title: "Say hi", status: "published" }, id);
    assert.equal(changed.slug, "say-hello");
    assert.deepEqual(changed.publishedAt, first.publishedAt);

    const draft = await posts.save(actor, { ...text, slug: "one", status: "draft" });
    assert.equal((await posts.save(actor, { ...text, slug: "two", status: "draft" }, new ObjectId(draft.id))).slug, "two");
  });

  it("gives every post its own address", async () => {
    await posts.save(actor, { ...text, status: "draft" });
    await assert.rejects(posts.save(actor, { ...text, status: "draft" }), /already/);
    await assert.rejects(posts.save(actor, { ...text, title: "你好你好", status: "draft" }), /address/);
  });

  it("deletes a post", async () => {
    const { id } = await posts.save(actor, { ...text, status: "published" });
    await posts.remove(actor, new ObjectId(id));
    assert.deepEqual(await posts.list(), []);
    await assert.rejects(posts.remove(actor, new ObjectId(id)), /not found/i);
  });

  it("checks what someone wrote", () => {
    assert.ok(postSchema.safeParse({ title: "Only a title", slug: "", status: "draft" }).success);
    assert.ok(!postSchema.safeParse({ title: "Only a title", status: "published" }).success);
    assert.ok(postSchema.safeParse({ ...text, status: "published" }).success);
    for (const slug of ["a/b", "Hello", "a--b", "-a", "a b"]) {
      assert.ok(!postSchema.safeParse({ ...text, slug, status: "draft" }).success, slug);
    }
  });
});
