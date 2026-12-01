/**
 * Couchbase HTTP transport (issue #262, decisions 1, 3 and 5)
 *
 * The only implementation of the CouchbaseTransport seam. It speaks the two
 * documented REST surfaces - the Query Service (`/query/service`) and the
 * management API (`/pools/default...`) - so the provider needs no native
 * dependency of any kind. This file is the ONLY place that may mention the wire
 * envelope; a guard test fails the build if those identifiers leak out of it.
 *
 * Two transport paths, one seam:
 *
 * - Plaintext clusters go through global `fetch`.
 * - TLS clusters go through `node:https`. Node's `fetch` cannot carry a custom
 *   CA or relax verification without an undici `Agent` passed as `dispatcher`,
 *   and undici is not a dependency of this project (and must not become one).
 *   `node:https` is a built-in that takes `ca`/`cert`/`key`/`rejectUnauthorized`
 *   directly, so self-signed self-hosted clusters work on the Node runtime that
 *   ships in the Docker image.
 *
 * The agent path (`agentQuery`, `whoami`) goes through neither: it takes the shared `createNodeTransport`
 * (`src/lib/db/http/node-transport.ts`), one per origin, so every agent request carries the caller's signal, which ends
 * the wait at the deadline or a cancel, and a byte cap that destroys the socket the moment the answer passes it,
 * plaintext and TLS alike. Its query port is discovered on the same path.
 */

import { promises as dns, type SrvRecord } from "node:dns";
import { request as httpRequest, type RequestOptions as HttpRequestOptions } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { BodyLimitExceededError, readBoundedText } from "@/lib/db/http/bounded-body";
import { endpointUrl, type HttpOrigin, httpOrigin, rejectRedirect } from "@/lib/db/http/endpoint";
import { DatabaseConfigError } from "@/lib/db/errors";
import { guardedNodeOptions, httpTransportFetch, requireEgressDecision } from "@/lib/db/http/egress-policy";
import { describeFetchFailure } from "@/lib/db/http/fetch-failure";
import {
  createNodeTransport,
  type NodeTransport,
  type NodeTransportOptions,
  nodeTlsMaterial,
} from "@/lib/db/http/node-transport";
import type { DatabaseConnection, EgressDecision } from "@/lib/db/types";
import type { SSLConfig } from "@/lib/types";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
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

/** Sockets an agent transport may hold open to one origin: agent calls run one at a time. */
const AGENT_MAX_SOCKETS = 4;

/** Capella endpoints are SRV records under this prefix. */
const SRV_PREFIX = "_couchbases._tcp.";

/** Server-side statement timeout when a caller does not set one. */
const DEFAULT_QUERY_TIMEOUT_MS = 30000;

/** Read-your-writes by default - see CouchbaseScanConsistency for why. */
const DEFAULT_SCAN_CONSISTENCY: CouchbaseScanConsistency = "request_plus";

const GENERIC_STATEMENT_FAILURE = "Couchbase rejected the statement";

/**
 * SQL++ codes worth retrying: request timeout, bulk KV fetch failure and the
 * CAS mismatch a concurrent mutation produces. Everything else (syntax, missing
 * index, missing privilege) needs a user fix, not another attempt.
 */
const RETRIABLE_CODES = new Set([1080, 12008, 12009]);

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

/** TLS material handed to the node request path. */
export interface CouchbaseTlsMaterial {
  ca?: string;
  cert?: string;
  key?: string;
  rejectUnauthorized: boolean;
}

export interface JsonRequestInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

export interface JsonResponse {
  httpCode: number;
  payload: unknown;
}

export type SecureJsonRequest = (
  url: string,
  init: JsonRequestInit,
  tls: CouchbaseTlsMaterial,
  egress: EgressDecision,
) => Promise<JsonResponse>;

export type SrvResolver = (hostname: string) => Promise<SrvRecord[]>;

/**
 * Injection points. Both default to the real implementation; tests replace them
 * rather than reaching for `mock.module()`, which is process-wide in bun.
 */
