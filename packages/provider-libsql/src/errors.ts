/**
 * The libSQL provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: a configuration refused before any
 * request is a configuration error, a server that could not be reached a connection error, a credential the server
 * refused an authentication error, a statement the engine refused a query error, and the agent read-only boundary's
 * refusals the execution profile's and the read budget's kinds. The words are the module's own, the legacy provider's
 * sentences unchanged, and none holds the connection's credential.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type LibSQLErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class LibSQLError extends Error {
  constructor(
    message: string,
    readonly kind: LibSQLErrorKind,
  ) {
    super(message);
    this.name = "LibSQLError";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class LibSQLConfigError extends LibSQLError {
  constructor(message: string) {
    super(message, "config");
    this.name = "LibSQLConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class LibSQLConnectionError extends LibSQLError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "LibSQLConnectionError";
  }
}

/** A credential the server refused, with status 400, 401 or 403: the contract's `authentication` kind. */
export class LibSQLAuthenticationError extends LibSQLError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "LibSQLAuthenticationError";
  }
}

/** A statement the engine refused, or an answer the package refuses: the contract's `query` kind. */
export class LibSQLQueryError extends LibSQLError {
  constructor(message: string) {
    super(message, "query");
    this.name = "LibSQLQueryError";
  }
}

/**
 * Why the agent read-only profile was refused, the legacy provider's three reasons: the credential grants more than a
 * read (`PROFILE_PRIVILEGES_TOO_BROAD`), the server holds no credential to its claims (`PROFILE_SERVER_UNENFORCED`), or
 * the server answered the proof in a way no read-only refusal is (`PROFILE_UNSUPPORTED_TARGET`). Each is one of the
 * SDK's `PROVIDER_PROFILE_DENY_CODES`, and the error record Studio reads states it as its `reasonCode` (`toThrown`), so
 * an agent run and MCP are told the reason the package refused the profile for.
 */
export type LibSQLProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_PRIVILEGES_TOO_BROAD" | "PROFILE_SERVER_UNENFORCED" | "PROFILE_UNSUPPORTED_TARGET"
>;

/** The agent read-only profile refused at open: the contract's `execution-profile` kind. */
export class LibSQLProfileError extends LibSQLError {
  constructor(
    message: string,
    readonly reasonCode: LibSQLProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "LibSQLProfileError";
  }
}

/** A read-only answer past one of its budgets, refused and never cut: the read budget's three kinds. */
export class LibSQLBudgetRefusal extends LibSQLError {
  constructor(message: string, kind: Extract<LibSQLErrorKind, `${string}-budget-refusal`>) {
    super(message, kind);
    this.name = "LibSQLBudgetRefusal";
  }
}

/**
 * A failure as the record throws it: a `LibSQLError` as `providerError`'s value of its kind and words, a
 * `LibSQLProfileError`'s with its reason as the record's `reasonCode`, carrying the failure as its `cause` (installed
 * as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself, so a refusal of the egress service or a defect
 * of ours surfaces as itself and is never dressed up as the server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof LibSQLError)) return error;
  const thrown =
    error instanceof LibSQLProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
