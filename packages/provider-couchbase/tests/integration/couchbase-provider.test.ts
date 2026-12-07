/**
 * Couchbase's provider calls over a scripted cluster (issue #262): the open under the three policies, the close,
 * console execute on the editor's path and on the agent's read-only path, the object tree and its source, the seven
 * monitoring panels and health, and maintenance.
 *
 * Moved from Studio's tests/integration/db/couchbase-provider.test.ts with the provider, which drove the legacy class
 * through a replaced `globalThis.fetch`. The package dials with the SDK's text transport, which never reads `fetch`, so
 * the cluster here is a node:http listener on a real loopback socket (tests/helpers/scripted-server.ts) that routes as
 * the legacy `installFetch` did, by the request's path, and every socket dials through a stand-in for the call's
 * egress service that answers 127.0.0.1 for every name (tests/helpers/egress.ts). Every payload below was captured
 * from a live Couchbase Server 8.0.2 Community node, so the scripted cluster speaks exactly what the cluster speaks.
 *
 * The titles that read Studio's own surfaces stayed with Studio: the capabilities and labels the manifest now states
 * (tests/unit/manifest.test.ts holds them), the query preparation the manifest's `sqlText.paging` replaced, the shared
 * object-surface conformance helper, `endOpenQueryTransaction()` (the manifest offers no `console.endScope`, so the
 * host answers it), and MCP's `run_read_query`, which drives Studio's MCP and host core.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  type ConnectionFieldValues,
  encodedRowBytes,
  type ExecuteAnswer,
  type ObjectSourcePart,
  type OpenContext,
  type OpenPolicy,
  type ReadBudget,
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import type { ComposedObjectKind, ComposedObjectModel } from "@libredb/provider-sdk/manifest";
import { createTextTransport, type TextRequest } from "@libredb/provider-sdk/net";
import { REFUSED_LOOPBACK_PORT, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { COUCHBASE_RESPONSE_CAP_BYTES, CouchbaseHttpTransport, openHttpTransport } from "../../src/http-transport";
import { COUCHBASE_OBJECT_MODEL, resolveFunctionIdentity } from "../../src/objects";
import {
  COUCHBASE_NO_EGRESS_SERVICE,
  type CouchbaseObjectReader,
  type CouchbaseSession,
  couchbaseProviderImpl,
  countObjects,
  describeObject,
  describeObjects,
  listContainers,
  listObjects,
  readObjectSource,
} from "../../src/provider";
import type { OpenCouchbaseTransport } from "../../src/transport";
import { loopbackEgress } from "../helpers/egress";
import {
  QUERY_PATH,
  type ScriptedAnswer,
  type ScriptedRequest,
  type ScriptedServer,
  startScriptedServer,
} from "../helpers/scripted-server";
import { makeTlsMaterial } from "../helpers/tls-material";

// ============================================================================
// Connection
// ============================================================================

const BUCKET = "travel";
const USER = "Administrator";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's policy: read-only, and sent the statements a model wrote. */
const AGENT: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

let server: ScriptedServer;

/**
 * The egress stand-in's lookup, as the service's `lookup` is typed: it answers one for every host, so the lookup
 * source's `null`, which the transport reads as the runtime's own resolver, never arises here.
 */
function loopbackLookup(host: string): LookupFunction {
  const lookup = loopbackEgress().source(host);
  if (lookup === null) throw new Error("the loopback egress stand-in answers a lookup for every host");
  return lookup;
}

/** A call's context over the egress stand-in that answers 127.0.0.1 for every name. */
function callContext(signal: AbortSignal = new AbortController().signal, deadlineMs = 30_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal,
    env: { get: () => undefined },
    socketEgress: { lookup: loopbackLookup },
  };
}

/**
 * The scripted cluster's connection, as Administrator with a password made up at run time, `extra` over it, and
 * `omitted` left out, as a form that sends none of those fields does.
 */
function connection(extra: ConnectionFieldValues = {}, ...omitted: string[]): ConnectionFieldValues {
  const fields: ConnectionFieldValues = {
    host: "127.0.0.1",
    port: server.port,
    user: USER,
    password: randomUUID(),
    database: BUCKET,
    ...extra,
  };
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !omitted.includes(name)));
}

/** The open's context for the scripted cluster: `connection()` unless the test states its fields, the editor policy. */
function openContext(
  overrides: { connection?: ConnectionFieldValues; policy?: OpenPolicy; tls?: TlsSettings; ctx?: CallContext } = {},
): OpenContext {
  return {
    ...(overrides.ctx ?? callContext()),
    engine: "couchbase",
    connectionId: "cb-1",
    connection: overrides.connection ?? connection(),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: overrides.policy ?? EDITOR,
    ...(overrides.tls === undefined ? {} : { tls: overrides.tls }),
  };
}

// ============================================================================
// Management payloads (captured from Couchbase Server 8.0.2 Community)
// ============================================================================

const POOLS = {
  name: "default",
  nodes: [{ version: "8.0.2-5503-community", uptime: "2722", status: "healthy" }],
};

const BUCKET_INFO = {
  name: BUCKET,
  storageBackend: "couchstore",
  quota: { ram: 268435456, rawRAM: 268435456 },
  basicStats: {
    quotaPercentUsed: 14.6,
    opsPerSec: 0,
    itemCount: 7,
    diskUsed: 17581056,
    dataUsed: 1814878,
    memUsed: 39189488,
  },
};

const BUCKET_STATS = {
  op: {
    samples: {
      curr_connections: [55, 55, 55],
      cmd_get: [1, 2, 3],
      cmd_set: [0, 0, 1],
      ep_cache_miss_rate: [0, 0, 2.5],
    },
  },
};

const INDEX_STATS_SAMPLES = {
  op: {
    samples: {
      "index/idx_hotel_city/data_size": [1, 2, 4096],
      "index/idx_hotel_city/num_requests": [0, 0, 7],
    },
  },
};

// ============================================================================
// Query payloads
// ============================================================================

const COLLECTION_ROWS = [
  { bucket_name: BUCKET, scope_name: "_default", collection_name: "airline" },
  { bucket_name: BUCKET, scope_name: "inventory", collection_name: "hotel" },
];

const INDEX_ROWS = [
  {
    index_name: "#primary",
    bucket_name: BUCKET,
    scope_name: "_default",
    collection_name: "airline",
    index_key: [],
    is_primary: true,
    state: "online",
    index_type: "gsi",
  },
  {
    index_name: "idx_hotel_city",
    bucket_name: BUCKET,
    scope_name: "inventory",
    collection_name: "hotel",
    index_key: ["`city`"],
    state: "online",
    index_type: "gsi",
  },
];

const INFER_FLAVOURS = [
  {
    "#docs": 3,
    Flavor: "",
    properties: {
      city: { type: "string", "%docs": 100, samples: ["Bursa", "Istanbul"] },
      "~meta": { properties: { id: { type: "string", samples: ["hotel::1"] } } },
    },
  },
];

const COMPLETED_REQUEST_ROWS = [
  {
    request_id: "2c95157c",
    statement: "CREATE INDEX idx_hotel_city ON `travel`.`inventory`.`hotel`(city)",
    elapsed_ns: 4410636437,
    result_count: 1,
  },
];

const ACTIVE_REQUEST_ROWS = [
  {
    request_id: "8a45dcda",
    statement: "SELECT * FROM `travel`.`inventory`.`hotel`",
    users: "builtin:Administrator",
    remote_addr: "172.17.0.1:41136",
    state: "running",
    elapsed_ns: 914475,
  },
];

// ============================================================================
// The scripted cluster's routes
// ============================================================================

interface ManageStub {
  match: string;
  payload: unknown;
  httpCode: number;
}

let manageStubs: ManageStub[] = [];
let queryHandler: (statement: string) => unknown;
let queryHttpCode = 200;
let deferredIndexRows: Record<string, unknown>[] = [];
/** Set to make every request's socket close with no answer, as a network fault does. */
let networkFailure = false;

/**
 * A body sent as these exact bytes rather than through `JSON.stringify`, which
 * cannot write the unquoted integer past 2^53 a live cluster sends.
 */
class RawBody {
  constructor(readonly text: string) {}
}

/** A scripted answer that takes the response over, written by `write`. */
class Written {
  constructor(readonly write: (response: ServerResponse) => void) {}
}

function answerOf(payload: unknown, httpCode: number): ScriptedAnswer {
  if (payload instanceof Written) return { write: payload.write };
  if (payload instanceof RawBody) {
    return { status: httpCode, text: payload.text, headers: { "content-type": "application/json" } };
  }
  return { status: httpCode, json: payload };
}

function queryPayload(rows: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestID: "req-1",
    signature: { "*": "*" },
    results: rows,
    status: "success",
    metrics: { elapsedTime: "2.5ms", executionTime: "1.234ms", resultCount: rows.length, mutationCount: 0 },
    ...overrides,
  };
}

function errorPayload(code: number, msg: string): Record<string, unknown> {
  return {
    requestID: "req-1",
    errors: [{ code, msg }],
    status: "fatal",
    metrics: { elapsedTime: "0.4ms", executionTime: "0.3ms", resultCount: 0, errorCount: 1 },
  };
}

/** Route a statement onto the catalog fixtures above. */
function defaultQueryPayload(statement: string): unknown {
  if (statement.startsWith("INFER")) return queryPayload([INFER_FLAVOURS]);
  if (statement.includes("system:keyspaces")) {
    return statement.includes("COUNT(*)") ? queryPayload([{ total: 4 }]) : queryPayload(COLLECTION_ROWS);
  }
  if (statement.includes("system:indexes")) {
    if (statement.includes("COUNT(*)")) return queryPayload([{ total: 3 }]);
    if (statement.includes("deferred")) return queryPayload(deferredIndexRows);
    return queryPayload(INDEX_ROWS);
  }
  if (statement.includes("system:completed_requests")) return queryPayload(COMPLETED_REQUEST_ROWS);
  if (statement.includes("system:active_requests")) {
    return statement.startsWith("DELETE") ? queryPayload([]) : queryPayload(ACTIVE_REQUEST_ROWS);
  }
  return queryPayload([]);
}

function stubManage(match: string, payload: unknown, httpCode = 200): void {
  manageStubs.unshift({ match, payload, httpCode });
}

/** The cluster's route, as the legacy `installFetch` routed: the query service by statement, the rest by URL. */
function clusterRoute(request: ScriptedRequest): ScriptedAnswer {
  if (networkFailure) return { write: (response) => response.socket?.destroy() };
  if (request.path === QUERY_PATH) {
    const body = JSON.parse(request.body) as Record<string, unknown>;
    return answerOf(queryHandler(String(body.statement)), queryHttpCode);
  }
  const stub = manageStubs.find((entry) => request.url.includes(entry.match));
  return answerOf(stub?.payload ?? {}, stub?.httpCode ?? 404);
}

/** Every management URL the cluster was sent, in order. */
function manageUrls(): string[] {
  return server.requests.filter((request) => request.path !== QUERY_PATH).map((request) => request.url);
}

function queryBodies(): Record<string, unknown>[] {
  return server.queryBodies();
}

function bodyOf(match: string): Record<string, unknown> {
  const body = queryBodies().find((entry) => String(entry.statement).includes(match));
  if (!body) throw new Error(`no statement matching "${match}" was sent`);
  return body;
}

/** Forgets every request received so far, so a test reads only what follows. */
function forgetRequests(): void {
  server.requests.length = 0;
}

// ============================================================================
// The record's calls
// ============================================================================

const impl = couchbaseProviderImpl(openHttpTransport);
const opened: CouchbaseSession[] = [];

async function openWith(context: OpenContext): Promise<CouchbaseSession> {
  const { handle } = await impl.open(context);
  opened.push(handle);
  return handle;
}

async function connectSession(fields: ConnectionFieldValues = connection()): Promise<CouchbaseSession> {
  return openWith(openContext({ connection: fields }));
}

/** What a failure carries as the record throws it: its record's kind, deny code and outcome, and its words. */
interface Failure extends ProviderErrorRecord {
  readonly message: string;
}

async function failureOf(run: Promise<unknown>): Promise<Failure> {
  try {
    await run;
  } catch (error) {
    const found = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as ProviderErrorRecord | undefined;
    if (found === undefined) throw error;
    return { ...found, message: (error as Error).message };
  }
  throw new Error("expected a failure");
}

/** One editor statement's answer, read as Studio's host reads it: the columns, the rows keyed by them, the rest. */
interface Ran {
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number | undefined;
  readonly executionTimeMs: number;
  readonly warnings: ExecuteAnswer["warnings"];
}

async function read(answer: ExecuteAnswer): Promise<Ran> {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const fields = result.columns.map((column) => column.name);
  // The pump's measure for a sparse result, which measures an absent cell as null.
  const measure = (row: readonly unknown[]) => encodedRowBytes(row.map((cell) => (cell === undefined ? null : cell)));
  const batch = await result.next({ maxRows: 100_000, maxBytes: 32 * 1024 * 1024, measure });
  expect(result.sparseRows).toBe(true);
  // A document lacks a field another one carries: the row's own cell is then absent, and left out.
  const rows = batch.rows.map((row) =>
    Object.fromEntries(fields.flatMap((name, i) => (row[i] === undefined ? [] : [[name, row[i]] as const]))),
  );
  return {
    fields,
    rows,
    rowCount: result.rowCount,
    executionTimeMs: answer.executionTimeMs,
    warnings: answer.warnings,
  };
}

async function query(session: CouchbaseSession, statement: string, ctx: CallContext = callContext()): Promise<Ran> {
  return read(await impl.console.execute(session, { statement, page: { limit: 100_000, offset: 0 } }, ctx));
}

const tree = (session: CouchbaseSession) => ({
  containers: async (parent?: readonly string[]) => {
    const answer = await impl.objects!.tree!(
      session,
      parent === undefined ? { action: "containers" } : { action: "containers", parent },
      callContext(),
    );
    return "containers" in answer ? answer.containers : [];
  },
  count: async (container: readonly string[]) => {
    const answer = await impl.objects!.tree!(session, { action: "count", container }, callContext());
    return "counts" in answer ? answer.counts : {};
  },
  list: async (container: readonly string[], kind: string) => {
    const answer = await impl.objects!.tree!(session, { action: "list", container, kind }, callContext());
    return "objects" in answer ? answer.objects : [];
  },
  describe: async (path: readonly string[], kind: string) => {
    const answer = await impl.objects!.tree!(session, { action: "describe", path, kind }, callContext());
    if (!("detail" in answer)) throw new Error("expected a detail");
    return answer.detail;
  },
  describeMany: async (container: readonly string[], kind: string, limit?: number) => {
    const answer = await impl.objects!.tree!(
      session,
      limit === undefined
        ? { action: "describeMany", container, kind }
        : { action: "describeMany", container, kind, limit },
      callContext(),
    );
    if (!("details" in answer)) throw new Error("expected a batch");
    return answer;
  },
  source: (path: readonly string[], kind: string) => impl.objects!.source!(session, { path, kind }, callContext()),
});

