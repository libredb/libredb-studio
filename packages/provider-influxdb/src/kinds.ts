/**
 * The InfluxDB provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a credential the server refused `AuthenticationError`, a
 * statement the server refused `QueryError`, a deadline `TimeoutError` and a cancel `QueryCancelledError`. None of them
 * is Studio's class: the package imports nothing of Studio's core, and Studio reads only the kind each one carries.
 * Unlike Studio's classes, none carries the type-id: both engines' failures are worded by the error table
 * (`errors.ts`) from the session's own facts, and the engine is the call's, never the error's.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type InfluxErrorKind = Extract<
  ProviderErrorKind,
  "config" | "connection" | "authentication" | "query" | "timeout" | "cancelled"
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

/** A statement the server refused, or an answer the package could not read as a result: the contract's `query` kind. */
export class QueryError extends InfluxFailure {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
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
