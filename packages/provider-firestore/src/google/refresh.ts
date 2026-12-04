/**
 * A cached expiring value for one connection, here the Google access token: served until earlyMs before it expires;
 * concurrent callers share one refresh, which runs on its own 30-second deadline combined with close(), so no caller's
 * abort fails the others; a failed refresh caches nothing.
 *
 * The closed state and the deadline reach a refresh separately: RefreshRun.signal aborts on either, while
 * throwIfClosed() reads close() alone, so a deadline that fires during a step that takes no signal, such as signing,
 * is reported as the timeout its next request meets, never as closed.
 *
 * The clock, the deadline and the failure factory come in as options; there is no module-level state, and one
 * instance belongs to one connection. Every failure this module raises itself (a caller's cancel, a caller's deadline,
 * a closed value) is built by the factory's `failure` with the SDK's kind, so it is born as the class the caller's
 * transport raises for the same kind.
 *
 * A copy of Studio's refreshing value (src/lib/db/auth/refresh.ts at e2f35740b), its failures built by the caller's
 * factory in place of Studio's transport error, since the package imports nothing of Studio's.
 */
import type { TransportFailures } from "@libredb/provider-sdk/net";

/** A value and the instant, in the options' clock, at which it stops being valid. */
export interface Expiring<T> {
  readonly value: T;
  readonly expiresAt: number;
}

/** What one refresh is given. */
export interface RefreshRun {
  /** Aborts on close() or after the 30-second deadline; every request of the refresh takes it. */
  readonly signal: AbortSignal;
  /** Throws the failure of kind "aborted" with sentences.closed once close() was called: for a step that takes no signal, such as signing. */
  throwIfClosed(): void;
}

export interface RefreshingValueOptions<T> {
  refresh(run: RefreshRun): Promise<Expiring<T>>;
  /** A cached value is served until expiresAt - earlyMs. */
  readonly earlyMs: number;
  now(): number;
  timeoutSignal(ms: number): AbortSignal;
  /** The caller's failure factory, which builds every failure this value raises itself. */
  readonly failures: Pick<TransportFailures, "failure">;
  readonly sentences: { readonly closed: string };
}

export interface RefreshingValue<T> {
  /** The cached value, or the one shared refresh; this caller's own abort rejects only this caller, as a timeout or a cancel. */
  get(signal: AbortSignal): Promise<T>;
  /** Aborts the refresh, drops the value, and makes every later get() reject with the "aborted" failure of sentences.closed. */
  close(): void;
}

/** The shared refresh runs on its own deadline, so no single caller's abort fails the others waiting on it. */
const REFRESH_TIMEOUT_MS = 30_000;
/** The sentences of a caller's own deadline and cancel, as Studio's node transport words them. */
const CALLER_TIMEOUT = "The request did not finish within its time limit";
const CALLER_CANCELLED = "The request was cancelled";

/** The shared work, or this caller's own abort, whichever comes first. */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
  failures: Pick<TransportFailures, "failure">,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
          ? failures.failure("timeout", CALLER_TIMEOUT)
          : failures.failure("aborted", CALLER_CANCELLED),
      );
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    const release = () => signal.removeEventListener("abort", onAbort);
    work.then(
      (value) => {
        release();
        resolve(value);
      },
      (error: unknown) => {
        release();
        reject(error);
      },
    );
  });
}

export function createRefreshingValue<T>(options: RefreshingValueOptions<T>): RefreshingValue<T> {
  const closer = new AbortController();
  let cached: Expiring<T> | null = null;
  let pending: Promise<T> | null = null;

  const closed = () => options.failures.failure("aborted", options.sentences.closed);

  const throwIfClosed = () => {
    if (closer.signal.aborted) throw closed();
  };

  const refresh = async (signal: AbortSignal): Promise<T> => {
    const fresh = await options.refresh({ signal, throwIfClosed });
    cached = fresh;
    return fresh.value;
  };

  return {
    get(signal) {
      if (closer.signal.aborted) return Promise.reject(closed());
      if (cached !== null && options.now() < cached.expiresAt - options.earlyMs) return Promise.resolve(cached.value);
      pending ??= refresh(AbortSignal.any([closer.signal, options.timeoutSignal(REFRESH_TIMEOUT_MS)])).finally(() => {
        pending = null;
      });
      return untilAborted(pending, signal, options.failures);
    },
    close() {
      closer.abort();
      cached = null;
    },
  };
}