const panels = (session: CouchbaseSession) => ({
  overview: async () => {
    const answer = await impl.monitoring!.panel!(session, { panel: "overview" }, callContext());
    if (!("overview" in answer)) throw new Error("expected the overview");
    return answer.overview;
  },
  performance: async () => {
    const answer = await impl.monitoring!.panel!(session, { panel: "performance" }, callContext());
    if (!("performance" in answer)) throw new Error("expected the performance panel");
    return answer.performance;
  },
  slowQueries: async (limit = 10) => {
    const answer = await impl.monitoring!.panel!(session, { panel: "slowQueries", limit }, callContext());
    return "slowQueries" in answer ? answer.slowQueries : [];
  },
  activeSessions: async (limit = 50) => {
    const answer = await impl.monitoring!.panel!(session, { panel: "activeSessions", limit }, callContext());
    return "activeSessions" in answer ? answer.activeSessions : [];
  },
  tables: async () => {
    const answer = await impl.monitoring!.panel!(session, { panel: "tables" }, callContext());
    return "tables" in answer ? answer.tables : [];
  },
  indexes: async () => {
    const answer = await impl.monitoring!.panel!(session, { panel: "indexes" }, callContext());
    return "indexes" in answer ? answer.indexes : [];
  },
  storage: async () => {
    const answer = await impl.monitoring!.panel!(session, { panel: "storage" }, callContext());
    return "storage" in answer ? answer.storage : [];
  },
});

function maintenance(session: CouchbaseSession, operation: string, target?: string, container?: string) {
  return impl.maintenance!.run!(
    session,
    {
      operation: operation as "analyze",
      ...(target === undefined ? {} : { target }),
      ...(container === undefined ? {} : { container }),
    },
    callContext(),
  );
}

/** Whether a source part is a refusal, which carries no text. */
function unavailable(part: ObjectSourcePart): part is Extract<ObjectSourcePart, { unavailable: string }> {
  return "unavailable" in part;
}

/** What one object read of the tree functions needs, for the tests that hand them a model of their own. */
function readerOf(session: CouchbaseSession): CouchbaseObjectReader {
  return { transport: session.transport, signal: new AbortController().signal, bucket: session.bucket };
}

beforeAll(async () => {
  server = await startScriptedServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  forgetRequests();
  deferredIndexRows = [];
  networkFailure = false;
  queryHttpCode = 200;
  queryHandler = defaultQueryPayload;
  manageStubs = [
    { match: "/pools/default/nodeServices", payload: server.nodeServices("127.0.0.1"), httpCode: 200 },
    { match: `/pools/default/buckets/@index-${BUCKET}/stats`, payload: INDEX_STATS_SAMPLES, httpCode: 200 },
    { match: `/pools/default/buckets/${BUCKET}/stats`, payload: BUCKET_STATS, httpCode: 200 },
    { match: `/pools/default/buckets/${BUCKET}`, payload: BUCKET_INFO, httpCode: 200 },
    { match: "/pools/default", payload: POOLS, httpCode: 200 },
  ];
  server.route = clusterRoute;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => impl.close(session, callContext())));
});

// ============================================================================
// Validation
// ============================================================================

describe("Couchbase open validation", () => {
  test("requires a host or a connection string", async () => {
    const failure = await failureOf(impl.open(openContext({ connection: connection({}, "host") })));

    expect(failure).toMatchObject({ kind: "config", message: "Couchbase requires a host or a connection string" });
    expect(server.requests).toEqual([]);
  });

  test("requires a bucket in the database field", async () => {
    const failure = await failureOf(impl.open(openContext({ connection: connection({}, "database") })));

    expect(failure.kind).toBe("config");
    expect(failure.message).toMatch(/bucket/i);
    expect(server.requests).toEqual([]);
  });

  test("refuses a bucket the cluster does not have, naming it", async () => {
    // The pools read never mentions buckets, so the bucket's own path is where a name
    // the user got wrong surfaces: the management API answers it with 404 and the
    // open that would have saved it is refused with the name instead.
    stubManage("/pools/default/buckets/nosuchbucket", {}, 404);

    const failure = await failureOf(impl.open(openContext({ connection: connection({ database: "nosuchbucket" }) })));

    expect(failure.kind).toBe("config");
    expect(failure.message).toBe('Bucket "nosuchbucket" does not exist on this Couchbase cluster');
  });

  test("keeps the open when the bucket read is refused for a reason other than a missing bucket", async () => {
    // A role that may read the cluster but not its bucket settings answers 403 here.
    // The pools read already proved reachability and credentials, so only a 404 --
    // the cluster itself saying the bucket is not there -- refuses the open.
    stubManage(`/pools/default/buckets/${BUCKET}`, {}, 403);

    const session = await connectSession();

    expect(session.bucket).toBe(BUCKET);
  });

  test.each([undefined, ""])("uses the URI bucket when database is %s", async (database) => {
    const fields = connection(
      { ...(database === undefined ? {} : { database }), connectionString: "couchbase://localhost/travel" },
      "host",
      ...(database === undefined ? ["database"] : []),
    );
    const session = await connectSession(fields);
    await panels(session).storage();
    await query(session, "SELECT 1");

    expect(manageUrls()).toContain(`http://localhost:${server.port}/pools/default/buckets/travel`);
    expect(bodyOf("SELECT 1").query_context).toBe("default:`travel`");
    expect(fields.database).toBe(database);
  });

  test("explicit database overrides the URI bucket for management and queries", async () => {
    const session = await connectSession(connection({ connectionString: "couchbase://localhost/other" }));
    await panels(session).storage();
    await query(session, "SELECT 1");

    expect(manageUrls().some((url) => url.endsWith("/buckets/travel"))).toBe(true);
    expect(bodyOf("SELECT 1").query_context).toBe("default:`travel`");
  });

  test("accepts a bucket path with the secure Couchbase scheme", async () => {
    const session = await connectSession(
      connection({ database: "", connectionString: "couchbases://localhost/travel" }),
    );

    expect(session.bucket).toBe(BUCKET);
  });

  test("decodes only the first URI path segment as the bucket", async () => {
    const session = await connectSession(
      connection(
        { connectionString: "couchbase://localhost/travel%2Dsample/ignored?bucket=other#fragment" },
        "database",
      ),
    );
    await panels(session).storage();
    await query(session, "SELECT 1");

    expect(manageUrls().some((url) => url.endsWith("/buckets/travel-sample"))).toBe(true);
    expect(bodyOf("SELECT 1").query_context).toBe("default:`travel-sample`");
  });

  test.each([
    ["couchbase://localhost/100%", "100%"],
    ["couchbase://localhost/%ZZ", "%ZZ"],
  ])("keeps a literal %% in the URI bucket %s verbatim", async (connectionString, bucket) => {
    const session = await connectSession(connection({ connectionString }, "database"));
    await panels(session).storage();
    await query(session, "SELECT 1");

    expect(manageUrls().some((url) => url.endsWith(`/buckets/${encodeURIComponent(bucket)}`))).toBe(true);
    expect(bodyOf("SELECT 1").query_context).toBe(`default:\`${bucket}\``);
  });

  test.each([undefined, "couchbase://localhost", "couchbase://localhost/", "not a url", "file:travel"])(
    "rejects a missing or malformed URI bucket (%s) with a configuration error",
    async (connectionString) => {
      const fields = connection(connectionString === undefined ? {} : { connectionString }, "database");

      const failure = await failureOf(impl.open(openContext({ connection: fields })));

      expect(failure.kind).toBe("config");
      expect(failure.message).toMatch(/URL path or.*database/);
      expect(server.requests).toEqual([]);
    },
  );

  test("accepts a connection string instead of a host and targets its hostname", async () => {
    await connectSession(connection({ connectionString: "couchbases://cb.example.cloud.couchbase.com" }, "host"));

    expect(manageUrls()[0]).toContain(`cb.example.cloud.couchbase.com:${server.port}/pools/default`);
  });

  test("keeps the configured host when the connection string is unparsable", async () => {
    await connectSession(connection({ connectionString: "not a url" }, "host"));

    expect(manageUrls()[0]).toContain(`localhost:${server.port}/pools/default`);
  });

  test("refuses a field of the wrong type by name, never its value", async () => {
    const failure = await failureOf(impl.open(openContext({ connection: connection({ port: "8091" }) })));

    expect(failure).toMatchObject({ kind: "config", message: "The Couchbase connection's port is not a number" });
  });
});

// ============================================================================
// Lifecycle
// ============================================================================

describe("Couchbase session lifecycle", () => {
  test("the open verifies the cluster and answers a session", async () => {
    const session = await connectSession();

    expect(session.bucket).toBe(BUCKET);
    expect(session.readOnlyProfile).toBe(false);
    expect(manageUrls()[0]).toContain("/pools/default");
  });

  test("the open maps rejected credentials to an authentication error", async () => {
    stubManage("/pools/default", {}, 401);

    const failure = await failureOf(impl.open(openContext()));

    expect(failure.kind).toBe("authentication");
  });

  test("the open maps an unreachable cluster to a connection error", async () => {
    const failure = await failureOf(
      impl.open(openContext({ connection: connection({ port: REFUSED_LOOPBACK_PORT }) })),
    );

    expect(failure.kind).toBe("connection");
    expect(failure.message).toStartWith("Failed to connect to Couchbase: Couchbase request failed: ");
  });

  test("an open handed no egress service is refused by name before any socket", async () => {
    const { socketEgress: _none, ...ctx } = callContext();

    const failure = await failureOf(impl.open(openContext({ ctx })));

    expect(failure).toMatchObject({ kind: "config", message: COUCHBASE_NO_EGRESS_SERVICE });
    expect(server.requests).toEqual([]);
  });

  test("the close releases the transport and is safe to call twice", async () => {
    const { handle } = await impl.open(openContext());

    await impl.close(handle, callContext());
    await impl.close(handle, callContext());
  });
});

// ============================================================================
// Query execution
// ============================================================================

describe("Couchbase console execute", () => {
  test("returns rows, fields, row count and the cluster execution time", async () => {
    const session = await connectSession();
    queryHandler = () =>
      queryPayload([{ id: "hotel::1", city: "Bursa" }], { signature: { id: "string", city: "string" } });

    const result = await query(session, "SELECT id, city FROM `travel`.`inventory`.`hotel`");

    expect(result.rows).toEqual([{ id: "hotel::1", city: "Bursa" }]);
    expect(result.fields).toEqual(["id", "city"]);
    expect(result.rowCount).toBe(1);
    expect(result.executionTimeMs).toBe(1);
  });

  test("keeps an integer past 2^53 exact, as its digits, at any depth", async () => {
    // Measured on 8.0.2 CE on 2026-10-04: the query service sends a document's
    // 9007199254740993 as that UNQUOTED number, and a plain JSON.parse showed
    // 9007199254740992 in the grid, the API and every export. A value in the safe
    // range, and the metrics the provider reads itself, stay numbers.
    const session = await connectSession();
    queryHandler = () =>
      new RawBody(
        '{"requestID":"req-1","signature":{"big":"number","max":"number","small":"number","d":"object"},' +
          '"results":[{"big":9007199254740993,"max":9223372036854775807,"small":42,' +
          '"d":{"big":-9007199254740993,"note":"id 9007199254740993"}}],"status":"success",' +
          '"metrics":{"elapsedTime":"2.5ms","executionTime":"1.234ms","resultCount":1,"mutationCount":0}}',
      );

    const result = await query(session, 'SELECT d.big FROM `travel`.`inventory`.`hotel` AS d WHERE META(d).id = "h1"');

    expect(result.rows).toEqual([
      {
        big: "9007199254740993",
        max: "9223372036854775807",
        small: 42,
        d: { big: "-9007199254740993", note: "id 9007199254740993" },
      },
    ]);
    expect(result.rowCount).toBe(1);
  });

  test("derives fields from the rows when the projection is a wildcard", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([{ hotel: { city: "Bursa" } }, { hotel: {}, __id: "hotel::2" }]);

    const result = await query(session, "SELECT * FROM `travel`.`inventory`.`hotel`");

    expect(result.fields).toEqual(["hotel", "__id"]);
    // A document lacks a field another one carries: its cell is absent, never a null nobody stored.
    expect(result.rows).toEqual([{ hotel: { city: "Bursa" } }, { hotel: {}, __id: "hotel::2" }]);
  });

  // JSON carries an empty key, and a grid column cannot take an empty id.
  test("names an empty key the rows carry and keys those rows under that name", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([{ "": 1, city: "Bursa" }, { city: "Izmir" }]);

    const result = await query(session, "SELECT * FROM `travel`.`inventory`.`hotel`");

    expect(result.fields).toEqual(["(No column name)", "city"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, city: "Bursa" }, { city: "Izmir" }]);
  });

  test("names an empty key the signature declares", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([{ "": 1, a: 2 }], { signature: { "": "number", a: "number" } });

    const result = await query(session, "SELECT 1 AS ``, 2 AS a");

    expect(result.fields).toEqual(["(No column name)", "a"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, a: 2 }]);
  });

  test("wraps SELECT RAW scalars so the grid gets one honest column", async () => {
    // SELECT RAW / SELECT VALUE return bare scalars, not objects. Handing those
    // through unchanged makes the column union call Object.keys on a string, which
    // yields one column per character index.
    const session = await connectSession();
    queryHandler = () => queryPayload(["Grand Plaza", "Seaside Inn"]);

    const result = await query(session, "SELECT RAW h.name FROM `travel`.`inventory`.`hotel` AS h");

    expect(result.rows).toEqual([{ __value: "Grand Plaza" }, { __value: "Seaside Inn" }]);
    expect(result.fields).toEqual(["__value"]);
  });

  test("wraps null and array rows rather than crashing on them", async () => {
    // A RAW projection of a missing field yields null, and Object.keys(null)
    // throws - the whole request used to fail with a 500.
    const session = await connectSession();
    queryHandler = () => queryPayload([null, [1, 2]]);

    const result = await query(session, "SELECT RAW h.missing FROM `travel`.`inventory`.`hotel` AS h");

    expect(result.rows).toEqual([{ __value: null }, { __value: [1, 2] }]);
    expect(result.fields).toEqual(["__value"]);
  });

  test("reports the mutation count as the row count when a statement returns no rows", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([], { metrics: { elapsedTime: "5ms", executionTime: "4ms", mutationCount: 3 } });

    const result = await query(session, "INSERT INTO `travel`.`_default`.`airline` VALUES ('a', {})");

    expect(result.rowCount).toBe(3);
    expect(result.rows).toEqual([]);
  });

  test("falls back to the measured time when the cluster reports no metrics", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([], { metrics: {} });

    const result = await query(session, "SELECT 1");

    expect(result.executionTimeMs).toBeGreaterThanOrEqual(0);
  });

  test("asks for request_plus so a user always sees their own writes", async () => {
    const session = await connectSession();

    await query(session, "SELECT 1");

    expect(bodyOf("SELECT 1").scan_consistency).toBe("request_plus");
  });

  test("sends the server the time the call has left, and ends the wait at the call's own deadline", async () => {
    const session = await connectSession();
    forgetRequests();

    await query(session, "SELECT 1", callContext(new AbortController().signal, 20_000));

    const timeout = String(bodyOf("SELECT 1").timeout);
    expect(timeout).toMatch(/^\d+ms$/);
    expect(Number.parseInt(timeout, 10)).toBeLessThanOrEqual(20_000);
    expect(Number.parseInt(timeout, 10)).toBeGreaterThan(15_000);

    // A cluster that never answers is left at the call's deadline, as a timeout.
    queryHandler = () => new Written(() => undefined);
    const failure = await failureOf(query(session, "SELECT 2", callContext(AbortSignal.timeout(200), 200)));
    expect(failure.kind).toBe("timeout");
  });

  test("refuses positional parameters, which the manifest does not honour, before anything is sent", async () => {
    const session = await connectSession();
    forgetRequests();

    const failure = await failureOf(
      impl.console.execute(
        session,
        {
          statement: "SELECT * FROM `travel`.`_default`.`airline` WHERE country = $1",
          params: ["France"],
          page: { limit: 100, offset: 0 },
        },
        callContext(),
      ),
    );

    expect(failure).toMatchObject({
      kind: "query",
      message: "Couchbase's console takes no bound parameters, so positional parameters cannot be sent",
    });
    expect(server.requests).toEqual([]);
  });

  test("carries the notices the cluster attached to a completed statement (#273)", async () => {
    // The cluster answers `status: success` and appends advice about the
    // statement it just ran; those notices used to stop at the transport seam,
    // so a user never learned their query had been answered with a caveat.
    const session = await connectSession();
    queryHandler = () =>
      queryPayload([{ id: "hotel::1" }], {
        signature: { id: "string" },
        warnings: [
          { code: 4321, msg: "The index advisor recommends an index on `city`" },
          { code: 3230, msg: "This statement uses a full keyspace scan" },
        ],
      });

    const result = await query(session, "SELECT id FROM `travel`.`inventory`.`hotel`");

    expect(result.warnings).toEqual([
      { code: 4321, message: "The index advisor recommends an index on `city`" },
      { code: 3230, message: "This statement uses a full keyspace scan" },
    ]);
  });

  test("leaves the warnings channel empty when the cluster reported none", async () => {
    const session = await connectSession();
    queryHandler = () => queryPayload([{ id: "hotel::1" }], { signature: { id: "string" } });

    const result = await query(session, "SELECT id FROM `travel`.`inventory`.`hotel`");

    expect(result.warnings).toEqual([]);
  });
});

