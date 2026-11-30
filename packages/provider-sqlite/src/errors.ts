/**
 * The SQLite provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: a configuration refused before any open
 * is a configuration error, a file that could not be opened a connection error, a statement the engine refused a query
 * error, a statement stopped by a cancel the `cancelled` kind, a statement stopped by the worker's watchdog the `timeout`
 * kind, and the agent read-only boundary's refusals the execution profile's and the read budget's kinds. The words are
 * the legacy provider's sentences unchanged.
 *
 * What a driver failure is (`driverFailure`) is the package's own reading of the legacy driver error row
 * (src/lib/db/providers/sql/sqlite-driver-errors.ts before the move): a `node:sqlite` error carries `code`
 * `ERR_SQLITE_ERROR` and SQLite's extended result code in `errcode`, and the primary codes SQLITE_ERROR (1),
 * SQLITE_CONSTRAINT (19), SQLITE_MISMATCH (20) and SQLITE_RANGE (25) are the statement's own fault. Every other failure
 * keeps the `database` kind the legacy mapper gave it.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type SQLiteErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "query"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "timeout"
  | "cancelled"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class SQLiteError extends Error {
  constructor(
    message: string,
    readonly kind: SQLiteErrorKind,
  ) {
    super(message);
    this.name = "SQLiteError";
  }
}

/** A configuration the package refuses before any open: the contract's `config` kind. */
export class SQLiteConfigError extends SQLiteError {
  constructor(message: string) {
    super(message, "config");
    this.name = "SQLiteConfigError";
  }
}

/** A database file that could not be opened: the contract's `connection` kind. */
export class SQLiteConnectionError extends SQLiteError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "SQLiteConnectionError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class SQLiteQueryError extends SQLiteError {
  constructor(message: string) {
    super(message, "query");
    this.name = "SQLiteQueryError";
  }
}

/** The agent read-only profile refused at open, with the reason Studio answers it under. */
export class SQLiteProfileError extends SQLiteError {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "SQLiteProfileError";
  }
}

/** A read-only answer past one of its budgets, refused and never cut: the read budget's three kinds. */
export class SQLiteBudgetRefusal extends SQLiteError {
  constructor(message: string, kind: Extract<SQLiteErrorKind, `${string}-budget-refusal`>) {
    super(message, kind);
    this.name = "SQLiteBudgetRefusal";
  }
}

/**
 * The child process's own failure: a request it answered with an error, a child that exited or was stopped, a pipe
 * that failed, or a request no answer reached in time. `stop` says which of the last ones it is, so the provider maps
 * a cancel to `cancelled` and a watchdog to `timeout`; `code` and `errcode` are what the driver in the child raised.
 */
export class SQLiteWorkerError extends Error {
  constructor(
    message: string,
    readonly stop?: "cancelled" | "timed-out",
    readonly code?: unknown,
    readonly errcode?: unknown,
  ) {
    super(message);
    this.name = "SQLiteWorkerError";
  }
}

/** SQLite's primary result codes that are the statement's own fault. */
const STATEMENT_RESULT_CODES: ReadonlySet<number> = new Set([1, 19, 20, 25]);

/** Whether a driver failure's fields say the statement itself was at fault. */
function isStatementFault(error: { readonly code?: unknown; readonly errcode?: unknown }): boolean {
  return (
    error.code === "ERR_SQLITE_ERROR" &&
    typeof error.errcode === "number" &&
    STATEMENT_RESULT_CODES.has(error.errcode & 0xff)
  );
}

/**
 * A failure of a call that reached the engine, as the package's own error: the package's errors pass as they are, a
 * stopped worker request as `cancelled` or `timeout`, a statement fault as `query`, and every other `Error` as
 * `database`, the engine's words kept. A value that is not an `Error` is a defect and passes as itself.
 */
export function driverFailure(error: unknown): unknown {
  if (error instanceof SQLiteError || !(error instanceof Error)) return error;
  if (error instanceof SQLiteWorkerError) {
    if (error.stop === "cancelled") return new SQLiteError("Query was cancelled", "cancelled");
    if (error.stop === "timed-out") return new SQLiteError(`Query timeout: ${error.message}`, "timeout");
  }
  const fields = error as { readonly code?: unknown; readonly errcode?: unknown };
  return isStatementFault(fields) ? new SQLiteQueryError(error.message) : new SQLiteError(error.message, "database");
}

/**
 * A failure as the record throws it: a `SQLiteError` as `providerError`'s value of its kind and words, carrying the
 * failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and
 * not enumerable, since `providerError`'s details hold no cause), a profile refusal with its deny code, and anything
 * else as itself, so a defect of ours surfaces as itself and is never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof SQLiteError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof SQLiteProfileError ? { reasonCode: error.reasonCode } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
