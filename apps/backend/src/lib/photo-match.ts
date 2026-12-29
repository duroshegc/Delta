/**
 * Finds the same photo on several accounts, as fake profiles copy photos.
 *
 * Each photo gets two small fingerprints of its light and dark areas. They stay
 * nearly the same when a photo is resized, compressed or recoloured, and are also
 * taken of the photo with its edges trimmed. They say nothing about whose face it
 * is, so two different photos of one person do not match, and neither does a small
 * part of a photo.
 */

import { PNG } from "pngjs";
import { ObjectId, type Db } from "mongodb";
import { env } from "../config";
import { logger } from "../config/logger";
import { COLLECTIONS } from "../types/database";
import type { Media } from "../types/media";
import { isOurFile } from "./imagekit";

const SIZE = 32;
/** Twice that is downloaded, to have enough left after trimming. */
const FETCHED = 2 * SIZE;
/** How much of the width and height stays */
const TRIMS = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7];
/** Bits of 64 that may differ. Every pair this close shares one of the 8 bands. */
const MAX_WAVE_DIFFERENCE = 7;
const MAX_EDGE_DIFFERENCE = 12;
const MAX_TRIES = 3;

export interface Fingerprint {
  /** Which broad waves of light a photo is made of */
  wave: string;
  /** Where it gets lighter from left to right */
  edge: string;
}

export type FetchPhoto = (url: string) => Promise<Buffer>;

const COS = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: SIZE }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * SIZE))),
);

const toHex = (bits: boolean[]) =>
  Array.from({ length: bits.length / 4 }, (_, i) =>
    bits.slice(i * 4, i * 4 + 4).reduce((sum, bit) => sum * 2 + Number(bit), 0).toString(16),
  ).join("");

function difference(a: string, b: string): number {
  let bits = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  for (; bits; bits &= bits - 1n) count++;
  return count;
}

const bandsOf = ({ wave }: Fingerprint) =>
  Array.from({ length: 8 }, (_, i) => `${i}${wave.slice(i * 2, i * 2 + 2)}`);

/** From rows of brightness. Null for a nearly plain picture, which looks like any other. */
function fingerprint(pixels: number[][]): Fingerprint | null {
  const all = pixels.flat();
  const mean = all.reduce((sum, value) => sum + value, 0) / all.length;
  const spread = Math.sqrt(all.reduce((sum, value) => sum + (value - mean) ** 2, 0) / all.length);
  if (spread < 8) return null;

  const waves: number[] = [];
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) sum += pixels[y]![x]! * COS[u]![x]! * COS[v]![y]!;
      }
      waves.push(sum);
    }
  }
  // The first is the overall brightness.
  const median = waves.slice(1).sort((a, b) => a - b)[31]!;
  const edge: boolean[] = [];
  const area = (row: number, column: number) => {
    let sum = 0;
    let count = 0;
    for (let y = row * 4; y < row * 4 + 4; y++) {
      for (let x = Math.floor((column * SIZE) / 9); x < Math.floor(((column + 1) * SIZE) / 9); x++) {
        sum += pixels[y]![x]!;
        count++;
      }
    }
    return sum / count;
  };
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) edge.push(area(row, column + 1) > area(row, column));
  }
  return { wave: toHex(waves.map((wave, i) => i > 0 && wave > median)), edge: toHex(edge) };
}

const isSamePhoto = (a: Fingerprint, b: Fingerprint) =>
  difference(a.wave, b.wave) <= MAX_WAVE_DIFFERENCE &&
  difference(a.edge, b.edge) <= MAX_EDGE_DIFFERENCE;

/** The middle of a picture, as SIZE rows of SIZE. Averages the pixels that fall in each. */
function middle(pixels: number[][], part: number): number[][] {
  const start = (FETCHED * (1 - part)) / 2;
  const step = (FETCHED * part) / SIZE;
  // How much of each pixel falls in cell n
  const cells = Array.from({ length: SIZE }, (_, n) => {
    const [from, to] = [start + n * step, start + (n + 1) * step];
    const shares: Array<[pixel: number, share: number]> = [];
    for (let pixel = Math.floor(from); pixel < Math.min(FETCHED, to); pixel++) {
      const share = Math.min(to, pixel + 1) - Math.max(from, pixel);
      if (share > 0) shares.push([pixel, share / step]);
    }
    return shares;
  });
  return cells.map((rows) =>
    cells.map((columns) =>
      rows.reduce(
        (sum, [y, down]) =>
          sum + down * columns.reduce((row, [x, across]) => row + across * pixels[y]![x]!, 0),
        0,
      ),
    ),
  );
}

export interface Prints {
  whole: Fingerprint;
  trimmed: Fingerprint[];
}

