/**
 * Trino provider, end to end (issue #424, Phase 2)
 *
 * Ported by title from Studio's tests/integration/db/trino-provider.test.ts at the parent of the move, which drove the
 * legacy provider through a replaced `fetch`. Here the package's calls (src/provider.ts) run over the package's own
 * transport, the SDK's text transport, which never reads `fetch`, so the coordinator is a real loopback listener
 * (tests/helpers/http-server.ts) that hands each request to the same fetch-shaped harness, and every request reaches it
 * over a socket. The connection's host is a name, `trino.test`, which the egress stand-in's lookup answers with
 * 127.0.0.1 (tests/helpers/egress.ts). The agent read-only profile's describe keeps the legacy suite's scripted
 * coordinator behind the transport seam, handed to the open as its transport. mock.module() is not used.
 *
 * Every payload below was captured on 2026-08-20 from a live Trino 476 coordinator (catalogs `tpch`, `tpcds`,
 * `memory`, `system`, `jmx`; the schema tree read against `tpch`, statistics against `tpch.tiny`).
 *
 * One declared trimming: a live exchange takes six to eight pages, of which the first four are empty QUEUED shells.
 * The harness replays TWO - a verbatim QUEUED page and the page that carries the answer - because the page loop itself
 * is exhaustively covered in `tests/unit/http-transport.test.ts`, and the only page shapes this file needs are the two
 * that differ.
 *
 * Five measured behaviours drive what is asserted:
 *
 * 1. A FAILED STATEMENT IS AN HTTP 200 with the failure inside the document. The error payload below is verbatim and
 *    carries the real `failureInfo`, so "the provider does not surface the Java stack" is proved against the thing it
 *    must not surface rather than against an empty object.
 * 2. `state: "FINISHED"` ARRIVES WITH A `nextUri` STILL ATTACHED, on the page that carries the rows.
 * 3. `SELECT 1;` IS A SYNTAX ERROR: the trailing semicolon is not in the grammar.
 * 4. `LIMIT n OFFSET m` IS A SYNTAX ERROR; `OFFSET m LIMIT n` returns the rows. Studio's host writes the page in
 *    Trino's order from the manifest's paging clause, which tests/unit/db/host-paging.test.ts holds.
 * 5. `DELETE /v1/query/{id}` ANSWERS 204 for an id that never existed, so a cancellation is idempotent and its success
 *    proves nothing about the target.
 *
 * Titles restated or dropped at the move, each for its reason:
 * - The legacy describes "TrinoProvider metadata" and "endOpenQueryTransaction()" "is not implemented": the facts they
 *   read from `getCapabilities()` and `getLabels()` are the manifest's data, which tests/unit/manifest.test.ts holds.
 * - "TrinoProvider query preparation": Studio's host writes the page (tests/unit/db/host-paging.test.ts).
 * - "refuses positional parameters ..." and "accepts an empty parameter list ...": the manifest honours no `params`, so
 *   Studio sends none and the host answers a caller that brings them.
 * - "sends the credential once TLS is on": tests/unit/tls.test.ts holds it over a TLS listener.
 * - "connect carries a warning naming a pinned catalog ...": the open answers the manifest's caution by its id.
 * - "answers false and logs, rather than throwing, ...": the package logs nothing; the answer is the same.
 * - "the oversized table panel is ABSENT in the dashboard ..." and "the refused table panel is ABSENT ...": the
 *   dashboard is Studio's composition of the panels; the panel's refusal and its sentence are the package's.
 * - "reports no indexes, and asks the cluster nothing ...": the manifest offers no index panel, and one asked for anyway
 *   is refused with nothing sent.
 * - "refuses an estimating plan and a budget out of range ...": the budget's range is the request check Studio's host
 *   makes before the call.
 * - "the factory's three arguments build the HTTP transport ...": the record's transport is the HTTP one.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  CallRefusalError,
  encodedRowBytes,
  type ExecuteAnswer,
  type ExecuteRequest,
  type OpenContext,
  type OpenPolicy,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { openHttpTransport } from "../../src/http-transport";
import {
  TRINO_ACTIVE_QUERY_COUNT_SQL,
  TRINO_ACTIVE_QUERY_SQL,
  TRINO_CATALOG_LIST_SQL,
  TRINO_JVM_RUNTIME_SQL,
  TRINO_NODE_LIST_SQL,
  TRINO_QUERY_RATE_SQL,
  TRINO_SLOW_QUERY_SQL,
  trinoColumnListSql,
  trinoTableCountSql,
  trinoTableListSql,
  trinoTableStatsSql,
} from "../../src/introspect";
import {
  cancel,
  closeSession,
  execute,
  health,
  maintenanceRun,
  openSession,
  panel,
  type TrinoSession,
} from "../../src/provider";
import {
  TRINO_DIALECT,
  TrinoAnswerTooLargeError,
  type TrinoQueryOptions,
  type TrinoQueryResult,
  type TrinoTransport,
  TrinoTransportError,
} from "../../src/transport";
import { loopbackEgress, type RecordingEgress } from "../helpers/egress";
import { fetchHandlerServer, type ReceivedInit } from "../helpers/http-server";

const CATALOG = "tpch";
/** The connection's host: a name no resolver knows, which the egress stand-in answers with 127.0.0.1. */
const HOST = "trino.test";

// ============================================================================
// Wire payloads (captured from Trino 476 over POST /v1/statement)
// ----------------------------------------------------------------------------
// The envelope below is `SELECT 1`'s own answer, verbatim, and `page()` rebuilds
// exactly that shape around a different column declaration and a different row
// set. The declarations and rows themselves are all verbatim captures.
// ============================================================================

interface Column {
  name: string;
  type: string;
}

/**
 * The execution report every page carries, captured from `SELECT 1`'s final page.
 * Trimmed of `rootStage`, which nothing above the seam reads.
 */
const STATS = {
  state: "FINISHED",
  queued: false,
  scheduled: true,
  nodes: 1,
  totalSplits: 1,
  queuedSplits: 1,
  runningSplits: 0,
  completedSplits: 0,
  planningTimeMillis: 2,
  analysisTimeMillis: 0,
  cpuTimeMillis: 0,
  wallTimeMillis: 0,
  queuedTimeMillis: 0,
  elapsedTimeMillis: 9,
  finishingTimeMillis: 1,
  physicalInputTimeMillis: 0,
  processedRows: 0,
  processedBytes: 0,
  physicalInputBytes: 0,
  physicalWrittenBytes: 0,
  internalNetworkInputBytes: 0,
  peakMemoryBytes: 132,
  spilledBytes: 0,
};

/**
 * The QUEUED page a submission answers with, verbatim.
 *
 * Its `stats` differs from the one above - no `scheduled`, no `progressPercentage`
 * - and it is reproduced because the transport reads `state` from whichever page
 * carries one last, so the QUEUED shape has to be real too.
 */
const QUEUED_STATS = { ...STATS, state: "QUEUED", queued: true, scheduled: false, planningTimeMillis: 0 };

const PROBE_COLUMNS: Column[] = [{ name: "_col0", type: "integer" }];

const TABLE_LIST_COLUMNS: Column[] = [
  { name: "schemaName", type: "varchar" },
  { name: "tableName", type: "varchar" },
];

/** Trimmed from 72 rows for length; nothing the tree reads is affected. */
const TABLE_LIST_ROWS: unknown[][] = [
  ["sf1", "customer"],
  ["tiny", "nation"],
  ["tiny", "region"],
];

const COLUMN_LIST_COLUMNS: Column[] = [
  { name: "schemaName", type: "varchar" },
  { name: "tableName", type: "varchar" },
  { name: "columnName", type: "varchar" },
  { name: "dataType", type: "varchar" },
  { name: "isNullable", type: "varchar" },
  { name: "columnDefault", type: "varchar" },
];

/** Captured with the schema narrowed to `tiny` for length, then trimmed to two tables. */
const COLUMN_LIST_ROWS: unknown[][] = [
  ["tiny", "nation", "nationkey", "bigint", "NO", null],
  ["tiny", "nation", "name", "varchar(25)", "NO", null],
  ["tiny", "region", "regionkey", "bigint", "NO", null],
  ["tiny", "region", "comment", "varchar(152)", "NO", null],
];

const STATS_COLUMNS: Column[] = [
  { name: "column_name", type: "varchar" },
  { name: "data_size", type: "double" },
  { name: "distinct_values_count", type: "double" },
  { name: "nulls_fraction", type: "double" },
  { name: "row_count", type: "double" },
  { name: "low_value", type: "varchar" },
  { name: "high_value", type: "varchar" },
];

/** `SHOW STATS FOR "tpch"."tiny"."region"`, verbatim: null data_size on the bigint, null column_name on the summary. */
const REGION_STATS_ROWS: unknown[][] = [
  ["regionkey", null, 5.0, 0.0, null, "0", "4"],
  ["name", 34.0, 5.0, 0.0, null, null, null],
  ["comment", 330.0, 5.0, 0.0, null, null, null],
  [null, null, null, null, 5.0, null, null],
];

/** `SHOW STATS FOR "tpch"."tiny"."nation"`, verbatim, trimmed to two column rows. */
const NATION_STATS_ROWS: unknown[][] = [
  ["nationkey", null, 25.0, 0.0, null, "0", "24"],
  ["name", 177.0, 25.0, 0.0, null, null, null],
  [null, null, null, null, 25.0, null, null],
];

/** A connector that publishes no statistics answers the same shape, all null. */
const NO_STATS_ROWS: unknown[][] = [
  ["custkey", null, null, null, null, null, null],
  [null, null, null, null, null, null, null],
];

const CATALOG_LIST_COLUMNS: Column[] = [
  { name: "catalogName", type: "varchar" },
  { name: "connectorName", type: "varchar" },
];

const CATALOG_LIST_ROWS: unknown[][] = [
  ["jmx", "jmx"],
  ["memory", "memory"],
  ["system", "system"],
  ["tpcds", "tpcds"],
  ["tpch", "tpch"],
];

const NODE_LIST_COLUMNS: Column[] = [
  { name: "nodeId", type: "varchar" },
  { name: "nodeVersion", type: "varchar" },
  { name: "isCoordinator", type: "boolean" },
  { name: "nodeState", type: "varchar" },
];

