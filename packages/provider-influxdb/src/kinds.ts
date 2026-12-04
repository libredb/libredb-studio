/**
 * The InfluxDB provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a credential the server refused `AuthenticationError`, a
 * statement the server refused `QueryError`, a deadline `TimeoutError` and a cancel `QueryCancelledError`; the agent's
 * read raises the budget refusals and `ExecutionProfileError`, as the legacy agent read did. None of them is Studio's
 * class: the package imports nothing of Studio's core, and Studio reads only the kind each one carries.
 * Unlike Studio's classes, none carries the type-id: both engines' failures are worded by the error table
 * (`errors.ts`) from the session's own facts, and the engine is the call's, never the error's.
 *
 * The record turns each failure of these classes into the SDK's `providerError` of its kind at the contract's edge
 * (`toThrown`). Anything that is not one of them is not the package's declared refusal and leaves as itself: a refusal
 * of the call's egress service, which is Studio's own answer, and a defect of the package.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type InfluxErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "connection"
  | "authentication"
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
export class InfluxFailure extends Error {
  constructor(
    message: string,
    readonly kind: InfluxErrorKind,
  ) {
    super(message);
    this.name = "InfluxFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends InfluxFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived whole: the contract's `connection` kind. */
export class ConnectionError extends InfluxFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A user, password or token the server refused: the contract's `authentication` kind. */
export class AuthenticationError extends InfluxFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/**
 * A statement the server refused, or an answer the package could not read as a result: the contract's `query` kind.
 * The budget refusals below are each a kind of their own and extend it, as Studio's classes of those kinds extend
 * Studio's query error, so a branch that asks whether a failure is a query error reads them as the legacy branch did.
 */
export class QueryError extends InfluxFailure {
  constructor(
    message: string,
    kind: "query" | "row-budget-refusal" | "byte-budget-refusal" | "time-budget-refusal" = "query",
  ) {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A statement the record refused before anything was sent: the contract's `refused-before-send` kind. */
export class RefusedBeforeSendError extends InfluxFailure {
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

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends InfluxFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled: the contract's `cancelled` kind. */
export class QueryCancelledError extends InfluxFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * The agent's read-only profile refused: the contract's `execution-profile` kind, with its reason, one of the SDK's
 * `PROVIDER_PROFILE_DENY_CODES`, each of which the proof raises: the server or the connection cannot be proved
 * read-only (`PROFILE_UNSUPPORTED_TARGET`), the server checks no credential (`PROFILE_SERVER_UNENFORCED`), the
 * principal holds more than reads (`PROFILE_PRIVILEGES_TOO_BROAD`), or it cannot read the connection's database
 * (`PROFILE_PRIVILEGES_TOO_NARROW`).
 */
export class ExecutionProfileError extends InfluxFailure {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * `error` as it leaves the record: a failure of this package as the SDK's provider error of its kind, its message, a
 * profile refusal's reason and a refusal before send's outcome, carrying the failure as its `cause` (installed as the
 * `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since `providerError`'s
 * details hold no cause); anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof InfluxFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
