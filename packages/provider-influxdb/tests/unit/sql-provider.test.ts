/**
 * The record on the `influxdb3` engine (InfluxDB spec 5.2, 5.5, 5.6, 5.8, 6.2, 7; E11, E16, E17): the legacy InfluxDB 3
 * provider's titles, driven through the served record (`served.ts`) over the real route-table client and a recording
 * transport the implementation is built over, so every request the record would put on the wire is seen and answered
 * from a 3.12.0 Core capture or from an answer built here in the shape the captures show. `mock.module()` is not
 * used, and no case waits on a timer: a held request raises a signal when it reaches the transport.
 *
 * Built rather than captured: the database listings other than the seed's (the seed creates `home`, `edge` and
 * `bench`, R1), the table listing (the iox rows of `sql-tables`, which was read with no `WHERE`), the 403 of
 * `configure/database`, the body over the cap, the 10,001-row body and the 2,001-table listing.
 *
 * Where Studio's host now holds a rule the legacy provider held (a bound parameter, a container path, an undeclared
 * kind, a panel not offered, a read-only execute on a session not opened for it), the served record answers the
 * host's refusal and sends nothing, and the record's own rule is held by calling the implementation directly. The
 * call's deadline replaces the connection's query timeout, and the record's requests take it in whole seconds
 * (`time.ts`), so a deadline case waits a second. The session's own rules, each in the session's words, are
 * `sql-session.test.ts`'s.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { CallRefusalError, type OpenPolicy } from "@libredb/provider-sdk/calls";
import type { TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { InfluxTransportFactory } from "../../src/client";
import {
  INFLUX_CONNECTION_SENTENCES,
  INFLUX_LIMITER_OPTIONS,
  INFLUX_LIST_CAP,
  INFLUX_RESPONSE_CAP_BYTES,
  INFLUX_ROW_CUT,
} from "../../src/connection-options";
import { INFLUX_ERROR_SENTENCES } from "../../src/errors";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  InfluxFailure,
  QueryCancelledError,
  QueryError,
  TimeoutError,
} from "../../src/kinds";
import { DuplicateRunError } from "../../src/limiter";
import { toInfluxHealth, toInfluxOverview } from "../../src/monitoring";
import { callerBoundTruncationReason } from "../../src/object-paths";
import { influxdbProviderImpl } from "../../src/provider";
import { RUN_DATABASE_SENTENCES } from "../../src/run-database";
import { influxdb3PathRefusal } from "../../src/sql-objects";
import { evaluateInfluxSql, INFLUX_SQL_MAX_TEXT_BYTES, INFLUX_SQL_POLICY_SENTENCES } from "../../src/sql-policy";
import { readPing } from "../../src/versions";
import { passThroughEgress } from "../helpers/egress";
import { type InfluxCapture, type InfluxFixtureVersion, loadInfluxCapture } from "../helpers/fixtures";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  CLOCK,
  callContext,
  implOver,
  type Opening,
  openContext,
  refusalOf,
  type ServedProvider,
  served,
  servedProvider,
} from "../helpers/served";
import { type RecordedInfluxRequest, recordingInfluxTransport, type ScriptedAnswer } from "../helpers/transport";

/** A stand-in made at run time: a credential in a test is never a literal. */
const token = crypto.randomUUID();

const CONNECTION = { host: "127.0.0.1", port: 8181, password: token, database: "home" } as const;

const S = INFLUX_ERROR_SENTENCES as unknown as Record<string, string & ((...parts: string[]) => string)>;

const capture = (version: InfluxFixtureVersion, name: string): InfluxCapture => loadInfluxCapture(version, name);
const v3 = (name: string): InfluxCapture => capture("3.12.0-core", name);

/** An answer built here in the shape the captures show, for what no capture holds. */
function built(status: number, body: string, contentType: string | null = "application/json"): InfluxCapture {
  return {
    version: "3.12.0-core",
    name: "built",
    image: "built",
    capturedAt: "built",
    request: { method: "POST", path: "/api/v3/query_sql", query: {}, auth: "bearer" },
    status,
    contentType,
    body,
  };
}

/** A `configure/database?format=json` answer listing these databases, in the capture's shape. */
const databases = (...names: string[]): InfluxCapture =>
  built(200, JSON.stringify(names.map((name) => ({ "iox::database": name }))));

/** A jsonl answer of these rows. */
const jsonl = (rows: readonly Record<string, unknown>[]): InfluxCapture =>
  built(200, rows.map((row) => `${JSON.stringify(row)}\n`).join(""), "application/jsonl");

/** The table listing the `WHERE table_schema = 'iox'` read answers: the iox rows of `sql-tables`. */
const IOX_TABLES = ["edge", "edge cases,m", "home", "numbers", "sparse", 'we"ird name;x'];
const TABLE_LISTING = jsonl(IOX_TABLES.map((table_name) => ({ table_name })));

/** What `/ping` and `configure/database` answer on the seeded 3.12.0 server. */
const CONNECT: readonly InfluxCapture[] = [v3("ping-auth"), v3("sql-databases")];

/** The agent read's budget, in the legacy provider's words. */
const BUDGET = { statementTimeoutMs: 5_000, maxResultRows: 3, maxResultBytes: 1_000 } as const;

/** A transport wrapped around the recording one: the options it was built with hand it the failure factory. */
type Wrap = (transport: TextTransport, options: TextTransportOptions) => TextTransport;

interface Harness {
  readonly provider: ServedProvider;
  readonly requests: RecordedInfluxRequest[];
  /** How many transports were closed. */
  readonly closed: () => number;
  /** How many transports were built. */
  readonly builtTransports: () => number;
}

/** The implementation over a recording transport whose builds and closes are counted. */
function wired(script: readonly ScriptedAnswer[], wrap: Wrap = (transport) => transport) {
  const wire = recordingInfluxTransport(script);
  let closed = 0;
  let builds = 0;
  const factory: InfluxTransportFactory = (options) => {
    builds += 1;
    const inner = wrap(wire.factory(options), options);
    return {
      request: (request) => inner.request(request),
      close() {
        closed += 1;
        inner.close();
      },
    };
  };
  return { factory, requests: wire.requests, closed: () => closed, builds: () => builds };
}

