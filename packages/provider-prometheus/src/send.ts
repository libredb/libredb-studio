/**
 * How a Prometheus request leaves the process (#1085, sections 3.1, 3.4 and 3.6): one session's sender over the SDK's
 * text transport.
 *
 * Nothing here knows about Prometheus. A request arrives fully built (its URL, its form fields, its signal, and the
 * most bytes its answer may hold) and what comes back is the status, the content type and the body. The headers every
 * request carries, the credential among them, are the connection's, handed in whole when the sender is built by the
 * HTTP API reader's `connectionHeaders`, which alone knows the header; a request carries none of its own.
 *
 * The transport keeps every rule the legacy sender kept, because every Studio user shares this one process:
 *
 * - Every socket dials through the lookup the call's egress service answers for the origin's host (`egress.ts`), on a
 *   connection Agent of its own, never the global agent or the runtime's `fetch`, so no proxy variable can carry a
 *   request or its credential. A call without the service is refused before the transport is built.
 * - No redirect is followed (#1085 S2): every 3xx is refused with the SDK's sentence, naming the status and only the
 *   Location origin, its body released unread.
 * - The body is counted as it streams, and the socket is destroyed the moment it passes `maxBytes` (#1085 S5), so no
 *   answer is held whole before its size is known. Every request asks for `accept-encoding: identity`, and an answer
 *   under any other content-encoding is refused before its body is read, so the cap counts the bytes parsed.
 * - Every request carries a signal, and the signal's reason, not whatever the runtime threw, tells a deadline
 *   (`AbortSignal.timeout`) from a cancellation; an already-aborted signal sends nothing.
 * - A TLS failure stays a failure carrying the runtime's code, and nothing is retried over plain HTTP (#1085 S8). The
 *   certificate is checked against the identity the TLS material states: the host, or the SSH tunnel's far end.
 * - A 101 fails at once as a network failure and its socket is destroyed, whether it announces an upgrade or not.
 * - A failure message is made of a status, a code, an origin or a number, never of a header value or a response body.
 *
 * Every failure is built by the package's factory (`transport-failures.ts`) in the legacy sender's categories. An answer
 * past its cap is built with the SDK's sentence alone, so the sender adds the cap it asked for, `detail.limitBytes`,
 * which the error table words the answer with: the one failure it rebuilds, and only that.
 *
 * At most `MAX_SOCKETS` requests of a session are in flight at once, each on a socket of its own; a further request
 * waits for one.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import {
  createTextTransport,
  type HttpOrigin,
  type TextTransport,
  type TextTransportOptions,
  type TlsMaterial,
} from "@libredb/provider-sdk/net";
import { requireEgress } from "./egress";
import { prometheusFailures, RequestFailure } from "./transport-failures";

/** One request, built whole by the caller. */
export interface OutboundRequest {
  readonly method: "GET" | "POST";
  readonly url: URL;
  /** Sent as an application/x-www-form-urlencoded body in this order; a GET carries none. */
  readonly form?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /** The most body bytes read; one byte more fails the request as "too_large". */
  readonly maxBytes: number;
}

export interface InboundResponse {
  readonly status: number;
  readonly contentType: string | null;
  readonly body: string;
}

export type SendRequest = (request: OutboundRequest) => Promise<InboundResponse>;

/** One session's sender: its requests, and the close that destroys every socket its transport opened. */
export interface RequestSender {
  readonly send: SendRequest;
  close(): void;
}

/** What builds the session's transport: the SDK's, unless a test hands another. */
export type TransportFactory = (options: TextTransportOptions) => TextTransport;

/**
 * The most requests one session has in flight at once: the query slots' bound (four queries at a time per session), so
 * a query never waits for a socket behind the tree's or the monitoring's reads beyond that.
 */
const MAX_SOCKETS = 4;

export interface SenderOptions {
  /** From `prometheusConnection`: the host and port validated, `https` exactly when `tls` is set. */
  readonly origin: HttpOrigin;
  readonly tls: TlsMaterial | null;
  /** Set once for every request of the session: the HTTP API reader's `connectionHeaders`. */
  readonly headers: Readonly<Record<string, string>>;
  /** The call's egress service (`ctx.socketEgress`); a call without one is refused before any transport. */
  readonly socketEgress: SocketEgress | undefined;
  /** The SSH tunnel's far end, when a tunnel carries the session, named in a certificate name refusal. */
  readonly tunnelFarEnd?: string;
}

/**
 * The session's sender. Building it opens nothing, but asks the egress service for the origin's host once, so a
 * refusal the service throws for a literal reaches the caller here, as the very object, before any socket.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service, or the transport refuses an option.
 */
export function createRequestSender(
  options: SenderOptions,
  createTransport: TransportFactory = createTextTransport,
): RequestSender {
  const egress = requireEgress(options.socketEgress);
  const transport = createTransport({
    origin: options.origin,
    tls: options.tls,
    maxSockets: MAX_SOCKETS,
    headers: options.headers,
    lookup: (host) => egress.lookup(host),
    refusesUpgrade: true,
    failures: prometheusFailures(options.tunnelFarEnd),
  });
  return {
    async send(request) {
      try {
        const answer = await transport.request({
          method: request.method,
          url: request.url.href,
          ...(request.form === undefined ? {} : { form: request.form }),
          signal: request.signal,
          maxResponseBytes: request.maxBytes,
        });
        return { status: answer.status, contentType: answer.contentType, body: answer.text };
      } catch (error) {
        if (error instanceof RequestFailure && error.reason === "too_large") {
          throw new RequestFailure("too_large", error.message, { limitBytes: request.maxBytes });
        }
        throw error;
      }
    },
    close() {
      transport.close();
    },
  };
}
