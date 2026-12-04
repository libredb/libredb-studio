/**
 * The failure factory the session's text transport is built with: the SDK's text transport builds every refusal and
 * every failure through it, so each is born as this package's class and nothing is translated in a catch.
 *
 * A refused option or request is a `DatabaseConfigError`, and a request that did not complete a
 * `KubernetesTransportFailure` carrying the SDK's kind and sentence, which errors.ts (`transportFailure`) words by its
 * kind where Studio's words differ: the byte cap and the deadline. A deadline that fired while the socket was still
 * connecting names the endpoint and the wait this request made, never a limit, in the sentence Studio's own transport
 * writes for it.
 *
 * A copy of the Qdrant package's module of the same rule, with Kubernetes' names; the failure's detail (a cut body,
 * the runtime's own error) is not kept, since no reader of this package acts on it.
 */
import type { TransportFailureKind, TransportFailures } from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError } from "./failures";

/** A request that did not complete. Its message never carries a header, the token, a URL query string or a body. */
export class KubernetesTransportFailure extends ConnectionError {
  constructor(
    readonly failureKind: TransportFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "KubernetesTransportFailure";
  }
}

/** A wait as Studio's sentences word it: tenths of a second below ten seconds, whole seconds from there. */
function waitedSeconds(ms: number): string {
  const seconds = ms < 9_950 ? Math.max(0.1, Math.round(ms / 100) / 10) : Math.round(ms / 1000);
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

export const KUBERNETES_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new DatabaseConfigError(message),
  failure: (kind: TransportFailureKind, message: string) => new KubernetesTransportFailure(kind, message),
  unreachable: (endpoint: string, waitedMs: number) =>
    new KubernetesTransportFailure(
      "unreachable",
      `No answer from ${endpoint} after ${waitedSeconds(waitedMs)}: check the address, the port and the network path.`,
    ),
});