// ============================================================================
// Error mapping
// ============================================================================

describe("Couchbase error mapping", () => {
  test("error 4000 carries the CREATE PRIMARY INDEX remedy for the quoted keyspace", async () => {
    const session = await connectSession();
    queryHandler = () =>
      errorPayload(
        4000,
        "No index available on keyspace `default`:`travel`.`inventory`.`hotel` that matches your query.",
      );

    const failure = await failureOf(query(session, "SELECT * FROM `travel`.`inventory`.`hotel` LIMIT 10"));

    expect(failure.kind).toBe("query");
    expect(failure.message).toContain("CREATE PRIMARY INDEX ON `travel`.`inventory`.`hotel`");
  });

  test("error 4000 on an unquoted keyspace still produces a runnable remedy", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(4000, "No index available on keyspace travel");

    expect((await failureOf(query(session, "select * from travel"))).message).toContain(
      "CREATE PRIMARY INDEX ON `travel`",
    );
  });

  test("error 4000 without a FROM clause falls back to the pinned bucket", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(4000, "No index available on keyspace");

    expect((await failureOf(query(session, "EXECUTE 'p1'"))).message).toContain("CREATE PRIMARY INDEX ON `travel`");
  });

  test("a missing privilege becomes an authentication error", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(13014, "User does not have credentials to run SELECT queries");

    expect((await failureOf(query(session, "SELECT 1"))).kind).toBe("authentication");
  });

  test("a request timeout becomes a timeout", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(1080, "Timeout 30s exceeded");

    expect(await failureOf(query(session, "SELECT 1"))).toMatchObject({
      kind: "timeout",
      message: "Timeout 30s exceeded",
    });
  });

  test("an unavailable query service becomes a connection error", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(503, "service unavailable");

    expect((await failureOf(query(session, "SELECT 1"))).kind).toBe("connection");
  });

  test("an HTTP-level rejection with no payload still maps by its code", async () => {
    const session = await connectSession();
    queryHandler = () => ({});
    queryHttpCode = 403;

    expect((await failureOf(query(session, "SELECT 1"))).kind).toBe("authentication");
  });

  test("a network fault becomes a connection error", async () => {
    const session = await connectSession();
    networkFailure = true;

    expect((await failureOf(query(session, "SELECT 1"))).kind).toBe("connection");
  });

  test("a cancel of the call becomes a cancellation", async () => {
    const session = await connectSession();
    const cancel = new AbortController();
    queryHandler = () =>
      new Written(() => {
        cancel.abort();
      });

    expect((await failureOf(query(session, "SELECT 1", callContext(cancel.signal)))).kind).toBe("cancelled");
  });

  test("a rejected statement becomes a query error", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(3000, "syntax error - line 1, column 8, near 'SELEC'");

    expect((await failureOf(query(session, "SELEC 1"))).kind).toBe("query");
  });

  test("a statement rejected with no code at all still becomes a query error", async () => {
    const session = await connectSession();
    queryHandler = () => ({ requestID: "req-1", status: "errors" });

    expect((await failureOf(query(session, "SELECT 1"))).kind).toBe("query");
  });
});

// ============================================================================
// Answer bounds: the byte cap and an answer cut short
// ============================================================================

describe("Couchbase answer bounds", () => {
  const TOO_LARGE = `Couchbase request failed: The response exceeded the ${COUCHBASE_RESPONSE_CAP_BYTES}-byte limit for one response, so it was not read to the end`;
  const ENDED_EARLY = "Couchbase request failed: The server ended the response before it was complete";
  let secure: ScriptedServer;
  let ca = "";

  beforeAll(async () => {
    const material = makeTlsMaterial();
    ca = material.ca;
    secure = await startScriptedServer({ tls: material.server });
  }, 60_000);

  afterAll(async () => {
    await secure.close();
  });

  /** Writes a MiB of spaces at a time under backpressure, past the cap, until the client closes the socket. */
  function writePastTheCap(res: ServerResponse): void {
    const pad = Buffer.alloc(1024 * 1024, 0x20);
    let written = 0;
    const pump = () => {
      while (written <= COUCHBASE_RESPONSE_CAP_BYTES && !res.destroyed) {
        written += pad.length;
        if (!res.write(pad)) {
          res.once("drain", pump);
          return;
        }
      }
      if (!res.destroyed) res.end();
    };
    res.writeHead(200, { "content-type": "application/json" });
    pump();
  }

  /**
   * A TLS cluster on one port, the query service included, signed by the test CA: every path answers its fixture
   * except `path`, which answers past the cap (`too-large`), declares 1000 bytes, sends a few and then closes the
   * socket (`fin`), or answers `101 Switching Protocols` and closes the socket (`switch`).
   */
  function tlsCluster(path: string, how: "too-large" | "fin" | "switch"): void {
    secure.route = (request) => {
      if (request.path === path && how === "too-large") return { write: writePastTheCap };
      if (request.path === path && how === "switch") {
        return {
          write: (res) => {
            const raw = "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
            res.socket?.write(raw, () => res.socket?.end());
          },
        };
      }
      if (request.path === path) {
        return {
          write: (res) => {
            res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
            res.write('{"results":[', () => res.socket?.end());
          },
        };
      }
      const answers: Record<string, unknown> = {
        "/pools/default": POOLS,
        [`/pools/default/buckets/${BUCKET}`]: BUCKET_INFO,
        "/pools/default/nodeServices": { nodesExt: [{ hostname: "127.0.0.1", services: { n1qlSSL: secure.port } }] },
        "/query/service": queryPayload([{ id: "hotel::1" }]),
      };
      return { json: answers[request.path] ?? {} };
    };
  }

  function tlsOpen(): Promise<OpenContext> {
    return Promise.resolve(
      openContext({ connection: connection({ port: secure.port }), tls: { mode: "verify-ca", caCert: ca } }),
    );
  }

  test("a TLS cluster whose pools answer passes the cap fails the open, naming the cap", async () => {
    tlsCluster("/pools/default", "too-large");

    const failure = await failureOf(impl.open(await tlsOpen()));

    expect(failure).toMatchObject({ kind: "connection", message: `Failed to connect to Couchbase: ${TOO_LARGE}` });
  });

  test("a TLS query answer past the cap fails as a query error naming the cap", async () => {
    tlsCluster("/query/service", "too-large");
    const session = await openWith(await tlsOpen());

    expect(await failureOf(query(session, "SELECT 1"))).toMatchObject({ kind: "query", message: TOO_LARGE });
  });

  test("a TLS query answer the server closes before it is complete fails as a connection error", async () => {
    tlsCluster("/query/service", "fin");
    const session = await openWith(await tlsOpen());

    expect(await failureOf(query(session, "SELECT 1"))).toMatchObject({ kind: "connection", message: ENDED_EARLY });
  });

  test("a TLS pools answer the server closes before it is complete fails the open by name", async () => {
    tlsCluster("/pools/default", "fin");

    const failure = await failureOf(impl.open(await tlsOpen()));

    expect(failure).toMatchObject({ kind: "connection", message: `Failed to connect to Couchbase: ${ENDED_EARLY}` });
  });

  test("a TLS query answered with a switch of protocols fails as a connection error", async () => {
    tlsCluster("/query/service", "switch");
    const session = await openWith(await tlsOpen());

    const failure = await failureOf(query(session, "SELECT 1"));

    expect(failure.kind).toBe("connection");
    expect(failure.message).toStartWith(
      "Couchbase request failed: The server switched the connection to another protocol",
    );
  });

  test("a plaintext query answer past the cap fails as a query error naming the cap", async () => {
    const session = await connectSession();
    queryHandler = () => new Written(writePastTheCap);

    expect(await failureOf(query(session, "SELECT 1"))).toMatchObject({ kind: "query", message: TOO_LARGE });
  });
});

// ============================================================================
// Monitoring
// ============================================================================

