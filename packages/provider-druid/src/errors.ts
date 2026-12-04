/**
 * The Druid provider's failures, each a class of the contract kind it is raised to Studio as, and the mapping of a
 * transport failure to its kind.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`): a configuration refused before any request is a configuration error, a server that
 * could not be reached a connection error, a credential or a permission the cluster refused an authentication error, a
 * statement the cluster rejected a query error, a deadline the cluster or the client enforced a timeout, a
 * statement the cluster cancelled a cancellation, the agent read-only boundary's refusal the execution profile's kind
 * with its deny code, and the agent read path's own refusals a refusal before send or a row, byte or time budget
 * refusal. The words are the legacy provider's sentences unchanged, and none
 * holds the connection's credential.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";
import { DRUID_TRANSPORT_FAILURE, DruidDeadlineError, DruidTransportError } from "./transport";

/** The contract kinds the package raises. */
export type DruidErrorKind = Extract<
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
export class DruidError extends Error {
  constructor(
    message: string,
    readonly kind: DruidErrorKind,
  ) {
    super(message);
    this.name = "DruidError";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DruidConfigError extends DruidError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DruidConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class DruidConnectionError extends DruidError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "DruidConnectionError";
  }
}

/** A credential the cluster refused, or a permission the user lacks: the contract's `authentication` kind. */
export class DruidAuthenticationError extends DruidError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "DruidAuthenticationError";
  }
}

/** A statement the cluster rejected: the contract's `query` kind. */
export class DruidQueryError extends DruidError {
  constructor(message: string) {
    super(message, "query");
    this.name = "DruidQueryError";
  }
}

/**
 * A statement the agent read-only path refuses before any request is sent: outside the profile, an estimating plan, a
 * statement the fence refuses, or one the planner says reads beyond the datasources. The contract's
 * `refused-before-send` kind, thrown with the not-sent outcome, since the server never saw the statement.
 */
export class DruidRefusedBeforeSendError extends DruidError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "DruidRefusedBeforeSendError";
  }
}

/** An agent read refused on its budget rather than cut: past its rows, its bytes or its time. */
export class DruidBudgetRefusal extends DruidError {
  constructor(
    message: string,
    kind: Extract<DruidErrorKind, "row-budget-refusal" | "byte-budget-refusal" | "time-budget-refusal">,
  ) {
    super(message, kind);
    this.name = "DruidBudgetRefusal";
  }
}

/**
 * Why the agent read-only profile was refused, the legacy provider's two reasons: the server answered the engine probe
 * with something other than the native engine's own refusal, so its enforcement is unmeasured
 * (`PROFILE_UNSUPPORTED_TARGET`), or it ran the probe's INSERT, so it does not enforce the engine
 * (`PROFILE_SERVER_UNENFORCED`). Each is one of the SDK's `PROVIDER_PROFILE_DENY_CODES`, and the error record Studio
 * reads states it as its `reasonCode` (`toThrown`), so an agent run and MCP are told why the profile was refused.
 */
export type DruidProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED"
>;

/** The agent read-only profile refused: the contract's `execution-profile` kind. */
export class DruidProfileError extends DruidError {
  constructor(
    message: string,
    readonly reasonCode: DruidProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "DruidProfileError";
  }
}

/**
 * A transport failure as the error it is to Studio, keyed on the category the cluster classified it into, the legacy
 * provider's `mapDruidError`.
 *
 * The category rather than the HTTP status: `SELECT 1/0` answers HTTP 500 with `persona: "ADMIN"` for an ordinary user
 * mistake, so the status would read as a server fault. The category is present in both envelopes Druid uses and is a
 * closed enum, the only discrete thing there is to branch on.
 *
 * A failure with no category is the request's own: a deadline the client reached before the answer was read is a
 * timeout, one the runtime named a network failure for (a refused socket, a name that does not resolve, a connect that
 * timed out, a reset, a TLS failure) or a refused redirect is a connection error, and one it named none for (an answer
 * that is not the envelope it announced, one past its bound, a cancel, a parameter refused before the request left) is
 * a database error in its own words. Anything that is not the seam's failure passes as it is: the package's own error,
 * the egress service's refusal, or a defect.
 */
export function mapDruidError(error: unknown): unknown {
  if (!(error instanceof DruidTransportError)) return error;
  if (error instanceof DruidDeadlineError) return new DruidError(error.message, "timeout");
  if (error.category === DRUID_TRANSPORT_FAILURE) {
    return error.failure === undefined
      ? new DruidError(error.message, "database")
      : new DruidConnectionError(error.message);
  }

  if (error.is("UNAUTHORIZED") || error.is("FORBIDDEN")) return new DruidAuthenticationError(error.message);
  if (error.is("TIMEOUT")) return new DruidError(error.message, "timeout");
  if (error.is("CANCELED")) return new DruidError(error.message, "cancelled");

  // Every remaining category describes a statement the cluster rejected - INVALID_INPUT, UNSUPPORTED, NOT_FOUND,
  // UNCATEGORIZED, RUNTIME_FAILURE - and Druid's own message is the most useful thing that can be shown for it.
  return new DruidQueryError(error.message);
}

/**
 * A failure as the record throws it: a `DruidError` as `providerError`'s value of its kind and words, a
 * `DruidProfileError`'s with its reason as the record's `reasonCode`, a `DruidRefusedBeforeSendError`'s with the
 * not-sent outcome, carrying the failure as its `cause` (installed
 * as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself, so a refusal of the egress service or a defect
 * of ours surfaces as itself and is never dressed up as the cluster's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof DruidError)) return error;
  const thrown =
    error instanceof DruidProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : error instanceof DruidRefusedBeforeSendError
        ? providerError(error.kind, { message: error.message, outcome: "not-sent" })
        : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
