/**
 * The Trino provider's failures, each a class of the contract kind it is raised to Studio as, and the mapping of a
 * transport failure to its kind.
 *
 * The transport seam's failures are `TrinoTransportError`s of a neutral category (`transport.ts`); `mapTrinoError`
 * turns each into the kind its category is, and the record turns every package failure into the SDK's `providerError`
 * of its kind at the contract's edge (`toThrown`). Beside them are the package's own refusals: a configuration refused
 * before any request (the contract's `config` kind); a request whose answer was refused because following it would
 * carry the connection's credential to another origin, a redirect or a foreign next link (the contract's `connection`
 * kind); a request about the object tree the package refuses, or a server answer it cannot read as the object it asked
 * for (the contract's `query` kind); the agent read-only boundary's refusal of the profile (the contract's
 * `execution-profile` kind, with its deny code); and the agent read path's own refusals, before send or past a budget.
 * The words are the legacy provider's sentences unchanged, and none holds the connection's credential.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";
import { TrinoAnswerTooLargeError, TrinoTransportError } from "./transport";

/** The contract kinds the package raises. */
export type TrinoErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "timeout"
  | "cancelled"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class TrinoError extends Error {
  constructor(
    message: string,
    readonly kind: TrinoErrorKind,
  ) {
    super(message);
    this.name = "TrinoError";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class TrinoConfigError extends TrinoError {
  constructor(message: string) {
    super(message, "config");
    this.name = "TrinoConfigError";
  }
}

/**
 * A request whose answer the package refuses to follow, a redirect or a next link on another origin, so nothing more
 * is sent: the contract's `connection` kind.
 */
export class TrinoConnectionError extends TrinoError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "TrinoConnectionError";
  }
}

/**
 * A request the package refuses about the object tree (a path of another shape, a kind the model does not state), or a
 * server answer it cannot read as the object it asked for: the contract's `query` kind.
 */
export class TrinoQueryError extends TrinoError {
  constructor(message: string) {
    super(message, "query");
    this.name = "TrinoQueryError";
  }
}

/**
 * Why the agent read-only profile was refused (`agent-boundary.ts`): the server answered a check in a way whose meaning
 * is unmeasured (`PROFILE_UNSUPPORTED_TARGET`), or the access control in force does not refuse what the profile needs
 * refused (`PROFILE_SERVER_UNENFORCED`). Each is one of the SDK's `PROVIDER_PROFILE_DENY_CODES`.
 */
export type TrinoProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED"
>;

/** The agent read-only profile refused at the open: the contract's `execution-profile` kind, with its reason. */
export class TrinoProfileError extends TrinoError {
  constructor(
    message: string,
    readonly reasonCode: TrinoProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "TrinoProfileError";
  }
}

/**
 * A statement the agent read-only path refuses before any request is sent: the contract's `refused-before-send` kind,
 * thrown with the not-sent outcome, since the server never saw the statement.
 */
export class TrinoRefusedBeforeSendError extends TrinoError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "TrinoRefusedBeforeSendError";
  }
}

/**
 * A transport failure as the error it is to Studio, keyed on the CATEGORY the seam reported, never on a status code:
 * on this protocol a failed statement is an HTTP 200 with the failure inside the document, which the seam has already
 * read, keeping the engine's sentence and dropping the Java stack beside it.
 *
 * `syntax`, `unknown-object`, `unsupported`, `resources` and `engine` all describe a statement the cluster read and
 * refused, so each is a query error in the engine's own words. An answer past the cap the transport holds every answer
 * to is the engine's answer the package would not read, a database error in its own words. Anything that is not the
 * seam's failure passes as it is: the package's own error, the egress service's refusal, or a defect.
 */
export function mapTrinoError(error: unknown): unknown {
  if (error instanceof TrinoAnswerTooLargeError) return new TrinoError(error.message, "database");
  if (!(error instanceof TrinoTransportError)) return error;
  switch (error.category) {
    case "auth":
      return new TrinoError(error.message, "authentication");
    case "unreachable":
      return new TrinoConnectionError(error.message);
    case "timeout":
      return new TrinoError(error.message, "timeout");
    case "cancelled":
      return new TrinoError(error.message, "cancelled");
    default:
      return new TrinoQueryError(error.message);
  }
}

/**
 * A failure as the record throws it: a `TrinoError` as `providerError`'s value of its kind and words, a
 * `TrinoProfileError`'s with its reason as the record's `reasonCode`, a `TrinoRefusedBeforeSendError`'s with the
 * not-sent outcome, carrying the failure as its `cause` (installed as the `Error` constructor's `cause` option installs
 * it: writable, configurable and not enumerable, since `providerError`'s details hold no cause), and anything else as
 * itself, so a refusal of the egress service or a defect of ours surfaces as itself and is never dressed up as the
 * server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof TrinoError)) return error;
  const thrown =
    error instanceof TrinoProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : error instanceof TrinoRefusedBeforeSendError
        ? providerError(error.kind, { message: error.message, outcome: "not-sent" })
        : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
