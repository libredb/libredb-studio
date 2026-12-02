/**
 * The Sparkplug B provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: a connection setting refused before any
 * socket is a configuration error, a broker that could not be reached or would not take this client is a connection
 * error, and a refusal of a request, a payload or the broker's answer is a query error. The words are the module's own,
 * the legacy provider's sentences unchanged, and none holds a credential the connection carries.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type SparkplugErrorKind = Extract<ProviderErrorKind, "config" | "connection" | "query">;

/** A failure of this package, carrying the contract kind Studio answers it as. */
class SparkplugError extends Error {
  constructor(
    message: string,
    readonly kind: SparkplugErrorKind,
  ) {
    super(message);
    this.name = "SparkplugError";
  }
}

/** A configuration the package refuses before any socket is opened: the contract's `config` kind. */
export class SparkplugConfigError extends SparkplugError {
  constructor(message: string) {
    super(message, "config");
    this.name = "SparkplugConfigError";
  }
}

/** A broker that could not be reached, or that answered and would not take this client: the `connection` kind. */
export class SparkplugConnectionError extends SparkplugError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "SparkplugConnectionError";
  }
}

/** A refusal of a request, a payload or the broker's answer: the contract's `query` kind. */
export class SparkplugQueryError extends SparkplugError {
  constructor(message: string) {
    super(message, "query");
    this.name = "SparkplugQueryError";
  }
}

/**
 * A failure as the record throws it: a `SparkplugError` as `providerError`'s value of its kind and words, carrying the
 * failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and
 * not enumerable, since `providerError`'s details hold no cause), and anything else as itself, so a refusal of the
 * egress service or a defect of ours surfaces as itself and is never dressed up as the broker's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof SparkplugError)) return error;
  const thrown = providerError(error.kind, { message: error.message });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
