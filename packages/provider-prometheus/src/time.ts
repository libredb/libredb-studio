/**
 * Started from the Qdrant package's src/time.ts at 177f9e83a: `callTimeMs` and `callBudget` are its code, and its
 * `stopError` and `stoppedAtDeadline` are left out, since this package tells a stop apart by the signal's reason, as
 * the transport reads it (`transport-failures.ts`, `agent-read.ts`). The text below is this package's.
 *
 * The time one call of the package gives its requests.
 *
 * Studio hands every call one absolute deadline (`ctx.deadline`, epoch milliseconds on `Date.now()`'s clock) and a
 * signal that aborts when that deadline passes or the caller goes (`ctx.signal`). The package's requests take a
 * deadline of their own, D, in whole seconds, never more than the call has left:
 *
 * - The call's time is `floor((ctx.deadline - now) / 1000) * 1000` milliseconds, and 0 when less than a second is
 *   left (`callTimeMs`). Flooring, never rounding: a 10.9 s budget is a 10 s deadline, so the package never asks for
 *   more time than the call holds, and every sentence that names D names whole seconds. The record refuses a call
 *   whose time is 0 before anything is queued or sent, and gives every read of a call that time, uncapped.
 * - `callBudget` gives the agent's read its signal: `ctx.signal` joined with a timer of D (`AbortSignal.timeout`), D
 *   being the read's time capped at the call's. That one signal ends the read's wait for a query slot and its
 *   exchange alike, so the wait is part of the read's time. A wait the timer ends rejects with the timer's
 *   `TimeoutError` DOMException, which `prometheusAgentFailure` answers as the read's deadline sentence naming D; a
 *   wait `ctx.signal` ends rejects with that signal's reason, by reference. Where D is 0 the signal is already
 *   aborted, as the deadline, and no timer is started.
 * - The console's query waits for its slot under its run's signal joined with `ctx.signal`, with no timer of its own:
 *   a stop rejects the wait with the signal's reason, by reference, which Studio's host reads as the stop it made.
 *
 * The clock is a seam (`now`), so a test fixes it and asserts whole-second figures, never one read from the wall clock.
 */

/** What a call gives its time from: Studio's deadline for it and the signal that aborts at that deadline or a stop. */
export interface CallTimeSource {
  readonly deadline: number;
  readonly signal: AbortSignal;
}

/** The call's time left, in milliseconds: whole seconds, floored, never more than it has left, 0 below a second. */
export function callTimeMs(deadline: number, now: () => number): number {
  return Math.max(0, Math.floor((deadline - now()) / 1000) * 1000);
}

/** One request's time: its deadline D and its signal. */
export interface CallBudget {
  /** D, in milliseconds: whole seconds, 0 where the call has no time left. */
  readonly ms: number;
  /** `ctx.signal` joined with a timer of D; already aborted where D is 0. */
  readonly signal: AbortSignal;
}

/**
 * The time a request of a call takes: D is the call's time (`callTimeMs`) capped at `capMs`, and its signal aborts at
 * D or at `ctx.signal`. Where D is 0 the signal is already aborted, as the deadline, and no timer is started.
 */
export function callBudget(ctx: CallTimeSource, capMs: number, now: () => number): CallBudget {
  const ms = Math.min(capMs, callTimeMs(ctx.deadline, now));
  if (ms === 0) {
    const expired = new AbortController();
    expired.abort(new DOMException("The call has no time left", "TimeoutError"));
    return { ms, signal: expired.signal };
  }
  const timer = AbortSignal.timeout(ms);
  return { ms, signal: AbortSignal.any([ctx.signal, timer]) };
}
