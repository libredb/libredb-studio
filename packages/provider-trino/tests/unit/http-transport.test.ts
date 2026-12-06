/**
 * Trino HTTP transport (issue #424, Phase 2)
 *
 * Ported by title from Studio's tests/unit/db/trino/http-transport.test.ts at the
 * parent of the move. The legacy transport dialled with `fetch`, which that suite
 * replaced per test; the package's transport dials with the SDK's text transport,
 * which never reads `fetch`, so the coordinator here is a real loopback listener
 * (tests/helpers/http-server.ts) that hands each request to the same fetch-shaped
 * route functions, and every request reaches it over a socket. The connection's
 * host is a name, `trino.test`, which the egress stand-in's lookup answers with
 * 127.0.0.1 (tests/helpers/egress.ts), so every socket is dialled through the
 * lookup the open's egress service answers. A legacy case that held a `fetch`
 * option (`redirect: "manual"`, the request's signal) holds the behaviour that
 * option bought instead, and a case that needs a server over TLS is
 * tests/unit/tls.test.ts's. mock.module() is not used.
 *
 * Every payload replayed below was captured from a live **Trino 476** on
 * 2026-08-20 (the stock `trinodb/trino:476` single node, catalogs `tpch`,
 * `tpcds`, `memory`, `system`, `jmx`; probe data from `tpch.sf1` and a
 * `memory.default.probe_t`), including the shapes that look like bugs and are
 * not:
 *
 * - a FAILED statement answering **HTTP 200** with the failure inside the
 *   document;
 * - a page reporting `FINISHED` that still carries a link to the page holding the
 *   rows, so the loop cannot terminate on a state;
 * - `SELECT 1 AS c, 2 AS c` really declaring two columns both named `c`;
 * - `CREATE TABLE` answering with a declaration of NO columns;
 * - a DECIMAL arriving as the string `"1.5"` and a VARBINARY as `"AQI="`;
 * - the same warning repeated on every page of one exchange;
 * - a 401 whose body is PLAIN TEXT rather than JSON.
 *
 * TRIMMING, declared: the `stats` blocks keep `state` plus the six numbers this
 * transport reads and drop `rootStage` and the two dozen split/percentage
 * counters, which nothing under test looks at. Failure documents drop
 * `failureInfo` (a forty-frame Java stack) for the same reason. Everything else -
 * ids, links, declarations, data rows, warning envelopes, plain-text refusals -
 * is verbatim.
 *
 * CONSTRUCTED rather than captured, and labelled at each use: the retry statuses
 * (502/503/504/429) and a `PERMISSION_DENIED` / `INSUFFICIENT_RESOURCES` failure.
 * The probe coordinator runs with authentication and resource groups disabled and
 * never became intermittent, so those could not be provoked; their shapes come
 * from the protocol's own documentation and from the measured failure-document
 * layout.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { egressLookup, resolveEndpoint, TRINO_NO_EGRESS_SERVICE } from "../../src/connection";
import { TrinoConfigError, TrinoConnectionError } from "../../src/errors";
import { TRINO_PAGE_ENVELOPE_BYTES, TrinoHttpTransport } from "../../src/http-transport";
import {
  TRINO_DIALECT,
  TrinoAnswerTooLargeError,
  type TrinoEndpoint,
  type TrinoErrorCategory,
  TrinoTransportError,
} from "../../src/transport";
import { handingEgress, loopbackEgress, type RecordingEgress } from "../helpers/egress";
import { fetchHandlerServer, type ReceivedInit } from "../helpers/http-server";

// ============================================================================
// Harness
// ============================================================================

/** The connection's host: a name no resolver knows, which the egress stand-in answers with 127.0.0.1. */
const HOST = "trino.test";

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

let calls: FetchCall[] = [];
let handler: (url: string, init: ReceivedInit) => Response | Promise<Response>;

/** Every request the listeners receive, recorded and then answered by the current `handler`. */
function recordingHandler(url: string, init: ReceivedInit): Response | Promise<Response> {
  calls.push({ url, method: init.method, headers: init.headers, body: init.body });
  return handler(url, init);
}

const server = await fetchHandlerServer(recordingHandler);
const PORT = server.port;
/** The origin every link of the coordinator stand-in is spelled on. */
const ORIGIN = `http://${HOST}:${PORT}`;

/** The same coordinator stand-in on the IPv6 loopback, for the cases whose host is an IPv6 literal. */
const serverV6 = await fetchHandlerServer(recordingHandler, "::1");
const SERVER_V6_PORT = serverV6.port;

afterAll(async () => {
  await server.close();
  await serverV6.close();
});

function respond(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    // Live-verified: every result document arrives as application/json, and every
    // refusal the coordinator issues before the statement exists arrives as
    // text/plain. The tests that care set the latter explicitly.
    headers: { "content-type": "application/json", ...init.headers },
  });
}

/** Serve the given pages in order, then keep serving the last one. */
function sequence(...pages: string[]): void {
  let served = 0;
  handler = () => {
    const page = pages[Math.min(served, pages.length - 1)];
    served += 1;
    return respond(page);
  };
}

/** The egress service the next transport dials through, made fresh for every test. */
let egress: RecordingEgress = loopbackEgress();
/** The password a test builds its connection with, made up at run time. */
let secret = "";
/** Every transport a test built, closed after it so no socket outlives the test. */
const opened: TrinoHttpTransport[] = [];

function makeEndpoint(overrides: Partial<TrinoEndpoint> = {}): TrinoEndpoint {
  return { host: HOST, port: PORT, secure: false, identity: HOST, tunnelled: false, ...overrides };
}

function makeTransport(overrides: Partial<TrinoEndpoint> = {}): TrinoHttpTransport {
  const transport = new TrinoHttpTransport(TRINO_DIALECT, makeEndpoint(overrides), (host) => egress.lookup(host));
  opened.push(transport);
  return transport;
}

function firstCall(): FetchCall {
  const call = calls[0];
  if (!call) throw new Error("no request was made");
  return call;
}

function lastCall(): FetchCall {
  const call = calls.at(-1);
  if (!call) throw new Error("no request was made");
  return call;
}

/** The thrown TrinoTransportError, or a failed expectation if none was thrown. */
async function captureError(run: () => Promise<unknown>): Promise<TrinoTransportError> {
  try {
    await run();
  } catch (caught) {
    expect(caught).toBeInstanceOf(TrinoTransportError);
    return caught as TrinoTransportError;
  }
  throw new Error("the transport resolved where it should have thrown");
}

// ============================================================================
// Wire payloads (captured from Trino 476 over POST /v1/statement)
// ============================================================================

const QUERY_ID = "20260819_231125_00001_chvb7";
const INFO_URI = `http://localhost:8080/ui/query.html?${QUERY_ID}`;
// The slug in each link is `y` followed by 40 hex characters on the real server - an
// opaque per-page continuation token, not a credential, and dead the moment the query
// ends. It is SHORTENED here because at full length the secret scanner reads it as a
// generic API key, and a permanent scanner exception is a worse thing to carry than a
// shorter token. Nothing under test reads the slug: what the transport owes these links
// is to follow the absolute URI the coordinator hands back rather than rebuild one from
// its own origin, and the path shape below is what proves that. The links were
// captured against `localhost`; they are spelled on the listener's origin that
// `makeTransport()` names, because a link on any other origin is refused.
const QUEUED_LINK_1 = `${ORIGIN}/v1/statement/queued/${QUERY_ID}/yqueued1/1`;
const QUEUED_LINK_2 = `${ORIGIN}/v1/statement/queued/${QUERY_ID}/yqueued2/2`;
const RUNNING_LINK = `${ORIGIN}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`;
const PARTIAL_CANCEL_LINK = `${ORIGIN}/v1/statement/executing/partialCancel/${QUERY_ID}/0/yexecuting1/1`;

const QUEUED_STATS =
  '{"state":"QUEUED","queued":true,"scheduled":false,"cpuTimeMillis":0,"queuedTimeMillis":0,' +
  '"elapsedTimeMillis":0,"processedRows":0,"processedBytes":0,"peakMemoryBytes":0}';
const RUNNING_STATS =
  '{"state":"RUNNING","queued":false,"scheduled":true,"cpuTimeMillis":0,"queuedTimeMillis":9,' +
  '"elapsedTimeMillis":459,"processedRows":0,"processedBytes":0,"peakMemoryBytes":148}';
const FINISHED_STATS =
  '{"state":"FINISHED","queued":false,"scheduled":true,"cpuTimeMillis":4,"queuedTimeMillis":9,' +
  '"elapsedTimeMillis":576,"processedRows":1,"processedBytes":0,"peakMemoryBytes":148}';
const FAILED_STATS =
  '{"state":"FAILED","queued":false,"scheduled":false,"cpuTimeMillis":0,"queuedTimeMillis":0,' +
  '"elapsedTimeMillis":0,"processedRows":0,"processedBytes":0,"peakMemoryBytes":0}';

const VERSION_COLUMNS =
  '[{"name":"_col0","type":"varchar","typeSignature":{"rawType":"varchar","arguments":[{"kind":"LONG","value":2147483647}]}}]';

/**
 * `SELECT version()`, all five pages the server really sent.
 *
 * Five pages for a constant is the measurement that drives the whole loop: three
 * carry neither a declaration nor rows, the fourth carries both, and the fifth
 * carries the declaration again with no rows and no link. A parser that read the
 * first page and stopped would report an empty result for a statement that
 * answered `476`.
 */
const VERSION_PAGES = [
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","nextUri":"${QUEUED_LINK_1}","stats":${QUEUED_STATS},"warnings":[]}`,
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","nextUri":"${QUEUED_LINK_2}","stats":${QUEUED_STATS},"warnings":[]}`,
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","nextUri":"${QUEUED_LINK_2}","stats":${QUEUED_STATS},"warnings":[]}`,
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","partialCancelUri":"${PARTIAL_CANCEL_LINK}","nextUri":"${RUNNING_LINK}",` +
    `"columns":${VERSION_COLUMNS},"data":[["476"]],"stats":${RUNNING_STATS},"warnings":[]}`,
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","columns":${VERSION_COLUMNS},"stats":${FINISHED_STATS},"warnings":[]}`,
];

