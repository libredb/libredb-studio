/**
 * The record on the `influxdb3` engine (InfluxDB spec 5.2, 6.2, 7): the SQL session an `influxdb3` open builds, driven
 * through the served record (`served.ts`) over the real route-table client and a recording transport, so every request
 * the session would put on the wire is seen and answered from a 3.12.0 Core capture or from an answer built here in
 * the shape the captures show. These titles hold the session's own rules, each the legacy InfluxDB 3 provider's: the
 * open's sequence, the read policy before every console text, the agent's fence before every agent text, the budgets
 * refused rather than cut, the tree over the session database, the monitoring reads, and the engine's own limiter
 * table. The legacy provider's titles are replayed through the record in their own file.
 *
 * `mock.module()` is not used, and no case waits on a timer: a held request raises a signal when it reaches the
 * transport.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { InfluxTransportFactory } from "../../src/client";
import { INFLUX_LIMITER_OPTIONS } from "../../src/connection-options";
import { INFLUX_ERROR_SENTENCES } from "../../src/errors";
import {
  ExecutionProfileError,
  InfluxFailure,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
} from "../../src/kinds";
import { toInfluxHealth } from "../../src/monitoring";
import { influxdbProviderImpl } from "../../src/provider";
import { agentResponseCap } from "../../src/sql-agent-read";
import { evaluateInfluxSql } from "../../src/sql-policy";
import { passThroughEgress } from "../helpers/egress";
import { type InfluxCapture, loadInfluxCapture } from "../helpers/fixtures";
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

const v3 = (name: string): InfluxCapture => loadInfluxCapture("3.12.0-core", name);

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

/** The implementation over a recording transport whose closes are counted. */
function wired(script: readonly ScriptedAnswer[], wrap: Wrap = (transport) => transport) {
  const wire = recordingInfluxTransport(script);
  let closed = 0;
  const factory: InfluxTransportFactory = (options) => {
    const inner = wrap(wire.factory(options), options);
    return {
      request: (request) => inner.request(request),
      close() {
        closed += 1;
        inner.close();
      },
    };
  };
  return { factory, requests: wire.requests, closed: () => closed };
}

interface Harness {
  readonly provider: ServedProvider;
  readonly requests: RecordedInfluxRequest[];
  readonly closed: () => number;
}

/** One `influxdb3` connection of `opening` to a served record of its own over a recording transport. */
function harness(script: readonly ScriptedAnswer[], opening: Opening = {}, wrap?: Wrap): Harness {
  const wire = wired(script, wrap);
  const record = served(implOver(wire.factory));
  const provider = servedProvider(
    { engine: "influxdb3", ...opening, connection: { ...CONNECTION, ...opening.connection } },
    record,
  );
  return { provider, requests: wire.requests, closed: wire.closed };
}

const providers: ServedProvider[] = [];

/** A provider connected to the seeded server with Database `home`, `rest` answering what follows the connect. */
async function connected(rest: readonly ScriptedAnswer[] = [], opening: Opening = {}, wrap?: Wrap) {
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

/**
 * The contract kind and the words of a failure the served helper rethrew as the package's own (the cause `toThrown`
 * installed); the record's own refusal, read on the implementation directly, is read with `refusalOf`.
 */
function failureOf(error: Error): { readonly kind: string; readonly message: string } {
  if (!(error instanceof InfluxFailure)) throw new Error(`expected the package's failure, got ${error.name}`);
  return { kind: error.kind, message: error.message };
}

const path = (request: RecordedInfluxRequest): string => new URL(request.url).pathname;
const sent = (request: RecordedInfluxRequest): Record<string, string> => JSON.parse(request.body as string);
const queries = (requests: readonly RecordedInfluxRequest[]) =>
  requests.filter((request) => path(request) === "/api/v3/query_sql");

/**
 * A transport that answers the first `answered` requests from the recording one and then holds every request until
 * its signal aborts, failing as the SDK's transport fails an aborted request; `reached` resolves once `count` requests
 * are held, which is the signal a test waits on.
 */
function holdingAfter(answered: number): Wrap & { readonly reached: (count: number) => Promise<void> } {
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
    reached: (count: number) =>
      held() >= count ? Promise.resolve() : new Promise<void>((done) => waiters.push({ count, done })),
  });
}

