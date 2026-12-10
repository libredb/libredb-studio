/**
 * The in-process SQLite driver: Node's built-in `node:sqlite`, on every runtime.
 *
 * Studio's legacy provider picked `bun:sqlite` under Bun and `node:sqlite` under Node, with `LIBREDB_SQLITE_DRIVER` as
 * an override. A provider package may import no `bun:` module (Studio admits only Node's built-ins), so the package
 * runs `node:sqlite` everywhere and the variable is no longer read. Under Bun that is Bun's own `node:sqlite`, which
 * serves every statement API read here with Node's answers (measured on Bun 1.4.4 against Node v24.22.1: `columns()`,
 * `setReturnArrays()`, `setReadBigInts()` and `isTransaction`, a 64-bit value as a BigInt under `readBigInts`, and two
 * columns of one name kept apart); production runs Node and is unchanged.
 *
 * What Studio measured on the legacy `bun:sqlite` path, moved here from Studio's comments: it handed back the text
 * `'1'` and the integer `1` from one dynamically typed column, so two grid rows could share one key; bun:sqlite
 * 1.4.2 raised on a rollback with no transaction active; `dbstat` was compiled out of it ("no such table: dbstat",
 * Bun 1.3.14 / SQLite 3.53.0, 2026-08-24) and was present again from Bun 1.4.0 / SQLite 3.53.2 (2026-08-31, Linux
 * x86_64, where both drivers returned identical bytes), and the storage panel filled table bytes with
 * `rowCount * 100` until that was removed; and `... LIMIT 50 OFFSET 100` on a hundred-row table answered
 * `rows: 0, fields: []`, so the grid keeps the columns of the rows on screen.
 *
 * The in-process handle serves an in-memory database, which a child process cannot share, and a file when the worker is
 * turned off (`LIBREDB_SQLITE_WORKER=0`); every other file runs in the child (./worker.ts), which runs the same driver.
 *
 * Big integers at the seam: SQLite stores INTEGER as a signed 64-bit value, so an id past 2^53 does not survive a
 * JavaScript number, and node:sqlite throws ERR_OUT_OF_RANGE reading one with its defaults. The handle is opened with
 * `readBigInts`, and every BigInt is converted back at the one seam every row crosses (`withoutBigInts`): a value that
 * fits a number exactly comes back AS a number, so `1`, COUNT(*) and every PRAGMA column are unchanged, and a value
 * that does not fit comes back as its decimal STRING, every digit kept. On the way in, those digits and nothing else are
 * bound back as the 64-bit integer they came from (`toSQLiteBindValue`), the exact inverse, because a column with no
 * affinity never compares a text equal to an integer. Which strings those are is ./int64.ts's to state.
 *
 * A BLOB cell leaves the seam as a `Buffer` over the same memory: a `Buffer` is a `Uint8Array`, so the value codec
 * carries it as bytes.
 */
import { fitsJavaScriptNumber, isSQLiteInt64Digits } from "./int64";
import { SQLiteConfigError } from "./errors";

/**
 * One result column's name and the type it was DECLARED with, `undefined` where SQLite declared none (an expression, a
 * literal, an aggregate, every PRAGMA column, a column declared with no type). A pair rather than a map, because
 * `SELECT 1 AS c, name AS c` really does declare two columns called `c`.
 */
export type SQLiteDeclaredColumn = readonly [name: string, declaredType: string | undefined];

/** The statement surface the package reads. */
export interface SQLiteStatement {
  all(...params: unknown[]): unknown[];
  /**
   * The rows as arrays of values, one per result column in column order: the one read that keeps every column, since
   * `all()` keys each row by column name and `SELECT 1 AS a, 2 AS a` answers one key.
   */
  values(...params: unknown[]): unknown[][];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number };
  /** What the schema DECLARED each result column to be (`sqlite3_column_decltype`), in column order. */
  declaredColumns(): readonly SQLiteDeclaredColumn[];
  /**
   * Whether the statement produces rows, as SQLite reports it: a result column count above zero. The provider routes
   * on this rather than on a leading keyword, which missed WITH, VALUES and every `... RETURNING` (measured 2026-10-03).
   */
  returnsRows(): boolean;
}

/** The database surface the package reads. */
export interface SQLiteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SQLiteStatement;
  /** node:sqlite's close finalizes the statements it tracks and releases every descriptor (measured on Node 24.14.0). */
  close(): void;
  /** Whether this handle has a transaction open, as SQLite reports it (`sqlite3_get_autocommit`). */
  readonly inTransaction: boolean;
}

/** The open options the package passes: SQLite's own read-only open refuses writes and creates no missing file. */
export interface SQLiteOpenOptions {
  readonly readonly?: boolean;
}

export type SQLiteConstructor = new (path: string, options?: SQLiteOpenOptions) => SQLiteDatabase;

