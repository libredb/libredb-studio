/**
 * The DuckDB provider's failures, each a class of the contract kind it is raised to Studio as, and the readings that
 * turn DuckDB's own error text into one.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: the class names are Studio's error
 * classes the legacy provider raised (src/lib/db/errors.ts at 1689df5c3), each carrying the kind Studio answers that
 * class as, and the words are the legacy provider's sentences unchanged.
 *
 * `describeOpenFailure` and `readLockHolderPid` are the legacy open-failure translation
 * (src/lib/db/providers/sql/duckdb/client.ts at 1689df5c3). `mapDuckDBError` is the legacy provider's mapping
 * (src/lib/db/providers/sql/duckdb/index.ts at 1689df5c3) and, for an error with no prefix it reads, the steps of
 * Studio's driver error mapping it fell back on (`mapDatabaseError` in src/lib/db/map-database-error.ts at 1689df5c3)
 * that read an error's words: `@duckdb/node-api` raises a plain `Error` carrying no code, SQLSTATE or driver row, so the
 * mapping's steps that read those answer nothing for it and are not copied.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class DuckDBError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
  ) {
    super(message);
    this.name = "DuckDBError";
  }
}

/** An error of the engine no narrower class names: the contract's `database` kind. */
export class DatabaseError extends DuckDBError {
  constructor(message: string) {
    super(message, "database");
    this.name = "DatabaseError";
  }
}

/** A configuration refused before any open: the contract's `config` kind. */
export class DatabaseConfigError extends DuckDBError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A database file that could not be opened, or a driver that could not be loaded: the contract's `connection` kind. */
export class ConnectionError extends DuckDBError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A refused credential: the contract's `authentication` kind. */
export class AuthenticationError extends DuckDBError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A privilege the process lacks: the contract's `permission` kind. */
class PermissionDeniedError extends DuckDBError {
  constructor(message: string) {
    super(message, "permission");
    this.name = "PermissionDeniedError";
  }
}

