/**
 * The time a call has, read on the clock the record is handed, and the one timer seam every wait of the package is
 * armed through.
 *
 * A call carries one absolute deadline, `ctx.deadline`, in epoch milliseconds on the clock `Date.now()` reads, and a
 * signal that aborts at it or when the caller goes. Every wait of the package is bounded by them: the SSH handshake,
 * the device's hello and each request wait the shorter of their own cap and what the call has left, and the call's
 * signal ends a dial and a request that is still waiting.
 *
 * WHY THE CAPS STAY. The legacy provider waited 15 seconds for the handshake and the hello and 120 seconds for one
 * request, whatever the call allowed (`NETCONF_SESSION_LIMITS` in `open.ts`). The package sees only the call's
 * deadline, never whether an operator set the query timeout behind it or the host's default did, so each wait is the
 * shorter of its legacy cap and what the call has left: a call with a long deadline waits as the legacy provider did,
 * and a call with a short one is never held past it.
 *
 * WHY A SEAM. `now` and `schedule` are parameters, never read from the global scope inside a wait, so a test fires a
 * wait by hand and never awaits a wall-clock timer before it asserts on the promise that timer settles. The record
 * hands `Date.now` and `setTimeout` (`SYSTEM_SCHEDULE`).
 */
import { CancelledError, TimeoutError } from "./kinds";

/** The record's clock: epoch milliseconds, the clock `ctx.deadline` is stated on. */
export type Clock = () => number;

/** Arms `fire` to run once after `ms` milliseconds, and answers the function that disarms it. */
export type Schedule = (ms: number, fire: () => void) => () => void;

/** The timer seam over the runtime's own `setTimeout`. */
export const SYSTEM_SCHEDULE: Schedule = (ms, fire) => {
  const timer = setTimeout(fire, ms);
  return () => clearTimeout(timer);
};

/** One call's time: its deadline and signal, and the clock and timer seam its waits are read and armed through. */
export interface CallTime {
  /** When the call must have answered, in epoch milliseconds on `now`'s clock. */
  readonly deadline: number;
  /** Aborts when the deadline passes or the caller goes. */
  readonly signal: AbortSignal;
  readonly now: Clock;
  readonly schedule: Schedule;
}

/**
 * What a call was doing when it stopped, so its sentence names it: an `open`, the dial and the device's hello, or a
 * `read`, one request on an open session.
 */
export type CallStep = "open" | "read";

/** The sentence of a call that reached its deadline during `step`. */
export function callDeadlineSentence(step: CallStep): string {
  return `The call reached its deadline, so the NETCONF ${step} stopped there and nothing more was sent.`;
}

/** The sentence of a call its caller stopped during `step`. */
function callStoppedSentence(step: CallStep): string {
  return `The caller stopped the call, so the NETCONF ${step} stopped there and nothing more was sent.`;
}

/** What the call has left on its clock, in milliseconds; zero or below once its deadline has passed. */
function timeLeftMs(time: Pick<CallTime, "deadline" | "now">): number {
  return time.deadline - time.now();
}

/**
 * Whether the call's signal aborted at its deadline: the SDK's `deadlineSignal`, which Studio's host builds every
 * call's signal with, aborts then with a DOMException named `TimeoutError`, and with the caller's own reason otherwise.
 */
function abortedAtDeadline(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof DOMException && signal.reason.name === "TimeoutError";
}

/**
 * The refusal of a call that has stopped during `step`: the timeout once its deadline has passed on its clock or its
 * signal aborted at the deadline, cancelled when its caller went before it.
 */
export function stoppedError(
  time: Pick<CallTime, "deadline" | "now" | "signal">,
  step: CallStep,
): TimeoutError | CancelledError {
  return timeLeftMs(time) <= 0 || abortedAtDeadline(time.signal)
    ? new TimeoutError(callDeadlineSentence(step))
    : new CancelledError(callStoppedSentence(step));
}

/** One wait: how long it may last, and whether the call's deadline, rather than the wait's own cap, decides it. */
export interface Wait {
  readonly ms: number;
  readonly byCall: boolean;
}

/**
 * The wait of one step the call is about to take: the shorter of `capMs` and what the call has left, both read from
 * one reading of the clock, so a call found to have time left is never handed a wait of nothing.
 *
 * @throws {TimeoutError | CancelledError} Before anything is sent, when the call has no time left or its signal has
 *   aborted, naming `step`.
 */
export function waitFor(capMs: number, time: CallTime, step: CallStep): Wait {
  const left = timeLeftMs(time);
  if (time.signal.aborted || left <= 0) throw stoppedError(time, step);
  return left < capMs ? { ms: left, byCall: true } : { ms: capMs, byCall: false };
}