/** One `influxdb3` connection of `opening` to a served record of its own over a recording transport. */
function harness(script: readonly ScriptedAnswer[], opening: Opening = {}, wrap?: Wrap): Harness {
  const wire = wired(script, wrap);
  const record = served(implOver(wire.factory));
  return {
    provider: servedProvider(
      { engine: "influxdb3", ...opening, connection: { ...CONNECTION, ...opening.connection } },
      record,
    ),
    requests: wire.requests,
    closed: wire.closed,
    builtTransports: wire.builds,
  };
}

const providers: ServedProvider[] = [];

/** A provider connected to the seeded server with Database `home`, `rest` answering what follows the connect. */
async function connected(rest: readonly ScriptedAnswer[] = [], opening: Opening = {}, wrap?: Wrap): Promise<Harness> {
  const made = harness([...CONNECT, ...rest], opening, wrap);
  await made.provider.connect();
  providers.push(made.provider);
  return made;
}

afterEach(async () => {
  // oxlint-disable-next-line no-await-in-loop -- each provider closes its own client, one after another.
  for (const provider of providers.splice(0)) await provider.disconnect();
});

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

/** Resolves on the next turn of the event loop, after every settled promise has run its callbacks. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The contract kind and the words of a failure the served helper rethrew as the package's own. */
function failureOf(error: Error): { readonly kind: string; readonly message: string } {
  if (!(error instanceof InfluxFailure)) throw new Error(`expected the package's failure, got ${error.name}`);
  return { kind: error.kind, message: error.message };
}

const path = (request: RecordedInfluxRequest): string => new URL(request.url).pathname;
const sent = (request: RecordedInfluxRequest): Record<string, string> => JSON.parse(request.body as string);
const queries = (requests: readonly RecordedInfluxRequest[]) =>
  requests.filter((request) => path(request) === "/api/v3/query_sql");

/** A held request's signal: resolves once `count` requests are held. */
interface Holding {
  readonly held: () => number;
  readonly reached: (count: number) => Promise<void>;
}

/**
 * A transport that answers the first `answered` requests from the recording one and then holds every request until
 * its signal aborts, failing as the SDK's transport fails an aborted request; `reached` resolves once `count` requests
 * are held, which is the signal a test waits on.
 */
function hangingAfter(answered: number): Wrap & Holding {
  let seen = 0;
  const waiters: { readonly count: number; readonly done: () => void }[] = [];
  const held = () => Math.max(seen - answered, 0);
  const wrap: Wrap = (transport, options) => ({
    request(request) {
      seen += 1;
      if (seen <= answered) return transport.request(request);
      for (const waiter of waiters.filter((candidate) => held() >= candidate.count)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.done();
      }
      return new Promise((_, reject) => {
        const fail = () => {
          const reason: unknown = request.signal.reason;
          reject(
            reason instanceof DOMException && reason.name === "TimeoutError"
              ? options.failures.failure("timeout", "The request did not finish within its time limit")
              : options.failures.failure("aborted", "The request was cancelled"),
          );
        };
        if (request.signal.aborted) fail();
        else request.signal.addEventListener("abort", fail, { once: true });
      });
    },
    close: () => transport.close(),
  });
  return Object.assign(wrap, {
    held,
    reached: (count: number) =>
      held() >= count ? Promise.resolve() : new Promise<void>((done) => waiters.push({ count, done })),
  });
}

/** The implementation itself over a recording transport, opened on `influxdb3` with `policy`, for the record's own rules. */
async function directSession(script: readonly ScriptedAnswer[], policy?: OpenPolicy) {
  const wire = wired([...CONNECT, ...script]);
  const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
  const { handle } = await impl.open(openContext({ engine: "influxdb3", connection: CONNECTION, policy }));
  const ctx = () => ({ ...callContext(), socketEgress: passThroughEgress() });
  return {
    impl,
    handle,
    ctx,
    requests: wire.requests,
    close: () => impl.close(handle, ctx()),
  };
}

