/**
 * The request that carries a statement over ClickHouse's HTTP interface: the only implementation of the
 * `ClickHouseTransport` seam (`transport.ts`).
 *
 * The statement goes as the text body of a POST to `/`, under `text/plain; charset=UTF-8`, the content type the
 * legacy provider's `fetch` wrote for a string body, so what the editor sends is what the server parses. The caller's
 * settings go in the query string first, then the four parameters the reader needs (`RESPONSE_PARAMETERS` in
 * `results.ts`), which no setting can change, then the database and the query id. The answer carries the four response
 * headers the reader reads (`RESPONSE_HEADERS`) and no other, and is read by `readResponse`. This module names no
 * header, parameter or envelope field of its own: that vocabulary is `results.ts`'s alone.
 *
 * It dials through the SDK's text transport (`@libredb/provider-sdk/net`), the request Studio's own HTTP providers
 * dial with: one Agent per session, every socket resolved through the lookup the open's egress service answers, no
 * redirect followed, no proxy variable read, the answer counted as it streams and refused past its bound, and the TLS
 * verification stated rather than defaulted. A credential goes as HTTP Basic only for a named user: measured, an empty
 * Basic user name fails with code 516, while no header at all resolves to the `default` user.
 */
import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  networkFailureKind,
  type TextTransport,
  type TextResponseWithHeaders,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { ClickHouseConfigError } from "./errors";
import { RESPONSE_HEADERS, RESPONSE_PARAMETERS, type ResponseHeaderName, readResponse } from "./results";
import {
  ClickHouseBodyLimitError,
  ClickHouseDeadlineError,
  type ClickHouseEndpoint,
  type ClickHouseQueryOptions,
  type ClickHouseQueryResult,
  type ClickHouseTransport,
  ClickHouseTransportError,
  type OpenClickHouseTransport,
} from "./transport";

/**
 * The most bytes an answer may carry when its caller states no bound of its own: 256 MiB. The SDK's request names a
 * bound on every request and counts the body as it streams, so an answer past this one is refused rather than held
 * whole. Half of the longest string the runtimes decode one body into (V8's 2^29 - 24 UTF-16 code units, Node 24 and
 * Bun alike), so a body under the bound always decodes; the legacy provider's `fetch` read a body whole and failed on
 * one past that length with the runtime's own error.
 */
const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The most requests one session has in flight at once, each on a socket of its own; a further request waits for one.
 * The editor's, the tree's and the monitoring's calls of one connection share a session, and the overview panel reads
 * five sources at once, so eight leaves room for each without opening a socket per click.
 */
const MAX_SOCKETS = 8;

/** The content type the statement is sent under: the legacy `fetch`'s own for a string body. */
const STATEMENT_CONTENT_TYPE = "text/plain; charset=UTF-8";

/** The prefix of every failure of a request that got no answer, as the legacy provider worded it. */
function failed(message: string): string {
  return `ClickHouse request failed: ${message}`;
}

/** Node's code, which Bun's TLS layer raises too, for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

function ownCode(value: unknown): unknown {
  return typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
}

/** Whether what the runtime raised, or the error it wraps, is a certificate that does not name the host checked. */
function isCertificateNameMismatch(cause: unknown): boolean {
  const wrapped = typeof cause === "object" && cause !== null ? (cause as { cause?: unknown }).cause : undefined;
  return ownCode(cause) === CERTIFICATE_NAME_MISMATCH || ownCode(wrapped) === CERTIFICATE_NAME_MISMATCH;
}

/**
 * The refusal of a certificate that does not name the SSH tunnel's far end, worded as the legacy provider worded it
 * (its `TunnelCertificateNameError`): the socket dialled the tunnel's local forward, which is gone once the call ends,
 * so a sentence naming the address dialled would point at the wrong host. This one names the host the certificate was
 * checked against, and only it, since the runtime's own reason lists the names the certificate carries, which come
 * from the server.
 */
function tunnelCertificateSentence(farEnd: string): string {
  return `the server's certificate does not name ${farEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`;
}

/**
 * The SDK request's failures, built as the seam's own errors (the SDK's `TransportFailures`), so every throw out of the
 * seam is a `ClickHouseTransportError` but a refused configuration:
 *
 * - a refused option or request is a `ClickHouseConfigError`, raised before any socket;
 * - a deadline is a `ClickHouseDeadlineError`, which Studio reads as a timeout;
 * - an answer, or a named header's value, past its bound is a `ClickHouseBodyLimitError`, refused unread;
 * - a refused redirect is the SDK's sentence alone, naming the status and the target's origin, as a connection failure;
 * - a deadline while the socket was still connecting names the address, as a connection that never opened;
 * - through an SSH tunnel, a certificate that does not name the far end (`tunnelFarEnd`) is worded by
 *   `tunnelCertificateSentence`, naming that far end, as a TLS failure;
 * - any other TLS or network failure is worded by `describeFetchFailure` over what the runtime raised, as the legacy
 *   provider's `fetch` failures were, and carries the runtime's failure kind where it named one; a body the server cut
 *   short, a cancel and a refused encoding carry the SDK's sentence and no kind.
 */
