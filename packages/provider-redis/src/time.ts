/**
 * The time a call has, read on the clock the record is handed, and the bound every wait of the package is held to.
 *
 * A call carries one absolute deadline, `ctx.deadline`, in epoch milliseconds on the clock `Date.now()` reads, and a
 * signal, `ctx.signal`, that aborts when the deadline passes or the caller goes. The legacy provider waited its
 * connection's query timeout for a connect whatever the call allowed, and waited on a command as long as the server
 * took; the package sees the call, so every connect waits what that call has left, the open's connect the shorter of
 * that and the statement timeout its context hands (`CallTime.connectWaitMs`), and every wait on a connect, a `SELECT`
 * or a command ends when the call's signal aborts (`within`).
 *
 * The clock is a parameter, never read from the global scope here, so a test fixes it and asserts exact figures.
 */
import { CancelledError, TimeoutError } from "./kinds";

/** The record's clock: epoch milliseconds, the clock `ctx.deadline` is stated on. */
export type Clock = () => number;

/** One call's time: its deadline, its signal, and the clock the deadline is read on. */
export interface CallTime {
  /** When the call must have answered, in epoch milliseconds on `now`'s clock. */
  readonly deadline: number;
  /** Aborts when the deadline passes or the caller goes. */
  readonly signal: AbortSignal;
  readonly now: Clock;
  /**
   * The open's connect wait: the statement timeout the open's context hands (`OpenContext.statementTimeoutMs`), which a
   * connect the open makes dials with in place of a longer time left, as the legacy provider dialled with its query
   * timeout. Only the open's own time carries it; a later call's connect waits that call's time left.
   */
  readonly connectWaitMs?: number;
}

/** What the call has left on `now`'s clock, in milliseconds; zero once its deadline has passed. */
export function callTimeMs(deadline: number, now: Clock): number {
  return Math.max(0, deadline - now());
}

/**
 * What a call was waiting on when it stopped, so its sentence says what reached the server: on a `connect` (the dial,
 * the sign-in and the `SELECT` of the database) nothing of the call's own was sent, and on a `command` the command
 * was sent and may still run.
 */
export type CallStep = "connect" | "command";

const DEADLINE_SENTENCES: Readonly<Record<CallStep, string>> = Object.freeze({
  connect: "The call reached its deadline before Redis was connected, so nothing was sent.",
  command: "The call reached its deadline before Redis answered; the command was sent and may still run on the server.",
});

const STOPPED_SENTENCES: Readonly<Record<CallStep, string>> = Object.freeze({
  connect: "The caller stopped the call before Redis was connected, so nothing was sent.",
  command: "The caller stopped the call before Redis answered; the command was sent and may still run on the server.",
});

/**
 * Whether the call's signal aborted at its deadline: the SDK's `deadlineSignal`, which Studio's host builds every
 * call's signal with, aborts then with a DOMException named `TimeoutError`, and with the caller's own reason otherwise.
 */
function abortedAtDeadline(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof DOMException && signal.reason.name === "TimeoutError";
}

/** The timeout of a call whose time ran out during `step`. */
export function deadlineError(step: CallStep): TimeoutError {
  return new TimeoutError(DEADLINE_SENTENCES[step]);
}

/**
 * The refusal of a call that stopped during `step`: the timeout once its deadline has passed on its clock or its signal
 * aborted at the deadline, cancelled when its caller went before it.
 */
export function stoppedError(call: CallTime, step: CallStep): TimeoutError | CancelledError {
  return callTimeMs(call.deadline, call.now) === 0 || abortedAtDeadline(call.signal)
    ? deadlineError(step)
    : new CancelledError(STOPPED_SENTENCES[step]);
}

/**
 * `work`'s outcome, or the call's stop once its signal aborts, whichever comes first: a wait the call no longer has
 * time or a caller for ends there with `stoppedError`, and `onStop` runs then (a connect closes its client). The work
 * is not started on a call whose signal has already aborted. A wait that ends this way leaves the work itself running:
 * a command already written to the connection is answered there in its order, and that answer is dropped.
 */
export async function within<T>(
  call: CallTime,
  step: CallStep,
  work: () => Promise<T>,
  onStop?: () => void,
): Promise<T> {
  if (call.signal.aborted) {
    onStop?.();
    throw stoppedError(call, step);
  }
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => {
      onStop?.();
      reject(stoppedError(call, step));
    };
    call.signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    call.signal.removeEventListener("abort", stop as () => void);
  }
}
