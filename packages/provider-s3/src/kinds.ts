/**
 * The S3 provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a request target, a name or a configuration refused before any request
 * is `DatabaseConfigError`, a server that could not be reached or a session closed under a request `ConnectionError`, a
 * key or a signature the server refused `AuthenticationError`, a request the server or the package refused
 * `QueryError`, a deadline `TimeoutError` and a cancel `QueryCancelledError`. None of them is Studio's class: the
 * package imports nothing of Studio's core, and Studio reads only the kind each one carries. Unlike Studio's classes,
 * none carries the type-id: the engine is the call's, never the error's.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type S3ErrorKind = Extract<
  ProviderErrorKind,
  "config" | "connection" | "authentication" | "query" | "timeout" | "cancelled"
>;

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

/** A request the server or the package refused: the contract's `query` kind. */
export class QueryError extends S3Failure {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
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