describe("Couchbase monitoring", () => {
  test("the overview combines cluster, bucket and catalog counts", async () => {
    const overview = await panels(await connectSession()).overview();

    expect(overview.version).toBe("8.0.2-5503-community");
    expect(overview.uptime).toBe("45.37m");
    expect(overview.activeConnections).toBe(55);
    expect(overview.maxConnections).toBe(65536);
    expect(overview.databaseSizeBytes).toBe(17581056);
    expect(overview.databaseSize).toBe("16.77 MB");
    expect(overview.tableCount).toBe(4);
    expect(overview.indexCount).toBe(3);
    expect(overview.startTime).toBeInstanceOf(Date);
  });

  test("the overview degrades to zeros when every source is denied", async () => {
    const session = await connectSession();
    stubManage("/pools/default", {}, 403);
    queryHandler = () => errorPayload(13014, "User does not have credentials");

    const overview = await panels(session).overview();

    expect(overview.version).toBe("unknown");
    expect(overview.activeConnections).toBe(0);
    expect(overview.databaseSizeBytes).toBe(0);
    expect(overview.tableCount).toBe(0);
    expect(overview.indexCount).toBe(0);
  });

  test("the performance panel derives the hit ratio from the miss rate", async () => {
    const performance = await panels(await connectSession()).performance();

    expect(performance.cacheHitRatio).toBe(97.5);
    expect(performance.queriesPerSecond).toBe(4);
    expect(performance.bufferPoolUsage).toBe(14.6);
  });

  // This test used to be named "reports zero rather than a perfect score when
  // denied" and asserted three zeroes - it is what protected the fabrication. A
  // denied stats read measures nothing, and 0 is not nothing: the cache-ratio
  // threshold rates 0% as red-critical, so the panel invented an incident on a
  // healthy cluster whose statistics the user simply may not read.
  test("the performance panel omits every metric when the stats read is denied", async () => {
    const session = await connectSession();
    stubManage(`/pools/default/buckets/${BUCKET}`, {}, 403);

    const performance = await panels(session).performance();

    expect("cacheHitRatio" in performance).toBe(false);
    expect("queriesPerSecond" in performance).toBe(false);
    expect("bufferPoolUsage" in performance).toBe(false);
  });

  test("the performance panel keeps a measured zero, which is a real reading", async () => {
    const session = await connectSession();
    // A cluster nobody has touched: no misses (so a perfect hit ratio), no
    // operations in the last sample, and an empty quota.
    // Bucket info first: `stubManage` unshifts and the matcher is a substring, so
    // the narrower `/stats` stub has to be registered last to win.
    stubManage(`/pools/default/buckets/${BUCKET}`, { ...BUCKET_INFO, basicStats: { quotaPercentUsed: 0 } });
    stubManage(`/pools/default/buckets/${BUCKET}/stats`, {
      op: { samples: { ep_cache_miss_rate: [0, 0, 0], cmd_get: [0], cmd_set: [0] } },
    });

    const performance = await panels(session).performance();

    expect(performance.cacheHitRatio).toBe(100);
    expect(performance.queriesPerSecond).toBe(0);
    expect(performance.bufferPoolUsage).toBe(0);
  });

  test("the performance panel omits only what the sample set is missing", async () => {
    const session = await connectSession();
    // A bucket whose KV series are absent (a memcached bucket publishes no `ep_*`
    // stats at all) while the quota the bucket endpoint reports is still readable.
    stubManage(`/pools/default/buckets/${BUCKET}/stats`, { op: { samples: { curr_connections: [55] } } });

    const performance = await panels(session).performance();

    expect("cacheHitRatio" in performance).toBe(false);
    expect("queriesPerSecond" in performance).toBe(false);
    expect(performance.bufferPoolUsage).toBe(14.6);
  });

  test("the performance panel counts a half-published operation pair", async () => {
    const session = await connectSession();
    stubManage(`/pools/default/buckets/${BUCKET}/stats`, {
      op: { samples: { ep_cache_miss_rate: [1.5], cmd_get: [7] } },
    });

    const performance = await panels(session).performance();

    expect(performance.cacheHitRatio).toBe(98.5);
    expect(performance.queriesPerSecond).toBe(7);
  });

  test("the slow queries panel reads system:completed_requests", async () => {
    const slow = await panels(await connectSession()).slowQueries(5);

    expect(slow).toHaveLength(1);
    expect(slow[0].queryId).toBe("2c95157c");
    expect(slow[0].totalTime).toBe(4411);
    expect(slow[0].avgTime).toBe(4411);
    expect(slow[0].rows).toBe(1);
    expect(bodyOf("system:completed_requests").args).toEqual([5]);
  });

  test("the slow queries panel is empty when the Query System Catalog role is missing", async () => {
    const session = await connectSession();
    queryHandler = () =>
      errorPayload(13014, "User does not have credentials to run queries on system:completed_requests");

    expect(await panels(session).slowQueries()).toEqual([]);
  });

  test("the active sessions panel reads system:active_requests", async () => {
    const sessions = await panels(await connectSession()).activeSessions(7);

    expect(sessions).toHaveLength(1);
    expect(sessions[0].pid).toBe("8a45dcda");
    expect(sessions[0].user).toBe("builtin:Administrator");
    expect(sessions[0].database).toBe(BUCKET);
    expect(sessions[0].state).toBe("running");
    expect(sessions[0].clientAddr).toBe("172.17.0.1:41136");
    expect(sessions[0].durationMs).toBe(1);
    expect(bodyOf("system:active_requests").args).toEqual([7]);
  });

  test("the active sessions panel is empty when the system keyspace is denied", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(13014, "User does not have credentials");

    expect(await panels(session).activeSessions()).toEqual([]);
  });

  test("the tables panel reports the bucket, the only cheap granularity", async () => {
    const stats = await panels(await connectSession()).tables();

    expect(stats).toHaveLength(1);
    expect(stats[0].tableName).toBe(BUCKET);
    expect(stats[0].rowCount).toBe(7);
    expect(stats[0].totalSizeBytes).toBe(17581056);
  });

  test("the bucket's row carries one size measure, the one the overview publishes", async () => {
    // The Tables tab prints this row's `tableSize` and the Storage tab divides its
    // `totalSize` by `overview.databaseSizeBytes`. `basicStats.dataUsed` and
    // `basicStats.diskUsed` are different measures, so one bucket used to read two sizes at
    // once: 1.57 MB on the Tables tab against 16.86 MB, "100% of DB", on the Storage tab
    // (measured on Couchbase 8.0.2 CE). Both fields now carry `diskUsed`, which is what the
    // overview and the storage panel publish, so the three agree and the share divides the
    // bucket's own bytes by themselves.
    const session = await connectSession();

    const stats = await panels(session).tables();
    const overview = await panels(session).overview();

    expect(stats).toHaveLength(1);
    const databaseSizeBytes = overview.databaseSizeBytes ?? 0;
    // Pinned, so the two comparisons below are not two absences agreeing with each other.
    expect(databaseSizeBytes).toBe(17581056);
    expect(stats[0].tableSizeBytes).toBe(databaseSizeBytes);
    expect(stats[0].totalSizeBytes).toBe(databaseSizeBytes);
    // Both printed sizes are the same figure, on the tab that prints either one.
    expect(stats[0].tableSize).toBe("16.77 MB");
    expect(stats[0].totalSize).toBe("16.77 MB");
    // The fixture still carries `basicStats.dataUsed`, and it is deliberately not the figure
    // this row publishes (1814878 against `diskUsed` 17581056).
    expect(stats[0].tableSizeBytes).not.toBe(BUCKET_INFO.basicStats.dataUsed);
  });

  test("the tables panel is empty when the bucket endpoint is denied", async () => {
    const session = await connectSession();
    stubManage(`/pools/default/buckets/${BUCKET}`, {}, 403);

    expect(await panels(session).tables()).toEqual([]);
  });

  test("the indexes panel joins system:indexes with the index service samples", async () => {
    const stats = await panels(await connectSession()).indexes();

    expect(stats).toHaveLength(2);
    expect(stats[0]).toEqual({
      schemaName: "_default",
      tableName: "airline",
      indexName: "#primary",
      indexType: "gsi",
      columns: [],
      isUnique: true,
      isPrimary: true,
      // The index service publishes no `data_size` series for this index, and
      // "0 B" claimed an empty index where nothing was measured at all.
      indexSize: "N/A",
      scans: 0,
    });
    expect(stats[1].columns).toEqual(["city"]);
    expect(stats[1].isPrimary).toBe(false);
    expect(stats[1].indexSizeBytes).toBe(4096);
    expect(stats[1].scans).toBe(7);
  });

  test("the indexes panel is empty when system:indexes is denied", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(13014, "User does not have credentials");

    expect(await panels(session).indexes()).toEqual([]);
  });

  test("the storage panel reports disk usage and the RAM quota", async () => {
    const storage = await panels(await connectSession()).storage();

    expect(storage).toHaveLength(2);
    expect(storage[0]).toEqual({
      name: "Data",
      location: BUCKET,
      size: "16.77 MB",
      sizeBytes: 17581056,
    });
    expect(storage[1].sizeBytes).toBe(268435456);
    expect(storage[1].usagePercent).toBe(14.6);
  });

  test("the storage panel is empty when the bucket endpoint is denied", async () => {
    const session = await connectSession();
    stubManage(`/pools/default/buckets/${BUCKET}`, {}, 403);

    expect(await panels(session).storage()).toEqual([]);
  });

  test("health composes the degrading sources", async () => {
    const session = await connectSession();

    const health = await impl.health(session, callContext());

    expect(health.activeConnections).toBe(55);
    expect(health.databaseSize).toBe("16.77 MB");
    expect(health.cacheHitRatio).toBe("97.5");
    expect(health.slowQueries[0].avgTime).toBe("4411ms");
    expect(health.activeSessions[0].pid).toBe("8a45dcda");
  });

  test("every panel survives a user who can read nothing", async () => {
    const session = await connectSession();
    stubManage("/pools/default", {}, 403);
    queryHandler = () => errorPayload(13014, "User does not have credentials");
    const read = panels(session);

    expect(await read.slowQueries()).toEqual([]);
    expect(await read.activeSessions()).toEqual([]);
    expect(await read.tables()).toEqual([]);
    expect(await read.indexes()).toEqual([]);
    expect(await read.storage()).toEqual([]);
    // Nothing was readable, so the panel is told there is no ratio and renders
    // "Not measured" instead of a red 0%.
    expect("cacheHitRatio" in (await read.performance())).toBe(false);
    expect((await impl.health(session, callContext())).cacheHitRatio).toBe("N/A");
  });
});

// ============================================================================
// Maintenance
// ============================================================================

describe("Couchbase maintenance", () => {
  test("analyze runs UPDATE STATISTICS for the keyspace", async () => {
    const result = await maintenance(await connectSession(), "analyze", "inventory.hotel");

    expect(result.success).toBe(true);
    expect(bodyOf("UPDATE STATISTICS").statement).toBe("UPDATE STATISTICS FOR `travel`.`inventory`.`hotel` INDEX ALL");
  });

  test("the analyze reply names the keyspace that was touched, not the bare target", async () => {
    // The statement addresses three segments, so a reply naming only the target could report
    // `travel` - the BUCKET - after touching only its default collection (#1091 review).
    const result = await maintenance(await connectSession(), "analyze", "inventory.hotel");

    expect(result.message).toBe("Updated statistics for `travel`.`inventory`.`hotel`");
    expect(result.executionTime).toBeGreaterThanOrEqual(0);
  });

  test("analyze addresses `_default`.`_default` when the bucket row sends its bucket as the container", async () => {
    // The only Tables row this provider has is the bucket-level one, whose `schemaName` AND
    // `tableName` are both the bucket (the tables panel). Reading the container as a scope
    // built `travel`.`travel`.`travel`, which is no keyspace at all; what that row addresses
    // is the default collection, the placement `resolveKeyspaceOf()` gives it (#1091 review).
    const result = await maintenance(await connectSession(), "analyze", BUCKET, BUCKET);

    expect(result.success).toBe(true);
    expect(bodyOf("UPDATE STATISTICS").statement).toBe(
      "UPDATE STATISTICS FOR `travel`.`_default`.`_default` INDEX ALL",
    );
  });

  test("any other container is used as the scope rather than parsed out of the name", async () => {
    const result = await maintenance(await connectSession(), "analyze", "hotel", "inventory");

    expect(result.success).toBe(true);
    expect(bodyOf("UPDATE STATISTICS").statement).toBe("UPDATE STATISTICS FOR `travel`.`inventory`.`hotel` INDEX ALL");
  });

  test("the bucket as a container places a bare collection in the default scope", async () => {
    // The flattening rule: a bare collection name IS a `_default` scope collection
    // (`keyspaceDisplayName`), so a container that adds no scope keeps that reading.
    const result = await maintenance(await connectSession(), "analyze", "hotel", BUCKET);

    expect(result.success).toBe(true);
    expect(bodyOf("UPDATE STATISTICS").statement).toBe("UPDATE STATISTICS FOR `travel`.`_default`.`hotel` INDEX ALL");
  });

  test("a bare target with no container keeps the `_default` scope reading", async () => {
    await maintenance(await connectSession(), "analyze", "hotel");

    expect(bodyOf("UPDATE STATISTICS").statement).toBe("UPDATE STATISTICS FOR `travel`.`_default`.`hotel` INDEX ALL");
  });

  test("quotes a container and a target that carry a backtick", async () => {
    const result = await maintenance(await connectSession(), "analyze", "hot`el", "inv`entory");

    expect(result.success).toBe(true);
    expect(bodyOf("UPDATE STATISTICS").statement).toBe(
      "UPDATE STATISTICS FOR `travel`.`inv``entory`.`hot``el` INDEX ALL",
    );
  });

  test("reindex resolves the bucket row's deferred indexes at the default collection", async () => {
    const session = await connectSession();
    deferredIndexRows = [{ index_name: "idx_city" }];

    const result = await maintenance(session, "reindex", BUCKET, BUCKET);

    expect(result.success).toBe(true);
    expect(bodyOf("BUILD INDEX").statement).toBe("BUILD INDEX ON `travel`.`_default`.`_default`(`idx_city`)");
    expect(bodyOf("deferred").args).toEqual(["travel", "_default", "_default"]);
  });

  test("analyze surfaces the Community Edition rejection verbatim", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(3230, "'Update Statistics' is an enterprise level feature.");

    const result = await maintenance(session, "analyze", "inventory.hotel");

    expect(result.success).toBe(false);
    expect(result.message).toBe("'Update Statistics' is an enterprise level feature.");
  });

  test("analyze without a target is refused", async () => {
    const failure = await failureOf(maintenance(await connectSession(), "analyze"));

    expect(failure).toMatchObject({ kind: "query", message: 'The "analyze" operation requires a target' });
  });

  test("reindex builds the deferred indexes of the keyspace", async () => {
    const session = await connectSession();
    deferredIndexRows = [{ index_name: "idx_city" }, { index_name: "idx_name" }, { index_name: 42 }];

    const result = await maintenance(session, "reindex", "inventory.hotel");

    expect(result.success).toBe(true);
    expect(bodyOf("BUILD INDEX").statement).toBe("BUILD INDEX ON `travel`.`inventory`.`hotel`(`idx_city`, `idx_name`)");
    expect(result.message).toContain("2");
  });

  test("reindex reports when nothing is deferred", async () => {
    const result = await maintenance(await connectSession(), "reindex", "inventory.hotel");

    expect(result.success).toBe(true);
    expect(result.message).toContain("No deferred");
    expect(queryBodies().some((body) => String(body.statement).startsWith("BUILD INDEX"))).toBe(false);
  });

  test("kill deletes the row from system:active_requests", async () => {
    const result = await maintenance(await connectSession(), "kill", "8a45dcda");

    expect(result.success).toBe(true);
    expect(bodyOf("DELETE FROM system:active_requests").args).toEqual(["8a45dcda"]);
  });

  test("an operation Couchbase has no equivalent for is refused", async () => {
    const failure = await failureOf(maintenance(await connectSession(), "vacuum", "inventory.hotel"));

    expect(failure.kind).toBe("query");
    expect(failure.message).toMatch(/vacuum/);
  });

  test("a rejected maintenance statement is mapped like any other failure", async () => {
    const session = await connectSession();
    queryHandler = () => errorPayload(13014, "User does not have credentials");

    expect((await failureOf(maintenance(session, "kill", "8a45dcda"))).kind).toBe("authentication");
  });
});

// ============================================================================
// Object surface (#789)
//
// The rows below are EXACTLY what a live Couchbase Server 8.0.2 Community node
// running tests/fixtures/docker/couchbase-init/01-object-fixture.sh answers, re-aliased onto
// the projections `objects.ts` asks for. Every count in this block is that
// fixture's, so a claim here is re-measurable rather than invented.
//
// THE FAKE DISPATCHES ON STATEMENT CONTENT (standing ruling 5b), so a change to
// a statement is invisible to a behavioural assertion unless the statement text
// is itself asserted. The statement-text block below is what pins the parts a
// behavioural assertion cannot see, and the report sizes the gap by naming the
// mutations that survive without it.
// ============================================================================

const OBJECT_BUCKET_ROWS = [{ bucket_name: BUCKET }];

// `_system` is already excluded by the statement's own predicate, so it is not
// here; `_default` IS here, which is the whole reason system:all_scopes is read
// instead of system:scopes.
const OBJECT_SCOPE_ROWS = [{ scope_name: "_default" }, { scope_name: "inventory" }];

const OBJECT_COLLECTION_ROWS = [
  // The pre-scopes bucket-level row: no `bucket` and no `scope` field at all, and
  // `name` is the BUCKET's name. It is `_default`.`_default`, not a collection
  // called `travel`.
  { object_name: BUCKET },
  { bucket_id: BUCKET, scope_id: "_default", object_name: "bookings" },
  // The SAME collection name in the other scope. A collection name is unique per scope,
  // not per bucket, so a read that filtered a collection's indexes on the name alone would
  // hand this one `inventory`.`airline`'s.
  { bucket_id: BUCKET, scope_id: "_default", object_name: "airline" },
  { bucket_id: BUCKET, scope_id: "inventory", object_name: "hotel" },
  { bucket_id: BUCKET, scope_id: "inventory", object_name: "airline" },
];

const OBJECT_INDEX_ROWS = [
  // The bucket-level primary index, same pre-scopes row shape as above. A PRIMARY index
  // carries an EMPTY `index_key`: it keys the document key itself.
  { collection_id: BUCKET, object_name: "#primary", index_key: [], is_primary: true },
  // One index NAME on the two same-named collections of two scopes, over DIFFERENT keys,
  // so a scope-blind filter reports the wrong keys and not merely the wrong count.
  { bucket_id: BUCKET, scope_id: "_default", collection_id: "airline", object_name: "ix_name", index_key: ["`code`"] },
  { bucket_id: BUCKET, scope_id: "inventory", collection_id: "hotel", object_name: "ix_name", index_key: ["`name`"] },
  { bucket_id: BUCKET, scope_id: "inventory", collection_id: "airline", object_name: "ix_name", index_key: ["`name`"] },
  {
    bucket_id: BUCKET,
    scope_id: "inventory",
    collection_id: "airline",
    object_name: "#primary",
    index_key: [],
    is_primary: true,
  },
];

