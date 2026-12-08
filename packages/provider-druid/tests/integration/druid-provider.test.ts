/**
 * Apache Druid's provider calls (issue #265): the open under the three policies, the close, console execute on the
 * editor's path and on the agent's read-only path, the four monitoring panels and health, over a loopback Druid
 * stand-in.
 *
 * Ported by title from Studio's tests/integration/db/druid-provider.test.ts at the parent of the move (0ebdf19d0),
 * which drove the legacy `DruidProvider` through a replaced `fetch`. The package's request dials with the SDK's text
 * transport, which never reads `fetch`, so here the record's calls (src/provider.ts) run over the package's own HTTP
 * transport, which dials a node:http listener on 127.0.0.1 (tests/helpers/http-server.ts) whose route answers each
 * statement with the same captured payload: only the cluster is fake. The agent's read-only path keeps the legacy
 * suite's recording transport, handed to the record as the transport its open builds. mock.module() is deliberately
 * not used: it is process-wide in bun and would poison sibling test files.
 *
 * Three blocks of the legacy suite are held elsewhere: the page Studio writes into a statement (the legacy
 * `prepareQuery` titles) by Studio's tests/unit/db/package-parity/druid-paging.test.ts over this package's manifest,
 * since it reads a module of Studio's and a package imports none, the plan's statement and rendering by the package's
 * own tests/unit/plan.test.ts, and the object surface by tests/integration/objects.test.ts.
 *
 * Every payload below was captured from a live Apache Druid 37.0.0 cluster
 * (datasources `libredb_demo`, 50 rows, and `libredb_rollup`, 20 rows), so the
 * fake speaks exactly what the server speaks. That matters more here than in a
 * typical mock, because five behaviours the provider depends on are the opposite
 * of what a JSON API teaches:
 *
 * - A result is a POSITIONAL array behind THREE header rows (names, native types,
 *   SQL types), and a result set with no rows still carries all three. The object
 *   format was rejected because it silently drops duplicate columns.
 * - A 64-bit integer arrives as an UNQUOTED JSON number that `JSON.parse` rounds,
 *   so the transport quotes it and the value reaches the grid as an exact string.
 * - The error body's `error` field is a DISCRIMINATOR whose value is the literal
 *   string "druidException"; the message lives elsewhere in the envelope, and the
 *   HTTP status misclassifies - `SELECT 1/0` is a 500 for a user's own typo.
 * - `sys.tasks.duration` is -1 for every task that has not finished, so a
 *   session's age is `CURRENT_TIMESTAMP` minus `created_time` instead.
 * - A grouping-less aggregate over zero matching rows returns NO DATA ROW at all,
 *   so every scalar read has to survive an absent row rather than a null.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  type Column,
  encodedRowBytes,
  type ExecuteAnswer,
  type ExecuteRequest,
  type OpenContext,
  type OpenPolicy,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest, SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import { druidAgentReachRefusal, druidAgentStatementRefusal } from "../../src/agent-boundary";
import { openHttpTransport } from "../../src/http-transport";
import { renderPlan } from "../../src/plan";
import {
  DRUID_ACTIVE_TASK_SQL,
  DRUID_DATASOURCE_COUNT_SQL,
  DRUID_DATASOURCE_STATS_SQL,
  DRUID_HISTORICAL_STORAGE_SQL,
  DRUID_RUNNING_TASK_COUNT_SQL,
  DRUID_SEGMENT_TOTALS_SQL,
  DRUID_SERVER_IDENTITY_SQL,
} from "../../src/introspect";
import {
  closeSession,
  type DruidSession,
  druidProviderImpl,
  execute,
  health,
  openSession,
  panel,
} from "../../src/provider";
import {
  type DruidAgentQueryOptions,
  DruidAnswerTooLargeError,
  type DruidCancelOutcome,
  type DruidEndpoint,
  type DruidQueryOptions,
  type DruidQueryResult,
  type DruidTransport,
  DruidTransportError,
  type OpenDruidTransport,
} from "../../src/transport";
import { fetchHandlerServer, type HttpServer } from "../helpers/http-server";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The SQL writing facts the engine states: a record of its own, never Studio's standard SQL writing by name. */
function writingFacts(): SqlWritingFacts {
  const writing = engine?.sqlWriting;
  if (writing === undefined || writing === "standard")
    throw new Error("the manifest states no SQL writing facts of its own");
  return writing;
}

// ============================================================================
// Connection
// ============================================================================

/** The statement the open proves the cluster with, live-verified as valid. */
const CONNECT_PROBE = "SELECT 1";

// ============================================================================
// Wire payloads (captured from Apache Druid 37.0.0 over POST /druid/v2/sql)
// ----------------------------------------------------------------------------
// Written as raw text rather than built from objects, for one reason that only
// applies to Druid: the BIGINT below is 2^53 + 1, and a JavaScript number literal
// would already have rounded it before any code under test ran.
// ============================================================================

/** `SELECT 1` - Druid names an unaliased expression EXPR$0. */
const PROBE_BODY = '[["EXPR$0"],["LONG"],["INTEGER"],[1]]';

/** `SELECT id, region, qty FROM "libredb_demo" WHERE region = ? LIMIT 2`. */
const DEMO_BODY =
  '[["id","region","qty"],["LONG","STRING","LONG"],["BIGINT","VARCHAR","BIGINT"],[1000,"emea",0],[1030,"emea",90]]';

/**
 * `SELECT id, name, snowflake_id FROM "libredb_demo" WHERE region = ? LIMIT 1`.
 * `snowflake_id` really holds 9007199254740993 and really arrives unquoted.
 */
const BIGINT_BODY =
  '[["id","name","snowflake_id"],["LONG","STRING","LONG"],["BIGINT","VARCHAR","BIGINT"],[1000,"alpha",9007199254740993]]';

/** `SELECT 1 AS c, 2 AS c` - two columns, one declared name, both preserved. */
const DUPLICATE_COLUMN_BODY = '[["c","c"],["LONG","LONG"],["INTEGER","INTEGER"],[1,2]]';

/** `SELECT id FROM libredb_demo WHERE id = -1` - all three headers, no data. */
const NO_ROWS_BODY = '[["id"],["LONG"],["BIGINT"]]';

/**
 * Three header rows, but the SQL type row is not the array it has to be - what a
 * proxy that rewrote the response, or a Druid that stopped sending the flag,
 * would produce. The transport omits a type it was not told rather than
 * inventing one, so nothing downstream may label the column.
 */
const UNTYPED_BODY = '[["id"],["LONG"],"nope",[1000]]';

/**
 * `sys.servers`, Coordinator first. `serverNow` rides along so the uptime is a
 * difference of two readings of the SAME clock: 1h 8m 34.559s here.
 */
const IDENTITY_BODY =
  '[["version","startTime","serverNow"],["STRING","STRING","LONG"],["VARCHAR","VARCHAR","TIMESTAMP"],' +
  '["37.0.0","2026-08-03T14:29:00.534Z","2026-08-03T15:37:35.093Z"]]';

/** `SUM("size")` over the active segments of the whole cluster. */
const SEGMENT_TOTALS_BODY = '[["sizeBytes"],["LONG"],["BIGINT"],[19617]]';

const DATASOURCE_COUNT_BODY = '[["datasourceCount"],["LONG"],["BIGINT"],[2]]';

/**
 * The absent-row case, and it is the ORDINARY one: live-verified, a quiet cluster
 * answers `SELECT COUNT(*) FROM sys.tasks WHERE status = 'RUNNING'` with the
 * column-name rows and no data row whatsoever, not with a row holding 0.
 */
const NO_RUNNING_TASKS_BODY = '[["runningTasks"],["LONG"],["BIGINT"]]';

const ONE_RUNNING_TASK_BODY = '[["runningTasks"],["LONG"],["BIGINT"],[1]]';

/** The unfinished-task read on a quiet cluster: three header rows, no data. */
const NO_ACTIVE_TASKS_BODY = JSON.stringify([
  ["taskId", "taskType", "datasource", "status", "createdTime", "serverNow"],
  ["STRING", "STRING", "STRING", "STRING", "STRING", "LONG"],
  ["VARCHAR", "VARCHAR", "VARCHAR", "VARCHAR", "VARCHAR", "TIMESTAMP"],
]);

/**
 * Two real rows of this cluster's `sys.tasks`, read while the first was RUNNING.
 *
 * The noop task is the live snapshot verbatim - and it is what disproved the
 * design spec's `durationMs = duration` mapping: the same row reports
 * `duration = -1` because the task has not finished, so the age can only come
 * from `serverNow` minus `createdTime` (22.86s here). Its `datasource` is the
 * literal string "none", not null.
 *
 * The ingestion row is this cluster's real `index_parallel` task for
 * `libredb_demo`, shown with the RUNNING status it carried while it ran.
 */
const ACTIVE_TASKS_BODY = JSON.stringify([
  ["taskId", "taskType", "datasource", "status", "createdTime", "serverNow"],
  ["STRING", "STRING", "STRING", "STRING", "STRING", "LONG"],
  ["VARCHAR", "VARCHAR", "VARCHAR", "VARCHAR", "VARCHAR", "TIMESTAMP"],
  [
    "noop_2026-08-03T15:41:40.345Z_166088c6-0e19-4ba0-8b75-873392f4ce34",
    "noop",
    "none",
    "RUNNING",
    "2026-08-03T15:41:40.346Z",
    "2026-08-03T15:42:03.210Z",
  ],
  [
    "index_parallel_libredb_demo_onmdflbc_2026-08-03T14:33:59.465Z",
    "index_parallel",
    "libredb_demo",
    "RUNNING",
    "2026-08-03T14:33:59.480Z",
    "2026-08-03T15:42:03.210Z",
  ],
]);

/** `sys.segments` grouped by datasource, active segments only. */
const DATASOURCE_STATS_BODY =
  '[["datasource","rowCount","sizeBytes"],["STRING","LONG","LONG"],["VARCHAR","BIGINT","BIGINT"],' +
  '["libredb_demo",50,10203],["libredb_rollup",20,9414]]';

/**
 * The one historical of this cluster: a 300 GB segment cache holding 19 KB, so
 * the honest rounded usage really is 0%.
 */
const HISTORICAL_STORAGE_BODY =
  '[["server","host","currSize","maxSize"],["STRING","STRING","LONG","LONG"],["VARCHAR","VARCHAR","BIGINT","BIGINT"],' +
  '["172.18.0.5:8083","172.18.0.5",19617,300000000000]]';

// ============================================================================
// EXPLAIN payload
// ============================================================================

/** Druid stamps every plan with the same all-of-time interval. */
const ETERNITY = "-146136543-09-08T08:23:32.096Z/146140482-04-24T15:36:27.903Z";

/**
 * `EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 500` verbatim, minus the
 * per-request `context` (a fresh UUID pair that describes the request rather than
 * the plan) and with `signature`/`columnMappings` trimmed to one entry each -
 * neither is walked by the tree.
 */
const EXPLAIN_PLAN = [
  {
    query: {
      queryType: "scan",
      dataSource: { type: "table", name: "libredb_demo" },
      intervals: { type: "intervals", intervals: [ETERNITY] },
      resultFormat: "compactedList",
      limit: 500,
      columns: ["__time", "snowflake_id", "id", "name", "region", "qty", "amount", "row_count"],
      columnTypes: ["LONG", "LONG", "LONG", "STRING", "STRING", "LONG", "DOUBLE", "LONG"],
      granularity: { type: "all" },
      legacy: false,
    },
    signature: [{ name: "id", type: "LONG" }],
    columnMappings: [{ queryColumn: "id", outputColumn: "id" }],
  },
];

