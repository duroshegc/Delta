import "./helpers/env";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import {
  deleteFile, linksTo, openPublic, photoAsSquare, preparePicture, storePicture, storeVideo,
  isVoice, useBucket, videoType,
} from "../src/lib/storage";
import { getClientIp } from "../src/middleware/rate-limit";

const mp4 = Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0", "latin1");
const photo = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#c04060" } });

describe("stored photos and videos", () => {
  let files: Map<string, Buffer>;

  beforeEach(() => {
    files = new Map();
    useBucket({
      write: async (key, data) =>
        void files.set(key, Buffer.isBuffer(data) ? data : Buffer.from(await data.arrayBuffer())),
      read: async (key) => {
        const file = files.get(key);
        if (!file) throw Object.assign(new Error("gone"), { code: "NoSuchKey" });
        return file;
      },
      delete: async (key) => void files.delete(key),
      link: (key) => `https://bucket.test/${key}?signature`,
    });
  });
  afterEach(() => useBucket(undefined));

  it("makes photos smaller, upright and free of where they were taken", async () => {
    const sent = await photo(3000, 2000)
      .withExif({ IFD0: { Make: "Phone" }, IFD3: { GPSLatitude: "52/1 0/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const picture = await preparePicture(sent);
    assert.deepEqual([picture.width, picture.height], [2000, 3000]);
    const full = await sharp(picture.full).metadata();
    assert.deepEqual([full.width, full.height, full.format], [1067, 1600, "jpeg"]);
    assert.equal(full.exif, undefined);
    assert.equal(full.orientation, undefined);
    assert.equal((await sharp(picture.small).metadata()).height, 400);
  });

  it("refuses what is not a picture", async () => {
    await assert.rejects(preparePicture(Buffer.from("<script>")), /could not be opened/);
  });

  it("tells videos by what is in them", () => {
    assert.equal(videoType(mp4), "video/mp4");
    assert.equal(videoType(Buffer.from("\0\0\0\x14ftypqt  ", "latin1")), "video/quicktime");
    assert.equal(videoType(Buffer.from("\x1a\x45\xdf\xa3aaaaaaaa", "latin1")), "video/webm");
    assert.equal(videoType(Buffer.from("<html></html>")), null);
  });

  it("tells voice messages from films in the same kind of file", () => {
    const track = (kind: string) => `hdlr\0\0\0\0\0\0\0\0${kind}`;
    const file = (...kinds: string[]) => Buffer.from(`\0\0\0\x18ftypM4A \0\0${kinds.map(track).join("")}`, "latin1");
    assert.equal(isVoice(file("soun")), true);
    assert.equal(isVoice(file("soun", "vide")), false);
    assert.equal(isVoice(Buffer.from("ID3 soun")), false);
  });

  it("only gives links that expire to what is sent in a chat", async () => {
    const stored = await storePicture("chat_image", await preparePicture(await photo(900, 900).png().toBuffer()));
    assert.match(stored.fileId, /^private\//);
    assert.equal(linksTo(stored).url, `https://bucket.test/${stored.fileId}?signature`);
    const voice = await storeVideo("chat_audio", new Blob([mp4]), "audio/mp4");
    assert.match(voice.fileId, /^private\/.*\.m4a$/);
  });

  it("gives a photo a lasting address and deletes both sizes", async () => {
    const stored = await storePicture("profile_image", await preparePicture(await photo(900, 900).png().toBuffer()));
    assert.match(stored.url, /^http:\/\/localhost:3000\/media\/files\/[0-9a-f-]{36}\.jpg$/);
    for (const url of [stored.url, stored.thumbnailUrl]) {
      assert.ok("picture" in (await openPublic(url.split("/").pop()!)));
    }
    const square = await sharp(await photoAsSquare(stored.url, 64)).metadata();
    assert.deepEqual([square.width, square.height, square.format], [64, 64, "png"]);

    await deleteFile(stored.fileId);
    assert.equal(files.size, 0);
    await assert.rejects(openPublic(stored.url.split("/").pop()!), /not found/);
  });

  it("never opens a verification video at a public address", async () => {
    const stored = await storeVideo("verification_video", new Blob([mp4]), "video/mp4");
    assert.match(stored.fileId, /^private\//);
    assert.equal(stored.url, "");
    assert.equal(linksTo(stored).url, `https://bucket.test/${stored.fileId}?signature`);
    const name = stored.fileId.split("/").pop()!;
    assert.deepEqual(await openPublic(name), {
      link: `https://bucket.test/videos/${name}?signature`,
    });
    for (const other of [stored.fileId, `../${stored.fileId}`, `..%2F${stored.fileId}`]) {
      await assert.rejects(openPublic(other), /not found/);
    }
  });

  it("leaves nothing behind when storing fails", async () => {
    const picture = await preparePicture(await photo(900, 900).jpeg().toBuffer());
    const deleted: string[] = [];
    useBucket({
      write: async (key) => { if (key.includes("-small")) throw new Error("down"); },
      read: async () => Buffer.alloc(0),
      delete: async (key) => void deleted.push(key),
      link: () => "",
    });
    await assert.rejects(storePicture("profile_image", picture), /Could not save/);
    assert.equal(deleted.length, 2);
  });
});

describe("the visitor's address", () => {
  const request = new Request("http://localhost", {
    headers: { "fly-client-ip": "6.6.6.6", "x-forwarded-for": "7.7.7.7", "cf-connecting-ip": "1.2.3.4" },
  });
  it("comes only from the header the proxy sets", () => {
    assert.equal(getClientIp(request, "cf-connecting-ip"), "1.2.3.4");
    assert.equal(getClientIp(new Request("http://localhost", { headers: { "fly-client-ip": "6.6.6.6" } }), "cf-connecting-ip"), "unknown");
  });
});
