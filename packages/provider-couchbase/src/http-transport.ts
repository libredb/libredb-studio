/**
 * Couchbase HTTP transport (issue #262, decisions 1, 3 and 5)
 *
 * The only implementation of the CouchbaseTransport seam. It speaks the two
 * documented REST surfaces - the Query Service (`/query/service`) and the
 * management API (`/pools/default...`) - so the provider needs no native
 * dependency of any kind. This file is the ONLY place that may mention the wire
 * envelope; a guard test fails the build if those identifiers leak out of it.
 *
 * Every request goes over the SDK's text transport (`@libredb/provider-sdk/net`), one per origin: the management
 * origin and the query origin the cluster advertises, each built on first use and shared by the editor's requests and
 * the agent's. Each is an Agent of its own whose every socket is dialled through the lookup the caller's `lookup`
 * source answers (the open passes its call's socket egress service), so the address a node name resolves to, and every
 * host the cluster advertises, is checked by Studio's egress rule before a socket is handed it, and a refusal of that
 * rule is the request's error as raised. No redirect is followed, no proxy variable is read, nothing is decompressed,
 * and an answer is counted as it streams and refused past its byte bound: `COUCHBASE_RESPONSE_CAP_BYTES` on the
 * editor's requests, the caller's own on the agent's. Every request carries the caller's signal, which carries the
 * call's deadline and any cancel and ends the wait the moment it fires; the server stops a statement at its own
 * `timeout`, and the signal ends the wait, not the work.
 *
 * TLS is stated from the connection's SSL / TLS mode, never defaulted: `disable` is plain http, `require` encrypts
 * without checking the certificate (a self-hosted node ships a self-signed one), and every verifying mode checks the
 * chain against the pasted authority or the runtime's trust store and the certificate against the host each origin
 * dials. An explicit `rejectUnauthorized` on the panel wins over the mode.
 */

import { promises as dns, type SrvRecord } from "node:dns";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TextTransport,
  type TextTransportOptions,
  type TlsMaterial,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { CouchbaseConfigError } from "./errors";
import { quoteIdentifier } from "./keyspace";
import {
  type AgentQueryOpts,
  type AgentRequestOpts,
  CouchbaseError,
  type CouchbaseQueryResult,
  type CouchbaseRow,
  type CouchbaseScanConsistency,
  type CouchbaseTransport,
  type CouchbaseWarning,
  type QueryOpts,
  type RequestOpts,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_HOST = "localhost";
const DEFAULT_MANAGEMENT_PORT = 8091;
const DEFAULT_MANAGEMENT_TLS_PORT = 18091;
const DEFAULT_QUERY_PORT = 8093;
const DEFAULT_QUERY_TLS_PORT = 18093;
const QUERY_PATH = "/query/service";
const NODE_SERVICES_PATH = "/pools/default/nodeServices";
const WHOAMI_PATH = "/whoami";

/**
 * The most bytes one answer outside the agent path may hold: 16 MiB, the cap the Qdrant, InfluxDB and Databend
 * transports put on one answer. Past it the answer is refused by name and its socket closed, so no more of it is read,
 * and every answer that is decoded is far below the longest string the runtime can build.
 */
export const COUCHBASE_RESPONSE_CAP_BYTES = 16 * 1024 * 1024;

/**
 * The most requests one origin has in flight at once, each on a socket of its own; a further request waits for one.
 * The editor's, the tree's, the monitoring's and the agent's calls of one connection share an origin's transport, and
 * the overview panel reads several management sources at once, so eight leaves room for each.
 */
const MAX_SOCKETS = 8;

/** Capella endpoints are SRV records under this prefix. */
const SRV_PREFIX = "_couchbases._tcp.";

/** Server-side statement timeout when a caller does not set one. */
const DEFAULT_QUERY_TIMEOUT_MS = 30000;

/** Read-your-writes by default - see CouchbaseScanConsistency for why. */
const DEFAULT_SCAN_CONSISTENCY: CouchbaseScanConsistency = "request_plus";

const GENERIC_STATEMENT_FAILURE = "Couchbase rejected the statement";

/** The prefix of every failure of a request that got no answer. */
const REQUEST_FAILED = "Couchbase request failed";

/**
 * SQL++ codes worth retrying: request timeout, bulk KV fetch failure and the
 * CAS mismatch a concurrent mutation produces. Everything else (syntax, missing
 * index, missing privilege) needs a user fix, not another attempt.
 */
const RETRIABLE_CODES = new Set([1080, 12008, 12009]);

/**
 * The transport failures worth another attempt: the connection never opened or went away before the answer was
 * complete. A deadline, a cancel, an answer past its bound, a redirect or a refused encoding draws the same outcome
 * again, so none of them is.
 */
const RETRIABLE_FAILURES: ReadonlySet<TransportFailureKind> = new Set(["network", "tls", "unreachable"]);

const HTTP_MESSAGES: Record<number, string> = {
  401: "Couchbase rejected the credentials (HTTP 401): check the username and password",
  403: "Couchbase denied the request (HTTP 403): the user lacks permission for this operation",
  503: "The Couchbase query service is unavailable (HTTP 503): the node may still be warming up",
};

/** Duration units the cluster emits, expressed in milliseconds. */
const DURATION_UNITS_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3, // micro sign
  μs: 1e-3, // greek small letter mu
  ms: 1,
  s: 1000,
  m: 60000,
  h: 3600000,
};

