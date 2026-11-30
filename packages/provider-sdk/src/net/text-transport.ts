/**
 * The request a provider dials HTTP with: one connection's text transport, GET and POST to a URL on the connection's
 * origin, the answer decoded as UTF-8.
 *
 * - One Agent per connection, `keepAlive: true`, at most `maxSockets` sockets, an idle socket closed after
 *   IDLE_SOCKET_MS so a server's keep-alive timeout never closes one under a request, destroyed by close(). Never the
 *   global agent, which routes through a proxy variable (HTTP_PROXY under NODE_USE_ENV_PROXY=1 on Node, and under
 *   Bun), and never `globalThis.fetch`, so no proxy variable can carry a request or its credential.
 * - Every socket is opened through the lookup the caller's `lookup` source answers for the origin's host, set on the
 *   connection's own Agent, so every socket it pools was opened through that lookup and a pooled socket costs one
 *   lookup rather than one per request. A refusal the lookup calls back with is the request's error as raised.
 * - No redirect is followed: every 3xx is refused with `redirectSentence`, and its body is released unread.
 * - Every request asks for `accept-encoding: identity`, nothing is decompressed, and an answer with any other
 *   content-encoding is refused before its body is read, so the byte cap always counts the bytes parsed.
 * - The body is counted as it streams, and the socket is destroyed the moment it passes `maxResponseBytes`.
 * - A deadline or a cancel destroys the socket; the signal's reason tells the two apart.
 * - Nothing is retried: an answer that never arrived is reported as lost, and the request is never sent again.
 * - A 101 that announces an upgrade fails at once as a network failure, and the socket it switched is destroyed.
 * - No message carries a header, the key, a URL query string or a body: a failure names its kind, a runtime code, an
 *   origin or a number. A signer's own Error is the caller's text and is passed through as thrown.
 *
 * The constructor opens nothing; the first request opens the first socket.
 */
import { urlToHttpOptions } from "node:url";
import { endpointUrl, originHost } from "./endpoint";
import {
  encodingRefusal,
  failuresOf,
  isPositiveInteger,
  optedIn,
  retryAfterOf,
  type TransportFailures,
  tooLarge,
} from "./failures";
import {
  checkedSigner,
  lowerCased,
  perRequestHeaders,
  type RequestSigner,
  SIGNER_FAILED,
  signedHeaders,
} from "./headers";
import {
  admit,
  connectionOf,
  dispatch,
  INVALID_MAX_RESPONSE_BYTES,
  redirectRefusal,
  SWITCHED_PROTOCOLS,
  type TransportConnectionOptions,
  transportCore,
} from "./transport-core";

const FOREIGN_URL = "Invalid host: the request URL would not address the configured host, so it was not sent";
const BODY_AND_FORM = "Invalid request: give a body or form fields, not both";
const INVALID_TEXT_METHOD = "Invalid method: this transport sends GET and POST only";
const INVALID_JSON_CONTENT_TYPE =
  "Invalid jsonContentType: expected application/json, application/x-amz-json-1.0 or application/x-amz-json-1.1";
const JSON_CONTENT_TYPES: readonly unknown[] = Object.freeze([
  "application/json",
  "application/x-amz-json-1.0",
  "application/x-amz-json-1.1",
] satisfies JsonContentType[]);

export interface TextTransportOptions extends TransportConnectionOptions {
  /**
   * Off when absent: fail a 101 answer without Connection: upgrade and an Upgrade header as a network failure and
   * destroy its socket, rather than return it as an answer of status 101. A 101 that announces an upgrade fails that
   * way asked or not.
   */
  readonly refusesUpgrade?: boolean;
  /**
   * Off when absent: a deadline that fires while the request's socket is still connecting fails through
   * `failures.unreachable`, naming host, port and the wait, rather than as kind "timeout".
   */
  readonly reportsUnreachable?: boolean;
  /**
   * Absent: the request is sent unsigned. Checked when the transport is built, and called once per request just
   * before the write; the Host is then set explicitly, so the Host signed is the Host sent.
   */
  readonly signer?: RequestSigner;
  /** The content type a JSON `body` is sent under, application/json when absent; form fields keep their own type. */
  readonly jsonContentType?: JsonContentType;
}

/** The content types a text transport may send a JSON body under. */
export type JsonContentType = "application/json" | "application/x-amz-json-1.0" | "application/x-amz-json-1.1";

