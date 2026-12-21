/**
 * The display word for a cache hit ratio nobody measured.
 *
 * `PerformanceMetrics.cacheHitRatio` is optional because "not measured" and
 * "measured as zero" are different facts and only one of them is an alarm: an
 * engine may not measure the ratio at all (its cache statistics reach a metrics
 * emitter and never a SQL-readable table), while a genuine 0 on another engine is
 * a real, actionable measurement.
 */

/**
 * What an unavailable ratio is called on screen.
 *
 * "N/A" is the spelling several provider packages already use for a ratio they cannot read, so this is the repo's
 * existing word for it rather than a new one.
 */
export const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";