/** The last page alone, for tests that only need one complete exchange. */
const SINGLE_PAGE = `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":[["476"]],"stats":${FINISHED_STATS},"warnings":[]}`;

/**
 * `SELECT 1 AS c, 2 AS c` verbatim. Duplicate output names are legal SQL that
 * ordinary joins produce, and the server really declares both.
 */
const DUPLICATE_PAGE =
  `{"id":"${QUERY_ID}","columns":[{"name":"c","type":"integer","typeSignature":{"rawType":"integer","arguments":[]}},` +
  '{"name":"c","type":"integer","typeSignature":{"rawType":"integer","arguments":[]}}],"data":[[1,2]],' +
  `"stats":${FINISHED_STATS},"warnings":[]}`;

/**
 * One row of every value encoding, from
 * `SELECT CAST(1 AS bigint) b, 1.5 d, 'x' v, DATE '2020-01-01' dt,
 *  TIMESTAMP '2020-01-01 10:00:00' ts, CAST(NULL AS varchar) n, ARRAY[1,2] a,
 *  MAP(ARRAY['k'],ARRAY['v']) m, CAST(ROW(1,'a') AS row(x integer, y varchar)) r,
 *  DECIMAL '1.23' dec, true bo, X'0102' vb`.
 *
 * Measured and counter-intuitive: DECIMAL arrives as a STRING (`"1.5"`, `"1.23"`)
 * so no precision is lost to a double, DATE and TIMESTAMP as strings, VARBINARY
 * base64, ARRAY as a JSON array, MAP as an object and ROW as a positional array.
 * The transport passes all of it through untouched - the declared type is the
 * label, and any coercion here would be the one place the string could be
 * destroyed.
 */
const TYPED_COLUMNS = [
  { name: "b", type: "bigint" },
  { name: "d", type: "decimal(2, 1)" },
  { name: "v", type: "varchar(1)" },
  { name: "dt", type: "date" },
  { name: "ts", type: "timestamp" },
  { name: "n", type: "varchar" },
  { name: "a", type: "array(integer)" },
  { name: "m", type: "map(varchar(1), varchar(1))" },
  { name: "r", type: "row(x integer, y varchar)" },
  { name: "dec", type: "decimal(3, 2)" },
  { name: "bo", type: "boolean" },
  { name: "vb", type: "varbinary" },
];
const TYPED_PAGE =
  `{"id":"${QUERY_ID}","columns":${JSON.stringify(TYPED_COLUMNS)},` +
  '"data":[[1,"1.5","x","2020-01-01","2020-01-01 10:00:00.000",null,[1,2],{"k":"v"},[1,"a"],"1.23",true,"AQI="]],' +
  `"stats":${FINISHED_STATS},"warnings":[]}`;

/**
 * `SELECT CAST(9223372036854775807 AS BIGINT) hi, CAST(-9223372036854775807 AS BIGINT) - 1 lo,
 * 42 safe, CAST(1.5 AS DOUBLE) d`, captured 2026-08-22.
 *
 * The two wide values are the BIGINT range's own endpoints, which is where the
 * rounding shows; `safe` and `d` are here to prove the pass leaves everything it
 * does not have to touch alone. The declaration is verbatim too, because it is the
 * proof that the server called these `bigint` and still sent them UNQUOTED.
 */
const WIDE_INTEGER_PAGE =
  `{"id":"${QUERY_ID}","columns":[{"name":"hi","type":"bigint"},{"name":"lo","type":"bigint"},` +
  '{"name":"safe","type":"integer"},{"name":"d","type":"double"}],' +
  '"data":[[9223372036854775807,-9223372036854775808,42,1.5]],' +
  `"stats":${FINISHED_STATS},"warnings":[]}`;

/** `SELEKT 1`. HTTP 200, `state: FAILED`, the fault inside the document. */
const SYNTAX_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","infoUri":"${INFO_URI}","stats":${FAILED_STATS},"error":{"message":` +
  "\"line 1:1: mismatched input 'SELEKT'. Expecting: 'ALTER', 'ANALYZE', 'CALL', 'COMMENT', 'COMMIT', 'CREATE', " +
  "'DEALLOCATE', 'DELETE', 'DENY', 'DESC', 'DESCRIBE', 'DROP', 'EXECUTE', 'EXPLAIN', 'GRANT', 'INSERT', 'MERGE', " +
  "'PREPARE', 'REFRESH', 'RESET', 'REVOKE', 'ROLLBACK', 'SET', 'SHOW', 'START', 'TRUNCATE', 'UPDATE', 'USE', " +
  '\'WITH\', <query>","errorCode":1,"errorName":"SYNTAX_ERROR","errorType":"USER_ERROR",' +
  '"errorLocation":{"lineNumber":1,"columnNumber":1}},"warnings":[]}';

/** `CREATE TABLE tpch.sf1.x (a integer)`. Note `errorLocation` is explicitly null. */
const UNSUPPORTED_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":"This connector does not support creating tables",` +
  '"errorCode":13,"errorName":"NOT_SUPPORTED","errorType":"USER_ERROR","errorLocation":null},"warnings":[]}';

/** `SELECT * FROM tpch.sf1.no_such_table`. */
const MISSING_TABLE_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":` +
  '"line 1:15: Table \'tpch.sf1.no_such_table\' does not exist","errorCode":46,"errorName":"TABLE_NOT_FOUND",' +
  '"errorType":"USER_ERROR","errorLocation":{"lineNumber":1,"columnNumber":15}},"warnings":[]}';

/** `INSERT INTO tpch.sf1.nation SELECT 1`: a USER_ERROR this table does not name. */
const TYPE_MISMATCH_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":` +
  '"line 1:1: Insert query has mismatched column types: Table: [bigint, varchar(25), bigint, varchar(152)], ' +
  'Query: [integer]","errorCode":58,"errorName":"TYPE_MISMATCH","errorType":"USER_ERROR",' +
  '"errorLocation":{"lineNumber":1,"columnNumber":1}},"warnings":[]}';

/**
 * The page a statement answers with AFTER a DELETE terminated it. Note there is
 * no `errorLocation` member at all, and the state is FAILED rather than a
 * cancelled state of its own.
 */
const CANCELED_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"stats":${FAILED_STATS},` +
  '"error":{"message":"Query was canceled","errorCode":3,"errorName":"USER_CANCELED","errorType":"USER_ERROR"},' +
  '"warnings":[]}';

/**
 * The page a statement answers with after `CALL system.runtime.kill_query` ended it -
 * the OTHER way a Trino statement is stopped, and a different fault name from the one
 * a DELETE produces.
 *
 * Captured on 476: a long join was submitted, killed through that procedure, and
 * polled to completion. It reports `"errorName":"ADMINISTRATIVELY_KILLED"`,
 * `"errorCode":38` and `"errorType":"USER_ERROR"`. The type is what makes the entry
 * necessary: without a row of its own the name falls through to the USER_ERROR family
 * and categorises as `engine`, so the monitoring panel's own kill button - which is
 * exactly this procedure, `maintenanceOperations: ["kill"]` - would report the query
 * it just stopped as an engine fault.
 */
const KILLED_FAILURE_PAGE =
  `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"stats":${FAILED_STATS},` +
  '"error":{"message":"Query killed. Message: probe","errorCode":38,' +
  '"errorName":"ADMINISTRATIVELY_KILLED","errorType":"USER_ERROR"},"warnings":[]}';

/** `CREATE TABLE memory.default.probe_t (a integer)`: an EMPTY declaration and no count. */
const CREATE_TABLE_PAGE = `{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},"warnings":[],"updateType":"CREATE TABLE"}`;

/** `INSERT INTO memory.default.probe_t VALUES (1),(2),(3)`. */
const INSERT_PAGE =
  `{"id":"${QUERY_ID}","columns":[{"name":"rows","type":"bigint","typeSignature":{"rawType":"bigint","arguments":[]}}],` +
  `"data":[[3]],"stats":${FINISHED_STATS},"warnings":[],"updateType":"INSERT","updateCount":3}`;

/** `SET SESSION query_max_run_time = '10m'`: succeeds, and this transport discards its effect. */
const SET_SESSION_PAGE = `{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},"warnings":[],"updateType":"SET SESSION"}`;

/**
 * The remark from `SELECT * FROM (SELECT nationkey FROM tpch.sf1.nation ORDER BY
 * nationkey) t LIMIT 2`, which the server repeated on every page of the exchange.
 */
const WARNING_ENVELOPE =
  '[{"warningCode":{"code":2,"name":"REDUNDANT_ORDER_BY"},"message":"ORDER BY in subquery may have no effect"}]';
const WARNED_RUNNING_PAGE =
  `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"stats":${RUNNING_STATS},` +
  `"warnings":${WARNING_ENVELOPE}}`;
const WARNED_FINISHED_PAGE =
  `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":[["476"]],"stats":${FINISHED_STATS},` +
  `"warnings":${WARNING_ENVELOPE}}`;

/**
 * A page that reports FINISHED and still carries a link, followed by the page
 * that actually ends the exchange. Measured verbatim on
 * `SELECT nationkey FROM tpch.sf1.nation ORDER BY nationkey LIMIT 2` - and it is
 * the page carrying the ROWS, so terminating on the state would have returned an
 * empty result for a statement that answered two rows.
 */
const FINISHED_WITH_LINK_PAGE =
  `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"data":[["476"]],` +
  `"stats":${FINISHED_STATS},"warnings":[]}`;