export interface TextRequest {
  readonly method: "GET" | "POST";
  /** From endpointUrl(); a URL whose origin is not the connection's is refused. */
  readonly url: string;
  /** UTF-8 JSON text, already serialised. */
  readonly body?: string;
  /**
   * Form fields, serialised by the transport with URLSearchParams and sent under
   * `content-type: application/x-www-form-urlencoded` with its byte length; a request with both `body` and `form` is
   * refused before any socket, never sent with one of them dropped.
   */
  readonly form?: Readonly<Record<string, string>>;
  /**
   * Headers of this request alone, each named in the transport's `requestHeaderNames` in the same spelling, each value
   * visible ASCII or space and at most 1024 bytes; anything else is refused before any socket. Never kept for the next.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** Carries the caller's cancel and the deadline. */
  readonly signal: AbortSignal;
  readonly maxResponseBytes: number;
}

export interface TextResponse {
  readonly status: number;
  readonly contentType: string | null;
  /** The Retry-After header as received, cut to 64 characters; null when absent. */
  readonly retryAfter: string | null;
  readonly text: string;
}

export interface TextTransport {
  request(request: TextRequest): Promise<TextResponse>;
  close(): void;
}

/** The text transport's JSON content type as checked when the transport is built: one of three, never repeated. */
function jsonContentTypeOf(failures: TransportFailures, value: unknown): JsonContentType {
  if (value === undefined) return "application/json";
  if (!JSON_CONTENT_TYPES.includes(value)) throw failures.refusal(INVALID_JSON_CONTENT_TYPE);
  return value as JsonContentType;
}

/** What a request sends: its text and the content type the transport sets for it. */
interface Payload {
  readonly text: string;
  readonly contentType: string;
}

/**
 * The request's payload: a form serialised here, a JSON body as given under the transport's JSON content type, or
 * undefined for neither.
 */
function payloadOf(request: TextRequest, jsonContentType: JsonContentType): Payload | undefined {
  if (request.form !== undefined) {
    return { text: new URLSearchParams(request.form).toString(), contentType: "application/x-www-form-urlencoded" };
  }
  return request.body === undefined ? undefined : { text: request.body, contentType: jsonContentType };
}

/**
 * The connection's headers, then the request's own, then the transport's, which no earlier one can replace. `host` is
 * set only for a signed request, so an unsigned one keeps the Host node:http writes and the order it writes it in.
 */
function requestHeaders(
  connection: Readonly<Record<string, string>>,
  perRequest: Readonly<Record<string, string>>,
  payload: Payload | undefined,
  host?: string,
): Record<string, string> {
  return {
    ...connection,
    ...perRequest,
    ...(host === undefined ? {} : { host }),
    "accept-encoding": "identity",
    ...(payload === undefined
      ? {}
      : {
          "content-type": payload.contentType,
          "content-length": String(Buffer.byteLength(payload.text, "utf8")),
        }),
  };
}

function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * One connection's text transport: GET and POST to a URL on the connection's origin, the answer decoded as UTF-8.
 * Any other method is refused before any socket.
 * The constructor opens nothing; the first request opens the first socket.
 */
