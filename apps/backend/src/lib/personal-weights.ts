import { DAY_MS } from "./activity";
import { margin, pairUp, type Example, type Pair, type Values } from "./ranking-model";

const MIN_EXAMPLES = 24;
const MIN_EACH = 6;
const MIN_TEST_PAIRS = 6;
/** How much evidence about a signal it takes to move halfway from what works for everyone. */
const PRIOR = 6;
/** Closer to the shared weights than those are to the standard ones. */
const [LEAST, MOST] = [0.5, 2];
const HALF_LIFE = 30 * DAY_MS;

const loss = (pair: Pair, factors: number[]) => Math.log1p(Math.exp(-margin(pair, factors)));

/** Logistic regression that starts from the shared weights. Evidence adds up
 * instead of being averaged, so it starts out neutral and grows more personal. */
function fit(pairs: Pair[]): number[] {
  const factors = pairs[0]!.difference.map(() => 1);
  const steepest = pairs.reduce((sum, pair) =>
    sum + pair.weight * pair.difference.reduce((square, value) => square + value * value, 0), 0) / 4;
  const step = 1 / (PRIOR + steepest);
  for (let round = 0; round < 80; round++) {
    const gradient = factors.map((factor) => PRIOR * (factor - 1));
    for (const pair of pairs) {
      const miss = pair.weight / (1 + Math.exp(margin(pair, factors)));
      pair.difference.forEach((value, i) => { gradient[i]! -= miss * value; });
    }
    gradient.forEach((slope, i) => {
      factors[i] = Math.min(MOST, Math.max(LEAST, factors[i]! - 1.5 * step * slope));
    });
  }
  return factors;
}

/**
 * Weights for one member, from their own choices and what came of them. Made
 * for each request and never stored. Undefined until their older choices
 * predict their newer ones better than the shared weights do.
 */
export function personalWeights(
  examples: Omit<Example, "viewer">[], shared: Values, now = Date.now(), keep: (at: Date) => number = () => 1,
): Values | undefined {
  const liked = examples.filter((example) => example.liked).length;
  if (examples.length < MIN_EXAMPLES || liked < MIN_EACH || examples.length - liked < MIN_EACH) return undefined;
  const sorted = examples.map((example) => ({ ...example, viewer: "" })).sort((a, b) => a.at - b.at);
  const pairs = (rows: Example[]) => pairUp(rows, shared, { perViewer: 300, mostPerMember: Infinity }).map((pair) => ({
    ...pair,
    // Up to three pairs share one like, so they are not three times the evidence.
    weight: Math.min(pair.weight, 4) / 3 * 2 ** (-Math.max(0, now - pair.at) / HALF_LIFE) * keep(new Date(pair.at)),
  }));
  const cut = Math.floor(sorted.length * 0.75);
  const older = pairs(sorted.slice(0, cut));
  const newer = pairs(sorted.slice(cut));
  if (!older.length || newer.length < MIN_TEST_PAIRS) return undefined;
  const trial = fit(older);
  const same = trial.map(() => 1);
  const gains = newer.map((pair) => loss(pair, same) - loss(pair, trial));
  const gain = gains.reduce((sum, value) => sum + value, 0) / gains.length;
  const spread = gains.reduce((sum, value) => sum + (value - gain) ** 2, 0) / (gains.length - 1);
  if (!(gain > Math.sqrt(spread / gains.length))) return undefined;

  const factors = fit([...older, ...newer]);
  return Object.fromEntries(Object.keys(shared).map((name, i) => [name, shared[name]! * factors[i]!]));
}