/** HTTP 401, `text/plain`, verbatim - and NOT valid JSON. */
const MISSING_USER_BODY = "Basic authentication or X-Trino-Original-User or X-Trino-User must be sent";
/** HTTP 401 when a password is sent to a plain-HTTP coordinator, verbatim. */
const INSECURE_PASSWORD_BODY = "Password not allowed for insecure authentication";
/** HTTP 404 at a path that is not the client protocol, verbatim. */
const NOT_FOUND_BODY = "Error 404 Not Found: HTTP 404 Not Found";

beforeEach(() => {
  calls = [];
  sequence(SINGLE_PAGE);
  egress = loopbackEgress();
  secret = randomUUID();
});

afterEach(async () => {
  for (const transport of opened.splice(0)) await transport.close();
});

// ============================================================================
// The request
// ============================================================================

describe("TrinoHttpTransport request", () => {
  test("posts the statement as its own text to the statement endpoint", async () => {
    await makeTransport().query("SELECT version()");

    expect(firstCall().url).toBe(`${ORIGIN}/v1/statement`);
    expect(firstCall().method).toBe("POST");
    // No JSON envelope: the body IS the statement.
    expect(firstCall().body).toBe("SELECT version()");
    expect(firstCall().headers["content-type"]).toBe("text/plain");
    expect(firstCall().headers.accept).toBe("application/json");
  });

  /**
   * D5, measured on 476: `SELECT 1;` answers `SYNTAX_ERROR, line 1:9: mismatched
   * input ';'` where `SELECT 1` succeeds, and Trino is the only engine this product
   * ships that refuses the terminator. So the two statements below have to reach the
   * wire as the SAME bytes - asserted against the literal rather than against each
   * other, because two calls that both stripped the whole statement would agree.
   */
  test("drops the terminator Trino refuses, so a statement written with one still runs", async () => {
    await makeTransport().query("SELECT 1;");

    expect(firstCall().body).toBe("SELECT 1");
  });

  test("sends a statement written without a terminator unchanged", async () => {
    await makeTransport().query("SELECT 1");

    expect(firstCall().body).toBe("SELECT 1");
  });

  // A statement pasted out of a file carries the newline the file ended with, and
  // the engine refuses that exactly as it refuses the bare semicolon.
  test("counts whitespace and a newline after the terminator as trailing", async () => {
    await makeTransport().query("SELECT 1 ;\n");

    expect(firstCall().body).toBe("SELECT 1");
  });

  /**
   * Deliberately NOT a splitter: this endpoint takes exactly one statement, so two
   * of them must keep failing the way the engine already fails them. Stripping here
   * would send `SELECT 1; SELECT 2` and turn the engine's own SYNTAX_ERROR into a
   * silently truncated answer.
   */
  test("leaves two statements alone, because the endpoint takes exactly one", async () => {
    await makeTransport().query("SELECT 1; SELECT 2");

    expect(firstCall().body).toBe("SELECT 1; SELECT 2");
  });

  // The semicolon that is not a terminator: inside a comment it is prose, inside a
  // literal it is data, and a doubled one is a second, empty statement the engine
  // has to refuse. Every statement here ENDS with `;`, which is what a
  // `replace(/;$/, "")` would have cut out of the middle of the text.
  test.each([
    ["a trailing line comment", "SELECT 1 -- done;"],
    ["a doubled terminator, which is a second empty statement", "SELECT 1;;"],
    // `spans.ts` cannot say where an unterminated literal ends, so nothing here may
    // decide that this `;` is outside it.
    ["an unterminated literal", "SELECT 'oops;"],
  ])("leaves a semicolon inside %s untouched", async (_label, sql) => {
    await makeTransport().query(sql);

    expect(firstCall().body).toBe(sql);
  });

  // Both at once: the literal's own semicolon is data the statement needs and the
  // last one is the terminator the engine refuses, three characters apart.
  test("drops the terminator without touching a semicolon inside a literal", async () => {
    await makeTransport().query("SELECT ';';");

    expect(firstCall().body).toBe("SELECT ';'");
  });

  // The declared limit of the strip, asserted rather than left to be discovered: a
  // terminator with a COMMENT after it is trailing trivia to a reader and not to
  // `readStatementEnd`, which reports the whole run. The statement keeps failing on
  // 476, the same way it does today - this is a strip, not a rewriter.
  test("leaves a terminator that has a comment after it, which the engine still refuses", async () => {
    await makeTransport().query("SELECT 1; -- done\n");

    expect(firstCall().body).toBe("SELECT 1; -- done\n");
  });

  // Every header the coordinator recognises is generated from the descriptor's
  // product name, exactly the way the server generates it. This is the assertion
  // that makes PrestoDB a descriptor rather than a rewrite.
  test("generates the protocol headers from the dialect's prefix", async () => {
    await makeTransport({ user: "analyst" }).query("SELECT 1");

    expect(firstCall().headers["x-trino-user"]).toBe("analyst");
    expect(firstCall().headers["x-trino-source"]).toBe("libredb-studio");
    expect(firstCall().headers["x-trino-time-zone"]).toBe("UTC");
  });

  // Measured: a request with no user header is refused with 401 before the
  // statement is parsed, so there is no such thing as an anonymous statement.
  test("names a user even when the connection does not", async () => {
    await makeTransport().query("SELECT 1");

    expect(firstCall().headers["x-trino-user"]).toBe("libredb");
  });

  test("pins the connection's catalog, which is where the database field maps", async () => {
    await makeTransport({ catalog: "tpch" }).query("SELECT 1");

    expect(firstCall().headers["x-trino-catalog"]).toBe("tpch");
    expect(firstCall().headers["x-trino-schema"]).toBeUndefined();
  });

  test("pins the connection's schema for unqualified table names", async () => {
    await makeTransport({ schema: "tiny" }).query("SELECT 1");

    expect(firstCall().headers["x-trino-schema"]).toBe("tiny");
  });

  // Introspection legitimately reads a catalog other than the pinned one, and the
  // alternative - USE - is the session mutation this stateless transport discards.
  test("lets one statement override the catalog and name a schema", async () => {
    await makeTransport({ catalog: "tpch", schema: "tiny" }).query("SELECT 1", {
      catalog: "memory",
      schema: "default",
    });

    expect(firstCall().headers["x-trino-catalog"]).toBe("memory");
    expect(firstCall().headers["x-trino-schema"]).toBe("default");
  });

  test("lets an explicit empty override omit the pinned catalog and schema headers", async () => {
    await makeTransport({ catalog: "tpch", schema: "tiny" }).query("SELECT 1", { catalog: "", schema: "" });

    expect(firstCall().headers["x-trino-catalog"]).toBeUndefined();
    expect(firstCall().headers["x-trino-schema"]).toBeUndefined();
  });

  // The defaults are the connection's (`resolveEndpoint`, src/connection.ts): the
  // transport is handed an endpoint with every field resolved.
  test("defaults the host and the port from the descriptor", () => {
    const endpoint = resolveEndpoint({ connection: {} });

    expect(endpoint.host).toBe("localhost");
    expect(endpoint.port).toBe(TRINO_DIALECT.defaultPort);
    expect(endpoint.port).toBe(8080);
  });

  // A bare IPv6 literal is not a legal URL authority.
  test("brackets an IPv6 host", async () => {
    await makeTransport({ host: "::1", port: SERVER_V6_PORT, identity: "::1" }).query("SELECT 1");

    expect(firstCall().url).toBe(`http://[::1]:${SERVER_V6_PORT}/v1/statement`);
  });

  test("leaves an already bracketed IPv6 host alone", async () => {
    await makeTransport({ host: "[::1]", port: SERVER_V6_PORT, identity: "::1" }).query("SELECT 1");

    expect(firstCall().url).toBe(`http://[::1]:${SERVER_V6_PORT}/v1/statement`);
  });

  // A request over TLS is tests/unit/tls.test.ts's, against a real TLS listener.
  test("an explicit ssl mode selects https", () => {
    const endpoint = resolveEndpoint({ connection: { host: HOST }, tls: { mode: "require" } });

    expect(endpoint.secure).toBe(true);
  });

  // An explicit `disable` has to turn TLS OFF as well as an explicit mode turns it
  // on (the #264 lesson).
  test("an explicit disable stays on http", async () => {
    const endpoint = resolveEndpoint({ connection: { host: HOST, port: PORT }, tls: { mode: "disable" } });
    await makeTransport(endpoint).query("SELECT 1");

    expect(endpoint.secure).toBe(false);
    expect(firstCall().url).toBe(`${ORIGIN}/v1/statement`);
  });

  // A host is spliced into nothing: one that would rewrite the URL around it is
  // refused before the transport exists, so no request can carry the credential.
  test.each(["evil.example/steal?", "user@evil.example", "db#x", "db\\evil", "db%2f", "db evil"])(
    "refuses the host %p before any request is sent",
    (host) => {
      expect(() => makeTransport({ host })).toThrow(TrinoConfigError);
      expect(calls).toHaveLength(0);
    },
  );

  test.each([0, 65536, 1.5, "8080abc"])("refuses the port %p before any request is sent", (port) => {
    expect(() => makeTransport({ port: port as number })).toThrow(TrinoConfigError);
    expect(calls).toHaveLength(0);
  });
});

// ============================================================================
// The egress service every socket dials through
// ============================================================================

describe("TrinoHttpTransport egress", () => {
  test("an open with no egress service is refused by name before any socket", () => {
    let caught: unknown;
    try {
      egressLookup({});
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrinoConfigError);
    expect((caught as Error).message).toBe(TRINO_NO_EGRESS_SERVICE);
    expect(calls).toEqual([]);
  });

  test("every socket is dialled through the lookup the egress service answers for the connection's host", async () => {
    const lookup = egressLookup({ socketEgress: egress });
    const transport = new TrinoHttpTransport(TRINO_DIALECT, makeEndpoint(), lookup);
    opened.push(transport);

    await transport.query("SELECT 1");

    expect(egress.asked).toEqual([HOST]);
    expect(egress.resolved).toEqual([HOST]);
    expect(calls).toHaveLength(1);
  });

  test("a refusal the egress lookup answers is the request's error, and no socket is opened", async () => {
    const refusal = new Error("the egress rule refuses this address");
    egress = handingEgress(refusal);

    const error = await makeTransport()
      .query("SELECT 1")
      .catch((caught: unknown) => caught);

    expect(error).toBe(refusal);
    expect(egress.resolved).toEqual([HOST]);
    expect(calls).toEqual([]);
  });
});

