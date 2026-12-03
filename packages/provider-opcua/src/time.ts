/**
 * The time an agent read takes, read from the call's deadline.
 *
 * Studio hands every call one absolute deadline (`ctx.deadline`, epoch milliseconds on `Date.now()`'s clock) and a
 * signal that aborts when the deadline passes or the caller goes (`ctx.signal`). The agent's read is given the call's
 * time in whole seconds, as a legacy statement timeout was, so the time budget's sentence names a whole number of
 * seconds: the time left rounded to the nearest second, and 0 where less than half a second is left, which sends
 * nothing. The read's own timer of that time ends it at its time budget, and so does the call's signal aborted at or
 * past the deadline; the call's signal aborted before the deadline is the caller's stop (`stoppedAtDeadline`).
 *
 * The clock is a seam (`now`), so a test fixes it and asserts whole-second figures, never one read from the wall clock.
 */

/** The call's time left, in milliseconds: whole seconds, rounded, never below 0. */
export function callTimeMs(deadline: number, now: () => number): number {
  return Math.max(0, Math.round((deadline - now()) / 1_000) * 1_000);
}

/**
 * Whether a stop of a read was its deadline: the read's own timer fired, or the call's signal aborted at or past the
 * call's deadline. Anything else that stopped it is the caller going.
 */
export function stoppedAtDeadline(
  timer: AbortSignal,
  call: { readonly deadline: number; readonly signal: AbortSignal },
  now: () => number,
): boolean {
  return timer.aborted || (call.signal.aborted && now() >= call.deadline);
}
