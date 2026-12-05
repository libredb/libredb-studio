/**
 * The monitoring readings' two shared rules: a figure the server published or none (`measuredNumber`), and a cache hit
 * ratio's display text (`formatCacheHitRatio`, `CACHE_HIT_RATIO_UNAVAILABLE`). Copies of Studio's
 * (src/lib/monitoring-cache-ratio.ts at 99045ca7a), which the package holds since it imports nothing from Studio.
 *
 * Absent is not zero: a server that publishes no figure answers no figure, never a measured 0, and a non-finite value
 * (NaN from an unparseable string, an Infinity) is no reading either.
 */

/** What an unavailable ratio is called on screen. */
export const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

/** One decimal place for a measured ratio, `CACHE_HIT_RATIO_UNAVAILABLE` when there is nothing to report. */
export function formatCacheHitRatio(ratio: number | undefined): string {
  return ratio === undefined ? CACHE_HIT_RATIO_UNAVAILABLE : ratio.toFixed(1);
}

/** A reading the server actually published, or `undefined` when it published none. */
export function measuredNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