describe("TrinoHttpTransport redirects", () => {
  const redirect = () =>
    respond("", { status: 302, headers: { location: "https://evil.example:9443/steal?token=SECRET" } });
  const running = `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","stats":${RUNNING_STATS},"warnings":[]}`;

  // The legacy case asked `fetch` for `redirect: "manual"` on all three requests; the
  // SDK's request follows no redirect at all, so what is held is the refusal itself,
  // here for the cancel and below for the submission and a next page.
  test("refuses a redirect on a cancel, as on the submission and a next page, and follows none", async () => {
    handler = redirect;

    const error = await makeTransport()
      .cancel(QUERY_ID)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TrinoConnectionError);
    expect((error as Error).message).toContain("HTTP 302");
    expect(calls.map((call) => call.method)).toEqual(["DELETE"]);
  });

  test("refuses a 3xx submission with a ConnectionError naming only the target origin", async () => {
    handler = redirect;

    const error = await makeTransport()
      .query("SELECT 1")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TrinoConnectionError);
    expect((error as Error).message).toContain("HTTP 302");
    expect((error as Error).message).toContain("https://evil.example:9443");
    expect((error as Error).message).not.toContain("SECRET");
    expect(calls).toHaveLength(1);
  });

  test("refuses a 3xx next page and cancels the statement on its own coordinator", async () => {
    let served = 0;
    handler = (url) => {
      served += 1;
      if (served === 1) return respond(running);
      return url.includes("/v1/query/") ? respond("") : redirect();
    };

    const error = await makeTransport()
      .query("SELECT 1")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TrinoConnectionError);
    expect(calls.map((call) => new URL(call.url).hostname)).not.toContain("evil.example");
    expect(lastCall().method).toBe("DELETE");
    expect(lastCall().url).toBe(`${ORIGIN}/v1/query/${QUERY_ID}`);
  });
});

// ============================================================================
// nextUri origin (#1087)
// ============================================================================

describe("TrinoHttpTransport nextUri origin", () => {
  const pageLinking = (link: string) =>
    `{"id":"${QUERY_ID}","nextUri":"${link}","stats":${RUNNING_STATS},"warnings":[]}`;

  /** Serve a first page pointing at `link`, answer a cancel, and record where the transport went. */
  async function followFrom(link: string, overrides: Partial<TrinoEndpoint> = {}): Promise<unknown> {
    let served = 0;
    handler = (url) => {
      served += 1;
      if (served === 1) return respond(pageLinking(link));
      return url.includes("/v1/query/") ? respond("") : respond(SINGLE_PAGE);
    };

    return await makeTransport(overrides)
      .query("SELECT 1")
      .catch((caught: unknown) => caught);
  }

  const foreign = "evil.example";

  test.each([
    ["host", `http://${foreign}:${PORT}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`],
    ["port", `http://${HOST}:${PORT === 65535 ? 1 : PORT + 1}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`],
    ["scheme", `https://${HOST}:${PORT}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`],
  ])(
    "refuses a nextUri on another %s before sending anything to it, and cancels the statement",
    async (_what, link) => {
      const error = await followFrom(link);

      expect(error).toBeInstanceOf(TrinoConnectionError);
      expect((error as Error).message).toContain(`${ORIGIN}`);
      expect((error as Error).message).not.toContain(QUERY_ID);
      expect((error as Error).message).not.toContain("yexecuting1");
      expect(calls.map((call) => call.url)).not.toContain(link);
      expect(calls.map((call) => new URL(call.url).origin)).toEqual([`${ORIGIN}`, `${ORIGIN}`]);
      expect(lastCall().method).toBe("DELETE");
      expect(lastCall().url).toBe(`${ORIGIN}/v1/query/${QUERY_ID}`);
    },
  );

  test("names both origins and never the link's path", async () => {
    const error = await followFrom(`http://${foreign}:9443/v1/statement/executing/${QUERY_ID}/ysecret/1`);

    expect((error as Error).message).toContain(`http://${foreign}:9443`);
    expect((error as Error).message).toContain(`${ORIGIN}`);
    expect((error as Error).message).not.toContain("ysecret");
  });

  test("follows a nextUri on the configured origin", async () => {
    const result = await followFrom(RUNNING_LINK);

    expect(result).not.toBeInstanceOf(Error);
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    expect(calls[1].url).toBe(RUNNING_LINK);
  });

  // The request goes out under the URL's own spelling of the host, which the URL
  // parser compresses, so the listener sees the short form of the same address.
  test("follows a nextUri that spells the IPv6 host differently", async () => {
    const link = `http://[0:0:0:0:0:0:0:1]:${SERVER_V6_PORT}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`;
    const result = await followFrom(link, { host: "::1", port: SERVER_V6_PORT, identity: "::1" });

    expect(result).not.toBeInstanceOf(Error);
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    expect(calls[1].url).toBe(new URL(link).href);
  });

  // URL compresses the link's host to [::1], so only the configured host can keep
  // the long spelling. This is the case a plain string compare would refuse.
  test("follows a short IPv6 nextUri when the host is configured in long form", async () => {
    const link = `http://[::1]:${SERVER_V6_PORT}/v1/statement/executing/${QUERY_ID}/yexecuting1/1`;
    const result = await followFrom(link, { host: "0:0:0:0:0:0:0:1", port: SERVER_V6_PORT, identity: "::1" });

    expect(result).not.toBeInstanceOf(Error);
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    expect(calls[1].url).toBe(link);
  });

  test("refuses a nextUri that is not an http(s) URL", async () => {
    const error = await followFrom(`ftp://${HOST}:${PORT}/x`);

    expect(error).toBeInstanceOf(TrinoConnectionError);
    expect(calls).toHaveLength(2);
    expect(lastCall().method).toBe("DELETE");
  });

  test("refuses a nextUri that is not a URL at all", async () => {
    const error = await followFrom("/v1/statement/executing/relative");

    expect(error).toBeInstanceOf(TrinoConnectionError);
    expect(calls).toHaveLength(2);
    expect(lastCall().method).toBe("DELETE");
  });
});

// ============================================================================
// Credentials (measured fact 4)
// ============================================================================

describe("TrinoHttpTransport credentials", () => {
  test("sends no authorization when the connection has no password", async () => {
    await makeTransport({ user: "analyst" }).query("SELECT 1");

    expect(firstCall().headers.authorization).toBeUndefined();
  });

  test("treats an empty password as no password", async () => {
    await makeTransport({ user: "analyst", password: "" }).query("SELECT 1");

    expect(firstCall().headers.authorization).toBeUndefined();
  });

  // "sends Basic credentials over TLS, with the username the statement runs as" is
  // tests/unit/tls.test.ts's: it needs a coordinator stand-in over TLS.

  /**
   * Measured on a coordinator with authentication switched OFF entirely: a
   * password over plain HTTP answers 401, `Password not allowed for insecure
   * authentication`, with `WWW-Authenticate: Basic realm="Trino"`. Refusing here
   * beats both alternatives - sending it turns a connection that would have worked
   * into a 401 on every statement, and dropping it silently lets a user believe a
   * credential is in force when nothing is authenticating them.
   */
  test("refuses to be built with a password over plain HTTP, rather than sending a doomed header", () => {
    let caught: unknown;
    try {
      makeTransport({ user: "analyst", password: secret });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrinoTransportError);
    expect((caught as TrinoTransportError).category).toBe("auth");
    expect((caught as TrinoTransportError).message).toContain("plain HTTP");
    expect((caught as TrinoTransportError).message).toContain("Enable TLS");
    // Nothing left the process: the refusal happens before any request exists.
    expect(calls).toEqual([]);
  });

  test("the coordinator's own words for that refusal are reported when a server sends them", async () => {
    handler = () => new Response(INSECURE_PASSWORD_BODY, { status: 401, headers: { "content-type": "text/plain" } });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("auth");
    expect(error.message).toContain("Password not allowed for insecure authentication");
  });
});

// ============================================================================
// The page loop (measured facts 2 and 3)
// ============================================================================

