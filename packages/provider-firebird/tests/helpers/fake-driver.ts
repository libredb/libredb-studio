/**
 * A stand-in for node-firebird's public surface, as src/driver.ts reads it: `pool(max, options)`, an attachment of
 * its own (`attachAsync(options)`), an attachment's transaction and its cancel, a statement prepared in it with its output and input descriptions, its execute, its
 * counted fetch and its drop, and a BLOB cell's reader.
 * A test installs it with `mock.module("node-firebird", ...)` before the record's open loads the driver, states each
 * statement's result by its text, and reads back what the package asked of the driver: every statement prepared, the
 * count of every fetch, the drops, each attachment of its own, each transaction started and ended with its attachment,
 * and each cancel. The pool's attachments and the ones of their own are numbered in one sequence.
 *
 * A BLOB cell is written in a result's rows as `blob(content)`; the fake answers it as the driver does: a reader the
 * package calls with its transaction, for a text BLOB (sub-type 1, read as text) one that answers `{ value }`, for any
 * other one that hands an emitter of the bytes' chunks to a callback. A statement stated with `runsUntilCancelled`
 * executes until its attachment is cancelled and then fails as the server fails a cancelled operation; `reached`
 * answers a promise resolved when such a statement's next execute starts (or already started and was not yet waited
 * on), the signal a test waits on, never a timer. The pool's public counters answer `counts`, which a test sets.
 *
 * An attachment the server ended (`endAttachment`, as an administrator's delete from `MON$ATTACHMENTS` ends one) fails
 * its next transaction start with the server's code for a shut down connection, and a pool holding it idle never answers
 * its destroy: node-firebird's pool destroy detaches each idle attachment and waits for each detach's answer, and the
 * detach of an attachment whose socket the server closes never calls back (lib/wire/connection.js: `detach` sets
 * `_isDetach`, and the socket's close handler then returns without rejecting the queued `op_detach`).
 */
import { EventEmitter } from "node:events";
import type { FirebirdColumn } from "../../src/driver";
import { VERSION_STATEMENT } from "../../src/session";

/** The server's code for a cancelled operation, `isc_cancelled`. */
const CANCELLED = 335544794;

/** The server's code for a connection it shut down, `isc_att_shutdown`. */
const ATTACHMENT_SHUT_DOWN = 335544856;

/** A BLOB's content as a result's row states it. */
class FakeBlob {
  constructor(
    readonly content: Buffer | string,
    readonly chunkBytes = 4,
  ) {}
}

/** A BLOB cell of `content`, answered in chunks of `chunkBytes`. */
export function blob(content: Buffer | string, chunkBytes?: number): FakeBlob {
  return new FakeBlob(content, chunkBytes);
}

/** A statement's result as the fake server answers it. */
export interface FakeResult {
  /** The server's statement type: 1 a cursor, 2 an INSERT, 8 a procedure, 10 a COMMIT. */
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  /** The parameters the prepare describes; none where it is left out. */
  readonly input?: readonly FirebirdColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** The execute runs until the attachment is cancelled, then fails with the server's code for a cancel. */
  readonly runsUntilCancelled?: true;
  /** The fetch after `rows` were all answered fails with this code instead of answering the cursor's end. */
  readonly failsAtEndWith?: number;
}

/** A transaction start the package asked for: the attachment it was started on and whether it was read-only. */
interface FakeTransactionStart {
  readonly attachment: number;
  readonly readOnly: boolean;
}

/** What the package asked of the fake driver, in order. */
export interface FakeLog {
  readonly options: Record<string, unknown>[];
  readonly prepared: string[];
  readonly params: unknown[][];
  /** Each fetch, as the statement's text and the count it asked for. */
  readonly fetches: { readonly statement: string; readonly count: number }[];
  readonly drops: string[];
  readonly starts: FakeTransactionStart[];
  readonly ends: ("commit" | "rollback")[];
  /** The attachment each end of `ends` was on, in the same order. */
  readonly endedOn: number[];
  readonly detaches: number[];
  /** Each attachment of its own `attachAsync` made, never one the pool lent. */
  readonly attaches: number[];
  readonly cancels: number[];
  /** Each BLOB read, by whether the package handed its reader the transaction the cursor runs in. */
  readonly blobReads: boolean[];
}