describe("the open", () => {
  test("an influxdb3 open reads /ping, then the database listing, under the Bearer header, and opens the session database", async () => {
    const { provider, requests } = await connected([TABLE_LISTING]);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET http://127.0.0.1:8181/ping",
      "GET http://127.0.0.1:8181/api/v3/configure/database?format=json",
    ]);
    expect(requests[0].headers).toEqual({ authorization: `Bearer ${token}` });
    expect((await provider.getOverview()).version).toBe("InfluxDB 3 Core 3.12.0, database home");
  });

  test("a Database the listing does not name is refused, and the client is closed", async () => {
    const made = harness([...CONNECT], { connection: { database: "gone" } });
    const error = await rejection(made.provider.connect());
    expect(failureOf(error)).toEqual({ kind: "connection", message: S.sqlDatabaseNotFound("gone") });
    expect(made.closed()).toBe(1);
  });

  test("a listing the token may not read leaves the field to a one-row SELECT 1 on that database", async () => {
    const forbidden = built(403, '{"error":"forbidden"}');
    const made = harness([v3("ping-auth"), forbidden, jsonl([{ "Int64(1)": 1 }])]);
    await made.provider.connect();
    providers.push(made.provider);
    expect(made.requests.map(path)).toEqual(["/ping", "/api/v3/configure/database", "/api/v3/query_sql"]);
    expect(sent(made.requests[2])).toEqual({ db: "home", q: "SELECT 1", format: "jsonl" });
  });

  test("the agent's open refuses a server outside the checked line before the listing; the editor's opens it", async () => {
    const ping = v3("ping-auth");
    const later = { ...ping, body: ping.body.replace('"3.12.0"', '"3.13.0"') };
    const refused = harness([later, v3("sql-databases")], { policy: AGENT_STATEMENTS });
    const error = await rejection(refused.provider.connect());
    expect(failureOf(error).kind).toBe("execution-profile");
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_UNSUPPORTED_TARGET");
    expect(error.message).toContain("this server is InfluxDB 3 Core 3.13.0");
    expect(refused.requests.map(path)).toEqual(["/ping"]);
    expect(refused.closed()).toBe(1);
    const editor = harness([later, v3("sql-databases")]);
    await editor.provider.connect();
    providers.push(editor.provider);
    expect(editor.provider.isConnected()).toBe(true);
  });
});

