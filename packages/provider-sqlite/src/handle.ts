/**
 * The one way the provider runs a statement, whichever handle holds the database: the child process for a file
 * (./worker.ts), or the in-process driver for an in-memory database and for a file with the worker turned off
 * (`DirectSQLiteHandle` below). Async, because the child's calls cross a process boundary and a synchronous wait would
 * re-block the server the child exists to unblock.
 */
import type { SQLiteDatabase, SQLiteDeclaredColumn, SQLiteStatement } from "./driver";

/** What `queryRows` answers: the raw driver read, before any result shaping. */
export interface SQLiteRawRead {
  readonly values: unknown[][];
  readonly columns: readonly SQLiteDeclaredColumn[];
  readonly returnsRows: boolean;
  readonly changes: number;
}

/** The handle surface the provider uses. */
export interface SQLiteHandle {
  exec(sql: string): Promise<void>;
  all(sql: string, params?: readonly unknown[]): Promise<unknown[]>;
  get(sql: string, params?: readonly unknown[]): Promise<unknown>;
  queryRows(sql: string, params: readonly unknown[], timeoutMs?: number, queryId?: string): Promise<SQLiteRawRead>;
  inTransaction(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * How long an open waits for another connection's lock, in milliseconds, before it fails with "database is locked". It
 * covers the open's PRAGMAs only and is set back to 0 after them, so a statement still fails at once on another
 * writer's lock. Without it the open failed at once when it met another connection's WAL recovery, a last close's
 * checkpoint, or a reader of a file still under a rollback journal.
 */
export const SQLITE_OPEN_BUSY_TIMEOUT_MS = 2000;

/** The rows of a statement that returns rows: read as arrays, then the declared columns, after the rows. */
function readStatementRows(
  stmt: SQLiteStatement,
  params: readonly unknown[],
): { values: unknown[][]; columns: readonly SQLiteDeclaredColumn[] } {
  const values = stmt.values(...params);
  return { values, columns: stmt.declaredColumns() };
}

/**
 * The in-process handle over the driver's synchronous database, behind the same surface the worker serves, so the
 * provider has one way to run a statement.
 */
export class DirectSQLiteHandle implements SQLiteHandle {
  constructor(private readonly db: SQLiteDatabase) {}

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async all(sql: string, params?: readonly unknown[]): Promise<unknown[]> {
    return this.db.prepare(sql).all(...(params ?? []));
  }

  async get(sql: string, params?: readonly unknown[]): Promise<unknown> {
    return this.db.prepare(sql).get(...(params ?? [])) ?? null;
  }

  async queryRows(sql: string, params: readonly unknown[]): Promise<SQLiteRawRead> {
    const stmt = this.db.prepare(sql);
    if (stmt.returnsRows()) {
      const { values, columns } = readStatementRows(stmt, params);
      return { values, columns, returnsRows: true, changes: 0 };
    }
    // `changes` is `sqlite3_changes()`, which a statement that changes no row leaves as the previous write set it, so
    // node:sqlite handed a DDL statement that count. If `total_changes()` did not move, the statement changed no row.
    // The worker's `query` does the same.
    const before = this.totalChanges();
    const info = stmt.run(...params);
    const changes = this.totalChanges() === before ? 0 : info.changes;
    return { values: [], columns: [], returnsRows: false, changes };
  }

  private totalChanges(): number {
    const row = this.db.prepare("SELECT total_changes() AS n").get() as { n: number };
    return Number(row.n);
  }

  async inTransaction(): Promise<boolean> {
    return this.db.inTransaction;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
