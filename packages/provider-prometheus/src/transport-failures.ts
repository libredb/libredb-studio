/**
 * The failure factory the session's sender (`send.ts`) builds the SDK's text transport with: the transport builds every
 * refusal and every failure through it, so each is born as this package's class and in the legacy sender's categories.
 *
 * - A refused option or request is a `DatabaseConfigError`, raised before any socket.
 * - A redirect is a `ConnectionError` holding the SDK's sentence, which names the status and the target's origin only
 *   (#1085 S2): the legacy sender refused a 3xx with Studio's shared refusal, whose sentence it is.
 * - Every other failure is a `RequestFailure` in the legacy sender's categories, which `http-transport.ts` carries
 *   across the seam as the category: a deadline (`timeout`) is `deadline`, a cancel `aborted`, an answer past its cap
 *   `too_large`, a TLS failure `tls` and every other failure before a complete answer `network`, each keeping the
 *   runtime's code as `detail.code` where the runtime named one the SDK names (#1085 S8). An answer under a
 *   content-encoding the transport does not read is `protocol`, an answer that is not the API, as the reader calls a
 *   body it cannot read: the legacy sender, which read a compressed body whole, had no category for it.
 * - Through an SSH tunnel, a certificate that does not name the far end is worded by `tunnelCertificateSentence`, naming
 *   that far end, as a TLS failure: the socket dialled the tunnel's local forward, so the runtime's code alone would
 *   leave a reader without the host the certificate was checked against.
 *
 * A sentence names a kind, a runtime code, an origin or a number, never a header, a credential or a body: it is the
 * SDK's, or the tunnel's, which names only the far end the context gave.
 */
import type { TransportFailureDetail, TransportFailureKind, TransportFailures } from "@libredb/provider-sdk/net";
import { ConnectionError, DatabaseConfigError } from "./kinds";

/** A 3xx is none of these: the factory builds it as a ConnectionError. */
export type RequestFailureReason = "tls" | "network" | "too_large" | "deadline" | "aborted" | "protocol";

export interface RequestFailureDetail {
  readonly code?: string;
  readonly limitBytes?: number;
}

/** Never carries a header value or a response body in its message. */
export class RequestFailure extends Error {
  constructor(
    readonly reason: RequestFailureReason,
    message: string,
    readonly detail: RequestFailureDetail = {},
  ) {
    super(message);
    this.name = "RequestFailure";
    Object.setPrototypeOf(this, RequestFailure.prototype);
  }
}

/** Node's code, which Bun's TLS layer raises too, for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

/** A runtime error code as the SDK names one in a sentence; any other value is not carried. */
const RUNTIME_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function ownCode(value: unknown): string | undefined {
  const code = typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
  return typeof code === "string" && RUNTIME_CODE.test(code) ? code : undefined;
}

/** The code on what the runtime raised, or on the error it wraps, where Node's fetch-shaped errors put it. */
function runtimeCode(cause: unknown): string | undefined {
  return ownCode(cause) ?? (cause instanceof Error ? ownCode(cause.cause) : undefined);
}

/**
 * The refusal of a certificate that does not name the SSH tunnel's far end, worded as the legacy provider worded it
 * (Studio's `TunnelCertificateNameError`).
 */
export function tunnelCertificateSentence(farEnd: string): string {
  return `the server's certificate does not name ${farEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`;
}

/**
 * The sender builds its transport without `reportsUnreachable`, so the SDK never reports a deadline while connecting
 * apart from any other deadline; a call of `unreachable` would be a defect of the sender, raised as one.
 */
const UNREACHABLE_UNASKED =
  "The Prometheus sender's transport reported an unreachable endpoint, which it was built not to report";

/** The tls and network failures, with the runtime's code where it named one. */
function runtimeFailure(
  reason: "tls" | "network",
  message: string,
  detail: TransportFailureDetail | undefined,
): RequestFailure {
  // An answer cut short carries the SDK's own sentence and no cause: nothing the runtime named.
  const code = runtimeCode(detail?.cause);
  return new RequestFailure(reason, message, code === undefined ? {} : { code });
}

/** The factory for one session's transport; `tunnelFarEnd` is the SSH tunnel's far end, when one carries it. */
export function prometheusFailures(tunnelFarEnd: string | undefined): TransportFailures {
  return {
    refusal: (message: string) => new DatabaseConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail): Error => {
      switch (kind) {
        case "timeout":
          return new RequestFailure("deadline", message);
        case "aborted":
          return new RequestFailure("aborted", message);
        case "too-large":
          return new RequestFailure("too_large", message);
        case "redirect":
          return new ConnectionError(message);
        case "encoding":
          return new RequestFailure("protocol", message);
        case "tls":
          if (tunnelFarEnd !== undefined && runtimeCode(detail?.cause) === CERTIFICATE_NAME_MISMATCH) {
            return new RequestFailure("tls", tunnelCertificateSentence(tunnelFarEnd));
          }
          return runtimeFailure("tls", message, detail);
        case "network":
          return runtimeFailure("network", message, detail);
        case "unreachable":
          return new Error(UNREACHABLE_UNASKED);
      }
    },
    unreachable: () => new Error(UNREACHABLE_UNASKED),
  };
}