/**
 * The `definition` sub-document of a `system:functions` row, captured verbatim from
 * Couchbase Server 8.0.2 Community on 2026-09-13 (#789).
 *
 * `text` is the body AS AUTHORED and `expression` is the engine's normalisation of it: the
 * fixture typed `price - (price * pct / 100)` and the cluster answered that string in
 * `text` beside `(`price` - ((`price` * `pct`) / 100))` in `expression`. That difference is
 * the measurement behind `origin: "stored"`, and it is in the double so a read switched to
 * `expression` answers a DIFFERENT string rather than the same one.
 */
function inlineDefinition(text: string, expression: string, parameters: string[]): Record<string, unknown> {
  return { "#language": "inline", expression, parameters, text };
}

const OBJECT_FUNCTION_ROWS = [
  // GLOBAL: it belongs to the `default:` namespace, above every bucket, so it has
  // no container in a bucket/scope tree and must never be listed.
  {
    identity: { name: "celsius", namespace: "default", type: "global" },
    definition: inlineDefinition("(f - 32) / 1.8", "((`f` - 32) / 1.8)", ["f"]),
  },
  // Another bucket's scope function. The statement reads the whole namespace, so the
  // bucket is matched in code and this row is what makes that check killable. Its body
  // differs from every travel body, so a source read that lost the bucket comparison
  // answers this string rather than merely the same one by luck.
  {
    identity: { bucket: "other", scope: "inventory", name: "discount", namespace: "default", type: "scope" },
    definition: inlineDefinition("price * 0", "(`price` * 0)", ["price"]),
  },
  {
    identity: { bucket: BUCKET, scope: "_default", name: "discount", namespace: "default", type: "scope" },
    definition: inlineDefinition("x / 2", "(`x` / 2)", ["x"]),
  },
  {
    identity: { bucket: BUCKET, scope: "inventory", name: "discount", namespace: "default", type: "scope" },
    definition: inlineDefinition("price - (price * pct / 100)", "(`price` - ((`price` * `pct`) / 100))", [
      "price",
      "pct",
    ]),
  },
];

/**
 * INFER answers, keyed by the exact keyspace the statement names (#789).
 *
 * The bulk column read issues one INFER per described collection, and a fake answering ONE
 * canned flavour array whatever the statement said could not tell a read that attributes
 * each answer to its own collection from one that hands every collection the first
 * collection's fields. Only the keyspaces below differ from the default; everything else
 * still gets `OBJECT_INFER_FLAVOURS`, so the tests written before this map are untouched.
 */
const OBJECT_INFER_BY_KEYSPACE: Record<string, unknown[]> = {
  // `_default`.`airline`, the same collection NAME in the other scope, with fields of its
  // own: a bulk read that sampled by name would give it `inventory`.`airline`'s.
  // `~meta` rides along on every live INFER answer and is what `__id` is derived from, so
  // it is here too: a double that dropped it would let a read that loses the document key
  // pass.
  "`travel`.`_default`.`airline`": [
    {
      "#docs": 1,
      Flavor: "",
      properties: { code: { type: "string", "%docs": 100 }, "~meta": { properties: { id: { type: "string" } } } },
    },
  ],
  "`travel`.`_default`.`bookings`": [
    {
      "#docs": 1,
      Flavor: "",
      properties: { guest: { type: "string", "%docs": 100 }, "~meta": { properties: { id: { type: "string" } } } },
    },
  ],
};

const OBJECT_INFER_FLAVOURS = [
  {
    "#docs": 2,
    Flavor: "",
    properties: {
      name: { type: "string", "%docs": 100 },
      country: { type: "string", "%docs": 100 },
      fleet: { type: "number", "%docs": 100 },
      "~meta": { properties: { id: { type: "string" } } },
    },
  },
];

/** The object-surface reads, layered over the schema-explorer routing above. */
function objectQueryPayload(statement: string): unknown {
  if (statement.startsWith("INFER")) {
    for (const [keyspace, flavours] of Object.entries(OBJECT_INFER_BY_KEYSPACE)) {
      if (statement.includes(keyspace)) return queryPayload([flavours]);
    }
    return queryPayload([OBJECT_INFER_FLAVOURS]);
  }
  if (statement.includes("system:buckets")) return queryPayload(OBJECT_BUCKET_ROWS);
  if (statement.includes("system:all_scopes")) return queryPayload(OBJECT_SCOPE_ROWS);
  if (statement.includes("system:functions")) return queryPayload(OBJECT_FUNCTION_ROWS);
  if (statement.includes("object_name")) {
    return statement.includes("system:indexes")
      ? queryPayload(OBJECT_INDEX_ROWS)
      : queryPayload(OBJECT_COLLECTION_ROWS);
  }
  return defaultQueryPayload(statement);
}

