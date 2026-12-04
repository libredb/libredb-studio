/**
 * The etcd provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a sign-in etcd refused `AuthenticationError`, a request etcd
 * or the package refused `QueryError` (a request refused before anything was sent `RefusedBeforeSendError`, and an
 * agent read's answer past its row, byte or time budget a refusal of that budget's own kind), a request past its
 * deadline `TimeoutError`, a cancelled one `QueryCancelledError`, and the agent's read-only profile refused
 * `ExecutionProfileError`, with its reason code. None of them is Studio's class: the package imports nothing of
 * Studio's core, and Studio reads only the kind each one carries, which `toThrown` turns every one into at the record's
 * edge. The legacy classes carried the engine's name, and a connection failure its host and port; Studio's host knows
 * both, so none is carried here.
 *
 * `EtcdError` (client.ts) is another thing: the adapter's classification of a gRPC failure, which the error table
 * (errors.ts) words as one of these.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type EtcdErrorKind = Extract<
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
export class EtcdFailure extends Error {
  constructor(
    message: string,
    readonly kind: EtcdErrorKind,
  ) {
    super(message);
    this.name = "EtcdFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends EtcdFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class ConnectionError extends EtcdFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A sign-in etcd refused: the contract's `authentication` kind. */
export class AuthenticationError extends EtcdFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/**
 * A request etcd refused, or one the package refuses: the contract's `query` kind. The agent's refusals below that
 * are a kind of their own extend it, as Studio's classes of those kinds extend Studio's query error, so a branch that
 * asks whether a failure is a query error reads them as the legacy branch did.
 */
export class QueryError extends EtcdFailure {
  constructor(message: string, kind: EtcdErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/**
 * A request the package refuses before anything is sent: an agent read outside the closed table, an estimating plan,
 * or an editor command on a session an execution profile opened. The contract's `refused-before-send` kind.
 */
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
export class TimeoutError extends EtcdFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled: the contract's `cancelled` kind. */
export class QueryCancelledError extends EtcdFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * Why the agent's read-only profile was refused, each one of the SDK's `PROVIDER_PROFILE_DENY_CODES`: no user to prove,
 * or authentication off (`PROFILE_SERVER_UNENFORCED`), the user's own roles or their permissions unreadable
 * (`PROFILE_UNSUPPORTED_TARGET`), or the user holding more than reads outside every Kubernetes storage prefix
 * (`PROFILE_PRIVILEGES_TOO_BROAD`).
 */
export type EtcdProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED" | "PROFILE_PRIVILEGES_TOO_BROAD"
>;

/** The agent's read-only profile refused: the contract's `execution-profile` kind, with its reason. */
export class ExecutionProfileError extends EtcdFailure {
  constructor(
    message: string,
    readonly reasonCode: EtcdProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * A failure as the record throws it: one of the package's own failures as the SDK's `providerError` of its kind and
 * words, with its reason code on the profile's refusal and outcome not-sent on a refusal before anything was sent, each
 * carrying the failure it was made from as its `cause` (installed as the `Error` constructor's `cause` option installs
 * it: writable, configurable and not enumerable, since `providerError`'s details hold no cause); anything else as
 * itself: a refusal of the call's egress service, which is Studio's own answer and never the server's, and a defect of
 * the package.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof EtcdFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