const NODE_LIST_ROWS: unknown[][] = [["ba8be21e377c", "476", true, "active"]];

const JVM_COLUMNS: Column[] = [
  { name: "startedAtMillis", type: "bigint" },
  { name: "uptimeMs", type: "bigint" },
];

const JVM_ROWS: unknown[][] = [[1787180899080, 4284672]];

const RATE_COLUMNS: Column[] = [{ name: "completedPerSecond", type: "double" }];
const RATE_ROWS: unknown[][] = [[0.10457480807630157]];

const SESSION_COLUMNS: Column[] = [
  { name: "queryId", type: "varchar" },
  { name: "state", type: "varchar" },
  { name: "userName", type: "varchar" },
  { name: "source", type: "varchar" },
  { name: "statement", type: "varchar" },
  { name: "createdAt", type: "varchar(32)" },
  { name: "elapsedMs", type: "bigint" },
];

/** The active-session read seeing itself; `source` null because that client sent none. */
const SESSION_ROWS: unknown[][] = [
  [
    "20260820_001943_00041_chvb7",
    "RUNNING",
    "libredb",
    null,
    'SELECT query_id AS "queryId" FROM system.runtime.queries',
    "2026-08-20T00:19:43.765Z",
    0,
  ],
];

const SLOW_COLUMNS: Column[] = [
  { name: "queryId", type: "varchar" },
  { name: "statement", type: "varchar" },
  { name: "elapsedMs", type: "bigint" },
  { name: "queuedMs", type: "bigint" },
];

/** Trimmed from ten rows to two. */
const SLOW_ROWS: unknown[][] = [
  [
    "20260819_231130_00006_chvb7",
    "SELECT nationkey, name, regionkey FROM tpch.sf1.nation ORDER BY nationkey LIMIT 5",
    1543,
    0,
  ],
  ["20260819_231141_00019_chvb7", "SELECT * FROM system.runtime.nodes", 641, 0],
];

/** The demo rows a statement this harness does not recognise answers with. */
const DEMO_COLUMNS: Column[] = [
  { name: "nationkey", type: "bigint" },
  { name: "name", type: "varchar(25)" },
];

const DEMO_ROWS: unknown[][] = [
  [0, "ALGERIA"],
  [1, "ARGENTINA"],
];

/**
 * `SELEKT 1`, verbatim, INCLUDING the failure document's Java stack.
 *
 * The real answer carried 19 frames and 3.3 KB of `failureInfo`; three frames are
 * kept, because the assertion is that NONE of it reaches the user and three prove
 * that as well as nineteen. The `message` is the engine's own, untouched: it is
 * the only text that locates the fault.
 */
const SYNTAX_ERROR = {
  message:
    "line 1:1: mismatched input 'SELEKT'. Expecting: 'ALTER', 'ANALYZE', 'CALL', 'COMMENT', 'COMMIT', 'CREATE', <query>",
  errorCode: 1,
  errorName: "SYNTAX_ERROR",
  errorType: "USER_ERROR",
  errorLocation: { lineNumber: 1, columnNumber: 1 },
  failureInfo: {
    type: "io.trino.spi.TrinoException",
    message: "line 1:1: mismatched input 'SELEKT'.",
    suppressed: [],
    stack: [
      "io.trino.sql.parser.ErrorHandler.syntaxError(ErrorHandler.java:108)",
      "org.antlr.v4.runtime.ProxyErrorListener.syntaxError(ProxyErrorListener.java:41)",
      "org.antlr.v4.runtime.Parser.notifyErrorListeners(Parser.java:544)",
    ],
    errorInfo: { code: 1, name: "SYNTAX_ERROR", type: "USER_ERROR" },
  },
};

/** `SELECT 1 FROM nosuchcat.information_schema.tables`, verbatim minus the stack. */
const CATALOG_NOT_FOUND = {
  message: "line 1:15: Catalog 'nosuchcat' not found",
  errorCode: 44,
  errorName: "CATALOG_NOT_FOUND",
  errorType: "USER_ERROR",
  errorLocation: { lineNumber: 1, columnNumber: 15 },
};

/** `CREATE TABLE tpch.tiny.t (id integer)`, verbatim: the location really is absent. */
const NOT_SUPPORTED = {
  message: "This connector does not support creating tables",
  errorCode: 13,
  errorName: "NOT_SUPPORTED",
  errorType: "USER_ERROR",
};

/** A DELETE against the running statement, verbatim. */
const USER_CANCELED = {
  message: "Query was canceled",
  errorCode: 6,
  errorName: "USER_CANCELED",
  errorType: "USER_ERROR",
};

/**
 * A missing `X-Trino-User`, verbatim: 401 with a PLAIN-TEXT body, not JSON.
 * Anything that JSON.parses an error body throws a second, misleading error here.
 */
const UNAUTHENTICATED_TEXT = "Basic authentication or X-Trino-Original-User or X-Trino-User must be sent";

// ============================================================================
// The coordinator harness
// ============================================================================

/**
 * A union rather than one shape with two optional members, because the harness
 * answers with EITHER a serialized page OR one of the plain-text refusals that
 * never become documents - and the reader below picks between them. Written as a
 * single optional pair, a reply carrying neither would typecheck and answer an
 * empty body, which is the one thing the real coordinator never does.
 */
type Reply = { status?: number; body: string; text?: undefined } | { status?: number; text: string; body?: undefined };

let sentSql: string[] = [];
let sentHeaders: Record<string, string>[] = [];
let sentMethods: { method: string; url: string }[] = [];
/** When true, the coordinator drops every DELETE's socket without an answer. */
let deletesFail = false;
/**
 * The answer waiting for each statement's follow-up, keyed by the id the harness
 * minted for it. A map and not one variable, because the provider legitimately
 * runs several statements CONCURRENTLY - the overview fans out over four - so a
 * single slot is overwritten by the next submission before the first page is
 * fetched, and every panel then reads another surface's rows.
 */
let repliesById: Map<string, (id: string) => Reply>;
let replyFor: (sql: string) => (id: string) => Reply;
let nextId = 0;