const DURATION_PATTERN = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/g;

// ============================================================================
// Transport-level types
// ============================================================================

/** What the transport dials: the connection's fields as the open resolved them, and its SSL / TLS settings. */
export interface CouchbaseEndpoint {
  /** The management host; `localhost` when absent. */
  readonly host?: string;
  /** The management port; when absent the default for the scheme, after an SRV lookup of the host. */
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  /** The bucket every statement's query context pins, or absent when the connection pins none. */
  readonly bucket?: string;
  /** The open's SSL / TLS settings (`ctx.tls`); absent or `disable` for plain http. */
  readonly tls?: TlsSettings;
}

interface JsonResponse {
  httpCode: number;
  payload: unknown;
}

export type SrvResolver = (hostname: string) => Promise<SrvRecord[]>;

/** Builds one origin's text transport: the SDK's `createTextTransport`, or a test's recording stand-in. */
export type TextTransportFactory = (options: TextTransportOptions) => TextTransport;

/**
 * Injection points. Both default to the real implementation; tests replace them
 * rather than reaching for `mock.module()`, which is process-wide in bun.
 *
 * `resolveSrv` resolves a Capella endpoint's SRV name (node:dns's `resolveSrv` by default). It asks the system's
 * resolver for a record and dials nothing toward the cluster: the host it answers is dialled like any other, through
 * the egress lookup, which checks the address that host resolves to.
 */
export interface CouchbaseHttpTransportDeps {
  resolveSrv?: SrvResolver;
  createTextTransport?: TextTransportFactory;
}

interface NodeServicesEntry {
  hostname?: string;
  services?: Record<string, number | undefined>;
  alternateAddresses?: { external?: { hostname?: string; ports?: Record<string, number | undefined> } };
}

interface NodeServicesPayload {
  nodesExt?: NodeServicesEntry[];
}

// ============================================================================
// Pure helpers
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The body as JSON, or null when it is not JSON at all.
 *
 * `quoteUnsafeIntegers` runs first because a document's number reaches this
 * process as the UNQUOTED literal it was stored as: measured on 8.0.2 CE, a
 * document holding 9007199254740993 came back from a plain JSON.parse as
 * 9007199254740992, in the grid and in every export, with no error. Quoted, it
 * arrives as its exact digits, the way Druid's transport hands one over. Every
 * other body passes through untouched, since the counts and sizes this provider
 * reads from the REST API all sit far inside the safe range.
 */
function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(quoteUnsafeIntegers(text)) as unknown;
  } catch {
    return null;
  }
}

function readMessage(record: Record<string, unknown>, fallback: string): string {
  if (typeof record.msg === "string") return record.msg;
  if (typeof record.message === "string") return record.message;
  return fallback;
}

