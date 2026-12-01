/**
 * The ClickHouse provider's failures, each a class of the contract kind it is raised to Studio as, and the mapping of
 * a transport failure to its kind.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`): a configuration refused before any request is a configuration error, a server that
 * could not be reached a connection error, a credential or a grant the server refused an authentication error, a
 * statement the engine refused a query error, a deadline the engine enforced a timeout, a statement the server killed a
 * cancellation, the agent read-only boundary's refusals the execution profile's kind with its deny code, and the agent
 * read path's own refusals a refusal before send (its table function fence) or a row or byte budget refusal. The words
 * are the legacy provider's sentences unchanged, and none holds the connection's credential.
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";
import { ClickHouseDeadlineError, ClickHouseTransportError } from "./transport";

/** The contract kinds the package raises. */
export type ClickHouseErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "timeout"
  | "cancelled"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class ClickHouseError extends Error {
  constructor(
    message: string,
    readonly kind: ClickHouseErrorKind,
  ) {
    super(message);
    this.name = "ClickHouseError";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class ClickHouseConfigError extends ClickHouseError {
  constructor(message: string) {
    super(message, "config");
    this.name = "ClickHouseConfigError";
  }
}

/** A server the package could not reach, or whose answer never arrived: the contract's `connection` kind. */
export class ClickHouseConnectionError extends ClickHouseError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ClickHouseConnectionError";
  }
}

/** A credential the server refused, or a grant the user lacks: the contract's `authentication` kind. */
export class ClickHouseAuthenticationError extends ClickHouseError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "ClickHouseAuthenticationError";
  }
}

/** A statement the engine refused, or a request the package refuses: the contract's `query` kind. */
export class ClickHouseQueryError extends ClickHouseError {
  constructor(message: string) {
    super(message, "query");
    this.name = "ClickHouseQueryError";
  }
}

/**
 * A statement the agent read-only path refuses before any request is sent (`agent-read.ts`): the contract's
 * `refused-before-send` kind, thrown with the not-sent outcome, since the server never saw the statement.
 */
export class ClickHouseRefusedBeforeSendError extends ClickHouseError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "ClickHouseRefusedBeforeSendError";
  }
}

/** An agent read's answer past its row or byte budget, refused rather than cut (`agent-read.ts`). */
export class ClickHouseBudgetRefusal extends ClickHouseError {
  constructor(message: string, kind: Extract<ClickHouseErrorKind, "row-budget-refusal" | "byte-budget-refusal">) {
    super(message, kind);
    this.name = "ClickHouseBudgetRefusal";
  }
}

/**
 * Why the agent read-only profile was refused, the legacy provider's three reasons: the server is not one whose lists
 * were checked or whose identity could be read (`PROFILE_UNSUPPORTED_TARGET`), the server did not hold `readonly`
 * (`PROFILE_SERVER_UNENFORCED`), or the principal holds more than reads (`PROFILE_PRIVILEGES_TOO_BROAD`). Each is one of
 * the SDK's `PROVIDER_PROFILE_DENY_CODES`, and the error record Studio reads states it as its `reasonCode` (`toThrown`),
 * so an agent run and MCP are told the reason the package refused the profile for.
 */
export type ClickHouseProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_SERVER_UNENFORCED" | "PROFILE_PRIVILEGES_TOO_BROAD"
>;

/** The agent read-only profile refused at open: the contract's `execution-profile` kind. */
export class ClickHouseProfileError extends ClickHouseError {
  constructor(
    message: string,
    readonly reasonCode: ClickHouseProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "ClickHouseProfileError";
  }
}

/**
 * The codes this mapping branches on beside the shared table in `transport.ts`, read back from the live server's own
 * numbering (`SELECT number, errorCodeToName(toUInt32(number)) FROM numbers(1500)` on 26.7.1.1315).
 */
const CLICKHOUSE_FAILURE_CODES = Object.freeze({
  TIMEOUT_EXCEEDED: 159,
  SOCKET_TIMEOUT: 209,
  NETWORK_ERROR: 210,
  QUERY_WAS_CANCELLED: 394,
  /** No server exception at all: the request never reached ClickHouse, never came back, or came back rewritten. */
  NO_SERVER_CODE: 0,
} as const);

const TIMEOUT_CODES: readonly number[] = [
  CLICKHOUSE_FAILURE_CODES.TIMEOUT_EXCEEDED,
  CLICKHOUSE_FAILURE_CODES.SOCKET_TIMEOUT,
];

/**
 * A transport failure as the error it is to Studio, keyed on the numeric exception code.
 *
 * The code rather than the message, and the code rather than the HTTP status: a denial arrives as 500 (so the status
 * reads as a server fault) and its message says "Not enough privileges" (so reading for "access denied" misses it).
 * The code is the only discrete thing the server reports.
 *
 * A failure with no server code is the request's own: a deadline the client reached before the answer was read is a
 * timeout, one the runtime named a network failure for (a refused socket, a name that does not resolve, a reset, a TLS
 * failure, a connection that never opened) or a refused redirect is a connection error, and one it named none for (an
 * answer that is not the envelope it announced, one past its bound, a cancel) is a database error in its own words.
 * Anything that is not the seam's failure passes as it is: the package's own error, the egress service's refusal, or a
 * defect.
 */
export function mapClickHouseError(error: unknown): unknown {
  if (!(error instanceof ClickHouseTransportError)) return error;
  if (error instanceof ClickHouseDeadlineError) return new ClickHouseError(error.message, "timeout");

  if (error.is("AUTHENTICATION_FAILED") || error.is("ACCESS_DENIED")) {
    return new ClickHouseAuthenticationError(error.message);
  }
  if (TIMEOUT_CODES.includes(error.code)) return new ClickHouseError(error.message, "timeout");
  if (error.code === CLICKHOUSE_FAILURE_CODES.QUERY_WAS_CANCELLED)
    return new ClickHouseError(error.message, "cancelled");
  if (error.code === CLICKHOUSE_FAILURE_CODES.NETWORK_ERROR) return new ClickHouseConnectionError(error.message);
  if (error.code === CLICKHOUSE_FAILURE_CODES.NO_SERVER_CODE) {
    return error.failure === undefined
      ? new ClickHouseError(error.message, "database")
      : new ClickHouseConnectionError(error.message);
  }
  // Reached only for a code no branch matched: the server named an exception for a statement it rejected.
  return new ClickHouseQueryError(error.message);
}

/**
 * A failure as the record throws it: a `ClickHouseError` as `providerError`'s value of its kind and words, a
 * `ClickHouseProfileError`'s with its reason as the record's `reasonCode`, a `ClickHouseRefusedBeforeSendError`'s with
 * the not-sent outcome, carrying the failure as its `cause`
 * (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself, so a refusal of the egress service or a defect
 * of ours surfaces as itself and is never dressed up as the server's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof ClickHouseError)) return error;
  const thrown =
    error instanceof ClickHouseProfileError
      ? providerError(error.kind, { message: error.message, reasonCode: error.reasonCode })
      : error instanceof ClickHouseRefusedBeforeSendError
        ? providerError(error.kind, { message: error.message, outcome: "not-sent" })
        : providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
