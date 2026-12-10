/**
 * How a plan's amounts read: the plan view's figures and the sentences a plan's findings say, written once so the two
 * cannot word the same amount differently.
 */

/** A count or a cost, shortened past a thousand (`1.5K`) and a million (`2.0M`), whole below. */
export function formatPlanNumber(num: number): string {
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return num.toFixed(0);
}

/** A time in milliseconds, as seconds from one second, milliseconds from one millisecond, microseconds below. */
export function formatPlanTime(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms >= 1) return `${ms.toFixed(2)}ms`;
  return `${(ms * 1000).toFixed(0)}μs`;
}