/** Every request the coordinator stand-in receives, answered as the coordinator answers it. */
function coordinatorHandler(url: string, init: ReceivedInit): Response {
  const { method } = init;
  sentMethods.push({ method, url });
  sentHeaders.push(init.headers);

  if (method === "DELETE") {
    if (deletesFail) throw new Error("the coordinator dropped the cancel's socket");
    return new Response(null, { status: 204 });
  }

  if (method === "POST") {
    const sql = init.body ?? "";
    sentSql.push(sql);
    nextId += 1;
    const id = `20260820_000000_${String(nextId).padStart(5, "0")}_libre`;
    repliesById.set(id, replyFor(sql));

    return new Response(
      JSON.stringify({
        id,
        infoUri: `${ORIGIN}/ui/query.html?${id}`,
        nextUri: `${new URL(url).origin}/v1/statement/executing/${id}/token/1`,
        stats: QUEUED_STATS,
        warnings: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  // A follow-up. The id travels in the path exactly as the coordinator puts it
  // there, so the answer is looked up rather than guessed.
  const id = url.split("/")[6] as string;
  const answer = repliesById.get(id);
  if (answer === undefined) throw new Error(`no statement was submitted under ${id}`);
  const reply = answer(id);

  return new Response(reply.text ?? reply.body, {
    status: reply.status ?? 200,
    headers: { "content-type": reply.text === undefined ? "application/json" : "text/plain" },
  });
}

const server = await fetchHandlerServer(coordinatorHandler);
const PORT = server.port;
/** The origin every link of the coordinator stand-in is spelled on. */
const ORIGIN = `http://${HOST}:${PORT}`;

afterAll(async () => {
  await server.close();
});

/** The answer page: columns, rows, and - measured - a `nextUri` beside FINISHED. */
function page(id: string, columns: Column[], data: unknown[][], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id,
    infoUri: `${ORIGIN}/ui/query.html?${id}`,
    columns,
    data,
    stats: STATS,
    warnings: [],
    ...extra,
  });
}

/** The answer to one statement, as the two pages the harness replays. */
function rows(columns: Column[], data: unknown[][]): (id: string) => Reply {
  return (id) => ({ body: page(id, columns, data) });
}

/** A statement the engine refused: HTTP 200, failure inside the document. */
function refusal(error: Record<string, unknown>): (id: string) => Reply {
  return (id) => ({
    body: JSON.stringify({ id, infoUri: `${ORIGIN}/ui/query.html?${id}`, stats: { ...STATS, state: "FAILED" }, error }),
  });
}

/**
 * Which canned answer each read gets, keyed on the exported statement the read
 * actually sends. Keying on the builder rather than on a substring makes a routing
 * miss impossible: a renamed projection cannot silently be served another
 * surface's rows.
 */
const SURFACE_ANSWERS: [statement: string, answer: (id: string) => Reply][] = [
  [trinoTableListSql(CATALOG), rows(TABLE_LIST_COLUMNS, TABLE_LIST_ROWS)],
  [trinoColumnListSql(CATALOG), rows(COLUMN_LIST_COLUMNS, COLUMN_LIST_ROWS)],
  [trinoTableCountSql(CATALOG), rows([{ name: "tableCount", type: "bigint" }], [[72]])],
  [TRINO_CATALOG_LIST_SQL, rows(CATALOG_LIST_COLUMNS, CATALOG_LIST_ROWS)],
  [TRINO_NODE_LIST_SQL, rows(NODE_LIST_COLUMNS, NODE_LIST_ROWS)],
  [TRINO_JVM_RUNTIME_SQL, rows(JVM_COLUMNS, JVM_ROWS)],
  [TRINO_QUERY_RATE_SQL, rows(RATE_COLUMNS, RATE_ROWS)],
  [TRINO_ACTIVE_QUERY_COUNT_SQL, rows([{ name: "activeQueries", type: "bigint" }], [[1]])],
  [TRINO_ACTIVE_QUERY_SQL, rows(SESSION_COLUMNS, SESSION_ROWS)],
  [TRINO_SLOW_QUERY_SQL, rows(SLOW_COLUMNS, SLOW_ROWS)],
  [trinoTableStatsSql(CATALOG, "tiny", "nation"), rows(STATS_COLUMNS, NATION_STATS_ROWS)],
  [trinoTableStatsSql(CATALOG, "tiny", "region"), rows(STATS_COLUMNS, REGION_STATS_ROWS)],
  [trinoTableStatsSql(CATALOG, "sf1", "customer"), rows(STATS_COLUMNS, NO_STATS_ROWS)],
];

function defaultReply(sql: string): (id: string) => Reply {
  if (sql === "SELECT 1") return rows(PROBE_COLUMNS, [[1]]);

  // Longest first, so `SHOW STATS FOR "tpch"."tiny"."nation"` never matches a
  // shorter statement that happens to be its prefix; `startsWith` because the two
  // windowed reads append their own row cap.
  const matches = SURFACE_ANSWERS.filter(([statement]) => sql.startsWith(statement)).sort(
    (left, right) => right[0].length - left[0].length,
  );

  return matches[0]?.[1] ?? rows(DEMO_COLUMNS, DEMO_ROWS);
}

/**
 * Serve every statement mentioning `fragment` differently, and leave every other
 * read alone. A substring and not a prefix, because two of the surfaces this has
 * to reroute are distinguished by their FROM clause rather than by how they open.
 */
function overrideSurface(fragment: string, answer: (id: string) => Reply): void {
  replyFor = (sql) => (sql.includes(fragment) ? answer : defaultReply(sql));
}

/**
 * Serve ONE exact statement differently and leave every other read on whatever was routing
 * before, so two overrides compose instead of the second erasing the first.
 */
function serveInstead(statement: string, answer: (id: string) => Reply): void {
  const previous = replyFor;
  replyFor = (sql) => (sql === statement ? answer : previous(sql));
}

/** Every read fails the way a locked-down cluster's ordinary user sees it. */
function denyEverything(): void {
  replyFor = () => () => ({ status: 401, text: UNAUTHENTICATED_TEXT });
}

function indexOfStatement(match: string): number {
  const index = sentSql.findIndex((statement) => statement.includes(match));
  if (index === -1) throw new Error(`no statement matching "${match}" was sent`);
  return index;
}

/** The statement the provider sent that mentions `match`, or a failure naming it. */
function sqlWith(match: string): string {
  return sentSql[indexOfStatement(match)] as string;
}

function sentAnything(match: string): boolean {
  return sentSql.some((statement) => statement.includes(match));
}

// ============================================================================
// Calls
// ============================================================================

const EDITOR_POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The egress service every call of a test is handed, made fresh for every test. */
let egress: RecordingEgress = loopbackEgress();
/** Every session a test opened, closed after it so no socket outlives the test. */
const opened: TrinoSession[] = [];

/** A call's context: a deadline a minute away, its signal, an environment that sets nothing, and the egress service. */
function callContext(): CallContext {
  return {
    deadline: Date.now() + 60_000,
    signal: new AbortController().signal,
    env: { get: () => undefined },
    socketEgress: egress,
  };
}

/** An open's context for the probe cluster, as the user `libredb` with the `tpch` catalog pinned, as the editor. */
function openContext(
  connection: Record<string, string | number | undefined> = {},
  policy: Partial<OpenPolicy> = {},
): OpenContext {
  const fields: Record<string, string | number> = {};
  for (const [name, value] of Object.entries({
    host: HOST,
    port: PORT,
    user: "libredb",
    database: CATALOG,
    ...connection,
  })) {
    if (value !== undefined) fields[name] = value;
  }
  return {
    ...callContext(),
    engine: "trino",
    connectionId: "trino-1",
    connection: fields,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: { ...EDITOR_POLICY, ...policy },
  };
}

/** An open session to the coordinator stand-in, over the package's own transport. */
async function connect(connection: Record<string, string | number | undefined> = {}): Promise<TrinoSession> {
  const { handle } = await openSession(openHttpTransport, openContext(connection));
  opened.push(handle);
  return handle;
}

/** The record and the words of a thrown provider error, or a failed expectation when it is not one. */
function recordOf(error: unknown): ProviderErrorRecord {
  const record = (error as { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord })[PROVIDER_ERROR_KEY];
  if (record === undefined) throw new Error(`expected a provider error, got ${String(error)}`);
  return record;
}

/**
 * The error a call rejected with.
 *
 * Resolving the promise is itself a failure: these cases exist because the
 * coordinator answers a refusal with HTTP 200, so a provider that read the status
 * would return a perfectly ordinary result here and a `.catch()` alone would never
 * run to notice.
 */
async function refusalOf(call: Promise<unknown>): Promise<Error> {
  return call.then(
    () => {
      throw new Error("the call resolved, but the coordinator refused it");
    },
    (error: Error) => error,
  );
}

/** The one result of an execute answer: its columns, its rows keyed by column, its row count, warnings and time. */
async function answered(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  return {
    fields,
    columnTypes: Object.fromEntries((result?.columns ?? []).map((column) => [column.name, column.type])),
    rows: (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, at) => [name, row[at]]))),
    rowCount: result?.rowCount,
    warnings: answer.warnings,
    executionTimeMs: answer.executionTimeMs,
  };
}

/** The console's run of `statement` on `session`, the request's other members from `extra`. */
async function run(session: TrinoSession, statement: string, extra: Partial<ExecuteRequest> = {}) {
  return answered(await execute(session, { statement, page: { unlimited: true }, ...extra }, callContext()));
}

beforeEach(() => {
  sentSql = [];
  sentHeaders = [];
  sentMethods = [];
  deletesFail = false;
  nextId = 0;
  repliesById = new Map();
  replyFor = defaultReply;
  egress = loopbackEgress();
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => closeSession(session)));
});

// ============================================================================
// Validation and lifecycle
// ============================================================================

describe("TrinoProvider validation", () => {
  test("requires a host", async () => {
    const error = await refusalOf(openSession(openHttpTransport, openContext({ host: undefined })));

    expect(recordOf(error).kind).toBe("config");
    expect(error.message).toBe("Trino requires a host");
    expect(sentMethods).toEqual([]);
  });

  test("does not require a catalog, because a fully qualified statement needs none", async () => {
    const session = await connect({ database: undefined });

    expect(session.catalog).toBeUndefined();
  });
});

describe("TrinoProvider lifecycle", () => {
  test.each(["SELECT * FROM widgets", "CREATE TABLE t (id INTEGER NOT NULL)"])(
    "sends the pinned schema for %s",
    async (sql) => {
      const session = await connect({ database: "memory", schema: "default" });
      await run(session, sql);
      const submissions = sentHeaders.filter((_, index) => sentMethods[index]?.method === "POST");
      expect(submissions.length).toBeGreaterThan(1);
      for (const headers of submissions) {
        expect(headers["x-trino-catalog"]).toBe("memory");
        expect(headers["x-trino-schema"]).toBe("default");
      }
    },
  );

  test.each([undefined, ""])("omits the schema header when the connection schema is %s", async (schema) => {
    const session = await connect({ schema });
    await run(session, "SELECT 1");
    expect(sentHeaders.every((headers) => !("x-trino-schema" in headers))).toBe(true);
  });

  test("probes the cluster with the cheapest statement there is", async () => {
    const answer = await openSession(openHttpTransport, openContext());
    opened.push(answer.handle);

    expect(sentSql[0]).toBe("SELECT 1");
    expect(answer.engineUser).toBe("libredb");
  });

  test("connect carries the pinned-catalog caution when the cluster does not have the pinned catalog", async () => {
    // SELECT 1 proves the coordinator answers and needs no catalog, so this check is
    // the only place the connection form can learn the pinned one is not on the cluster.
    const answer = await openSession(openHttpTransport, openContext({ database: "nosuchcat" }));
    opened.push(answer.handle);

    expect(answer.cautions).toEqual([{ id: "pinned-catalog-missing" }]);
  });

  test("connect is silent when the pinned catalog is on the cluster", async () => {
    const answer = await openSession(openHttpTransport, openContext());
    opened.push(answer.handle);

    expect(answer.cautions).toBeUndefined();
  });

  test("connect judges the pinned catalog case-insensitively, as the coordinator folds it", async () => {
    // The catalog header is an identifier, so the coordinator folds TPCH to tpch
    // before resolving it; a caution that did not would name a catalog that is there.
    const answer = await openSession(openHttpTransport, openContext({ database: "TPCH" }));
    opened.push(answer.handle);

    expect(answer.cautions).toBeUndefined();
  });

  test.each([undefined, ""])("reads no catalogs when the connection pins none (%s)", async (database) => {
    const answer = await openSession(openHttpTransport, openContext({ database }));
    opened.push(answer.handle);

    expect(sentSql.some((sql) => sql === TRINO_CATALOG_LIST_SQL)).toBe(false);
    expect(answer.cautions).toBeUndefined();
  });

  test.each([undefined, ""])("refuses the overview when the connection pins no catalog (%s)", async (database) => {
    const session = await connect({ database });
    const before = sentSql.length;

    const refused = await refusalOf(panel(session, { panel: "overview" }, callContext()));

    expect(recordOf(refused).kind).toBe("config");
    expect(refused.message).toContain("pins no Trino catalog");
    expect(sentSql.length).toBe(before);
  });

  test("a catalog read the cluster refuses does not refuse the connect", async () => {
    // The connect is proven by SELECT 1; a cluster that withholds system.metadata
    // keeps the behaviour it had rather than turning the check into a new refusal.
    serveInstead(
      TRINO_CATALOG_LIST_SQL,
      refusal({ type: "PERMISSION_DENIED", message: "Access Denied: Cannot read system.metadata" }),
    );
    const answer = await openSession(openHttpTransport, openContext());
    opened.push(answer.handle);

    expect(answer.cautions).toBeUndefined();
  });

  test("close releases the transport and forgets what was running", async () => {
    // The whole of `closeSession`: afterwards the session holds no run to cancel, and a statement on it is refused
    // without a request.
    const session = await connect();
    session.running.set("client-token", "20260820_000000_00099_libre");
    const before = sentMethods.length;

    await closeSession(session);

    expect(session.running.size).toBe(0);
    expect(await cancel(session, { runId: "client-token" }, callContext())).toEqual({ cancelled: false });
    await refusalOf(run(session, "SELECT 1"));
    expect(sentMethods.length).toBe(before);
  });

  test("names itself to the coordinator, so its statements are attributable", async () => {
    await connect();

    expect(sentHeaders[0]?.["x-trino-user"]).toBe("libredb");
    expect(sentHeaders[0]?.["x-trino-source"]).toBe("libredb-studio");
    expect(sentHeaders[0]?.["x-trino-catalog"]).toBe(CATALOG);
  });

  test("dials every socket through the call's egress service", async () => {
    await connect();

    expect(egress.asked).toEqual([HOST]);
    expect(egress.resolved.length).toBeGreaterThan(0);
    expect(egress.resolved.every((name) => name === HOST)).toBe(true);
  });

  test("reports an unreachable coordinator as a connection failure", async () => {
    const error = await refusalOf(openSession(openHttpTransport, openContext({ port: REFUSED_LOOPBACK_PORT })));

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toStartWith("Failed to connect to Trino: ");
  });

  test("reports a refused credential as an authentication failure, not a connectivity one", async () => {
    denyEverything();

    const error = await refusalOf(openSession(openHttpTransport, openContext()));

    expect(recordOf(error).kind).toBe("authentication");
  });

  test("refuses a password over plain HTTP, which the coordinator rejects even with auth disabled", async () => {
    const error = await refusalOf(openSession(openHttpTransport, openContext({ password: randomUUID() })));

    expect(error.message).toContain("plain HTTP");
    expect(recordOf(error).kind).toBe("authentication");
    expect(sentSql).toEqual([]);
  });

  test("an open handed no egress service is refused by name before any socket", async () => {
    const { socketEgress, ...context } = openContext();
    expect(socketEgress).toBeDefined();

    const error = await refusalOf(openSession(openHttpTransport, context));

    expect(recordOf(error).kind).toBe("config");
    expect(error.message).toContain("handed no egress service");
    expect(sentMethods).toEqual([]);
  });
});

