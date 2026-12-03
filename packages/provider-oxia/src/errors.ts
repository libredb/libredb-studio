/**
 * The Oxia provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a token the server refused `AuthenticationError`, a request
 * the server or the package refused `QueryError`, an agent read refused before anything was sent
 * `RefusedBeforeSendError`, one whose answer is past its row, byte or time budget `RowBudgetRefusal`,
 * `ByteBudgetRefusal` and `TimeBudgetRefusal`, a request past its deadline `TimeoutError` and a cancelled one
 * `QueryCancelledError`. None of them is Studio's class: the package imports nothing of Studio's core, and Studio reads
 * only the kind each one carries.
 *
 * `OxiaError` (error-table.ts) is another thing: the adapter's classification of a gRPC failure, which the error table
 * words as one of these.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type OxiaErrorKind = Extract<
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

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class OxiaFailure extends Error {
  constructor(
    message: string,
    readonly kind: OxiaErrorKind,
  ) {
    super(message);
    this.name = "OxiaFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends OxiaFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived whole: the contract's `connection` kind. */
export class ConnectionError extends OxiaFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A token the server refused: the contract's `authentication` kind. */
export class AuthenticationError extends OxiaFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/**
 * A request the server refused, or one the package refuses: the contract's `query` kind. The agent's refusals below
 * that are a kind of their own extend it, as Studio's classes of those kinds extend Studio's query error, so a branch
 * that asks whether a failure is a query error reads them as the legacy branch did.
 */
export class QueryError extends OxiaFailure {
  constructor(message: string, kind: OxiaErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** An agent read refused before anything is sent: the contract's `refused-before-send` kind. */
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

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends OxiaFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled, or the session's end stopped: the contract's `cancelled` kind. */
export class QueryCancelledError extends OxiaFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * A failure as the record throws it: one of the package's own failures as the SDK's `providerError` of its kind and
 * words, with outcome not-sent on a refusal before anything was sent, carrying the failure it was made from as its
 * `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not
 * enumerable, since `providerError`'s details hold no cause); anything else as itself: a refusal of the call's egress
 * service, which is Studio's own answer and never the server's, a failure already thrown this way, and a defect of the
 * package.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof OxiaFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
