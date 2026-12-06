/**
 * The in-flight bounds every Snowflake statement of the package passes through, and the run registry a session cancels
 * by: a package copy of Studio core's rule (its bounded limiter), engine neutral, with no key map and no module state.
 *
 * Two bounds hold at once. A session keeps at most `perProvider` statements in flight, and every session of one engine
 * table together at most `perEngine`; a statement past either waits in the table's one FIFO queue, and a full queue
 * refuses at once with a sentence that names the bound. The record builds the one table of the implementation with
 * `SNOWFLAKE_LIMITER_OPTIONS`, as the legacy provider held one engine key, and Studio's host builds the implementation
 * once per process, so the table's bound is the process's; each session's statements build their own limiter over it
 * (`providerLimiter`).
 *
 * Admission takes the earliest waiting statement whose session is below its own bound while the table is below its
 * bound: one session's statements keep their order, and a session at its own bound never holds back a later statement
 * of another session that could run. A statement whose signal aborts while it waits leaves the queue having sent
 * nothing, rejected with what the caller's `stopped` answers for that stop, which the statements word as the slots
 * sentence or the cancel (./statements.ts), never the signal's bare reason.
 *
 * A permit admits one statement from its submit until its result is built. A caller that holds a permit never asks
 * for another, so no wait is nested and admission cannot deadlock.
 *
 * WHY A COPY. No SDK member holds a limiter of this shape, and the rule is a few lines of counting the package owns
 * with its bounds; the InfluxDB package holds the same copy, and a package imports nothing of another's. The refusal
 * sentences are core's, byte for byte, each a `SnowflakeError` of category `query`, as core's were query errors.
 */
import { SnowflakeError } from "./errors";

export interface BoundedLimiterOptions {
  /** Calls in flight for one session. */
  readonly perProvider: number;
  /** Calls in flight across every session of one table, which is one per process. */
  readonly perEngine: number;
  /** Waiting calls per table; a full queue refuses. */
  readonly queueDepth: number;
}

/** One admitted call's permit. Releasing it twice frees one slot, never two. */
export interface LimiterTicket {
  release(): void;
}

/** The refusal of a call that found its table's queue full; nothing was sent. */
export class LimiterFullError extends SnowflakeError {
  constructor(message: string) {
    super("query", message);
    this.name = "LimiterFullError";
    Object.setPrototypeOf(this, LimiterFullError.prototype);
  }
}

/** One session's way in: a permit for one call, the caller's stop, or a full-queue refusal. */
export interface ProviderLimiter {
  /** `stopped` words a stop of `signal`, already given or while the call waits; it is called only then. */
  acquire(signal: AbortSignal, stopped: () => Error): Promise<LimiterTicket>;
}

interface ProviderSlots {
  inFlight: number;
}

interface Waiter {
  readonly slots: ProviderSlots;
  readonly signal: AbortSignal;
  readonly admit: (ticket: LimiterTicket) => void;
  readonly leave: () => void;
}

/** The counters every session of one table shares. */
export interface EngineTable {
  readonly options: BoundedLimiterOptions;
  inFlight: number;
  readonly queue: Waiter[];
}

const INVALID_OPTIONS =
  "BoundedLimiterOptions takes whole numbers: perProvider and perEngine at least 1, and queueDepth at least 0";

function assertOptions(options: BoundedLimiterOptions): void {
  const { perProvider, perEngine, queueDepth } = options;
  const valid =
    Number.isInteger(perProvider) &&
    perProvider >= 1 &&
    Number.isInteger(perEngine) &&
    perEngine >= 1 &&
    Number.isInteger(queueDepth) &&
    queueDepth >= 0;
  if (!valid) throw new Error(INVALID_OPTIONS);
}

function fullQueueSentence(options: BoundedLimiterOptions): string {
  // A limiter with no queue refuses as soon as its slots are taken, so its sentence names no waiting calls.
  const bound =
    options.queueDepth === 0
      ? `its ${options.perEngine} in-flight slots taken and keeps no calls waiting`
      : `${options.queueDepth} calls waiting for its ${options.perEngine} in-flight slots`;
  return (
    `This engine already has ${bound} in this Studio process, so the call was refused before it was sent. ` +
    "Try again when the running calls finish."
  );
}

/** Takes one slot of the session and one of the table, and hands back the permit that gives both back once. */
function take(table: EngineTable, slots: ProviderSlots): LimiterTicket {
  table.inFlight += 1;
  slots.inFlight += 1;
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      table.inFlight -= 1;
      slots.inFlight -= 1;
      admitWaiting(table);
    },
  };
}