/** A column of the output description, of `type`, named `alias`. */
export function described(alias: string, type: number, fields: Partial<FirebirdColumn> = {}): FirebirdColumn {
  return { type, subType: 0, scale: 0, length: 0, nullable: true, alias, ...fields };
}

/** What the fake pool's public counters answer: its attachments in all, idle and lent, and the requests waiting. */
export interface FakePoolCounts {
  total: number;
  idle: number;
  active: number;
  waiting: number;
}

/** The version the fake server answers for its system context. */
export const FAKE_VERSION = "5.0.4";

/** A driver error of `gdscode`, as the driver raises one for a status vector. */
function serverError(message: string, gdscode: number): Error {
  return Object.assign(new Error(message), { gdscode, gdsparams: [] });
}

/** The reader the driver answers for a BLOB cell of `column`. */
function blobReader(cell: FakeBlob, column: FirebirdColumn | undefined, owner: object, log: FakeLog): unknown {
  if (column?.subType === 1) {
    return (transaction?: object) => {
      log.blobReads.push(transaction === owner);
      return Promise.resolve({ value: String(cell.content) });
    };
  }
  return (
    transaction: object,
    callback: (error: Error | null, name: number, emitter: EventEmitter, row: number) => void,
  ) => {
    log.blobReads.push(transaction === owner);
    const emitter = new EventEmitter();
    callback(null, 0, emitter, 0);
    const bytes = Buffer.from(cell.content);
    setImmediate(() => {
      for (let from = 0; from < bytes.length; from += cell.chunkBytes) {
        emitter.emit("data", bytes.subarray(from, from + cell.chunkBytes));
      }
      emitter.emit("end");
    });
  };
}

/**
 * The fake driver module over `results`, by statement text, the log it writes, and the signal of a statement that runs
 * until it is cancelled. The version read the open makes is answered by the fake itself; a statement no entry names is
 * refused as the server refuses an unknown table.
 */
