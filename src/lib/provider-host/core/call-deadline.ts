/**
 * A provider call's deadline that its caller releases once the call settled (#3531).
 *
 * The contract tells a deadline from a cancel only by the abort reason, a DOMException named `TimeoutError`, so the
 * host may build a call's signal however it likes. The SDK's `deadlineSignal` and `cleanupContext` build it from
 * `AbortSignal.timeout`, a timer no one can clear, and on Node.js that timer keeps the async context it was made in
 * until it fires: under Next.js the whole request, its socket, its request and its response. Every answered request
 * stayed live for its call's whole budget, 70 s for an open, and 100 users at the default query rate filled a 384 MB
 * heap in 49 s. This module answers the same signal from a timer its `release` clears, so a settled call holds nothing;
 * no source file uses the two SDK functions (tests/unit/lib/provider-host/core/call-deadline.test.ts).
 */
import { CLEANUP_DEADLINE_MS, type CallContext, type EnvReader, type SocketEgress } from "@libredb/provider-sdk/calls";

/** The longest delay a timer waits, in milliseconds. */
const TIMER_MAX_MS = 2_147_483_647;

/** A call's deadline and the signal that ends its wait, with the release its caller calls once the call settled. */
export interface CallDeadline {
  /** The deadline in epoch milliseconds, as the call's context states it. */
  readonly deadline: number;
  /**
   * Aborts at `deadline` with a DOMException named `TimeoutError`, or with the caller's own reason when the caller
   * aborts first; once released it aborts never.
   */
  readonly signal: AbortSignal;
  /** Clears the deadline's timer and its listener on the caller; a second release, or one after the abort, does nothing. */
  readonly release: () => void;
}

const NOTHING_TO_RELEASE = (): void => {};

/**
 * The deadline of a call that ends at `deadline` or when `caller` aborts, as the SDK's `deadlineSignal` answers it: a
 * deadline already past answers a signal already aborted, and a caller already aborted answers its reason, ahead of a
 * past deadline. Its timer never holds the process open, as `AbortSignal.timeout`'s does not.
 *
 * A caller already aborted is answered as the signal itself, with nothing to release, so its reason is read only when
 * the call reads it: Bun can answer a request's signal aborted while its reason still reads undefined, and a moment
 * later the reason the request aborted with (measured under load), so a copy made here would be a default AbortError
 * that no caller's own reason equals.
 *
 * @throws {RangeError} For a deadline that is not a finite number, or one further ahead than a timer waits, both host
 * defects, before any timer is armed.
 */
export function callDeadline(deadline: number, caller?: AbortSignal): CallDeadline {
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) {
    throw new RangeError("The call deadline must be a finite number of epoch milliseconds.");
  }
  const remaining = Math.ceil(deadline - Date.now());
  if (remaining > TIMER_MAX_MS) {
    throw new RangeError(
      `The call deadline must be at most ${TIMER_MAX_MS} milliseconds ahead, the longest a timer waits.`,
    );
  }
  if (caller?.aborted === true) return { deadline, signal: caller, release: NOTHING_TO_RELEASE };
  const controller = new AbortController();
  const settledAt = { deadline, signal: controller.signal, release: NOTHING_TO_RELEASE };
  if (remaining <= 0) {
    controller.abort(new DOMException("The call's deadline has passed.", "TimeoutError"));
    return settledAt;
  }
  const release = (): void => {
    clearTimeout(timer);
    caller?.removeEventListener("abort", onCallerAbort);
  };
  const onCallerAbort = (): void => {
    release();
    controller.abort(caller?.reason);
  };
  const timer = setTimeout(() => {
    release();
    controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  }, remaining);
  timer.unref();
  caller?.addEventListener("abort", onCallerAbort, { once: true });
  return { deadline, signal: controller.signal, release };
}

/** A call's context with the release of its deadline. */
export interface ReleasableContext {
  readonly context: CallContext;
  readonly release: () => void;
}

/**
 * A cleanup call's own context, as the SDK's `cleanupContext` answers it: a deadline `CLEANUP_DEADLINE_MS` after now, a
 * signal that aborts only at it, `env` by reference, and `socketEgress` and `studioVersion` where they are given; with
 * the release its caller calls once the cleanup settled.
 */
export function cleanupCallContext(
  env: EnvReader,
  socketEgress?: SocketEgress,
  studioVersion?: string,
): ReleasableContext {
  const { deadline, signal, release } = callDeadline(Date.now() + CLEANUP_DEADLINE_MS);
  return {
    context: {
      deadline,
      signal,
      env,
      ...(socketEgress !== undefined && { socketEgress }),
      ...(studioVersion !== undefined && { studioVersion }),
    },
    release,
  };
}

/**
 * Runs `call`, a cleanup, under a cleanup context of its own (`cleanupCallContext`), and releases that context's deadline
 * once the cleanup itself settled, whatever its caller waits for; a throw before `call` answers a promise is read as its
 * rejection.
 */
export async function withCleanupContext<T>(
  env: EnvReader,
  socketEgress: SocketEgress | undefined,
  studioVersion: string | undefined,
  call: (ctx: CallContext) => Promise<T>,
): Promise<T> {
  const { context, release } = cleanupCallContext(env, socketEgress, studioVersion);
  try {
    return await call(context);
  } finally {
    release();
  }
}
