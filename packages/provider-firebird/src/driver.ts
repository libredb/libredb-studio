/**
 * The seam to the driver, node-firebird 2.21.0: the only module of the package that imports it
 * (tests/unit/seam-guard.test.ts holds that), reached only through ./session, which the record imports on the first
 * open, so importing the package's entry loads no driver (build-steps.mjs holds that on the bundle).
 *
 * It states the narrow shape the rest of the package reads and nothing more, every member one the driver's published
 * declarations (`lib/**\/*.d.ts`, reachable through its `exports`) declare public: the pool `pool(max, options)`
 * answers with its counters, an attachment of its own `attachAsync(options)` answers, an attachment's transaction and
 * its cancel, a statement prepared in it with its output and input
 * descriptions, its execute, its fetch of a counted batch and its drop, and the reader a fetched BLOB cell is
 * (`PendingTextBlobResolver` and the `BlobFetchCallback` reader of lib/wire/connection.d.ts). No member whose name
 * starts with `_` is read, and never an attachment's `connection`.
 *
 * A BLOB cell is read in the transaction its cursor runs in, as the cursor's rows are answered (`readCells`): a text
 * BLOB (sub-type 1, which `blobAsText` hands over as a text reader) as its text, any other as its bytes, gathered from
 * the reader's chunks while they stay within the byte limit the caller states and counted, never held, past it, so a
 * BLOB larger than one page of a result is refused naming its column without being held whole.
 *
 * The options handed to the driver are built by ./connection from a fixed key list (`FirebirdOptions`), so a member
 * that loads code (`native`, `embedded`, `nativeLibrary`) or reads a local file (`messageFile`, `dbCryptConfig`) can
 * never reach the driver, whatever the connection holds.
 */
import { attachAsync, pool, type SupportedCharacterSet } from "node-firebird";
import { QueryError } from "./errors";

/** A character set the driver declares it reads (`SupportedCharacterSet`). */
export type FirebirdCharset = SupportedCharacterSet;

/**
 * The options the package hands the driver, the only keys it ever sets: the server's address (a checked address
 * literal, never a name: ./connection), the database path or alias, the credentials and role, the connection's
 * character set, exact numerics as strings, text BLOBs as text, and SRP-256 as the authentication plugin.
 */
export interface FirebirdOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly role?: string;
  readonly encoding: FirebirdCharset;
  readonly numericMode: "string";
  readonly blobAsText: true;
  readonly pluginName: "Srp256";
}

/** One column of a prepared statement's output or one of its parameters, as the driver described it. */
export interface FirebirdColumn {
  readonly type: number;
  readonly subType: number;
  readonly scale: number;
  readonly length: number;
  readonly nullable: boolean;
  readonly field?: string;
  readonly relation?: string;
  readonly alias?: string;
}

/** A batch the driver fetched: the rows, each an array positional under the output, and whether the cursor is done. */
export interface FetchedBatch {
  readonly rows: readonly (readonly unknown[])[];
  readonly done: boolean;
}

/** A statement prepared in a transaction. */
export interface FirebirdStatement {
  /** The statement's type as the server reported it, one of the driver's `isc_info_sql_stmt_*` values. */
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  readonly input: readonly FirebirdColumn[];
  /**
   * Executes the statement with `params`, positional, and answers the rows of a singleton result (EXECUTE PROCEDURE),
   * their BLOB cells still readers for `readCells`.
   */
  execute(params: readonly unknown[]): Promise<readonly (readonly unknown[])[]>;
  /** Fetches at most `count` rows of the statement's open cursor, their BLOB cells still readers for `readCells`. */
  fetch(count: number): Promise<FetchedBatch>;
  /**
   * `row` with each BLOB cell read in the statement's transaction: a text BLOB as its text, any other as its bytes.
   *
   * @throws {QueryError} For a BLOB larger than `byteLimit` bytes, naming its column.
   */
  readCells(row: readonly unknown[], byteLimit: number): Promise<unknown[]>;
  /** Frees the statement on the server, its cursor with it. */
  drop(): Promise<void>;
}