/** Admits, in queue order, every waiting call whose session is below its bound while the table is below its own. */
function admitWaiting(table: EngineTable): void {
  let index = 0;
  while (index < table.queue.length && table.inFlight < table.options.perEngine) {
    const waiter = table.queue[index] as Waiter;
    if (waiter.slots.inFlight < table.options.perProvider) {
      table.queue.splice(index, 1);
      waiter.signal.removeEventListener("abort", waiter.leave);
      waiter.admit(take(table, waiter.slots));
    } else {
      index += 1;
    }
  }
}

/** A table of `options`, for one implementation: every session's limiter over it shares its counters. */
export function createEngineTable(options: BoundedLimiterOptions): EngineTable {
  assertOptions(options);
  return { options: { ...options }, inFlight: 0, queue: [] };
}

/** One session's limiter over `table`. */
export function providerLimiter(table: EngineTable): ProviderLimiter {
  const slots: ProviderSlots = { inFlight: 0 };
  return {
    acquire(signal, stopped) {
      if (signal.aborted) return Promise.reject(stopped());
      // Every call already waiting is held back by a full table or by its own session's bound, because each release
      // admits whatever can run, so a call that can run now overtakes nobody it should follow.
      if (table.inFlight < table.options.perEngine && slots.inFlight < table.options.perProvider) {
        return Promise.resolve(take(table, slots));
      }
      if (table.queue.length >= table.options.queueDepth) {
        return Promise.reject(new LimiterFullError(fullQueueSentence(table.options)));
      }
      return new Promise<LimiterTicket>((resolve, reject) => {
        const waiter: Waiter = {
          slots,
          signal,
          admit: resolve,
          leave: () => {
            table.queue.splice(table.queue.indexOf(waiter), 1);
            reject(stopped());
          },
        };
        signal.addEventListener("abort", waiter.leave, { once: true });
        table.queue.push(waiter);
      });
    },
  };
}

/** The refusal of a run id already running or waiting on this session; nothing was sent. */
export class DuplicateRunError extends SnowflakeError {
  constructor(message: string) {
    super("query", message);
    this.name = "DuplicateRunError";
    Object.setPrototypeOf(this, DuplicateRunError.prototype);
  }
}

/** One run's view of the registry: the signal its calls take, and the end it reports when it settles. */
export interface RunHandle {
  readonly signal: AbortSignal;
  end(): void;
}

/** A session's runs by run id, which `console.cancel` reaches. */
export interface RunRegistry {
  /** Throws `DuplicateRunError` for a run id already running or queued. */
  begin(runId: string | undefined, deadline: AbortSignal): RunHandle;
  /** Aborts a running or queued run; false for an unknown id. */
  cancel(runId: string): boolean;
  /** The runs begun and not yet ended, with or without a run id, running or queued. */
  runsInFlight(): number;
}

/** The browser's `q-<epoch ms>-<id>` fits, and nothing a client could use to make the registry hold a large key. */
const QUERY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const QUERY_ID_SENTENCE = 'queryId must be 1 to 128 characters of letters, digits, "_" and "-"';
const DUPLICATE_RUN_SENTENCE =
  "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.";
const CANCELLED_SENTENCE = "The query was cancelled.";

/**
 * The runs of one session. A run's signal aborts at its deadline or at its cancel, whichever comes first; a cancel
 * names a run by its id alone, as Studio's cancel route does for every provider that offers `console.cancel`.
 */
export function createRunRegistry(): RunRegistry {
  const runs = new Map<string, AbortController>();
  // Counted after both refusals below, so a refused begin counts nothing; each handle subtracts once.
  let inFlight = 0;
  const counted = (): (() => void) => {
    inFlight += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      inFlight -= 1;
    };
  };
  return {
    begin(runId, deadline) {
      if (runId === undefined) {
        const uncount = counted();
        return { signal: deadline, end: uncount };
      }
      if (typeof runId !== "string" || !QUERY_ID.test(runId)) throw new SnowflakeError("query", QUERY_ID_SENTENCE);
      if (runs.has(runId)) throw new DuplicateRunError(DUPLICATE_RUN_SENTENCE);
      const controller = new AbortController();
      runs.set(runId, controller);
      const uncount = counted();
      return {
        signal: AbortSignal.any([deadline, controller.signal]),
        end() {
          uncount();
          // Only this run's own entry: once it ended, the same id may name a newer run, which must stay cancellable.
          if (runs.get(runId) === controller) runs.delete(runId);
        },
      };
    },
    cancel(runId) {
      const controller = runs.get(runId);
      if (controller === undefined) return false;
      controller.abort(new SnowflakeError("cancelled", CANCELLED_SENTENCE));
      return true;
    },
    runsInFlight: () => inFlight,
  };
}
