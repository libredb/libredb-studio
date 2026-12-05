/**
 * The readings of a monitoring source the session publishes only when the source measured them: a copy of Studio's
 * nullable aggregate reader (src/lib/db/utils/measured-aggregate.ts at 06446c4c0) and of its cache hit ratio helpers
 * (src/lib/monitoring-cache-ratio.ts at 06446c4c0), equal to packages/provider-mssql/src/measured.ts, which the package
 * holds since it imports nothing from Studio.
 *
 * "Not measured" and "measured as zero" are different facts and only one of them is an alarm: a monitoring source can
 * answer a single NULL row where it measured nothing (SQL Server 2022 does when its counter denominators are 0,
 * measured 2026-08-23), and `Number(null)` is `0`, which Studio's thresholds rate a cache hit ratio as critical. So a
 * NULL, a missing row or column and a non-finite value are each absent here, never zero.
 */

/** What an unavailable ratio is called on screen. */
export const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

/** One decimal place for a measured ratio, `CACHE_HIT_RATIO_UNAVAILABLE` when there is nothing to report. */
export function formatCacheHitRatio(ratio: number | undefined): string {
  return ratio === undefined ? CACHE_HIT_RATIO_UNAVAILABLE : ratio.toFixed(1);
}

/** A reading a monitoring source actually published, or `undefined` when it published none. */
export function measuredNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * A nullable SQL aggregate without collapsing a missing result row into zero: the aggregate's one row whose value is
 * NULL is a measured zero, while a missing row or column published no measurement.
 */
export function measuredNullableAggregate(
  row: Record<string, unknown> | undefined,
  column: string,
): number | undefined {
  if (!row || !(column in row)) return undefined;
  const parsed = Number(row[column] ?? 0);
  return Number.isFinite(parsed) ? parsed : undefined;
}
