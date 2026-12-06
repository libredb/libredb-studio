/**
 * The failure factory the client's transport is built with: the SDK's text transport builds every refusal and
 * every failure through it, so each is born as this package's class and nothing is translated in a catch.
 *
 * A refused option or request is a `DatabaseConfigError`, and a request that did not complete a
 * `MtconnectTransportFailure` carrying the SDK's kind and sentence, which the agent read (`agent-read.ts`) words by
 * its kind and the editor's read passes on in the transport's own sentence, as the legacy provider did with Studio's
 * transport error. A deadline that fired while the socket was still connecting names the endpoint and the wait this request made,
 * never a limit, in the sentence Studio's own transport writes for it.
 */
import type { TransportFailureDetail, TransportFailureKind, TransportFailures } from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError } from "./errors";

/** A request that did not complete. Its message never carries a header, the key, a URL query string or a body. */
export class MtconnectTransportFailure extends ConnectionError {
  constructor(
    readonly failureKind: TransportFailureKind,
    message: string,
    /** True only with kind "network": the answer had begun and its body had not ended when the request failed. */
    readonly truncated = false,
  ) {
    super(message);
    this.name = "MtconnectTransportFailure";
  }
}

/** A wait as Studio's sentences word it: tenths of a second below ten seconds, whole seconds from there. */
function waitedSeconds(ms: number): string {
  const seconds = ms < 9_950 ? Math.max(0.1, Math.round(ms / 100) / 10) : Math.round(ms / 1000);
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

export const MTCONNECT_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new DatabaseConfigError(message),
  failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) =>
    new MtconnectTransportFailure(kind, message, detail?.truncated ?? false),
  unreachable: (endpoint: string, waitedMs: number) =>
    new MtconnectTransportFailure(
      "unreachable",
      `No answer from ${endpoint} after ${waitedSeconds(waitedMs)}: check the address, the port and the network path.`,
    ),
});