export function fakeDriver(results: ReadonlyMap<string, FakeResult>): {
  readonly module: object;
  readonly log: FakeLog;
  readonly reached: (statement: string) => Promise<void>;
  readonly counts: FakePoolCounts;
  /** Ends attachment `attachment` on the server, as an administrator's kill does. */
  readonly endAttachment: (attachment: number) => void;
} {
  const counts: FakePoolCounts = { total: 0, idle: 0, active: 0, waiting: 0 };
  const log: FakeLog = {
    options: [],
    prepared: [],
    params: [],
    fetches: [],
    drops: [],
    starts: [],
    ends: [],
    endedOn: [],
    detaches: [],
    attaches: [],
    cancels: [],
    blobReads: [],
  };
  /** Per statement: a test's wait for its next execute, or an execute no test waited on yet. */
  const waits = new Map<string, { readonly promise: Promise<void>; readonly arrive: () => void }>();
  const arrived = new Map<string, number>();
  const reached = (statement: string): Promise<void> => {
    const early = arrived.get(statement) ?? 0;
    if (early > 0) {
      arrived.set(statement, early - 1);
      return Promise.resolve();
    }
    let arrive: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    waits.set(statement, { promise, arrive });
    return promise;
  };
  const arrive = (statement: string): void => {
    const wait = waits.get(statement);
    if (wait === undefined) {
      arrived.set(statement, (arrived.get(statement) ?? 0) + 1);
      return;
    }
    waits.delete(statement);
    wait.arrive();
  };
  let attachments = 0;
  /** The attachments the server ended. */
  const ended = new Set<number>();
  const resultOf = (statement: string): FakeResult => {
    if (statement === VERSION_STATEMENT) {
      return { type: 1, output: [described("RDB$GET_CONTEXT", 448)], rows: [[FAKE_VERSION]] };
    }
    const result = results.get(statement);
    if (result === undefined) throw serverError(`Table unknown: ${statement}`, 335544580);
    return result;
  };
  const rowsOf = (rows: readonly (readonly unknown[])[], result: FakeResult, owner: object) =>
    rows.map((row) =>
      row.map((cell, index) => (cell instanceof FakeBlob ? blobReader(cell, result.output[index], owner, log) : cell)),
    );

  const transactionOn = (attachment: number, cancelled: () => Promise<void>) => {
    const transaction = {
      async newStatementAsync(statement: string) {
        log.prepared.push(statement);
        const result = resultOf(statement);
        let position = 0;
        return {
          type: result.type,
          output: result.output,
          input: result.input ?? [],
          async executeAsync(_transaction: unknown, params: unknown[] = []) {
            log.params.push(params);
            if (result.runsUntilCancelled) {
              const cancel = cancelled();
              arrive(statement);
              await cancel;
              throw serverError("operation was cancelled", CANCELLED);
            }
            return result.type === 8 ? { data: rowsOf(result.rows, result, transaction) } : undefined;
          },
          async fetchAsync(_transaction: unknown, count: number) {
            log.fetches.push({ statement, count });
            if (position >= result.rows.length && result.failsAtEndWith !== undefined) {
              throw serverError("arithmetic exception, numeric overflow, or string truncation", result.failsAtEndWith);
            }
            const data = result.rows.slice(position, position + count);
            position += data.length;
            const fetched = position >= result.rows.length && result.failsAtEndWith === undefined;
            return { data: rowsOf(data, result, transaction), fetched };
          },
          async dropAsync() {
            log.drops.push(statement);
          },
        };
      },
      async commitAsync() {
        log.ends.push("commit");
        log.endedOn.push(attachment);
      },
      async rollbackAsync() {
        log.ends.push("rollback");
        log.endedOn.push(attachment);
      },
    };
    return transaction;
  };

  /** A new attachment, numbered after every one before it; `onDetach` is told of its detach. */
  const attach = (onDetach: (attachment: number) => void = () => {}) => {
    const attachment = ++attachments;
    let cancel: () => void = () => {};
    let cancelled = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    return {
      attachment,
      database: {
        async transactionAsync(options: { readOnly: boolean }) {
          if (ended.has(attachment)) {
            throw serverError("connection shutdown, Killed by database administrator.", ATTACHMENT_SHUT_DOWN);
          }
          log.starts.push({ attachment, readOnly: options.readOnly });
          return transactionOn(attachment, () => cancelled);
        },
        async cancelAsync() {
          log.cancels.push(attachment);
          cancel();
          cancelled = new Promise<void>((resolve) => {
            cancel = resolve;
          });
        },
        async detachAsync() {
          log.detaches.push(attachment);
          onDetach(attachment);
        },
      },
    };
  };

  const driver = {
    async attachAsync(options: Record<string, unknown>) {
      log.options.push(options);
      const { attachment, database } = attach();
      log.attaches.push(attachment);
      return database;
    },
    pool(_max: number, options: Record<string, unknown>) {
      log.options.push(options);
      /** The attachments the pool lent that were handed back, so it holds them idle. */
      const idle = new Set<number>();
      return {
        async getAsync() {
          return attach((attachment) => idle.add(attachment)).database;
        },
        destroyAsync(): Promise<void> {
          // The driver's detach of an idle attachment the server ended never answers, so neither does the destroy.
          if ([...idle].some((attachment) => ended.has(attachment))) return new Promise<void>(() => {});
          return Promise.resolve();
        },
        get totalCount() {
          return counts.total;
        },
        get idleCount() {
          return counts.idle;
        },
        get activeCount() {
          return counts.active;
        },
        get waitingCount() {
          return counts.waiting;
        },
      };
    },
  };
  const endAttachment = (attachment: number): void => {
    ended.add(attachment);
  };
  return { module: driver, log, reached, counts, endAttachment };
}
