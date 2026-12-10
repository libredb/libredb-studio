/**
 * The NETCONF provider's failures by contract kind, and the boundary every failure of the package's modules leaves
 * through.
 *
 * WHY THE CLASSES CARRY STUDIO'S NAMES. The legacy provider threw Studio's error classes, and its every refusal exists
 * for its sentence: a key value refused by what is wrong with it, a device's address named where a sentence would not
 * name it, a host key mismatch with both fingerprints. The classes here are the package's own, one per contract kind
 * the package raises, named as the Studio class the legacy module threw, so each ported module reads as it did and only
 * its import path changed: a refusal of one request is a `QueryError` (kind `query`), a connection that cannot be used
 * as configured is a `DatabaseConfigError` (kind `config`), a device that cannot be reached or whose session ended is a
 * `ConnectionError` (kind `connection`), a credential the device refused is an `AuthenticationError` (kind
 * `authentication`), a refusal made before anything is sent is a `RefusedBeforeSendError` (`refused-before-send`,
 * outcome not-sent), an agent read refused past one of its budgets is the budget's own refusal kind, and a call that
 * reached its deadline or that its caller stopped is the `timeout` or the `cancelled` kind. A subclass keeps its own
 * name and its own `instanceof`.
 *
 * WHY IT IS SELECTIVE. Anything that is not one of these classes is not the package's declared refusal: a `TypeError`
 * from a programming mistake, and a refusal of the call's egress service, which is Studio's own answer and never the
 * device's, each rise as themselves. Converting everything would be as wrong as converting nothing.
 *
 * The record turns each package failure into the SDK's `providerError` of its kind at the contract's edge (`toThrown`).
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type NetconfErrorKind = Extract<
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
class NetconfError extends Error {
  constructor(
    message: string,
    readonly kind: NetconfErrorKind,
  ) {
    super(message);
    this.name = "NetconfError";
  }
}

/** A refusal of one request, or of the device's answer to it: the contract's `query` kind. */
export class QueryError extends NetconfError {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/** A connection the package cannot use as it is configured: the `config` kind. Nothing was sent. */
export class DatabaseConfigError extends NetconfError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A device that could not be reached, that is not the device pinned, or whose session ended: the `connection` kind. */
export class ConnectionError extends NetconfError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A credential the device refused: the `authentication` kind. */
export class AuthenticationError extends NetconfError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A refusal made before anything is sent: `refused-before-send`, thrown with outcome not-sent. */
export class RefusedBeforeSendError extends NetconfError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** An agent read refused because its answer would carry more rows than its budget allows. */
export class RowBudgetRefusal extends NetconfError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read refused because its answer would carry more bytes than its budget allows. */
export class ByteBudgetRefusal extends NetconfError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** An agent read refused because it would run past its time budget. */
export class TimeBudgetRefusal extends NetconfError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** A call that reached its deadline before it was done: the `timeout` kind. */
export class TimeoutError extends NetconfError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A call its caller stopped before it was done: the `cancelled` kind. */
export class CancelledError extends NetconfError {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "CancelledError";
  }
}

/**
 * A failure as the record throws it: a package failure as `providerError`'s value of its kind and words, outcome
 * not-sent for a refusal before anything was sent, carrying the package failure as its `cause` (installed as the
 * `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since `providerError`'s
 * details hold no cause), and anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof NetconfError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