function clickhouseFailures(originUrl: string, tunnelFarEnd: string | undefined): TransportFailures {
  return {
    refusal: (message) => new ClickHouseConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      if (kind === "timeout") return new ClickHouseDeadlineError(failed(message));
      if (kind === "too-large") return new ClickHouseBodyLimitError(failed(message));
      if (kind === "redirect") return new ClickHouseTransportError(message, 0, undefined, "redirect");
      if (kind === "tls" && tunnelFarEnd !== undefined && isCertificateNameMismatch(detail?.cause)) {
        return new ClickHouseTransportError(failed(tunnelCertificateSentence(tunnelFarEnd)), 0, undefined, "tls");
      }
      if ((kind === "tls" || kind === "network") && detail?.cause !== undefined && detail.truncated !== true) {
        const failure = kind === "tls" ? "tls" : networkFailureKind(detail.cause);
        return new ClickHouseTransportError(
          failed(describeFetchFailure(detail.cause, originUrl)),
          0,
          undefined,
          failure,
        );
      }
      return new ClickHouseTransportError(failed(message), 0);
    },
    unreachable: (endpoint, waitedMs) =>
      new ClickHouseTransportError(
        failed(`${endpoint} could not be reached within ${waitedMs}ms`),
        0,
        undefined,
        "timed-out",
      ),
  };
}

/** The `Authorization` header of a named user, or undefined for a connection that names none. */
function authorizationFor(user: string | undefined, password: string | undefined): string | undefined {
  if (!user) return undefined;
  return `Basic ${Buffer.from(`${user}:${password ?? ""}`, "utf8").toString("base64")}`;
}

class ClickHouseHttpTransport implements ClickHouseTransport {
  private readonly origin: HttpOrigin;
  private readonly database: string | undefined;
  private readonly http: TextTransport<TextResponseWithHeaders<ResponseHeaderName>>;

  /**
   * Builds the session's request: the origin validated, and on HTTPS the server's certificate verified against the
   * runtime's trust store and checked against `endpoint.identity`, the connection's host or the SSH tunnel's far end,
   * never the local forward the socket dials. That is what the legacy provider's `fetch` did on every TLS mode but
   * `disable`, so the package is never weaker. The constructor opens nothing; the lookup source is asked once, here.
   */
  constructor(endpoint: ClickHouseEndpoint, lookup: LookupSource) {
    const refusal = (message: string) => new ClickHouseConfigError(message);
    this.origin = httpOrigin(endpoint.secure ? "https" : "http", endpoint.host, endpoint.port, refusal);
    this.database = endpoint.database;
    const authorization = authorizationFor(endpoint.user, endpoint.password);
    this.http = createTextTransport({
      origin: this.origin,
      tls: endpoint.secure ? { rejectUnauthorized: true, identity: endpoint.identity } : null,
      maxSockets: MAX_SOCKETS,
      headers: authorization === undefined ? {} : { authorization },
      lookup,
      reportsUnreachable: true,
      responseHeaderNames: RESPONSE_HEADERS,
      failures: clickhouseFailures(
        endpointUrl(this.origin, "/", refusal),
        endpoint.tunnelled ? endpoint.identity : undefined,
      ),
    });
  }

  public async query(sql: string, opts: ClickHouseQueryOptions): Promise<ClickHouseQueryResult> {
    const response = await this.http.request({
      method: "POST",
      url: endpointUrl(this.origin, "/", (message) => new ClickHouseConfigError(message), this.parameters(opts)),
      textBody: { contentType: STATEMENT_CONTENT_TYPE, text: sql },
      signal: opts.signal,
      maxResponseBytes: opts.maxBodyBytes ?? ANSWER_MAX_BYTES,
    });
    return readResponse({
      status: response.status,
      header: (name) => response.headers[name] ?? undefined,
      text: response.text,
    });
  }

  /** Destroys the session's sockets: each statement is its own request, so no server-side session is held. */
  public close(): void {
    this.http.close();
  }

  /**
   * The query string: the caller's settings first, so none of them can reach the parameters after them, then the four
   * the reader needs, then the database (the statement's own, or the connection's where it names one) and the query id.
   */
  private parameters(opts: ClickHouseQueryOptions): URLSearchParams {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(opts.settings ?? {})) params.set(name, String(value));
    for (const [name, value] of Object.entries(RESPONSE_PARAMETERS)) params.set(name, value);
    const database = opts.database ?? this.database;
    if (database) params.set("database", database);
    if (opts.queryId !== undefined) params.set("query_id", opts.queryId);
    return params;
  }
}

/**
 * The transport of one session over ClickHouse's HTTP interface, every socket dialled through the lookup `lookup`
 * answers: the factory the record's open is handed.
 *
 * @throws {ClickHouseConfigError} For a host or port that is not one, before anything is built or sent.
 */
export const openHttpTransport: OpenClickHouseTransport = (endpoint, lookup) =>
  new ClickHouseHttpTransport(endpoint, lookup);
