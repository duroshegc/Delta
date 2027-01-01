import { interestKey } from "./interest-model";

interface Liked { interests: string[]; at: Date }

const NEWEST = 1 / 3;
const LEAST_EACH = 6;
const SHUFFLES = 99;
/** Chance alone does this well in fewer than one in twenty shuffles. */
const ALLOWED = 4;
/** Older evidence never disappears entirely. */
const KEEP_AT_LEAST = 0.25;

const unchanged = () => 1;

/**
 * Notices when someone starts choosing different people, and returns how much
 * evidence of a given date should still count.
 *
 * Compare the topics of their newest third of choices to the older ones. Two
 * small samples of one taste never look identical, so the difference has to
 * beat shuffled dates before anything is discounted. The shuffles are seeded:
 * the same history always gives the same answer.
 */
export function preferenceShift(choices: Liked[]): (at: Date) => number {
  const sorted = choices
    .map(({ interests, at }) => ({ at: +at, tags: [...new Set(interests.map(interestKey).filter(Boolean))] }))
    .filter((choice) => choice.tags.length)
    .sort((a, b) => b.at - a.at);
  const recent = Math.floor(sorted.length * NEWEST);
  if (recent < LEAST_EACH) return unchanged;

  const ids = new Map<string, number>();
  const docs = sorted.map(({ tags }) => tags.map((tag) => {
    if (!ids.has(tag)) ids.set(tag, ids.size);
    return ids.get(tag)!;
  }));
  const distance = (order: number[]) => {
    const [a, b] = [new Float64Array(ids.size), new Float64Array(ids.size)];
    order.forEach((doc, i) => {
      // One vote per person, however many topics they list.
      for (const tag of docs[doc]!) (i < recent ? a : b)[tag]! += 1 / docs[doc]!.length;
    });
    let dot = 0, left = 0, right = 0;
    for (let i = 0; i < ids.size; i++) {
      dot += a[i]! * b[i]!;
      left += a[i]! ** 2;
      right += b[i]! ** 2;
    }
    return 1 - dot / Math.sqrt(left * right);
  };

  const order = docs.map((_, i) => i);
  const actual = distance(order);
  let seed = 1, beaten = 0, sum = 0;
  for (let round = 0; round < SHUFFLES; round++) {
    for (let i = order.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = Math.floor(seed / 4294967296 * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const chance = distance(order);
    if (chance >= actual - 1e-9) beaten++;
    sum += chance;
  }
  if (beaten > ALLOWED) return unchanged;
  const usual = sum / SHUFFLES;
  const keep = Math.max(KEEP_AT_LEAST, 1 - (actual - usual) / (1 - usual));
  const since = sorted[recent - 1]!.at;
  return (at) => +at >= since ? 1 : keep;
}
