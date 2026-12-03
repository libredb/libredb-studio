/**
 * The time a read takes, read from the call's deadline.
 *
 * Studio hands every call one absolute deadline (`ctx.deadline`, epoch milliseconds on `Date.now()`'s clock) and a
 * signal that aborts when the deadline passes or the caller goes (`ctx.signal`). A read is given the call's time in
 * whole seconds, floored, as a legacy statement timeout was a whole number of seconds: a 10.9 s budget is 10 s, so a
 * read never takes more time than the call has left, every sentence that names the time names time the call had, and
 * a call with under a second left sends nothing. The read's own timer of that time ends it at its deadline, and so
 * does the call's signal aborted at or past the deadline; the call's signal aborted before the deadline is the
 * caller's stop (`stoppedAtDeadline`).
 *
 * The clock is a seam (`now`), so a test fixes it and asserts whole-second figures, never one read from the wall clock.
 */

/** The call's time left, in milliseconds: whole seconds, floored, never more than it has left, 0 below a second. */
export function callTimeMs(deadline: number, now: () => number): number {
  return Math.max(0, Math.floor((deadline - now()) / 1_000) * 1_000);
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
