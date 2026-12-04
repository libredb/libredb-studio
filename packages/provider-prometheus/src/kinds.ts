/**
 * The Prometheus provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * a server that could not be reached `ConnectionError`, and so on. None of them is Studio's class: the package imports
 * nothing of Studio's core, and Studio reads only the kind each one carries.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type PrometheusErrorKind = Extract<ProviderErrorKind, "config" | "connection">;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class PrometheusFailure extends Error {
  constructor(
    message: string,
    readonly kind: PrometheusErrorKind,
  ) {
    super(message);
    this.name = "PrometheusFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends PrometheusFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server the package could not reach, or one that answered with a redirect: the contract's `connection` kind. */
export class ConnectionError extends PrometheusFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}
