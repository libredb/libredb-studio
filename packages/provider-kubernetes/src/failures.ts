/**
 * The Kubernetes provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a connection the package refused before any client exists is
 * `DatabaseConfigError`, and a request the package refused before it was sent, or one the server refused,
 * `QueryError`, a credential the server refused `AuthenticationError`, a request that did not complete
 * `ConnectionError`, a request past its deadline `TimeoutError`, and an agent read's answer past its row or byte
 * budget `RowBudgetRefusal` or `ByteBudgetRefusal`. None of them is Studio's class: the package
 * imports nothing of Studio's core, and Studio reads only the kind each one carries, which `toThrown` turns every one
 * into at the record's edge. Unlike Studio's classes, none carries the type-id: the engine is the call's, never the
 * error's. The later rounds of the port add the classes their modules raise.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type KubernetesErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "timeout"
  | "cancelled"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class KubernetesFailure extends Error {
  constructor(
    message: string,
    readonly kind: KubernetesErrorKind,
  ) {
    super(message);
    this.name = "KubernetesFailure";
  }
}

/** A connection, a TLS setting or an operator switch refused before any client exists: the `config` kind. */
export class DatabaseConfigError extends KubernetesFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/**
 * A request the package refused before it was sent, or one the server refused: the contract's `query` kind. A refusal
 * of a kind of its own extends it, as Studio's class of that kind extends Studio's query error, so a branch that asks
 * whether a failure is a query error reads it as the legacy branch did.
 */
export class QueryError extends KubernetesFailure {
  constructor(message: string, kind: KubernetesErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A statement the console refused before anything was sent: the contract's `refused-before-send` kind. */
export class RefusedBeforeSendError extends QueryError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** An agent read's answer past its row budget, refused rather than cut: the contract's `row-budget-refusal` kind. */
export class RowBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read's answer past its byte budget, refused rather than cut: the contract's `byte-budget-refusal` kind. */
export class ByteBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A request that did not complete, or a server that could not be reached: the contract's `connection` kind. */
export class ConnectionError extends KubernetesFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A token or client certificate the server refused (401): the contract's `authentication` kind. */
export class AuthenticationError extends KubernetesFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends KubernetesFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A run stopped by its cancel: the contract's `cancelled` kind. */
export class QueryCancelledError extends KubernetesFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * What the record throws for `error`: a failure of this package as the SDK's provider error of its kind and sentence,
 * the outcome `not-sent` on a refusal before anything was sent, with the package's own failure as its `cause`, as the
 * `Error` constructor's option installs one. Anything else leaves as itself: a refusal of the call's egress service is
 * Studio's own answer and passes as the very object (egress.ts), and a defect is never reworded.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof KubernetesFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
