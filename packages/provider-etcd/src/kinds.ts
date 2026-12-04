/**
 * The etcd provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, a sign-in etcd refused `AuthenticationError`, a request etcd
 * or the package refused `QueryError`, a request past its deadline `TimeoutError` and a cancelled one
 * `QueryCancelledError`. None of them is Studio's class: the package imports nothing of Studio's core, and Studio reads
 * only the kind each one carries. The legacy classes carried the engine's name, and a connection failure its host and
 * port; Studio's host knows both, so none is carried here.
 *
 * `EtcdError` (client.ts) is another thing: the adapter's classification of a gRPC failure, which the error table
 * (errors.ts) words as one of these.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type EtcdErrorKind = Extract<
  ProviderErrorKind,
  "config" | "connection" | "authentication" | "query" | "timeout" | "cancelled"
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

/** A request etcd refused, or one the package refuses: the contract's `query` kind. */
export class QueryError extends EtcdFailure {
  constructor(message: string) {
    super(message, "query");
    this.name = "QueryError";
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
