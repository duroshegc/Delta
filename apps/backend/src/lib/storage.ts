/**
 * Photos and videos, kept in MEGA S4 or any other S3-compatible bucket.
 *
 * The bucket is private. Photos and profile videos are reached through this API at
 * an address nobody can guess, which stays the same so that it can be cached.
 * Verification videos, evidence, pictures of the camera check and what people send in chats only get links that expire.
 */

import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { env } from "../config/env";
import { logger } from "../config/logger";
import type { MediaType } from "../types/database";
import type { Media } from "../types/media";
import { NotFoundError, ServiceUnavailableError, ValidationError } from "../utils/errors";

const LONGEST_SIDE = 1600;
const SMALL_SIDE = 400;
/** A small file can unpack into a huge picture. */
const MAX_PIXELS = 60_000_000;
const PRIVATE_LINK_SECONDS = 3600;
const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "audio/mp4": "m4a",
};
const PUBLIC_NAME = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}((-small)?\.jpg|\.(mp4|mov|webm))$/;

/** The parts of Bun's S3 client that are used, so that tests can bring their own. */
export interface Bucket {
  write(key: string, data: Blob | Buffer, options: { type: string }): Promise<unknown>;
  read(key: string): Promise<Buffer>;
  delete(key: string): Promise<unknown>;
  link(key: string, seconds: number): string;
}

let bucket: Bucket | undefined;

export const hasStorage = () =>
  Boolean(bucket || (env.S4_ENDPOINT && env.S4_BUCKET && env.S4_ACCESS_KEY && env.S4_SECRET_KEY));

export function useBucket(other: Bucket | undefined): void {
  bucket = other;
}

function getBucket(): Bucket {
  if (bucket) return bucket;
  if (!hasStorage()) throw new ServiceUnavailableError("Uploads are not set up");
  const s3 = new Bun.S3Client({
    endpoint: env.S4_ENDPOINT,
    bucket: env.S4_BUCKET,
    accessKeyId: env.S4_ACCESS_KEY,
    secretAccessKey: env.S4_SECRET_KEY,
    region: /^https:\/\/s3\.([\w-]+)\./.exec(env.S4_ENDPOINT!)?.[1] ?? "us-east-1",
  });
  bucket = {
    write: (key, data, options) => s3.write(key, data, options),
    read: async (key) => Buffer.from(await s3.file(key).arrayBuffer()),
    delete: (key) => s3.delete(key),
    link: (key, seconds) => s3.presign(key, { expiresIn: seconds }),
  };
  return bucket;
}

const base = () => `${env.API_PUBLIC_URL.replace(/\/+$/, "")}/media/files/`;
const small = (key: string) => key.replace(/\.jpg$/, "-small.jpg");
/** Pictures in blog posts are public, and belong to no member. */
type StoredAs = MediaType | "blog_image";
const isPrivate = (type: StoredAs) =>
  ["verification_selfie", "verification_video", "report_evidence", "call_check"].includes(type) || isChatMedia(type);

/** Sent to one person, so nobody else looks at it unless it is reported. */
export const isChatMedia = (type: string) => type.startsWith("chat_");

export interface Picture {
  full: Buffer;
  small: Buffer;
  /** Of the file that was sent */
  width: number;
  height: number;
}

/**
 * Makes a new, smaller file, so that nothing else in the upload is kept: photos
 * from phones say where they were taken.
 */
