import type { ClientSession, Collection, Db, ObjectId } from "mongodb";
import { COLLECTIONS } from "../types/database";
import type { Media } from "../types/media";
import type { ShownCard } from "./ranking-model";

/**
 * Learns which of someone's photos works best as the first one on their card.
 *
 * Each photo keeps how often it came first and how often that led to a like.
 * Photos about which little is known still get turns (Thompson sampling), and
 * the better one pulls ahead as people decide. One card in ten shows the
 * member's own order, to see whether it helps.
 */

/** A photo starts out as if it had been first this often, and liked as usual for this member. */
const START = 10;
const USUAL = { shown: 20, liked: 5 };

export interface FirstPhoto {
  /** Missing when a video came first */
  photo?: ObjectId;
  bestPhoto: "used" | "control";
}

type Photo = Pick<Media, "_id" | "mediaType" | "timesFirst" | "likesFirst">;

function normal(random: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/** Marsaglia and Tsang */
function gamma(shape: number, random: () => number): number {
  if (shape < 1) return gamma(shape + 1, random) * (1 - random()) ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(random);
    const v = (1 + c * x) ** 3;
    if (v > 0 && Math.log(1 - random()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

function beta(yes: number, no: number, random: () => number): number {
  const a = gamma(yes, random);
  return a / (a + gamma(no, random));
}

/** The photo to try as the first one. */
export function pickPhoto<T extends Photo>(photos: T[], random = Math.random): T {
  const count = (photo: Photo) => {
    const shown = Math.max(0, photo.timesFirst ?? 0);
    return { shown, liked: Math.min(shown, Math.max(0, photo.likesFirst ?? 0)) };
  };
  const all = photos.map(count);
  const total = (key: "shown" | "liked") => all.reduce((sum, one) => sum + one[key], USUAL[key]);
  const usual = total("liked") / total("shown");
  let best = photos[0]!;
  let most = -1;
  photos.forEach((photo, i) => {
    const { shown, liked } = all[i]!;
    const value = beta(START * usual + liked, START * (1 - usual) + shown - liked, random);
    if (value > most) [best, most] = [photo, value];
  });
  return best;
}

const inControl = (viewer: ObjectId, member: ObjectId) =>
  (parseInt(String(viewer).slice(-4), 16) + 7 * parseInt(String(member).slice(-4), 16)) % 10 === 0;

/**
 * Puts the photo to try first on each of these cards. Changes "media", and
 * tells what came first. Whoever sees a card again before deciding sees the same photo.
 */
export async function putBestFirst(
  db: Db, viewer: ObjectId, media: Map<string, Media[]>, members: ObjectId[],
): Promise<Map<string, FirstPhoto>> {
  const first = new Map<string, FirstPhoto>();
  const choices = members.filter((id) =>
    (media.get(String(id)) ?? []).filter((item) => item.mediaType === "profile_image").length > 1);
  if (!choices.length) return first;
  const [waiting, off] = await Promise.all([
    db.collection<ShownCard>(COLLECTIONS.SHOWN_CARDS)
      .find({ viewer, candidate: { $in: choices }, decidedAt: { $exists: false }, photo: { $exists: true } })
      .project<Pick<ShownCard, "candidate" | "photo">>({ candidate: 1, photo: 1 }).toArray(),
    db.collection(COLLECTIONS.USERS)
      .find({ _id: { $in: choices }, "preferences.privacy.bestPhotoFirst": false })
      .project<{ _id: ObjectId }>({ _id: 1 }).toArray(),
  ]);
  const shown = new Map(waiting.map((card) => [String(card.candidate), String(card.photo)]));
  const without = new Set(off.map((user) => String(user._id)));
  for (const member of choices) {
    const id = String(member);
    if (without.has(id)) continue;
    const all = media.get(id)!;
    const photos = all.filter((item) => item.mediaType === "profile_image");
    if (inControl(viewer, member)) {
      first.set(id, { ...(all[0] === photos[0] ? { photo: photos[0]!._id } : {}), bestPhoto: "control" });
      continue;
    }
    const photo = photos.find((item) => String(item._id) === shown.get(id)) ?? pickPhoto(photos);
    first.set(id, { photo: photo._id, bestPhoto: "used" });
    media.set(id, [photo, ...all.filter((item) => item !== photo)]);
  }
  return first;
}

/** Adds a decision to the photo that came first, or takes it back. */
export async function countFirst(
  media: Collection<Media>, card: Pick<ShownCard, "photo"> | null, liked: boolean, by: 1 | -1 = 1,
  session?: ClientSession,
): Promise<void> {
  if (!card?.photo) return;
  await media.updateOne({ _id: card.photo }, { $inc: { timesFirst: by, ...(liked ? { likesFirst: by } : {}) } }, { session });
}