const EXPLAIN_RESOURCES = [{ name: "libredb_demo", type: "DATASOURCE" }];
const EXPLAIN_ATTRIBUTES = { statementType: "SELECT" };

/**
 * The wire shape of an EXPLAIN answer: one row, three columns, and every cell is
 * JSON TEXT rather than JSON. The column names really are upper case.
 */
const EXPLAIN_BODY = JSON.stringify([
  ["PLAN", "RESOURCES", "ATTRIBUTES"],
  ["STRING", "STRING", "STRING"],
  ["VARCHAR", "VARCHAR", "VARCHAR"],
  [JSON.stringify(EXPLAIN_PLAN), JSON.stringify(EXPLAIN_RESOURCES), JSON.stringify(EXPLAIN_ATTRIBUTES)],
]);

// ============================================================================
// Error envelopes
// ----------------------------------------------------------------------------
// Both shapes are live. `error` is a DISCRIMINATOR in the modern one - its value
// is the literal string "druidException" - which is why a provider that shows it
// prints that word to the person who mistyped a datasource name.
// ============================================================================

/** `SELECT * FROM nope` - HTTP 400. */
const UNKNOWN_DATASOURCE =
  '{"error":"druidException","errorCode":"invalidInput","persona":"USER","category":"INVALID_INPUT",' +
  '"errorMessage":"Object \'nope\' not found (line [1], column [15])",' +
  '"context":{"sourceType":"sql","line":"1","column":"15","endLine":"1","endColumn":"18"}}';

/** `SELECT 1/0 AS z` - HTTP **500**, `persona: ADMIN`, for an ordinary user mistake. */
const DIVIDE_BY_ZERO =
  '{"error":"druidException","errorCode":"general","persona":"ADMIN","category":"UNCATEGORIZED",' +
  '"errorMessage":"/ by zero","context":{}}';

/** The legacy wrapper a data server produces, here from `context.timeout` of 1 ms - HTTP 504. */
const LEGACY_TIMEOUT =
  '{"error":"Query timeout","errorClass":"org.apache.druid.query.QueryTimeoutException",' +
  '"host":"172.18.0.5:8083","errorCode":"legacyQueryException","persona":"OPERATOR","category":"TIMEOUT",' +
  '"errorMessage":"url[http://172.18.0.5:8083/druid/v2/] timed out",' +
  '"context":{"host":"172.18.0.5:8083","errorClass":"org.apache.druid.query.QueryTimeoutException",' +
  '"legacyErrorCode":"Query timeout"}}';

/** `INSERT INTO libredb_demo SELECT * FROM libredb_rollup` - HTTP 400. */
const UNSUPPORTED_INSERT =
  '{"error":"druidException","errorCode":"invalidInput","persona":"USER","category":"INVALID_INPUT",' +
  '"errorMessage":"INSERT operations are not supported by requested SQL engine [native], consider using MSQ.",' +
  '"context":{"sourceType":"sql"}}';

/** `UPDATE libredb_demo SET qty = 1 WHERE id = 1` - HTTP 400. UPDATE is not in the grammar. */
const UNSUPPORTED_UPDATE =
  '{"error":"druidException","errorCode":"invalidInput","persona":"USER","category":"INVALID_INPUT",' +
  '"errorMessage":"Unsupported SQL statement [UPDATE]","context":{"sourceType":"sql"}}';

/**
 * A denial, CONSTRUCTED - and the one envelope here that is not a live capture,
 * because it cannot be: this cluster loads no security extension and ignores
 * credentials entirely (live-verified, a bogus header still answers 200). The
 * `category` values are Druid's own (transport.ts records the closed enum) and
 * the envelope shape is the live one; only the denial itself is synthesized.
 */
function deniedBody(category: "FORBIDDEN" | "UNAUTHORIZED" | "NOT_FOUND"): string {
  return JSON.stringify({
    error: "druidException",
    errorCode: "forbidden",
    persona: "USER",
    category,
    errorMessage: "Unauthorized",
    context: {},
  });
}

/**
 * A cancellation, CONSTRUCTED for the same reason in reverse: a cancel that lands
 * mid-stream answers 200 and truncates the body instead of sending an envelope
 * (proven in the transport's own tests), so an envelope-shaped CANCELED is the
 * shape a cancel BEFORE streaming would take. The category is Druid's own.
 */
const CANCELED_BODY = JSON.stringify({
  error: "druidException",
  errorCode: "general",
  persona: "USER",
  category: "CANCELED",
  errorMessage: "Query cancelled",
});

// ============================================================================
// The loopback harness
// ============================================================================

interface Reply {
  status?: number;
  body: string;
  /** Response headers beyond the content type every answer carries. */
  headers?: Record<string, string>;
}

function ok(body: string): Reply {
  return { body };
}

/**
 * A 200 whose row set is INCOMPLETE: Druid reports unreachable segments in the
 * response context header, never in the body. Only the array's LENGTH is read,
 * so the descriptor below is illustrative.
 */
function withUnavailableSegments(body: string, count: number): Reply {
  const missing = Array.from({ length: count }, (_unused, index) => ({ itvl: "2026-08-0/2026-08-0", part: index }));
  return { body, headers: { "x-druid-response-context": JSON.stringify({ missingSegments: missing }) } };
}

function fail(status: number, body: string): Reply {
  return { status, body };
}

/** A route that never answers: the socket held open, as a server that never answers holds it. */
const NEVER_ANSWERS = "never answers";

/** A route that destroys the socket before any answer, as a server that failed does. */
const DROPS_THE_SOCKET = "drops the socket";

let server: HttpServer;
let sentSql: string[] = [];
let sentBodies: Record<string, unknown>[] = [];
let sentUrls: string[] = [];
let sentAuth: (string | null)[] = [];
/** The endpoint each transport the record's open built was built for, in order. */
let endpoints: DruidEndpoint[] = [];
/** The options of every editor statement and catalog read the record sent, in order. */
let sentOptions: DruidQueryOptions[] = [];
/** How many transports the record closed. */
let closes = 0;
let replyFor: (sql: string) => Reply | typeof NEVER_ANSWERS | typeof DROPS_THE_SOCKET;
/** Every answer closes its socket, so the next statement dials again. */
let closeEachSocket = false;
/** The egress service's lookup answers nothing, so a socket dialled now never opens. */
let lookupHangs = false;

/**
 * Which canned body each `sys` read gets, keyed on the exported statement the
 * read actually sends. Keying on the constant rather than on a substring means a
 * routing miss is impossible: a renamed projection cannot silently serve another
 * surface's rows.
 */
const SURFACE_BODIES: [statement: string, body: string][] = [
  [DRUID_SERVER_IDENTITY_SQL, IDENTITY_BODY],
  [DRUID_SEGMENT_TOTALS_SQL, SEGMENT_TOTALS_BODY],
  [DRUID_DATASOURCE_COUNT_SQL, DATASOURCE_COUNT_BODY],
  [DRUID_RUNNING_TASK_COUNT_SQL, NO_RUNNING_TASKS_BODY],
  [DRUID_ACTIVE_TASK_SQL, NO_ACTIVE_TASKS_BODY],
  [DRUID_DATASOURCE_STATS_SQL, DATASOURCE_STATS_BODY],
  [DRUID_HISTORICAL_STORAGE_SQL, HISTORICAL_STORAGE_BODY],
];

function defaultReply(sql: string): Reply {
  if (sql === CONNECT_PROBE) return ok(PROBE_BODY);

  // `startsWith` because the session read appends its own row cap.
  const surface = SURFACE_BODIES.find(([statement]) => sql.startsWith(statement));
  if (surface) return ok(surface[1]);

  if (sql.startsWith("EXPLAIN")) return ok(EXPLAIN_BODY);
  return ok(DEMO_BODY);
}

/** Every read fails the way a locked-down cluster's ordinary user sees it. */
function denyEverything(): void {
  replyFor = () => fail(403, deniedBody("FORBIDDEN"));
}

/** Serve one surface differently and leave every other read alone. */
function overrideSurface(statement: string, reply: Reply): void {
  replyFor = (sql) => (sql.startsWith(statement) ? reply : defaultReply(sql));
}

beforeAll(async () => {
  server = await fetchHandlerServer((url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const sql = String(body.query);
    sentUrls.push(url);
    sentBodies.push(body);
    sentSql.push(sql);
    sentAuth.push(init.headers.authorization ?? null);

    const reply = replyFor(sql);
    if (reply === NEVER_ANSWERS) return new Promise<Response>(() => undefined);
    if (reply === DROPS_THE_SOCKET) throw new Error("the server closed the socket");
    return new Response(reply.body, {
      status: reply.status ?? 200,
      // Live-verified: every answer, success and failure alike, is JSON.
      headers: {
        "content-type": "application/json",
        ...(closeEachSocket ? { connection: "close" } : {}),
        ...reply.headers,
      },
    });
  });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  sentSql = [];
  sentBodies = [];
  sentUrls = [];
  sentAuth = [];
  endpoints = [];
  sentOptions = [];
  closes = 0;
  closeEachSocket = false;
  lookupHangs = false;
  replyFor = defaultReply;
});

function indexOfStatement(match: string): number {
  const index = sentSql.findIndex((statement) => statement.includes(match));
  if (index === -1) throw new Error(`no statement matching "${match}" was sent`);
  return index;
}

/** The statement the record sent that mentions `match`, or a failure naming it. */
function sqlWith(match: string): string {
  return sentSql[indexOfStatement(match)];
}

/** The whole request the record sent for that statement. */
function bodyWith(match: string): Record<string, unknown> {
  return sentBodies[indexOfStatement(match)];
}

function urlWith(match: string): string {
  return sentUrls[indexOfStatement(match)];
}

/**
 * The egress service's lookup for the loopback listener: every name is 127.0.0.1, so a connection names a host the
 * runtime dials through it; while `lookupHangs` it answers nothing, so the socket never opens.
 */
const loopbackLookup = ((_host: string, options: { all?: boolean }, callback: (...answer: unknown[]) => void) => {
  if (lookupHangs) return;
  if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
}) as unknown as LookupFunction;

/** The policy of an editor's open. */
const EDITOR_POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A call's context: `leftMs` until its deadline, its own signal, an environment that sets nothing, the egress service. */
function callContext(leftMs = 65_000): CallContext {
  return {
    deadline: Date.now() + leftMs,
    signal: new AbortController().signal,
    env: { get: () => undefined },
    socketEgress: { lookup: () => loopbackLookup },
  };
}

/**
 * An open's context for a connection to the loopback listener, under the editor's policy and the legacy provider's
 * default query timeout as the statement timeout, unless `overrides` says otherwise.
 */
function openContext(
  overrides: { connection?: OpenContext["connection"]; policy?: Partial<OpenPolicy> } & Partial<
    Omit<OpenContext, "connection" | "policy">
  > = {},
): OpenContext {
  const { connection, policy, ...rest } = overrides;
  return {
    ...callContext(120_000),
    engine: "druid",
    connectionId: "druid-1",
    connection: { host: "127.0.0.1", port: server.port, ...connection },
    egress: { blocksPrivateHosts: true, source: "default" },
    trust: { certificates: [] },
    policy: { ...EDITOR_POLICY, ...policy },
    statementTimeoutMs: 60_000,
    ...rest,
  };
}

/**
 * The transport factory the record is handed: the package's own HTTP transport, the endpoint it was built for, each
 * editor statement's options and each close recorded.
 */
