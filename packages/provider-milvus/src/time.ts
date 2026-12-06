/**
 * The time one call of the package gives its requests, and the words it answers a stop with.
 *
 * Studio hands every call one absolute deadline (`ctx.deadline`, epoch milliseconds on `Date.now()`'s clock) and a
 * signal that aborts when that deadline passes or the caller goes (`ctx.signal`). The package's requests take a
 * deadline of their own, D, in whole seconds but the open's (below), never more than the call has left:
 *
 * - The call's time is `floor((ctx.deadline - now) / 1000) * 1000` milliseconds, and 0 when less than a second is
 *   left (`callTimeMs`). Flooring, never rounding: a 10.9 s budget is a 10 s deadline, so the package never asks for
 *   more time than the call holds.
 * - D is the call's time capped by the request's own bound (`callBudget`): 10 s for a surface call, a panel, a preview
 *   and a maintenance run, the call's time for a console request and for the agent's read, and for the open 10 s or
 *   the statement timeout the open is handed, whichever is shorter, in milliseconds as handed. So every sentence that
 *   names D names whole seconds, but the open's where its statement timeout is shorter. A D of 0 is no time: the
 *   caller answers its timeout before anything is queued or sent. Inside D, each RPC's gRPC deadline is its method
 *   class's, 30 s for Query, Search and HybridSearch and 10 s for every other, capped by what is left of D at the send
 *   (grpc-client.ts `deadlineMs`).
 * - The request's signal is `ctx.signal` joined with a timer of D (`AbortSignal.timeout`), which the channel reads as
 *   the call's cancel.
 *
 * A stop is told apart by one plain rule (`stoppedAtDeadline`): the timer of D, or `ctx.signal` aborted at or past
 * `ctx.deadline`, is the deadline, which answers the request's timeout sentence naming D; `ctx.signal` aborted while
 * `now() < ctx.deadline` is the caller going, which answers a cancel, as a run's cancel by its run id does. A permit
 * wait in the limiter is stopped by the same rule, so a call that waited past its deadline answers its timeout, never
 * the timer's bare DOMException.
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

/** One request's time: its deadline D, its signal, and whether a stop of that signal was the deadline. */
export interface CallBudget {
  /**
   * D, in milliseconds: whole seconds, but the open's where its statement timeout is shorter; 0 where the call has no
   * time left.
   */
  readonly ms: number;
  /** When D ends, in epoch milliseconds on the clock the budget was read on: what `CallOptions.deadline` carries. */
  readonly end: number;
  /** `ctx.signal` joined with a timer of D; already aborted where D is 0. */
  readonly signal: AbortSignal;
  /** Whether the signal stopped at the deadline: the timer of D fired, or `ctx.signal` aborted at or past the deadline. */
  stoppedAtDeadline(): boolean;
}

/**
 * The time a request of a call takes: D is the call's time (`callTimeMs`) capped at `capMs`, and its signal aborts at
 * D or at `ctx.signal`. Where D is 0 the signal is already aborted, as the deadline, and no timer is started.
 */
export function callBudget(ctx: CallTimeSource, capMs: number, now: () => number): CallBudget {
  const start = now();
  const ms = Math.min(
    capMs,
    callTimeMs(ctx.deadline, () => start),
  );
  if (ms === 0) {
    const expired = new AbortController();
    expired.abort(new DOMException("The call has no time left", "TimeoutError"));
    return { ms, end: start, signal: expired.signal, stoppedAtDeadline: () => true };
  }
  const timer = AbortSignal.timeout(ms);
  return {
    ms,
    end: start + ms,
    signal: AbortSignal.any([ctx.signal, timer]),
    stoppedAtDeadline: () => timer.aborted || (ctx.signal.aborted && now() >= ctx.deadline),
  };
}

/** The error a stop of `budget`'s signal answers: `timedOut` for the deadline, `cancelled` for the caller going. */
export function stopError(budget: CallBudget, timedOut: () => Error, cancelled: () => Error): Error {
  return budget.stoppedAtDeadline() ? timedOut() : cancelled();
}
