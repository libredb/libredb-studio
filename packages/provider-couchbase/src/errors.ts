/**
 * The Couchbase provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`): a host, a port or a transport option the package refuses before any socket is a
 * configuration error, a path or a request the package refuses is a query error, and the agent read-only
 * boundary's refusals are the execution profile's kind with its deny code. The words are the legacy provider's
 * sentences unchanged, and none holds the connection's credential. The transport's own failure, `CouchbaseError` in
 * `transport.ts`, is the seam's and not one of these: it carries the server's numeric code for the mapping to read.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type CouchbaseErrorKind = Extract<ProviderErrorKind, "config" | "query" | "execution-profile">;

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
 * `CouchbaseProfileError`'s with its reason as the record's `reasonCode`, carrying the failure as its `cause`
 * (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself, so a refusal of the egress service or a defect
 * of ours surfaces as itself and is never dressed up as the server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof CouchbaseProviderError)) return error;
  const thrown =
    error instanceof CouchbaseProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