export function createTextTransport(options: TextTransportOptions): TextTransport {
  const failures = failuresOf(options.failures);
  // Read once and checked before anything else, so a refused value builds nothing.
  const refusesUpgrade = optedIn(failures, options.refusesUpgrade, "refusesUpgrade");
  const reportsUnreachable = optedIn(failures, options.reportsUnreachable, "reportsUnreachable");
  const jsonContentType = jsonContentTypeOf(failures, options.jsonContentType);
  const {
    address: { origin: connectionOrigin, host },
    connectionHeaders,
    requestHeaderNames,
    coreSettings,
  } = connectionOf(
    options,
    (origin) => ({
      origin: new URL(endpointUrl(origin, "/", failures.refusal)).origin,
      host: originHost(origin, failures.refusal),
    }),
    { reportsUnreachable, headersOf: (headers) => lowerCased(failures, headers) },
  );
  // Checked against the connection's headers and the request's names, as the byte transport checks its own, and
  // before the core, so a refused signer builds no Agent.
  const signer =
    options.signer === undefined
      ? undefined
      : checkedSigner(failures, options.signer, connectionHeaders, requestHeaderNames);
  const core = transportCore(coreSettings);

  const exchange = (
    request: TextRequest,
    method: "GET" | "POST",
    target: URL,
    perRequest: Readonly<Record<string, string>>,
  ): Promise<TextResponse> =>
    core.queue<TextResponse>(request.signal, (pending) => {
      const { hostname, port, path } = urlToHttpOptions(target);
      const payload = payloadOf(request, jsonContentType);
      // A signed request's headers, built and signed here; an unsigned one's are built inside dispatch, as before.
      let signedRequestHeaders: Readonly<Record<string, string>> | undefined;
      if (signer !== undefined) {
        // Its own try, as on the byte transport: a throw that escaped here would leak this socket slot or end the
        // process, and failWith would turn a signer's Error into a network failure. fail() settles this request alone.
        try {
          // host is set explicitly, so node:http adds no second one and the Host signed is the Host sent.
          const headers = requestHeaders(connectionHeaders, perRequest, payload, host);
          const signed = signedHeaders(failures, signer, {
            method,
            host,
            path: target.pathname,
            query: target.search.slice(1),
            headers: Object.freeze({ ...headers }),
            body: payload?.text ?? "",
          });
          signedRequestHeaders = { ...headers, ...signed };
        } catch (error) {
          pending.fail(error instanceof Error ? error : new Error(SIGNER_FAILED));
          return;
        }
        // A signer that cancelled this request or closed the transport has settled it already: nothing is sent.
        if (pending.settled()) return;
      }
      dispatch(
        core,
        pending,
        () => ({
          options: {
            hostname,
            port,
            path,
            method,
            headers: signedRequestHeaders ?? requestHeaders(connectionHeaders, perRequest, payload),
          },
          body: payload?.text,
        }),
        (answer, status) => {
          if (refusesUpgrade && status === 101) {
            // A 101 without both Connection: upgrade and an Upgrade header, refused as the upgrade event refuses one;
            // fail() destroys its socket, so it never returns to the pool.
            pending.fail(failures.failure("network", SWITCHED_PROTOCOLS));
            return;
          }
          const redirect = redirectRefusal(answer, status, request.url);
          if (redirect !== null) {
            // Released unread: fail() destroys the answer, so no redirect is followed and no body is read.
            pending.fail(failures.failure("redirect", redirect));
            return;
          }
          const encoding = answer.headers["content-encoding"];
          if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
            // Refused before a byte of the body is read, so maxResponseBytes always counts the bytes that are parsed.
            pending.fail(encodingRefusal(failures, encoding));
            return;
          }
          const chunks: Buffer[] = [];
          let received = 0;
          answer.on("data", (chunk: Buffer) => {
            received += chunk.length;
            if (received > request.maxResponseBytes) {
              pending.fail(tooLarge(failures, request.maxResponseBytes));
              return;
            }
            chunks.push(chunk);
          });
          answer.on("end", () => {
            pending.ended();
            // An end after a failure, a cancel or close() decodes nothing: nothing would receive it.
            if (pending.settled()) return;
            pending.resolve({
              status,
              contentType: answer.headers["content-type"] ?? null,
              retryAfter: retryAfterOf(answer.headers["retry-after"]),
              text: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
    });

  return {
    async request(request) {
      admit(core, request.signal);
      // The type allows GET and POST only; read once and sent as read, so neither a cast nor a getter carries another.
      const { method } = request;
      if (method !== "GET" && method !== "POST") throw failures.refusal(INVALID_TEXT_METHOD);
      if (!isPositiveInteger(request.maxResponseBytes)) throw failures.refusal(INVALID_MAX_RESPONSE_BYTES);
      // Neither is dropped silently: a request naming both is refused before any socket.
      if (request.body !== undefined && request.form !== undefined) throw failures.refusal(BODY_AND_FORM);
      const perRequest = perRequestHeaders(failures, request.headers, requestHeaderNames);
      const target = parsedUrl(request.url);
      // A URL carrying userinfo would send it as an Authorization header, so it is refused like another origin.
      if (target === null || target.origin !== connectionOrigin || target.username !== "" || target.password !== "") {
        throw failures.refusal(FOREIGN_URL);
      }
      return exchange(request, method, target, perRequest);
    },
    close() {
      core.close();
    },
  };
}
