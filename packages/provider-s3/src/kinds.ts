/**
 * The S3 provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a request target, a name or a configuration refused before any request
 * is `DatabaseConfigError`, a server that could not be reached or a session closed under a request `ConnectionError`, a
 * key or a signature the server refused `AuthenticationError`, a request the server or the package refused
 * `QueryError`, a deadline `TimeoutError` and a cancel `QueryCancelledError`. An agent read past one of its budgets is
 * that budget's refusal (`RowBudgetRefusal`, `ByteBudgetRefusal`, `TimeBudgetRefusal`), each a `QueryError` as Studio's
 * classes of those kinds are Studio's query error, so a branch that asks whether a failure is a query error reads them
 * as the legacy branch did. A request the record refuses before anything is sent, on a session whose profile does not
 * read it, is `RefusedBeforeSendError`. None of them is Studio's class: the package imports nothing of Studio's core,
 * and Studio reads only the kind each one carries, which `toThrown` turns every one into at the record's edge. Unlike
 * Studio's classes, none carries the type-id or the statement: the engine and the statement are the call's, never the
 * error's, and Studio's host names the statement beside the refusal it reads.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type S3ErrorKind = Extract<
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
>;

/** The kinds of a refused request: the `query` kind, or the kind of one of its budget refusals. */
type S3QueryKind = Extract<S3ErrorKind, "query" | "row-budget-refusal" | "byte-budget-refusal" | "time-budget-refusal">;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class S3Failure extends Error {
  constructor(
    message: string,
    readonly kind: S3ErrorKind,
  ) {
    super(message);
    this.name = "S3Failure";
  }
}

/** A configuration, a name or a request target the package refuses before any request: the contract's `config` kind. */
export class DatabaseConfigError extends S3Failure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or a session closed under a request: the contract's `connection` kind. */
export class ConnectionError extends S3Failure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A key, a signature or a clock the server refused: the contract's `authentication` kind. */
export class AuthenticationError extends S3Failure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A request the server or the package refused: the contract's `query` kind, or the kind of a subclass below. */
export class QueryError extends S3Failure {
  constructor(message: string, kind: S3QueryKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** An agent read whose answer holds more rows than its budget, refused rather than cut. */
export class RowBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read whose answer holds more bytes than its budget, refused rather than cut. */
export class ByteBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** An agent read that did not finish within its time budget, the call's deadline or a permit wait it ended. */
export class TimeBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends S3Failure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled: the contract's `cancelled` kind. */
export class QueryCancelledError extends S3Failure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/** A request the record refused before anything was sent: the contract's `refused-before-send` kind, not sent. */
export class RefusedBeforeSendError extends S3Failure {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/**
 * What the record throws for `error`: a failure of this package as the SDK's provider error of its kind and sentence,
 * the outcome `not-sent` on a refusal before anything was sent, with the package's own failure as its `cause`, as the
 * `Error` constructor's option installs one. Anything else leaves as itself: a refusal of the call's egress service is
 * Studio's own answer and passes as the very object, and a defect is never reworded.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof S3Failure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
