/**
 * The BigQuery provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider and Studio's shared Google sign-in raised for the same
 * failure, so the ported modules keep their sentences and their branches unchanged: a configuration refused before
 * any request is `DatabaseConfigError`, a server that could not be reached `ConnectionError`, a credential Google
 * refused, or a key Studio cannot sign with, `AuthenticationError`, a statement or a read BigQuery refused
 * `QueryError`, and a request past its deadline `TimeoutError`. None of them is Studio's class: the package
 * imports nothing of Studio's core, and Studio reads only the kind each one carries. Unlike Studio's classes, none
 * carries the type-id: the engine is the call's, never the error's.
 *
 * The record turns each failure of these classes into the SDK's `providerError` of its kind at the contract's edge
 * (`toThrown`). Anything that is not one of them is not the package's declared refusal and leaves as itself: a refusal
 * of the call's egress service, which is Studio's own answer, and a defect of the package.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type BigQueryErrorKind = Extract<
  ProviderErrorKind,
  "config" | "connection" | "authentication" | "query" | "timeout"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class BigQueryFailure extends Error {
  constructor(
    message: string,
    readonly kind: BigQueryErrorKind,
  ) {
    super(message);
    this.name = "BigQueryFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends BigQueryFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived whole: the contract's `connection` kind. */
export class ConnectionError extends BigQueryFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A credential Google refused, or a key the package cannot sign with: the contract's `authentication` kind. */
export class AuthenticationError extends BigQueryFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A statement or a read BigQuery refused, or an object the package does not declare: the contract's `query` kind. */
export class QueryError extends BigQueryFailure {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends BigQueryFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/**
 * `error` as it leaves the record: a failure of this package as the SDK's provider error of its kind and its message,
 * carrying the failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable,
 * configurable and not enumerable, since `providerError`'s details hold no cause); anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof BigQueryFailure)) return error;
  const thrown = providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