describe("connect (spec 6.2, 5.8)", () => {
  test("a JSON /ping decides alone, then the listing; Database is used as written, under the Bearer header", async () => {
    const { provider, requests } = await connected([TABLE_LISTING]);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET http://127.0.0.1:8181/ping",
      "GET http://127.0.0.1:8181/api/v3/configure/database?format=json",
    ]);
    expect(requests[0].headers).toEqual({ authorization: `Bearer ${token}` });
    expect(provider.isConnected()).toBe(true);
    expect((await provider.getOverview()).version).toStartWith("InfluxDB 3 Core 3.12.0, database home");
  });

  test("the only ordinary database, _internal left out, is the session database and every read's db", async () => {
    const made = harness([v3("ping-auth"), databases("_internal", "home"), jsonl([{ x: 1 }])], {
      connection: { database: "" },
    });
    providers.push(made.provider);
    await made.provider.connect();
    await made.provider.query("SELECT 1 AS x");
    expect(sent(made.requests[2])).toEqual({ db: "home", q: "SELECT 1 AS x", format: "jsonl" });
  });

  test("more than one database and Database empty: refused naming them, and the client is closed", async () => {
    const seeded = harness(CONNECT, { connection: { database: "" } });
    const error = await rejection(seeded.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(RUN_DATABASE_SENTENCES.sessionMany(["bench", "edge", "home"]));
    expect(seeded.closed()).toBe(1);
    expect(seeded.provider.isConnected()).toBe(false);

    // Gate 2's held case: a server holding twelve names ten and the rest as a count (R1).
    const twelve = Array.from({ length: 12 }, (_, index) => `db${String(index).padStart(2, "0")}`);
    const many = harness([v3("ping-auth"), databases("_internal", ...twelve)], { connection: { database: "" } });
    const refused = await rejection(many.provider.connect());
    expect(refused.message).toBe(RUN_DATABASE_SENTENCES.sessionMany(twelve));
    expect(refused.message).toContain("db09 and 2 more");
  });

  test("no ordinary database listed and Database empty: the none sentence", async () => {
    const made = harness([v3("ping-auth"), databases("_internal")], { connection: { database: "" } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(RUN_DATABASE_SENTENCES.sessionNone);
  });

  test("_internal as Database is refused, and nothing is read from it", async () => {
    const made = harness(CONNECT, { connection: { database: "_internal" } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(RUN_DATABASE_SENTENCES.internalHidden);
    expect(made.requests.map(path)).toEqual(["/ping", "/api/v3/configure/database"]);
  });

  // R48: a readable listing that does not hold Database is the answer, so a typo fails the connect and the test.
  test.each([
    ["a name the server does not have", "nope"],
    ["a name that differs only in case, as the server matches names exactly", "Home"],
    ["a name with a space the listing does not hold", " home"],
  ])("R48: Database as %s is refused at connect, and nothing is read from it", async (_, database) => {
    const made = harness(CONNECT, { connection: { database } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.sqlDatabaseNotFound(database));
    expect(made.requests.map(path)).toEqual(["/ping", "/api/v3/configure/database"]);
    expect(made.closed()).toBe(1);
    expect(made.provider.isConnected()).toBe(false);
  });

  test.each([
    ["1.13.1", "InfluxDB 1.13.1"],
    ["2.9.1", "InfluxDB 2.9.1"],
  ] as const)("a %s server is refused from /ping and /health, before any /api/v3 call", async (version, name) => {
    const made = harness([capture(version, "ping-auth"), capture(version, "health-auth")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.noSqlOnVersion(name));
    expect(made.requests.map(path)).toEqual(["/ping", "/health"]);
    expect(made.closed()).toBe(1);
  });

  // The unknown row of GENERATION_TRAITS fails closed (servesSql false), so a version no line claims is refused too.
  test.each([
    ["0.13.0", "InfluxDB 0.13.0"],
    ["4.0.0", "InfluxDB 4.0.0"],
  ] as const)("a reported %s, an unknown generation, is refused from /ping and /health", async (version, name) => {
    const made = harness([
      capture("1.13.1", "ping-auth"),
      built(200, JSON.stringify({ name: "influxdb", status: "pass", checks: [], version })),
    ]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.noSqlOnVersion(name));
    expect(made.requests.map(path)).toEqual(["/ping", "/health"]);
    expect(made.closed()).toBe(1);
  });

  test("a server whose /health names no version is read by the listing: 2.9.1's HTML page is the mis-pick", async () => {
    const made = harness([
      capture("2.9.1", "ping-auth"),
      built(401, '{"code":"unauthorized","message":"unauthorized access"}'),
      capture("2.9.1", "mispick-configure-database"),
    ]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.notSqlContentType("127.0.0.1:8181", "text/html; charset=utf-8"));
  });

  test("a 404 from configure/database is the Cloud sentence", async () => {
    const made = harness([v3("ping-auth"), capture("1.13.1", "mispick-configure-database")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.noSqlEndpoint);
  });

  test("a /ping 403 is a resource token: refused with Database empty, after one request", async () => {
    const made = harness([v3("ping-forbidden-synthetic")], { connection: { database: "" } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(S.pingForbiddenNoDatabase);
    expect(made.requests).toHaveLength(1);
    expect(made.closed()).toBe(1);
  });

  test("a /ping 403 with Database set continues as InfluxDB 3, version not reported, and checks Database", async () => {
    const forbidden = built(403, "", null);
    const made = harness([v3("ping-forbidden-synthetic"), forbidden, v3("sql-keyword-select"), TABLE_LISTING]);
    providers.push(made.provider);
    await made.provider.connect();
    expect(made.requests.map(path)).toEqual(["/ping", "/api/v3/configure/database", "/api/v3/query_sql"]);
    expect(sent(made.requests[2])).toEqual({ db: "home", q: "SELECT 1", format: "jsonl" });
    expect((await made.provider.getOverview()).version).toBe("InfluxDB 3, version not reported, database home");
  });

  test("a configure/database 403 with Database empty is the listing-refused sentence", async () => {
    const made = harness([v3("ping-auth"), built(403, "", null)], { connection: { database: "" } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(RUN_DATABASE_SENTENCES.listingRefused);
  });

  test("the SELECT 1 check fails the connect when Database is missing or not readable", async () => {
    const missing = harness([v3("ping-auth"), built(403, "", null), v3("sql-db-not-found")]);
    const notFound = await rejection(missing.provider.connect());
    expect(notFound).toBeInstanceOf(QueryError);
    expect(notFound.message).toBe(S.sqlDatabaseNotFound("home"));
    expect(missing.closed()).toBe(1);

    const forbidden = harness([v3("ping-auth"), built(403, "", null), built(403, "", null)]);
    const refused = await rejection(forbidden.provider.connect());
    expect(refused).toBeInstanceOf(AuthenticationError);
    expect(refused.message).toBe(S.sqlTokenMayNotRead("home"));

    const html = harness([
      v3("ping-auth"),
      built(403, "", null),
      { ...capture("2.9.1", "mispick-query-sql"), name: "built" },
    ]);
    expect((await rejection(html.provider.connect())).message).toBe(
      S.notSqlContentType("127.0.0.1:8181", "text/html; charset=utf-8"),
    );
  });

  test("a configure/database failure that is not a 403 fails the connect, worded by the error table", async () => {
    const made = harness([v3("ping-auth"), built(500, "boom", "text/plain")]);
    const error = await rejection(made.provider.connect());
    // errors.ts reads a 500 with a text body on an /api/v3 route as the server's refusal, at every phase (I9).
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.sqlRefused("boom"));
    expect(made.closed()).toBe(1);
  });

  test("a /ping 401 is the InfluxDB 3 token sentence, and the client is closed", async () => {
    const made = harness([v3("ping-anon")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toBe(S.token3Refused);
    expect(made.closed()).toBe(1);
  });

  test("a /ping 404 is the not-InfluxDB sentence", async () => {
    const made = harness([built(404, "404 page not found\n", "text/plain")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.noPing("127.0.0.1:8181"));
  });

  test("a connection refused by its options sends nothing and builds no client", async () => {
    // A token holding a line break, which no header can carry.
    const made = harness([], { connection: { password: `${crypto.randomUUID()}\n` } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(INFLUX_CONNECTION_SENTENCES.malformed("Token"));
    expect(made.requests).toHaveLength(0);
    expect(made.builtTransports()).toBe(0);
    // An empty Host is refused by the SDK's host check, in its words (answer change A10), before any client is built.
    const empty = harness([], { connection: { host: "" } });
    expect(await rejection(empty.provider.connect())).toBeInstanceOf(DatabaseConfigError);
    expect(empty.builtTransports()).toBe(0);
  });

  test("each InfluxDB 3 open builds its own client, and a close closes that client alone", async () => {
    const wire = wired([...CONNECT, ...CONNECT, jsonl([{ x: 1 }])]);
    const record = served(implOver(wire.factory));
    const first = servedProvider({ engine: "influxdb3", connection: CONNECTION }, record);
    const second = servedProvider({ engine: "influxdb3", connection: CONNECTION }, record);
    await first.connect();
    await second.connect();
    expect(wire.builds()).toBe(2);
    await first.disconnect();
    expect(wire.closed()).toBe(1);
    expect((await second.query("SELECT 1 AS x")).rows).toEqual([{ x: 1 }]);
    await second.disconnect();
    expect(wire.closed()).toBe(2);
  });

  test("disconnect closes the client, and a call after it is refused as not connected", async () => {
    const made = await connected();
    await made.provider.disconnect();
    expect(made.closed()).toBe(1);
    expect(made.provider.isConnected()).toBe(false);
    expect((await rejection(made.provider.query("SELECT 1"))).message).toBe("Provider is not connected");
    expect((await rejection(made.provider.listObjects([], "table"))).message).toBe("Provider is not connected");
    // A second disconnect has nothing to close.
    await made.provider.disconnect();
    expect(made.closed()).toBe(1);
  });
});

describe("the query pipeline (spec 5.2)", () => {
  test("the session database is sent as db, in a JSON body of exactly db, q and format, with no URL query", async () => {
    const preview = v3("sql-preview-home");
    const q = (preview.request.body as { q: string }).q;
    const { provider, requests } = await connected([preview]);
    const result = await provider.query(q);
    const request = requests.at(-1) as RecordedInfluxRequest;
    expect(`${request.method} ${request.url}`).toBe("POST http://127.0.0.1:8181/api/v3/query_sql");
    expect(request.body).toBe(JSON.stringify({ db: "home", q, format: "jsonl" }));
    expect(result.fields).toEqual(["co", "hum", "room", "temp", "time"]);
    expect(result.rows).toEqual([{ co: 26, hum: 36.4, room: "Kitchen", temp: 22.2, time: "2026-10-04T01:50:41" }]);
    expect(result.rowCount).toBe(1);
    expect(result.executionTime).toBeGreaterThanOrEqual(0);
    expect(Object.hasOwn(result, "pagination")).toBe(false);
    expect(Object.hasOwn(result, "warnings")).toBe(false);
  });

  test.each([
    "sql-keyword-select",
    "sql-keyword-with",
    "sql-keyword-values",
    "sql-keyword-show-tables",
    "sql-keyword-explain",
    "sql-keyword-describe",
  ])("E17: %s, captured on 3.12.0, is allowed and its answer is a grid", async (name) => {
    const keyword = v3(name);
    const q = (keyword.request.body as { q: string }).q;
    expect(evaluateInfluxSql(q).allowed).toBe(true);
    const { provider, requests } = await connected([keyword]);
    const result = await provider.query(q);
    expect(sent(requests.at(-1) as RecordedInfluxRequest)).toEqual({ db: "home", q, format: "jsonl" });
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rowCount).toBe(result.rows.length);
  });

  test("an empty result has no rows and no columns (the I9 known limit)", async () => {
    const empty = v3("sql-empty");
    const { provider } = await connected([empty]);
    const result = await provider.query((empty.request.body as { q: string }).q);
    expect(result.rows).toEqual([]);
    expect(result.fields).toEqual([]);
  });

  test("bound parameters are refused before any request, and an empty list binds nothing", async () => {
    const { provider, requests } = await connected();
    // Studio's host refuses a request with params, which the manifest does not honour, before the record is called.
    await rejection(provider.query("SELECT 1", [1]));
    expect(requests).toHaveLength(2);
    // The record's own rule, for a caller that skipped the host's check: the legacy sentence, nothing sent.
    const direct = await directSession([jsonl([{ x: 1 }])]);
    const error = await rejection(
      direct.impl.console.execute(
        direct.handle,
        { statement: "SELECT 1", params: [1], page: { unlimited: true } },
        direct.ctx(),
      ),
    );
    expect(refusalOf(error)).toEqual({
      kind: "query",
      message: "Studio does not send bound parameters; write the value in the statement.",
    });
    expect(queries(direct.requests)).toEqual([]);
    const answer = await direct.impl.console.execute(
      direct.handle,
      { statement: "SELECT 1 AS x", params: [], page: { unlimited: true } },
      direct.ctx(),
    );
    expect(answer.results).toHaveLength(1);
    expect(queries(direct.requests)).toHaveLength(1);
    await direct.close();
  });

  test("the policy's refusals send nothing: a write, two statements, a bare $, and a text over 1 MiB", async () => {
    const { provider, requests } = await connected();
    const over = `SELECT 1 -- ${"x".repeat(INFLUX_SQL_MAX_TEXT_BYTES)}`;
    for (const text of ["DROP TABLE home", "SELECT 1; SELECT 2", "SELECT $1", "", over]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked in turn.
      const error = await rejection(provider.query(text));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe((evaluateInfluxSql(text) as { message: string }).message);
    }
    expect((await rejection(provider.query(over))).message).toBe(
      INFLUX_SQL_POLICY_SENTENCES.tooLong(new TextEncoder().encode(over).length),
    );
    expect(requests).toHaveLength(2);
  });

  test.each(["sql-truncated", "sql-truncated-mid-line", "sql-truncated-zero"])(
    "E11: %s is the truncation sentence, never rows",
    async (name) => {
      const cut = v3(name);
      const { provider } = await connected([cut]);
      const error = await rejection(provider.query((cut.request.body as { q: string }).q));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(S.truncated);
    },
  );

  test("the error captures are worded by the error table, never shown as rows", async () => {
    const cases: readonly [string, string][] = [
      ["sql-parse-error", S.sqlParse('SQL error: ParserError("Expected: an expression, found: EOF")')],
      ["sql-cross-database", S.crossDatabase("edge.iox.numbers", "home")],
      [
        "sql-not-implemented",
        S.sqlNotImplemented("This feature is not implemented: Unsupported SQL statement: SHOW DATABASES"),
      ],
      ["filelimit-sql", S.fileLimit],
    ];
    for (const [name, message] of cases) {
      const answer = v3(name);
      // oxlint-disable-next-line no-await-in-loop -- each capture is replayed on its own provider.
      const { provider } = await connected([answer]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const error = await rejection(provider.query((answer.request.body as { q: string }).q));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(message);
    }
  });

  test("a 200 that is not JSON is the mis-pick sentence, never parsed as rows", async () => {
    const { provider } = await connected([{ ...capture("2.9.1", "mispick-query-sql"), name: "built" }]);
    const error = await rejection(provider.query("SELECT 1"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.notSqlContentType("127.0.0.1:8181", "text/html; charset=utf-8"));
  });

  test("a line that is not a JSON object is the unreadable-row sentence", async () => {
    const { provider } = await connected([built(200, "[1]\n", "application/jsonl")]);
    expect((await rejection(provider.query("SELECT 1"))).message).toBe(S.notReadableRow);
  });

  test("E16: an answer over the 16 MiB cap is the cap sentence", async () => {
    const { provider } = await connected([built(200, "x".repeat(INFLUX_RESPONSE_CAP_BYTES + 1), "application/jsonl")]);
    expect((await rejection(provider.query("SELECT 1"))).message).toBe(S.tooLarge("16 MiB"));
  });

  test("E16: the row cut is reported on pagination.wasLimited", async () => {
    const rows = Array.from({ length: INFLUX_ROW_CUT + 1 }, (_, index) => ({ v: index }));
    const { provider } = await connected([jsonl(rows)]);
    const result = await provider.query("SELECT v FROM t");
    expect(result.rows).toHaveLength(INFLUX_ROW_CUT);
    expect(result.rowCount).toBe(INFLUX_ROW_CUT);
    expect(result.pagination).toEqual({
      limit: INFLUX_ROW_CUT,
      offset: 0,
      hasMore: false,
      totalReturned: INFLUX_ROW_CUT,
      wasLimited: true,
    });
  });

  test("cancelQuery aborts a running run, which is QueryCancelledError; an unknown id answers false", async () => {
    const hanging = hangingAfter(2);
    const { provider } = await connected([], {}, hanging);
    const running = rejection(provider.query("SELECT 1", undefined, "q3-cancel"));
    await hanging.reached(1);
    expect(await provider.cancelQuery("q3-cancel")).toBe(true);
    const error = await running;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(error.message).toBe(S.cancelled);
    expect(await provider.cancelQuery("q3-cancel")).toBe(false);
    expect(await provider.cancelQuery("q3-unknown")).toBe(false);
  });

  test("a queryId already running is refused, and nothing more is sent", async () => {
    const hanging = hangingAfter(2);
    const { provider } = await connected([], {}, hanging);
    const first = rejection(provider.query("SELECT 1", undefined, "q3-dup"));
    await hanging.reached(1);
    expect(hanging.held()).toBe(1);
    expect(await rejection(provider.query("SELECT 1", undefined, "q3-dup"))).toBeInstanceOf(DuplicateRunError);
    expect(hanging.held()).toBe(1);
    await provider.cancelQuery("q3-dup");
    await first;
  });

  test("E16: the deadline of an InfluxDB 3 statement is the call's, in whole seconds, on the transport signal", async () => {
    const { provider } = await connected([], { queryTimeout: 1_400 }, hangingAfter(2));
    const error = await rejection(provider.query("SELECT 1"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(S.timeout("1000"));
  });

  test("E16: a run whose deadline passes while it waits for a permit fails as a timeout, having sent nothing", async () => {
    // One implementation, so every session takes its permits from InfluxDB 3's one table.
    const { perEngine, perProvider } = INFLUX_LIMITER_OPTIONS;
    const fillersNeeded = perEngine / perProvider;
    // Each filler session takes its whole share of permits, so the engine's permits must be a whole number of shares:
    // a fraction fails here, by name, before any session is built.
    expect({ perEngine, perProvider, whole: Number.isInteger(fillersNeeded) }).toEqual({
      perEngine,
      perProvider,
      whole: true,
    });
    const hanging = hangingAfter(2 * (fillersNeeded + 1));
    const wire = wired(Array.from({ length: fillersNeeded + 1 }, () => CONNECT).flat(), hanging);
    const record = served(implOver(wire.factory));
    const fillers: ServedProvider[] = [];
    for (let index = 0; index < fillersNeeded; index += 1) {
      const filler = servedProvider({ engine: "influxdb3", connection: CONNECTION }, record);
      // oxlint-disable-next-line no-await-in-loop -- each filler connects before the next.
      await filler.connect();
      fillers.push(filler);
    }
    const waiting = servedProvider({ engine: "influxdb3", connection: CONNECTION, queryTimeout: 1_000 }, record);
    await waiting.connect();
    providers.push(waiting, ...fillers);
    const ids = (index: number) => Array.from({ length: perProvider }, (_, run) => `q3-fill-${index}-${run}`);
    const held = fillers.flatMap((filler, index) =>
      ids(index).map((id) => rejection(filler.query("SELECT 1", undefined, id))),
    );
    await hanging.reached(perEngine);
    const error = await rejection(waiting.query("SELECT 1"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(S.timeout("1000"));
    expect(hanging.held()).toBe(perEngine);
    for (const [index, filler] of fillers.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      for (const id of ids(index)) expect(await filler.cancelQuery(id)).toBe(true);
    }
    for (const failure of await Promise.all(held)) expect(failure).toBeInstanceOf(QueryCancelledError);
  });

  test("a run cancelled while it waits for a permit is a cancellation, not a timeout, and sent nothing", async () => {
    const { perEngine, perProvider } = INFLUX_LIMITER_OPTIONS;
    const fillersNeeded = perEngine / perProvider;
    // Each filler session takes its whole share of permits, so the engine's permits must be a whole number of shares:
    // a fraction fails here, by name, before any session is built.
    expect({ perEngine, perProvider, whole: Number.isInteger(fillersNeeded) }).toEqual({
      perEngine,
      perProvider,
      whole: true,
    });
    const hanging = hangingAfter(2 * (fillersNeeded + 1));
    const wire = wired(Array.from({ length: fillersNeeded + 1 }, () => CONNECT).flat(), hanging);
    const record = served(implOver(wire.factory));
    const fillers: ServedProvider[] = [];
    for (let index = 0; index < fillersNeeded; index += 1) {
      const filler = servedProvider({ engine: "influxdb3", connection: CONNECTION }, record);
      // oxlint-disable-next-line no-await-in-loop -- each filler connects before the next.
      await filler.connect();
      fillers.push(filler);
    }
    const waiting = servedProvider({ engine: "influxdb3", connection: CONNECTION }, record);
    await waiting.connect();
    providers.push(waiting, ...fillers);
    const ids = (index: number) => Array.from({ length: perProvider }, (_, run) => `q3-hold-${index}-${run}`);
    const held = fillers.flatMap((filler, index) =>
      ids(index).map((id) => rejection(filler.query("SELECT 1", undefined, id))),
    );
    await hanging.reached(perEngine);
    const pending = rejection(waiting.query("SELECT 1", undefined, "q3-waiting"));
    // The run is registered and queued once every promise of its call has settled; nothing waits on a timer.
    await settled();
    expect(await waiting.cancelQuery("q3-waiting")).toBe(true);
    const error = await pending;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(error).not.toBeInstanceOf(TimeoutError);
    expect(hanging.held()).toBe(perEngine);
    for (const [index, filler] of fillers.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      for (const id of ids(index)) expect(await filler.cancelQuery(id)).toBe(true);
    }
    await Promise.all(held);
  });

  test("a failure the provider did not expect is worded without its text", async () => {
    const { provider } = await connected([], {}, (transport) => ({
      request: (request) =>
        new URL(request.url).pathname === "/api/v3/query_sql"
          ? Promise.reject(new Error("secret internals"))
          : transport.request(request),
      close: () => transport.close(),
    }));
    const error = await rejection(provider.query("SELECT 1"));
    expect(error.message).toBe(S.unrecognised);
    expect(error.message).not.toContain("secret");
  });
});

describe("the object surface (spec 4, R16)", () => {
  const SCHEMA = v3("sql-schema-home");
  const LISTING_Q =
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'iox' ORDER BY table_name LIMIT 2001";

  test("listContainers answers nothing and sends nothing: the session database has no container node", async () => {
    const { provider, requests } = await connected();
    expect(await provider.listContainers()).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  test("countObjects and listObjects read the iox tables of the session database, policy-allowed", async () => {
    const { provider, requests } = await connected([TABLE_LISTING, TABLE_LISTING]);
    expect(await provider.countObjects([])).toEqual({ table: { count: IOX_TABLES.length } });
    const objects = await provider.listObjects([], "table");
    expect(objects.map((object) => object.path)).toEqual(IOX_TABLES.map((name) => [name]));
    expect(requests.slice(2).map(sent)).toEqual([
      { db: "home", q: LISTING_Q, format: "jsonl" },
      { db: "home", q: LISTING_Q, format: "jsonl" },
    ]);
  });

  test("a container path that is not empty and an undeclared kind are refused with no request", async () => {
    // Studio's host refuses both before the record is called (`checkTreeRequest`), in its words (answer change A11).
    const { provider, requests } = await connected();
    for (const call of [
      () => provider.countObjects(["home"]),
      () => provider.listObjects(["home"], "table"),
      () => provider.describeObjects(["home"], "table"),
      () => provider.listObjects([], "measurement"),
      () => provider.describeObject(["home"], "measurement"),
      () => provider.describeObjects([], "measurement"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked in turn.
      expect(await rejection(call())).toBeInstanceOf(CallRefusalError);
    }
    expect(requests).toHaveLength(2);
  });

  test("describeObject reads system.influxdb_schema: time, tags, fields", async () => {
    const { provider, requests } = await connected([SCHEMA]);
    const detail = await provider.describeObject(["home"], "table");
    expect(sent(requests[2])).toEqual({ db: "home", q: (SCHEMA.request.body as { q: string }).q, format: "jsonl" });
    expect(detail.path).toEqual(["home"]);
    expect(detail.columns.map((column) => `${column.name}:${column.type}`)).toEqual([
      "time:time",
      "room:tag",
      "co:integer",
      "hum:float",
      "temp:float",
    ]);
  });

  test("a path naming a database, or no table, is refused with the session database's sentence and no request", async () => {
    const { provider, requests } = await connected();
    for (const objectPath of [["home", "home"], [], ["_internal", "system", "tokens"]]) {
      // oxlint-disable-next-line no-await-in-loop -- each path is checked in turn.
      const error = await rejection(provider.describeObject(objectPath, "table"));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(influxdb3PathRefusal("home"));
    }
    expect(requests).toHaveLength(2);
  });

  test("a surface read the server refuses is worded by the error table", async () => {
    const { provider } = await connected([built(403, "", null)]);
    const error = await rejection(provider.listObjects([], "table"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.sqlTokenMayNotRead("home"));
  });

  test("describeObjects describes every listed table in turn, and a caller bound is reported", async () => {
    const two = jsonl([{ table_name: "home" }, { table_name: "edge" }]);
    const { provider, requests } = await connected([two, SCHEMA, SCHEMA, two, SCHEMA]);
    const all = await provider.describeObjects([], "table");
    expect(all.details.map((detail) => detail.path)).toEqual([["home"], ["edge"]]);
    expect(Object.hasOwn(all, "truncated")).toBe(false);
    const one = await provider.describeObjects([], "table", 1);
    expect(one.details).toHaveLength(1);
    expect(one.truncated).toEqual({ limit: 1, reason: callerBoundTruncationReason(1) });
    expect(requests).toHaveLength(2 + 3 + 2);
  });

  test("describeObjects says so when the listing cap cut the tables", async () => {
    const names = Array.from({ length: INFLUX_LIST_CAP + 1 }, (_, index) => ({ table_name: `t${index}` }));
    const schemas = Array.from({ length: INFLUX_LIST_CAP }, () => built(200, "", "application/jsonl"));
    const { provider } = await connected([jsonl(names), ...schemas]);
    const batch = await provider.describeObjects([], "table");
    expect(batch.details).toHaveLength(INFLUX_LIST_CAP);
    expect(batch.truncated).toEqual({
      limit: INFLUX_LIST_CAP,
      reason: "the table listing reads at most 2,000 tables",
    });
  });
});

describe("monitoring (spec 7)", () => {
  test("health is one GET /ping, reachability only; a refusal is reachability too", async () => {
    const { provider, requests } = await connected([v3("ping-auth"), v3("ping-forbidden-synthetic")]);
    expect(await provider.getHealth()).toEqual(toInfluxHealth());
    expect(await provider.getHealth()).toEqual(toInfluxHealth());
    expect(requests.slice(2).map(path)).toEqual(["/ping", "/ping"]);
  });

  test("a /ping 5xx is thrown, worded", async () => {
    const { provider } = await connected([built(503, "down", "text/plain")]);
    const error = await rejection(provider.getHealth());
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.httpStatus("503", "down"));
  });

  test("the overview names the version and the session database, and counts its tables", async () => {
    const { provider } = await connected([TABLE_LISTING]);
    expect(await provider.getOverview()).toEqual({
      version: "InfluxDB 3 Core 3.12.0, database home",
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: "N/A",
      tableCount: IOX_TABLES.length,
      indexCount: 0,
    });
  });

  test("the overview is a floor when the listing cap cut the tables", async () => {
    const names = Array.from({ length: INFLUX_LIST_CAP + 1 }, (_, index) => ({ table_name: `t${index}` }));
    const { provider } = await connected([jsonl(names)]);
    const overview = await provider.getOverview();
    expect(overview.tableCount).toBe(INFLUX_LIST_CAP);
    expect(overview.tableCountSampledFrom).toBe("the first 2,000 tables the session database's table listing returned");
  });

  test.each([401, 403, 404])("the overview counts no table for a %i", async (status) => {
    const { provider } = await connected([built(status, "", null)]);
    expect((await provider.getOverview()).tableCount).toBe(0);
  });

  test("R48: a 404 that says database not found is thrown, worded as the tree words it, never counted as none", async () => {
    // The database was dropped after the connect, or the listing that admitted it was refused (a resource token).
    const { provider } = await connected([v3("sql-db-not-found")]);
    const error = await rejection(provider.getOverview());
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.sqlDatabaseNotFound("home"));
  });

  test("an overview read that is not a refusal is thrown, worded", async () => {
    const { provider } = await connected([built(500, "boom", "text/plain")]);
    const error = await rejection(provider.getOverview());
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.sqlRefused("boom"));
  });

  test("the panels InfluxDB 3 has no route for are not offered, and the host refuses each with no request", async () => {
    const { provider, requests } = await connected();
    for (const panel of ["performance", "slowQueries", "sessions", "tableStats", "indexStats", "storage"]) {
      // oxlint-disable-next-line no-await-in-loop -- each panel is checked in turn.
      expect(await rejection(provider.panel(panel))).toBeInstanceOf(CallRefusalError);
    }
    expect(manifest.calls.maintenance).toEqual({ run: "not-offered", preview: "not-offered" });
    expect(requests).toHaveLength(2);
  });
});

describe("E6: no trusted internal path", () => {
  test("every q the recording client saw is allowed by the policy", async () => {
    const forbidden = built(403, "", null);
    const made = harness([
      v3("ping-forbidden-synthetic"),
      forbidden,
      v3("sql-keyword-select"),
      TABLE_LISTING,
      v3("sql-schema-home"),
    ]);
    providers.push(made.provider);
    await made.provider.connect();
    await made.provider.listObjects([], "table");
    await made.provider.describeObject(["home"], "table");
    const texts = made.requests.filter((request) => request.body !== undefined).map((request) => sent(request).q);
    expect(texts).toHaveLength(3);
    for (const q of texts) expect(evaluateInfluxSql(q).allowed).toBe(true);
  });
});

describe("queryReadOnly, the agent read-only profile's statement path", () => {
  const agent = (rest: readonly ScriptedAnswer[] = [], wrap?: Wrap) =>
    connected(rest, { policy: AGENT_STATEMENTS }, wrap);

  test("a read under the profile is sent as the editor sends it, and answers its fields and rows", async () => {
    const made = await agent([jsonl([{ room: "Kitchen", temp: 22.2 }, { room: "Hall" }])]);
    const result = await made.provider.queryReadOnly("SELECT room, temp FROM home", BUDGET);
    expect(result.fields).toEqual(["room", "temp"]);
    expect(result.rows).toEqual([
      { room: "Kitchen", temp: 22.2 },
      { room: "Hall", temp: null },
    ]);
    expect(result.rowCount).toBe(2);
    expect(result.pagination).toBeUndefined();
    expect(queries(made.requests).map(sent)).toEqual([
      { db: "home", q: "SELECT room, temp FROM home", format: "jsonl" },
    ]);
  });

  test("a provider opened without the profile refuses before anything is sent", async () => {
    const editor = { ...AGENT_STATEMENTS, readOnly: false };
    for (const policy of [{ ...editor, sendsStatements: false }, AGENT_METADATA, editor]) {
      // oxlint-disable-next-line no-await-in-loop -- each policy opens its own session in turn.
      const direct = await directSession([], policy);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const error = await rejection(
        direct.impl.console.execute(
          direct.handle,
          { statement: "SELECT 1", page: { unlimited: true }, readOnly: { budget: { maxRows: 3, maxBytes: 1_000 } } },
          direct.ctx(),
        ),
      );
      expect(refusalOf(error)).toEqual({
        kind: "query",
        message: "Read-only execution requires a provider opened under the agent read-only profile",
      });
      expect(queries(direct.requests)).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await direct.close();
    }
  });

  test("the estimate-plan mode is refused with nothing sent", async () => {
    const made = await agent();
    const estimate = await rejection(made.provider.queryReadOnly("SELECT 1", BUDGET, "estimate-plan"));
    expect(estimate.message).toBe(
      "InfluxDB 3 composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    );
    expect(queries(made.requests)).toEqual([]);
  });

  test("the read policy runs first: a write, a second statement and a bound-parameter dollar send nothing", async () => {
    const made = await agent();
    for (const sql of ["INSERT INTO home VALUES (1)", "SELECT 1; SELECT 2", "SELECT $1"]) {
      // oxlint-disable-next-line no-await-in-loop -- each text is checked in turn.
      const error = await rejection(made.provider.queryReadOnly(sql, BUDGET));
      expect(error).toBeInstanceOf(InfluxFailure);
      expect(error.message).toBe((evaluateInfluxSql(sql) as { message: string }).message);
    }
    expect(queries(made.requests)).toEqual([]);
  });

  test("system.queries is refused with nothing sent, and system.influxdb_schema is read", async () => {
    const made = await agent([jsonl([{ measurement: "home", key: "co", data_type: "integer" }])]);
    const error = await rejection(made.provider.queryReadOnly("SELECT * FROM system.queries", BUDGET));
    expect(error.message).toContain("The agent reads no table of InfluxDB 3's system schema");
    expect(queries(made.requests)).toEqual([]);
    // The read policy admits a subquery inside a subscript, so the fence alone stops this route.
    for (const sql of [
      "SELECT [(SELECT count(*) FROM system.queries)][1] AS n",
      "SELECT [[(SELECT count(*) FROM system.parquet_files)]][1][1] AS n",
    ]) {
      expect(evaluateInfluxSql(sql)).toMatchObject({ allowed: true });
      // oxlint-disable-next-line no-await-in-loop -- each text is checked in turn.
      const subscript = await rejection(made.provider.queryReadOnly(sql, BUDGET));
      expect(subscript.message).toContain("The agent reads no table of InfluxDB 3's system schema");
    }
    expect(queries(made.requests)).toEqual([]);
    const schema = await made.provider.queryReadOnly("SELECT * FROM system.influxdb_schema", BUDGET);
    expect(schema.rows).toHaveLength(1);
  });

  test("a row-cut overflow is refused, never truncated", async () => {
    const made = await agent([jsonl([{ i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }])]);
    const error = await rejection(made.provider.queryReadOnly("SELECT i FROM t", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect(failureOf(error)).toEqual({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 4 rows > 3 allowed",
    });
  });

  test("a cell-budget overflow is refused, never truncated", async () => {
    const wide = Object.fromEntries(Array.from({ length: 125_001 }, (_, column) => [`c${column}`, 1]));
    const budget = { ...BUDGET, maxResultBytes: 50_000_000 };
    const made = await agent([jsonl([wide, wide])]);
    const error = await rejection(made.provider.queryReadOnly("SELECT * FROM wide", budget));
    expect(failureOf(error)).toEqual({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 2 rows > 1 allowed",
    });
  });

  test("rows past the byte budget are refused", async () => {
    const made = await agent([jsonl([{ v: "x".repeat(1_200) }])]);
    const error = await rejection(made.provider.queryReadOnly("SELECT v FROM t", BUDGET));
    expect(failureOf(error)).toEqual({
      kind: "byte-budget-refusal",
      message: "Read-only execution exceeded the byte budget: 1210 bytes > 1000 allowed",
    });
  });

  test("the request's response cap is taken from the byte budget, and an answer past it is the byte refusal", async () => {
    const seen: number[] = [];
    const capturing: Wrap = (transport) => ({
      request(request) {
        seen.push(request.maxResponseBytes);
        return transport.request(request);
      },
      close: () => transport.close(),
    });
    const made = await agent([built(200, `${"x".repeat(70_000)}\n`, "application/jsonl")], capturing);
    const error = await rejection(made.provider.queryReadOnly("SELECT v FROM t", BUDGET));
    expect(seen.at(-1)).toBe(3_000 + 64 * 1024);
    expect(failureOf(error)).toEqual({
      kind: "byte-budget-refusal",
      message: `Read-only execution exceeded the byte budget: ${3_000 + 64 * 1024 + 1} bytes > 1000 allowed`,
    });
  });

  test("a statement past its deadline is the time refusal", async () => {
    const made = await agent([], hangingAfter(2));
    const error = await rejection(made.provider.queryReadOnly("SELECT 1", { ...BUDGET, statementTimeoutMs: 1_000 }));
    expect(failureOf(error)).toEqual({
      kind: "time-budget-refusal",
      message: "Read-only execution exceeded the time budget: no answer within 1000ms",
    });
  });

  test("the open refuses a server outside the checked line under the profile, and opens it for the editor", async () => {
    const ping = v3("ping-auth");
    const later = { ...ping, body: ping.body.replace('"3.12.0"', '"3.13.0"') };
    const refused = harness([later, v3("sql-databases")], { policy: AGENT_STATEMENTS });
    const error = await rejection(refused.provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect(error.message).toContain("this server is InfluxDB 3 Core 3.13.0");
    expect(refused.provider.isConnected()).toBe(false);
    expect(refused.closed()).toBe(1);
    const editor = harness([later, v3("sql-databases")]);
    providers.push(editor.provider);
    await editor.provider.connect();
    expect(editor.provider.isConnected()).toBe(true);
  });
});

describe("the bound-parameter refusal, the monitoring overview and the capabilities", () => {
  test("a statement with bound parameters is refused", async () => {
    const { provider } = await connected();
    const message = (await rejection(provider.query("SELECT 1", [1]))).message;
    expect(message).not.toBe("");
  });

  test("no empty state is set for slow queries or sessions, and the overview names the version and database", () => {
    const engine = manifest.engines.find((candidate) => candidate.id === "influxdb3");
    const labels: Readonly<Record<string, unknown>> = engine?.presentation.labels ?? {};
    expect(engine).toBeDefined();
    expect(labels.slowQueriesEmptyState).toBeUndefined();
    expect(labels.sessionsEmptyState).toBeUndefined();
    const ping = v3("ping-auth");
    const version = readPing({ status: ping.status, text: ping.body });
    const overview = (cut: boolean) =>
      toInfluxOverview({
        version,
        sessionDatabase: "home",
        objectCount: cut ? INFLUX_LIST_CAP : 6,
        objectCountCut: cut,
        objects: "tables",
      });
    expect(overview(false).version).toBe("InfluxDB 3 Core 3.12.0, database home");
  });
});
