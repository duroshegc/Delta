import "./helpers/env.ts";

import assert from "node:assert/strict";
import { it } from "node:test";
import { Elysia } from "elysia";
import { ObjectId } from "mongodb";
import { errorHandler } from "../src/middleware/error-handler.ts";
import { createLikeSchema } from "../src/modules/matches/schemas.ts";

it("says what is wrong with a request instead of reporting a fault of the server", async () => {
  const app = new Elysia()
    .use(errorHandler as any)
    .post("/likes", ({ body }) => Boolean(createLikeSchema.parse(body)))
    .get("/broken", () => { throw new Error("secret"); });
  const id = String(new ObjectId());
  const response = await app.handle(new Request("http://localhost/likes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetUserId: id, comment: { photoId: id, text: "x".repeat(151) } }),
  }));
  const body = await response.json() as any;
  assert.equal(response.status, 400);
  assert.equal(body.message, "A comment can have up to 150 characters");
  assert.equal(body.details[0].field, "comment.text");
  assert.equal((await app.handle(new Request("http://localhost/broken"))).status, 500);
});