// ============================================================================
// Query
// ============================================================================

describe("TrinoProvider query", () => {
  test("returns the rows, the declared fields and the coordinator's own elapsed time", async () => {
    const session = await connect();
    const result = await run(session, "SELECT nationkey, name FROM tpch.tiny.nation");

    expect(result.rows).toEqual([
      { nationkey: 0, name: "ALGERIA" },
      { nationkey: 1, name: "ARGENTINA" },
    ]);
    expect(result.fields).toEqual(["nationkey", "name"]);
    expect(result.rowCount).toBe(2);
    // 9, from the payload's `elapsedTimeMillis` - not a clock read in this process.
    expect(result.executionTimeMs).toBe(9);
  });

  test("labels each column with the type the engine rendered", async () => {
    const session = await connect();
    const result = await run(session, "SELECT nationkey, name FROM tpch.tiny.nation");

    expect(result.columnTypes).toEqual({ nationkey: "bigint", name: "varchar(25)" });
  });

  test("follows the link even on a page that already says FINISHED", async () => {
    const session = await connect();
    const beforeStatement = sentMethods.length;
    await run(session, "SELECT nationkey, name FROM tpch.tiny.nation");

    // Two requests per statement: the submission and the one page it links to.
    const forThisStatement = sentMethods.slice(beforeStatement);
    expect(forThisStatement.map((call) => call.method)).toEqual(["POST", "GET"]);
  });

  test("keeps both columns when the engine declares the same output name twice", async () => {
    const session = await connect();
    overrideSurface(
      "SELECT 1 AS c",
      rows(
        [
          { name: "c", type: "integer" },
          { name: "c", type: "integer" },
        ],
        [[1, 2]],
      ),
    );
    const result = await run(session, "SELECT 1 AS c, 2 AS c");

    expect(result.fields).toEqual(["c", "c (2)"]);
    expect(result.rows).toEqual([{ c: 1, "c (2)": 2 }]);
  });

  test("numbers a repeat past a name the statement declares later", async () => {
    const session = await connect();
    overrideSurface(
      "SELECT 1 AS a",
      rows(
        [
          { name: "a", type: "integer" },
          { name: "a", type: "integer" },
          { name: "a (2)", type: "integer" },
        ],
        [[1, 2, 3]],
      ),
    );
    const result = await run(session, 'SELECT 1 AS a, 2 AS a, 3 AS "a (2)"');

    expect(result.fields).toEqual(["a", "a (3)", "a (2)"]);
    expect(result.rows).toEqual([{ a: 1, "a (3)": 2, "a (2)": 3 }]);
  });

  /**
   * The one value the transport rewrites, proved through the PROVIDER rather than
   * through the seam alone, because this is the layer a caller actually reads.
   *
   * The page is verbatim TEXT and not a `page()` call, and that is the whole point:
   * `JSON.stringify` would round both endpoints while building the fixture, so a
   * test written the ordinary way here would pass while proving nothing at all.
   *
   * Captured 2026-08-22 from `memory.fix.t`, written through this provider and read
   * back. Before the rewrite the max returned 9223372036854776000, so a row the
   * database held correctly reached the caller wrong, with nothing to catch.
   */
  test("hands a 64-bit id back exactly as the database holds it", async () => {
    const session = await connect();
    overrideSurface("memory.fix.t", (id) => ({
      body:
        `{"id":"${id}","infoUri":"${ORIGIN}/ui/query.html?${id}",` +
        '"columns":[{"name":"id","type":"bigint"},{"name":"note","type":"varchar"}],' +
        '"data":[[9223372036854775807,"max"],[-9223372036854775808,"min"],[42,"safe"]],' +
        `"stats":${JSON.stringify(STATS)},"warnings":[]}`,
    }));
    const result = await run(session, "SELECT id, note FROM memory.fix.t ORDER BY note");

    expect(result.rows).toEqual([
      { id: "9223372036854775807", note: "max" },
      { id: "-9223372036854775808", note: "min" },
      // A double holds 42 exactly, so nothing touches it: the rewrite is keyed on
      // the digits, not on the column's declared type.
      { id: 42, note: "safe" },
    ]);
    expect(result.columnTypes).toEqual({ id: "bigint", note: "varchar" });
  });

  /**
   * D5, proved through the PROVIDER because that is the surface it is reachable
   * from: nothing typed in the editor carries a terminator to a provider
   * (`splitStatements()` eats it), so the caller who hits this is a library consumer
   * running the statement they wrote. Measured on 476, `SELECT 1;` is
   * `SYNTAX_ERROR, line 1:9: mismatched input ';'` - the one engine here that
   * refuses what every other one accepts.
   */
  test("runs a statement a library caller terminated with a semicolon", async () => {
    const session = await connect();
    const result = await run(session, "SELECT nationkey, name FROM tpch.tiny.nation;\n");

    expect(sqlWith("nationkey")).toBe("SELECT nationkey, name FROM tpch.tiny.nation");
    expect(result.rowCount).toBe(2);
    // Not just this statement: no request in the exchange carried a terminator.
    expect(sentAnything(";")).toBe(false);
  });

  test("counts the rows a statement changed when it returned none", async () => {
    const session = await connect();
    overrideSurface("INSERT", (id) => ({
      body: page(id, [], [], { updateType: "INSERT", updateCount: 3 }),
    }));
    const result = await run(session, "INSERT INTO memory.default.t VALUES (1),(2),(3)");

    expect(result.rowCount).toBe(3);
    expect(result.fields).toEqual([]);
  });

  test("warns that a session statement cannot outlive its own request", async () => {
    const session = await connect();
    overrideSurface("SET SESSION", (id) => ({ body: page(id, [], [], { updateType: "SET SESSION" }) }));
    const result = await run(session, "SET SESSION query_max_run_time = '10m'");

    expect(result.warnings[0]?.message).toContain("will not affect the next one");
    expect(result.warnings[0]?.message).toContain("Set Catalog Name and Schema Name");
  });

  test("carries the engine's own remarks through", async () => {
    const session = await connect();
    overrideSurface("SELECT * FROM (SELECT 1 ORDER BY 1)", (id) => ({
      body: page(id, DEMO_COLUMNS, DEMO_ROWS, {
        warnings: [
          {
            warningCode: { code: 3, name: "REDUNDANT_ORDER_BY" },
            message: "ORDER BY in subquery may have no effect",
          },
        ],
      }),
    }));
    const result = await run(session, "SELECT * FROM (SELECT 1 ORDER BY 1)");

    expect(result.warnings).toEqual([{ message: "ORDER BY in subquery may have no effect" }]);
  });

  test("answers no warning when the engine reported none", async () => {
    const session = await connect();
    const result = await run(session, "SELECT nationkey, name FROM tpch.tiny.nation");

    expect(result.warnings).toEqual([]);
  });

  test("an editor statement carries no transaction header, which is what leaves the question open", async () => {
    // The transport carries the header only for the agent path's own read-only transaction, which it always rolls
    // back; an editor statement never joins or starts one.
    const session = await connect();
    await run(session, "START TRANSACTION");
    await run(session, "SELECT 1");

    for (const headers of sentHeaders) {
      expect(Object.keys(headers).some((name) => name.includes("transaction"))).toBe(false);
    }
  });
});

// ============================================================================
// Cancellation
// ============================================================================