/** A transaction of one attachment. */
export interface FirebirdTransaction {
  prepare(statement: string): Promise<FirebirdStatement>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** One attachment: one the pool lent, or one of its own (`attachOnce`). */
export interface FirebirdAttachment {
  startTransaction(options: { readonly readOnly: boolean }): Promise<FirebirdTransaction>;
  /**
   * Cancels the operation running on the attachment (`fb_cancel_raise`), which then fails with the server's code for a
   * cancel. The driver cancels whatever the attachment runs, so the session calls it only while its own statement runs.
   */
  cancel(): Promise<void>;
  /** Hands an attachment the pool lent back to the pool, and ends an attachment of its own. */
  release(): Promise<void>;
}

/** The pool's counts, as its public counters answer them: its attachments in all, idle and lent, and the requests waiting. */
export interface FirebirdPoolCounts {
  readonly total: number;
  readonly idle: number;
  readonly active: number;
  readonly waiting: number;
}

/** The pool of attachments one session holds. */
export interface FirebirdPool {
  acquire(): Promise<FirebirdAttachment>;
  counts(): FirebirdPoolCounts;
  destroy(): Promise<void>;
}

/**
 * The driver's statement types the package reads (its `isc_info_sql_stmt_*` values): a cursor's, a procedure's, the
 * transaction controls', and a cursor's taken for update.
 */
export const STATEMENT_TYPES = Object.freeze({
  select: 1,
  execProcedure: 8,
  startTransaction: 9,
  commit: 10,
  rollback: 11,
  selectForUpdate: 12,
});

/** The BLOB sub-type that holds text, which the driver reads as text under `blobAsText`. */
const TEXT_BLOB = 1;

/** A text BLOB's reader, as the driver answers one under `blobAsText` (`PendingTextBlobResolver`). */
type TextBlobReader = (transaction: unknown) => Promise<{ readonly value: string }>;

/** The emitter a binary BLOB's reader hands over: its chunks, then its end or its failure. */
interface BlobEmitter {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/** A binary BLOB's reader, as the driver answers one (`BlobFetchCallback`'s reader). */
type BinaryBlobReader = (
  transaction: unknown,
  callback: (error: Error | null | undefined, name?: unknown, emitter?: BlobEmitter) => void,
) => void;

/** The refusal of a BLOB in `column` larger than `byteLimit` bytes. */
function oversizeBlob(column: FirebirdColumn | undefined, index: number, byteLimit: number): QueryError {
  const name = column?.alias === undefined || column.alias === "" ? `${index + 1}` : column.alias;
  return new QueryError(
    `The BLOB in column ${name} holds more than the ${byteLimit} bytes one page of this result may hold, so it was not read. Select a part of it instead, with SUBSTRING(${name} FROM 1 FOR ${byteLimit}).`,
  );
}

/**
 * A binary BLOB's bytes, read in `transaction`, or the refusal of one larger than `byteLimit`: each chunk past the
 * limit is counted and let go, and the read runs to its end, which the attachment's protocol needs before its next
 * call.
 */
function readBinaryBlob(
  reader: BinaryBlobReader,
  transaction: unknown,
  byteLimit: number,
  refusal: () => QueryError,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    reader(transaction, (error, _name, emitter) => {
      if (error) return reject(error);
      if (emitter === undefined) return reject(new Error("node-firebird answered a BLOB reader with no emitter."));
      const chunks: Buffer[] = [];
      let size = 0;
      emitter.on("data", (chunk) => {
        size += chunk.length;
        if (size <= byteLimit) chunks.push(chunk);
        else chunks.length = 0;
      });
      emitter.on("end", () => (size > byteLimit ? reject(refusal()) : resolve(Buffer.concat(chunks, size))));
      emitter.on("error", reject);
    });
  });
}

/** `row`'s cells, each BLOB reader read in `transaction` under `byteLimit`, one after another. */
async function readCells(
  row: readonly unknown[],
  output: readonly FirebirdColumn[],
  transaction: unknown,
  byteLimit: number,
): Promise<unknown[]> {
  const cells: unknown[] = [];
  for (const [index, cell] of row.entries()) {
    if (typeof cell !== "function") {
      cells.push(cell);
      continue;
    }
    const column = output[index];
    const refusal = () => oversizeBlob(column, index, byteLimit);
    if (column?.subType === TEXT_BLOB) {
      // oxlint-disable-next-line no-await-in-loop -- one BLOB at a time: each read is a call on the one attachment.
      const { value } = await (cell as TextBlobReader)(transaction);
      if (Buffer.byteLength(value, "utf8") > byteLimit) throw refusal();
      cells.push(value);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one BLOB at a time: each read is a call on the one attachment.
      cells.push(await readBinaryBlob(cell as BinaryBlobReader, transaction, byteLimit, refusal));
    }
  }
  return cells;
}

