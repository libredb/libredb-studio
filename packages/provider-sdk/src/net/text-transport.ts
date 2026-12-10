/**
 * The request a provider dials HTTP with: one connection's text transport, GET, POST and DELETE to a URL on the
 * connection's origin, the answer decoded as UTF-8.
 *
 * - A request carries a JSON body under the transport's JSON content type, form fields, or a text body under the
 *   `text/*` content type the caller states, each sent with its byte length; a request with two of them is refused
 *   before any socket, never sent with one dropped.
 * - A transport built with `responseHeaderNames` answers those response headers and no other, each value visible ASCII
 *   or space of at most 8192 bytes; any other value refuses the response unread, never cut. A transport built without
 *   them answers the status, the content type, Retry-After and the text only.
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
  answeredHeaders,
  checkedSigner,
  isTextContentType,
  lowerCased,
  perRequestHeaders,
  type RequestSigner,
  responseHeaderNamesOf,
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
const TWO_BODIES = "Invalid request: give a text body, a JSON body or form fields, not two";
const INVALID_TEXT_BODY =
  "Invalid text body: expected a string text and a content type text/<subtype> of visible ASCII and space, at most 1024 bytes";
const INVALID_TEXT_METHOD = "Invalid method: this transport sends GET, POST and DELETE only";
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
  readonly method: "GET" | "POST" | "DELETE";
  /** From endpointUrl(); a URL whose origin is not the connection's is refused. */
  readonly url: string;
  /** UTF-8 JSON text, already serialised. */
  readonly body?: string;
  /**
   * A text sent as written, UTF-8, under the content type stated with it, with its byte length; checked before any
   * socket. A request with a text body and a JSON body or form fields is refused, never sent with one dropped.
   */
  readonly textBody?: TextBody;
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

/** A text request body and the content type it is sent under. */
export interface TextBody {
  /**
   * `text/` and a token subtype, then optionally `;` and parameters, every character visible ASCII or space, at most
   * 1024 bytes; the type word is lower-case `text` as written. Anything else is refused by its rule, never by its value.
   */
  readonly contentType: string;
  readonly text: string;
}

export interface TextResponse {
  readonly status: number;
  readonly contentType: string | null;
  /** The Retry-After header as received, cut to 64 characters; null when absent. */
  readonly retryAfter: string | null;
  readonly text: string;
}

/** The answer of a transport built with `responseHeaderNames`: the four members, and the headers it named. */
export interface TextResponseWithHeaders<Name extends string = string> extends TextResponse {
  /**
   * Every named header, lower-case: null when the answer did not carry it, "" when it carried an empty value, and a
   * repeated one its values joined with ", " in the order received. A frozen record; an unnamed header is never a key.
   */
  readonly headers: Readonly<Record<Name, string | null>>;
}

export interface TextTransport<Response extends TextResponse = TextResponse> {
  request(request: TextRequest): Promise<Response>;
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
 * A request's text body as checked before any socket, read once: undefined when absent, else a copy of its content type
 * and text, so a getter cannot send another than was checked.
 */
function textBodyOf(failures: TransportFailures, value: unknown): Payload | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) throw failures.refusal(INVALID_TEXT_BODY);
  const { contentType, text } = value as { contentType: unknown; text: unknown };
  if (!isTextContentType(contentType) || typeof text !== "string") throw failures.refusal(INVALID_TEXT_BODY);
  return { text, contentType };
}

/**
 * The request's payload: a text body as checked, a form serialised here, a JSON body as given under the transport's
 * JSON content type, or undefined for none.
 */
function payloadOf(
  request: TextRequest,
  jsonContentType: JsonContentType,
  textBody: Payload | undefined,
): Payload | undefined {
  if (textBody !== undefined) return textBody;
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
 * One connection's text transport that answers the response headers `responseHeaderNames` lists: at most eight
 * lower-case tokens, none the transport reads or sets and none that carries a credential or a cookie, checked when it
 * is built and read once, so a list changed afterwards changes nothing. Every answer then carries `headers`.
 */
export function createTextTransport<const Name extends string>(
  options: TextTransportOptions & { readonly responseHeaderNames: readonly Name[] },
): TextTransport<TextResponseWithHeaders<Name>>;
/**
 * One connection's text transport: GET, POST and DELETE to a URL on the connection's origin, the answer decoded as
 * UTF-8.
 * Any other method is refused before any socket.
 * The constructor opens nothing; the first request opens the first socket.
 * Options typed as TextTransportOptions take this signature even when they hold `responseHeaderNames` at run time; the
 * answer then carries `headers` its type does not show, so a caller that reads headers names them in the call.
 */
export function createTextTransport(options: TextTransportOptions): TextTransport;
export function createTextTransport(
  options: TextTransportOptions & { readonly responseHeaderNames?: readonly string[] },
): TextTransport<TextResponse | TextResponseWithHeaders> {
  const failures = failuresOf(options.failures);
  // Read once and checked before anything else, so a refused value builds nothing.
  const refusesUpgrade = optedIn(failures, options.refusesUpgrade, "refusesUpgrade");
  const reportsUnreachable = optedIn(failures, options.reportsUnreachable, "reportsUnreachable");
  const jsonContentType = jsonContentTypeOf(failures, options.jsonContentType);
  // Before the lookup source is asked and before any Agent, as the byte transport checks its header selection first.
  const responseHeaderNames = responseHeaderNamesOf(failures, options.responseHeaderNames);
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
    method: "GET" | "POST" | "DELETE",
    target: URL,
    perRequest: Readonly<Record<string, string>>,
    textBody: Payload | undefined,
  ): Promise<TextResponse | TextResponseWithHeaders> =>
    core.queue<TextResponse | TextResponseWithHeaders>(request.signal, (pending) => {
      const { hostname, port, path } = urlToHttpOptions(target);
      const payload = payloadOf(request, jsonContentType, textBody);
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
          // Read before a byte of the body, so a refused value leaves the body unread; never read when none is named.
          const headers =
            responseHeaderNames === undefined
              ? undefined
              : answeredHeaders(failures, answer.rawHeaders, responseHeaderNames);
          if (headers instanceof Error) {
            pending.fail(headers);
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
              ...(headers === undefined ? {} : { headers }),
            });
          });
        },
      );
    });

  return {
    async request(request) {
      admit(core, request.signal);
      // The type allows GET, POST and DELETE only; read once and sent as read, so neither a cast nor a getter carries
      // another.
      const { method } = request;
      if (method !== "GET" && method !== "POST" && method !== "DELETE") throw failures.refusal(INVALID_TEXT_METHOD);
      if (!isPositiveInteger(request.maxResponseBytes)) throw failures.refusal(INVALID_MAX_RESPONSE_BYTES);
      // Neither is dropped silently: a request naming both is refused before any socket.
      if (request.body !== undefined && request.form !== undefined) throw failures.refusal(BODY_AND_FORM);
      // Read once, so the body checked is the body sent.
      const givenTextBody: unknown = request.textBody;
      if (givenTextBody !== undefined && (request.body !== undefined || request.form !== undefined)) {
        throw failures.refusal(TWO_BODIES);
      }
      const textBody = textBodyOf(failures, givenTextBody);
      const perRequest = perRequestHeaders(failures, request.headers, requestHeaderNames);
      const target = parsedUrl(request.url);
      // A URL carrying userinfo would send it as an Authorization header, so it is refused like another origin.
      if (target === null || target.origin !== connectionOrigin || target.username !== "" || target.password !== "") {
        throw failures.refusal(FOREIGN_URL);
      }
      return exchange(request, method, target, perRequest, textBody);
    },
    close() {
      core.close();
    },
  };
}