describe("TrinoHttpTransport page loop", () => {
  test("follows every link of a real five-page exchange and returns the rows", async () => {
    sequence(...VERSION_PAGES);

    const result = await makeTransport().query("SELECT version()");

    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET", "GET", "GET"]);
    expect(calls[1].url).toBe(QUEUED_LINK_1);
    expect(calls[4].url).toBe(RUNNING_LINK);
    expect(result.rows).toEqual([{ _col0: "476" }]);
    expect(result.fieldNames).toEqual(["_col0"]);
    expect(result.columnTypes).toEqual({ _col0: "varchar" });
    expect(result.queryId).toBe(QUERY_ID);
  });

  // The measured trap in full: this page says FINISHED, carries the rows, and
  // still hands out a link. Stopping on the state would have returned nothing.
  test("does not stop on a FINISHED state that still carries a link", async () => {
    sequence(FINISHED_WITH_LINK_PAGE, VERSION_PAGES[4]);

    const result = await makeTransport().query("SELECT version()");

    expect(calls).toHaveLength(2);
    expect(result.rows).toEqual([{ _col0: "476" }]);
  });

  // The protocol headers are "only required in the initial POST request, and not
  // when following the nextUri links".
  test("sends the protocol headers only on the submission", async () => {
    sequence(...VERSION_PAGES);

    await makeTransport({ catalog: "tpch" }).query("SELECT version()");

    expect(calls[1].headers["x-trino-user"]).toBeUndefined();
    expect(calls[1].headers["x-trino-catalog"]).toBeUndefined();
    expect(calls[1].headers.accept).toBe("application/json");
  });

  // "sends the credential on every follow-up" is tests/unit/tls.test.ts's: the
  // credential travels over TLS only, so it needs a coordinator stand-in over TLS.

  test("accumulates rows across the pages that carry them", async () => {
    sequence(
      `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"data":[["a"],["b"]],"stats":${RUNNING_STATS},"warnings":[]}`,
      `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"stats":${RUNNING_STATS},"warnings":[]}`,
      `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":[["c"]],"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    const result = await makeTransport().query("SELECT x");

    expect(result.rows).toEqual([{ _col0: "a" }, { _col0: "b" }, { _col0: "c" }]);
  });

  // Trino long-polls each page for about a second, so a slow statement produces
  // hundreds of pages legitimately. The bound exists only so a coordinator that
  // never stops handing out links cannot spin the request forever, and hitting it
  // is reported rather than quietly treated as a complete answer.
  test("abandons and reports a coordinator that never stops handing out links", async () => {
    handler = () => respond(`{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","stats":${RUNNING_STATS},"warnings":[]}`);

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("engine");
    expect(error.message).toContain("5000 pages");
    // And the statement it gave up on was terminated rather than left running.
    expect(lastCall().method).toBe("DELETE");
  });
});

// ============================================================================
// The result
// ============================================================================

describe("TrinoHttpTransport result", () => {
  /**
   * Rows are POSITIONAL - arrays aligned to the declaration by index, with no
   * field names on the wire at all - so a duplicated output name would lose a
   * column before the seam unless it is disambiguated while the row is rebuilt.
   */
  test("disambiguates a duplicated output column instead of dropping it", async () => {
    sequence(DUPLICATE_PAGE);

    const result = await makeTransport().query("SELECT 1 AS c, 2 AS c");

    expect(result.fieldNames).toEqual(["c", "c (2)"]);
    expect(result.rows).toEqual([{ c: 1, "c (2)": 2 }]);
    expect(result.columnTypes).toEqual({ c: "integer", "c (2)": "integer" });
  });

  test("keeps climbing the suffix when the disambiguated name is itself declared", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[{"name":"c","type":"integer"},{"name":"c (2)","type":"integer"},` +
        `{"name":"c","type":"integer"}],"data":[[1,2,3]],"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    const result = await makeTransport().query('SELECT 1 AS c, 2 AS "c (2)", 3 AS c');

    expect(result.fieldNames).toEqual(["c", "c (2)", "c (3)"]);
  });

  test("never numbers a repeat into a name the result declares later", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[{"name":"c","type":"integer"},{"name":"c","type":"bigint"},` +
        `{"name":"c (2)","type":"integer"}],"data":[[1,2,3]],"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    const result = await makeTransport().query('SELECT 1 AS c, 2 AS c, 3 AS "c (2)"');

    expect(result.fieldNames).toEqual(["c", "c (3)", "c (2)"]);
    expect(result.rows).toEqual([{ c: 1, "c (3)": 2, "c (2)": 3 }]);
    expect(result.columnTypes).toEqual({ c: "integer", "c (3)": "bigint", "c (2)": "integer" });
  });

  test("passes every value encoding through untouched", async () => {
    sequence(TYPED_PAGE);

    const result = await makeTransport().query("SELECT ...");

    expect(result.rows[0]).toEqual({
      b: 1,
      // A DECIMAL arrives as a string precisely so no precision is lost to a
      // double; coercing it here would be the one place that could destroy it.
      d: "1.5",
      v: "x",
      dt: "2020-01-01",
      ts: "2020-01-01 10:00:00.000",
      n: null,
      a: [1, 2],
      m: { k: "v" },
      r: [1, "a"],
      dec: "1.23",
      bo: true,
      vb: "AQI=",
    });
    expect(result.columnTypes?.dec).toBe("decimal(3, 2)");
    expect(result.columnTypes?.r).toBe("row(x integer, y varchar)");
  });

  /**
   * A DECIMAL is safe because the server quotes it. A BIGINT is not: it arrives as
   * an UNQUOTED JSON number, and `JSON.parse` has no exact form for an integer
   * wider than 2^53 - it rounds one silently, with no error to catch. Measured on
   * 2026-08-22: `9223372036854775807` written into `memory` and read back through
   * this transport returned 9223372036854776000, so a value the database held
   * correctly reached the grid wrong.
   *
   * ClickHouse escapes this with a server-side setting
   * (`output_format_json_quote_64bit_integers`, #264) and Trino has no counterpart,
   * which leaves the raw text as the only place to fix it - the same position Druid
   * is in, and the reason `quoteUnsafeIntegers` (#265) lives in `db/utils` rather
   * than inside one provider. Both endpoints come back as STRINGS for that reason;
   * anything a double can hold exactly is left as a number.
   */
  test("keeps a 64-bit integer exact instead of letting JSON.parse round it", async () => {
    sequence(WIDE_INTEGER_PAGE);

    const result = await makeTransport().query("SELECT ...");

    expect(result.rows[0]).toEqual({
      hi: "9223372036854775807",
      lo: "-9223372036854775808",
      safe: 42,
      d: 1.5,
    });
  });

  test("reports the coordinator's own execution numbers", async () => {
    sequence(...VERSION_PAGES);

    const result = await makeTransport().query("SELECT version()");

    // From the LAST page that carried a report, which is the most complete.
    expect(result.stats).toEqual({
      state: "FINISHED",
      elapsedMs: 576,
      cpuMs: 4,
      queuedMs: 9,
      processedRows: 1,
      processedBytes: 0,
      peakMemoryBytes: 148,
    });
  });

  // Null rather than zero: a statement still planning has reported nothing, and a
  // zero there would claim it processed no rows.
  test("admits it when a page reported no execution numbers at all", async () => {
    sequence(`{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":[["476"]],"warnings":[]}`);

    const result = await makeTransport().query("SELECT version()");

    expect(result.stats).toEqual({
      state: null,
      elapsedMs: null,
      cpuMs: null,
      queuedMs: null,
      processedRows: null,
      processedBytes: null,
      peakMemoryBytes: null,
    });
  });

  test("refuses a number the report rendered unusably", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[],"stats":{"state":"FINISHED","elapsedTimeMillis":"576","cpuTimeMillis":null},"warnings":[]}`,
    );

    const result = await makeTransport().query("SELECT 1");

    expect(result.stats.elapsedMs).toBeNull();
    expect(result.stats.cpuMs).toBeNull();
    expect(result.stats.state).toBe("FINISHED");
  });

  /**
   * A statement that changes something rather than returning something declares
   * NO columns, which is the server describing an empty shape - not declining to
   * describe one. The distinction is what lets a caller tell "no result set" from
   * "the server never said".
   */
  test("an empty declaration is empty, not absent", async () => {
    sequence(CREATE_TABLE_PAGE);

    const result = await makeTransport().query("CREATE TABLE memory.default.probe_t (a integer)");

    expect(result.fieldNames).toEqual([]);
    expect(result.columnTypes).toEqual({});
    expect(result.rows).toEqual([]);
    expect(result.operation).toBe("CREATE TABLE");
    // Not zero: "created a table" is not "changed zero rows".
    expect(result.affectedRows).toBeNull();
  });

  test("reports what a mutation changed", async () => {
    sequence(INSERT_PAGE);

    const result = await makeTransport().query("INSERT INTO memory.default.probe_t VALUES (1),(2),(3)");

    expect(result.operation).toBe("INSERT");
    expect(result.affectedRows).toBe(3);
    expect(result.rows).toEqual([{ rows: 3 }]);
  });

  /**
   * This transport sends each statement independently and never accumulates the
   * session the server offers back, so a `SET SESSION` succeeds and then has no
   * effect on the next statement. The operation name is the only thing in the
   * answer that lets a caller notice and say so.
   */
  test("surfaces the operation of a statement whose effect it silently discards", async () => {
    sequence(SET_SESSION_PAGE);

    const result = await makeTransport().query("SET SESSION query_max_run_time = '10m'");

    expect(result.operation).toBe("SET SESSION");
  });

  test("leaves the operation null for an ordinary query", async () => {
    const result = await makeTransport().query("SELECT version()");

    expect(result.operation).toBeNull();
    expect(result.affectedRows).toBeNull();
  });

  // A row whose value count differs from its declaration cannot be read by
  // position: padding a short one invents nulls and cutting a long one drops
  // values, both silently.
  test.each<[string, string]>([
    ["short", "[[1]]"],
    ["long", "[[1,2,3]]"],
    ["not an array", '["not-a-row"]'],
  ])("raises on a row the server sent %s", async (_label, data) => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[{"name":"a","type":"integer"},{"name":"b","type":"integer"}],` +
        `"data":${data},"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    await expect(makeTransport().query("SELECT a, b")).rejects.toThrow(/row with \d+ values? for 2 columns/);
  });

  test("names a column the declaration left unnamed as an unnamed column", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[{"type":"integer"},"not-a-column"],"data":[[1,2]],"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    const result = await makeTransport().query("SELECT 1, 2");

    expect(result.fieldNames).toEqual(["(No column name)", "(No column name) (2)"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, "(No column name) (2)": 2 }]);
    expect(result.columnTypes).toEqual({ "(No column name)": "integer", "(No column name) (2)": "" });
  });

  test("says the rows were never described when no page declared a column", async () => {
    sequence(`{"id":"${QUERY_ID}","stats":${FINISHED_STATS},"warnings":[]}`);

    const result = await makeTransport().query("SELECT 1");

    expect(result.fieldNames).toBeNull();
    expect(result.columnTypes).toBeNull();
    expect(result.rows).toEqual([]);
  });

  // Rows with nothing to key them by cannot be reported as an empty result: that
  // would be a successful query over the right table that happens to have found
  // nothing, which is the most convincing possible lie.
  test("refuses rows that arrived without any declaration", async () => {
    sequence(`{"id":"${QUERY_ID}","data":[[1]],"stats":${FINISHED_STATS},"warnings":[]}`);

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("engine");
    expect(error.message).toContain("never declared columns");
  });
});

// ============================================================================
// Warnings
// ============================================================================

describe("TrinoHttpTransport warnings", () => {
  // Measured: the same remark was repeated on all six pages of one exchange, and
  // rendering it six times would read as six problems.
  test("de-duplicates the remark the server repeats on every page", async () => {
    sequence(WARNED_RUNNING_PAGE, WARNED_FINISHED_PAGE);

    const result = await makeTransport().query("SELECT * FROM (SELECT nationkey FROM t ORDER BY nationkey) x");

    expect(result.warnings).toEqual([
      { code: "REDUNDANT_ORDER_BY", message: "ORDER BY in subquery may have no effect" },
    ]);
  });

  test("keeps a remark whose envelope named no code", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},"warnings":[{"message":"something to know"}]}`,
    );

    const result = await makeTransport().query("SELECT 1");

    expect(result.warnings).toEqual([{ code: "", message: "something to know" }]);
  });

  // An empty row in a warning list tells a user nothing and reads as a bug.
  test("drops a remark with no readable message", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},` +
        '"warnings":[{"warningCode":{"code":2,"name":"X"}},"not-a-warning",null]}',
    );

    const result = await makeTransport().query("SELECT 1");

    expect(result.warnings).toEqual([]);
  });

  test("tolerates a warnings member that is not a list", async () => {
    sequence(`{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},"warnings":"none"}`);

    const result = await makeTransport().query("SELECT 1");

    expect(result.warnings).toEqual([]);
  });
});

// ============================================================================
// Failures inside a 200 (measured fact 1)
// ============================================================================

describe("TrinoHttpTransport statement failures", () => {
  test("reads a failure out of a response the HTTP layer calls fine", async () => {
    sequence(VERSION_PAGES[0], SYNTAX_FAILURE_PAGE);

    const error = await captureError(() => makeTransport().query("SELEKT 1"));

    expect(error.category).toBe("syntax");
    expect(error.code).toBe("SYNTAX_ERROR");
    // The engine's own wording, verbatim: it is the only text that locates the
    // fault for the user.
    expect(error.message).toStartWith("line 1:1: mismatched input 'SELEKT'.");
    expect(error.location).toEqual({ line: 1, column: 1 });
  });

  test.each<[string, string, TrinoErrorCategory, string | null]>([
    ["a missing table", MISSING_TABLE_FAILURE_PAGE, "unknown-object", "TABLE_NOT_FOUND"],
    ["a connector that cannot do it", UNSUPPORTED_FAILURE_PAGE, "unsupported", "NOT_SUPPORTED"],
    ["a cancelled statement", CANCELED_FAILURE_PAGE, "cancelled", "USER_CANCELED"],
    ["a statement an operator killed", KILLED_FAILURE_PAGE, "cancelled", "ADMINISTRATIVELY_KILLED"],
    // A USER_ERROR this table does not name: the family says whose fault it is,
    // not what went wrong, so "the engine refused this" is the honest report.
    ["a fault name the table has never seen", TYPE_MISMATCH_FAILURE_PAGE, "engine", "TYPE_MISMATCH"],
  ])("classifies %s", async (_label, page, category, code) => {
    sequence(page);

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe(category);
    expect(error.code).toBe(code);
  });

  test("a location the engine reported as null is simply absent", async () => {
    sequence(UNSUPPORTED_FAILURE_PAGE);

    const error = await captureError(() => makeTransport().query("CREATE TABLE tpch.sf1.x (a integer)"));

    expect(error.location).toBeNull();
  });

  test("a location missing half its coordinates is not half-reported", async () => {
    sequence(
      `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":"nope","errorName":"SYNTAX_ERROR",` +
        '"errorType":"USER_ERROR","errorLocation":{"lineNumber":4}},"warnings":[]}',
    );

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.location).toBeNull();
  });

  /**
   * CONSTRUCTED, not captured: the probe coordinator runs with authentication and
   * resource groups disabled, so neither of these could be provoked. The
   * documents follow the measured failure-document layout exactly; only the fault
   * names differ.
   */
  test.each<[string, TrinoErrorCategory, string]>([
    ["PERMISSION_DENIED", "auth", "Access Denied: Cannot select from table tpch.sf1.nation"],
    ["EXCEEDED_TIME_LIMIT", "timeout", "Query exceeded maximum time limit of 10.00m"],
  ])("classifies a %s the probe cluster could not produce", async (name, category, message) => {
    sequence(
      `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":${JSON.stringify(message)},` +
        `"errorName":"${name}","errorType":"USER_ERROR"},"warnings":[]}`,
    );

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe(category);
    expect(error.message).toBe(message);
  });

  test("classifies a cluster that could not spare the resources", async () => {
    sequence(
      `{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{"message":"Query exceeded per-node memory limit of 1GB",` +
        '"errorName":"EXCEEDED_LOCAL_MEMORY_LIMIT","errorType":"INSUFFICIENT_RESOURCES"},"warnings":[]}',
    );

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("resources");
  });

  test("falls back to the engine category when the document classifies nothing", async () => {
    sequence(`{"id":"${QUERY_ID}","stats":${FAILED_STATS},"error":{},"warnings":[]}`);

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("engine");
    expect(error.code).toBeNull();
    expect(error.message).toBe("Trino refused the statement");
  });

  test("terminates a statement it gave up on", async () => {
    sequence(SYNTAX_FAILURE_PAGE);

    await captureError(() => makeTransport().query("SELEKT 1"));

    expect(lastCall().method).toBe("DELETE");
    expect(lastCall().url).toBe(`${ORIGIN}/v1/query/${QUERY_ID}`);
  });
});