describe("the console", () => {
  test("a statement is sent with the session database as db, in a JSON body of db, q and format, and answers its grid", async () => {
    const preview = v3("sql-preview-home");
    const q = (preview.request.body as { q: string }).q;
    const { provider, requests } = await connected([preview]);
    const result = await provider.query(q);
    const request = requests.at(-1) as RecordedInfluxRequest;
    expect(`${request.method} ${request.url}`).toBe("POST http://127.0.0.1:8181/api/v3/query_sql");
    expect(request.body).toBe(JSON.stringify({ db: "home", q, format: "jsonl" }));
    expect(result.fields).toEqual(["co", "hum", "room", "temp", "time"]);
    expect(result.rows).toEqual([{ co: 26, hum: 36.4, room: "Kitchen", temp: 22.2, time: "2026-10-04T01:50:41" }]);
  });

  test("the read policy runs on every console text, and what it refuses sends nothing", async () => {
    const { provider, requests } = await connected();
    for (const text of ["DROP TABLE home", "SELECT 1; SELECT 2", "SELECT $1", "SELECT 1 AS x INTO y", ""]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked in turn.
      const error = await rejection(provider.query(text));
      expect(error).toBeInstanceOf(QueryError);
      expect(failureOf(error)).toEqual({
        kind: "query",
        message: (evaluateInfluxSql(text) as { message: string }).message,
      });
    }
    expect(requests).toHaveLength(2);
  });

  test("the record refuses bound parameters itself, sending nothing, and an empty list binds nothing", async () => {
    const wire = wired([...CONNECT, jsonl([{ x: 1 }])]);
    const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
    const { handle } = await impl.open(openContext({ engine: "influxdb3", connection: CONNECTION }));
    const ctx = () => ({ ...callContext(), socketEgress: passThroughEgress() });
    const error = await rejection(
      impl.console.execute(handle, { statement: "SELECT 1", params: [1], page: { unlimited: true } }, ctx()),
    );
    expect(refusalOf(error)).toEqual({
      kind: "query",
      message: "Studio does not send bound parameters; write the value in the statement.",
    });
    expect(queries(wire.requests)).toEqual([]);
    const answer = await impl.console.execute(
      handle,
      { statement: "SELECT 1 AS x", params: [], page: { unlimited: true } },
      ctx(),
    );
    expect(answer.results).toHaveLength(1);
    await impl.close(handle, ctx());
  });

  test("a run is cancelled by its run id, and an unknown id answers false", async () => {
    const holding = holdingAfter(2);
    const { provider } = await connected([], {}, holding);
    const run = rejection(provider.query("SELECT * FROM home", undefined, "q-1"));
    await holding.reached(1);
    expect(await provider.cancelQuery("q-1")).toBe(true);
    expect(await run).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("q-unknown")).toBe(false);
  });

  test("the session takes its permits from InfluxDB 3's limiter table, not InfluxQL's", async () => {
    const { perEngine } = INFLUX_LIMITER_OPTIONS;
    // One implementation: an InfluxQL open (three requests) and an InfluxDB 3 open (two) are answered from the script,
    // every later InfluxQL request is held, and an InfluxDB 3 statement is answered at once.
    const holding = holdingAfter(5);
    const wire = wired(
      [
        loadInfluxCapture("1.13.1", "ping-anon"),
        loadInfluxCapture("1.13.1", "health-anon"),
        loadInfluxCapture("1.13.1", "show-databases-admin"),
        ...CONNECT,
      ],
      (transport, options) => {
        const held = holding(transport, options);
        return {
          request(request) {
            if (new URL(request.url).pathname !== "/api/v3/query_sql") return held.request(request);
            const answer = jsonl([{ x: 1 }]);
            return Promise.resolve({
              status: 200,
              contentType: answer.contentType,
              retryAfter: null,
              text: answer.body,
            });
          },
          close: () => held.close(),
        };
      },
    );
    const record = served(implOver(wire.factory));
    const influxql = servedProvider({ connection: { host: "127.0.0.1", port: 8086, database: "home" } }, record);
    // A second's deadline: a statement that waited for a slot of InfluxQL's table would fail as a timeout.
    const sql = servedProvider({ engine: "influxdb3", connection: CONNECTION, queryTimeout: 1_000 }, record);
    await influxql.connect();
    await sql.connect();
    providers.push(influxql, sql);
    const runs = Array.from({ length: perEngine }, (_, run) =>
      rejection(influxql.query("SELECT * FROM m", undefined, `q-${run}`)),
    );
    await holding.reached(perEngine);
    // Every slot of InfluxQL's table is taken; the InfluxDB 3 statement is sent at once.
    expect((await sql.query("SELECT 1 AS x")).rows).toEqual([{ x: 1 }]);
    for (let run = 0; run < perEngine; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      expect(await influxql.cancelQuery(`q-${run}`)).toBe(true);
    }
    await Promise.all(runs);
  });
});