/** A pool that could not hand out a connection: the contract's `pool-exhausted` kind. */
class PoolExhaustedError extends DuckDBError {
  constructor(message: string) {
    super(message, "pool-exhausted");
    this.name = "PoolExhaustedError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class QueryError extends DuckDBError {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/**
 * A statement the package refused before sending it, so the engine never saw it: the contract's `refused-before-send`
 * kind, thrown with the not-sent outcome (the read-only statement guard, ./read-only-guard.ts).
 */
export class RefusedBeforeSendError extends DuckDBError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** A statement stopped by a cancel: the contract's `cancelled` kind. */
export class QueryCancelledError extends DuckDBError {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/** A statement that ran past a time limit: the contract's `timeout` kind. */
class TimeoutError extends DuckDBError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A read-only result past its row budget, refused and never cut: the contract's `row-budget-refusal` kind. */
export class RowBudgetRefusal extends DuckDBError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** A read-only result past its byte budget, refused and never cut: the contract's `byte-budget-refusal` kind. */
export class ByteBudgetRefusal extends DuckDBError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A read-only statement that ran past its time budget, its result refused: the contract's `time-budget-refusal` kind. */
export class TimeBudgetRefusal extends DuckDBError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** The agent read-only profile refused, with the reason Studio answers it under. */
export class ExecutionProfileError extends DuckDBError {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

// ============================================================================
// Lock diagnosis
// ============================================================================

/**
 * DuckDB's own words for "another OS process holds this file".
 *
 * Worth its own message because the engine's sentence is accurate but unactionable
 * on its own, and because the situation is COMMON here rather than exotic: DuckDB
 * takes the lock at open and refuses a second opener even in read-only mode
 * (measured), so a user who left `duckdb warehouse.duckdb` running in a terminal
 * cannot open the same file in Studio at all. The holding PID is in the engine's
 * text and is the one thing that ends the confusion, so it is kept verbatim.
 */
const LOCK_CONFLICT_MARKER = "conflicting lock is held";

/** The PID DuckDB named as holding the lock, when its message names one. */
export function readLockHolderPid(message: string): number | null {
  const match = /\(PID (\d+)\)/.exec(message);
  return match === null ? null : Number(match[1]);
}

/** DuckDB's class prefix of a failure of the filesystem, which a refused open of a file carries. */
const IO_ERROR_PREFIX = "IO Error:";

/**
 * The open failure, translated.
 *
 * Three shapes get their own sentence because each is ordinary and none explains
 * itself: the cross-process lock above, a read-only open of a file that is not
 * there (DuckDB does not create it, by design, which is exactly what makes the
 * read-only handle safe - but "database does not exist" arriving as a raw stack
 * trace tells nobody that), and a read-only open refused while this process holds
 * the file read-write (`besideWriter`, which `openDuckDBClient` knows from the
 * shared writers it holds). Windows refuses that open in its own localized words
 * (`IO Error: Cannot open file "<path>": The process cannot access the file because
 * it is being used by another process.`, measured on windows-latest, CI run
 * 47643337025), while Linux and macOS admit it; so it is read off DuckDB's English
 * class prefix and the fact that this process holds the file, never off the
 * operating system's words or the platform. The lock conflict keeps precedence, as
 * it names the process to ask; the engine's message is always appended.
 */
export function describeOpenFailure(
  error: unknown,
  path: string,
  readOnly: boolean,
  besideWriter = false,
): ConnectionError {
  const message = error instanceof Error ? error.message : String(error);
  const lowered = message.toLowerCase();

  if (lowered.includes(LOCK_CONFLICT_MARKER)) {
    const pid = readLockHolderPid(message);
    const holder = pid === null ? "another process" : `process ${pid}`;
    return new ConnectionError(
      `DuckDB file ${path} is locked by ${holder}. DuckDB admits one operating-system process per database file, in read-only mode too, so the other process has to release it first. Engine message: ${message}`,
    );
  }

  if (besideWriter && message.startsWith(IO_ERROR_PREFIX)) {
    return new ConnectionError(
      `DuckDB database ${path} is open read-write in this Studio's editor session, and this platform refuses a second, read-only open of a file the Studio process already holds, so the read-only session the agent and MCP tools read through cannot open it. Disconnect this connection in the editor, or wait until Studio closes its idle session, then try again. Engine message: ${message}`,
    );
  }

  if (readOnly && lowered.includes("does not exist")) {
    return new ConnectionError(
      `DuckDB database ${path} does not exist and a read-only handle will not create one. Engine message: ${message}`,
    );
  }

  return new ConnectionError(`Failed to open DuckDB database ${path}: ${message}`);
}

// ============================================================================
// Error mapping
// ============================================================================

/**
 * DuckDB prefixes every error with the class that raised it, so the classification is
 * read off that prefix rather than guessed from the sentence.
 *
 * The word steps below cannot be read first here, and the reason is concrete:
 * they classify on substrings, and `Binder Error: Referenced column "password" not
 * found in FROM clause!` contains "password", so a mistyped column name in a users
 * table would be reported to the operator as an AUTHENTICATION failure. Reading the
 * prefix first ends that whole class of misreading; anything without a recognised
 * prefix still falls through to the word steps.
 */
const QUERY_ERROR_PREFIXES = [
  "Parser Error",
  "Binder Error",
  "Catalog Error",
  "Conversion Error",
  "Invalid Input Error",
  "Constraint Error",
  "Out of Range Error",
  "Not implemented Error",
  "Permission Error",
  "Serialization Error",
  "TransactionContext Error",
];

/** DuckDB's own word for a statement `interrupt()` stopped. */
const INTERRUPT_PREFIX = "INTERRUPT Error";

/** The words of a refused credential, read only in an error no prefix above classified. */
const CREDENTIAL_WORDS = ["password", "authentication", "access denied"];

/** The words of a cancelled statement any driver may use. */
const CANCELLED_WORDS = ["query was cancelled", "kill query"];

/** The class of an error no DuckDB prefix names, by the word steps of Studio's mapping in their order. */
function mapByWords(message: string): DuckDBError {
  const lowered = message.toLowerCase();

  if (
    lowered.includes("econnrefused") ||
    lowered.includes("connection refused") ||
    lowered.includes("connect etimedout") ||
    lowered.includes("getaddrinfo")
  ) {
    return new ConnectionError(`Failed to connect to duckdb database: ${message}`);
  }

  if (lowered.includes("permission denied")) return new PermissionDeniedError(`Permission denied: ${message}`);
  if (CREDENTIAL_WORDS.some((word) => lowered.includes(word))) {
    return new AuthenticationError(`Authentication failed: ${message}`);
  }

  if (CANCELLED_WORDS.some((word) => lowered.includes(word))) return new QueryCancelledError("Query was cancelled");

  if (lowered.includes("timeout") || lowered.includes("timed out")) {
    return new TimeoutError(`Query timeout: ${message}`);
  }

  if (lowered.includes("pool") || lowered.includes("too many connections")) {
    return new PoolExhaustedError(`Connection pool error: ${message}`);
  }

  return new DatabaseError(message);
}

/**
 * A failure of a call that reached the engine, as the package's own error: the package's errors pass as they are, an
 * interrupt is a cancellation, a lock conflict raised mid-session gets the open's sentence, an error opening with one
 * of DuckDB's statement prefixes is a query error in the engine's own words, and anything else is read by its words.
 */
export function mapDuckDBError(error: unknown): DuckDBError {
  if (error instanceof DuckDBError) return error;

  const message = error instanceof Error ? error.message : String(error);

  if (message.startsWith(INTERRUPT_PREFIX)) return new QueryCancelledError("Query was cancelled");

  // A lock conflict can arrive mid-session as well as at open - a `CHECKPOINT` or an
  // `ATTACH` re-takes the lock - so the same actionable sentence is produced here.
  if (message.toLowerCase().includes(LOCK_CONFLICT_MARKER)) {
    return describeOpenFailure(error, "the database file", false);
  }

  if (QUERY_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix))) return new QueryError(message);

  if (!(error instanceof Error)) return new DatabaseError(message);
  return mapByWords(message);
}

/**
 * A failure as the record throws it: a `DuckDBError` as `providerError`'s value of its kind and words, a profile
 * refusal with its deny code and a refusal before send with the not-sent outcome, carrying the failure as its `cause`
 * (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable);
 * anything else as itself, so a defect of ours surfaces as itself and is never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof DuckDBError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error instanceof RefusedBeforeSendError ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
