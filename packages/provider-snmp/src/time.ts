/**
 * The time a call has, read on the clock the record is handed (`Date.now` unless a test hands its own).
 *
 * A call carries one absolute deadline, `ctx.deadline`, in epoch milliseconds on the clock `Date.now()` reads, and a
 * signal that aborts at it or when the caller goes. Everything the record waits for is bounded by them: a request's
 * silence deadline within the call's, the open's wait for the egress service's answer by the call's signal, and a
 * walk's next request by the signal between two requests.
 *
 * WHY FIVE SECONDS AND NOT WHAT THE CALL HAS LEFT. Over UDP there is no refusal to read, so every one of the ordinary
 * mistakes - a wrong community, an object outside the view, a dropped datagram - arrives as silence, and the sentence
 * the user needs is not worth a minute. Where the operator set a query timeout on the connection
 * (`OpenContext.operatorQueryTimeoutMs`), that is how long they asked a slow agent to be waited for, so a request waits
 * it in place of the five seconds, as Studio 1.3.0 did, and never past what the call has left.
 */
import type { CallContext } from "@libredb/provider-sdk/calls";
import { CancelledError, TimeoutError } from "./kinds";

/** How long one request waits before it calls the agent silent, when the call has longer left. */
export const SILENCE_DEADLINE_MS = 5000;

/** The record's clock: epoch milliseconds, the clock `ctx.deadline` is stated on. */
export type Clock = () => number;

/** What the call has left on `now`'s clock, in milliseconds; zero or below once its deadline has passed. */
export function timeLeftMs(ctx: Pick<CallContext, "deadline">, now: Clock): number {
  return ctx.deadline - now();
}

/**
 * The deadline of one request the call is about to send: the shorter of `silenceMs` (the operator's query timeout, or
 * five seconds where none is set) and what the call has left, both
 * read from one reading of the clock, so a call found to have time left is never handed a wait of nothing.
 *
 * @throws {TimeoutError | CancelledError} Before anything is sent, when the call has no time left or its signal has
 *   aborted, which is how a walk ends between two requests.
 */
export function requestDeadlineMs(
  ctx: Pick<CallContext, "deadline" | "signal">,
  now: Clock,
  silenceMs: number = SILENCE_DEADLINE_MS,
): number {
  const left = timeLeftMs(ctx, now);
  if (ctx.signal.aborted || left <= 0) throw stoppedError(ctx, now);
  return Math.min(silenceMs, left);
}

/**
 * Whether the call's signal aborted at its deadline: the SDK's `deadlineSignal`, which Studio's host builds every
 * call's signal with, aborts then with a DOMException named `TimeoutError`, and with the caller's own reason otherwise.
 */
function abortedAtDeadline(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof DOMException && signal.reason.name === "TimeoutError";
}

/**
 * The refusal of a call that has stopped: the timeout once its deadline has passed on `now`'s clock or its signal
 * aborted at the deadline, cancelled when its caller went before it. Nothing more is sent after either.
 */
export function stoppedError(ctx: Pick<CallContext, "deadline" | "signal">, now: Clock): TimeoutError | CancelledError {
  return timeLeftMs(ctx, now) <= 0 || abortedAtDeadline(ctx.signal)
    ? new TimeoutError("The call reached its deadline, so the SNMP read stopped there and nothing more was sent.")
    : new CancelledError("The caller stopped the call, so the SNMP read stopped there and nothing more was sent.");
}

/**
 * `work`'s answer, or the call's stop when its signal aborts first; the work's later answer is then read and dropped,
 * so it is never an unhandled rejection.
 */
export async function untilStopped<T>(
  work: Promise<T>,
  ctx: Pick<CallContext, "deadline" | "signal">,
  now: Clock,
): Promise<T> {
  work.catch(() => undefined);
  if (ctx.signal.aborted) throw stoppedError(ctx, now);
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(stoppedError(ctx, now));
    ctx.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    if (onAbort !== undefined) ctx.signal.removeEventListener("abort", onAbort);
  }
}
