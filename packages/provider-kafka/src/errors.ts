/**
 * The one table from Kafka's domain failures to the contract's error kinds (spec 5.6).
 *
 * Classified by the `KafkaError` category alone, never by message text: `platformatic-client.ts` decides the category
 * from the client's codes, and every message was written there, or in the module that raised it, never to hold a
 * credential or a typed host or port (spec K1, K3). A network or TLS failure carries the bootstrap address beside its
 * sentence, never in it; an unreachable advertised broker carries the address the broker advertised instead (spec K2).
 * A timeout carries the time it ran under.
 *
 * `failureDecision` answers what the failure is, as data; anything that is not a `KafkaError` answers undefined and is
 * rethrown as itself, so an internal defect surfaces as itself and is never dressed up as the broker's answer.
 * `thrownFailure` turns a decision into the value the record throws. Until the contract's error constructor reaches
 * the SDK (issue #2707) that value is a plain `Error` with the decision's sentence, which Studio reads as an internal
 * failure; the decisions themselves are the ones that constructor will be handed.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";
import { KafkaError } from "./client";

/** What a Kafka failure is: its contract kind, its sentence, and the facts the kind carries beside the sentence. */
export interface KafkaFailureDecision {
  readonly kind: Extract<ProviderErrorKind, "config" | "query" | "authentication" | "connection" | "timeout">;
  readonly message: string;
  /** True where the failure is a refusal of the connection's own fields, before any client existed. */
  readonly notSent: boolean;
  /** The address a connection failure was about, never written into its sentence. */
  readonly address?: { readonly host: string; readonly port: number };
  /** The time a timeout ran under, in milliseconds. */
  readonly timeoutMs?: number;
}

export function failureDecision(
  error: unknown,
  bootstrap: { readonly host: string; readonly port: number },
  timeoutMs: number,
): KafkaFailureDecision | undefined {
  if (!(error instanceof KafkaError)) return undefined;
  const message = error.message;
  switch (error.category) {
    case "invalid-config":
      return { kind: "config", message, notSent: true };
    case "invalid-request":
    case "unknown-topic":
    case "unknown-object":
    case "unreadable-topic":
    case "offset-out-of-range":
    case "unsupported-broker":
    case "protocol":
      return { kind: "query", message, notSent: false };
    case "authorization":
    case "authentication":
      return { kind: "authentication", message, notSent: false };
    case "tls":
    case "network":
      return { kind: "connection", message, notSent: false, address: { host: bootstrap.host, port: bootstrap.port } };
    case "advertised-unreachable": {
      const { host, port } = error.detail;
      // platformatic-client.ts builds every such failure with the address it names, so one without it is a defect.
      if (host === undefined || port === undefined) {
        throw new Error("An advertised-unreachable Kafka failure was built without the address it names");
      }
      return { kind: "connection", message, notSent: false, address: { host, port } };
    }
    case "timeout":
      return { kind: "timeout", message, notSent: false, timeoutMs };
  }
}

/** The value the record throws for a decision: a plain `Error` holding its sentence (see the file header). */
export function thrownFailure(decision: KafkaFailureDecision, cause?: unknown): Error {
  return cause === undefined ? new Error(decision.message) : new Error(decision.message, { cause });
}

/** A failure as the record throws it: the decision's value for a `KafkaError`, anything else as itself. */
export function toThrown(
  error: unknown,
  bootstrap: { readonly host: string; readonly port: number },
  timeoutMs: number,
): unknown {
  const decision = failureDecision(error, bootstrap, timeoutMs);
  return decision === undefined ? error : thrownFailure(decision);
}