/**
 * Parse a Go-style duration ("1.234ms", "1.5s", "2m30s") into milliseconds.
 * Anything unparsable counts as zero rather than NaN.
 */
function parseDurationMs(value: unknown): number {
  if (typeof value !== "string") return 0;
  let total = 0;
  for (const match of value.matchAll(DURATION_PATTERN)) {
    total += Number.parseFloat(match[1]) * DURATION_UNITS_MS[match[2]];
  }
  return total;
}

/**
 * Column names for a statement, or null when the source cannot tell.
 * `SELECT *` advertises a single wildcard, so the caller derives columns from
 * the rows instead of trusting it.
 */
function fieldNamesFromSignature(value: unknown): string[] | null {
  const record = asRecord(value);
  if (!record) return null;
  const keys = Object.keys(record);
  // A wildcard key means the signature does not describe the actual row shape:
  // `SELECT *` signs as { "*": "*" }, and `SELECT META(u).id AS __id, u.*` signs
  // as { id: "json", "*": "*" }. Returning those keys would name a literal "*"
  // column and hide every field the wildcard expanded to, so the caller derives
  // the field list from the rows instead.
  if (keys.includes("*")) return null;
  return keys;
}

function toWarnings(value: unknown): CouchbaseWarning[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const record = asRecord(entry) ?? {};
    return {
      message: readMessage(record, ""),
      // Left out entirely when the entry reported none, rather than defaulted:
      // the code is shown to the user now (#273) and 0 is a code the cluster can
      // genuinely send.
      ...(typeof record.code === "number" ? { code: record.code } : {}),
    };
  });
}

function toQueryResult(payload: unknown): CouchbaseQueryResult {
  const record = asRecord(payload) ?? {};
  const metrics = asRecord(record.metrics) ?? {};
  const duration = typeof metrics.executionTime === "string" ? metrics.executionTime : metrics.elapsedTime;

  return {
    rows: Array.isArray(record.results) ? (record.results as CouchbaseRow[]) : [],
    fieldNames: fieldNamesFromSignature(record.signature),
    executionTimeMs: parseDurationMs(duration),
    mutationCount: typeof metrics.mutationCount === "number" ? metrics.mutationCount : 0,
    warnings: toWarnings(record.warnings),
  };
}

/**
 * A failed statement can arrive inside a 200 response, so the payload is
 * inspected BEFORE the HTTP code (decision 5). Skipping this reports a syntax
 * error as "0 rows".
 */
function payloadError(payload: unknown): CouchbaseError | null {
  const record = asRecord(payload);
  if (!record) return null;

  const errors = Array.isArray(record.errors) ? record.errors : [];
  const first = asRecord(errors[0]);
  if (first) {
    const code = typeof first.code === "number" ? first.code : 0;
    return new CouchbaseError(readMessage(first, GENERIC_STATEMENT_FAILURE), code, RETRIABLE_CODES.has(code));
  }

  if (record.status === "errors") return new CouchbaseError(GENERIC_STATEMENT_FAILURE, 0, false);
  return null;
}

function httpError(httpCode: number): CouchbaseError {
  return new CouchbaseError(
    HTTP_MESSAGES[httpCode] ?? `Couchbase request failed with HTTP ${httpCode}`,
    httpCode,
    httpCode >= 500,
  );
}

function throwIfFailed(response: JsonResponse): void {
  const failure = payloadError(response.payload);
  if (failure) throw failure;
  if (response.httpCode >= 200 && response.httpCode < 300) return;
  throw httpError(response.httpCode);
}

/** The refusal every origin, URL and transport option of this module is built with. */
const refusal = (message: string): Error => new CouchbaseConfigError(message);

