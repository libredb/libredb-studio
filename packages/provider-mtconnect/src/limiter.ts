/**
 * The in-flight bounds every MTConnect request of the package passes through: a package copy of Studio core's rule (its
 * bounded limiter), engine neutral, with no key map and no module state. No run registry: the package offers no
 * cancel of a running request.
 *
 * Two bounds hold at once. A session keeps at most `perProvider` calls in flight, and every session of one engine
 * table together at most `perEngine`; a call past either waits in the table's one FIFO queue, and a full queue refuses
 * at once with a sentence that names the bound. The implementation `mtconnectProviderImpl` returns builds its table
 * once and Studio's host builds the implementation once per process, so a table's bound is the process's; each open
 * builds its session's own limiter over it (`providerLimiter`).
 *
 * Admission takes the earliest waiting call whose session is below its own bound while the table is below its bound:
 * one session's calls keep their order, and a session at its own bound never holds back a later call of another
 * session that could run. A call whose signal aborts while it waits leaves the queue having sent nothing. The caller's
 * signal already carries the call's deadline, so the wait counts inside it.
 *
 * A permit admits one request to the agent: every request of a session takes its own permit and gives it back when the
 * answer is read, so a read of the model and the request after it are two permits one after another. A caller that
 * holds a permit never asks for another, so no wait is nested and admission cannot deadlock.
 *
 * WHY A COPY. No SDK member holds a limiter of this shape, and the rule is a few lines of counting the package owns
 * with its bounds; the refusal sentence is core's, byte for byte. The RabbitMQ and Weaviate packages hold the same
 * copy, until an SDK member holds the rule for all three.
 */
import { QueryError } from "./errors";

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
export class LimiterFullError extends QueryError {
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
    acquire(signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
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
            reject(signal.reason);
          },
        };
        signal.addEventListener("abort", waiter.leave, { once: true });
        table.queue.push(waiter);
      });
    },
  };
}