describe("TrinoProvider cancellation", () => {
  test("terminates the statement it started, named by the client's own token", async () => {
    const session = await connect();
    // Seeded with the failing answer rather than with null: the assignment happens
    // inside the harness callback, so a seed of null would both narrow to null here
    // and let a callback that never ran pass unnoticed.
    let cancelled: Promise<{ cancelled: boolean }> = Promise.resolve({ cancelled: false });

    overrideSurface("SELECT nationkey", (id) => {
      cancelled = cancel(session, { runId: "client-token" }, callContext());
      return { body: page(id, DEMO_COLUMNS, DEMO_ROWS) };
    });
    await run(session, "SELECT nationkey, name FROM tpch.tiny.nation", { runId: "client-token" });

    expect(await cancelled).toEqual({ cancelled: true });
    const deletes = sentMethods.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);
    // The third statement this test's open sent: the probe, the pinned-catalog
    // check, then this one -- so the harness minted it id 3.
    expect(deletes[0]?.url).toContain("/v1/query/20260820_000000_00003_libre");
  });

  test("answers false, rather than throwing, when the termination request fails", async () => {
    const session = await connect();
    deletesFail = true;
    let cancelled: Promise<{ cancelled: boolean }> = Promise.resolve({ cancelled: true });
    overrideSurface("SELECT nationkey", (id) => {
      cancelled = cancel(session, { runId: "client-token" }, callContext());
      return { body: page(id, DEMO_COLUMNS, DEMO_ROWS) };
    });

    await run(session, "SELECT nationkey, name FROM tpch.tiny.nation", { runId: "client-token" });

    expect(await cancelled).toEqual({ cancelled: false });
  });

  test("answers false for a token it never recorded, rather than cancelling something else", async () => {
    const session = await connect();

    expect(await cancel(session, { runId: "never-seen" }, callContext())).toEqual({ cancelled: false });
    expect(sentMethods.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("forgets the token once the statement has answered, so a late cancel is a no-op", async () => {
    const session = await connect();
    await run(session, "SELECT nationkey, name FROM tpch.tiny.nation", { runId: "client-token" });

    expect(await cancel(session, { runId: "client-token" }, callContext())).toEqual({ cancelled: false });
  });

  test("records nothing when the caller brought no token", async () => {
    const session = await connect();
    await run(session, "SELECT nationkey, name FROM tpch.tiny.nation");

    expect(await cancel(session, { runId: "client-token" }, callContext())).toEqual({ cancelled: false });
  });

  test("reports a statement the cluster stopped at its time limit as a timeout", async () => {
    const session = await connect();
    overrideSurface(
      "SELECT nationkey",
      refusal({
        message: "Query exceeded maximum time limit of 1.00m",
        errorCode: 66,
        errorName: "EXCEEDED_TIME_LIMIT",
        errorType: "INSUFFICIENT_RESOURCES",
      }),
    );

    const refused = await refusalOf(run(session, "SELECT nationkey, name FROM tpch.tiny.nation"));

    expect(recordOf(refused).kind).toBe("timeout");
    expect(refused.message).toContain("Query exceeded maximum time limit");
  });

  test("reports a statement the cluster cancelled as a cancellation", async () => {
    const session = await connect();
    overrideSurface("SELECT nationkey", refusal(USER_CANCELED));

    const refused = await refusalOf(run(session, "SELECT nationkey, name FROM tpch.tiny.nation"));

    expect(recordOf(refused).kind).toBe("cancelled");
  });
});

// ============================================================================
// Error mapping
// ============================================================================

describe("TrinoProvider error mapping", () => {
  test("surfaces the engine's own wording for a refused statement, and never its Java stack", async () => {
    const session = await connect();
    overrideSurface("SELEKT", refusal(SYNTAX_ERROR));

    const failure = await refusalOf(run(session, "SELEKT 1"));

    expect(recordOf(failure).kind).toBe("query");
    expect(failure.message).toContain("line 1:1: mismatched input 'SELEKT'");
    expect(failure.message).not.toContain("io.trino");
    expect(failure.message).not.toContain("antlr");
    expect(failure.message).not.toContain("TrinoException");
  });

  test("treats a refused statement as a query error even though the status was 200", async () => {
    const session = await connect();
    overrideSurface("CREATE TABLE", refusal(NOT_SUPPORTED));

    const failure = await refusalOf(run(session, "CREATE TABLE tpch.tiny.t (id integer)"));

    expect(recordOf(failure).kind).toBe("query");
    expect(failure.message).toBe("This connector does not support creating tables");
  });

  test("reports a plain-text refusal as authentication without parsing it as JSON", async () => {
    const session = await connect();
    overrideSurface("SELECT nationkey", () => ({ status: 401, text: UNAUTHENTICATED_TEXT }));

    const failure = await refusalOf(run(session, "SELECT nationkey, name FROM tpch.tiny.nation"));

    expect(recordOf(failure).kind).toBe("authentication");
    expect(failure.message).toContain("X-Trino-User must be sent");
  });

  test("reports a coordinator that vanished mid-statement as a connection failure", async () => {
    const session = await connect();
    overrideSurface("SELECT nationkey", () => ({ status: 404, text: "Error 404 Not Found" }));

    const failure = await refusalOf(run(session, "SELECT nationkey, name FROM tpch.tiny.nation"));

    expect(recordOf(failure).kind).toBe("connection");
  });
});

// ============================================================================
// Monitoring
// ============================================================================

describe("TrinoProvider monitoring", () => {
  async function overview(session: TrinoSession) {
    const answer = await panel(session, { panel: "overview" }, callContext());
    if (!("overview" in answer)) throw new Error("the overview panel answered another panel");
    return answer.overview;
  }

  async function tables(session: TrinoSession, schema?: string) {
    const answer = await panel(
      session,
      { panel: "tables", ...(schema === undefined ? {} : { schema }) },
      callContext(),
    );
    if (!("tables" in answer)) throw new Error("the tables panel answered another panel");
    return answer.tables;
  }

  test("reports the coordinator's version, uptime and the tables of the pinned catalog", async () => {
    const session = await connect();
    const answer = await overview(session);

    expect(answer.version).toBe("476");
    expect(answer.startTime).toEqual(new Date(1787180899080));
    expect(answer.tableCount).toBe(72);
    expect(answer.activeConnections).toBe(1);
  });

  test("declines to report a database size, because Trino stores nothing", async () => {
    const session = await connect();
    const answer = await overview(session);

    expect(answer.databaseSize).toBe("N/A");
    expect(answer.indexCount).toBe(0);
  });

  test("states no size in bytes at all, rather than a zero that reads as a measurement", async () => {
    const session = await connect();
    const answer = await overview(session);

    // The KEY IS ABSENT, not undefined-valued and not zero. `databaseSizeBytes` is
    // optional exactly so a provider with no byte figure to publish can omit it, and
    // Trino has none: the bytes live in the systems its connectors reach, and
    // `SHOW STATS` is a per-table logical estimate covering variable-width columns
    // only. `toBeUndefined()` alone would pass for a `databaseSizeBytes: undefined`
    // that still ships the key, so `in` is what pins the absence (backlog D44).
    expect("databaseSizeBytes" in answer).toBe(false);
    expect(answer.databaseSizeBytes).toBeUndefined();
    // The string keeps saying the figure is unavailable; only the number is gone.
    expect(answer.databaseSize).toBe("N/A");
  });

  test("reports the cluster's own completed-query rate and invents no other metric", async () => {
    const session = await connect();

    expect(await panel(session, { panel: "performance" }, callContext())).toEqual({
      performance: { queriesPerSecond: 0.1 },
    });
  });

  test("survives a cluster with no jmx catalog, losing only the readings jmx owns", async () => {
    const session = await connect();
    overrideSurface("FROM jmx.current", refusal(CATALOG_NOT_FOUND));

    expect(await panel(session, { panel: "performance" }, callContext())).toEqual({ performance: {} });
    expect((await overview(session)).uptime).toBe("unknown");
  });

  test("lists the statements in flight, with no catalog claimed for any of them", async () => {
    const session = await connect();
    const answer = await panel(session, { panel: "activeSessions", limit: 5 }, callContext());
    const sessions = "activeSessions" in answer ? answer.activeSessions : [];

    expect(sessions[0]?.pid).toBe("20260820_001943_00041_chvb7");
    expect(sessions[0]?.state).toBe("RUNNING");
    expect(sessions[0]?.database).toBe("");
    expect(sqlWith("system.runtime.queries").endsWith(" LIMIT 5")).toBe(true);
  });

  test("reports each remembered execution once, never aggregated across executions", async () => {
    const session = await connect();
    const answer = await panel(session, { panel: "slowQueries", limit: 2 }, callContext());
    const slow = "slowQueries" in answer ? answer.slowQueries : [];

    expect(slow[0]?.calls).toBe(1);
    expect(slow[0]?.totalTime).toBe(1543);
    expect(slow[0]?.avgTime).toBe(1543);
  });

  test("reads SHOW STATS per table, and drops the table whose connector published none", async () => {
    const session = await connect();
    const stats = await tables(session);

    expect(stats.map((table) => `${table.schemaName}.${table.tableName}`)).toEqual(["tiny.nation", "tiny.region"]);
    expect(stats[1]?.rowCount).toBe(5);
    // 34 + 330; the bigint column reports no data_size at all.
    expect(stats[1]?.tableSizeBytes).toBe(364);
    expect(stats[1]?.indexSizeBytes).toBeUndefined();
  });

  test("narrows the stats pass to one schema when asked", async () => {
    const session = await connect();
    // `sf1.customer` is the fixture's one table whose connector published no row count,
    // so narrowing to that schema examines a table and gets nothing back - a refusal
    // (D24), not an empty schema. The assertion here is about WHICH statements went out.
    const refused = await refusalOf(tables(session, "sf1"));
    expect(refused.message).toMatch(/None of the 1 tables examined/);

    expect(sentAnything('SHOW STATS FOR "tpch"."tiny"')).toBe(false);
    expect(sentAnything('SHOW STATS FOR "tpch"."sf1"."customer"')).toBe(true);
  });

  /*
    #515: the pass used to describe the first 25 tables of a bigger catalog and hand those
    rows back as the reading, so the panel's count and the agent's `rowCount` both read 25
    for a catalog of any size. The provider now refuses the oversized scope.

    Live-verified 2026-08-27 against Trino 476 through the legacy provider's transport: the
    real `tpch` holds 72 user tables and refuses, while the pass narrowed to `tiny` answers
    all 8 of them (lineitem 60175, nation 25) - a reading the catalog-wide pass could never
    return, `tiny` sorting last behind 64 tables it never reached.
  */
  // The 72 in the shape it really has: the tpch connector publishes these nine schemas of
  // the same eight tables, which is both where the number comes from and why the refusal
  // can tell this caller that narrowing WILL work - every one of the nine is inside the
  // bound. A catalog whose schemas are all oversized is told the opposite, in the unit
  // tests, because there is no fixture shape that makes both sentences true at once.
  const SEVENTY_TWO = ["tiny", "sf1", "sf100", "sf300", "sf1000", "sf3000", "sf10000", "sf30000", "sf100000"].flatMap(
    (schema) =>
      ["customer", "lineitem", "nation", "orders", "part", "partsupp", "region", "supplier"].map((table) => [
        schema,
        table,
      ]),
  );

  test("a catalog bigger than one stats pass is refused with the number of tables it holds", async () => {
    const session = await connect();
    overrideSurface(trinoTableListSql(CATALOG), rows(TABLE_LIST_COLUMNS, SEVENTY_TWO));
    sentSql = [];

    const refused = await refusalOf(tables(session));
    expect(refused.message).toMatch(/Catalog "tpch" holds 72 tables/);
    expect(recordOf(refused).kind).toBe("query");
    // Not one statement per table up to the bound either: the refusal is cheaper than the
    // truncation it replaces, because the table list already answered the whole question.
    expect(sentAnything("SHOW STATS FOR")).toBe(false);
  });

  test("the oversized table panel's refusal carries the advice that is true of this catalog", async () => {
    const session = await connect();
    overrideSurface(trinoTableListSql(CATALOG), rows(TABLE_LIST_COLUMNS, SEVENTY_TWO));

    const refused = await refusalOf(tables(session));

    // Nine schemas, every one of them describable on its own.
    expect(refused.message).toContain("which holds for 9 of the schemas this catalog's tables are in");
  });

  test("describes the catalogs as the storage, because that is where the data is", async () => {
    const session = await connect();
    const answer = await panel(session, { panel: "storage" }, callContext());
    const storage = "storage" in answer ? answer.storage : [];

    expect(storage.map((row) => row.name)).toEqual(["jmx", "memory", "system", "tpcds", "tpch"]);
    expect(storage[4]).toEqual({ name: "tpch", location: "tpch", size: "N/A", sizeBytes: 0 });
  });

  test("offers no index panel, and a request for one is refused with nothing sent", async () => {
    const session = await connect();
    sentSql = [];

    const refused = await refusalOf(panel(session, { panel: "indexes" }, callContext()));

    expect(refused).toBeInstanceOf(CallRefusalError);
    expect(sentSql).toEqual([]);
  });

  test("composes a health summary from the reads that have a source", async () => {
    const session = await connect();
    const summary = await health(session, callContext());

    expect(summary.activeConnections).toBe(1);
    expect(summary.cacheHitRatio).toBe("N/A");
    expect(summary.slowQueries).toHaveLength(2);
    expect(summary.activeSessions[0]?.user).toBe("libredb");
  });
});

// ============================================================================
// Maintenance
// ============================================================================

describe("TrinoProvider maintenance", () => {
  test("kills the statement whose id it was given", async () => {
    const session = await connect();
    overrideSurface("CALL system.runtime.kill_query", (id) => ({
      body: page(id, [], [], { updateType: "CALL" }),
    }));
    const result = await maintenanceRun(
      session,
      { operation: "kill", target: "20260820_001943_00041_chvb7" },
      callContext(),
    );

    expect(result.success).toBe(true);
    expect(sqlWith("kill_query")).toBe(
      "CALL system.runtime.kill_query(query_id => '20260820_001943_00041_chvb7', " +
        "message => 'Terminated from LibreDB Studio')",
    );
  });

  test("a container changes nothing, because the target is a query id rather than an object", async () => {
    // #772: the only operation here is `kill`, whose target addresses no namespace, so the
    // container is deliberately ignored rather than turned into a qualifier.
    const session = await connect();
    overrideSurface("CALL system.runtime.kill_query", (id) => ({
      body: page(id, [], [], { updateType: "CALL" }),
    }));

    const result = await maintenanceRun(
      session,
      { operation: "kill", target: "20260820_001943_00041_chvb7", container: "hive" },
      callContext(),
    );

    expect(result.success).toBe(true);
    expect(sqlWith("kill_query")).toContain("query_id => '20260820_001943_00041_chvb7'");
  });

  test("says it only asked, because the target's own exchange is what observes the kill", async () => {
    const session = await connect();
    overrideSurface("CALL system.runtime.kill_query", (id) => ({ body: page(id, [], [], { updateType: "CALL" }) }));
    const result = await maintenanceRun(
      session,
      { operation: "kill", target: "20260820_001943_00041_chvb7" },
      callContext(),
    );

    expect(result.message).toContain("Asked Trino to terminate");
  });

  test("refuses a kill with no target rather than guessing one", async () => {
    const session = await connect();

    const refused = await refusalOf(maintenanceRun(session, { operation: "kill" }, callContext()));
    expect(refused.message).toContain("needs its query id");
    expect(sentAnything("kill_query")).toBe(false);
  });

  test("surfaces the engine's refusal for an id that is no longer running", async () => {
    const session = await connect();
    overrideSurface(
      "CALL system.runtime.kill_query",
      refusal({
        message: "Target query not found: nosuch",
        errorCode: 5,
        errorName: "NOT_FOUND",
        errorType: "USER_ERROR",
      }),
    );

    const refused = await refusalOf(maintenanceRun(session, { operation: "kill", target: "nosuch" }, callContext()));
    expect(refused.message).toContain("Target query not found");
  });

  test("refuses every other operation with the reason, and sends nothing", async () => {
    const session = await connect();

    const vacuum = await refusalOf(maintenanceRun(session, { operation: "vacuum" }, callContext()));
    expect(vacuum.message).toContain("owns no storage");
    const analyze = await refusalOf(maintenanceRun(session, { operation: "analyze" }, callContext()));
    expect(analyze.message).toContain("computes no statistics of its own");
    // Exactly what the open sent -- the probe and the pinned-catalog check -- and not
    // one statement more: the two refusals reached the engine with nothing.
    expect(sentSql).toEqual(["SELECT 1", TRINO_CATALOG_LIST_SQL]);
  });
});

// ============================================================================
// queryReadOnly: the agent read-only profile
// ============================================================================

/**
 * A scripted coordinator behind the transport seam, handed to the open as its transport. It keeps the transactions
 * the way Trino 476 does (`tests/fixtures/trino/476/agent-boundary/`, capture 03): a refused statement aborts the
 * transaction it ran in, a ROLLBACK ends an open or aborted one, and a statement under an unknown id is refused. Every
 * refusal it replays for the proof is the read-only access control's own answer (captures 00 and 01).
 */
describe("queryReadOnly", () => {
  const AGENT_BUDGET: ReadBudget = { maxRows: 3, maxBytes: 1000 };
  const AGENT = { readOnly: true, sendsStatements: true };
  const PROBE_CATALOG = /^DROP CATALOG "libredb_agent_probe_[0-9a-f]{24}"$/;
  /** The editor's own probes at every open: the coordinator answers, and the pinned catalog is listed. */
  const EDITOR_OPEN = ["autocommit: SELECT 1", `autocommit: ${TRINO_CATALOG_LIST_SQL}`];
  const FUNCTIONS = ["Function", "Return Type", "Argument Types", "Function Type", "Deterministic", "Description"];

  const answer = (fieldNames: string[], data: unknown[][]): TrinoQueryResult => ({
    rows: data.map((row) => Object.fromEntries(fieldNames.map((name, at) => [name, row[at]]))),
    fieldNames,
    columnTypes: Object.fromEntries(fieldNames.map((name) => [name, "varchar"])),
    queryId: "20261101_000000_00001_libre",
    operation: null,
    affectedRows: null,
    warnings: [],
    stats: {
      state: "FINISHED",
      elapsedMs: 7,
      cpuMs: null,
      queuedMs: null,
      processedRows: null,
      processedBytes: null,
      peakMemoryBytes: null,
    },
    endedTransaction: false,
  });
  const refused = (code: string, message: string) =>
    new TrinoTransportError(code === "PERMISSION_DENIED" ? "auth" : "engine", message, code);

  type ScriptedReply = TrinoQueryResult | Error | ((options: TrinoQueryOptions) => Promise<TrinoQueryResult>);

  /** The read-only access control on two catalogs: pg, which lists `query`, and system, which lists nothing. */
  function readOnlyCoordinator(catalogs: string[] = ["pg", "system"]): Map<string | RegExp, ScriptedReply> {
    const replies = new Map<string | RegExp, ScriptedReply>([
      ["SELECT 1", answer(["_col0"], [[1]])],
      [
        'ALTER TABLE "system"."runtime"."nodes" EXECUTE libredb_no_such_procedure',
        refused(
          "PERMISSION_DENIED",
          "Access Denied: Cannot execute table procedure LIBREDB_NO_SUCH_PROCEDURE on system.runtime.nodes",
        ),
      ],
      [TRINO_CATALOG_LIST_SQL, answer(["catalogName", "connectorName"], [["pg", "postgresql"]])],
      [
        "SHOW CATALOGS",
        answer(
          ["Catalog"],
          catalogs.map((name) => [name]),
        ),
      ],
      ['SHOW FUNCTIONS FROM "pg"."system"', answer(FUNCTIONS, [["query", "unknown", "varchar", "table", false, ""]])],
      ['SHOW FUNCTIONS FROM "system"."system"', answer(FUNCTIONS, [])],
      [PROBE_CATALOG, refused("PERMISSION_DENIED", "Access Denied: Cannot drop catalog libredb_agent_probe")],
    ]);
    for (const catalog of catalogs) {
      for (const name of ["query", "raw_query"]) {
        const listed = catalog === "pg" && name === "query";
        replies.set(
          `SELECT * FROM TABLE("${catalog}"."system"."${name}"(libredb_no_such_argument => 1))`,
          listed
            ? refused("PERMISSION_DENIED", `Access Denied: Cannot execute function ${catalog}.system.${name}`)
            : refused("FUNCTION_NOT_FOUND", `line 1:21: Table function '${catalog}.system.${name}' not registered`),
        );
      }
    }
    replies.set("SELECT a FROM pg.public.t", answer(["a"], [[1], [2]]));
    return replies;
  }

  function coordinator(replies: Map<string | RegExp, ScriptedReply> = readOnlyCoordinator()) {
    /** Every statement as `<transaction>: <sql>`, a transaction named by the order it was opened in. */
    const log: string[] = [];
    const options: { sql: string; options: TrinoQueryOptions }[] = [];
    const open = new Map<string, "open" | "aborted">();
    let started = 0;
    const label = (id: string | undefined) => (id === undefined ? "autocommit" : `t${id.slice(3)}`);
    const transport: TrinoTransport = {
      dialect: TRINO_DIALECT,
      query: async (sql, queryOptions = {}) => {
        log.push(`${label(queryOptions.transactionId)}: ${sql}`);
        options.push({ sql, options: queryOptions });
        const id = queryOptions.transactionId;
        if (id !== undefined && open.get(id) !== "open") {
          throw refused("TRANSACTION_ALREADY_ABORTED", "Current transaction is aborted");
        }
        const reply = [...replies].find(([key]) => (typeof key === "string" ? key === sql : key.test(sql)))?.[1];
        if (reply === undefined) throw new Error(`the coordinator has no answer for ${sql}`);
        try {
          if (reply instanceof Error) throw reply;
          return typeof reply === "function" ? await reply(queryOptions) : reply;
        } catch (error) {
          if (id !== undefined) open.set(id, "aborted");
          throw error;
        }
      },
      cancel: async () => undefined,
      close: async () => undefined,
      beginReadOnlyTransaction: async () => {
        started += 1;
        const id = `tx-${started}`;
        open.set(id, "open");
        log.push(`${label(id)}: START TRANSACTION READ ONLY`);
        return id;
      },
      rollback: async (id) => {
        log.push(`${label(id)}: ROLLBACK`);
        if (!open.has(id)) throw refused("UNKNOWN_TRANSACTION", `Unknown transaction ID: ${id}`);
        open.delete(id);
      },
    };
    return { transport, log, options, open };
  }

  /** An open of the probe cluster's connection over the scripted coordinator, under `policy`. */
  function agentOpen(
    recorded: ReturnType<typeof coordinator>,
    policy: Partial<OpenPolicy> = AGENT,
    connection: Record<string, string | number | undefined> = {},
  ) {
    return openSession(() => recorded.transport, openContext(connection, policy));
  }

  async function agentSession(recorded = coordinator(), policy: Partial<OpenPolicy> = AGENT) {
    const { handle } = await agentOpen(recorded, policy);
    opened.push(handle);
    return handle;
  }

  /** The read-only execute of `statement` under `budget`, the call `ctx`'s. */
  function readOnly(
    session: TrinoSession,
    statement: string,
    budget: ReadBudget = AGENT_BUDGET,
    mode?: "execute" | "estimate-plan",
    ctx: CallContext = callContext(),
  ) {
    return execute(
      session,
      { statement, page: { unlimited: true }, readOnly: { budget, ...(mode === undefined ? {} : { mode }) } },
      ctx,
    );
  }

  /** A call whose deadline is `ms` away, its signal aborting then. */
  function deadlineIn(ms: number): CallContext {
    return { ...callContext(), deadline: Date.now() + ms, signal: AbortSignal.timeout(ms) };
  }

  /**
   * The time budget sentence of a call `deadlineIn(50)` hands, ending in `tail` (plain text, no pattern character).
   * It names the budget left when the call starts, read from the wall clock, so it is any whole number of milliseconds
   * from 0 to 50: a loaded runner can take most of the budget before the call starts (one CI run on 2026-12-08 read
   * 31ms).
   */
  function budgetSentence(tail: string): RegExp {
    return new RegExp(`^Read-only execution exceeded the time budget: no answer within (\\d|[1-4]\\d|50)ms${tail}$`);
  }

  test("the time budget sentence reads any whole number of milliseconds from 0 to the budget", () => {
    const pattern = budgetSentence("; the statement was not sent");
    const sentence = (ms: string) =>
      `Read-only execution exceeded the time budget: no answer within ${ms}ms; the statement was not sent`;

    for (const ms of ["31", "0", "7", "49", "50"]) expect(sentence(ms)).toMatch(pattern);
    for (const ms of ["51", "100", "-1", "31.5", "031"]) expect(sentence(ms)).not.toMatch(pattern);
  });

  /** The proof the read-only coordinator above answers, transaction by transaction. */
  const PROOF = (from: number) => {
    const statements = [
      'ALTER TABLE "system"."runtime"."nodes" EXECUTE libredb_no_such_procedure',
      "SHOW CATALOGS",
      'SHOW FUNCTIONS FROM "pg"."system"',
      'SELECT * FROM TABLE("pg"."system"."query"(libredb_no_such_argument => 1))',
      'SELECT * FROM TABLE("pg"."system"."raw_query"(libredb_no_such_argument => 1))',
      'SHOW FUNCTIONS FROM "system"."system"',
      'SELECT * FROM TABLE("system"."system"."query"(libredb_no_such_argument => 1))',
      'SELECT * FROM TABLE("system"."system"."raw_query"(libredb_no_such_argument => 1))',
      "DROP CATALOG",
    ];
    return statements.flatMap((sql, at) => {
      const tx = `t${from + at}`;
      return [`${tx}: START TRANSACTION READ ONLY`, `${tx}: ${sql}`, `${tx}: ROLLBACK`];
    });
  };
  const shown = (log: string[]) => log.map((line) => line.replace(/"libredb_agent_probe_[0-9a-f]{24}"$/, "").trimEnd());

  test("an open under the profile proves the access control after the editor's probes, each statement in a read-only transaction of its own", async () => {
    const recorded = coordinator();
    await agentSession(recorded);

    expect(shown(recorded.log)).toEqual([...EDITOR_OPEN, ...PROOF(1)]);
    expect(recorded.open.size).toBe(0);
  });

  test("an open under the profile on a connection that pins the system catalog is refused before anything is sent", async () => {
    for (const database of ["system", "SYSTEM"]) {
      const recorded = coordinator();

      // oxlint-disable-next-line no-await-in-loop -- one open per spelling, each over its own coordinator.
      const error = await refusalOf(agentOpen(recorded, AGENT, { database }));

      expect(recordOf(error).kind).toBe("execution-profile");
      expect(recordOf(error).reasonCode).toBe("PROFILE_UNSUPPORTED_TARGET");
      expect(error.message).toBe(
        "The agent read-only execution profile needs a Trino connection that pins a catalog other than system: the system catalog's runtime tables hold the text of every user's queries on this server, and a statement's unqualified names would read them. Pin the catalog that holds the data. Nothing was sent.",
      );
      expect(recorded.log).toEqual([]);
    }
    // The editor and the operations profile send no agent statement, so they open on it as before.
    const recorded = coordinator();
    const { handle } = await agentOpen(recorded, {}, { database: "system" });
    opened.push(handle);
    expect(recorded.log).toEqual(["autocommit: SELECT 1", `autocommit: ${TRINO_CATALOG_LIST_SQL}`]);
  });

  test("an editor open and an open that sends no statement prove nothing", async () => {
    for (const policy of [{}, { readOnly: true }, { readOnly: true, sendsStatements: false }]) {
      const recorded = coordinator();
      // oxlint-disable-next-line no-await-in-loop -- one open per policy, each over its own coordinator.
      await agentSession(recorded, policy);
      expect(recorded.log).toEqual(EDITOR_OPEN);
    }
  });

  test("an open on a server that lets the user call a pass-through function is refused with the profile's own sentence", async () => {
    const replies = readOnlyCoordinator();
    replies.set(
      'SELECT * FROM TABLE("pg"."system"."query"(libredb_no_such_argument => 1))',
      refused("INVALID_FUNCTION_ARGUMENT", "line 1:43: Unexpected argument name: LIBREDB_NO_SUCH_ARGUMENT"),
    );
    const recorded = coordinator(replies);

    const error = await refusalOf(agentOpen(recorded));

    expect(recordOf(error).kind).toBe("execution-profile");
    expect(recordOf(error).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    expect(error.message).toContain("set access-control.name=read-only, alone or beside other access controls");
    expect(error.message).toEndWith("The check ran nothing.");
    expect(recorded.open.size).toBe(0);
  });

  test("refuses on a handle not opened under the profile, sending nothing", async () => {
    const recorded = coordinator();
    const session = await agentSession(recorded, {});

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toBe("Read-only execution requires a provider opened under the agent read-only profile");
    expect(recorded.log).toEqual(EDITOR_OPEN);
  });

  test("proves the access control again before every statement, then runs it in a read-only transaction after the catalog list, and rolls it back", async () => {
    const recorded = coordinator();
    const session = await agentSession(recorded);
    const opening = recorded.log.length;
    const ctx = callContext();

    const first = await answered(await readOnly(session, "SELECT a FROM pg.public.t", AGENT_BUDGET, undefined, ctx));
    const afterFirst = recorded.log.length;
    await readOnly(session, "SELECT a FROM pg.public.t");

    expect(first.rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(first.fields).toEqual(["a"]);
    expect(first.executionTimeMs).toBe(7);
    expect(shown(recorded.log.slice(opening, afterFirst))).toEqual([
      ...PROOF(10),
      "t19: START TRANSACTION READ ONLY",
      "t19: SHOW CATALOGS",
      "t19: SELECT a FROM pg.public.t",
      "t19: ROLLBACK",
    ]);
    expect(shown(recorded.log.slice(afterFirst))).toEqual([
      ...PROOF(20),
      "t29: START TRANSACTION READ ONLY",
      "t29: SHOW CATALOGS",
      "t29: SELECT a FROM pg.public.t",
      "t29: ROLLBACK",
    ]);
    expect(recorded.open.size).toBe(0);
    // The statement goes out under its transaction, the budget's row cap and its byte cap, and one signal, the call's,
    // covers the check and the statement.
    const statement = recorded.options.filter((call) => call.sql === "SELECT a FROM pg.public.t")[0];
    expect(statement?.options).toMatchObject({ transactionId: "tx-19", maxRows: 3, maxRowBytes: 1000 });
    expect(statement?.options.signal).toBe(ctx.signal);
    const probe = recorded.options.find(
      (call) => call.sql === 'SHOW FUNCTIONS FROM "pg"."system"' && call.options.transactionId === "tx-12",
    );
    expect(probe?.options.signal).toBe(statement?.options.signal);
    // Every probe of catalog management names a fresh catalog.
    const removals = recorded.log.filter((line) => line.includes("DROP CATALOG"));
    expect(new Set(removals).size).toBe(removals.length);
  });

  test("a server whose access control changed refuses the next statement, which is never sent", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    replies.set(PROBE_CATALOG, refused("CATALOG_NOT_FOUND", "Catalog 'libredb_agent_probe' not found"));

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("execution-profile");
    expect(recorded.log.some((line) => line.endsWith("SELECT a FROM pg.public.t"))).toBe(false);
  });

  test("a catalog added between the check and the statement re-proves, and the statement runs after the check that covers it", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    let lists = 0;
    // The proof lists two catalogs; the statement's own transaction then lists three, once.
    replies.set("SHOW CATALOGS", async () => {
      lists += 1;
      return lists === 2
        ? answer(["Catalog"], [["late"], ["pg"], ["system"]])
        : answer(["Catalog"], [["pg"], ["system"]]);
    });

    const result = await answered(await readOnly(session, "SELECT a FROM pg.public.t"));

    expect(result.rows).toEqual([{ a: 1 }, { a: 2 }]);
    const lines = shown(recorded.log);
    const changed = lines.indexOf("t19: SHOW CATALOGS");
    expect(lines.slice(changed, changed + 2)).toEqual(["t19: SHOW CATALOGS", "t19: ROLLBACK"]);
    expect(lines.slice(changed + 2, changed + 2 + PROOF(20).length)).toEqual(PROOF(20));
    expect(lines.slice(-4)).toEqual([
      "t29: START TRANSACTION READ ONLY",
      "t29: SHOW CATALOGS",
      "t29: SELECT a FROM pg.public.t",
      "t29: ROLLBACK",
    ]);
  });

  test("a catalog list that keeps changing refuses the statement, which is never sent", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    let lists = 0;
    replies.set("SHOW CATALOGS", async () => {
      lists += 1;
      return answer(["Catalog"], lists % 2 === 0 ? [["late"], ["pg"], ["system"]] : [["pg"], ["system"]]);
    });

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe(
      "The catalogs this user can see changed between the agent read-only execution profile's check of the access control and the statement, twice in a row, so the statement was not sent. Run it again.",
    );
    expect(recorded.log.some((line) => line.endsWith("SELECT a FROM pg.public.t"))).toBe(false);
    expect(recorded.open.size).toBe(0);
  });

  test.each([
    ["COMMIT"],
    ["ROLLBACK"],
    ["START TRANSACTION"],
    ["SET SESSION query_max_run_time = '1s'"],
    ["CALL pg.system.execute(query => 'DELETE FROM t')"],
    ["EXECUTE p"],
    ["PREPARE p FROM SELECT 1"],
    ["USE pg.public"],
    ["SELECT 1; COMMIT"],
    ["EXPLAIN ANALYZE SELECT 1"],
  ])("refuses %j before anything is sent", async (sql) => {
    const recorded = coordinator();
    const session = await agentSession(recorded);
    const opening = recorded.log.length;

    const error = await refusalOf(readOnly(session, sql));

    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(error.message).toStartWith(
      "The agent read-only execution profile sends one Trino statement, a SELECT (a WITH before it is fine), and nothing else;",
    );
    expect(recorded.log.length).toBe(opening);
  });

  test("refuses an estimating plan before anything is sent", async () => {
    const recorded = coordinator();
    const session = await agentSession(recorded);
    const opening = recorded.log.length;

    const error = await refusalOf(readOnly(session, "SELECT 1", AGENT_BUDGET, "estimate-plan"));

    expect(error.message).toBe("Trino composes no estimating plan for the agent");
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(recorded.log.length).toBe(opening);
  });

  test("refuses a statement whose answer ended the read-only transaction, and still rolls back", async () => {
    const replies = readOnlyCoordinator();
    replies.set("SELECT a FROM pg.public.t", { ...answer(["a"], [[1]]), endedTransaction: true });
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe(
      "The server's answer ended the read-only transaction the statement ran in, so the answer is not served",
    );
    expect(recorded.log.at(-1)).toEndWith(": ROLLBACK");
  });

  test("refuses a result past the row or byte budget with the shared sentences, never cut", async () => {
    const replies = readOnlyCoordinator();
    replies.set("SELECT a FROM pg.public.t", async (options) => {
      throw new TrinoAnswerTooLargeError("rows", 4, options.maxRows ?? 0);
    });
    replies.set("SELECT b FROM pg.public.t", async (options) => {
      throw new TrinoAnswerTooLargeError("bytes", 1200, options.maxRowBytes ?? 0);
    });
    replies.set("SELECT c FROM pg.public.t", answer(["c"], [["x".repeat(993)]]));
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);

    const overRows = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));
    expect(overRows.message).toStartWith("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect(recordOf(overRows).kind).toBe("row-budget-refusal");
    const overBytes = await refusalOf(readOnly(session, "SELECT b FROM pg.public.t"));
    expect(overBytes.message).toStartWith("Read-only execution exceeded the byte budget: 1200 bytes > 1000 allowed");
    expect(recordOf(overBytes).kind).toBe("byte-budget-refusal");
    // 999 bytes as the row arrived, under the cap; 1003 once it is keyed by its column's name.
    const keyed = await refusalOf(readOnly(session, "SELECT c FROM pg.public.t"));
    expect(keyed.message).toBe("Read-only execution exceeded the byte budget: 1003 bytes > 1000 allowed");
    expect(recordOf(keyed).kind).toBe("byte-budget-refusal");
    expect(recorded.open.size).toBe(0);
  });

  test("refuses a statement past the time budget, cancelled by the transport, and still rolls back", async () => {
    const replies = readOnlyCoordinator();
    replies.set("SELECT a FROM pg.public.t", async (options) => {
      await new Promise((resolve) => options.signal?.addEventListener("abort", resolve, { once: true }));
      throw new TrinoTransportError("timeout", "Trino did not answer before the deadline");
    });
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);

    const error = await refusalOf(
      readOnly(session, "SELECT a FROM pg.public.t", AGENT_BUDGET, undefined, deadlineIn(50)),
    );

    expect(error.message).toMatch(budgetSentence("; the statement Studio had sent was cancelled on the cluster"));
    expect(recordOf(error).kind).toBe("time-budget-refusal");
    expect(recorded.log.at(-1)).toEndWith(": ROLLBACK");
    expect(recorded.open.size).toBe(0);
  });

  test("answers the server's refusal of the statement as the statement's to repair, never a failed sign-in", async () => {
    const replies = readOnlyCoordinator();
    replies.set(
      "SELECT a FROM pg.public.t",
      refused("PERMISSION_DENIED", "Access Denied: Cannot select from columns [a] in table pg.public.t"),
    );
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("Access Denied: Cannot select from columns [a] in table pg.public.t");
    expect(recorded.log.at(-1)).toEndWith(": ROLLBACK");
    expect(recorded.open.size).toBe(0);
  });

  test("a check that cannot be read is the environment's failure, not the statement's", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    replies.set("SHOW CATALOGS", new TrinoTransportError("unreachable", "Trino could not be reached: refused"));

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toBe(
      "The agent read-only execution profile's check of the Trino access control could not be read: Trino could not be reached: refused",
    );
  });

  test("a check past the time budget is refused on the time budget", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    replies.set("SHOW CATALOGS", async (options) => {
      await new Promise((resolve) => options.signal?.addEventListener("abort", resolve, { once: true }));
      throw new TrinoTransportError("timeout", "Trino did not answer before the deadline");
    });

    const error = await refusalOf(
      readOnly(session, "SELECT a FROM pg.public.t", AGENT_BUDGET, undefined, deadlineIn(50)),
    );

    expect(error.message).toMatch(budgetSentence(" while the access control was checked; the statement was not sent"));
    expect(recordOf(error).kind).toBe("time-budget-refusal");
    expect(error.message).not.toContain("Studio had sent");
    expect(recorded.log.some((line) => line.endsWith(": SELECT a FROM pg.public.t"))).toBe(false);
  });

  test("a catalog list past the time budget in the statement's own transaction says the statement was not sent", async () => {
    const replies = readOnlyCoordinator();
    const recorded = coordinator(replies);
    const session = await agentSession(recorded);
    let lists = 0;
    replies.set("SHOW CATALOGS", async (options) => {
      lists += 1;
      // The check lists the catalogs once; the statement's own transaction lists them again.
      if (lists === 1) return answer(["Catalog"], [["pg"], ["system"]]);
      await new Promise((resolve) => options.signal?.addEventListener("abort", resolve, { once: true }));
      throw new TrinoTransportError("timeout", "Trino did not answer before the deadline");
    });

    const error = await refusalOf(
      readOnly(session, "SELECT a FROM pg.public.t", AGENT_BUDGET, undefined, deadlineIn(50)),
    );

    expect(lists).toBe(2);
    expect(error.message).toMatch(budgetSentence(" while the access control was checked; the statement was not sent"));
    expect(recordOf(error).kind).toBe("time-budget-refusal");
    expect(recorded.log.some((line) => line.endsWith(": SELECT a FROM pg.public.t"))).toBe(false);
    expect(recorded.open.size).toBe(0);
  });

  test("a rollback the server refuses after an answered statement is reported, not hidden", async () => {
    const recorded = coordinator();
    const session = await agentSession(recorded);
    const rollback = recorded.transport.rollback;
    let rollbacks = 0;
    recorded.transport.rollback = async (id, signal) => {
      rollbacks += 1;
      // The proof's nine transactions roll back; the statement's does not.
      if (rollbacks === 10)
        throw new TrinoTransportError("engine", "Trino answered ROLLBACK without ending the transaction");
      return rollback(id, signal);
    };

    const error = await refusalOf(readOnly(session, "SELECT a FROM pg.public.t"));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe("Trino answered ROLLBACK without ending the transaction");
  });

  test("the record's HTTP transport opens a real transaction for the proof", async () => {
    // Over the coordinator stand-in: no scripted transport, so the proof's first request is the transaction's opening.
    const error = await refusalOf(openSession(openHttpTransport, openContext({}, AGENT)));

    // The stand-in answers START TRANSACTION READ ONLY without a started transaction header, which the transport
    // refuses, so nothing of the proof is sent outside a transaction.
    expect(recordOf(error).kind).toBe("connection");
    expect(sentSql).toEqual(["SELECT 1", TRINO_CATALOG_LIST_SQL, "START TRANSACTION READ ONLY"]);
    const posts = sentMethods.flatMap((sent, at) => (sent.method === "POST" ? [at] : []));
    expect(sentHeaders[posts[2] as number]?.["x-trino-transaction-id"]).toBe("NONE");
  });
});
