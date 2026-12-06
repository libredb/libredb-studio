/**
 * The search provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`). The provider (`provider.ts`) maps each seam failure's category onto one of them, as the
 * legacy provider mapped it onto Studio's error classes, and raises the agent read-only profile's refusals of a server
 * or a login (`SearchProfileError`) and its budget refusals (`agent-read.ts`). The agent read path's refusals before
 * any statement reaches the SQL endpoint (the profile's, the statement checks' in `elasticsearch-agent-index-fence.ts`
 * and `opensearch-agent-index-fence.ts`, and the result limit's) are the contract's `refused-before-send` kind with
 * the not-sent outcome. The words are the legacy provider's sentences unchanged, and none holds the connection's
 * credential. The transport (`http-transport.ts`) raises `SearchConfigError` for a host, a port or a path it refuses
 * before any socket; its other failures, `SearchTransportError` and `SearchBoundsError` in `transport.ts`, are the
 * seam's and not these: they carry the category the provider maps from.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type SearchErrorKind = Extract<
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
export class SearchProviderError extends Error {
  constructor(
    message: string,
    readonly kind: SearchErrorKind,
  ) {
    super(message);
    this.name = "SearchProviderError";
  }
}

/**
 * A connection the package refuses before anything is sent: a host, a port or a request path that is not one, as the
 * SDK's origin and endpoint builders and its text transport refuse them. The contract's `config` kind.
 */
export class SearchConfigError extends SearchProviderError {
  constructor(message: string) {
    super(message, "config");
    this.name = "SearchConfigError";
  }
}

/** A cluster the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class SearchConnectionError extends SearchProviderError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "SearchConnectionError";
  }
}

/** A credential the cluster refused: the contract's `authentication` kind. */
export class SearchAuthenticationError extends SearchProviderError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "SearchAuthenticationError";
  }
}

/** A statement the cluster refused, or a path or request the package refuses: the contract's `query` kind. */
export class SearchQueryError extends SearchProviderError {
  constructor(message: string) {
    super(message, "query");
    this.name = "SearchQueryError";
  }
}

/** An agent read's answer past its row, byte or time budget, refused rather than cut (`agent-read.ts`). */
export class SearchBudgetRefusal extends SearchProviderError {
  constructor(
    message: string,
    kind: Extract<SearchErrorKind, "row-budget-refusal" | "byte-budget-refusal" | "time-budget-refusal">,
  ) {
    super(message, kind);
    this.name = "SearchBudgetRefusal";
  }
}

/** Why the agent read-only profile refused a server or a login, as the contract's deny codes name it. */
export type SearchProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_PRIVILEGES_TOO_BROAD" | "PROFILE_SERVER_UNENFORCED"
>;

/** The agent read-only profile refused at the open: the contract's `execution-profile` kind, with its reason code. */
export class SearchProfileError extends SearchProviderError {
  constructor(
    message: string,
    readonly reasonCode: SearchProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "SearchProfileError";
  }
}

/**
 * A statement the agent read path refuses before it is sent to the SQL endpoint: the contract's `refused-before-send`
 * kind, thrown with the not-sent outcome, since the endpoint never saw the statement. The statement checks may ask the
 * cluster about an index expression first (its resolution, and the indices the SQL endpoint reads for it); the
 * statement itself is still unsent.
 */
export class SearchRefusedBeforeSendError extends SearchProviderError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "SearchRefusedBeforeSendError";
  }
}

/**
 * A failure as the record throws it: a `SearchProviderError` as `providerError`'s value of its kind and words, a
 * `SearchProfileError`'s with its reason code and a `SearchRefusedBeforeSendError`'s with the not-sent outcome,
 * carrying the failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable,
 * configurable and not enumerable, since `providerError`'s details hold no cause), and anything else as itself, so a
 * refusal of the egress service or a defect of ours surfaces as itself and is never dressed up as the server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof SearchProviderError)) return error;
  const thrown =
    error instanceof SearchProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : error instanceof SearchRefusedBeforeSendError
        ? providerError(error.kind, { message: error.message, outcome: "not-sent" })
        : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
