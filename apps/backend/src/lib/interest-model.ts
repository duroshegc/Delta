export function interestKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Fit a sparse TF-IDF model per request. One document per person, one vote
 * per tag. Common topics carry less information than distinctive ones.
 * Return cosine similarities in input order, or undefined without a seed.
 */
export function interestSimilarities(
  own: string[],
  candidates: string[][],
  history: (string[] | { interests: string[]; weight: number })[] = [],
): number[] | undefined {
  const tags = (values: string[]) =>
    new Set(values.map(interestKey).filter(Boolean));
  const viewer = tags(own);
  const examples = history.map((item) => Array.isArray(item)
    ? { doc: tags(item), weight: 1 }
    : { doc: tags(item.interests), weight: item.weight },
  ).filter(({ doc, weight }) => doc.size && weight > 0 && Number.isFinite(weight));
  if (!viewer.size && !examples.length) return undefined;

  const pool = candidates.map(tags);
  const documents = [viewer, ...examples.map((item) => item.doc), ...pool].filter((doc) => doc.size);
  const frequency = new Map<string, number>();
  for (const doc of documents) {
    for (const tag of doc) frequency.set(tag, (frequency.get(tag) ?? 0) + 1);
  }

  type Vector = Map<string, number>;
  function normalize(vector: Vector) {
    let squared = 0;
    for (const value of vector.values()) squared += value * value;
    const norm = Math.sqrt(squared);
    for (const [tag, value] of vector) vector.set(tag, value / norm);
    return vector;
  }

  function embed(doc: Set<string>) {
    const vector: Vector = new Map();
    for (const tag of doc) {
      vector.set(tag, 1 + Math.log((1 + documents.length) / (1 + frequency.get(tag)!)));
    }
    return normalize(vector);
  }

  // Anchor the centroid with two votes for stated interests. Cap the
  // history's combined weight so repeated likes can't drown them out.
  const center = embed(viewer);
  const scale = Math.max(2, examples.reduce((sum, item) => sum + item.weight, 0));
  for (const { doc, weight } of examples) {
    for (const [tag, value] of embed(doc)) {
      center.set(tag, (center.get(tag) ?? 0) + (weight / scale) * value);
    }
  }
  normalize(center);

  return pool.map((doc) => {
    let similarity = 0;
    for (const [tag, value] of embed(doc)) similarity += value * (center.get(tag) ?? 0);
    return Math.min(1, similarity);
  });
}
