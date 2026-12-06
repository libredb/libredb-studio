/**
 * The MongoDB provider's failures by contract kind, and the boundary every failure of the package's modules leaves
 * through.
 *
 * WHY THE CLASSES CARRY STUDIO'S NAMES. The legacy provider threw Studio's error classes, and its every refusal exists
 * for its sentence. The classes here are the package's own, one per contract kind the package raises, named as the
 * Studio class the legacy module threw, so each ported module reads as it did and only its import path changed. Their
 * hierarchy is Studio's too, because the ported modules branch on it: every class but the profile refusal is a
 * `DatabaseError` (kind `database`), which `mapMongoError` (map-error.ts) passes through unchanged as Studio's mapper
 * passed a database error; a `QueryError` (kind `query`) is the parent of the refusal made before anything is sent and
 * of the three budget refusals, so a branch that asks whether a failure is a query error reads them as the legacy
 * branch did; and the agent read-only profile's refusal, `ExecutionProfileError`, is no database error, as Studio's is
 * not. A subclass keeps its own name and its own `instanceof`.
 *
 * WHY IT IS SELECTIVE. Anything that is not one of these classes is not the package's declared refusal: a `TypeError`
 * from a programming mistake rises as itself.
 *
 * The record turns each package failure into the SDK's `providerError` of its kind at the contract's edge (`toThrown`).
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
type MongoErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "authentication"
  | "permission"
  | "pool-exhausted"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "timeout"
  | "cancelled"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
class MongoFailure extends Error {
  constructor(
    message: string,
    readonly kind: MongoErrorKind,
  ) {
    super(message);
    this.name = "MongoFailure";
  }
}

/** A database failure no narrower kind names: the `database` kind, and the parent of every kind below but the profile's. */
export class DatabaseError extends MongoFailure {
  constructor(message: string, kind: MongoErrorKind = "database") {
    super(message, kind);
    this.name = "DatabaseError";
  }
}

/** Whether `error` is one of the package's database errors, which `mapMongoError` passes through unchanged. */
export function isDatabaseError(error: unknown): error is DatabaseError {
  return error instanceof DatabaseError;
}

/** A connection the package cannot use as it is configured: the `config` kind. Nothing was sent. */
export class DatabaseConfigError extends DatabaseError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached, or whose connection closed before it answered: the `connection` kind. */
export class ConnectionError extends DatabaseError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A credential the server refused: the `authentication` kind. */
export class AuthenticationError extends DatabaseError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A privilege the connection's user lacks: the `permission` kind. */
export class PermissionDeniedError extends DatabaseError {
  constructor(message: string) {
    super(message, "permission");
    this.name = "PermissionDeniedError";
  }
}

/** The driver's pool could not hand out a connection: the `pool-exhausted` kind. */
export class PoolExhaustedError extends DatabaseError {
  constructor(message: string) {
    super(message, "pool-exhausted");
    this.name = "PoolExhaustedError";
  }
}

/** A command the server or the package refused: the `query` kind, or the kind of a subclass below. */
export class QueryError extends DatabaseError {
  constructor(message: string, kind: MongoErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A refusal made before anything is sent: `refused-before-send`, thrown with outcome not-sent. */
export class RefusedBeforeSendError extends QueryError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** An agent read's answer past its row budget, refused rather than cut. */
export class RowBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read's answer past its byte budget, refused rather than cut. */
export class ByteBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** An agent read that did not finish within its time budget. */
export class TimeBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** A command the server's own time limit ended: the `timeout` kind. */
export class TimeoutError extends DatabaseError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A command the server reports cancelled: the `cancelled` kind. */
export class QueryCancelledError extends DatabaseError {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * Why the agent read-only profile was refused, each one of the SDK's `PROVIDER_PROFILE_DENY_CODES`: the server is not
 * one whose enforcement is measured (`PROFILE_UNSUPPORTED_TARGET`), it enforces no authorization
 * (`PROFILE_SERVER_UNENFORCED`), the user may do more than read the bound database (`PROFILE_PRIVILEGES_TOO_BROAD`), or
 * it may not read it at all (`PROFILE_PRIVILEGES_TOO_NARROW`).
 */
export type MongoProfileReason = ProviderProfileDenyCode;

/** The agent read-only profile refused: the `execution-profile` kind, with its reason. No database error, as Studio's. */
export class ExecutionProfileError extends MongoFailure {
  constructor(
    message: string,
    readonly reasonCode: MongoProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * A failure as the record throws it: a package failure as `providerError`'s value of its kind and words, with its
 * reason code on the profile's refusal and outcome not-sent on a refusal before anything was sent, carrying the package
 * failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and
 * not enumerable, since `providerError`'s details hold no cause), and anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof MongoFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
