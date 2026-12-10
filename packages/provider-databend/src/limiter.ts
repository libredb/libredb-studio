/**
 * The in-flight bounds every Databend statement of the package passes through, and the run registry a session cancels
 * by: a package copy of Studio core's bounded limiter (`engineLimiter`, `createRunRegistry` and `LimiterFullError` of
 * its utils module), since a package imports nothing of Studio's. The tables stay module-level, as core's are, so the
 * per-engine bound holds across every session of this process, as the legacy provider's did.
 *
 * Two bounds hold at once. A session keeps at most `perProvider` calls in flight, and every session of one engine key
 * in this process together at most `perEngine`; a call past either waits in one FIFO queue per engine key, and a full
 * queue refuses at once with a sentence that names the bound. The engine key is data the caller passes.
 *
 * Admission takes the earliest waiting call whose session is below its own bound while the engine is below its
 * bound: one session's calls keep their order, and a session at its own bound never holds back a later call of
 * another session that could run. A call whose signal aborts while it waits leaves the queue having sent nothing.
 * The caller's signal already carries the call's deadline, so the wait counts inside it.
 *
 * A permit admits one wire call. A caller that holds a permit never asks for another, so no wait is nested and
 * admission cannot deadlock.
 *
 * The refusals are the package's own classes, each a plain `Error` with core's sentence byte for byte: the record
 * raises them through the SDK's `providerError` as the query kind, as core's `QueryError` subclasses were. A cancel
 * aborts a run's signal with a `DatabendError` of category `cancelled`.
 */
import { DatabendError } from "./transport";

export interface BoundedLimiterOptions {
  /** Calls in flight for one session. */
  readonly perProvider: number;
  /** Calls in flight across every session of one engine key in this process. */
  readonly perEngine: number;
  /** Waiting calls per engine key; a full queue refuses. */
  readonly queueDepth: number;
}

/** One admitted call's permit. Releasing it twice frees one slot, never two. */
export interface LimiterTicket {
  release(): void;
}

/** The refusal of a call that found its engine's queue full; nothing was sent. */
export class LimiterFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LimiterFullError";
  }
}

/** One session's way in: a permit for one call, the signal's reason, or a full-queue refusal. */
export interface ProviderLimiter {
  acquire(signal: AbortSignal): Promise<LimiterTicket>;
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

interface EngineTable {
  readonly options: BoundedLimiterOptions;
  inFlight: number;
  readonly queue: Waiter[];
}

/** One table per engine key, for the whole process: the counters every session of that engine shares. */
const ENGINES = new Map<string, EngineTable>();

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

function sameOptions(a: BoundedLimiterOptions, b: BoundedLimiterOptions): boolean {
  return a.perProvider === b.perProvider && a.perEngine === b.perEngine && a.queueDepth === b.queueDepth;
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

/** Takes one slot of the session and one of the engine, and hands back the permit that gives both back once. */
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

/** Admits, in queue order, every waiting call whose session is below its bound while the engine is below its own. */
function admitWaiting(table: EngineTable): void {
  let index = 0;
  while (index < table.queue.length && table.inFlight < table.options.perEngine) {
    const waiter = table.queue[index];
    if (waiter.slots.inFlight < table.options.perProvider) {
      table.queue.splice(index, 1);
      waiter.signal.removeEventListener("abort", waiter.leave);
      waiter.admit(take(table, waiter.slots));
    } else {
      index += 1;
    }
  }
}

function providerLimiter(table: EngineTable): ProviderLimiter {
  const slots: ProviderSlots = { inFlight: 0 };
  return {
    acquire(signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      // Every call already waiting is held back by a full engine or by its own session's bound, because each
      // release admits whatever can run, so a call that can run now overtakes nobody it should follow.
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
            reject(signal.reason);
          },
        };
        signal.addEventListener("abort", waiter.leave, { once: true });
        table.queue.push(waiter);
      });
    },
  };
}

/**
 * The limiter of one engine key: call the answer once per session for that session's own limiter.
 *
 * A second call for the same key with the same bounds shares the first one's table, so two modules of one engine
 * cannot split its bound in two; a second call with other bounds throws, because one engine has one bound.
 */
export function engineLimiter(engineKey: string, options: BoundedLimiterOptions): () => ProviderLimiter {
  assertOptions(options);
  const existing = ENGINES.get(engineKey);
  if (existing !== undefined && !sameOptions(existing.options, options)) {
    throw new Error(
      `engineLimiter("${engineKey}") was already created with other bounds: one engine key has one set of bounds in a process`,
    );
  }
  const table: EngineTable = existing ?? { options: { ...options }, inFlight: 0, queue: [] };
  ENGINES.set(engineKey, table);
  return () => providerLimiter(table);
}

/** The refusal of a `queryId` that is not of the accepted shape, or already running or waiting; nothing was sent. */
export class RunRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunRefusal";
  }
}

/** One run's view of the registry: the signal its calls take, and the end it reports when it settles. */
export interface RunHandle {
  readonly signal: AbortSignal;
  end(): void;
}

/** A session's runs by `queryId`, which the record's cancel call reaches. */
export interface RunRegistry {
  /** Throws `RunRefusal` for a `queryId` of another shape, or already running or queued. */
  begin(queryId: string | undefined, deadline: AbortSignal): RunHandle;
  /** Aborts a running or queued run; false for an unknown id. */
  cancel(queryId: string): boolean;
  /** The runs begun and not yet ended, with or without a queryId, running or queued. */
  runsInFlight(): number;
}

/** The browser's `q-<epoch ms>-<id>` fits, and nothing a client could use to make the registry hold a large key. */
const QUERY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const QUERY_ID_SENTENCE = 'queryId must be 1 to 128 characters of letters, digits, "_" and "-"';
const DUPLICATE_RUN_SENTENCE =
  "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.";
const CANCELLED_SENTENCE = "The query was cancelled.";

/**
 * The runs of one session, so every user of a shared seed shares them: a cancel names a run by its id alone, with no
 * owner check, as Studio's cancel call does, and only a client that reuses its own id meets `RunRefusal`.
 *
 * A run's signal aborts at its deadline or at its cancel, whichever comes first.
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
    begin(queryId, deadline) {
      if (queryId === undefined) {
        const uncount = counted();
        return { signal: deadline, end: uncount };
      }
      if (typeof queryId !== "string" || !QUERY_ID.test(queryId)) throw new RunRefusal(QUERY_ID_SENTENCE);
      if (runs.has(queryId)) throw new RunRefusal(DUPLICATE_RUN_SENTENCE);
      const controller = new AbortController();
      runs.set(queryId, controller);
      const uncount = counted();
      return {
        signal: AbortSignal.any([deadline, controller.signal]),
        end() {
          uncount();
          // Only this run's own entry: once it ended, the same id may name a newer run, which must stay cancellable.
          if (runs.get(queryId) === controller) runs.delete(queryId);
        },
      };
    },
    cancel(queryId) {
      const controller = runs.get(queryId);
      if (controller === undefined) return false;
      controller.abort(new DatabendError("cancelled", CANCELLED_SENTENCE));
      return true;
    },
    runsInFlight: () => inFlight,
  };
}
