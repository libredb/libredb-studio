/**
 * The Redis provider's failures by contract kind, and the boundary every failure of the package's modules leaves
 * through.
 *
 * WHY THE CLASSES CARRY STUDIO'S NAMES. The legacy provider threw Studio's error classes, and its every refusal exists
 * for its sentence: a database that is not a number, a connect the server refused and why, a read-only proof that
 * failed at one probe. The classes here are the package's own, one per contract kind the package raises, named as the
 * Studio class the legacy module threw, so each ported module reads as it did and only its import path changed: a
 * connection that cannot be used as configured is a `DatabaseConfigError` (kind `config`), a server that could not be
 * reached `ConnectionError` (`connection`), a credential the server refused `AuthenticationError` (`authentication`), a
 * command the server or the package refused `QueryError` (`query`), a refusal made before anything is sent
 * `RefusedBeforeSendError` (`refused-before-send`, outcome not-sent), an agent read past one of its budgets the
 * budget's own refusal kind, a call that reached its deadline or that its caller stopped the `timeout` or the
 * `cancelled` kind, and the agent read-only profile refused `ExecutionProfileError` (`execution-profile`, with its
 * reason). The three budget refusals extend `QueryError`, as Studio's classes of those kinds extend Studio's query
 * error, so a branch that asks whether a failure is a query error reads them as the legacy branch did. A subclass keeps
 * its own name and its own `instanceof`.
 *
 * WHY IT IS SELECTIVE. Anything that is not one of these classes is not the package's declared refusal: a `TypeError`
 * from a programming mistake rises as itself. Converting everything would be as wrong as converting nothing.
 *
 * The record turns each package failure into the SDK's `providerError` of its kind at the contract's edge (`toThrown`).
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type RedisErrorKind = Extract<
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
class RedisFailure extends Error {
  constructor(
    message: string,
    readonly kind: RedisErrorKind,
  ) {
    super(message);
    this.name = "RedisFailure";
  }
}

/** Whether `error` is one of the package's own failures, which leave the package as they are. */
export function isRedisFailure(error: unknown): boolean {
  return error instanceof RedisFailure;
}

/** A connection the package cannot use as it is configured: the `config` kind. Nothing was sent. */
export class DatabaseConfigError extends RedisFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached, or whose connection closed before it answered: the `connection` kind. */
export class ConnectionError extends RedisFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A user name or password the server refused: the `authentication` kind. */
export class AuthenticationError extends RedisFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A command the server or the package refused: the `query` kind, or the kind of a subclass below. */
export class QueryError extends RedisFailure {
  constructor(message: string, kind: RedisErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A refusal made before anything is sent: `refused-before-send`, thrown with outcome not-sent. */
export class RefusedBeforeSendError extends RedisFailure {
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

/** A call that reached its deadline before it was done: the `timeout` kind. */
export class TimeoutError extends RedisFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A call its caller stopped before it was done: the `cancelled` kind. */
export class CancelledError extends RedisFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "CancelledError";
  }
}

/**
 * Why the agent read-only profile was refused, each one of the SDK's `PROVIDER_PROFILE_DENY_CODES`: the connection
 * names no ACL user of the agent's own (`PROFILE_SERVER_UNENFORCED`), the server is not one whose answers are measured
 * or its answer proves nothing (`PROFILE_UNSUPPORTED_TARGET`), or the user may write (`PROFILE_PRIVILEGES_TOO_BROAD`).
 */
export type RedisProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED" | "PROFILE_PRIVILEGES_TOO_BROAD"
>;

/** The agent read-only profile refused: the `execution-profile` kind, with its reason. */
export class ExecutionProfileError extends RedisFailure {
  constructor(
    message: string,
    readonly reasonCode: RedisProfileReason,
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
  if (!(error instanceof RedisFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