describe("the agent's read", () => {
  const agent = (rest: readonly ScriptedAnswer[] = [], wrap?: Wrap) =>
    connected(rest, { policy: AGENT_STATEMENTS }, wrap);

  test("a session not opened for the agent's statements and the estimating plan are refused, sending nothing", async () => {
    // Studio's host refuses a read-only execute on a session not opened for it; the record refuses it too, as the
    // legacy provider did, which only a call on the implementation directly reaches.
    const editor = await connected();
    expect(await rejection(editor.provider.queryReadOnly("SELECT 1", BUDGET))).not.toBeInstanceOf(InfluxFailure);
    const wire = wired([...CONNECT, ...CONNECT]);
    const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
    for (const policy of [undefined, AGENT_METADATA]) {
      // oxlint-disable-next-line no-await-in-loop -- each policy opens its own session in turn.
      const { handle } = await impl.open(openContext({ engine: "influxdb3", connection: CONNECTION, policy }));
      const ctx = { ...callContext(), socketEgress: passThroughEgress() };
      const readOnly = { budget: { maxRows: 10, maxBytes: 1000 } };
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const notAgent = await rejection(
        impl.console.execute(handle, { statement: "SELECT 1", page: { unlimited: true }, readOnly }, ctx),
      );
      expect(refusalOf(notAgent)).toEqual({
        kind: "query",
        message: "Read-only execution requires a provider opened under the agent read-only profile",
      });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await impl.close(handle, ctx);
    }
    expect(queries(wire.requests)).toEqual([]);
    const made = await agent();
    const estimate = await rejection(made.provider.queryReadOnly("SELECT 1", BUDGET, "estimate-plan"));
    expect(failureOf(estimate)).toEqual({
      kind: "query",
      message: "InfluxDB 3 composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    });
    expect(queries(editor.requests)).toEqual([]);
    expect(queries(made.requests)).toEqual([]);
  });

  test("the read policy and then the system schema fence run before anything is sent", async () => {
    const made = await agent([jsonl([{ measurement: "home", key: "co", data_type: "integer" }])]);
    for (const sql of ["INSERT INTO home VALUES (1)", "SELECT 1; SELECT 2", "SELECT $1"]) {
      // oxlint-disable-next-line no-await-in-loop -- each text is checked in turn.
      const error = await rejection(made.provider.queryReadOnly(sql, BUDGET));
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect(failureOf(error)).toEqual({
        kind: "refused-before-send",
        message: (evaluateInfluxSql(sql) as { message: string }).message,
      });
    }
    // The read policy admits a subquery inside a subscript, so the fence alone stops this route.
    for (const sql of ["SELECT * FROM system.queries", "SELECT [(SELECT count(*) FROM system.queries)][1] AS n"]) {
      // oxlint-disable-next-line no-await-in-loop -- each text is checked in turn.
      const error = await rejection(made.provider.queryReadOnly(sql, BUDGET));
      expect(failureOf(error).kind).toBe("refused-before-send");
      expect(error.message).toContain("The agent reads no table of InfluxDB 3's system schema");
    }
    expect(queries(made.requests)).toEqual([]);
    const schema = await made.provider.queryReadOnly("SELECT * FROM system.influxdb_schema", BUDGET);
    expect(schema.rows).toHaveLength(1);
    expect(sent(queries(made.requests)[0])).toEqual({
      db: "home",
      q: "SELECT * FROM system.influxdb_schema",
      format: "jsonl",
    });
  });

  test("the response cap is taken from the byte budget, and a result past the row budget is refused, never cut", async () => {
    const caps: number[] = [];
    const capturing: Wrap = (transport) => ({
      request(request) {
        caps.push(request.maxResponseBytes);
        return transport.request(request);
      },
      close: () => transport.close(),
    });
    const made = await agent([jsonl([{ i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }])], capturing);
    const error = await rejection(made.provider.queryReadOnly("SELECT i FROM t", BUDGET));
    expect(caps.at(-1)).toBe(agentResponseCap(BUDGET));
    expect(failureOf(error)).toEqual({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 4 rows > 3 allowed",
    });
  });

  test("an answer past the response cap is the byte budget's refusal", async () => {
    const made = await agent([built(200, `${"x".repeat(70_000)}\n`, "application/jsonl")]);
    const error = await rejection(made.provider.queryReadOnly("SELECT v FROM t", BUDGET));
    expect(failureOf(error)).toEqual({
      kind: "byte-budget-refusal",
      message: `Read-only execution exceeded the byte budget: ${agentResponseCap(BUDGET) + 1} bytes > 1000 allowed`,
    });
  });

  test("a write the planner refuses reaches the caller as a statement refusal in the server's words", async () => {
    // The policy refuses every captured write before sending, so the planner's answer is replayed behind a read.
    const made = await agent([v3("write-refusal/insert-values")]);
    const error = await rejection(made.provider.queryReadOnly("SELECT 1", BUDGET));
    expect(failureOf(error).kind).toBe("query");
    expect(error.message).toContain("DML not supported: Insert Into");
  });
});

describe("the tree and the monitoring reads", () => {
  test("no container is offered and nothing is sent: the session database has no container node", async () => {
    const { provider, requests } = await connected();
    expect(await provider.listContainers()).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  test("the iox tables of the session database are listed and counted, each catalog text one the policy allows", async () => {
    const { provider, requests } = await connected([TABLE_LISTING, TABLE_LISTING]);
    expect((await provider.listObjects([], "table")).map((table) => table.name)).toEqual(IOX_TABLES);
    expect(await provider.countObjects([])).toEqual({ table: { count: IOX_TABLES.length } });
    for (const request of queries(requests)) {
      expect(sent(request).db).toBe("home");
      expect(evaluateInfluxSql(sent(request).q).allowed).toBe(true);
    }
  });

  test("a table is described from system.influxdb_schema, and every listed table in turn", async () => {
    const schema = v3("sql-schema-home");
    const { provider } = await connected([schema, jsonl([{ table_name: "home" }]), schema]);
    const detail = await provider.describeObject(["home"], "table");
    expect(detail.columns.map((column) => column.name)).toEqual(["time", "room", "co", "hum", "temp"]);
    const many = await provider.describeObjects([], "table");
    expect(many.details.map((one) => one.path)).toEqual([["home"]]);
    expect(Object.hasOwn(many, "truncated")).toBe(false);
  });

  test("health is one GET /ping, reachability only, and a /ping 5xx is thrown, worded", async () => {
    const { provider, requests } = await connected([v3("ping-auth"), built(503, "down", "text/plain")]);
    expect(await provider.getHealth()).toEqual(toInfluxHealth());
    expect(requests.map(path).slice(2)).toEqual(["/ping"]);
    expect(failureOf(await rejection(provider.getHealth()))).toEqual({
      kind: "query",
      message: S.httpStatus("503", "down"),
    });
  });

  test("a table listing the server refuses counts none in the overview; a 404 that says database not found is thrown", async () => {
    const forbidden = built(403, '{"error":"forbidden"}');
    const { provider } = await connected([forbidden, v3("sql-db-not-found")]);
    expect((await provider.getOverview()).tableCount).toBe(0);
    expect((await rejection(provider.getOverview())).message).toBe(S.sqlDatabaseNotFound("home"));
  });
});

describe("one session per engine", () => {
  test("each engine's session is read by its own engine's calls alone", async () => {
    const wire = wired([
      loadInfluxCapture("1.13.1", "ping-anon"),
      loadInfluxCapture("1.13.1", "health-anon"),
      loadInfluxCapture("1.13.1", "show-databases-admin"),
      ...CONNECT,
      jsonl([{ x: 1 }]),
      loadInfluxCapture("1.13.1", "show-databases-admin"),
    ]);
    const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
    const influxql = await impl.open(openContext({ connection: { host: "127.0.0.1", port: 8086 } }));
    const sql = await impl.open(openContext({ engine: "influxdb3", connection: CONNECTION }));
    expect((influxql.handle as { kind: string }).kind).toBe("influxql");
    expect((sql.handle as { kind: string }).kind).toBe("sql");
    const ctx = { ...callContext(), socketEgress: passThroughEgress() };
    await impl.console.execute(sql.handle, { statement: "SELECT 1 AS x", page: { unlimited: true } }, ctx);
    expect(path(wire.requests.at(-1) as RecordedInfluxRequest)).toBe("/api/v3/query_sql");
    await impl.console.execute(influxql.handle, { statement: "SHOW DATABASES", page: { unlimited: true } }, ctx);
    expect(path(wire.requests.at(-1) as RecordedInfluxRequest)).toBe("/query");
    await impl.close(influxql.handle, ctx);
    await impl.close(sql.handle, ctx);
  });
});