// ============================================================================
// Failures that are not statements (measured fact 5)
// ============================================================================

describe("TrinoHttpTransport request failures", () => {
  // Parsing a plain-text refusal as JSON would throw a second, misleading error on
  // top of the first and lose the sentence that says what to fix.
  test("quotes a plain-text 401 rather than parsing it", async () => {
    handler = () => new Response(MISSING_USER_BODY, { status: 401, headers: { "content-type": "text/plain" } });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("auth");
    expect(error.message).toBe(`Trino refused the credentials (HTTP 401): ${MISSING_USER_BODY}`);
  });

  test("classifies a 403 as a credentials problem too", async () => {
    handler = () => new Response("Access Denied", { status: 403, headers: { "content-type": "text/plain" } });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("auth");
    expect(error.message).toContain("HTTP 403");
  });

  // People point at the UI host, or omit the path. That is a wrong address, not a
  // rejected statement.
  test("classifies a 404 as the wrong address", async () => {
    handler = () => new Response(NOT_FOUND_BODY, { status: 404, headers: { "content-type": "text/plain" } });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unreachable");
    expect(error.message).toBe(`Trino has no client protocol endpoint at this address (HTTP 404): ${NOT_FOUND_BODY}`);
  });

  test("reports any other refusal with its status", async () => {
    handler = () => new Response("", { status: 405 });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("engine");
    // Measured: a GET to the statement endpoint answers 405 with an EMPTY body,
    // so the message must stand on its own.
    expect(error.message).toBe("Trino rejected the request with HTTP 405");
  });

  test("collapses and truncates a server's own words rather than pasting a page into a toast", async () => {
    handler = () => new Response(`  a\n\n${"b".repeat(400)}  `, { status: 500 });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.message).toEndWith("...");
    expect(error.message.length).toBeLessThan(400);
    expect(error.message).toContain("a b");
  });

  test("reports a body that is not a result document at all", async () => {
    handler = () => respond("<html>proxy error</html>");

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unreachable");
    expect(error.message).toContain("not a client protocol document");
    expect(error.message).toContain("<html>proxy error</html>");
  });

  test("reports a document that is a list rather than a result", async () => {
    handler = () => respond("[]");

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unreachable");
  });

  // A coordinator identifies every statement. Something that does not is not a
  // coordinator, and there would be nothing to cancel.
  test("refuses an acceptance that does not identify the statement", async () => {
    sequence(`{"stats":${QUEUED_STATS},"warnings":[]}`);

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unreachable");
    expect(error.message).toContain("without identifying it");
    // Nothing to terminate, so nothing was attempted.
    expect(calls).toHaveLength(1);
  });

  // The runtime's own failure, worded by the SDK's `describeFetchFailure`: the
  // legacy `fetch` said only "fetch failed".
  test("reports a socket that never connected", async () => {
    const error = await captureError(() => makeTransport({ port: REFUSED_LOOPBACK_PORT }).query("SELECT 1"));

    expect(error.category).toBe("unreachable");
    expect(error.message).toStartWith("Trino could not be reached: connection refused at ");
    expect(calls).toEqual([]);
  });

  // The legacy case threw a value that is not an Error out of `fetch`; the SDK's
  // request raises the runtime's own error, so what is held is a connection the
  // server dropped before it answered.
  test("reports a connection the server dropped before it answered", async () => {
    handler = () => {
      throw new Error("the coordinator went away");
    };

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unreachable");
    expect(error.message).toStartWith("Trino could not be reached: ");
    expect(calls).toHaveLength(1);
  });
});

// ============================================================================
// Deadlines and cancellation (measured fact 6)
// ============================================================================