/** Null when it is too plain to say. */
export function printsOf(pixels: number[][]): Prints | null {
  const whole = fingerprint(middle(pixels, 1));
  if (!whole) return null;
  const trimmed = TRIMS.map((part) => fingerprint(middle(pixels, part)));
  return { whole, trimmed: trimmed.filter((print) => print !== null) };
}

/** One may be a trimmed version of the other. */
export const isCopy = (a: Prints, b: Prints) =>
  isSamePhoto(a.whole, b.whole) ||
  a.trimmed.some((part) => isSamePhoto(part, b.whole)) ||
  b.trimmed.some((part) => isSamePhoto(part, a.whole));

const bandsOfAll = (prints: Prints) => [prints.whole, ...prints.trimmed].flatMap(bandsOf);

export function brightness(png: Buffer): number[][] {
  const { width, height, data } = PNG.sync.read(png);
  if (width !== FETCHED || height !== FETCHED) throw new Error("Not the size that was asked for");
  return Array.from({ length: FETCHED }, (_, y) =>
    Array.from({ length: FETCHED }, (_, x) => {
      const i = (y * FETCHED + x) * 4;
      return 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
    }),
  );
}

/** ImageKit makes the picture small, so nothing large is downloaded or opened here. */
export async function fetchSmall(url: string): Promise<Buffer> {
  const response = await fetch(`${url.split(/[?#]/)[0]}?tr=w-${FETCHED},h-${FETCHED},c-force,f-png`, {
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Photo not available: ${response.status}`);
  const file = Buffer.from(await response.arrayBuffer());
  if (file.length > 100_000) throw new Error("Not a small picture");
  return file;
}

const canFetch = (url: string) => Boolean(env.IMAGEKIT_URL_ENDPOINT) && isOurFile(url);

/** Fingerprints one photo and notes on both sides where else it is. */
export async function matchPhoto(
  db: Db,
  photo: Pick<Media, "_id" | "userId" | "url">,
  fetchPhoto: FetchPhoto = fetchSmall,
): Promise<ObjectId[]> {
  const media = db.collection<Media>(COLLECTIONS.MEDIA);
  let pixels: number[][];
  try {
    pixels = brightness(await fetchPhoto(photo.url));
  } catch (error) {
    logger.warn({ error, mediaId: photo._id.toString() }, "Could not compare a photo");
    await media.updateOne({ _id: photo._id }, { $inc: { matchTries: 1 } });
    return [];
  }
  const prints = printsOf(pixels);
  // First, so that of two at the same moment at least one finds the other.
  await media.updateOne(
    { _id: photo._id },
    { $set: { fingerprint: prints, fingerprintBands: prints ? [...new Set(bandsOfAll(prints))] : [] } },
  );
  if (!prints) return [];
  // Copies are often mirrored, to get past exactly this.
  const mirrored = printsOf(pixels.map((row) => [...row].reverse()));
  const looks = mirrored ? [prints, mirrored] : [prints];
  const near = await media
    .find({ fingerprintBands: { $in: looks.flatMap(bandsOfAll) }, userId: { $ne: photo.userId } })
    .project<Pick<Media, "_id" | "userId" | "fingerprint">>({ userId: 1, fingerprint: 1 })
    .toArray();
  const same = near.filter(
    (other) => other.fingerprint && looks.some((look) => isCopy(look, other.fingerprint!)),
  );
  for (const other of same) {
    await media.updateOne({ _id: photo._id }, { $addToSet: { sameAs: other._id } });
    await media.updateOne({ _id: other._id }, { $addToSet: { sameAs: photo._id } });
  }
  return same.map((other) => other.userId);
}

/** Photos from before this existed, and those that could not be fetched. */
export async function matchNewPhotos(
  db: Db,
  limit = 100,
  fetchPhoto?: FetchPhoto,
): Promise<ObjectId[]> {
  if (!fetchPhoto && !env.IMAGEKIT_URL_ENDPOINT) return [];
  const photos = await db
    .collection<Media>(COLLECTIONS.MEDIA)
    .find({
      mediaType: "profile_image",
      fingerprint: { $exists: false },
      $or: [{ matchTries: { $exists: false } }, { matchTries: { $lt: MAX_TRIES } }],
    })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
  const found: ObjectId[] = [];
  for (const photo of photos) {
    if (!fetchPhoto && !canFetch(photo.url)) {
      await db.collection<Media>(COLLECTIONS.MEDIA)
        .updateOne({ _id: photo._id }, { $set: { fingerprint: null } });
      continue;
    }
    const others = await matchPhoto(db, photo, fetchPhoto);
    if (others.length) found.push(photo.userId, ...others);
  }
  return found;
}