describe("Couchbase object tree (#789)", () => {
  let session: CouchbaseSession;
  let objects: ReturnType<typeof tree>;

  /** The kind of `id` the manifest's model states. */
  function kindOf(id: string): ComposedObjectKind {
    const kind = COUCHBASE_OBJECT_MODEL.objectKinds.find((candidate) => candidate.id === id);
    if (kind === undefined) throw new Error(`the manifest states no kind ${id}`);
    return kind;
  }

  beforeEach(async () => {
    queryHandler = objectQueryPayload;
    session = await connectSession();
    objects = tree(session);
    forgetRequests();
  });

  test("declares hasColumns on collection alone, and answers columns that match the declaration", async () => {
    // The model the manifest states, which is the one the tree consults.
    const kinds = COUCHBASE_OBJECT_MODEL.objectKinds;
    expect(kinds.filter((kind) => kind.hasColumns).map((kind) => kind.id)).toEqual(["collection"]);

    // A SEEDED NON-EMPTY collection, deliberately: `hotel` and `bookings` are empty in the
    // fixture and an INFER over an empty collection answers error 7014 and no column at all
    // (the "6a.7 `describeObject`" section of docs/providers/couchbase.md), so either of those would fail a correct provider
    // for a fixture reason rather than a declaration one.
    const collection = await objects.describe([BUCKET, "inventory", "airline"], "collection");
    expect(collection.columns.length).toBeGreaterThan(0);
    for (const column of collection.columns) {
      // Both fields, because the tree feeds `column.name` to a `replaceAll` and draws
      // `column.type` in the trailing slot: a non-string in either is a throw, not a gap.
      expect(typeof column.name).toBe("string");
      expect(column.name.trim()).not.toBe("");
      expect(typeof column.type).toBe("string");
      expect(column.type.trim()).not.toBe("");
    }

    // `function` declares nothing, so its object row is a LEAF and the tree derives no read
    // for it. `describeObject` must agree by answering no column.
    const fn = await objects.describe([BUCKET, "inventory", "discount"], "function");
    expect(fn.columns).toEqual([]);
  });

  // --------------------------------------------------------------------------
  // listContainers
  // --------------------------------------------------------------------------

  test("lists buckets at level 0 and marks the connection's own", async () => {
    expect(await objects.containers()).toEqual([{ path: [BUCKET], name: BUCKET, level: 0, isSessionDefault: true }]);
  });

  test("lists a bucket's scopes and marks _default as the session's", async () => {
    // Standing ruling 5a2: a two-level engine that marked `isSessionDefault` only on
    // the bucket would leave first paint opening the bucket and stopping, having read
    // no counts at all.
    expect(await objects.containers([BUCKET])).toEqual([
      { path: [BUCKET, "_default"], name: "_default", level: 1, isSessionDefault: true },
      { path: [BUCKET, "inventory"], name: "inventory", level: 1, isSessionDefault: false },
    ]);
  });

  test("reads a parent as a tree cursor, so a bucket lists its scopes when only exact addresses are declared", async () => {
    // `containerPathShapes` governs the paths an object read ADDRESSES. A listing parent is
    // not one: `[bucket]` is where the tree is, so an address check would refuse it here.
    const exact: ComposedObjectModel = { ...COUCHBASE_OBJECT_MODEL, containerPathShapes: "exact" };
    expect((await listContainers(readerOf(session), exact, [BUCKET])).map((container) => container.path)).toEqual([
      [BUCKET, "_default"],
      [BUCKET, "inventory"],
    ]);
  });

  test("marks no scope of another bucket as the session default", async () => {
    const containers = await objects.containers(["other"]);
    expect(containers.map((container) => container.isSessionDefault)).toEqual([false, false]);
  });

  test("answers nothing below the deepest declared level without a round trip", async () => {
    forgetRequests();
    expect(await objects.containers([BUCKET, "inventory"])).toEqual([]);
    expect(queryBodies()).toEqual([]);
  });

  // --------------------------------------------------------------------------
  // countObjects and listObjects
  // --------------------------------------------------------------------------

  test("counts the whole bucket, including the pre-scopes bucket-level rows", async () => {
    expect(await objects.count([BUCKET])).toEqual({
      collection: { count: 5 },
      function: { count: 2 },
      index: { count: 5 },
    });
  });

  test("counts one scope", async () => {
    expect(await objects.count([BUCKET, "inventory"])).toEqual({
      collection: { count: 2 },
      function: { count: 1 },
      index: { count: 3 },
    });
    expect(await objects.count([BUCKET, "_default"])).toEqual({
      collection: { count: 3 },
      function: { count: 1 },
      index: { count: 2 },
    });
  });

  test("places the bucket-level keyspace row in _default._default rather than in a collection named after the bucket", async () => {
    const collections = await objects.list([BUCKET, "_default"], "collection");
    expect(collections.map((object) => object.path)).toEqual([
      [BUCKET, "_default", "_default"],
      [BUCKET, "_default", "airline"],
      [BUCKET, "_default", "bookings"],
    ]);
    // The DISPLAY name of the bucket-level row is `_default`, not `travel`.
    expect(collections[0].name).toBe("_default");
  });

  test("addresses an index through its collection, so one name on two collections is two paths", async () => {
    const indexes = await objects.list([BUCKET, "inventory"], "index");
    expect(indexes.map((object) => object.path)).toEqual([
      [BUCKET, "inventory", "airline", "#primary"],
      [BUCKET, "inventory", "airline", "ix_name"],
      [BUCKET, "inventory", "hotel", "ix_name"],
    ]);
  });

  test("excludes a global function, which belongs to the namespace above every bucket", async () => {
    const functions = await objects.list([BUCKET], "function");
    expect(functions.map((object) => object.path)).toEqual([
      [BUCKET, "_default", "discount"],
      [BUCKET, "inventory", "discount"],
    ]);
    expect(functions.map((object) => object.name)).toEqual(["discount", "discount"]);
  });

  test("seeds every declared kind at zero so an empty scope keeps its folders", async () => {
    queryHandler = (statement) =>
      statement.includes("system:buckets") || statement.includes("system:all_scopes")
        ? objectQueryPayload(statement)
        : queryPayload([]);
    expect(await objects.count([BUCKET])).toEqual({
      collection: { count: 0 },
      function: { count: 0 },
      index: { count: 0 },
    });
  });

  test("carries the cluster's own sentence for a refused catalog read rather than a zero nobody measured", async () => {
    queryHandler = () => errorPayload(13014, "User does not have credentials to run queries");
    const counts = await objects.count([BUCKET]);
    expect(counts).toEqual({
      collection: { unavailable: expect.stringContaining("credentials") },
      function: { unavailable: expect.stringContaining("credentials") },
      index: { unavailable: expect.stringContaining("credentials") },
    });
  });

  test("never counts a kind the declaration does not carry", async () => {
    const functionsOnly: ComposedObjectModel = { ...COUCHBASE_OBJECT_MODEL, objectKinds: [kindOf("function")] };
    expect(await countObjects(readerOf(session), functionsOnly, [BUCKET])).toEqual({ function: { count: 2 } });
  });

  test("refuses a container path of the wrong shape rather than answering an empty bucket", async () => {
    await expect(objects.count([])).rejects.toThrow(/container path is \[bucket\] or \[bucket, scope\]/);
    await expect(objects.count([BUCKET, "inventory", "airline"])).rejects.toThrow(
      /container path is \[bucket\] or \[bucket, scope\]/,
    );
  });

  test("refuses a kind this engine does not declare", async () => {
    await expect(objects.list([BUCKET], "view")).rejects.toThrow(/declares no object kind "view"/);
    await expect(objects.describe([BUCKET, "_default", "v"], "view")).rejects.toThrow(/declares no object kind "view"/);
  });

  // --------------------------------------------------------------------------
  // describeObject
  // --------------------------------------------------------------------------

  test("describes a collection with its inferred fields and its own indexes", async () => {
    const detail = await objects.describe([BUCKET, "inventory", "airline"], "collection");

    expect(detail.path).toEqual([BUCKET, "inventory", "airline"]);
    expect(detail.columns.map((column) => column.name)).toEqual(["__id", "country", "fleet", "name"]);
    expect(detail.columns[0].isPrimary).toBe(true);
    expect(detail.indexes).toEqual([
      { name: "#primary", columns: ["META().id"], unique: true },
      { name: "ix_name", columns: ["name"], unique: false },
    ]);
    // SQL++ has no referential constraint at all, which is the same measurement
    // behind `declaresForeignKeys: false`.
    expect(detail.foreignKeys).toEqual([]);
  });

  test("describes an empty collection as a collection with no columns rather than failing", async () => {
    // INFER answers error 7014, "No documents found, unable to infer schema", on an
    // empty collection. That is an ordinary state and the fixture leaves `hotel`
    // empty so it stays measured.
    queryHandler = (statement) =>
      statement.startsWith("INFER")
        ? errorPayload(7014, "No documents found, unable to infer schema")
        : objectQueryPayload(statement);
    const detail = await objects.describe([BUCKET, "inventory", "hotel"], "collection");
    expect(detail.columns).toEqual([]);
    expect(detail.indexes).toEqual([{ name: "ix_name", columns: ["name"], unique: false }]);
  });

  test("an index row that carries no index_key is described with no columns of its own, not refused", async () => {
    // Every measured server sends the field, empty on a primary index; a row without it is read the same way.
    queryHandler = (statement) =>
      statement.includes("object_name") && statement.includes("system:indexes")
        ? queryPayload([
            {
              bucket_id: BUCKET,
              scope_id: "inventory",
              collection_id: "hotel",
              object_name: "ix_bare",
              is_primary: false,
            },
          ])
        : objectQueryPayload(statement);
    const detail = await objects.describe([BUCKET, "inventory", "hotel"], "collection");
    expect(detail.indexes).toEqual([{ name: "ix_bare", columns: [], unique: false }]);
  });

  test("keeps two same-named collections of two scopes apart when reading their indexes", async () => {
    // `airline` exists in BOTH `_default` and `inventory`, each with its own `ix_name`
    // over a different key. A filter on the collection name alone answers the same two
    // indexes for both and would put `inventory`'s key on `_default`'s collection.
    const inDefault = await objects.describe([BUCKET, "_default", "airline"], "collection");
    expect(inDefault.indexes).toEqual([{ name: "ix_name", columns: ["code"], unique: false }]);

    const inInventory = await objects.describe([BUCKET, "inventory", "airline"], "collection");
    expect(inInventory.indexes).toEqual([
      { name: "#primary", columns: ["META().id"], unique: true },
      { name: "ix_name", columns: ["name"], unique: false },
    ]);
  });

  test("describes a function and an index without claiming columns neither has", async () => {
    const fn = await objects.describe([BUCKET, "inventory", "discount"], "function");
    expect(fn).toEqual({ path: [BUCKET, "inventory", "discount"], columns: [], indexes: [], foreignKeys: [] });

    const index = await objects.describe([BUCKET, "inventory", "airline", "ix_name"], "index");
    expect(index).toEqual({
      path: [BUCKET, "inventory", "airline", "ix_name"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
  });

  test("refuses an object path of the wrong depth for its kind", async () => {
    await expect(objects.describe([BUCKET, "airline"], "collection")).rejects.toThrow(
      /"collection" path is \[bucket, scope, name\]/,
    );
    // An index carries the collection it is attached to, so its path is one longer.
    await expect(objects.describe([BUCKET, "inventory", "ix_name"], "index")).rejects.toThrow(
      /"index" path is \[bucket, scope, collection, name\]/,
    );
  });

  // --------------------------------------------------------------------------
  // describeObjects, the bulk column read (#789)
  // --------------------------------------------------------------------------

  /** Every statement the fake was sent since the last reset, in order. */
  function statementsIssued(): string[] {
    return queryBodies().map((body) => String(body.statement));
  }

  /** The keyspace each INFER named, in the order the statements were sent. */
  function inferredKeyspaces(): string[] {
    return statementsIssued()
      .filter((statement) => statement.startsWith("INFER"))
      .map((statement) => statement.replace(/^INFER /, "").replace(/ WITH .*$/, ""));
  }

  test("describes a whole folder with ONE index read and one INFER per described collection", async () => {
    forgetRequests();
    const batch = await objects.describeMany([BUCKET], "collection");

    expect(batch.details.map((detail) => detail.path)).toEqual([
      [BUCKET, "_default", "_default"],
      [BUCKET, "_default", "airline"],
      [BUCKET, "_default", "bookings"],
      [BUCKET, "inventory", "airline"],
      [BUCKET, "inventory", "hotel"],
    ]);
    expect(batch.truncated).toBeUndefined();

    // ONE system:indexes read for the whole batch, where `describeObject` issues that same
    // whole-bucket statement once per object: five objects cost two catalog statements
    // here and ten there. The INFER count is irreducible - measured on 8.0.2, INFER takes
    // exactly one keyspace - so it is asserted rather than hidden.
    const catalog = statementsIssued().filter((statement) => !statement.startsWith("INFER"));
    expect(catalog.filter((statement) => statement.includes("system:indexes"))).toHaveLength(1);
    expect(catalog.filter((statement) => statement.includes("system:keyspaces"))).toHaveLength(1);
    expect(inferredKeyspaces()).toEqual([
      "`travel`.`_default`.`_default`",
      "`travel`.`_default`.`airline`",
      "`travel`.`_default`.`bookings`",
      "`travel`.`inventory`.`airline`",
      "`travel`.`inventory`.`hotel`",
    ]);
  });

  test("gives each collection its OWN columns and its OWN indexes", async () => {
    const batch = await objects.describeMany([BUCKET], "collection");
    const of = (scope: string, name: string) =>
      batch.details.find((detail) => detail.path[1] === scope && detail.path[2] === name)!;

    // `airline` exists in both scopes. Sampling or filtering by the collection NAME alone
    // hands one of them the other's fields and the other's index keys.
    expect(of("_default", "airline").columns.map((column) => column.name)).toEqual(["__id", "code"]);
    expect(of("_default", "airline").indexes).toEqual([{ name: "ix_name", columns: ["code"], unique: false }]);
    expect(of("inventory", "airline").columns.map((column) => column.name)).toEqual([
      "__id",
      "country",
      "fleet",
      "name",
    ]);
    expect(of("inventory", "airline").indexes).toEqual([
      { name: "#primary", columns: ["META().id"], unique: true },
      { name: "ix_name", columns: ["name"], unique: false },
    ]);
    expect(of("_default", "bookings").columns.map((column) => column.name)).toEqual(["__id", "guest"]);
    // SQL++ has no referential constraint at all.
    expect(batch.details.every((detail) => detail.foreignKeys.length === 0)).toBe(true);
  });

  test("the bulk read spells an object exactly as the single read does", async () => {
    const listed = await objects.list([BUCKET], "collection");
    const batch = await objects.describeMany([BUCKET], "collection");

    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
    for (const detail of batch.details) {
      expect(detail).toEqual(await objects.describe(detail.path, "collection"));
    }
  });

  test("an INFER the server refuses leaves that collection with no columns, not the batch in ruins", async () => {
    // Error 7014, "No documents found, unable to infer schema", is what an EMPTY collection
    // answers, and the fixture keeps `hotel` and `bookings` empty because it is an ordinary
    // state. It is also why the columns are read one INFER at a time: measured on 8.0.2, a
    // single statement unioning several INFERs fails ENTIRELY on the first empty keyspace,
    // so one empty collection would cost the whole folder its columns.
    queryHandler = (statement) =>
      statement.startsWith("INFER `travel`.`inventory`.`hotel`")
        ? errorPayload(7014, "No documents found, unable to infer schema")
        : objectQueryPayload(statement);

    const batch = await objects.describeMany([BUCKET], "collection");
    const hotel = batch.details.find((detail) => detail.path[2] === "hotel")!;
    expect(hotel.columns).toEqual([]);
    expect(hotel.indexes).toEqual([{ name: "ix_name", columns: ["name"], unique: false }]);
    expect(batch.details).toHaveLength(5);
  });

  test("the caller's bound cuts the sorted objects and reaches the INFERs", async () => {
    forgetRequests();
    const batch = await objects.describeMany([BUCKET], "collection", 2);

    expect(batch.details.map((detail) => detail.path)).toEqual([
      [BUCKET, "_default", "_default"],
      [BUCKET, "_default", "airline"],
    ]);
    expect(batch.truncated).toEqual({
      limit: 2,
      reason: "the bulk column read was bounded at 2 objects by its caller",
    });
    // The bound reaches the EXPENSIVE half: three of the five INFERs are never sent. A cut
    // applied after the reads would answer the same two objects for the whole folder's cost.
    expect(inferredKeyspaces()).toEqual(["`travel`.`_default`.`_default`", "`travel`.`_default`.`airline`"]);
  });

  test("a bound the folder fits inside reports nothing, on either side of the boundary", async () => {
    expect((await objects.describeMany([BUCKET], "collection", 5)).truncated).toBeUndefined();
    expect((await objects.describeMany([BUCKET], "collection", 6)).truncated).toBeUndefined();
  });

  test("a scope is a container of its own, and the batch holds only its collections", async () => {
    const batch = await objects.describeMany([BUCKET, "inventory"], "collection");
    expect(batch.details.map((detail) => detail.path)).toEqual([
      [BUCKET, "inventory", "airline"],
      [BUCKET, "inventory", "hotel"],
    ]);
  });

  test("a kind with no columns answers an empty batch with no round trip at all", async () => {
    // A function's parameters and an index's keys are not columns, and `describeObject`
    // answers three empty arrays for both. The batch says the same thing by holding
    // nothing, and says it without asking the cluster anything.
    for (const kind of ["function", "index"]) {
      forgetRequests();
      expect(await objects.describeMany([BUCKET], kind)).toEqual({ details: [] });
      expect(queryBodies()).toEqual([]);
    }
  });

  test("an undeclared kind is refused by the DECLARATION, naming the engine and the kind", async () => {
    await expect(objects.describeMany([BUCKET], "view")).rejects.toThrow(/Couchbase declares no object kind "view"/);
  });

  test("a container path of the wrong shape is refused before anything is read", async () => {
    forgetRequests();
    await expect(objects.describeMany([], "collection")).rejects.toThrow(
      /container path is \[bucket\] or \[bucket, scope\], received \[\]/,
    );
    await expect(objects.describeMany([BUCKET, "inventory", "airline"], "collection")).rejects.toThrow(
      /container path is \[bucket\] or \[bucket, scope\]/,
    );
    expect(queryBodies()).toEqual([]);
  });

  test("a limit that is not a positive whole number is refused, never clamped", async () => {
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await expect(objects.describeMany([BUCKET], "collection", limit)).rejects.toThrow(
        /bulk column read limit must be a positive whole number/,
      );
    }
    // Guard ORDER: the declaration first, then the container, then the limit. A `0` against
    // an undeclared kind must report the KIND, and against a bad container the CONTAINER.
    await expect(objects.describeMany([BUCKET], "view", 0)).rejects.toThrow(/declares no object kind/);
    await expect(objects.describeMany([], "collection", 0)).rejects.toThrow(
      /container path is \[bucket\] or \[bucket, scope\]/,
    );
  });

  test("a refused catalog read raises rather than answering an empty folder", async () => {
    queryHandler = (statement) =>
      statement.includes("system:keyspaces")
        ? errorPayload(13014, "User does not have credentials to run queries")
        : objectQueryPayload(statement);
    await expect(objects.describeMany([BUCKET], "collection")).rejects.toThrow(/does not have credentials/);
  });

  /**
   * Standing ruling 5g on the fifth method, driven to the BOUND VALUE rather than to a
   * refusal: with the declaration reversed, a positional read binds the scope as the bucket.
   */
  test("the bulk read follows the DECLARED levels, not the container's positions", async () => {
    const reversed: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      containerLevels: [
        { id: "schema", label: "Scope", labelPlural: "Scopes" },
        { id: "catalog", label: "Bucket", labelPlural: "Buckets" },
      ],
    };

    forgetRequests();
    const batch = await describeObjects(readerOf(session), reversed, ["inventory", BUCKET], "collection", 1);

    expect(batch.details.map((detail) => detail.path)).toEqual([["inventory", BUCKET, "airline"]]);
    expect(bodyOf("system:keyspaces").args).toEqual([BUCKET]);
    expect(bodyOf("system:indexes").args).toEqual([BUCKET]);
    // The INFER statement is built bucket-first from the declared ids, not from the path.
    expect(inferredKeyspaces()).toEqual(["`travel`.`inventory`.`airline`"]);
  });

  // --------------------------------------------------------------------------
  // Standing ruling 5g: no position is read out of a path or a container
  // --------------------------------------------------------------------------

  test("reads every container segment by its DECLARED level, not by its position", async () => {
    // Couchbase already declares two levels, so `container.length !== 1` and `path[1]`
    // are wrong here rather than merely fragile. What a same-depth engine still cannot
    // tell apart is a segment read by POSITION from one read by declared id, because
    // both spellings agree while the declared order happens to be [catalog, schema].
    // Reversing the declaration separates them, and the assertion is on the BOUND
    // VALUE the cluster was sent rather than on a refusal.
    const reversed: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      containerLevels: [
        { id: "schema", label: "Scope", labelPlural: "Scopes" },
        { id: "catalog", label: "Bucket", labelPlural: "Buckets" },
      ],
    };

    forgetRequests();
    const counts = await countObjects(readerOf(session), reversed, ["inventory", BUCKET]);
    expect(counts).toEqual({ collection: { count: 2 }, function: { count: 1 }, index: { count: 3 } });
    // THE BOUND VALUE. `container[0]` would have bound "inventory" as the bucket.
    expect(bodyOf("system:keyspaces").args).toEqual([BUCKET]);
    expect(bodyOf("system:indexes").args).toEqual([BUCKET]);

    // And the object name is the LAST segment at whatever depth the declaration makes.
    const listed = await listObjects(readerOf(session), reversed, ["inventory", BUCKET], "index");
    expect(listed.map((object) => object.path)).toEqual([
      ["inventory", BUCKET, "airline", "#primary"],
      ["inventory", BUCKET, "airline", "ix_name"],
      ["inventory", BUCKET, "hotel", "ix_name"],
    ]);

    forgetRequests();
    const detail = await describeObject(readerOf(session), reversed, ["inventory", BUCKET, "airline"], "collection");
    expect(detail.path).toEqual(["inventory", BUCKET, "airline"]);
    // The INFER statement names the keyspace bucket-first, from the declared ids and
    // not from the path's order.
    expect(String(bodyOf("INFER").statement)).toContain("INFER `travel`.`inventory`.`airline`");
  });

  test("reads a RELATION's own collection as the last segment, not as a fixed position", async () => {
    // At three segments `path[2]` and `path[path.length - 1]` are the same read, and every
    // relation this engine has sits at three. So the DECLARATION is varied instead: a
    // `collection` kind carrying `attachedTo` is addressed at four segments, and the two
    // spellings then name different things. The assertion is on the keyspace the INFER
    // statement was BUILT with, not on a refusal.
    const attached: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      objectKinds: [{ ...kindOf("collection"), attachedTo: "collection" }],
    };

    forgetRequests();
    const detail = await describeObject(
      readerOf(session),
      attached,
      [BUCKET, "inventory", "airline", "airline_v2"],
      "collection",
    );
    expect(detail.path).toEqual([BUCKET, "inventory", "airline", "airline_v2"]);
    // `path[2]` would have sampled the BASE collection `airline` instead.
    expect(String(bodyOf("INFER").statement)).toContain("INFER `travel`.`inventory`.`airline_v2`");
  });

  test("places a catalog row carrying a bucket but no scope in _default rather than dropping it", async () => {
    // This row SHAPE was not observed on 8.0.2: every `system:keyspaces` row that carries
    // a `bucket` carries a `scope` too, and a row with neither is the pre-scopes
    // bucket-level row, which the branch above already owns. The rule is pinned anyway,
    // because the alternative to placing such a row is dropping an object out of the count
    // AND the listing at once, which is the absence standing ruling 5a exists for.
    queryHandler = (statement) =>
      statement.includes("object_name") && !statement.includes("system:indexes")
        ? queryPayload([{ bucket_id: BUCKET, object_name: "orphan" }])
        : objectQueryPayload(statement);
    const listed = await objects.list([BUCKET], "collection");
    expect(listed.map((object) => object.path)).toEqual([[BUCKET, "_default", "orphan"]]);
  });

  test("places an index row carrying a bucket but no keyspace in _default rather than dropping it", async () => {
    // The SAME placement rule as the sibling above, on the other half of the row. An index
    // row that carries a `bucket_id` but names no keyspace was not observed on 8.0.2
    // either, and neither shape can be pinned by refuting it: the reason to place it is
    // that the alternative is a row leaving the COUNT and the LISTING at once, which is
    // standing ruling 5a's invisible absence. Dropping it would still satisfy ruling 5f,
    // and that is exactly why 5f cannot be the test.
    queryHandler = (statement) =>
      statement.includes("object_name") && statement.includes("system:indexes")
        ? queryPayload([{ bucket_id: BUCKET, scope_id: "inventory", object_name: "ix_orphan", index_key: [] }])
        : objectQueryPayload(statement);
    const listed = await objects.list([BUCKET], "index");
    expect(listed.map((object) => object.path)).toEqual([[BUCKET, "inventory", "_default", "ix_orphan"]]);
    expect((await objects.count([BUCKET])).index).toEqual({ count: 1 });
  });

  test("orders paths segment by segment, shorter first where one is a prefix of the other", async () => {
    const { comparePaths } = await import("@libredb/provider-sdk/objects");

    // The MIXED-DEPTH arm. Standing ruling 5f blesses a kind whose rows sit at two depths,
    // and `JSON.stringify` orders those backwards: `,` (0x2C) is below `]` (0x5D), so a
    // serialised deeper path sorts before its own prefix. No kind here mixes depth today,
    // so the rule is pinned directly rather than through a listing that cannot show it.
    expect(comparePaths([BUCKET, "inventory"], [BUCKET, "inventory", "airline"])).toBeLessThan(0);
    expect(comparePaths([BUCKET, "inventory", "airline"], [BUCKET, "inventory"])).toBeGreaterThan(0);
    expect(comparePaths([BUCKET, "inventory"], [BUCKET, "inventory"])).toBe(0);
  });

  test("classifies a function row by where it says it lives, never by identity.type", async () => {
    // A GLOBAL function: no bucket and no scope, so it has no container in a bucket/scope
    // tree. Read structurally, so a future third `type` is placed rather than dropped.
    expect(resolveFunctionIdentity({ identity: { name: "celsius", type: "global" } })).toBeUndefined();
    // A scope function whose `type` is a spelling this provider has never seen is still
    // placed, because the bucket and the scope are what say where it lives.
    expect(
      resolveFunctionIdentity({ identity: { bucket: "b", scope: "s", name: "f", type: "something-new" } }),
    ).toEqual({ bucket: "b", scope: "s", name: "f" });
    // A row carrying no identity at all addresses nothing.
    expect(resolveFunctionIdentity({})).toBeUndefined();
  });

  test("refuses a declaration carrying no bucket level rather than binding undefined", async () => {
    const scopesOnly: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      containerLevels: [{ id: "schema", label: "Scope", labelPlural: "Scopes" }],
    };
    await expect(countObjects(readerOf(session), scopesOnly, ["inventory"])).rejects.toThrow(
      /needs a "catalog" container level and a segment for it/,
    );
  });

  // --------------------------------------------------------------------------
  // readObjectSource (#789 Phase 2)
  // --------------------------------------------------------------------------

  /** The one statement the source read sends, pinned as text (#789 recipe rule 6). */
  const FUNCTIONS_STATEMENT = "SELECT f.identity AS identity, f.definition AS definition FROM system:functions AS f";

  test("reads the definition of a scope function and says what the text is", async () => {
    const document = await objects.source([BUCKET, "inventory", "discount"], "function");

    expect(document.path).toEqual([BUCKET, "inventory", "discount"]);
    expect(document.kind).toBe("function");
    expect(document.parts).toHaveLength(1);
    const [part] = document.parts;
    expect(unavailable(part)).toBe(false);
    if (unavailable(part)) throw new Error("narrowing");
    // The WHOLE text and not a substring, and it is the body AS AUTHORED. Measured on
    // 8.0.2, `definition.expression` for this function is
    // "(`price` - ((`price` * `pct`) / 100))", so a read that took the engine's
    // normalisation instead would answer a different string here.
    expect(part.text).toBe("price - (price * pct / 100)");
    expect(part.language).toBe("sql");
    // A BODY, not a statement: the parameter list and the CREATE FUNCTION header are not
    // in `definition.text`, and composing them into one would be a statement this product
    // invented rather than one the engine published.
    expect(part.form).toBe("partial");
    // The author's own bytes, which is what the `text`/`expression` difference proves.
    expect(part.origin).toBe("stored");
    expect(part.truncated).toBeUndefined();
  });

  test("reads the OTHER scope's function of the same name, and the other bucket's is never it", async () => {
    // Recipe rule 6: a whole-statement pin cannot see a wrong reply FIELD, and a wrong
    // identity match answers a neighbouring row rather than a refusal. Three rows in the
    // catalog are called `discount` and each carries a different body, so the text is what
    // says which row was found.
    const inDefault = await objects.source([BUCKET, "_default", "discount"], "function");
    const [defaultPart] = inDefault.parts;
    if (unavailable(defaultPart)) throw new Error("narrowing");
    expect(defaultPart.text).toBe("x / 2");

    const inOtherBucket = await objects.source(["other", "inventory", "discount"], "function");
    const [otherPart] = inOtherBucket.parts;
    if (unavailable(otherPart)) throw new Error("narrowing");
    expect(otherPart.text).toBe("price * 0");
  });

  test("reads the definition on the catalog read the listing already makes, and asks for both fields", async () => {
    // The fake routes on statement content, so this is the only assertion that can see the
    // projection change. `f.definition` is what this task added: without it every row's
    // `definition` reads as undefined, every read becomes a refusal, and a refusal passes
    // the conformance walk and every count assertion alike.
    forgetRequests();
    await objects.source([BUCKET, "inventory", "discount"], "function");
    expect(statementsIssued()).toEqual([FUNCTIONS_STATEMENT]);
    // No identifier reaches the statement: the identity is matched in code against the
    // rows the listing itself produces, so there is no escaper here to get wrong.
    expect(queryBodies()[0].args).toBeUndefined();
  });

  test("carries a refusal, and no text beside it, for a row whose definition holds no body", async () => {
    // The EXTERNAL JavaScript function case. Community Edition refuses to create one at
    // all ("Functions of type javascript are only supported in Enterprise Edition",
    // measured on 8.0.2), so this row shape is authored here rather than captured.
    queryHandler = (statement) =>
      statement.includes("system:functions")
        ? queryPayload([
            {
              identity: { bucket: BUCKET, scope: "inventory", name: "discount", type: "scope" },
              definition: { "#language": "javascript", library: "mylib", object: "add", parameters: ["a"] },
            },
          ])
        : objectQueryPayload(statement);

    const document = await objects.source([BUCKET, "inventory", "discount"], "function");
    // The REFUSAL document's own identity, which nothing else in this repository asserts.
    // `assertSourceDocument` compares path and kind, but it only walks documents built from
    // the provider's own listing, and every couchbase listing row is readable, so no refusal
    // document's identity is ever checked there. Composing the refusal path from the matched
    // catalog row rather than from the request is the obvious refactor once `row` is in
    // scope, and it would attribute the sentence to a different function: the viewer keys and
    // captions the pane by `document.path`.
    expect(document.path).toEqual([BUCKET, "inventory", "discount"]);
    expect(document.kind).toBe("function");
    expect(document.parts).toHaveLength(1);
    const [part] = document.parts;
    expect(unavailable(part)).toBe(true);
    if (!unavailable(part)) throw new Error("narrowing");
    expect(part.unavailable).toContain("evaluator endpoint");
    expect(part.unavailable).toContain("discount");
    // Recipe rule 8: a part carrying BOTH keys narrows to the refusal arm and satisfies the
    // assertion above while carrying a real definition, so the absence of `text` is what
    // has to be asserted.
    expect(Object.hasOwn(part, "text")).toBe(false);
  });

  test("refuses a row carrying no definition at all, and one whose text is blank", async () => {
    for (const definition of [undefined, { "#language": "inline", text: "   " }, { "#language": "inline", text: 7 }]) {
      queryHandler = (statement) =>
        statement.includes("system:functions")
          ? queryPayload([{ identity: { bucket: BUCKET, scope: "inventory", name: "discount" }, definition }])
          : objectQueryPayload(statement);
      const [part] = (await objects.source([BUCKET, "inventory", "discount"], "function")).parts;
      expect(unavailable(part)).toBe(true);
      expect(Object.hasOwn(part, "text")).toBe(false);
    }
  });

  test("raises for a function the catalog does not hold, naming the object", async () => {
    await expect(objects.source([BUCKET, "inventory", "no_such_function"], "function")).rejects.toThrow(
      /no_such_function/,
    );
  });

  test("raises for a GLOBAL function addressed through a bucket, which is not where it lives", async () => {
    // `celsius` IS in the catalog the read walks, and it carries a readable body, so a
    // match that ignored the bucket and the scope would answer it a document here.
    await expect(objects.source([BUCKET, "_default", "celsius"], "function")).rejects.toThrow(/celsius/);
  });

  test("refuses a kind that declares no source, reading the DECLARATION and never the kind id", async () => {
    for (const kind of ["collection", "index", "view"]) {
      await expect(objects.source([BUCKET, "inventory", "airline"], kind)).rejects.toThrow(
        new RegExp(`declares no readable source for the kind "${kind}"`),
      );
    }
  });

  test("refuses a declaration that gained hasSource and no sourceLanguage rather than defaulting one", async () => {
    const noLanguage: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      objectKinds: [{ ...kindOf("function"), sourceLanguage: null }],
    };
    await expect(
      readObjectSource(readerOf(session), noLanguage, [BUCKET, "inventory", "discount"], "function"),
    ).rejects.toThrow(/no sourceLanguage/);
  });

  test("refuses a path of the wrong depth for the kind, in the same words describeObject uses", async () => {
    await expect(objects.source([BUCKET, "discount"], "function")).rejects.toThrow(
      /"function" path is \[bucket, scope, name\]/,
    );
  });

  test("derives the bucket and the scope from the DECLARATION, not from a position", async () => {
    // Recipe rule 9. Couchbase's shipped declaration is ALREADY two-level, so a model
    // swapping in a two-level `containerLevels` matches the real one and would pass for an
    // implementation hardcoding `bucket = path[0]` and `scope = path[1]`. The second
    // declaration swaps the two levels over and the path is fed in the swapped order, so
    // the SAME row must still be found and the same body returned.
    const reversed: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      containerLevels: [
        { id: "schema", label: "Scope", labelPlural: "Scopes" },
        { id: "catalog", label: "Bucket", labelPlural: "Buckets" },
      ],
    };
    const document = await readObjectSource(readerOf(session), reversed, ["inventory", BUCKET, "discount"], "function");
    const [part] = document.parts;
    if (unavailable(part)) throw new Error("narrowing");
    expect(part.text).toBe("price - (price * pct / 100)");
  });

  test("derives the function NAME from the last segment, not from a position", async () => {
    // The name is `path[path.length - 1]` and never `path[2]`, and the two are
    // behaviour-identical while a function sits at exactly three segments. So the
    // DECLARATION is varied instead: a `function` kind handed an `attachedTo` is addressed
    // at four segments, and `path[2]` then names the base object while the last segment
    // names the function itself.
    const attached: ComposedObjectModel = {
      ...COUCHBASE_OBJECT_MODEL,
      objectKinds: [{ ...kindOf("function"), attachedTo: "collection" }],
    };
    const document = await readObjectSource(
      readerOf(session),
      attached,
      [BUCKET, "inventory", "airline", "discount"],
      "function",
    );
    const [part] = document.parts;
    if (unavailable(part)) throw new Error("narrowing");
    expect(part.text).toBe("price - (price * pct / 100)");
  });

  // --------------------------------------------------------------------------
  // Statement text. The fake routes on statement content, so these are the only
  // assertions that can see a change to the statements themselves.
  // --------------------------------------------------------------------------

  test("reads the catalogs the measurements name, and no others", async () => {
    forgetRequests();
    await objects.containers();
    await objects.containers([BUCKET]);
    await objects.count([BUCKET]);
    const statements = queryBodies().map((body) => String(body.statement));

    // system:all_scopes and NOT system:scopes: measured on 8.0.2, system:scopes
    // returns neither `_default` nor `_system` while COUNT(*) over it counts both,
    // so reading it would lose the scope that holds most of the bucket's collections.
    expect(statements.some((statement) => statement.includes("system:all_scopes"))).toBe(true);
    expect(statements.some((statement) => /system:scopes\b/.test(statement))).toBe(false);
    // `_system` is excluded by exact NAME. A user scope cannot start with `_`
    // ("First character must not be _ or %", measured), so nothing a person creates
    // can be hidden by it and `_default` is not swept up with it.
    expect(statements.some((statement) => statement.includes('s.name != "_system"'))).toBe(true);

    // system:keyspaces and system:indexes, NOT their `all_` variants: the `all_`
    // forms carry the `_system` scope, the `#sequentialscan` pseudo-index and a
    // DUPLICATE of the bucket-level row, which would give one collection two paths.
    expect(statements.some((statement) => /FROM system:keyspaces\b/.test(statement))).toBe(true);
    expect(statements.some((statement) => /system:all_keyspaces/.test(statement))).toBe(false);
    expect(statements.some((statement) => /system:all_indexes/.test(statement))).toBe(false);

    // No COUNT(*) anywhere in the object surface. Measured on 8.0.2: COUNT(*) over a
    // `system:` keyspace can count rows the same catalog's projection does not return
    // (system:scopes answers 4 and 2), so a count taken that way would badge a number
    // the folder can never show. Every count here is the length of the rows the
    // listing itself returns.
    expect(statements.some((statement) => statement.includes("COUNT(*)"))).toBe(false);

    // Both reserved words stay backtick-quoted: unquoted, the projection is error
    // 3000 on 8.0.2.
    expect(statements.some((statement) => statement.includes("`bucket`"))).toBe(true);

    // THE PRE-SCOPES BUCKET-LEVEL BRANCH, in both object statements. `_default`.`_default`
    // and any index on it appear as a row carrying no `bucket`/`bucket_id` at all, whose
    // name is the BUCKET's, so dropping this branch hides every document written before
    // scopes existed. The fake routes on statement content and cannot see the predicate
    // change, so this is the only assertion that can.
    expect(statements.some((statement) => statement.includes("k.`bucket` IS MISSING AND k.name = $1"))).toBe(true);
    expect(statements.some((statement) => statement.includes("i.bucket_id IS MISSING AND i.keyspace_id = $1"))).toBe(
      true,
    );
  });

  test("binds the bucket rather than interpolating it into the statement", async () => {
    forgetRequests();
    await objects.count(["other-bucket"]);
    for (const body of queryBodies()) {
      const statement = String(body.statement);
      if (statement.includes("system:functions")) continue;
      expect(statement).not.toContain("other-bucket");
      expect(body.args).toEqual(["other-bucket"]);
    }
  });
});

