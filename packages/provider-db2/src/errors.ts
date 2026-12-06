/**
 * The Db2 provider's failures, each a class of the contract kind it is raised to Studio as, and the classifier that
 * reads a driver error into one.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: the class names are Studio's error
 * classes the legacy provider raised (src/lib/db/errors.ts at 367669a4c), each carrying the kind Studio answers that
 * class as, and the words are the legacy provider's sentences unchanged.
 *
 * `mapDriverError` is the package's copy of the legacy provider's mapping (`mapDb2Error` in
 * src/lib/db/providers/sql/db2/driver.ts at 367669a4c) and of Studio's driver error mapping it fell back on
 * (`mapDatabaseError` in src/lib/db/map-database-error.ts at 367669a4c), over db2-node's row alone (./driver-errors),
 * since the package's errors come from that driver only. A failure db2-node raises itself carries a `driverCode`
 * (K17): a parameter refusal is the statement's, a protocol or option failure the driver's. Every other failure takes
 * the mapping's steps in their order: the connection words, the access refusals read from the SQLSTATE and the
 * driver's SQLCODE before its words, the statement's own fault by its SQLSTATE, the cancel words, the timeout words,
 * the pool words, and the engine's error kept as it is. The mapping's other steps read members db2-node's row does not
 * state, so they answer nothing here and are not copied. The SQLSTATE a driver error carries rides on the raised
 * record.
 */
import {
  type AccessRefusal,
  type DriverErrorFields,
  type ProviderErrorKind,
  type ProviderProfileDenyCode,
  providerError,
  SQLSTATE_PATTERN,
} from "@libredb/provider-sdk/errors";
import { DB2_DRIVER_ERRORS } from "./driver-errors";

/** What a transaction call answers when no transaction is open: Studio's sentence, byte for byte. */
export const NO_ACTIVE_TRANSACTION = "No active transaction";

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class Db2Error extends Error {
  /** The SQLSTATE the driver reported for the error this one was mapped from, when it reported one. */
  sqlState?: string;

  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
  ) {
    super(message);
    this.name = "Db2Error";
  }
}

/** An error of the engine or the driver no narrower class names: the contract's `database` kind. */
export class DatabaseError extends Db2Error {
  constructor(message: string) {
    super(message, "database");
    this.name = "DatabaseError";
  }
}