export interface CouchbaseHttpTransportDeps {
  resolveSrv?: SrvResolver;
  requestJson?: SecureJsonRequest;
  /** Builds the agent path's transport for one origin. */
  createNodeTransport?: (options: NodeTransportOptions) => NodeTransport;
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

function networkError(error: unknown, url: string): CouchbaseError {
  return new CouchbaseError(`Couchbase request failed: ${describeFetchFailure(error, url)}`, 0, true);
}

/** Not retriable: the same request draws the same answer, so it needs a narrower statement, not another attempt. */
function answerTooLargeError(): CouchbaseError {
  return new CouchbaseError(
    `Couchbase answered with more than ${COUCHBASE_RESPONSE_CAP_BYTES / (1024 * 1024)} MiB, so the answer was not read further`,
    0,
    false,
  );
}

/** A network fault like any other: the connection went away before the answer was complete. */
function answerEndedEarlyError(): CouchbaseError {
  return new CouchbaseError("Couchbase request failed: the server ended the answer before it was complete", 0, true);
}

/** A network fault like any other: the server answered with another protocol, which this transport does not read. */
function switchedProtocolsError(): CouchbaseError {
  return new CouchbaseError("Couchbase request failed: the server switched protocols instead of answering", 0, true);
}

function throwIfFailed(response: JsonResponse): void {
  const failure = payloadError(response.payload);
  if (failure) throw failure;
  if (response.httpCode >= 200 && response.httpCode < 300) return;
  throw httpError(response.httpCode);
}

function buildTlsMaterial(ssl: SSLConfig | undefined): CouchbaseTlsMaterial | null {
  if (!ssl || ssl.mode === "disable") return null;

  // Same rule the PostgreSQL and MySQL providers use: only the verifying modes
  // check the chain, because a self-hosted Couchbase node ships a self-signed
  // certificate by default. An explicit flag always wins.
  const material: CouchbaseTlsMaterial = {
    // `require` encrypts without checking - a self-hosted node ships a self-signed
    // certificate - while every other mode verifies. `verify-system` verifies against the
    // runtime's own trust store, which is what a Capella endpoint needs and all it needs (D26).
    rejectUnauthorized: ssl.rejectUnauthorized ?? ssl.mode !== "require",
  };
  if (ssl.caCert) material.ca = ssl.caCert;
  if (ssl.clientCert) material.cert = ssl.clientCert;
  if (ssl.clientKey) material.key = ssl.clientKey;
  return material;
}

// ============================================================================
// Request paths
// ============================================================================

async function fetchJson(url: string, init: JsonRequestInit, egress: EgressDecision): Promise<JsonResponse> {
  let response: Response;
  let text: string;
  try {
    // A followed redirect would carry the credential to wherever it points.
    response = await httpTransportFetch(
      url,
      {
        method: init.method,
        headers: init.headers,
        body: init.body,
        redirect: "manual",
      },
      egress,
      // Plaintext only: a TLS cluster takes the node:https path, so there is no certificate to check here.
      null,
    );
    // Read under the cap and inside this try, so a body that passes the cap or stops mid-read is a named failure.
    text = await readBoundedText(response, COUCHBASE_RESPONSE_CAP_BYTES);
  } catch (error) {
    if (error instanceof DatabaseConfigError) throw error;
    if (error instanceof BodyLimitExceededError) throw answerTooLargeError();
    throw networkError(error, url);
  }
  rejectRedirect(response, url);
  return { httpCode: response.status, payload: parseJsonBody(text) };
}

/**
 * TLS-capable request over the Node built-ins. Exported so the TLS path is
 * exercised directly against a local server instead of being mocked away.
 *
 * The body is counted as it arrives: past COUCHBASE_RESPONSE_CAP_BYTES the request is destroyed, which closes the
 * socket, and the call fails by name. An answer whose connection closes or resets before it is complete fails as a
 * network fault: node:http then emits no "end", only "close" on a message that is not complete. A 101 answer that
 * switches protocols fails as a network fault too, and its socket is destroyed. The body is decoded and parsed in a
 * promise continuation, so nothing in that step can throw out of an event handler. `egress` is the decision the
 * provider was built with, which the guard's options follow.
 */
export function nodeRequestJson(
  url: string,
  init: JsonRequestInit,
  tls: CouchbaseTlsMaterial,
  egress: EgressDecision,
): Promise<JsonResponse> {
  const target = new URL(url);
  const options: HttpsRequestOptions = {
    protocol: target.protocol,
    hostname: target.hostname,
    ...guardedNodeOptions(target.hostname, egress),
    port: target.port,
    path: `${target.pathname}${target.search}`,
    method: init.method,
    headers: init.headers,
    ca: tls.ca,
    cert: tls.cert,
    key: tls.key,
    rejectUnauthorized: tls.rejectUnauthorized,
  };

  const received = new Promise<{ httpCode: number; body: Buffer }>((resolve, reject) => {
    const onResponse = (response: import("node:http").IncomingMessage) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > COUCHBASE_RESPONSE_CAP_BYTES) {
          clientRequest.destroy();
          reject(answerTooLargeError());
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ httpCode: response.statusCode ?? 0, body: Buffer.concat(chunks) }));
      // After "end" this is a no-op; after a refusal above, or a reset the request already reported, the promise has
      // settled and this rejection is ignored.
      response.on("close", () => {
        if (!response.complete) reject(answerEndedEarlyError());
      });
    };

    const clientRequest =
      target.protocol === "https:"
        ? httpsRequest(options, onResponse)
        : httpRequest(options as HttpRequestOptions, onResponse);

    clientRequest.on("error", (error: Error) =>
      reject(error instanceof DatabaseConfigError ? error : networkError(error, target.href)),
    );
    // node:http hands a 101 with Connection: upgrade and an Upgrade header to this event, never to onResponse, and
    // without a listener the request never settles. The switched socket is no longer the request's, so it is destroyed here.
    clientRequest.on("upgrade", (_answer: import("node:http").IncomingMessage, socket: import("node:net").Socket) => {
      socket.destroy();
      reject(switchedProtocolsError());
    });
    if (init.body !== undefined) clientRequest.write(init.body);
    clientRequest.end();
  });

  return received.then(({ httpCode, body }) => ({ httpCode, payload: parseJsonBody(body.toString("utf8")) }));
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
  private readonly tls: CouchbaseTlsMaterial | null;
  private readonly authorization: string;
  private readonly resolveSrv: SrvResolver;
  private readonly requestJson: SecureJsonRequest;
  private readonly createNodeTransport: (options: NodeTransportOptions) => NodeTransport;
  private readonly ssl: SSLConfig | undefined;
  /** `default:<bucket>`, or undefined when the connection pins no bucket. */
  private readonly queryContext: string | undefined;
  /** The egress decision the provider was built with, handed to both request paths of `send`. */
  private readonly egress: EgressDecision;

  // The in-flight promise is cached, not just its value: concurrent queries on a
  // fresh transport would otherwise each run their own discovery round-trip.
  private hostLookup: Promise<string> | null = null;
  private endpointLookup: Promise<string> | null = null;
  /** The agent path's transports, one per origin, and the query origin it discovered; both cleared by close(). */
  private readonly agentTransports = new Map<string, NodeTransport>();
  private agentQueryOrigin: HttpOrigin | null = null;

  /**
   * `deps` is a test's seam (the provider passes its own, empty unless a test set them); `egress` is the decision the
   * provider was built with, last, as at every other guarded transport, so a call that omits it is refused by name.
   */
  constructor(config: DatabaseConnection, deps: CouchbaseHttpTransportDeps, egress: EgressDecision) {
    this.egress = requireEgressDecision(egress);
    this.host = config.host ?? DEFAULT_HOST;
    this.explicitPort = config.port;
    this.tls = buildTlsMaterial(config.ssl);
    this.scheme = this.tls ? "https" : "http";
    this.managementPort = config.port ?? (this.tls ? DEFAULT_MANAGEMENT_TLS_PORT : DEFAULT_MANAGEMENT_PORT);
    // Validated now so a bad host or port is refused before any lookup or request.
    // Every URL is built through the same check again, because the host that is
    // finally used may come from an SRV record or from the cluster itself.
    httpOrigin(this.scheme, this.host, this.managementPort, this.egress);
    this.authorization = `Basic ${Buffer.from(`${config.user ?? ""}:${config.password ?? ""}`).toString("base64")}`;
    this.resolveSrv = deps.resolveSrv ?? dns.resolveSrv.bind(dns);
    this.requestJson = deps.requestJson ?? nodeRequestJson;
    this.createNodeTransport = deps.createNodeTransport ?? createNodeTransport;
    this.ssl = config.ssl;
    this.queryContext = config.database ? `default:${quoteIdentifier(config.database)}` : undefined;
  }

  public async query(stmt: string, o: QueryOpts = {}): Promise<CouchbaseQueryResult> {
    const endpoint = await this.getQueryEndpoint();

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

    const response = await this.send(endpoint, {
      method: "POST",
      headers: { ...this.baseHeaders(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    throwIfFailed(response);
    return toQueryResult(response.payload);
  }

  public async manage<T>(path: string): Promise<T> {
    const host = await this.getHost();
    const response = await this.send(
      endpointUrl(httpOrigin(this.scheme, host, this.managementPort, this.egress), path),
      {
        method: "GET",
        headers: this.baseHeaders(),
      },
    );
    throwIfFailed(response);
    return response.payload as T;
  }

  public async agentQuery(stmt: string, o: AgentQueryOpts): Promise<CouchbaseQueryResult> {
    const origin = await this.getAgentQueryOrigin(o);
    // Every field the statement runs with, in this order and nothing else: no args, no transaction id, no prepared
    // name, so nothing one request sets reaches the next.
    const body: Record<string, unknown> = {
      statement: stmt,
      timeout: `${o.timeoutMs}ms`,
      readonly: o.readonly,
      scan_consistency: DEFAULT_SCAN_CONSISTENCY,
    };
    if (this.queryContext) body.query_context = this.queryContext;
    const response = await this.agentTransport(origin).request({
      method: "POST",
      url: endpointUrl(origin, QUERY_PATH),
      body: JSON.stringify(body),
      signal: o.signal,
      maxResponseBytes: o.maxResponseBytes,
    });
    const answer = { httpCode: response.status, payload: parseJsonBody(response.text) };
    throwIfFailed(answer);
    return toQueryResult(answer.payload);
  }

  public async whoami(o: AgentRequestOpts): Promise<unknown> {
    return this.agentManage(WHOAMI_PATH, o);
  }

  public async close(): Promise<void> {
    this.hostLookup = null;
    this.endpointLookup = null;
    this.agentQueryOrigin = null;
    for (const transport of this.agentTransports.values()) transport.close();
    this.agentTransports.clear();
  }

  // --------------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------------

  private baseHeaders(): Record<string, string> {
    return { accept: "application/json", authorization: this.authorization };
  }

  /** A management read on the agent path. */
  private async agentManage(path: string, o: AgentRequestOpts): Promise<unknown> {
    const origin = httpOrigin(this.scheme, await this.getHost(), this.managementPort, this.egress);
    const response = await this.agentTransport(origin).request({
      method: "GET",
      url: endpointUrl(origin, path),
      signal: o.signal,
      maxResponseBytes: o.maxResponseBytes,
    });
    const answer = { httpCode: response.status, payload: parseJsonBody(response.text) };
    throwIfFailed(answer);
    return answer.payload;
  }

  /** The agent path's transport to `origin`, built on first use with the connection's TLS panel and credential. */
  private agentTransport(origin: HttpOrigin): NodeTransport {
    const key = `${origin.scheme}://${origin.host}:${origin.port}`;
    let transport = this.agentTransports.get(key);
    if (transport === undefined) {
      transport = this.createNodeTransport({
        origin,
        tls: this.tls ? nodeTlsMaterial(this.ssl, origin.host) : null,
        maxSockets: AGENT_MAX_SOCKETS,
        egress: this.egress,
        headers: { accept: "application/json", authorization: this.authorization },
      });
      this.agentTransports.set(key, transport);
    }
    return transport;
  }

  /** The query origin, discovered on the agent path under the caller's bounds and kept only once it is read. */
  private async getAgentQueryOrigin(o: AgentRequestOpts): Promise<HttpOrigin> {
    if (this.agentQueryOrigin === null) {
      const host = await this.getHost();
      const payload = (await this.agentManage(NODE_SERVICES_PATH, o)) as NodeServicesPayload;
      this.agentQueryOrigin = this.pickQueryOrigin(payload ?? {}, host);
    }
    return this.agentQueryOrigin;
  }

  private send(url: string, init: JsonRequestInit): Promise<JsonResponse> {
    return this.tls ? this.requestJson(url, init, this.tls, this.egress) : fetchJson(url, init, this.egress);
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
   * `DatabaseConnection` carries one port, so the query endpoint is discovered
   * rather than configured (decision 3). Cached for the transport's lifetime -
   * but a FAILED discovery is not, or one unreachable moment would poison every
   * later query on the same connection.
   */
  private getQueryEndpoint(): Promise<string> {
    this.endpointLookup ??= this.discoverQueryEndpoint().catch((error: unknown) => {
      this.endpointLookup = null;
      throw error;
    });
    return this.endpointLookup;
  }

  private async discoverQueryEndpoint(): Promise<string> {
    const host = await this.getHost();
    const payload = await this.manage<NodeServicesPayload>(NODE_SERVICES_PATH);
    return this.pickQueryEndpoint(payload, host);
  }

  private pickQueryEndpoint(payload: NodeServicesPayload, host: string): string {
    return endpointUrl(this.pickQueryOrigin(payload, host), QUERY_PATH);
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
        return httpOrigin(this.scheme, external?.hostname ?? node.hostname ?? host, externalPort, this.egress);
      }

      const port = node.services?.[serviceKey];
      if (typeof port === "number") return httpOrigin(this.scheme, node.hostname ?? host, port, this.egress);
    }

    return httpOrigin(this.scheme, host, this.tls ? DEFAULT_QUERY_TLS_PORT : DEFAULT_QUERY_PORT, this.egress);
  }
}