// ============================================================================
// The agent read-only profile (tests/fixtures/couchbase/8.0.2/agent-boundary/)
// ============================================================================

describe("Couchbase agent read-only profile", () => {
  const BUDGET: ReadBudget = { maxRows: 3, maxBytes: 4096 };
  const SELECT_ONLY = { role: "query_select", bucket_name: BUCKET, scope_name: "_default", collection_name: "*" };
  const PROBE_PREFIX = 'DELETE FROM `_default` USE KEYS "libredb-agent-probe-';
  const MISSING_DELETE = errorPayload(
    13014,
    "User does not have credentials to run DELETE queries on default:travel._default._default. Add role query_delete on default:travel._default._default to allow the statement to run.",
  );

  interface Sent {
    url: string;
    method: string;
    body: Record<string, unknown> | null;
    maxResponseBytes: number;
    signal: AbortSignal;
  }

  /** How the cluster answers one request: a status and a payload, or what a broken socket does. */
  type AgentAnswer = { status: number; payload: unknown } | "network" | "past-the-cap" | "silence";

  /** The cluster the agent path talks to: GET /whoami, the discovery read, the probe and the statement. */
  interface AgentCluster {
    sent: Sent[];
    built: number;
    closed: number;
    roles: unknown[];
    probe: AgentAnswer;
    statement: (statement: string) => AgentAnswer;
  }

  let cluster: AgentCluster;

  function agentCluster(): AgentCluster {
    return {
      sent: [],
      built: 0,
      closed: 0,
      roles: [SELECT_ONLY],
      probe: { status: 401, payload: MISSING_DELETE },
      statement: () => ({ status: 200, payload: queryPayload([{ n: 1 }, { n: 2 }], { signature: { n: "json" } }) }),
    };
  }

  function written(answer: AgentAnswer): ScriptedAnswer {
    if (answer === "network") return { write: (response) => response.socket?.destroy() };
    if (answer === "silence") return { write: () => undefined };
    if (answer === "past-the-cap") return { json: queryPayload([{ text: "x".repeat(100_000) }]) };
    return { status: answer.status, json: answer.payload };
  }

  /**
   * The transport each session opens: the package's own over the SDK's text transport, each request it hands the text
   * transport recorded with the bounds it was handed, and each text transport it builds and closes counted.
   */
  const recordingTransport: OpenCouchbaseTransport = (endpoint, lookup) =>
    new CouchbaseHttpTransport(endpoint, lookup, {
      createTextTransport: (options) => {
        cluster.built++;
        const real = createTextTransport(options);
        return {
          request: (request: TextRequest) => {
            cluster.sent.push({
              url: request.url,
              method: request.method,
              body: request.body === undefined ? null : (JSON.parse(request.body) as Record<string, unknown>),
              maxResponseBytes: request.maxResponseBytes ?? 0,
              signal: request.signal as AbortSignal,
            });
            return real.request(request);
          },
          close: () => {
            cluster.closed++;
            real.close();
          },
        };
      },
    });

  const agentImpl = couchbaseProviderImpl(recordingTransport);
  const agentSessions: CouchbaseSession[] = [];

  beforeEach(() => {
    cluster = agentCluster();
    server.route = (request) => {
      if (request.path === "/whoami") return { json: { roles: cluster.roles, id: "agent_ro" } };
      if (request.path === "/pools/default/nodeServices") return { json: server.nodeServices("127.0.0.1") };
      if (request.path === QUERY_PATH) {
        const statement = String((JSON.parse(request.body) as Record<string, unknown>).statement);
        return written(statement.startsWith(PROBE_PREFIX) ? cluster.probe : cluster.statement(statement));
      }
      return clusterRoute(request);
    };
  });

  afterEach(async () => {
    await Promise.all(agentSessions.splice(0).map((session) => agentImpl.close(session, callContext())));
  });

  async function agentSession(policy: OpenPolicy = AGENT): Promise<CouchbaseSession> {
    const { handle } = await agentImpl.open(openContext({ connection: connection({ user: "agent_ro" }), policy }));
    agentSessions.push(handle);
    return handle;
  }

  function readOnly(
    session: CouchbaseSession,
    statement: string,
    budget: ReadBudget = BUDGET,
    ctx: CallContext = callContext(new AbortController().signal, 5000),
    mode?: "estimate-plan",
  ): Promise<Ran> {
    return agentImpl.console
      .execute(
        session,
        {
          statement,
          page: { limit: 100_000, offset: 0 },
          readOnly: { budget, ...(mode === undefined ? {} : { mode }) },
        },
        ctx,
      )
      .then(read);
  }

  /** What one checked agent call sends, after the open's own check. */
  const paths = (sent: Sent[]) =>
    sent.map((request) => {
      const statement = request.body?.statement;
      if (typeof statement !== "string") return `${request.method} ${new URL(request.url).pathname}`;
      return statement.startsWith(PROBE_PREFIX) ? "probe" : statement;
    });

  test("an editor session refuses a read-only execute before anything is sent", async () => {
    const session = await agentSession(EDITOR);
    cluster.sent = [];

    const failure = await failureOf(readOnly(session, "SELECT 1 AS a"));

    expect(failure).toMatchObject({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: "Read-only execution requires a provider opened under the agent read-only profile",
    });
    expect(cluster.sent).toEqual([]);
  });

  test("the operations profile opens a privileged user with no check, and refuses a read-only execute", async () => {
    cluster.roles = [{ role: "admin" }];
    const session = await agentSession({ ...AGENT, sendsStatements: false });
    expect(paths(cluster.sent)).toEqual(["GET /pools/default", `GET /pools/default/buckets/${BUCKET}`]);
    cluster.sent = [];

    expect((await failureOf(readOnly(session, "SELECT 1 AS a"))).kind).toBe("refused-before-send");
    expect(cluster.sent).toEqual([]);
  });

  test("the open of a session that is sent statements checks the user: GET /whoami, then the probe", async () => {
    await agentSession();
    const checked = cluster.sent.slice(2);
    expect(paths(checked)).toEqual(["GET /whoami", "GET /pools/default/nodeServices", "probe"]);
    const probe = checked[2];
    expect(probe.url).toBe(`http://127.0.0.1:${server.port}/query/service`);
    expect(Object.keys(probe.body ?? {})).toEqual([
      "statement",
      "timeout",
      "readonly",
      "scan_consistency",
      "query_context",
    ]);
    expect(probe.body).toMatchObject({
      timeout: "15000ms",
      readonly: false,
      scan_consistency: "request_plus",
      query_context: "default:`travel`",
    });
    expect(String(probe.body?.statement)).toMatch(
      /^DELETE FROM `_default` USE KEYS "libredb-agent-probe-[0-9a-f]{24}"$/,
    );
    expect(checked.map((request) => request.maxResponseBytes)).toEqual([65536, 65536, 65536]);
  });

  test("the open refuses a user holding more than query_select, and closes what it opened", async () => {
    cluster.roles = [SELECT_ONLY, { role: "data_writer", bucket_name: BUCKET, scope_name: "*", collection_name: "*" }];

    const failure = await failureOf(
      agentImpl.open(openContext({ connection: connection({ user: "agent_ro" }), policy: AGENT })),
    );

    expect(failure).toMatchObject({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(cluster.closed).toBe(cluster.built);
  });

  test("sends one statement after a fresh check of its own, with its full request text", async () => {
    const session = await agentSession();
    cluster.sent = [];

    const result = await readOnly(session, "SELECT d.n FROM `_default` AS d");

    expect(result.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(result.fields).toEqual(["n"]);
    expect(paths(cluster.sent)).toEqual(["GET /whoami", "probe", "SELECT d.n FROM `_default` AS d"]);
    const statement = cluster.sent[2];
    expect(Object.keys(statement.body ?? {})).toEqual([
      "statement",
      "timeout",
      "readonly",
      "scan_consistency",
      "query_context",
    ]);
    expect(statement.body).toMatchObject({
      statement: "SELECT d.n FROM `_default` AS d",
      readonly: true,
      scan_consistency: "request_plus",
      query_context: "default:`travel`",
    });
    // The server's own timeout is the time the call has left, never past it.
    const timeout = String(statement.body?.timeout);
    expect(timeout).toMatch(/^\d+ms$/);
    expect(Number.parseInt(timeout, 10)).toBeLessThanOrEqual(5000);
    expect(statement.maxResponseBytes).toBe(2 * 4096 + 65536);
    // One deadline bounds the whole call: the check and the statement wait on the same signal.
    expect(new Set(cluster.sent.map((request) => request.signal)).size).toBe(1);
  });

  test("keeps no verdict: a role added between calls refuses the next, and taking it away admits the one after", async () => {
    const session = await agentSession();

    await readOnly(session, "SELECT 1 AS a");
    cluster.roles = [SELECT_ONLY, { role: "query_external_access" }];
    cluster.sent = [];
    const refused = await failureOf(readOnly(session, "SELECT 1 AS a"));
    expect(refused.kind).toBe("execution-profile");
    expect(refused.message).toContain("query_external_access");
    expect(paths(cluster.sent)).toEqual(["GET /whoami"]);

    cluster.roles = [SELECT_ONLY];
    expect((await readOnly(session, "SELECT 1 AS a")).rowCount).toBe(2);
  });

  test("each check's DELETE probe names a fresh key, so a server that ignores roles never deletes a fixed one", async () => {
    const session = await agentSession();
    await readOnly(session, "SELECT 1 AS a");
    await readOnly(session, "SELECT 1 AS a");

    const probes = cluster.sent
      .map((request) => String(request.body?.statement))
      .filter((statement) => statement.startsWith(PROBE_PREFIX));
    expect(probes).toHaveLength(3);
    for (const probe of probes) expect(probe).toMatch(/libredb-agent-probe-[0-9a-f]{24}"$/);
    expect(new Set(probes).size).toBe(3);
  });

  test("a check that cannot be read is the environment's failure, never the statement's", async () => {
    const session = await agentSession();
    cluster.probe = "network";

    const failure = await failureOf(readOnly(session, "SELECT 1 AS a"));

    expect(failure.kind).toBe("connection");
    expect(failure.message).toStartWith(
      "The agent read-only execution profile's check of the Couchbase user could not be read: Couchbase request failed: ",
    );
  });

  test.each([
    ["UPDATE STATISTICS FOR `_default` INDEX ALL", "does not begin with SELECT or WITH"],
    ["EXECUTE admin_p", "does not begin with SELECT or WITH"],
    ["SELECT 1 AS a; DELETE FROM `_default`", "goes on after its first statement's semicolon"],
    ["-- x\rDELETE FROM `_default`", "carriage return inside a -- comment"],
  ])("refuses %j before anything is sent", async (sql, reason) => {
    const session = await agentSession();
    cluster.sent = [];

    const failure = await failureOf(readOnly(session, sql));

    expect(failure.kind).toBe("refused-before-send");
    expect(failure.outcome).toBe("not-sent");
    expect(failure.message).toContain(reason);
    expect(cluster.sent).toEqual([]);
  });

  test("composes no estimating plan, before anything is sent", async () => {
    const session = await agentSession();
    cluster.sent = [];

    const failure = await failureOf(readOnly(session, "SELECT 1 AS a", BUDGET, undefined, "estimate-plan"));

    expect(failure).toMatchObject({
      kind: "refused-before-send",
      message: "Couchbase composes no estimating plan for the agent",
    });
    expect(cluster.sent).toEqual([]);
  });

  test("refuses a result past the row budget rather than cutting it", async () => {
    cluster.statement = () => ({ status: 200, payload: queryPayload([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]) });
    const session = await agentSession();

    const refused = await failureOf(readOnly(session, "SELECT d.n FROM `_default` AS d"));

    expect(refused).toMatchObject({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 4 rows > 3 allowed",
    });
  });

  test("refuses a result past the byte budget, as rows and as an answer cut by the transport", async () => {
    cluster.statement = () => ({ status: 200, payload: queryPayload([{ text: "x".repeat(5000) }]) });
    const session = await agentSession();

    const asRows = await failureOf(readOnly(session, "SELECT d.text FROM `_default` AS d"));
    expect(asRows.kind).toBe("byte-budget-refusal");
    expect(asRows.message).toMatch(/^Read-only execution exceeded the byte budget: 50\d\d bytes > 4096 allowed$/);

    cluster.statement = () => "past-the-cap";
    const cut = await failureOf(readOnly(session, "SELECT d.text FROM `_default` AS d"));
    expect(cut).toMatchObject({
      kind: "byte-budget-refusal",
      message:
        "Read-only execution exceeded the byte budget: 73728 bytes > 4096 allowed; the server's answer passed that many bytes and was not read further",
    });
  });

  test("refuses on the time budget at its own deadline and at the server's timeout", async () => {
    const session = await agentSession();

    cluster.statement = () => "silence";
    const ownDeadline = await failureOf(
      readOnly(session, "SELECT 1 AS a", BUDGET, callContext(AbortSignal.timeout(1000), 1000)),
    );
    expect(ownDeadline.kind).toBe("time-budget-refusal");
    expect(ownDeadline.message).toMatch(/^Read-only execution exceeded the time budget: no answer within \d+ms$/);

    cluster.statement = () => ({ status: 200, payload: errorPayload(1080, "Timeout 5s exceeded") });
    const serverTimeout = await failureOf(readOnly(session, "SELECT 1 AS a"));
    expect(serverTimeout.kind).toBe("time-budget-refusal");
    expect(serverTimeout.message).toMatch(/^Read-only execution exceeded the time budget: no answer within \d+ms$/);
  });

  test("a statement the user's role does not allow is the statement's failure, so the agent can repair it", async () => {
    cluster.statement = () => ({
      status: 401,
      payload: errorPayload(13014, "User does not have credentials to run SELECT queries on default:other."),
    });
    const session = await agentSession();

    const failure = await failureOf(readOnly(session, "SELECT d.n FROM default:`other` AS d"));

    expect(failure).toMatchObject({
      kind: "query",
      message: "User does not have credentials to run SELECT queries on default:other.",
    });
  });

  test("a statement the cluster refuses otherwise keeps the editor's mapping", async () => {
    cluster.statement = () => ({ status: 400, payload: errorPayload(3000, "syntax error") });
    const session = await agentSession();

    expect(await failureOf(readOnly(session, "SELECT 1 AS"))).toMatchObject({ kind: "query", message: "syntax error" });
  });
});

// ============================================================================
// The record, served as Studio's host serves it
// ============================================================================

describe("the record served by the SDK's testing kit", () => {
  test("admits the record, which serves the manifest and its function table, and a statement reaches the cluster", async () => {
    expect(record.manifest).toEqual(manifest);
    expect(Object.keys(record.functions ?? {})).toEqual(["couchbase"]);
    const served = serve(record);
    queryHandler = () =>
      queryPayload([{ id: "hotel::1", city: "Bursa" }], { signature: { id: "string", city: "string" } });

    const { handle } = await served.open(openContext());
    try {
      const answer = await read(
        await served.console.execute(
          handle,
          { statement: "SELECT id, city FROM `travel`.`inventory`.`hotel`", page: { limit: 100, offset: 0 } },
          callContext(),
        ),
      );
      expect(answer.rows).toEqual([{ id: "hotel::1", city: "Bursa" }]);
      const health = await served.health(handle, callContext());
      expect(health.databaseSize).toBe("16.77 MB");
    } finally {
      await served.close(handle, callContext());
    }
  });
});