const loopbackTransport: OpenDruidTransport = (endpoint, lookup) => {
  endpoints.push(endpoint);
  const http = openHttpTransport(endpoint, lookup);
  return {
    kind: "http",
    query: (sql, options) => {
      sentOptions.push(options);
      return http.query(sql, options);
    },
    agentQuery: (sql, options) => http.agentQuery(sql, options),
    cancel: (queryId, signal) => http.cancel(queryId, signal),
    close: async () => {
      closes += 1;
      await http.close();
    },
  };
};

async function connectProvider(overrides: Parameters<typeof openContext>[0] = {}): Promise<DruidSession> {
  return (await openSession(loopbackTransport, openContext(overrides))).handle;
}

/** The record and the words of a thrown provider error, or a failed expectation when it is not one. */
function recordOf(error: unknown): ProviderErrorRecord {
  const record = (error as { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord })[PROVIDER_ERROR_KEY];
  if (record === undefined) throw new Error(`expected a provider error, got ${String(error)}`);
  return record;
}

/** What `run` threw, settled with a plain await before anything is asserted. */
async function rejection(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

/** A console answer read whole: its columns, its rows keyed by column, its count, its warnings and its time. */
interface ReadAnswer {
  readonly columns: readonly Column[];
  readonly fields: string[];
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number | undefined;
  readonly warnings: ExecuteAnswer["warnings"];
  readonly executionTime: number;
}

async function readAnswer(answer: ExecuteAnswer): Promise<ReadAnswer> {
  const [result] = answer.results;
  const fields = (result?.columns ?? []).map((column) => column.name);
  const batch = await result?.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return {
    columns: result?.columns ?? [],
    fields,
    rows,
    rowCount: result?.rowCount,
    warnings: answer.warnings,
    executionTime: answer.executionTimeMs,
  };
}

/** The console's run of `statement` on `session`, with its parameters where it has some. */
async function query(
  session: DruidSession,
  statement: string,
  params?: unknown[],
  ctx: CallContext = callContext(),
): Promise<ReadAnswer> {
  const request: ExecuteRequest = {
    statement,
    page: { unlimited: true },
    ...(params === undefined ? {} : { params }),
  };
  return readAnswer(await execute(session, request, ctx));
}

/** The SQL type each column is labelled with, keyed by its name; empty when no column has one. */
function columnTypesOf(result: ReadAnswer): Record<string, string> {
  return Object.fromEntries(
    result.columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type]])),
  );
}

/** One panel of `session`, read through the record. */
async function overviewOf(session: DruidSession) {
  const answer = await panel(session, { panel: "overview" }, callContext());
  if (!("overview" in answer)) throw new Error("the overview panel answered another panel");
  return answer.overview;
}

async function sessionsOf(session: DruidSession, limit = 50) {
  const answer = await panel(session, { panel: "activeSessions", limit }, callContext());
  if (!("activeSessions" in answer)) throw new Error("the sessions panel answered another panel");
  return answer.activeSessions;
}

async function tablesOf(session: DruidSession, schema?: string) {
  const answer = await panel(session, { panel: "tables", ...(schema === undefined ? {} : { schema }) }, callContext());
  if (!("tables" in answer)) throw new Error("the tables panel answered another panel");
  return answer.tables;
}

async function storageOf(session: DruidSession) {
  const answer = await panel(session, { panel: "storage" }, callContext());
  if (!("storage" in answer)) throw new Error("the storage panel answered another panel");
  return answer.storage;
}

/** The monitoring panels the manifest offers, and those it does not. */
function panelsStated(offer: "offered" | "not-offered"): string[] {
  return Object.entries(engine?.facets.monitoring ?? {})
    .filter(([, stated]) => stated === offer)
    .map(([name]) => name);
}

// ============================================================================
// Metadata
// ----------------------------------------------------------------------------
// The legacy provider answered these from `getCapabilities()` and `getLabels()`;
// the package states each as data in its manifest, which Studio reads instead.
// ============================================================================

describe("DruidProvider metadata", () => {
  test("declares the capabilities the design spec settled on", () => {
    const legacy = legacyCapabilities.capabilities;

    expect(engine?.editor.language.queryLanguage).toBe(legacy.queryLanguage);
    expect(engine?.editor.explainFormat).toBe("druid-native");
    // Druid SQL takes both clauses, written by Studio's page writer (#816).
    expect(engine?.sqlText?.paging?.clause).toBe("limit-offset");
    expect(manifest.calls.console.transaction).toBe("not-offered");
    expect(engine?.objects?.declaresForeignKeys).toBe(false);
    expect(engine?.facets).not.toHaveProperty("maintenance");
    expect(engine?.connection).not.toHaveProperty(["connectionString", "accepted"]);
    expect(engine?.connection.defaults).toEqual({ port: 8888 });
    expect(engine?.editor.schemaRefresh).toEqual({ source: "\\b(INSERT|REPLACE)\\b", flags: "i" });
    // The object model (#789), asserted in full in the manifest test; repeated here only because this assertion is
    // exhaustive.
    expect(engine?.objects?.containerLevels).toEqual(legacy.containerLevels as never);
    expect(engine?.objects?.containerPathShapes).toBe("exact");
    expect(engine?.objects?.objectKinds.map((kind) => kind.id)).toEqual(["datasource", "lookup", "system_table"]);
  });

  test("declares no createTable because CREATE is not in Druid's grammar", () => {
    // Live-verified, and stronger than "unimplemented": `CREATE TABLE t (id
    // BIGINT)` answers HTTP 400 "Incorrect syntax near the keyword 'CREATE' at
    // line 1, column 1" - the parser lists the statements it expected, and no
    // form of CREATE is among them. Datasources are created by ingestion. A
    // manifest that states no writing forms is offered none of them.
    expect(writingFacts().forms).toBeUndefined();
  });

  test("keeps supportsInlineRowEdit false because UPDATE is not in Druid's grammar either", () => {
    // Same class of answer as CREATE: `UPDATE t SET ...` is rejected as
    // `Unsupported SQL statement [UPDATE]`, so the inline row editor's statement
    // could never run. Druid SQL has no row-level DML at all.
    expect(writingFacts().forms).toBeUndefined();
    expect(engine?.objects?.objectKinds.some((kind) => kind.acceptsRowWrites === true)).toBe(false);
  });

  test("declares declaresForeignKeys false because a datasource cannot reference another", () => {
    // Druid has no constraints at all - which is also why `isPrimary` is hardwired
    // false in the introspection. An empty relations list here is the engine, not
    // the schema (#414).
    expect(engine?.objects?.declaresForeignKeys).toBe(false);
  });

  test("offers no maintenance operation, because SQL reaches none of them", () => {
    // Compaction and retention are Coordinator and task concerns, and `kill` has
    // a second problem: there is no `sys.queries` catalog, so there is nowhere
    // honest for a user to read a cancellable query id from.
    expect(manifest.calls.maintenance).toEqual({ run: "not-offered", preview: "not-offered" });
    expect(engine?.facets).not.toHaveProperty("maintenance");
    expect(druidProviderImpl(loopbackTransport).maintenance).toBeUndefined();
  });

  test("declares no connection string, because Druid's SQL endpoint has no URI form", () => {
    // Its JDBC driver addresses Avatica (jdbc:avatica:remote:url=...), and
    // http:// / https:// already resolve to ClickHouse in the shared parser.
    expect(engine?.connection).not.toHaveProperty(["connectionString", "accepted"]);
  });

  test("calls a table a Datasource, and a row a row", () => {
    // Datasource is the Druid word and the sidebar is where a user meets it. The
    // rest is inherited on purpose: a Druid row IS a row, and the maintenance
    // labels name work this provider does not offer.
    const labels = engine?.presentation?.labels;

    expect(labels?.entityName).toBe("Datasource");
    expect(labels?.entityNamePlural).toBe("Datasources");
    expect(labels?.rowName).toBe("row");
    expect(labels?.rowNamePlural).toBe("rows");
    expect(labels?.selectAction).toBe("Select Top 50");
    expect(labels?.generateAction).toBe("Generate Query");
  });

  test("declares no slow-query sentence, because Druid offers no Queries panel to draw it", () => {
    // Druid keeps no query log, so its manifest does not offer the panel and
    // nothing would render a sentence explaining why it is empty.
    expect(engine?.presentation?.labels?.slowQueriesEmptyState).toBeUndefined();
    expect(engine?.facets.monitoring.slowQueries).toBe("not-offered");
  });
});

// ============================================================================
// Validation and the connection model
// ============================================================================

describe("DruidProvider validation", () => {
  test("requires a host", async () => {
    const error = await rejection(
      openSession(loopbackTransport, openContext({ connection: { host: undefined, port: server.port } })),
    );

    expect(recordOf(error).kind).toBe("config");
    expect(error.message).toBe("Druid requires a host");
    expect(endpoints).toEqual([]);
  });

  test("ignores the connection's database field entirely", async () => {
    // The connection form still renders a Database Name input for every
    // non-file-based type, so a Druid connection CAN carry one. Druid reports
    // exactly one catalog, always `druid`, so the field can only ever be noise -
    // and the request has nowhere to put it.
    const session = await connectProvider({ connection: { host: "127.0.0.1", port: server.port, database: "nope" } });

    expect(urlWith(CONNECT_PROBE)).toBe(`http://127.0.0.1:${server.port}/druid/v2/sql`);
    expect(sqlWith(CONNECT_PROBE)).toBe(CONNECT_PROBE);
    await closeSession(session);
  });

  test("falls back to the Router's port when the connection names none", async () => {
    const recorded = recording();

    await openSession(
      (endpoint) => {
        endpoints.push(endpoint);
        return recorded.transport;
      },
      openContext({ connection: { host: "127.0.0.1", port: undefined } }),
    );

    expect(endpoints.map((endpoint) => endpoint.port)).toEqual([8888]);
  });

  test("speaks TLS when the connection asks for it, on the port it was given", async () => {
    // One default port for both schemes on purpose: a TLS Druid serves on
    // whatever `druid.tlsPort` the deployment chose, so there is no well-known
    // HTTPS port to guess at.
    const recorded = recording();

    await openSession(
      (endpoint) => {
        endpoints.push(endpoint);
        return recorded.transport;
      },
      openContext({ connection: { host: "127.0.0.1", port: 9088 }, tls: { mode: "require" } }),
    );

    expect(endpoints.map(({ secure, port }) => ({ secure, port }))).toEqual([{ secure: true, port: 9088 }]);
  });

  test("sends no credentials when the connection carries none", async () => {
    // A default install loads no security extension and ignores the header
    // entirely (live-verified: a bogus one still answers 200), so credentials are
    // optional and sending none is the normal case.
    const session = await connectProvider();

    expect(sentAuth[0]).toBeNull();
    await closeSession(session);
  });

  test("sends configured credentials as HTTP basic auth", async () => {
    const password = randomUUID();
    const session = await connectProvider({
      connection: { host: "127.0.0.1", port: server.port, user: "reader", password },
    });

    const header = sentAuth[0] ?? "";
    expect(Buffer.from(header.replace("Basic ", ""), "base64").toString()).toBe(`reader:${password}`);
    await closeSession(session);
  });
});

// ============================================================================
// Lifecycle
// ============================================================================

