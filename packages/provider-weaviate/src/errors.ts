/**
 * The Weaviate provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a key the server refused `AuthenticationError`, a request the
 * server or the package refused `QueryError`, and so on. None of them is Studio's class: the package imports nothing
 * of Studio's core, and Studio reads only the kind each one carries, which `toThrown` turns every one into at the
 * record's edge.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type WeaviateErrorKind = Extract<
  ProviderErrorKind,
  | "database"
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
export class WeaviateFailure extends Error {
  constructor(
    message: string,
    readonly kind: WeaviateErrorKind,
  ) {
    super(message);
    this.name = "WeaviateFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends WeaviateFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived whole: the contract's `connection` kind. */
export class ConnectionError extends WeaviateFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A key or token the server refused: the contract's `authentication` kind. */
export class AuthenticationError extends WeaviateFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/**
 * A request the server refused, or one the package refuses: the contract's `query` kind. The refusals below that
 * are a kind of their own extend it, as Studio's classes of those kinds extend Studio's query error, so a branch that
 * asks whether a failure is a query error reads them as the legacy branch did.
 */
export class QueryError extends WeaviateFailure {
  constructor(message: string, kind: WeaviateErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A request the agent's read refuses before anything is sent: the contract's `refused-before-send` kind. */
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
export class TimeoutError extends WeaviateFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled: the contract's `cancelled` kind. */
export class QueryCancelledError extends WeaviateFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * Why the agent's read-only profile was refused: the server does not enforce authorization or no key was given
 * (`PROFILE_SERVER_UNENFORCED`), the key's roles could not be read (`PROFILE_UNSUPPORTED_TARGET`), or the key holds
 * more than reads (`PROFILE_PRIVILEGES_TOO_BROAD`). Each is one of the SDK's `PROVIDER_PROFILE_DENY_CODES`.
 */
export type WeaviateProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED" | "PROFILE_PRIVILEGES_TOO_BROAD"
>;

/** The agent's read-only profile refused: the contract's `execution-profile` kind, with its reason. */
export class ExecutionProfileError extends WeaviateFailure {
  constructor(
    message: string,
    readonly reasonCode: WeaviateProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * A failure as the record throws it: one of the package's own failures as the SDK's `providerError` of its kind and
 * words, with its reason code on the profile's refusal and outcome not-sent on a refusal before anything was sent,
 * carrying the own failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable,
 * configurable and not enumerable, since `providerError`'s details hold no cause); anything else as itself: a refusal
 * of the call's egress service, which is Studio's own answer and never the server's, and a defect of the package.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof WeaviateFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