/** One 64-bit integer, as a number when that is lossless and as digits when it is not. */
export function normalizeSQLiteBigInt(value: bigint): number | string {
  return fitsJavaScriptNumber(value) ? Number(value) : value.toString();
}

/** One bound parameter, with the digits of a 64-bit integer read back as that integer. */
export function toSQLiteBindValue(param: unknown): unknown {
  return typeof param === "string" && isSQLiteInt64Digits(param) ? BigInt(param) : param;
}

/**
 * Convert the BigInt and BLOB cells of one returned record, in place. A record that is itself a typed array is never a
 * row, and is left alone rather than walked byte by byte.
 */
function normalizeRecordInPlace(record: unknown): unknown {
  if (record === null || record === undefined) return record;
  if (typeof record === "bigint") return normalizeSQLiteBigInt(record);
  if (typeof record !== "object" || ArrayBuffer.isView(record)) return record;
  const row = record as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === "bigint") row[key] = normalizeSQLiteBigInt(value);
    else if (value instanceof Uint8Array) row[key] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return record;
}

/** Minimal structural view of node:sqlite's statement: the members the adapter reads and nothing more. */
interface NodeStatementLike {
  all(...params: unknown[]): unknown;
  setReturnArrays(enabled: boolean): void;
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number | bigint };
  columns(): { name: string; type: string | null }[];
}

/** Minimal structural view of node:sqlite's `DatabaseSync`. */
export interface NodeDatabaseSyncLike {
  exec(sql: string): void;
  prepare(sql: string): NodeStatementLike;
  close(): void;
  readonly isTransaction: boolean;
}

/** node:sqlite's own open options, the ones this adapter maps. */
interface NodeSQLiteOpenOptions {
  readOnly?: boolean;
  readBigInts?: boolean;
}

export type NodeDatabaseSyncConstructor = new (path: string, options?: NodeSQLiteOpenOptions) => NodeDatabaseSyncLike;

/**
 * Adapt node:sqlite's `DatabaseSync`: open it with `readBigInts` and the read-only flag in node's spelling, and send
 * every row and every parameter through the conversions above. A handle that dropped the read-only flag would hand an
 * agent execution profile a writable database. `get()` answers null on a miss, and `run()`'s change count is a number.
 * Exported with an injectable constructor, so its semantics are testable against a stand-in.
 */
export function createNodeSQLiteDriver(DatabaseSyncCtor: NodeDatabaseSyncConstructor): SQLiteConstructor {
  return class NodeSQLiteDatabase implements SQLiteDatabase {
    private readonly db: NodeDatabaseSyncLike;

    constructor(dbPath: string, options?: SQLiteOpenOptions) {
      this.db = new DatabaseSyncCtor(dbPath, { readOnly: options?.readonly === true, readBigInts: true });
    }

    exec(sql: string): void {
      this.db.exec(sql);
    }

    prepare(sql: string): SQLiteStatement {
      const stmt = this.db.prepare(sql);
      const bind = (params: unknown[]): unknown[] => params.map(toSQLiteBindValue);
      const normalizeRows = <T>(rows: T[]): T[] => {
        for (const row of rows) normalizeRecordInPlace(row);
        return rows;
      };
      return {
        all: (...params) => normalizeRows(stmt.all(...bind(params)) as unknown[]),
        values: (...params) => {
          stmt.setReturnArrays(true);
          try {
            return normalizeRows(stmt.all(...bind(params)) as unknown[][]);
          } finally {
            stmt.setReturnArrays(false);
          }
        },
        get: (...params) => normalizeRecordInPlace(stmt.get(...bind(params)) ?? null),
        run: (...params) => ({ changes: Number(stmt.run(...bind(params)).changes) }),
        declaredColumns: () => stmt.columns().map((column) => [column.name, column.type ?? undefined] as const),
        returnsRows: () => stmt.columns().length > 0,
      };
    }

    close(): void {
      this.db.close();
    }

    get inTransaction(): boolean {
      return this.db.isTransaction;
    }
  };
}

/**
 * The node:sqlite-backed driver. The runtime caches the module, so each open imports it again at no cost. A runtime
 * without the module is refused as a configuration error naming the floor.
 */
export async function loadSQLiteDriver(): Promise<SQLiteConstructor> {
  let sqlite: { DatabaseSync: unknown };
  try {
    sqlite = await import("node:sqlite");
  } catch (error) {
    throw new SQLiteConfigError(
      `SQLite's driver node:sqlite is not available in this runtime: ${error instanceof Error ? error.message : String(error)}. It is built into Node.js from 22.13; the supported floor is Node 24 LTS.`,
    );
  }
  return createNodeSQLiteDriver(sqlite.DatabaseSync as NodeDatabaseSyncConstructor);
}
