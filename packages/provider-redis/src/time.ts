/**
 * The time a call has, read on the clock the record is handed.
 *
 * A call carries one absolute deadline, `ctx.deadline`, in epoch milliseconds on the clock `Date.now()` reads. The
 * legacy provider waited its connection's query timeout for a connect whatever the call allowed; the package sees only
 * the call's deadline, so a connect waits what the call has left and never longer.
 *
 * The clock is a parameter, never read from the global scope here, so a test fixes it and asserts exact figures.
 */

/** The record's clock: epoch milliseconds, the clock `ctx.deadline` is stated on. */
export type Clock = () => number;

/** What the call has left on `now`'s clock, in milliseconds; zero once its deadline has passed. */
export function callTimeMs(deadline: number, now: Clock): number {
  return Math.max(0, deadline - now());
}
