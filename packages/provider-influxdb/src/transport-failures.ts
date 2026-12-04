/**
 * The failure factory the route-table client's transport is built with: the SDK's text transport builds every refusal
 * and every failure through it, so each is born as this package's class and nothing is translated in a catch.
 *
 * A refused option or request is a `DatabaseConfigError`, and a request that did not complete an
 * `InfluxTransportFailure` carrying the SDK's kind, its sentence and its `truncated` flag, which the error table
 * (`errors.ts`) words by its kind, as the legacy provider worded Studio's transport error. A deadline that fired while
 * the socket was still connecting names the endpoint and the wait this request made, never a limit, in the sentence
 * Studio's own transport writes for it. A copy of the Qdrant package's factory with InfluxDB's class.
 */
import type { TransportFailureDetail, TransportFailureKind, TransportFailures } from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError } from "./kinds";

/** A request that did not complete. Its message never carries a header, the credential, a URL query string or a body. */
export class InfluxTransportFailure extends ConnectionError {
  constructor(
    readonly failureKind: TransportFailureKind,
    message: string,
    /** True only with kind "network": the answer had begun and its body had not ended when the request failed. */
    readonly truncated = false,
  ) {
    super(message);
    this.name = "InfluxTransportFailure";
  }
}

/** A wait as Studio's sentences word it: tenths of a second below ten seconds, whole seconds from there. */
function waitedSeconds(ms: number): string {
  const seconds = ms < 9_950 ? Math.max(0.1, Math.round(ms / 100) / 10) : Math.round(ms / 1000);
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

export const INFLUX_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new DatabaseConfigError(message),
  failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) =>
    new InfluxTransportFailure(kind, message, detail?.truncated ?? false),
  unreachable: (endpoint: string, waitedMs: number) =>
    new InfluxTransportFailure(
      "unreachable",
      `No answer from ${endpoint} after ${waitedSeconds(waitedMs)}: check the address, the port and the network path.`,
    ),
});
