/**
 * The PostgreSQL provider's failures, each a class of the contract kind it is raised to Studio as, and the classifier
 * that reads a driver error into one.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: the class names are Studio's error
 * classes the legacy provider raised (src/lib/db/errors.ts at 704cd08d5), each carrying the kind Studio answers that
 * class as, and the words are the legacy provider's sentences unchanged. The shape is SQL Server's package's
 * (packages/provider-mssql/src/errors.ts).
 *
 * `mapDriverError` is the package's copy of Studio's driver error mapping (`mapDatabaseError` in
 * src/lib/db/map-database-error.ts at 704cd08d5) over the `pg` driver's row alone (./driver-errors), since the
 * package's errors come from that driver only. Its steps and their order are the mapping's: the connection words, the
 * access refusals read from the SQLSTATE before the words, the statement's own fault by its SQLSTATE, the engine's own
 * timeout report, the cancel words, the generic timeout words, the row's late statement words, the pool words, and the
 * engine's error kept as it is. One step is the package's own: an error whose SQLSTATE says it is no elapsed time
 * budget (`isNoTimeout`) is read by neither timeout step, and one the statement raised itself by no cancel step. The SQLSTATE a driver error carries rides on the raised record. The steps the row
 * answers nothing for (a configuration refusal, a missing database, a driver code other than the SQLSTATE) are left
 * out. The position the shared mapping kept on a statement error is not: the SDK's error record carries none.
 */
import {
  type AccessRefusal,
  type DriverErrorFields,
  type ProviderErrorKind,
  type ProviderProfileDenyCode,
  providerError,
  SQLSTATE_PATTERN,
} from "@libredb/provider-sdk/errors";
import { POSTGRES_DRIVER_ERRORS } from "./driver-errors";

/** What a transaction call answers when no transaction is open: Studio's sentence, byte for byte. */
export const NO_ACTIVE_TRANSACTION = "No active transaction";

/**
 * What a transaction call answers when the server accepted `BEGIN` and opened no transaction, so nothing run in it
 * could be rolled back: Studio's sentence, byte for byte.
 */
export const NO_TRANSACTION_OPENED =
  "This server accepted BEGIN but did not open a transaction, so nothing run in it could be rolled back. Transactions and SANDBOX are not available on this connection.";

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class PostgresError extends Error {
  /** The SQLSTATE the driver reported for the error this one was mapped from, when it reported one. */
  sqlState?: string;

  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
  ) {
    super(message);
    this.name = "PostgresError";
  }
}

/** An error of the engine no narrower class names: the contract's `database` kind. */
export class DatabaseError extends PostgresError {
  constructor(message: string) {
    super(message, "database");
    this.name = "DatabaseError";
  }
}

/** A configuration refused before any connect: the contract's `config` kind. */
export class DatabaseConfigError extends PostgresError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached: the contract's `connection` kind. */
export class ConnectionError extends PostgresError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/**
 * A held transaction whose session ended: the contract's `transaction-lost` kind. `beforeSend` says the session was
 * found ended before anything was sent, which the raised record states as the `not-sent` outcome; without it the
 * statement may have reached the server.
 */
export class TransactionLostError extends PostgresError {
  readonly beforeSend: boolean;

  constructor(message: string, options: { readonly beforeSend?: true } = {}) {
    super(message, "transaction-lost");
    this.name = "TransactionLostError";
    this.beforeSend = options.beforeSend === true;
  }
}

/** A refused credential: the contract's `authentication` kind. */
class AuthenticationError extends PostgresError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A privilege the credential lacks: the contract's `permission` kind. */
class PermissionDeniedError extends PostgresError {
  constructor(message: string) {
    super(message, "permission");
    this.name = "PermissionDeniedError";
  }
}