describe("DruidProvider lifecycle", () => {
  test("connect proves the cluster with the cheapest statement there is", async () => {
    const answer = await openSession(loopbackTransport, openContext());

    expect(answer.handle.readOnlyProfile).toBe(false);
    expect(sentSql).toEqual([CONNECT_PROBE]);
    await closeSession(answer.handle);
  });

  test("connect bounds both halves of the exchange", async () => {
    // Two deadlines, not one duplicated: the server-side one is what actually
    // frees the cluster's resources, while the client-side one also bounds a
    // stalled connect, a TLS handshake and a body that stops arriving part-way.
    // The open's statement timeout is the server's half, the grace above it the
    // client's, as the legacy provider's query timeout was.
    const session = await connectProvider();

    expect(bodyWith(CONNECT_PROBE).context).toEqual({ timeout: 60_000 });
    expect(sentOptions.map(({ timeoutMs, clientDeadlineMs }) => ({ timeoutMs, clientDeadlineMs }))).toEqual([
      { timeoutMs: 60_000, clientDeadlineMs: 65_000 },
    ]);
    await closeSession(session);
  });

  test("connect maps a denial to an AuthenticationError", async () => {
    replyFor = () => fail(403, deniedBody("FORBIDDEN"));

    const error = await rejection(
      openSession(
        loopbackTransport,
        openContext({ connection: { host: "127.0.0.1", port: server.port, user: "reader", password: randomUUID() } }),
      ),
    );

    expect(recordOf(error).kind).toBe("authentication");
    expect(closes).toBe(1);
  });

  test("connect maps a rejected credential to an AuthenticationError too", async () => {
    replyFor = () => fail(401, deniedBody("UNAUTHORIZED"));

    const error = await rejection(
      openSession(
        loopbackTransport,
        openContext({ connection: { host: "127.0.0.1", port: server.port, user: "reader", password: randomUUID() } }),
      ),
    );

    expect(recordOf(error).kind).toBe("authentication");
  });

  test("connect maps an unreachable cluster to a ConnectionError naming the target", async () => {
    const error = await rejection(
      openSession(loopbackTransport, openContext({ connection: { host: "127.0.0.1", port: REFUSED_LOOPBACK_PORT } })),
    );

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toBe(
      `Failed to connect to Druid: Druid request failed: connection refused at 127.0.0.1:${REFUSED_LOOPBACK_PORT}`,
    );
  });

  test("connect reports a cluster that answers something else as a ConnectionError", async () => {
    // A proxy in front of the Broker, a wrong port, a Druid process that is not
    // the SQL endpoint: the probe is what turns all of those into one failure at
    // the moment the user is looking at the connection form.
    replyFor = () => fail(404, "<html><head><title>404 Not Found</title></head></html>");

    const error = await rejection(openSession(loopbackTransport, openContext()));

    expect(recordOf(error).kind).toBe("connection");
    expect(closes).toBe(1);
  });

  test("a failed connect leaves nothing open behind it", async () => {
    replyFor = () => fail(400, UNKNOWN_DATASOURCE);

    const error = await rejection(openSession(loopbackTransport, openContext()));

    expect(recordOf(error).kind).toBe("connection");
    // The open answers no session, and the one transport it built is closed.
    expect(endpoints).toHaveLength(1);
    expect(closes).toBe(1);
  });

  test("disconnect releases the transport and is safe to call twice", async () => {
    const session = await connectProvider();

    await closeSession(session);
    await closeSession(session);

    expect(closes).toBe(2);
    // A statement on a closed session is refused unsent.
    sentSql = [];
    await rejection(query(session, CONNECT_PROBE));
    expect(sentSql).toEqual([]);
  });

  test("the three constant reads answer without a connection, because they read nothing", async () => {
    // Druid publishes no cache metrics, no query log and no index objects anywhere
    // in SQL, so there is no statement to send and no answer a socket could change:
    // the manifest offers none of the three panels, and a call that asks anyway is
    // refused with no statement sent.
    const session = await connectProvider();
    sentSql = [];

    expect(panelsStated("not-offered")).toEqual(["performance", "slowQueries", "indexes"]);
    await rejection(panel(session, { panel: "performance" }, callContext()));
    await rejection(panel(session, { panel: "slowQueries", limit: 5 }, callContext()));
    await rejection(panel(session, { panel: "indexes" }, callContext()));
    expect(sentSql).toEqual([]);
  });
});

// ============================================================================
// Query execution
// ============================================================================

describe("DruidProvider query", () => {
  test("returns the rows, the declared column order and a measured duration", async () => {
    const session = await connectProvider();

    const result = await query(session, 'SELECT id, region, qty FROM "libredb_demo" LIMIT 2');

    expect(result.rows).toEqual([
      { id: 1000, region: "emea", qty: 0 },
      { id: 1030, region: "emea", qty: 90 },
    ]);
    expect(result.fields).toEqual(["id", "region", "qty"]);
    expect(result.rowCount).toBe(2);
    expect(result.executionTime).toBeGreaterThanOrEqual(0);
  });

  test("gives the server a deadline and keeps a client-side one slightly above it", async () => {
    // The call's deadline stands where the legacy provider's query timeout stood:
    // the client's half is the time the call has left, and the server's the same
    // less the grace, so the server's own 504 arrives before the client gives up.
    const session = await connectProvider();
    sentOptions = [];

    await query(session, "SELECT COUNT(*) FROM libredb_demo", undefined, callContext(65_000));

    const [{ timeoutMs, clientDeadlineMs }] = sentOptions;
    expect(bodyWith("COUNT(*)").context).toEqual({ timeout: timeoutMs });
    expect(timeoutMs).toBeGreaterThan(59_000);
    expect(timeoutMs).toBeLessThanOrEqual(60_000);
    expect((clientDeadlineMs ?? 0) - (timeoutMs ?? 0)).toBe(5_000);
  });

  test("honours the call's deadline on both halves", async () => {
    const session = await connectProvider();
    sentOptions = [];

    // 12 s left keeps the full 5 s grace however long the call takes to reach the send: the server is given half the
    // time left only below twice the grace, so a deadline of exactly 10 s turns the grace into 4,999 ms one tick later.
    await query(session, "SELECT COUNT(*) FROM libredb_demo", undefined, callContext(12_000));

    const [{ timeoutMs, clientDeadlineMs }] = sentOptions;
    expect(bodyWith("COUNT(*)").context).toEqual({ timeout: timeoutMs });
    expect(timeoutMs).toBeGreaterThan(6_000);
    expect(timeoutMs).toBeLessThanOrEqual(7_000);
    expect((clientDeadlineMs ?? 0) - (timeoutMs ?? 0)).toBe(5_000);
  });

  test("binds positional parameters, which Druid genuinely supports", async () => {
    // Unlike ClickHouse (#264), whose HTTP interface binds only named parameters
    // and whose provider therefore throws, `?` placeholders really execute here.
    const session = await connectProvider();

    const result = await query(session, 'SELECT id, region, qty FROM "libredb_demo" WHERE region = ?', ["emea"]);

    expect(bodyWith("region = ?").parameters).toEqual([{ type: "VARCHAR", value: "emea" }]);
    expect(result.rows).toHaveLength(2);
  });

  test("maps each parameter onto the type Druid expects, in order", async () => {
    const session = await connectProvider();

    await query(session, "SELECT 1 WHERE a = ? AND b = ? AND c = ? AND d = ?", ["emea", 5, 1.5, true]);

    expect(bodyWith("a = ?").parameters).toEqual([
      { type: "VARCHAR", value: "emea" },
      { type: "BIGINT", value: 5 },
      { type: "DOUBLE", value: 1.5 },
      { type: "BOOLEAN", value: true },
    ]);
  });

  test("sends no parameters for a statement that has none", async () => {
    const session = await connectProvider();

    await query(session, "SELECT COUNT(*) FROM libredb_demo");

    expect(bodyWith("COUNT(*)")).not.toHaveProperty("parameters");
  });

  test("accepts an empty parameter array, which is how the app calls every provider", async () => {
    const session = await connectProvider();

    expect(await query(session, "SELECT COUNT(*) FROM libredb_demo", [])).toBeDefined();
    expect(bodyWith("COUNT(*)")).not.toHaveProperty("parameters");
  });

  test("keeps both columns of a duplicated output name", async () => {
    // Live-verified and the reason the array result format was chosen: with the
    // object format `SELECT 1 AS c, 2 AS c` answers [{"c":...},{"c":2}] and the
    // first column is simply gone. A record cannot hold the repeat either, so the
    // second one is disambiguated as the row is built.
    const session = await connectProvider();
    replyFor = () => ok(DUPLICATE_COLUMN_BODY);

    const result = await query(session, "SELECT 1 AS c, 2 AS c");

    expect(result.fields).toEqual(["c", "c (2)"]);
    expect(result.rows).toEqual([{ c: 1, "c (2)": 2 }]);
    expect(result.rowCount).toBe(1);
  });

  test("numbers a repeat past a name the statement declares later", async () => {
    // `SELECT 1 AS a, 2 AS a, 3 AS "a (2)"`: the third column is the user's own `a (2)`,
    // so the repeat of `a` is numbered `a (3)` and every value stays under its own name.
    const session = await connectProvider();
    replyFor = () => ok('[["a","a","a (2)"],["LONG","LONG","LONG"],["INTEGER","INTEGER","INTEGER"],[1,2,3]]');

    const result = await query(session, 'SELECT 1 AS a, 2 AS a, 3 AS "a (2)"');

    expect(result.fields).toEqual(["a", "a (3)", "a (2)"]);
    expect(result.rows).toEqual([{ a: 1, "a (3)": 2, "a (2)": 3 }]);
  });

  test("delivers a 64-bit id exactly, as the string it has to become", async () => {
    // The value on the wire is the unquoted number 9007199254740993, which
    // JSON.parse turns into ...992 with no error at all. Druid has no
    // server-side quoting setting, so the raw body is rewritten before parsing
    // and the value reaches the grid as an exact string - the same thing the `pg`
    // driver already does for int8.
    const session = await connectProvider();
    replyFor = () => ok(BIGINT_BODY);

    const result = await query(session, 'SELECT id, name, snowflake_id FROM "libredb_demo" LIMIT 1');

    expect(result.rows[0].snowflake_id).toBe("9007199254740993");
    expect(result.rows[0].id).toBe(1000);
  });

  test("describes the columns of a result set with no rows", async () => {
    // Live-verified: `WHERE id = -1` still answers all three header rows, so an
    // empty grid still knows what it would have shown.
    const session = await connectProvider();
    replyFor = () => ok(NO_ROWS_BODY);

    const result = await query(session, "SELECT id FROM libredb_demo WHERE id = -1");

    expect(result.rows).toEqual([]);
    expect(result.fields).toEqual(["id"]);
    expect(result.rowCount).toBe(0);
  });

  test("counts the rows it returned, because no Druid statement mutates", async () => {
    // There is no written-row count to fall back on: UPDATE and DELETE are not in
    // the grammar and INSERT/REPLACE need the MSQ task engine, so the row count
    // is the number of rows returned and nothing else.
    const session = await connectProvider();

    const result = await query(session, 'SELECT id FROM "libredb_demo"');

    expect(result.rowCount).toBe(result.rows.length);
  });

  test("labels each column with its SQL type, the trustworthy half of the pair (#273)", async () => {
    // The native type LIES for an expression - `CURRENT_TIMESTAMP` is native LONG
    // for an ISO string and `(1 = 1)` is native LONG for a boolean - so the SQL
    // type is the one a column may be labelled with. The two disagree even here
    // (native LONG against SQL BIGINT), which is what proves which map travels.
    const session = await connectProvider();

    const result = await query(session, 'SELECT id, region, qty FROM "libredb_demo"');

    const columnTypes = columnTypesOf(result);
    expect(columnTypes).toEqual({ id: "BIGINT", region: "VARCHAR", qty: "BIGINT" });
    expect(Object.values(columnTypes)).not.toContain("LONG");
    expect(Object.keys(columnTypes)).toEqual(result.fields);
  });

  test("leaves the type channel absent when the payload declared no types", async () => {
    const session = await connectProvider();
    replyFor = () => ok(UNTYPED_BODY);

    const result = await query(session, "SELECT id FROM libredb_demo");

    expect(result.fields).toEqual(["id"]);
    expect(result.columns).toEqual([{ name: "id" }]);
    expect("type" in (result.columns[0] ?? {})).toBe(false);
  });

  test("warns that a 200 is incomplete when the cluster could not reach every segment (#273)", async () => {
    // The hazard this channel exists for: the status is 200, the rows look like a
    // complete answer, and part of the data was simply not there. Needs a
    // multi-server cluster to provoke live, so the declaring response is fed here.
    const session = await connectProvider();
    replyFor = () => withUnavailableSegments(DEMO_BODY, 2);

    const result = await query(session, 'SELECT id, region, qty FROM "libredb_demo"');

    expect(result.warnings).toEqual([
      { message: "This result is incomplete: 2 segments of the queried data were unavailable." },
    ]);
    expect(result.rows).toHaveLength(2);
  });

  test("says one segment in the singular", async () => {
    const session = await connectProvider();
    replyFor = () => withUnavailableSegments(DEMO_BODY, 1);

    const result = await query(session, 'SELECT id FROM "libredb_demo"');

    expect(result.warnings).toEqual([
      { message: "This result is incomplete: 1 segment of the queried data was unavailable." },
    ]);
  });

  test("leaves the warnings channel absent when the cluster answered completely", async () => {
    const session = await connectProvider();
    replyFor = () => withUnavailableSegments(DEMO_BODY, 0);

    const result = await query(session, 'SELECT id FROM "libredb_demo"');

    expect(result.warnings).toEqual([]);
  });

  test("leaves the warnings channel absent when the answer said nothing about availability", async () => {
    const session = await connectProvider();
    replyFor = () => ok(DEMO_BODY);

    const result = await query(session, 'SELECT id FROM "libredb_demo"');

    expect(result.warnings).toEqual([]);
  });
});