/** The shape the driver's `fetch` answers: rows positional where `asObject` is not set, and whether it read the end. */
interface DriverFetch {
  readonly data?: readonly (readonly unknown[])[];
  readonly fetched: boolean;
}

/** The members of the driver's statement the seam reads, each declared public by lib/wire/statement.d.ts. */
interface DriverStatement {
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  readonly input: readonly FirebirdColumn[];
  executeAsync(transaction: unknown, params?: unknown[]): Promise<unknown>;
  fetchAsync(transaction: unknown, count: number): Promise<DriverFetch>;
  dropAsync(): Promise<void>;
}

/** The members of the driver's transaction the seam reads, each declared public by lib/types.d.ts. */
interface DriverTransaction {
  newStatementAsync(query: string): Promise<DriverStatement>;
  commitAsync(): Promise<void>;
  rollbackAsync(): Promise<void>;
}

/** The members of the driver's database the seam reads, each declared public by lib/types.d.ts. */
interface DriverDatabase {
  transactionAsync(options: { readonly readOnly: boolean }): Promise<DriverTransaction>;
  cancelAsync(): Promise<void>;
  detachAsync(): Promise<void>;
}

/** The rows a singleton execute answered: the driver's `{ data }` record holds them, positional. */
function singletonRows(answer: unknown): readonly (readonly unknown[])[] {
  if (typeof answer !== "object" || answer === null || !("data" in answer)) return [];
  const data = (answer as { data?: unknown }).data;
  return Array.isArray(data) ? (data as (readonly unknown[])[]) : [];
}

function statementOf(transaction: DriverTransaction, statement: DriverStatement): FirebirdStatement {
  return {
    type: statement.type,
    output: statement.output,
    input: statement.input,
    execute: async (params) => singletonRows(await statement.executeAsync(transaction, [...params])),
    fetch: async (count) => {
      const answer = await statement.fetchAsync(transaction, count);
      return { rows: answer.data ?? [], done: answer.fetched };
    },
    readCells: (row, byteLimit) => readCells(row, statement.output, transaction, byteLimit),
    drop: () => statement.dropAsync(),
  };
}

function transactionOf(transaction: DriverTransaction): FirebirdTransaction {
  return {
    prepare: async (statement) => statementOf(transaction, await transaction.newStatementAsync(statement)),
    commit: () => transaction.commitAsync(),
    rollback: () => transaction.rollbackAsync(),
  };
}

/** The package's attachment over the driver's `database`, whose detach `release` calls. */
function attachmentOf(database: DriverDatabase): FirebirdAttachment {
  return {
    startTransaction: async (transactionOptions) =>
      transactionOf(await database.transactionAsync({ readOnly: transactionOptions.readOnly })),
    cancel: () => database.cancelAsync(),
    release: () => database.detachAsync(),
  };
}

/**
 * An attachment of its own over `options`, outside every pool: its `release` detaches it, which ends it on the server,
 * so nothing a statement left on it (a global temporary table's rows, a role set) reaches another statement.
 */
export async function attachOnce(options: FirebirdOptions): Promise<FirebirdAttachment> {
  return attachmentOf((await attachAsync({ ...options })) as unknown as DriverDatabase);
}

/**
 * The pool of at most `max` attachments over `options`: each attachment the pool dials is attached with exactly these
 * options, so every one dials the same checked address.
 */
export function openPool(options: FirebirdOptions, max: number): FirebirdPool {
  const attachments = pool(max, { ...options });
  return {
    acquire: async () => attachmentOf((await attachments.getAsync()) as unknown as DriverDatabase),
    counts: () => ({
      total: attachments.totalCount,
      idle: attachments.idleCount,
      active: attachments.activeCount,
      waiting: attachments.waitingCount,
    }),
    destroy: () => attachments.destroyAsync(),
  };
}