/** A pool that could not hand out a connection: the contract's `pool-exhausted` kind. */
export class PoolExhaustedError extends PostgresError {
  constructor(message: string) {
    super(message, "pool-exhausted");
    this.name = "PoolExhaustedError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class QueryError extends PostgresError {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/** A statement stopped by a cancel: the contract's `cancelled` kind. */
class QueryCancelledError extends PostgresError {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/** A statement that ran past a time limit the engine or the driver set: the contract's `timeout` kind. */
class TimeoutError extends PostgresError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A read-only result past its row budget, refused and never cut: the contract's `row-budget-refusal` kind. */
export class RowBudgetRefusal extends PostgresError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** A read-only result past its byte budget, refused and never cut: the contract's `byte-budget-refusal` kind. */
export class ByteBudgetRefusal extends PostgresError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A read-only statement whose call's deadline passed before it was sent: the contract's `time-budget-refusal` kind. */
export class TimeBudgetRefusal extends PostgresError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** The agent read-only profile refused at open, with the reason Studio answers it under. */
export class ExecutionProfileError extends PostgresError {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * The SQLSTATE classes that name a fault of the statement itself (#1427): `0A` feature not supported, `21`
 * cardinality violation, `22` data exception, `23` integrity constraint violation, `42` syntax error or access rule
 * violation and `44` WITH CHECK OPTION violation.
 */
const STATEMENT_SQLSTATE = /^(0A|2[123]|4[24])[0-9A-Z]{3}$/;

/** SQLSTATEs of a refused privilege, and the class of a refused credential. */
const PRIVILEGE_SQLSTATES = new Set(["42501", "42502"]);
const CREDENTIAL_SQLSTATE_CLASS = "28";

/** The words of a refused credential, read only in an error that carries no code. */
const CREDENTIAL_WORDS = ["password", "authentication", "access denied"];

/** The words of a cancelled statement any driver may use. */
const CANCELLED_WORDS = ["query was cancelled", "kill query"];

/** The SQLSTATE in a driver error's own code fields, or undefined. */
function driverSqlstate(fields: DriverErrorFields): string | undefined {
  return [fields.code, fields.sqlState, fields.sqlstate].find(
    (state): state is string => typeof state === "string" && SQLSTATE_PATTERN.test(state),
  );
}

/** Whether the driver's own code fields say the statement is at fault (#1427), never its words. */
function isStatementFault(fields: DriverErrorFields): boolean {
  return [fields.code, fields.sqlState, fields.sqlstate].some(
    (state) => typeof state === "string" && STATEMENT_SQLSTATE.test(state),
  );
}

/**
 * Whether the SQLSTATE says the server refused the caller, and how: a refusal, `null` when the SQLSTATE names neither,
 * and `undefined` when the error carries none, so only the last is read by its words.
 */
function accessRefusalOf(fields: DriverErrorFields): AccessRefusal | null | undefined {
  const sqlstate = driverSqlstate(fields);
  if (sqlstate === undefined) return undefined;
  if (PRIVILEGE_SQLSTATES.has(sqlstate)) return "privilege";
  if (sqlstate.startsWith(CREDENTIAL_SQLSTATE_CLASS)) return "credential";
  return null;
}

/**
 * SQLSTATE class `P0`, PL/pgSQL's own: an error the statement raised itself, `P0001` a `RAISE EXCEPTION`, `P0004` an
 * `ASSERT` that failed. Its words are its author's, so they never say what the server did.
 */
const RAISED_SQLSTATE = /^P0[0-9A-Z]{3}$/;

/** `query_canceled`, the SQLSTATE of a cancelled statement, an elapsed statement or lock timeout among them. */
const QUERY_CANCELED_SQLSTATE = "57014";

/** Whether the driver's SQLSTATE says the statement raised the error itself. */
function isRaised(fields: DriverErrorFields): boolean {
  const sqlstate = driverSqlstate(fields);
  return sqlstate !== undefined && RAISED_SQLSTATE.test(sqlstate);
}

/**
 * Whether the driver's SQLSTATE says the error is no time budget that elapsed, whatever its words: an error the
 * statement raised itself (`RAISE EXCEPTION 'timed out while waiting'`), and a `query_canceled` that names no timeout,
 * which is an operator's cancel or the limit a statement set on its own wait. PostgreSQL's two budgets say "timeout"
 * in their own words ("due to statement timeout", "due to lock timeout"). Neither the row's timeout report nor the
 * generic timeout words are then read, and the engine's text reaches the reader as it is.
 */
function isNoTimeout(message: string, fields: DriverErrorFields): boolean {
  return isRaised(fields) || (driverSqlstate(fields) === QUERY_CANCELED_SQLSTATE && !message.includes("timeout"));
}

/** The class of a driver error, by the mapping's steps in their order. */
function mapNativeError(error: Error): PostgresError {
  const message = error.message.toLowerCase();
  const fields = error as DriverErrorFields;

  if (
    message.includes("econnrefused") ||
    message.includes("connection refused") ||
    message.includes("connect etimedout") ||
    message.includes("getaddrinfo")
  ) {
    return new ConnectionError(`Failed to connect to postgres database: ${error.message}`);
  }

  const refusal = accessRefusalOf(fields);
  if (refusal === "privilege" || (refusal === undefined && message.includes("permission denied"))) {
    return new PermissionDeniedError(`Permission denied: ${error.message}`);
  }
  if (refusal === "credential" || (refusal === undefined && CREDENTIAL_WORDS.some((word) => message.includes(word)))) {
    return new AuthenticationError(`Authentication failed: ${error.message}`);
  }

  // The statement's own fault, its message kept unprefixed, since the reader corrects the statement from it.
  if (isStatementFault(fields)) return new QueryError(error.message);

  // An error whose SQLSTATE says it is no elapsed time budget is never read as a timeout by its words, and one the
  // statement raised itself is no cancel either.
  const mayBeTimeout = !isNoTimeout(message, fields);

  // The engine's own report of a time budget that elapsed, read before the cancel words it shares.
  if (mayBeTimeout && POSTGRES_DRIVER_ERRORS.timeout(message)) return new TimeoutError(error.message);

  if (
    !isRaised(fields) &&
    (POSTGRES_DRIVER_ERRORS.cancelled(message) || CANCELLED_WORDS.some((word) => message.includes(word)))
  ) {
    return new QueryCancelledError("Query was cancelled");
  }

  if (mayBeTimeout && (message.includes("timeout") || message.includes("timed out"))) {
    return new TimeoutError(`Query timeout: ${error.message}`);
  }

  const late = POSTGRES_DRIVER_ERRORS.late(message, error);
  if (late !== undefined) return new QueryError(late.message);

  if (message.includes("pool") || message.includes("too many connections")) {
    return new PoolExhaustedError(`Connection pool error: ${error.message}`);
  }

  return new DatabaseError(error.message);
}

/**
 * A driver failure as the package's own error: the package's errors pass as they are, an `Error` is read by the
 * mapping's steps with the driver's SQLSTATE kept, and any other thrown value becomes a `database` error of its text.
 */
export function mapDriverError(error: unknown): PostgresError {
  if (error instanceof PostgresError) return error;
  if (!(error instanceof Error)) return new DatabaseError(String(error));
  const mapped = mapNativeError(error);
  const sqlstate = driverSqlstate(error as DriverErrorFields);
  if (sqlstate !== undefined) mapped.sqlState = sqlstate;
  return mapped;
}

/**
 * A failure as the record throws it: a `PostgresError` as `providerError`'s value of its kind and words, with its
 * SQLSTATE, on a profile refusal its deny code, and on a transaction lost before anything was sent the `not-sent`
 * outcome, carrying the failure as its `cause` (installed as the `Error` constructor's `cause` option installs it:
 * writable, configurable and not enumerable); anything else as itself, so a defect of ours surfaces as itself and is
 * never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof PostgresError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.sqlState === undefined ? {} : { sqlState: error.sqlState }),
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error instanceof TransactionLostError && error.beforeSend ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