// ============================================================================
// Error mapping
// ============================================================================

describe("DruidProvider error mapping", () => {
  test("a mistyped datasource becomes a QueryError carrying Druid's own message", async () => {
    const session = await connectProvider();
    replyFor = () => fail(400, UNKNOWN_DATASOURCE);

    const error = await rejection(query(session, "SELECT * FROM nope"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("Object 'nope' not found (line [1], column [15])");
  });

  test("the message never degrades to the envelope's discriminator", async () => {
    // `error` holds the literal string "druidException" in the modern envelope,
    // so showing it would print that word to the person who mistyped a name.
    const session = await connectProvider();
    replyFor = () => fail(400, UNKNOWN_DATASOURCE);

    const error = await rejection(query(session, "SELECT * FROM nope"));

    expect(error.message).not.toMatch(/druidException/);
  });

  test("an HTTP 500 for a divide by zero is still the user's own error", async () => {
    // Live-verified and the reason nothing here classifies on the status:
    // `SELECT 1/0` answers 500 with `persona: ADMIN` and `category:
    // UNCATEGORIZED` for an ordinary mistake. Reading 5xx as "the cluster is
    // broken" would tell the user something false.
    const session = await connectProvider();
    replyFor = () => fail(500, DIVIDE_BY_ZERO);

    const error = await rejection(query(session, "SELECT 1/0 AS z"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("/ by zero");
  });

  test("an exceeded deadline becomes a TimeoutError, from the legacy envelope", async () => {
    const session = await connectProvider();
    replyFor = () => fail(504, LEGACY_TIMEOUT);

    const error = await rejection(query(session, "SELECT COUNT(*) FROM libredb_demo"));

    expect(recordOf(error).kind).toBe("timeout");
    expect(error.message).toMatch(/timed out/);
  });

  test("a cancelled query becomes a QueryCancelledError", async () => {
    const session = await connectProvider();
    replyFor = () => fail(500, CANCELED_BODY);

    const error = await rejection(query(session, "SELECT COUNT(*) FROM libredb_demo"));

    expect(recordOf(error).kind).toBe("cancelled");
  });

  test("a denial becomes an AuthenticationError", async () => {
    const session = await connectProvider();
    denyEverything();

    const error = await rejection(query(session, "SELECT * FROM sys.segments"));

    expect(recordOf(error).kind).toBe("authentication");
  });

  test("a socket that never reached the cluster becomes a ConnectionError", async () => {
    const session = await connectProvider();
    replyFor = () => DROPS_THE_SOCKET;

    const error = await rejection(query(session, CONNECT_PROBE));

    expect(recordOf(error).kind).toBe("connection");
  });

  test("a client-side stall becomes a TimeoutError", async () => {
    const session = await connectProvider();
    replyFor = () => NEVER_ANSWERS;

    const error = await rejection(query(session, CONNECT_PROBE, undefined, callContext(200)));

    expect(recordOf(error).kind).toBe("timeout");
  });

  test("a connection that never opened stays a ConnectionError naming the address (#1431)", async () => {
    // A connect that times out says "timed out", which a message-based mapping
    // reads as a slow query; the transport's failure kind keeps it a connection
    // problem. Each answer closes its socket, so the statement dials again through
    // the egress service's lookup, which now answers nothing.
    closeEachSocket = true;
    const session = await connectProvider({ connection: { host: "druid.example.test", port: server.port } });
    lookupHangs = true;

    const error = await rejection(query(session, CONNECT_PROBE, undefined, callContext(200)));

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toContain(`druid.example.test:${server.port}`);
  });

  test("connect reports a connection that never opened without query advice (#1431)", async () => {
    lookupHangs = true;

    const error = await rejection(
      openSession(
        loopbackTransport,
        openContext({
          connection: { host: "druid.example.test", port: server.port },
          deadline: Date.now() + 200,
          statementTimeoutMs: undefined,
        }),
      ),
    );

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toContain(`druid.example.test:${server.port}`);
    expect(error.message).not.toMatch(/query timeout/i);
  });

  test("a truncated response reports the incomplete answer it is", async () => {
    // Live-reproduced: a large streamed result cancelled mid-flight answers 200,
    // streams megabytes and then simply stops. Druid signals it by withholding a
    // response TRAILER, which the request does not read, so the cut body is the
    // only evidence there is - and reporting an empty success would be far worse.
    const session = await connectProvider();
    replyFor = () => ok('[["pad"],["STRING"],["VARCHAR"],["gammagammagam');

    const error = await rejection(query(session, "SELECT REPEAT(name, 200000) FROM libredb_demo"));

    expect(recordOf(error).kind).toBe("database");
    expect(error.message).toMatch(/incomplete/);
  });

  test("a proxy's HTML error page still surfaces as a database error naming the status", async () => {
    const session = await connectProvider();
    replyFor = () => fail(502, "<html><head><title>502 Bad Gateway</title></head></html>");

    const error = await rejection(query(session, CONNECT_PROBE));

    expect(recordOf(error).kind).toBe("database");
    expect(error.message).toMatch(/HTTP 502/);
  });

  test("an unmappable parameter is refused before anything leaves the process", async () => {
    // Sending a value the server would misread is worse than refusing it:
    // JSON.stringify turns NaN and Infinity into `null`, which Druid would
    // compare against as a null.
    const session = await connectProvider();
    sentSql = [];

    const error = await rejection(query(session, "SELECT 1 WHERE x = ?", [Symbol("s")]));

    expect(recordOf(error).kind).toBe("database");
    expect(error.message).toContain("Druid has no parameter type for a value of type symbol");
    expect(sentSql).toEqual([]);
  });

  test.each<[string, string, string]>([
    ["INSERT", "INSERT INTO libredb_demo SELECT * FROM libredb_rollup", UNSUPPORTED_INSERT],
    ["UPDATE", "UPDATE libredb_demo SET qty = 1 WHERE id = 1", UNSUPPORTED_UPDATE],
  ])("surfaces Druid's own explanation of why %s is unsupported", async (_label, sql, envelope) => {
    // Deliberately NOT special-cased: the server's message already names both the
    // reason and the alternative ("consider using MSQ"), which is more useful
    // than anything the provider could substitute.
    const session = await connectProvider();
    replyFor = () => fail(400, envelope);

    const error = await rejection(query(session, sql));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe(JSON.parse(envelope).errorMessage as string);
  });
});

// ============================================================================
// Schema
// ============================================================================

describe("DruidProvider schema", () => {
  test("declares no schema list or relations read: the object tree is the one schema surface", () => {
    // The split does not fit Druid: with no user-defined indexes and no foreign
    // keys, a schema list would be byte-identical to the tree's listing and a
    // relations read would spend a round trip to answer nothing per datasource.
    const impl = druidProviderImpl(loopbackTransport);

    expect(Object.keys(impl.objects ?? {})).toEqual(["tree"]);
    expect(manifest.calls.objects).toEqual({ tree: "offered", source: "not-offered", keyScan: "not-offered" });
  });
});

// ============================================================================
// Monitoring
// ============================================================================

describe("DruidProvider monitoring", () => {
  test("getOverview describes the cluster from four separate reads", async () => {
    // Four rather than one joined statement: `sys` permissions are granted per
    // table, so a cluster that declines sys.tasks must still report the
    // datasource count INFORMATION_SCHEMA answers happily.
    const session = await connectProvider();

    const overview = await overviewOf(session);

    expect(overview.version).toBe("37.0.0");
    expect(overview.uptime).toBe("1.14h");
    expect(overview.startTime).toEqual(new Date("2026-08-03T14:29:00.534Z"));
    expect(overview.databaseSizeBytes).toBe(19617);
    expect(overview.databaseSize).toBe("19.16 KB");
    expect(overview.tableCount).toBe(2);
    // No index objects exist, and Druid publishes no connection limit anywhere in
    // SQL - it has no pool - so both would be numbers the editor made up.
    expect(overview.indexCount).toBe(0);
    expect(overview.maxConnections).toBe(0);
  });

  test("getOverview reads an absent row as zero running tasks", async () => {
    // The ordinary case on a quiet cluster: the aggregate answers with the column
    // rows and NO data row, which is not the same as a row holding 0.
    const session = await connectProvider();

    expect((await overviewOf(session)).activeConnections).toBe(0);
  });

  test("getOverview counts a running ingestion task as the occupied slot it is", async () => {
    // Druid has no query sessions to count, so a running task is the only
    // activity it can report.
    const session = await connectProvider();
    overrideSurface(DRUID_RUNNING_TASK_COUNT_SQL, ok(ONE_RUNNING_TASK_BODY));

    expect((await overviewOf(session)).activeConnections).toBe(1);
  });

  test("getOverview degrades to unknown rather than claiming the cluster just booted", async () => {
    const session = await connectProvider();
    denyEverything();

    const overview = await overviewOf(session);

    expect(overview.version).toBe("unknown");
    expect(overview.uptime).toBe("unknown");
    expect(overview.startTime).toBeUndefined();
    expect(overview.activeConnections).toBe(0);
    expect(overview.databaseSizeBytes).toBe(0);
    expect(overview.tableCount).toBe(0);
  });

  test("a monitoring failure that is not a denial propagates", async () => {
    const session = await connectProvider();
    replyFor = () => fail(500, DIVIDE_BY_ZERO);

    const error = await rejection(overviewOf(session));

    expect(recordOf(error).kind).toBe("query");
  });

  test("getPerformanceMetrics is not offered, and asks nothing", async () => {
    // Druid's cache and query metrics reach a metrics emitter - statsd, Kafka, the
    // log - and never a SQL-readable table, so every figure would be a number the
    // editor made up: the manifest does not offer the panel.
    const session = await connectProvider();
    sentSql = [];

    expect(engine?.facets.monitoring.performance).toBe("not-offered");
    await rejection(panel(session, { panel: "performance" }, callContext()));
    expect(sentSql).toEqual([]);
  });

  test("getSlowQueries is not offered and sends no statement, because there is no query log", async () => {
    // Not a switched-off feature and not a permission gate: there is no sys
    // table, no endpoint and no file holding finished queries, so unlike
    // ClickHouse's system.query_log there is nothing to ask.
    const session = await connectProvider();
    sentSql = [];

    expect(engine?.facets.monitoring.slowQueries).toBe("not-offered");
    await rejection(panel(session, { panel: "slowQueries", limit: 5 }, callContext()));
    expect(sentSql).toEqual([]);
  });

  test("getIndexStats is not offered and sends no statement, because no index objects exist", async () => {
    const session = await connectProvider();
    sentSql = [];

    expect(engine?.facets.monitoring.indexes).toBe("not-offered");
    await rejection(panel(session, { panel: "indexes", schema: "druid" }, callContext()));
    expect(sentSql).toEqual([]);
  });

  test("getActiveSessions describes the unfinished tasks, timed against the server's own clock", async () => {
    // `sys.tasks.duration` is -1 for every task this read selects (live-verified
    // against a noop task submitted to the running cluster), so the age is
    // CURRENT_TIMESTAMP minus created_time - both values from the server, since
    // the editor's clock may be skewed and no expression over a sys column plans.
    const session = await connectProvider();
    overrideSurface(DRUID_ACTIVE_TASK_SQL, ok(ACTIVE_TASKS_BODY));

    const sessions = await sessionsOf(session);

    expect(sessions[0]).toEqual({
      pid: "noop_2026-08-03T15:41:40.345Z_166088c6-0e19-4ba0-8b75-873392f4ce34",
      // sys.tasks records no submitter identity - a druid-basic-security cluster
      // puts it in the audit log - and borrowing the connection's user would
      // credit it with a task it did not submit.
      user: "unknown",
      // Live-verified: a task with no datasource reports the literal "none".
      database: "none",
      applicationName: "Druid ingestion task",
      state: "RUNNING",
      // The task TYPE, which is the closest thing a task has to a statement.
      query: "noop",
      queryStart: new Date("2026-08-03T15:41:40.346Z"),
      duration: "22.86s",
      durationMs: 22864,
    });
    expect(sessions[1].database).toBe("libredb_demo");
    expect(sessions[1].query).toBe("index_parallel");
    expect(sessions[1].durationMs).toBe(4083730);
  });

  test("getActiveSessions never prints the -1 the duration column carries", async () => {
    const session = await connectProvider();
    overrideSurface(DRUID_ACTIVE_TASK_SQL, ok(ACTIVE_TASKS_BODY));

    const sessions = await sessionsOf(session);

    expect(sessions.every((one) => one.durationMs > 0)).toBe(true);
    expect(sessions.map((one) => one.duration)).not.toContain("-1ms");
  });

  test("getActiveSessions caps the rows, defaulting to 50", async () => {
    const session = await connectProvider();

    await sessionsOf(session, 7);
    await sessionsOf(session, 50);
    await sessionsOf(session, 0);

    const reads = sentSql.filter((sql) => sql.startsWith(DRUID_ACTIVE_TASK_SQL));
    expect(reads[0]).toBe(`${DRUID_ACTIVE_TASK_SQL} LIMIT 7`);
    expect(reads[1]).toBe(`${DRUID_ACTIVE_TASK_SQL} LIMIT 50`);
    expect(reads[2]).toBe(`${DRUID_ACTIVE_TASK_SQL} LIMIT 50`);
  });

  test("getActiveSessions is empty on a quiet cluster and on a denied one", async () => {
    const session = await connectProvider();

    expect(await sessionsOf(session)).toEqual([]);
    denyEverything();
    expect(await sessionsOf(session)).toEqual([]);
  });

  test("getTableStats reports rows and bytes per datasource, from the active segments", async () => {
    // Active only: `sys.segments` still lists a segment that a compaction or a
    // re-ingestion superseded, so summing everything would double-count both the
    // rows and the bytes.
    const session = await connectProvider();

    const stats = await tablesOf(session);

    expect(stats).toEqual([
      {
        schemaName: "druid",
        tableName: "libredb_demo",
        rowCount: 50,
        // The dimension indexes are inside the segment, so the table size and the
        // total size are the same number rather than one being the other plus an
        // index total - and the optional index size stays absent.
        tableSize: "9.96 KB",
        tableSizeBytes: 10203,
        totalSize: "9.96 KB",
        totalSizeBytes: 10203,
      },
      {
        schemaName: "druid",
        tableName: "libredb_rollup",
        rowCount: 20,
        tableSize: "9.19 KB",
        tableSizeBytes: 9414,
        totalSize: "9.19 KB",
        totalSizeBytes: 9414,
      },
    ]);
  });

  test("getTableStats answers a foreign schema without a round trip", async () => {
    // `druid` is the only schema holding datasources, so any other value selects
    // nothing, and a predicate that can never match is slower and less obviously
    // right than not asking.
    const session = await connectProvider();
    sentSql = [];

    expect(await tablesOf(session, "sys")).toEqual([]);
    expect(sentSql).toEqual([]);
    expect(await tablesOf(session, "druid")).toHaveLength(2);
    expect(sentSql).toHaveLength(1);
  });

  test("getTableStats returns empty when sys.segments is denied", async () => {
    const session = await connectProvider();
    denyEverything();

    expect(await tablesOf(session)).toEqual([]);
  });

  test("getStorageStats reports each historical's segment cache", async () => {
    // The historicals are the only processes that hold segments: live-verified,
    // the Coordinator, Overlord, Broker, Router and MiddleManager rows of this
    // same table all report curr_size 0 and max_size 0.
    const session = await connectProvider();

    const storage = await storageOf(session);

    expect(storage).toEqual([
      {
        name: "172.18.0.5:8083",
        location: "172.18.0.5",
        size: "19.16 KB",
        sizeBytes: 19617,
        // 19 KB in a 300 GB cache: the honest rounded percentage really is 0.
        usagePercent: 0,
      },
    ]);
  });

  test("getStorageStats divides by the configured capacity when there is some in use", async () => {
    // Constructed rather than captured: this cluster's historical is nearly
    // empty, so a meaningful percentage needs a fuller cache than it has.
    const session = await connectProvider();
    overrideSurface(
      DRUID_HISTORICAL_STORAGE_SQL,
      ok(
        '[["server","host","currSize","maxSize"],["STRING","STRING","LONG","LONG"],' +
          '["VARCHAR","VARCHAR","BIGINT","BIGINT"],["172.18.0.5:8083","172.18.0.5",150000000000,300000000000]]',
      ),
    );

    expect((await storageOf(session))[0].usagePercent).toBe(50);
  });

  test("getStorageStats survives a historical with no configured capacity", async () => {
    // A zero denominator is real data here rather than a defensive guess, and a
    // flattering 100% would report a fault that does not exist.
    const session = await connectProvider();
    overrideSurface(
      DRUID_HISTORICAL_STORAGE_SQL,
      ok(
        '[["server","host","currSize","maxSize"],["STRING","STRING","LONG","LONG"],' +
          '["VARCHAR","VARCHAR","BIGINT","BIGINT"],["172.18.0.5:8083","172.18.0.5",0,0]]',
      ),
    );

    expect((await storageOf(session))[0].usagePercent).toBe(0);
  });

  test("getStorageStats returns empty when sys.servers is denied", async () => {
    const session = await connectProvider();
    denyEverything();

    expect(await storageOf(session)).toEqual([]);
  });

  test("getHealth says the cache ratio is unavailable rather than inventing one", async () => {
    // The field is a STRING, so it can say so - and a fabricated low number would
    // trip the cache-ratio threshold into reporting a fault that does not exist.
    // Studio's other providers spell an unavailable ratio this way too.
    const session = await connectProvider();
    overrideSurface(DRUID_ACTIVE_TASK_SQL, ok(ACTIVE_TASKS_BODY));

    const answer = await health(session, callContext());

    expect(answer.cacheHitRatio).toBe("N/A");
    expect(answer.activeConnections).toBe(0);
    expect(answer.databaseSize).toBe("19.16 KB");
    expect(answer.slowQueries).toEqual([]);
    expect(answer.activeSessions[0]).toEqual({
      pid: "noop_2026-08-03T15:41:40.345Z_166088c6-0e19-4ba0-8b75-873392f4ce34",
      user: "unknown",
      database: "none",
      state: "RUNNING",
      query: "noop",
      duration: "22.86s",
    });
  });

  test("getHealth reads at most ten sessions", async () => {
    const session = await connectProvider();

    await health(session, callContext());

    expect(sqlWith(DRUID_ACTIVE_TASK_SQL)).toBe(`${DRUID_ACTIVE_TASK_SQL} LIMIT 10`);
  });

  test("getMonitoringData survives a user who may read nothing", async () => {
    // Every panel the manifest offers, read through the record as Studio's host
    // reads them; Druid has no query log, no cache figure and no secondary index to
    // read: never read, listed instead.
    const session = await connectProvider();
    denyEverything();

    expect((await overviewOf(session)).version).toBe("unknown");
    expect(await sessionsOf(session)).toEqual([]);
    expect(await tablesOf(session)).toEqual([]);
    expect(await storageOf(session)).toEqual([]);
    expect(panelsStated("offered")).toEqual(["overview", "activeSessions", "tables", "storage"]);
    expect(panelsStated("not-offered")).toEqual(["performance", "slowQueries", "indexes"]);
  });

  test("getMonitoringData fills every panel on a healthy cluster", async () => {
    const session = await connectProvider();
    overrideSurface(DRUID_ACTIVE_TASK_SQL, ok(ACTIVE_TASKS_BODY));

    expect((await overviewOf(session)).version).toBe("37.0.0");
    expect(await sessionsOf(session)).toHaveLength(2);
    expect(await tablesOf(session)).toHaveLength(2);
    expect(await storageOf(session)).toHaveLength(1);
  });
});

// ============================================================================
// Maintenance
// ============================================================================

describe("DruidProvider maintenance", () => {
  test.each<[string]>([["vacuum"], ["analyze"], ["reindex"], ["kill"], ["optimize"], ["check"]])(
    "offers no %s, because SQL reaches no Druid equivalent",
    () => {
      // The manifest leaves its maintenance list out, so the UI never offers any of
      // these, and the record serves no maintenance call: a direct API call is
      // refused by Studio's host before any statement.
      expect(engine?.facets).not.toHaveProperty("maintenance");
      expect(manifest.calls.maintenance.run).toBe("not-offered");
      expect(druidProviderImpl(loopbackTransport).maintenance?.run).toBeUndefined();
    },
  );
});

// ============================================================================
// EXPLAIN (the round trip the manifest's explain format promises)
// ----------------------------------------------------------------------------
// The functions that build the statement and render the plan are the package's
// (src/plan.ts), held by tests/unit/plan.test.ts; what the transport owes them is
// the answer's shape.
// ============================================================================

describe("DruidProvider explain", () => {
  test("the EXPLAIN answer carries PLAN, RESOURCES and ATTRIBUTES", async () => {
    // The upper-case column names the Broker sends are what the renderer reads:
    // if the transport ever lower-cased or renamed the header row, the renderer
    // would fall back to the raw rows and no tree would ever render. Each cell is
    // JSON TEXT, left for the renderer to parse.
    const session = await connectProvider();

    const result = await query(session, 'EXPLAIN PLAN FOR SELECT * FROM "libredb_demo" LIMIT 500');

    expect(result.fields).toEqual(["PLAN", "RESOURCES", "ATTRIBUTES"]);
    expect(result.rows).toEqual([
      {
        PLAN: JSON.stringify(EXPLAIN_PLAN),
        RESOURCES: JSON.stringify(EXPLAIN_RESOURCES),
        ATTRIBUTES: JSON.stringify(EXPLAIN_ATTRIBUTES),
      },
    ]);
  });

  test("the EXPLAIN answer the transport hands is drawn by the package's renderer", async () => {
    const session = await connectProvider();

    const result = await query(session, 'EXPLAIN PLAN FOR SELECT * FROM "libredb_demo" LIMIT 500');
    const plan = renderPlan("druid-native", result.rows);

    expect(plan?.raw).toEqual({ plan: EXPLAIN_PLAN, resources: EXPLAIN_RESOURCES, attributes: EXPLAIN_ATTRIBUTES });
    expect(plan?.root?.label).toBe("scan");
    expect(plan?.root?.children.map((step) => step.label)).toEqual(["table libredb_demo", "granularity: all"]);
  });
});

// ============================================================================
// The end of a scope and the transaction: the absence is declared, not accidental (D75)
// ============================================================================

describe("the console's scope and transaction", () => {
  test("are not offered", () => {
    expect(manifest.calls.console).toMatchObject({ endScope: "not-offered", transaction: "not-offered" });
    expect(Object.keys(druidProviderImpl(loopbackTransport).console)).toEqual(["execute"]);
  });
});

// ============================================================================
// Agent read-only execution (a read-only execute)
// ----------------------------------------------------------------------------
// Driven through the transport the record's open is handed, one that records every call, so the order and the options
// of each request are pinned: the engine probe before every statement, a fresh query id per request, the call's
// deadline and the budget's byte cap, and the cancel of the statement's own id past the deadline. The answers are the
// ones this package's tests/fixtures/druid/37.0.0/agent-boundary/ records.
// ============================================================================

const NATIVE_INSERT_REFUSAL = new DruidTransportError(
  "INSERT operations are not supported by requested SQL engine [native], consider using MSQ.",
  "INVALID_INPUT",
  "invalidInput",
  "USER",
);
const PROBE =
  /^INSERT INTO "libredb_agent_probe_[0-9a-f]{24}" SELECT TIME_PARSE\('2026-01-01'\) AS __time PARTITIONED BY ALL$/;
const EXPLAIN = "EXPLAIN PLAN FOR\n";
/** The planner's answer for a statement over one datasource, as Druid 37.0.0 answers it (capture 08). */
const PLANNED = {
  PLAN: JSON.stringify([{ query: { queryType: "scan", dataSource: { type: "table", name: "t" } } }]),
  RESOURCES: JSON.stringify([{ name: "t", type: "DATASOURCE" }]),
  ATTRIBUTES: '{"statementType":"SELECT"}',
};

const rowsOf = (rows: Record<string, unknown>[]): DruidQueryResult => ({
  rows,
  fieldNames: rows.length === 0 ? [] : Object.keys(rows[0]),
  sqlTypes: {},
  nativeTypes: {},
  executionTimeMs: 4,
  unavailableSegments: null,
});

interface AgentCall {
  sql: string;
  opts: DruidAgentQueryOptions;
}

/**
 * A transport answering the probe with the native engine's refusal, the planner's question with `plan`, and every
 * other statement from `answer`.
 */
function recording(
  answer: (sql: string, opts: DruidAgentQueryOptions) => Promise<DruidQueryResult> = async () => rowsOf([{ n: 1 }]),
  plan: (sql: string, opts: DruidAgentQueryOptions) => Promise<DruidQueryResult> = async () => rowsOf([PLANNED]),
) {
  const agent: AgentCall[] = [];
  const cancels: { queryId: string; signal: AbortSignal }[] = [];
  const editor: string[] = [];
  let cancelAnswer: () => Promise<DruidCancelOutcome> = async () => "cancelled";
  const transport: DruidTransport = {
    kind: "http",
    query: async (sql) => {
      editor.push(sql);
      return rowsOf([{ EXPR$0: 1 }]);
    },
    agentQuery: async (sql, opts) => {
      agent.push({ sql, opts });
      if (PROBE.test(sql)) throw NATIVE_INSERT_REFUSAL;
      if (sql.startsWith(EXPLAIN)) return plan(sql, opts);
      return answer(sql, opts);
    },
    cancel: async (queryId, signal) => {
      cancels.push({ queryId, signal });
      return cancelAnswer();
    },
    close: async () => undefined,
  };
  return {
    transport,
    agent,
    cancels,
    editor,
    answerCancel: (next: () => Promise<DruidCancelOutcome>) => {
      cancelAnswer = next;
    },
  };
}

describe("queryReadOnly", () => {
  const AGENT_BUDGET: ReadBudget = { maxRows: 3, maxBytes: 1000 };
  /** The time the agent's calls have, the legacy budget's statement timeout. */
  const AGENT_TIME_MS = 30000;
  const AGENT_POLICY = { readOnly: true, sendsStatements: true };

  async function open(recorded: ReturnType<typeof recording>, policy: Partial<OpenPolicy> = AGENT_POLICY) {
    return (await openSession(() => recorded.transport, openContext({ policy }))).handle;
  }

  /** The agent's read of `sql` on `session` within `budget`, the call's deadline `timeMs` away. */
  function readOnly(
    session: DruidSession,
    sql: string,
    budget: ReadBudget = AGENT_BUDGET,
    timeMs = AGENT_TIME_MS,
    mode?: "execute" | "estimate-plan",
  ) {
    return execute(
      session,
      { statement: sql, page: { unlimited: true }, readOnly: { budget, ...(mode === undefined ? {} : { mode }) } },
      callContext(timeMs),
    ).then(readAnswer);
  }

  test("an open under the profile proves the native engine, after the editor's probe", async () => {
    const recorded = recording();
    await open(recorded);
    expect(recorded.editor).toEqual([CONNECT_PROBE]);
    expect(recorded.agent).toHaveLength(1);
    expect(recorded.agent[0].sql).toMatch(PROBE);
    expect(recorded.agent[0].opts).toMatchObject({ timeoutMs: 15000, maxResponseBytes: 65536 });
  });

  test("an editor open and an open that sends no statement send no probe", async () => {
    for (const policy of [{}, { readOnly: true }, { readOnly: true, sendsStatements: false }]) {
      const recorded = recording();
      // oxlint-disable-next-line no-await-in-loop -- each policy opens its own session, one after the other.
      await open(recorded, policy);
      expect(recorded.agent).toEqual([]);
    }
  });

  test("an open whose probe the server runs is refused with the profile's own error, and closes its transport", async () => {
    const recorded = recording();
    let closed = false;
    recorded.transport.agentQuery = async () => rowsOf([]);
    recorded.transport.close = async () => {
      closed = true;
    };
    const error = await rejection(open(recorded));
    expect(recordOf(error)).toMatchObject({ kind: "execution-profile", reasonCode: "PROFILE_SERVER_UNENFORCED" });
    expect(closed).toBe(true);
  });

  test("refuses on a handle not opened under the profile, sending nothing", async () => {
    const recorded = recording();
    const session = await open(recorded, {});
    const error = await rejection(readOnly(session, "SELECT 1 AS a"));
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toBe("Read-only execution requires a provider opened under the agent read-only profile");
    expect(recorded.agent).toEqual([]);
  });

  test("probes the engine again before every statement, then sends the statement under a fresh id, the budget's timeout and its byte cap", async () => {
    const recorded = recording();
    const session = await open(recorded);
    const first = await readOnly(session, "SELECT 1 AS a");
    await readOnly(session, "SELECT 2 AS a");
    expect(first.rows).toEqual([{ n: 1 }]);
    expect(first.fields).toEqual(["n"]);
    const sent = recorded.agent.map((call) => (PROBE.test(call.sql) ? "probe" : call.sql));
    expect(sent).toEqual([
      "probe",
      "probe",
      "EXPLAIN PLAN FOR\nSELECT 1 AS a",
      "SELECT 1 AS a",
      "probe",
      "EXPLAIN PLAN FOR\nSELECT 2 AS a",
      "SELECT 2 AS a",
    ]);
    const statements = recorded.agent.filter((call) => !PROBE.test(call.sql));
    for (const call of statements) {
      // The call's time left when it started: the deadline one call's planner question and statement share.
      expect(call.opts.timeoutMs).toBeGreaterThan(AGENT_TIME_MS - 1000);
      expect(call.opts.timeoutMs).toBeLessThanOrEqual(AGENT_TIME_MS);
      expect(call.opts.maxResponseBytes).toBe(2 * 1000 + 65536);
      expect(call.opts.queryId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(recorded.agent[2].opts.timeoutMs).toBe(recorded.agent[3].opts.timeoutMs);
    const ids = recorded.agent.map((call) => call.opts.queryId);
    expect(new Set(ids).size).toBe(ids.length);
    const probes = recorded.agent.filter((call) => PROBE.test(call.sql)).map((call) => call.sql);
    expect(new Set(probes).size).toBe(probes.length);
    // The probe, the planner's question and the statement of one call share its deadline.
    expect(recorded.agent[1].opts.signal).toBe(recorded.agent[2].opts.signal);
    expect(recorded.agent[2].opts.signal).toBe(recorded.agent[3].opts.signal);
    expect(recorded.agent[1].opts.timeoutMs).toBe(15000);
  });

  test("a statement the planner says reads beyond the datasources is refused before it is sent", async () => {
    const sysScan = rowsOf([
      {
        PLAN: "BindableAggregate(group=[{}], n=[COUNT()])\n  BindableTableScan(table=[[sys, segments]])\n",
        RESOURCES: "[]",
        ATTRIBUTES: '{"statementType":"SELECT"}',
      },
    ]);
    const recorded = recording(undefined, async () => sysScan);
    const session = await open(recorded);
    // A spelling the statement fence reads as another name: only the planner's answer names sys.segments.
    const sql = 'SELECT COUNT(*) AS n FROM "segments"';
    const error = await rejection(readOnly(session, sql));
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toBe(druidAgentReachRefusal(sysScan) ?? "admitted");
    expect(error.message).toContain("the table sys.segments");
    expect(recorded.agent.at(-1)?.sql).toBe(`EXPLAIN PLAN FOR\n${sql}`);
    expect(recorded.agent.filter((call) => call.sql === sql)).toEqual([]);
  });

  test("a planner's answer past the statement's byte cap is refused as unreadable, and the statement is not sent", async () => {
    const recorded = recording(undefined, async (_sql, opts) => {
      throw new DruidAnswerTooLargeError(`The answer passed ${opts.maxResponseBytes} bytes`);
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT n FROM t"));
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toEndWith(
      "; the planner's account of what this statement reads could not be read, so it was not sent.",
    );
    expect(recorded.agent.at(-1)?.opts.maxResponseBytes).toBe(2 * 1000 + 65536);
    expect(recorded.agent.filter((call) => call.sql === "SELECT n FROM t")).toEqual([]);
    expect(recorded.cancels).toEqual([]);
  });

  test("a datasource the planner refuses the user is the statement's to repair, and the statement is not sent", async () => {
    const recorded = recording(undefined, async () => {
      throw new DruidTransportError(
        "Druid refused the statement with HTTP 403: Unauthorized",
        "FORBIDDEN",
        "forbidden",
      );
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT n FROM other"));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(error.message).toBe("Druid refused the statement with HTTP 403: Unauthorized");
    expect(recorded.agent.filter((call) => call.sql === "SELECT n FROM other")).toEqual([]);
  });

  test("a statement the planner cannot plan is the statement's to repair, in the server's words", async () => {
    const recorded = recording(undefined, async () => {
      throw new DruidTransportError("Object 'nope' not found", "INVALID_INPUT", "invalidInput", "USER");
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT n FROM nope"));
    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("Object 'nope' not found");
  });

  // Measured on 37.0.0: `SELECT nope` sent raw answers line 1, column 8, and asked of the planner on a line of its own,
  // line 2, column 8, so the agent repairs the statement from the position the statement itself would have answered.
  test("a planner's refusal points at the statement's own line and column", async () => {
    const recorded = recording(undefined, async () => {
      throw new DruidTransportError(
        "Column 'nope' not found in any table (line [2], column [8])",
        "INVALID_INPUT",
        "invalidInput",
        "USER",
      );
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT nope"));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(error.message).toBe("Column 'nope' not found in any table (line [1], column [8])");
    expect(recorded.agent.filter((call) => call.sql === "SELECT nope")).toEqual([]);
  });

  test("a planner the provider cannot reach is the environment's failure, and the statement is not sent", async () => {
    const recorded = recording(undefined, async () => {
      throw new DruidTransportError(
        "Druid request failed: connection refused at 127.0.0.1:8888 (line [2], column [8])",
        undefined,
        undefined,
        null,
        "refused",
      );
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT nope"));
    expect(recordOf(error).kind).toBe("connection");
    // Only the server's own answer counts its positions over the planner's text, so this message is left as it came.
    expect(error.message).toBe("Druid request failed: connection refused at 127.0.0.1:8888 (line [2], column [8])");
    expect(recorded.agent.filter((call) => call.sql === "SELECT nope")).toEqual([]);
  });

  test("a probe the server runs mid-handle refuses the statement, which is never sent", async () => {
    const recorded = recording();
    const session = await open(recorded);
    recorded.transport.agentQuery = async (sql, opts) => {
      recorded.agent.push({ sql, opts });
      return rowsOf([]);
    };
    const error = await rejection(readOnly(session, "SELECT 1 AS a"));
    expect(recordOf(error).kind).toBe("execution-profile");
    expect(recorded.agent.at(-1)?.sql).toMatch(PROBE);
  });

  test("a probe that cannot reach the server is the environment's failure, not the statement's", async () => {
    const recorded = recording();
    const session = await open(recorded);
    recorded.transport.agentQuery = async () => {
      throw new DruidTransportError(
        "Druid request failed: connection refused at 127.0.0.1:8888",
        undefined,
        undefined,
        null,
        "refused",
      );
    };
    const error = await rejection(readOnly(session, "SELECT 1 AS a"));
    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toBe(
      "The agent read-only execution profile's check of the Druid engine could not be read: Druid request failed: connection refused at 127.0.0.1:8888",
    );
  });

  test.each([
    ["SET engine = 'msq-task'; INSERT INTO t SELECT 1 AS a PARTITIONED BY ALL"],
    ["INSERT INTO t SELECT 1 AS a PARTITIONED BY ALL"],
    ["SELECT 1 AS a; SELECT 2 AS b"],
    ["SELECT 1 AS a -- x\r, 2 AS b"],
  ])("refuses %j before anything is sent", async (sql) => {
    const recorded = recording();
    const session = await open(recorded);
    const before = recorded.agent.length;
    const error = await rejection(readOnly(session, sql));
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toBe(druidAgentStatementRefusal(sql) ?? "admitted");
    expect(recorded.agent).toHaveLength(before);
  });

  test("composes no estimating plan for the agent", async () => {
    const recorded = recording();
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT 1 AS a", AGENT_BUDGET, AGENT_TIME_MS, "estimate-plan"));
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toBe("Druid composes no estimating plan for the agent");
    expect(recorded.agent).toHaveLength(1);
  });

  test("refuses a result past the row budget, never cuts it", async () => {
    const recorded = recording(async () => rowsOf([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]));
    const session = await open(recorded);
    const refused = await rejection(readOnly(session, "SELECT n FROM t"));
    expect(refused.message).toContain("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect(recordOf(refused).kind).toBe("row-budget-refusal");
  });

  test("refuses a result past the byte budget", async () => {
    const recorded = recording(async () => rowsOf([{ s: "x".repeat(2000) }]));
    const session = await open(recorded);
    const refused = await rejection(readOnly(session, "SELECT s FROM t"));
    expect(refused.message).toContain("Read-only execution exceeded the byte budget");
    expect(recordOf(refused).kind).toBe("byte-budget-refusal");
  });

  test("refuses an answer the transport stopped reading at its byte cap, and cancels the statement's own id", async () => {
    const recorded = recording(async (_sql, opts) => {
      throw new DruidAnswerTooLargeError(`The answer passed ${opts.maxResponseBytes} bytes`);
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT s FROM t"));
    expect(error.message).toStartWith("Read-only execution exceeded the byte budget");
    expect(recordOf(error).kind).toBe("byte-budget-refusal");
    expect(error.message).toEndWith(
      "; the server's answer passed that many bytes and was not read further; the server accepted the cancel of its query id",
    );
    const statement = recorded.agent.at(-1);
    expect(statement?.sql).toBe("SELECT s FROM t");
    expect(recorded.cancels.map((cancel) => cancel.queryId)).toEqual([statement?.opts.queryId ?? "no statement"]);
  });

  test("still refuses on the byte cap when the cancel after it cannot be confirmed", async () => {
    const recorded = recording(async (_sql, opts) => {
      throw new DruidAnswerTooLargeError(`The answer passed ${opts.maxResponseBytes} bytes`);
    });
    recorded.answerCancel(async () => {
      throw new DruidTransportError("Druid refused the cancel with HTTP 403");
    });
    const session = await open(recorded);
    const refused = await rejection(readOnly(session, "SELECT s FROM t"));
    expect(refused.message).toContain(
      "was not read further; its cancel could not be confirmed: Druid refused the cancel with HTTP 403",
    );
    expect(recordOf(refused).kind).toBe("byte-budget-refusal");
  });

  test("a statement the server stopped at its own timeout is refused on the time budget, and nothing is cancelled", async () => {
    const recorded = recording(async () => {
      throw new DruidTransportError("Query [x] timed out!", "TIMEOUT", "legacyQueryException", "OPERATOR");
    });
    const session = await open(recorded);
    const refused = await rejection(readOnly(session, "SELECT n FROM t"));
    const statement = recorded.agent.at(-1);
    expect(refused.message).toBe(
      `Read-only execution exceeded the time budget: the server stopped the statement at ${statement?.opts.timeoutMs}ms`,
    );
    expect(recordOf(refused).kind).toBe("time-budget-refusal");
    expect(recorded.cancels).toEqual([]);
  });

  describe("past the deadline", () => {
    /** A statement that waits for its signal and fails as the aborted request does. */
    const hangs = async (_sql: string, opts: DruidAgentQueryOptions): Promise<DruidQueryResult> =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () =>
          reject(new DruidTransportError("Druid request failed: The operation timed out.")),
        );
      });
    const SHORT_MS = 20;

    /** The time budget's opening, naming the time the call had left when the read started. */
    function waited(recorded: ReturnType<typeof recording>): string {
      return `Read-only execution exceeded the time budget: no answer within ${recorded.agent.at(-1)?.opts.timeoutMs}ms`;
    }

    test("cancels the statement's own id, and says the server accepted the cancel", async () => {
      const recorded = recording(hangs);
      const session = await open(recorded);
      const refused = await rejection(readOnly(session, "SELECT n FROM t", AGENT_BUDGET, SHORT_MS));
      expect(refused.message).toBe(`${waited(recorded)}; the server accepted the cancel of its query id`);
      expect(recorded.agent.at(-1)?.opts.timeoutMs).toBeLessThanOrEqual(SHORT_MS);
      expect(recordOf(refused).kind).toBe("time-budget-refusal");
      const statement = recorded.agent.at(-1);
      expect(statement?.sql).toBe("SELECT n FROM t");
      expect(recorded.cancels.map((cancel) => cancel.queryId)).toEqual([statement?.opts.queryId ?? "no statement"]);
      expect(recorded.cancels[0].signal.aborted).toBe(false);
    });

    test("says so when the server holds no statement under the id any longer", async () => {
      const recorded = recording(hangs);
      recorded.answerCancel(async () => "not-found");
      const session = await open(recorded);
      const refused = await rejection(readOnly(session, "SELECT n FROM t", AGENT_BUDGET, SHORT_MS));
      expect(refused.message).toBe(`${waited(recorded)}; the server holds no statement under its id any longer`);
      expect(recordOf(refused).kind).toBe("time-budget-refusal");
    });

    test("names a cancel that could not be confirmed, and still refuses on the time budget", async () => {
      const recorded = recording(hangs);
      recorded.answerCancel(async () => {
        throw new DruidTransportError("Druid refused the cancel with HTTP 403");
      });
      const session = await open(recorded);
      const refused = await rejection(readOnly(session, "SELECT n FROM t", AGENT_BUDGET, SHORT_MS));
      expect(refused.message).toBe(
        `${waited(recorded)}; its cancel could not be confirmed: Druid refused the cancel with HTTP 403`,
      );
      expect(recordOf(refused).kind).toBe("time-budget-refusal");
    });

    test("a deadline that passes while the planner is asked refuses on the time budget, and cancels nothing", async () => {
      const recorded = recording(undefined, hangs);
      const session = await open(recorded);
      const refused = await rejection(readOnly(session, "SELECT n FROM t", AGENT_BUDGET, SHORT_MS));
      expect(refused.message).toBe(waited(recorded));
      expect(recordOf(refused).kind).toBe("time-budget-refusal");
      expect(recorded.agent.at(-1)?.sql).toBe("EXPLAIN PLAN FOR\nSELECT n FROM t");
      expect(recorded.cancels).toEqual([]);
    });

    test("a deadline that passes during the probe refuses on the time budget, and cancels nothing", async () => {
      const recorded = recording();
      const session = await open(recorded);
      const probed: AgentCall[] = [];
      recorded.transport.agentQuery = (sql, opts) => {
        probed.push({ sql, opts });
        return hangs(sql, opts);
      };
      const refused = await rejection(readOnly(session, "SELECT n FROM t", AGENT_BUDGET, SHORT_MS));
      expect(refused.message).toStartWith("Read-only execution exceeded the time budget: no answer within ");
      expect(refused.message).toMatch(/no answer within \d+ms$/);
      expect(recordOf(refused).kind).toBe("time-budget-refusal");
      expect(probed.map((call) => PROBE.test(call.sql))).toEqual([true]);
      expect(recorded.cancels).toEqual([]);
    });
  });

  test("a datasource the user may not read is the statement's to repair, not a failed sign-in", async () => {
    const recorded = recording(async () => {
      throw new DruidTransportError(
        "Druid refused the statement with HTTP 403: Unauthorized",
        "FORBIDDEN",
        "forbidden",
      );
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT n FROM other"));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(error.message).toBe("Druid refused the statement with HTTP 403: Unauthorized");
  });

  test("a statement the server refuses is the statement's to repair", async () => {
    const recorded = recording(async () => {
      throw new DruidTransportError("Object 'nope' not found", "INVALID_INPUT", "invalidInput", "USER");
    });
    const session = await open(recorded);
    const error = await rejection(readOnly(session, "SELECT n FROM nope"));
    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("Object 'nope' not found");
  });
});
