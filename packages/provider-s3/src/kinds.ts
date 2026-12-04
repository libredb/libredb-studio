/**
 * The S3 provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a request target, a name or a configuration refused before any request
 * is `DatabaseConfigError`. None of them is Studio's class: the package imports nothing of Studio's core, and Studio
 * reads only the kind each one carries. Unlike Studio's classes, none carries the type-id: the engine is the call's,
 * never the error's.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type S3ErrorKind = Extract<ProviderErrorKind, "config">;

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
