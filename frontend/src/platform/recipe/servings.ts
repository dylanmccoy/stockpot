import { exact, mixed, over, same, times, written, type Exact } from "./exact";

/** The server refuses a scale above it. */
const MOST = 1000n;

/** What one press changes: a serving, or half a batch where nobody said how many it serves. */
const stepOf = (servings: number | null): Exact =>
  servings ? [1n, BigInt(servings)] : [1n, 2n];

/**
 * The scale after one press on “−” or “+”, or null where there is none. From between two whole
 * numbers it goes to the next one. The scale stays an exact fraction, because the server refuses to
 * guess what 0.33 means.
 */
export function nextScale(
  scale: string,
  servings: number | null,
  way: 1 | -1,
): string | null {
  const step = stepOf(servings);
  const [n, d] = over(exact(scale), step);
  const count = way === 1 ? n / d + 1n : n % d ? n / d : n / d - 1n;
  const [top, under] = times([count, 1n], step);
  return count < 1n || top > MOST * under ? null : written([top, under]);
}

export const sameScale = (a: string, b: string) => same(exact(a), exact(b));

/** What a scale makes: “6 servings”, or “1½ batches” where nobody said how many it serves. */
export function servingsText(scale: string, servings: number | null): string {
  const count = times(exact(scale), [BigInt(servings || 1), 1n]);
  const one = count[0] <= count[1];
  return `${mixed(count)} ${
    servings ? (one ? "serving" : "servings") : one ? "batch" : "batches"
  }`;
}
