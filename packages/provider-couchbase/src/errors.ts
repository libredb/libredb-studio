/**
 * The Couchbase provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`): a host, a port, a transport option or a connection the package refuses before any
 * socket is a configuration error, a cluster that could not be reached a connection error, a credential or a role the
 * cluster refused an authentication error, a statement the cluster refused or a path or request the package refuses
 * a query error, a deadline a timeout, a cancel a cancellation, the agent read path's own refusals a refusal before
 * send (its profile check and its one-SELECT fence) or a row, byte or time budget refusal, and the agent read-only
 * boundary's refusals the execution profile's kind with its deny code. The words are the legacy provider's sentences
 * unchanged, and none holds the connection's credential. The transport's own failure, `CouchbaseError` in
 * `transport.ts`, is the seam's and not one of these: it carries the server's numeric code for the mapping to read.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type CouchbaseErrorKind = Extract<
  ProviderErrorKind,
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
export class CouchbaseProviderError extends Error {
  constructor(
    message: string,
    readonly kind: CouchbaseErrorKind,
  ) {
    super(message);
    this.name = "CouchbaseProviderError";
  }
}

/**
 * A host, a port, a TLS setting or a lookup source the package refuses before any request is sent: the contract's
 * `config` kind. The transport's refusals are built as this (`http-transport.ts`), each naming the rule it breaks and
 * never the value.
 */
export class CouchbaseConfigError extends CouchbaseProviderError {
  constructor(message: string) {
    super(message, "config");
    this.name = "CouchbaseConfigError";
  }
}

/** A cluster the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class CouchbaseConnectionError extends CouchbaseProviderError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "CouchbaseConnectionError";
  }
}

/** A credential the cluster refused, or a role the user lacks: the contract's `authentication` kind. */
export class CouchbaseAuthenticationError extends CouchbaseProviderError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "CouchbaseAuthenticationError";
  }
}

/**
 * A statement the agent read path refuses before any request is sent (`agent-read.ts`): the contract's
 * `refused-before-send` kind, thrown with the not-sent outcome, since the cluster never saw the statement.
 */
export class CouchbaseRefusedBeforeSendError extends CouchbaseProviderError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "CouchbaseRefusedBeforeSendError";
  }
}

/** An agent read's answer past its row, byte or time budget, refused rather than cut (`agent-read.ts`). */
export class CouchbaseBudgetRefusal extends CouchbaseProviderError {
  constructor(
    message: string,
    kind: Extract<CouchbaseErrorKind, "row-budget-refusal" | "byte-budget-refusal" | "time-budget-refusal">,
  ) {
    super(message, kind);
    this.name = "CouchbaseBudgetRefusal";
  }
}

/** A statement the engine refused, or a path or request the package refuses: the contract's `query` kind. */
export class CouchbaseQueryError extends CouchbaseProviderError {
  constructor(message: string) {
    super(message, "query");
    this.name = "CouchbaseQueryError";
  }
}

/**
 * Why the agent read-only profile was refused, the legacy provider's three reasons: the user holds a role past
 * query_select on named scopes of the bucket (`PROFILE_PRIVILEGES_TOO_BROAD`), it holds no role at all
 * (`PROFILE_PRIVILEGES_TOO_NARROW`), or the server did not refuse it a write for the role it lacks
 * (`PROFILE_SERVER_UNENFORCED`). Each is one of the SDK's `PROVIDER_PROFILE_DENY_CODES`, and the error record Studio
 * reads states it as its `reasonCode` (`toThrown`).
 */
export type CouchbaseProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_PRIVILEGES_TOO_BROAD" | "PROFILE_PRIVILEGES_TOO_NARROW" | "PROFILE_SERVER_UNENFORCED"
>;

/** The agent read-only profile refused: the contract's `execution-profile` kind. */
export class CouchbaseProfileError extends CouchbaseProviderError {
  constructor(
    message: string,
    readonly reasonCode: CouchbaseProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "CouchbaseProfileError";
  }
}

/**
 * A failure as the record throws it: a `CouchbaseProviderError` as `providerError`'s value of its kind and words, a
 * `CouchbaseProfileError`'s with its reason as the record's `reasonCode`, a `CouchbaseRefusedBeforeSendError`'s with
 * the not-sent outcome, carrying the failure as its `cause`
 * (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself, so a refusal of the egress service or a defect
 * of ours surfaces as itself and is never dressed up as the server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof CouchbaseProviderError)) return error;
  const thrown =
    error instanceof CouchbaseProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : error instanceof CouchbaseRefusedBeforeSendError
        ? providerError(error.kind, { message: error.message, outcome: "not-sent" })
        : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