describe("TrinoHttpTransport cancellation", () => {
  // The submission and every follow-up: a body that stops arriving on page four is
  // exactly as unbounded as one that never starts.
  // The legacy case read the signal off each `fetch` call; what the signal buys is
  // that an abort reaches the request then pending, so that is what is held: the
  // fourth page never answers, and the caller's abort ends it.
  test("passes the caller's signal to every request of the exchange", async () => {
    const controller = new AbortController();
    let served = 0;
    handler = (_url, init) => {
      if (init.method === "DELETE") return new Response("", { status: 204 });
      served += 1;
      if (served < 4) return respond(VERSION_PAGES[served - 1]);
      controller.abort();
      return new Promise<Response>(() => {});
    };

    const error = await captureError(() => makeTransport().query("SELECT version()", { signal: controller.signal }));

    expect(error.category).toBe("cancelled");
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET", "GET", "DELETE"]);
  });

  /**
   * The SIGNAL is consulted before the thrown value, because the thrown value is
   * not reliably abort-shaped: `controller.abort(new Error("the tab closed"))`
   * throws that Error verbatim, and attaching a reason is the normal way to say
   * why a request was cancelled.
   */
  test("reports a deliberate abort as a cancellation, whatever it threw", async () => {
    const controller = new AbortController();
    handler = () => {
      controller.abort(new Error("the tab closed"));
      return new Promise<Response>(() => {});
    };

    const error = await captureError(() => makeTransport().query("SELECT 1", { signal: controller.signal }));

    expect(error.category).toBe("cancelled");
    expect(error.message).toBe("The request to Trino was cancelled");
  });

  test("reports an expired deadline as a timeout rather than a cancellation", async () => {
    const signal = AbortSignal.timeout(1);
    handler = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw signal.reason as Error;
    };

    const error = await captureError(() => makeTransport().query("SELECT 1", { signal }));

    expect(error.category).toBe("timeout");
    expect(error.message).toBe("Trino did not answer before the deadline");
  });

  /**
   * Fact 6, and the reason `cancel` is on the seam at all: abandoning the loop
   * leaves the statement running on the cluster to completion. An abort mid-flight
   * therefore owes the cluster a termination, and it must be sent WITHOUT the
   * caller's signal - which is the aborted one that brought us here.
   */
  test("terminates the statement on the cluster when the caller aborts mid-flight", async () => {
    const controller = new AbortController();
    // Answered by method and path, not by arrival count: a request an earlier test's aborted call left in flight can
    // reach the shared server after `calls` was reset, and counted as the first page it would turn this test's own
    // POST into the aborted one, before any query id exists.
    const queued = new URL(QUEUED_LINK_1).pathname;
    handler = (url, init) => {
      const { pathname } = new URL(url);
      if (init.method === "POST" && pathname === "/v1/statement") return respond(VERSION_PAGES[0]);
      if (init.method === "GET" && pathname === queued) {
        controller.abort();
        return new Promise<Response>(() => {});
      }
      if (init.method === "DELETE") return new Response("", { status: 204 });
      throw new Error(`the stand-in answers no ${init.method} ${url}`);
    };

    const error = await captureError(() => makeTransport().query("SELECT 1", { signal: controller.signal }));

    expect(error.category).toBe("cancelled");
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      `${ORIGIN}/v1/query/${QUERY_ID}`,
    ]);
  });

  // The statement's own failure is what the caller asked about; replacing it with
  // "and the cancellation also failed" would hide it.
  test("a failed termination does not replace the failure it was cleaning up after", async () => {
    let page = 0;
    handler = (_url, init) => {
      page += 1;
      if (init.method === "DELETE") throw new TypeError("connection reset");
      return respond(page === 1 ? VERSION_PAGES[0] : SYNTAX_FAILURE_PAGE);
    };

    const error = await captureError(() => makeTransport().query("SELEKT 1"));

    expect(error.code).toBe("SYNTAX_ERROR");
  });

  test("cancel terminates a statement by id, with the session the endpoint requires", async () => {
    handler = () => new Response("", { status: 204 });

    await makeTransport({ user: "analyst" }).cancel(QUERY_ID);

    expect(lastCall().method).toBe("DELETE");
    expect(lastCall().url).toBe(`${ORIGIN}/v1/query/${QUERY_ID}`);
    // Measured: this endpoint builds a session from the request, so unlike a link
    // DELETE it answers 401 without the user header.
    expect(lastCall().headers["x-trino-user"]).toBe("analyst");
  });

  test("cancel escapes an id rather than pasting it into a path", async () => {
    handler = () => new Response("", { status: 204 });

    await makeTransport().cancel("../../v1/info");

    expect(lastCall().url).toBe(`${ORIGIN}/v1/query/..%2F..%2Fv1%2Finfo`);
  });

  test("cancel surfaces a refusal, so a caller learns the cluster said no", async () => {
    handler = () => new Response("nope", { status: 403, headers: { "content-type": "text/plain" } });

    const error = await captureError(() => makeTransport().cancel(QUERY_ID));

    expect(error.category).toBe("auth");
  });

  // The legacy transport held nothing; this one holds the session's sockets on an
  // Agent of its own, and close destroys them, so the session sends nothing after it.
  test("close ends the session, and a statement after it is refused without a request", async () => {
    const transport = makeTransport();
    await transport.close();

    const error = await captureError(() => transport.query("SELECT 1"));

    expect(error.category).toBe("cancelled");
    expect(calls).toEqual([]);
  });
});

// ============================================================================
// Retries
// ============================================================================

/**
 * CONSTRUCTED, all of it: the probe coordinator never became intermittent and
 * never throttled. The statuses and the header come from the protocol's own
 * words - "If the client request returns an HTTP 502, 503, or 504 ... the client
 * should try again in 50-100 ms", and "if the request returns a 429 status code,
 * the client should retry the request using the Retry-After header value".
 */
