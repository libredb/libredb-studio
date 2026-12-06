/**
 * The MySQL provider's failures, each a class of the contract kind it is raised to Studio as, and the classifier that
 * reads a driver error into one.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: the class names are Studio's error
 * classes the legacy provider raised (src/lib/db/errors.ts at a3e79b594), each carrying the kind Studio answers that
 * class as, and the words are the legacy provider's sentences unchanged.
 *
 * `mapDriverError` is the package's copy of Studio's driver error mapping (`mapDatabaseError` in
 * src/lib/db/map-database-error.ts at a3e79b594) over the `mysql2` driver's row alone (./driver-errors), since the
 * package's errors come from that driver only. Its steps and their order are the mapping's: the connection words, the
 * access refusals read from the driver's code before its words, the statement's own fault by its code (an account
 * limit the row says is not the statement's fault read first), the cancel the server's interruption sentence names,
 * the timeout words, the pool words, and the engine's error kept as it is. The mapping's other steps (a configuration
 * refusal, a missing database, an engine's own timeout sentence and the late message reads) read members the mysql2
 * row does not state, so they answer nothing here and are not copied. The SQLSTATE a driver error carries rides on the
 * raised record.
 */
import {
  type AccessRefusal,
  type DriverErrorFields,
  type ProviderErrorKind,
  type ProviderProfileDenyCode,
  providerError,
  SQLSTATE_PATTERN,
} from "@libredb/provider-sdk/errors";
import { MYSQL_DRIVER_ERRORS } from "./driver-errors";

/** What a transaction call answers when no transaction is open: Studio's sentence, byte for byte. */
export const NO_ACTIVE_TRANSACTION = "No active transaction";

/**
 * What a begin answers when the server accepted BEGIN and reported no open transaction: Studio's sentence, byte for
 * byte (src/lib/db/errors.ts at a3e79b594).
 */
export const NO_TRANSACTION_OPENED =
  "This server accepted BEGIN but did not open a transaction, so nothing run in it could be rolled back. Transactions and SANDBOX are not available on this connection.";

/**
 * What a begin that requires the reported state answers when the server reported none: Studio's sentence, byte for
 * byte (src/lib/db/errors.ts at a3e79b594). SANDBOX asks for that state, because it tells the user their changes were
 * rolled back, and on such a server nothing Studio can read would show it.
 */
export const TRANSACTION_STATE_UNREPORTED =
  "This server does not report whether a transaction is open, so Studio cannot prove that SANDBOX rolled anything back. SANDBOX is not available on this connection; BEGIN, COMMIT and ROLLBACK still are.";

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class MysqlError extends Error {
  /** The SQLSTATE the driver reported for the error this one was mapped from, when it reported one. */
  sqlState?: string;

  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
  ) {
    super(message);
    this.name = "MysqlError";
  }
}

/** An error of the engine no narrower class names: the contract's `database` kind. */
class DatabaseError extends MysqlError {
  constructor(message: string) {
    super(message, "database");
    this.name = "DatabaseError";
  }
}

/** A configuration refused before any connect: the contract's `config` kind. */
export class DatabaseConfigError extends MysqlError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached: the contract's `connection` kind. */
export class ConnectionError extends MysqlError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A refused credential: the contract's `authentication` kind. */
class AuthenticationError extends MysqlError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A privilege the credential lacks: the contract's `permission` kind. */
class PermissionDeniedError extends MysqlError {
  constructor(message: string) {
    super(message, "permission");
    this.name = "PermissionDeniedError";
  }
}