export async function preparePicture(file: Buffer): Promise<Picture> {
  try {
    const image = sharp(file, { limitInputPixels: MAX_PIXELS });
    const { width, height, orientation = 1 } = await image.metadata();
    const upright = image.rotate().flatten({ background: "#ffffff" });
    const fit = (side: number, quality: number) =>
      upright
        .clone()
        .resize(side, side, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
    const sideways = orientation >= 5;
    return {
      full: await fit(LONGEST_SIDE, 82),
      small: await fit(SMALL_SIDE, 75),
      width: sideways ? height : width,
      height: sideways ? width : height,
    };
  } catch (error) {
    logger.debug({ error }, "Could not open a picture");
    throw new ValidationError("This picture could not be opened. Try a JPEG or PNG");
  }
}

/** By what is in it, as the sender can call a file anything. Null when it is no video. */
export function videoType(start: Uint8Array): string | null {
  const text = Buffer.from(start.subarray(0, 12)).toString("latin1");
  if (text.slice(4, 8) === "ftyp") return text.slice(8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
  return text.startsWith("\x1a\x45\xdf\xa3") ? "video/webm" : null;
}

/** A recording from the app. The same kind of file can hold a film, which this is not. */
export function isVoice(file: Uint8Array): boolean {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const holds = (track: string) => bytes.includes(`hdlr\0\0\0\0\0\0\0\0${track}`, 0, "latin1");
  return bytes.subarray(4, 8).toString("latin1") === "ftyp" && holds("soun") && !holds("vide");
}

type Stored = Pick<Media, "fileId" | "url" | "thumbnailUrl" | "mimeType" | "size">;

async function store(
  type: StoredAs,
  extension: string,
  files: Array<{ data: Blob | Buffer; small?: boolean }>,
  mimeType: string,
  size: number,
): Promise<Stored> {
  const hidden = isPrivate(type);
  const folder = hidden ? "private" : extension === "jpg" ? "photos" : "videos";
  const name = `${randomUUID()}.${extension}`;
  const fileId = `${folder}/${name}`;
  const target = getBucket();
  try {
    await Promise.all(
      files.map((file) =>
        target.write(file.small ? small(fileId) : fileId, file.data, { type: mimeType }),
      ),
    );
  } catch (error) {
    logger.error({ error }, "Could not store a file");
    await deleteFile(fileId).catch(() => undefined);
    throw new ServiceUnavailableError("Could not save the file, please try again");
  }
  const url = hidden ? "" : base() + name;
  return { fileId, url, thumbnailUrl: hidden ? "" : small(url), mimeType, size };
}

export const storePicture = (type: StoredAs, picture: Picture) =>
  store(
    type,
    "jpg",
    [{ data: picture.full }, { data: picture.small, small: true }],
    "image/jpeg",
    picture.full.length,
  );

export const storeVideo = (type: MediaType, file: Blob, mimeType: string) =>
  store(type, VIDEO_TYPES[mimeType]!, [{ data: file }], mimeType, file.size);

/** Where to see a file right now. Only give a private one to its owner, a moderator or whoever it was sent to. */
export function linksTo(
  media: Pick<Media, "fileId" | "url" | "thumbnailUrl">,
): { url: string; thumbnailUrl: string } {
  if (media.url || !media.fileId.startsWith("private/") || !hasStorage()) {
    return { url: media.url, thumbnailUrl: media.thumbnailUrl || media.url };
  }
  const link = (key: string) => getBucket().link(key, PRIVATE_LINK_SECONDS);
  return { url: link(media.fileId), thumbnailUrl: link(small(media.fileId)) };
}

const isMissing = (error: unknown) =>
  ["NoSuchKey", "ENOENT"].includes((error as { code?: string })?.code ?? "");

/** What is behind a public address. Never anything private. */
export async function openPublic(name: string): Promise<{ picture: Buffer } | { link: string }> {
  if (!PUBLIC_NAME.test(name)) throw new NotFoundError("File");
  // The storage sends videos itself, as players ask for them in parts.
  if (!name.endsWith(".jpg")) return { link: getBucket().link(`videos/${name}`, PRIVATE_LINK_SECONDS) };
  try {
    return { picture: await getBucket().read(`photos/${name}`) };
  } catch (error) {
    if (isMissing(error)) throw new NotFoundError("File");
    logger.error({ error }, "Could not read a photo");
    throw new ServiceUnavailableError("Could not load the photo, please try again");
  }
}

export const isOurPhoto = (url: string) => url.startsWith(base()) && url.endsWith(".jpg");

/** One of our photos squeezed into a square PNG, to compare it with others. */
export async function photoAsSquare(url: string, side: number): Promise<Buffer> {
  const opened = await openPublic(small(url.slice(base().length)));
  if (!("picture" in opened)) throw new Error("Not a photo");
  return sharp(opened.picture).resize(side, side, { fit: "fill" }).png().toBuffer();
}

/**
 * Copies a file to where nobody finds it without a link that expires. Doing it
 * twice gives the same file. Delete the old one afterwards.
 */
export async function moveToPrivate(fileId: string, mimeType: string): Promise<string> {
  const target = getBucket();
  const to = (key: string) => `private/${key.slice(key.indexOf("/") + 1)}`;
  for (const key of fileId.endsWith(".jpg") ? [fileId, small(fileId)] : [fileId]) {
    try {
      await target.write(to(key), await target.read(key), { type: mimeType });
    } catch (error) {
      // Gone, or moved by another run. Nobody can open it then.
      if (!isMissing(error)) throw error;
    }
  }
  return to(fileId);
}

export async function deleteFile(fileId: string): Promise<void> {
  const target = getBucket();
  const keys = fileId.endsWith(".jpg") ? [fileId, small(fileId)] : [fileId];
  await Promise.all(
    keys.map((key) =>
      target.delete(key).catch((error) => {
        if (!isMissing(error)) throw error;
      }),
    ),
  );
}
