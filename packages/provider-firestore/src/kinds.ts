/**
 * The Firestore provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration, a name or a cursor refused before any request is
 * `DatabaseConfigError`, a statement the console refused, or an answer the package could not read as a result,
 * `QueryError`, a credential Google refused, or a key the package cannot sign with, `AuthenticationError`, a request
 * that did not complete `ConnectionError` (the transport's failure extends it), a deadline `TimeoutError` and a cancel
 * `QueryCancelledError`. None of them is Studio's class: the package imports nothing of Studio's core, and Studio reads only the
 * kind each one carries. Unlike Studio's classes, none carries the type-id: the package serves one engine, and the
 * engine is the call's, never the error's.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type FirestoreErrorKind = Extract<
  ProviderErrorKind,
  "config" | "connection" | "query" | "authentication" | "timeout" | "cancelled"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class FirestoreFailure extends Error {
  constructor(
    message: string,
    readonly kind: FirestoreErrorKind,
  ) {
    super(message);
    this.name = "FirestoreFailure";
  }
}

/** A configuration, a name or a cursor the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends FirestoreFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/**
 * A statement the console refused, or an answer the package could not read as a result: the contract's `query` kind.
 * A refusal the console's lexer, parser or compiler raised carries the UTF-16 offset in the statement it names, as
 * the legacy class did.
 */
export class QueryError extends FirestoreFailure {
  constructor(
    message: string,
    readonly position?: number,
  ) {
    super(message, "query");
    this.name = "QueryError";
  }
}

/**
 * A credential Google's token endpoint refused, or a service-account key the package cannot sign with: the contract's
 * `authentication` kind.
 */
export class AuthenticationError extends FirestoreFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A request that did not complete, for a reason that is not a deadline or a cancel: the contract's `connection` kind. */
export class ConnectionError extends FirestoreFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A request that did not finish within its deadline: the contract's `timeout` kind. */
export class TimeoutError extends FirestoreFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A request the caller cancelled: the contract's `cancelled` kind. */
export class QueryCancelledError extends FirestoreFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}