/**
 * The SDK request's failures, built as the seam's own `CouchbaseError` carrying the SDK's failure kind (`failure`), so
 * the provider tells a deadline, a cancel and an answer past its bound apart from a connection fault without reading a
 * sentence:
 *
 * - a refused option or request is a `CouchbaseConfigError`, raised before any socket;
 * - a redirect is the SDK's sentence alone, naming the status and the target's origin;
 * - a TLS or network failure read from what the runtime raised is worded by `describeFetchFailure` over that error, as
 *   the legacy provider's `fetch` failures were;
 * - a deadline while the socket was still connecting names the endpoint and the wait;
 * - any other failure (a deadline, a cancel, an answer past its bound, an answer the server cut short, a 101 that
 *   switched protocols) carries the SDK's sentence after the prefix.
 *
 * Only a connection fault is retriable (`RETRIABLE_FAILURES`). The code is 0: no cluster code exists for a request
 * that got no answer.
 */
function couchbaseFailures(originUrl: string): TransportFailures {
  const failed = (kind: TransportFailureKind, sentence: string) =>
    new CouchbaseError(`${REQUEST_FAILED}: ${sentence}`, 0, RETRIABLE_FAILURES.has(kind), kind);
  return {
    refusal,
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      if (kind === "redirect") return new CouchbaseError(message, 0, false, kind);
      if ((kind === "tls" || kind === "network") && detail?.cause !== undefined && detail.truncated !== true) {
        return failed(kind, describeFetchFailure(detail.cause, originUrl));
      }
      return failed(kind, message);
    },
    unreachable: (endpoint, waitedMs) => failed("unreachable", `${endpoint} could not be reached within ${waitedMs}ms`),
  };
}

/**
 * The verification the SSL / TLS mode states, or null for plain http: `require` encrypts without checking - a
 * self-hosted node ships a self-signed certificate - while every other mode verifies, `verify-system` against the
 * runtime's own trust store, which is what a Capella endpoint needs and all it needs (D26). An explicit flag always
 * wins. The identity is added per origin (`tlsFor`).
 */
function statedTls(tls: TlsSettings | undefined): Omit<TlsMaterial, "identity"> | null {
  if (tls === undefined || tls.mode === "disable") return null;
  return {
    rejectUnauthorized: tls.rejectUnauthorized ?? tls.mode !== "require",
    ...(tls.caCert === undefined ? {} : { ca: Buffer.from(tls.caCert) }),
    ...(tls.clientCert === undefined ? {} : { cert: Buffer.from(tls.clientCert) }),
    ...(tls.clientKey === undefined ? {} : { key: Buffer.from(tls.clientKey) }),
  };
}

// ============================================================================
// Transport
// ============================================================================

export class CouchbaseHttpTransport implements CouchbaseTransport {
  public readonly kind = "http" as const;

  private readonly host: string;
  private readonly explicitPort: number | undefined;
  private readonly managementPort: number;
  private readonly scheme: "http" | "https";
  private readonly tls: Omit<TlsMaterial, "identity"> | null;
  private readonly authorization: string;
  private readonly lookup: LookupSource;
  private readonly resolveSrv: SrvResolver;
  private readonly createTextTransport: TextTransportFactory;
  /** `default:<bucket>`, or undefined when the connection pins no bucket. */
  private readonly queryContext: string | undefined;

  // The in-flight promise is cached, not just its value: concurrent requests on a
  // fresh transport would otherwise each run their own lookup round-trip.
  private hostLookup: Promise<string> | null = null;
  private queryOriginLookup: Promise<HttpOrigin> | null = null;
  /** One text transport per origin, built on first use; all closed and forgotten by close(). */
  private readonly transports = new Map<string, TextTransport>();