/** A pool that could not hand out a connection: the contract's `pool-exhausted` kind. */
class PoolExhaustedError extends MysqlError {
  constructor(message: string) {
    super(message, "pool-exhausted");
    this.name = "PoolExhaustedError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class QueryError extends MysqlError {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/** A statement stopped by a cancel: the contract's `cancelled` kind. */
class QueryCancelledError extends MysqlError {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/** A statement that ran past a time limit the engine or the driver set: the contract's `timeout` kind. */
class TimeoutError extends MysqlError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A read-only result past its row budget, refused and never cut: the contract's `row-budget-refusal` kind. */
export class RowBudgetRefusal extends MysqlError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** A read-only result past its byte budget, refused and never cut: the contract's `byte-budget-refusal` kind. */
export class ByteBudgetRefusal extends MysqlError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A read-only statement cancelled at its time budget: the contract's `time-budget-refusal` kind. */
export class TimeBudgetRefusal extends MysqlError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** The agent read-only profile refused at open, with the reason Studio answers it under. */
export class ExecutionProfileError extends MysqlError {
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

/** SQLSTATEs of a refused privilege, and the class of a refused credential (MySQL gives its 1045 and 1698 `28000`). */
const PRIVILEGE_SQLSTATES = new Set(["42501", "42502"]);
const CREDENTIAL_SQLSTATE_CLASS = "28";

/** The words of a refused credential, read only in an error that carries no code. The mysql2 row states none. */
const CREDENTIAL_WORDS = ["password", "authentication", "access denied"];

/** The words of a cancelled statement any driver may use. */
const CANCELLED_WORDS = ["query was cancelled", "kill query"];

/** The SQLSTATE in a driver error's own code fields, or undefined. */
function driverSqlstate(fields: DriverErrorFields): string | undefined {
  return [fields.code, fields.sqlState, fields.sqlstate].find(
    (state): state is string => typeof state === "string" && SQLSTATE_PATTERN.test(state),
  );
}

/**
 * Whether the driver's own code fields say the statement is at fault (#1427), never its words. An account limit
 * (1203, 1226) carries SQLSTATE `42000` and is not the statement's fault, so the row's answer is read first.
 */
function isStatementFault(fields: DriverErrorFields): boolean {
  if (MYSQL_DRIVER_ERRORS.notStatementFault(fields)) return false;
  for (const state of [fields.code, fields.sqlState, fields.sqlstate]) {
    if (typeof state === "string" && STATEMENT_SQLSTATE.test(state)) return true;
  }
  return false;
}

/**
 * Whether the driver's code fields say the server refused the caller, and how: a refusal, `null` when the code names
 * neither, and `undefined` when the error carries no code, so only the last is read by its words.
 */
function accessRefusalOf(fields: DriverErrorFields): AccessRefusal | null | undefined {
  const sqlstate = driverSqlstate(fields);
  if (sqlstate !== undefined && PRIVILEGE_SQLSTATES.has(sqlstate)) return "privilege";
  if (sqlstate?.startsWith(CREDENTIAL_SQLSTATE_CLASS)) return "credential";
  const refusal = MYSQL_DRIVER_ERRORS.accessRefusal(fields);
  if (refusal !== undefined) return refusal;
  return sqlstate !== undefined || MYSQL_DRIVER_ERRORS.carriesCode(fields) ? null : undefined;
}

/** The class of a driver error, by the mapping's steps in their order. */
function mapNativeError(error: Error): MysqlError {
  const message = error.message.toLowerCase();
  const fields = error as DriverErrorFields;

  if (
    message.includes("econnrefused") ||
    message.includes("connection refused") ||
    message.includes("connect etimedout") ||
    message.includes("getaddrinfo")
  ) {
    return new ConnectionError(`Failed to connect to mysql database: ${error.message}`);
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

  if (MYSQL_DRIVER_ERRORS.cancelled(message) || CANCELLED_WORDS.some((word) => message.includes(word))) {
    return new QueryCancelledError("Query was cancelled");
  }

  if (message.includes("timeout") || message.includes("timed out")) {
    return new TimeoutError(`Query timeout: ${error.message}`);
  }

  if (message.includes("pool") || message.includes("too many connections")) {
    return new PoolExhaustedError(`Connection pool error: ${error.message}`);
  }

  return new DatabaseError(error.message);
}

/**
 * A driver failure as the package's own error: the package's errors pass as they are, an `Error` is read by the
 * mapping's steps with the driver's SQLSTATE kept, and any other thrown value becomes a `database` error of its text.
 */
export function mapDriverError(error: unknown): MysqlError {
  if (error instanceof MysqlError) return error;
  if (!(error instanceof Error)) return new DatabaseError(String(error));
  const mapped = mapNativeError(error);
  const sqlstate = driverSqlstate(error as DriverErrorFields);
  if (sqlstate !== undefined) mapped.sqlState = sqlstate;
  return mapped;
}

/**
 * A failure as the record throws it: a `MysqlError` as `providerError`'s value of its kind and words, with its
 * SQLSTATE and, on a profile refusal, its deny code, carrying the failure as its `cause` (installed as the `Error`
 * constructor's `cause` option installs it: writable, configurable and not enumerable); anything else as itself, so a
 * defect of ours surfaces as itself and is never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof MysqlError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.sqlState === undefined ? {} : { sqlState: error.sqlState }),
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
