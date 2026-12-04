/**
 * The BigQuery provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider and Studio's shared Google sign-in raised for the same
 * failure, so the ported modules keep their sentences and their branches unchanged: a configuration refused before
 * any request is `DatabaseConfigError`, a server that could not be reached `ConnectionError`, and a credential Google
 * refused, or a key Studio cannot sign with, `AuthenticationError`. None of them is Studio's class: the package
 * imports nothing of Studio's core, and Studio reads only the kind each one carries. Unlike Studio's classes, none
 * carries the type-id: the engine is the call's, never the error's.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type BigQueryErrorKind = Extract<ProviderErrorKind, "config" | "connection" | "authentication">;

/** A failure of this package, carrying the contract kind Studio answers it as. */
class BigQueryFailure extends Error {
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