  /**
   * `lookup` is the source of the lookup every socket dials through: the open passes its call's socket egress service,
   * `(host) => ctx.socketEgress.lookup(host)`. `deps` is a test's seam. The constructor opens nothing.
   *
   * @throws {CouchbaseConfigError} For a host or port that is not one, before anything is built or sent.
   */
  constructor(endpoint: CouchbaseEndpoint, lookup: LookupSource, deps: CouchbaseHttpTransportDeps = {}) {
    this.host = endpoint.host ?? DEFAULT_HOST;
    this.explicitPort = endpoint.port;
    this.tls = statedTls(endpoint.tls);
    this.scheme = this.tls ? "https" : "http";
    this.managementPort = endpoint.port ?? (this.tls ? DEFAULT_MANAGEMENT_TLS_PORT : DEFAULT_MANAGEMENT_PORT);
    // Validated now so a bad host or port is refused before any lookup or request.
    // Every URL is built through the same check again, because the host that is
    // finally used may come from an SRV record or from the cluster itself.
    httpOrigin(this.scheme, this.host, this.managementPort, refusal);
    this.authorization = `Basic ${Buffer.from(`${endpoint.user ?? ""}:${endpoint.password ?? ""}`).toString("base64")}`;
    this.lookup = lookup;
    this.resolveSrv = deps.resolveSrv ?? dns.resolveSrv.bind(dns);
    this.createTextTransport = deps.createTextTransport ?? createTextTransport;
    this.queryContext = endpoint.bucket ? `default:${quoteIdentifier(endpoint.bucket)}` : undefined;
  }

  public async query(stmt: string, o: QueryOpts): Promise<CouchbaseQueryResult> {
    const origin = await this.getQueryOrigin(o.signal, COUCHBASE_RESPONSE_CAP_BYTES);

    const body: Record<string, unknown> = {
      statement: stmt,
      timeout: `${o.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS}ms`,
      metrics: true,
      scan_consistency: o.scanConsistency ?? DEFAULT_SCAN_CONSISTENCY,
    };
    // The bucket is pinned by the connection, so the schema explorer shows a
    // collection as `scope.collection`. SQL++ reads a bare two-part name as
    // bucket.collection, which would send `inventory.hotel` looking for a BUCKET
    // named inventory. Pinning the query context to the connection's bucket makes
    // the displayed name directly runnable, and leaves fully qualified three-part
    // paths resolving exactly as before.
    if (this.queryContext) body.query_context = this.queryContext;
    if (o.args && o.args.length > 0) body.args = o.args;
    if (o.readonly !== undefined) body.readonly = o.readonly;
    if (o.profile !== undefined) body.profile = o.profile;

    const response = await this.send(origin, "POST", QUERY_PATH, o.signal, COUCHBASE_RESPONSE_CAP_BYTES, body);
    throwIfFailed(response);
    return toQueryResult(response.payload);
  }

  public async manage<T>(path: string, o: RequestOpts): Promise<T> {
    return (await this.read(path, o.signal, COUCHBASE_RESPONSE_CAP_BYTES)) as T;
  }

  public async agentQuery(stmt: string, o: AgentQueryOpts): Promise<CouchbaseQueryResult> {
    const origin = await this.getQueryOrigin(o.signal, o.maxResponseBytes);
    // Every field the statement runs with, in this order and nothing else: no args, no transaction id, no prepared
    // name, so nothing one request sets reaches the next.
    const body: Record<string, unknown> = {
      statement: stmt,
      timeout: `${o.timeoutMs}ms`,
      readonly: o.readonly,
      scan_consistency: DEFAULT_SCAN_CONSISTENCY,
    };
    if (this.queryContext) body.query_context = this.queryContext;
    const response = await this.send(origin, "POST", QUERY_PATH, o.signal, o.maxResponseBytes, body);
    throwIfFailed(response);
    return toQueryResult(response.payload);
  }

  public async whoami(o: AgentRequestOpts): Promise<unknown> {
    return this.read(WHOAMI_PATH, o.signal, o.maxResponseBytes);
  }

  public async close(): Promise<void> {
    this.hostLookup = null;
    this.queryOriginLookup = null;
    for (const transport of this.transports.values()) transport.close();
    this.transports.clear();
  }

  // --------------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------------

  /** A management read: GET `path` on the management origin, its answer's JSON once the answer is not a failure. */
  private async read(path: string, signal: AbortSignal, maxResponseBytes: number): Promise<unknown> {
    const origin = httpOrigin(this.scheme, await this.getHost(), this.managementPort, refusal);
    const response = await this.send(origin, "GET", path, signal, maxResponseBytes);
    throwIfFailed(response);
    return response.payload;
  }