describe("TrinoHttpTransport retries", () => {
  test.each([502, 503, 504])("retries an intermittent %d and then succeeds", async (status) => {
    let attempt = 0;
    handler = () => {
      attempt += 1;
      return attempt === 1 ? new Response("", { status }) : respond(SINGLE_PAGE);
    };

    const result = await makeTransport().query("SELECT version()");

    expect(attempt).toBe(2);
    expect(result.rows).toEqual([{ _col0: "476" }]);
  });

  // The bound is checked first, so a coordinator that answers 503 forever
  // surfaces its own last 503 rather than a client-invented timeout.
  test("gives up after a bounded number of attempts and reports the server's own status", async () => {
    handler = () => new Response("still starting", { status: 503 });

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(calls).toHaveLength(4);
    expect(error.category).toBe("engine");
    expect(error.message).toContain("HTTP 503");
    expect(error.message).toContain("still starting");
  });

  test("honours a Retry-After instruction on a 429", async () => {
    let attempt = 0;
    const started = Date.now();
    handler = () => {
      attempt += 1;
      return attempt === 1
        ? new Response("", { status: 429, headers: { "Retry-After": "0.05" } })
        : respond(SINGLE_PAGE);
    };

    await makeTransport().query("SELECT version()");

    expect(attempt).toBe(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
  });

  test.each<[string, string | null]>([
    ["an unreadable instruction", "Wed, 21 Oct 2026 07:28:00 GMT"],
    ["a negative instruction", "-5"],
    ["no instruction at all", null],
  ])("falls back to the protocol's own interval for %s", async (_label, retryAfter) => {
    let attempt = 0;
    handler = () => {
      attempt += 1;
      return attempt === 1
        ? new Response("", { status: 429, headers: retryAfter === null ? {} : { "Retry-After": retryAfter } })
        : respond(SINGLE_PAGE);
    };

    await makeTransport().query("SELECT version()");

    expect(attempt).toBe(2);
  });

  // A server asking a browser-driven client to sleep for an hour is a refusal
  // wearing a retry's clothes, so the wait is clamped and the caller's signal can
  // cut it short.
  test("a caller who aborts does not have to wait out the server's advice", async () => {
    const controller = new AbortController();
    handler = () => {
      setTimeout(() => controller.abort(), 5);
      return new Response("", { status: 429, headers: { "Retry-After": "30" } });
    };

    const error = await captureError(() => makeTransport().query("SELECT 1", { signal: controller.signal }));

    expect(error.category).toBe("cancelled");
    expect(calls).toHaveLength(1);
  });

  test("does not retry a status the protocol does not call intermittent", async () => {
    handler = () => new Response("", { status: 500 });

    await captureError(() => makeTransport().query("SELECT 1"));

    expect(calls).toHaveLength(1);
  });
});

// ============================================================================
// Spooling (deliberately never opted into)
// ============================================================================

describe("TrinoHttpTransport spooled results", () => {
  /**
   * The spooling protocol replaces `data` with an object of compressed segments
   * that have to be fetched from opaque object-storage URLs and acknowledged. A
   * client opts in by advertising an encoding; this one never does, precisely
   * because json+zstd / json+lz4 cannot be decompressed from `fetch` alone. If a
   * server ever sends segments anyway, refusing is the honest answer - the
   * alternative fails later as "rows.map is not a function".
   */
  test("never advertises a data encoding", async () => {
    await makeTransport().query("SELECT 1");

    // Of the protocol's own headers: `accept-encoding: identity` is the SDK's request asking for no compression.
    const names = Object.keys(firstCall().headers).filter((name) => name.startsWith("x-trino-"));
    expect(names).toContain("x-trino-user");
    expect(names.some((name) => name.includes("encoding"))).toBe(false);
  });

  test("refuses segments rather than mis-reading them as rows", async () => {
    sequence(
      `{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":{"encoding":"json+zstd","segments":[]},` +
        `"stats":${FINISHED_STATS},"warnings":[]}`,
    );

    const error = await captureError(() => makeTransport().query("SELECT 1"));

    expect(error.category).toBe("unsupported");
    expect(error.message).toContain("spooled result segments");
  });

  test("an explicitly null data member is simply no rows", async () => {
    sequence(`{"id":"${QUERY_ID}","columns":${VERSION_COLUMNS},"data":null,"stats":${FINISHED_STATS},"warnings":[]}`);

    const result = await makeTransport().query("SELECT 1");

    expect(result.rows).toEqual([]);
  });
});

// ============================================================================
// The agent path: a read-only transaction and answer caps
// ============================================================================

/**
 * The transaction headers, measured on 476 (`tests/fixtures/trino/476/agent-boundary/`, capture 03):
 * `START TRANSACTION READ ONLY` sent with the transaction header `NONE` answers a started id in a response header, a
 * statement sent with that id runs inside the transaction, and a `ROLLBACK` sent with it answers the clear header. The
 * id below is constructed, in the shape the server answered.
 */
const TRANSACTION_ID = "0b6f3c2e-1d4a-4c8e-9f00-000000000001";
const DONE_PAGE = `{"id":"${QUERY_ID}","columns":[],"stats":${FINISHED_STATS},"warnings":[]}`;

function withHeaders(page: string, headers: Record<string, string>): () => Response {
  return () => respond(page, { headers });
}

describe("TrinoHttpTransport read-only transactions", () => {
  test("opens one with START TRANSACTION READ ONLY under the transaction header NONE and answers its id", async () => {
    handler = withHeaders(DONE_PAGE, { "X-Trino-Started-Transaction-Id": TRANSACTION_ID });

    const id = await makeTransport().beginReadOnlyTransaction();

    expect(id).toBe(TRANSACTION_ID);
    expect(firstCall().body).toBe("START TRANSACTION READ ONLY");
    expect(firstCall().headers["x-trino-transaction-id"]).toBe("NONE");
  });

  test("refuses an answer that started no transaction, so nothing runs outside one", async () => {
    sequence(DONE_PAGE);

    const error = await captureError(() => makeTransport().beginReadOnlyTransaction());

    expect(error.category).toBe("engine");
    expect(error.message).toBe("Trino answered START TRANSACTION READ ONLY without starting a transaction");
  });

  test("a statement inside one carries its id, and the editor's statements carry no transaction header", async () => {
    const transport = makeTransport();
    await transport.query("SELECT 1", { transactionId: TRANSACTION_ID });
    await transport.query("SELECT 2");

    expect(calls[0]?.headers["x-trino-transaction-id"]).toBe(TRANSACTION_ID);
    expect(Object.keys(calls[1]?.headers ?? {}).some((name) => name.includes("Transaction"))).toBe(false);
  });

  test("reports a statement whose answer ended the transaction it ran in", async () => {
    handler = withHeaders(DONE_PAGE, { "X-Trino-Clear-Transaction-Id": "true" });
    const ended = await makeTransport().query("COMMIT", { transactionId: TRANSACTION_ID });
    sequence(SINGLE_PAGE);
    const kept = await makeTransport().query("SELECT 1", { transactionId: TRANSACTION_ID });

    expect(ended.endedTransaction).toBe(true);
    expect(kept.endedTransaction).toBe(false);
  });

  test("rolls one back with ROLLBACK under its id", async () => {
    handler = withHeaders(DONE_PAGE, { "X-Trino-Clear-Transaction-Id": "true" });

    await makeTransport().rollback(TRANSACTION_ID);

    expect(firstCall().body).toBe("ROLLBACK");
    expect(firstCall().headers["x-trino-transaction-id"]).toBe(TRANSACTION_ID);
  });

  test("refuses a rollback the server did not answer as ending the transaction", async () => {
    sequence(DONE_PAGE);

    const error = await captureError(() => makeTransport().rollback(TRANSACTION_ID));

    expect(error.category).toBe("engine");
    expect(error.message).toBe("Trino answered ROLLBACK without ending the transaction");
  });
});

describe("TrinoHttpTransport answer caps", () => {
  const ROWS_PAGE = `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"data":[["a"],["b"],["c"]],"stats":${RUNNING_STATS},"warnings":[]}`;

  test("stops reading past the row cap, cancels the statement and says so", async () => {
    sequence(ROWS_PAGE);

    let caught: unknown;
    try {
      await makeTransport().query("SELECT v FROM t", { maxRows: 2 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrinoAnswerTooLargeError);
    expect((caught as TrinoAnswerTooLargeError).limit).toBe("rows");
    expect((caught as TrinoAnswerTooLargeError).seen).toBe(3);
    // One page read, then the statement's own cancellation: the next link is never followed.
    expect(calls.map((call) => call.method)).toEqual(["POST", "DELETE"]);
    expect(lastCall().url).toBe(`${ORIGIN}/v1/query/${QUERY_ID}`);
  });

  test("answers a result at the row cap", async () => {
    sequence(SINGLE_PAGE);

    const result = await makeTransport().query("SELECT 1", { maxRows: 1 });

    expect(result.rows).toEqual([{ _col0: "476" }]);
  });

  test("stops reading past the byte cap, counting each page's rows as they arrived", async () => {
    sequence(ROWS_PAGE);
    // [["a"],["b"],["c"]] is 19 bytes of JSON.

    let caught: unknown;
    try {
      await makeTransport().query("SELECT v FROM t", { maxRowBytes: 18 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrinoAnswerTooLargeError);
    expect((caught as TrinoAnswerTooLargeError).limit).toBe("bytes");
    expect((caught as TrinoAnswerTooLargeError).seen).toBe(19);
    expect(calls.map((call) => call.method)).toEqual(["POST", "DELETE"]);
  });

  test("answers rows at the byte cap, and counts no page's envelope", async () => {
    sequence(...VERSION_PAGES);

    // [["476"]] is 9 bytes; the five pages around it are hundreds.
    const result = await makeTransport().query("SELECT version()", { maxRowBytes: 9 });

    expect(result.rows).toEqual([{ _col0: "476" }]);
  });

  /**
   * A body that hands out 64 KiB of spaces on every pull and never ends, and `cancelled`, which settles once the
   * listener cancels it: when the client destroyed the socket. How many chunks the socket took before then is the
   * kernel's buffering, not the transport's, so the legacy count of pulls is not held; that the body was abandoned is.
   */
  function endlessBody() {
    let markCancelled: () => void = () => {};
    const cancelled = new Promise<void>((resolve) => {
      markCancelled = resolve;
    });
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(chunk);
        },
        cancel() {
          markCancelled();
        },
      },
      { highWaterMark: 0 },
    );
    return { body, cancelled };
  }

  async function tooLarge(run: () => Promise<unknown>): Promise<TrinoAnswerTooLargeError> {
    try {
      await run();
    } catch (error) {
      expect(error).toBeInstanceOf(TrinoAnswerTooLargeError);
      return error as TrinoAnswerTooLargeError;
    }
    throw new Error("the transport answered where it should have refused");
  }

  test("refuses a first page larger than the cap while reading it, without pulling the rest of its body", async () => {
    const { body, cancelled } = endlessBody();
    handler = () => new Response(body, { headers: { "content-type": "application/json" } });

    const error = await tooLarge(() => makeTransport().query("SELECT v FROM t", { maxRowBytes: 1024 }));
    await cancelled;

    // The read stops at the first byte past the cap and the page's envelope allowance: `seen` is the least that had
    // arrived then, one byte past that bound.
    const limit = 1024 + TRINO_PAGE_ENVELOPE_BYTES;
    expect(error.limit).toBe("bytes");
    expect(error.cap).toBe(1024);
    expect(error.seen).toBe(limit + 1);
    expect(calls.map((call) => call.method)).toEqual(["POST"]);
  });

  test("bounds a later page by what the pages before it left of the cap, and cancels the statement", async () => {
    const { body, cancelled } = endlessBody();
    // A first page whose rows are 1 MiB of JSON, all within its own read, so what it accepted is what the next read
    // may not have.
    const value = "x".repeat(1024 * 1024 - 6);
    const accepted = Buffer.byteLength(JSON.stringify([[value]]));
    let served = 0;
    handler = (_url, init) => {
      if (init.method === "DELETE") return new Response("", { status: 204 });
      served += 1;
      return served === 1
        ? respond(
            `{"id":"${QUERY_ID}","nextUri":"${RUNNING_LINK}","columns":${VERSION_COLUMNS},"data":[["${value}"]],"stats":${RUNNING_STATS},"warnings":[]}`,
          )
        : new Response(body);
    };

    // One byte of the cap and the envelope allowance remain for the second page.
    const error = await tooLarge(() => makeTransport().query("SELECT v FROM t", { maxRowBytes: accepted + 1 }));
    await cancelled;

    expect(accepted).toBe(1024 * 1024);
    expect(error.seen).toBe(accepted + 1 + TRINO_PAGE_ENVELOPE_BYTES + 1);
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "DELETE"]);
  });

  test("bounds a refusal's body the same way, and retries nothing past the cap", async () => {
    const { body, cancelled } = endlessBody();
    // Constructed: a 503 the protocol says to retry, whose body never ends.
    handler = () => new Response(body, { status: 503 });

    const error = await tooLarge(() => makeTransport().query("SELECT v FROM t", { maxRowBytes: 1024 }));
    await cancelled;

    expect(error.limit).toBe("bytes");
    expect(calls).toHaveLength(1);
  });

  test.each([
    ["START TRANSACTION", (transport: ReturnType<typeof makeTransport>) => transport.beginReadOnlyTransaction()],
    ["ROLLBACK", (transport: ReturnType<typeof makeTransport>) => transport.rollback("txn-1")],
    ["the cancel", (transport: ReturnType<typeof makeTransport>) => transport.cancel(QUERY_ID)],
  ])("bounds the body %s is answered with to the envelope allowance", async (_name, run) => {
    const { body, cancelled } = endlessBody();
    handler = () => new Response(body, { headers: { "content-type": "application/json" } });

    const error = await tooLarge(() => run(makeTransport()));
    await cancelled;

    expect(error.limit).toBe("bytes");
    expect(error.seen).toBe(TRINO_PAGE_ENVELOPE_BYTES + 1);
  });

  test("reads a page whose envelope is larger than what the cap leaves, within the allowance", async () => {
    sequence(SINGLE_PAGE);

    // [["476"]] is 9 bytes; the page around it is hundreds, all within the envelope allowance.
    const result = await makeTransport().query("SELECT version()", { maxRowBytes: 9 });

    expect(result.rows).toEqual([{ _col0: "476" }]);
  });
});
