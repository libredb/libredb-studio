/**
 * The one table from Kafka's domain failures to the contract's error kinds (spec 5.6).
 *
 * Classified by the `KafkaError` category alone, never by message text: `platformatic-client.ts` decides the category
 * from the client's codes, and every message was written there, or in the module that raised it, never to hold a
 * credential or a typed host or port (spec K1, K3). The engine code is the broker's protocol error name, where the
 * driver named one (`KafkaErrorDetail.apiId`); a runtime errno or a code the adapter coins is never the engine's.
 *
 * `failureDecision` answers what the failure is, as data; anything that is not a `KafkaError` answers undefined and is
 * rethrown as itself, so an internal defect surfaces as itself and is never dressed up as the broker's answer.
 * `thrownFailure` turns a decision into the value the record throws: the SDK's `providerError` of the decision's
 * kind, which Studio answers as that kind's error. No decision claims not-sent: none of these kinds may, and Studio
 * marks an open's failure not-sent itself.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";
import { KafkaError } from "./client";

/** What a Kafka failure is: its contract kind, its sentence, and the broker's error name where it gave one. */
export interface KafkaFailureDecision {
  readonly kind: Extract<ProviderErrorKind, "config" | "query" | "authentication" | "connection" | "timeout">;
  readonly message: string;
  readonly engineCode?: string;
}

/** The contract kind of each failure category. */
function kindOf(error: KafkaError): KafkaFailureDecision["kind"] {
  switch (error.category) {
    case "invalid-config":
      return "config";
    case "invalid-request":
    case "unknown-topic":
    case "unknown-object":
    case "unreadable-topic":
    case "offset-out-of-range":
    case "unsupported-broker":
    case "protocol":
      return "query";
    case "authorization":
    case "authentication":
      return "authentication";
    case "tls":
    case "network":
    case "advertised-unreachable":
      return "connection";
    case "timeout":
      return "timeout";
  }
}

export function failureDecision(error: unknown): KafkaFailureDecision | undefined {
  if (!(error instanceof KafkaError)) return undefined;
  const { apiId } = error.detail;
  return { kind: kindOf(error), message: error.message, ...(apiId === undefined ? {} : { engineCode: apiId }) };
}

/**
 * The value the record throws for a decision: `providerError`'s value of its kind. A `cause` is attached as the
 * standard property the `Error` constructor's `cause` option installs (ECMAScript InstallErrorCause: writable,
 * configurable and not enumerable), since `providerError`'s details hold no cause.
 */
export function thrownFailure(decision: KafkaFailureDecision, cause?: unknown): Error {
  const { kind, message, engineCode } = decision;
  const error = providerError(kind, { message, ...(engineCode === undefined ? {} : { engineCode }) });
  if (cause !== undefined) {
    Object.defineProperty(error, "cause", { value: cause, writable: true, enumerable: false, configurable: true });
  }
  return error;
}

/** A failure as the record throws it: the decision's value for a `KafkaError`, anything else as itself. */
export function toThrown(error: unknown): unknown {
  const decision = failureDecision(error);
  return decision === undefined ? error : thrownFailure(decision);
}