  /** One request on `origin`'s transport, its answer's status and its body's JSON, or null for a body that is not JSON. */
  private async send(
    origin: HttpOrigin,
    method: "GET" | "POST",
    path: string,
    signal: AbortSignal,
    maxResponseBytes: number,
    body?: Record<string, unknown>,
  ): Promise<JsonResponse> {
    const response = await this.transportFor(origin).request({
      method,
      url: endpointUrl(origin, path, refusal),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
      maxResponseBytes,
    });
    return { httpCode: response.status, payload: parseJsonBody(response.text) };
  }

  /**
   * `origin`'s text transport, built on first use with the connection's credential, the TLS the mode states checked
   * against the origin's own host, and the lookup source. Building it asks the source for the origin's host, so a host
   * Studio's egress rule refuses is refused here, before any socket, and nothing is kept for it.
   */
  private transportFor(origin: HttpOrigin): TextTransport {
    const key = endpointUrl(origin, "/", refusal);
    let transport = this.transports.get(key);
    if (transport === undefined) {
      transport = this.createTextTransport({
        origin,
        tls: this.tls === null ? null : { ...this.tls, identity: origin.host.replace(/^\[|\]$/g, "") },
        maxSockets: MAX_SOCKETS,
        headers: { accept: "application/json", authorization: this.authorization },
        lookup: this.lookup,
        reportsUnreachable: true,
        failures: couchbaseFailures(key),
      });
      this.transports.set(key, transport);
    }
    return transport;
  }

  /**
   * Capella advertises its endpoint as an SRV record, so a host with no port is
   * looked up before use. A DNS failure is never fatal: the host is then used
   * as a plain A record, which is what every self-hosted cluster needs anyway.
   */
  private getHost(): Promise<string> {
    this.hostLookup ??= this.resolveHost();
    return this.hostLookup;
  }

  private async resolveHost(): Promise<string> {
    if (this.explicitPort !== undefined) return this.host;

    const records = await this.resolveSrv(`${SRV_PREFIX}${this.host}`).catch(() => [] as SrvRecord[]);
    return records.length > 0 ? records[0].name : this.host;
  }

  /**
   * The connection carries one port, so the query origin is discovered rather than configured (decision 3), on the
   * first request that needs it and under that request's signal and byte bound. Cached for the transport's lifetime
   * and shared by concurrent requests, editor and agent alike - but a FAILED discovery is not kept, or one unreachable
   * moment, or one cancelled request, would poison every later query on the same connection.
   */
  private getQueryOrigin(signal: AbortSignal, maxResponseBytes: number): Promise<HttpOrigin> {
    this.queryOriginLookup ??= this.discoverQueryOrigin(signal, maxResponseBytes).catch((error: unknown) => {
      this.queryOriginLookup = null;
      throw error;
    });
    return this.queryOriginLookup;
  }

  private async discoverQueryOrigin(signal: AbortSignal, maxResponseBytes: number): Promise<HttpOrigin> {
    const host = await this.getHost();
    const payload = (await this.read(NODE_SERVICES_PATH, signal, maxResponseBytes)) as NodeServicesPayload | null;
    return this.pickQueryOrigin(payload ?? {}, host);
  }

  private pickQueryOrigin(payload: NodeServicesPayload, host: string): HttpOrigin {
    const nodes = Array.isArray(payload.nodesExt) ? payload.nodesExt : [];
    const serviceKey = this.tls ? "n1qlSSL" : "n1ql";

    for (const node of nodes) {
      // A NAT/Docker/Capella deployment advertises the reachable address here,
      // so it wins over the node's internal hostname when it carries the port.
      const external = node.alternateAddresses?.external;
      const externalPort = external?.ports?.[serviceKey];
      if (typeof externalPort === "number") {
        return httpOrigin(this.scheme, external?.hostname ?? node.hostname ?? host, externalPort, refusal);
      }

      const port = node.services?.[serviceKey];
      if (typeof port === "number") return httpOrigin(this.scheme, node.hostname ?? host, port, refusal);
    }

    return httpOrigin(this.scheme, host, this.tls ? DEFAULT_QUERY_TLS_PORT : DEFAULT_QUERY_PORT, refusal);
  }
}