/** A configuration refused before any connect: the contract's `config` kind. */
export class DatabaseConfigError extends Db2Error {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached, or a driver that could not be loaded: the contract's `connection` kind. */
export class ConnectionError extends Db2Error {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A refused credential: the contract's `authentication` kind. */
class AuthenticationError extends Db2Error {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A privilege the credential lacks: the contract's `permission` kind. */
class PermissionDeniedError extends Db2Error {
  constructor(message: string) {
    super(message, "permission");
    this.name = "PermissionDeniedError";
  }
}

/** A pool that could not hand out a connection: the contract's `pool-exhausted` kind. */
class PoolExhaustedError extends Db2Error {
  constructor(message: string) {
    super(message, "pool-exhausted");
    this.name = "PoolExhaustedError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class QueryError extends Db2Error {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/** A statement stopped by a cancel: the contract's `cancelled` kind. */
class QueryCancelledError extends Db2Error {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/** A statement that ran past a time limit: the contract's `timeout` kind. */
export class TimeoutError extends Db2Error {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A read-only result past its row budget, refused and never cut: the contract's `row-budget-refusal` kind. */
export class RowBudgetRefusal extends Db2Error {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** A read-only result past its byte budget, refused and never cut: the contract's `byte-budget-refusal` kind. */
export class ByteBudgetRefusal extends Db2Error {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A read-only statement stopped at its time budget: the contract's `time-budget-refusal` kind. */
export class TimeBudgetRefusal extends Db2Error {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** The agent read-only profile refused, with the reason Studio answers it under. */
export class ExecutionProfileError extends Db2Error {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * The `driverCode`s db2-node 1.0.25 puts on a failure it raises itself, about the statement's parameters: their
 * number, or a value that does not fit its target (K17, fixed).
 */
const PARAMETER_DRIVER_CODES = new Set(["DB2_PARAMETER_COUNT", "DB2_PARAMETER_TYPE"]);

/** The `driverCode`s of a failure that is the driver's own, not the statement's (K17, fixed). */
const DRIVER_FAULT_CODES = new Set(["DB2_PROTOCOL", "DB2_INVALID_OPTION"]);

/**
 * The SQLSTATE classes that name a fault of the statement itself (#1427): `0A` feature not supported, `21`
 * cardinality violation, `22` data exception, `23` integrity constraint violation, `42` syntax error or access rule
 * violation and `44` WITH CHECK OPTION violation.
 */
const STATEMENT_SQLSTATE = /^(0A|2[123]|4[24])[0-9A-Z]{3}$/;

/**
 * SQLSTATEs of a refused privilege, `42501` (Db2's SQL0551N) and `42502` (SQL0552N), and the class of a refused
 * credential, `28`.
 */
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
  const refusal = DB2_DRIVER_ERRORS.accessRefusal(fields);
  if (refusal !== undefined) return refusal;
  return sqlstate !== undefined || DB2_DRIVER_ERRORS.carriesCode(fields) ? null : undefined;
}

/** The class of a driver error with no `driverCode` this package reads, by the mapping's steps in their order. */
function mapNativeError(error: Error): Db2Error {
  const message = error.message.toLowerCase();
  const fields = error as DriverErrorFields;

  if (
    message.includes("econnrefused") ||
    message.includes("connection refused") ||
    message.includes("connect etimedout") ||
    message.includes("getaddrinfo")
  ) {
    return new ConnectionError(`Failed to connect to db2 database: ${error.message}`);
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

  if (CANCELLED_WORDS.some((word) => message.includes(word))) return new QueryCancelledError("Query was cancelled");

  if (message.includes("timeout") || message.includes("timed out")) {
    return new TimeoutError(`Query timeout: ${error.message}`);
  }

  if (message.includes("pool") || message.includes("too many connections")) {
    return new PoolExhaustedError(`Connection pool error: ${error.message}`);
  }

  return new DatabaseError(error.message);
}

/**
 * A driver failure as the package's own error: the package's errors pass as they are; a failure db2-node raised
 * itself is read by its `driverCode` (a parameter refusal the statement's, a protocol or option failure the driver's,
 * the message as the driver wrote it); any other `Error` is read by the mapping's steps with the driver's SQLSTATE kept;
 * and any other thrown value becomes a `database` error of its text.
 */
export function mapDriverError(error: unknown): Db2Error {
  if (error instanceof Db2Error) return error;
  if (!(error instanceof Error)) return new DatabaseError(String(error));
  const driverCode = (error as Error & { driverCode?: unknown }).driverCode;
  if (typeof driverCode === "string") {
    if (PARAMETER_DRIVER_CODES.has(driverCode)) return new QueryError(error.message);
    if (DRIVER_FAULT_CODES.has(driverCode)) return new DatabaseError(error.message);
  }
  const mapped = mapNativeError(error);
  const sqlstate = driverSqlstate(error as DriverErrorFields);
  if (sqlstate !== undefined) mapped.sqlState = sqlstate;
  return mapped;
}

/**
 * A failure as the record throws it: a `Db2Error` as `providerError`'s value of its kind and words, with its SQLSTATE
 * and, on a profile refusal, its deny code, carrying the failure as its `cause` (installed as the `Error` constructor's
 * `cause` option installs it: writable, configurable and not enumerable); anything else as itself, so a defect of ours
 * surfaces as itself and is never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof Db2Error)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.sqlState === undefined ? {} : { sqlState: error.sqlState }),
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
