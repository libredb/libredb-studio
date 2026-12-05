/**
 * The Databend provider's calls (design 2.3, 2.4, 3.10, 3.12, 6.4): the composition of the package's modules, driven
 * end to end over a fake query server that stands where the SDK's text transport stands.
 *
 * The fake answers each statement POST for the ids the request carries (`wireIds`), as Databend answers our own
 * statement, so every request goes through the real HTTP transport, the real answer reader and the real decoder.
 * Time is injected (`transportDeps`): a surface or close deadline fires only when a test fires it, and a call's own
 * deadline only when a test aborts the call's signal with a `TimeoutError`, as Studio's host does at the deadline, so
 * no test waits on a real timer; the only real wait is a zero-length yield while concurrent calls settle.
 *
 * Moved from Studio's tests/unit/db/databend/provider.test.ts with the provider, which drove the legacy class. The
 * titles that read what the manifest now states (the capabilities, the labels, the billed compute of a Warehouse or a
 * Databend Cloud host, the dialog's label, Explain's format), Studio's export writer and import dialog, and the
 * lifecycle a host owns (a call before any open, a second connect) stayed with Studio or left with it: the manifest's
 * own test holds the declaration, and Studio's billed compute reader is tested in Studio.
 *
 * Every session a test opens is closed after it, so no permit of the process-wide `databend` limiter is left held for
 * the next test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type {
  CallContext,
  ExecuteAnswer,
  MonitoringPanelAnswer,
  OpenAnswer,
  ProviderImpl,
  TreeAnswerOf,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import { DATABEND_ANSWER_SENTENCES } from "../../src/answer";
import { DATABEND_ERROR_SENTENCES } from "../../src/errors";
import {
  DATABEND_DEFAULT_SESSION_LIMIT,
  DATABEND_MONITORING_SENTENCES,
  databendSessionsSql,
  databendSlowQueriesSql,
} from "../../src/introspect";
import { DATABEND_OBJECT_SENTENCES, DATABEND_SURFACE_ROW_CUT, DATABEND_VERSION_SQL } from "../../src/objects";
import { DATABEND_PROVIDER_SENTENCES, type DatabendSession, databendProviderImpl } from "../../src/provider";
import {
  globalSettingsChangedWarning,
  ROLE_NOT_CARRIED,
  SETTINGS_NOT_CARRIED,
  TEMP_TABLES_DROPPED,
  TRANSACTION_ENDED,
  TRANSACTION_MAY_STAY_OPEN,
  USE_NOT_CARRIED,
} from "../../src/session";
import { DATABEND_MULTIPLE_STATEMENTS } from "../../src/sql-text";
import { DatabendError, TransportError } from "../../src/transport";
import {
  answerBody,
  runSignal,
  scriptedNodeTransport,
  TEST_USER,
  testCallContext,
  testOpenContext,
  transportDeps,
  wireIds,
} from "../helpers/fake-transport";

// ============================================================================
// A fake query server
// ============================================================================

/** What one answer of the fake carries beside the ids, or a reply of its own, or no answer until the abort. */
type Fields = Record<string, unknown>;
type Reply = Fields | { readonly reply: TextResponse } | "hang";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly sql?: string;
  readonly queryId: string;
}

/** The text transport's failure for an aborted signal, as `tests/helpers/fake-transport.ts` words it. */
function abortFailure(signal: AbortSignal): TransportError {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? new TransportError("timeout", "The request did not finish within its time limit")
    : new TransportError("aborted", "The request was cancelled");
}

/**
 * The statements the surfaces send for the plain names this file uses, written out: `objects.test.ts` and
 * `introspect.test.ts` hold each surface to its text, and this file holds the provider to sending it.
 */
const DEMO = "FROM `default`.system.tables WHERE catalog = 'default' AND database = 'libredb_demo'";
const BASE_TABLES =
  "FROM default.system.tables WHERE catalog = 'default' AND table_type = 'BASE TABLE' AND database NOT IN ('system', 'information_schema')";
const SQL = {
  authType: `SELECT auth_type FROM default.system.users WHERE name = '${TEST_USER}'`,
  catalogs: "SELECT name AS catalog_name FROM system.catalogs ORDER BY name",
  databases: (catalog: string) =>
    `SELECT name AS database_name FROM \`${catalog}\`.system.databases WHERE catalog = '${catalog}' AND name NOT IN ('system', 'information_schema') ORDER BY name`,
  counts:
    "SELECT kind, count(*) AS object_count FROM (SELECT CASE table_type WHEN 'BASE TABLE' THEN 'table' WHEN 'VIEW' THEN 'view' WHEN 'MATERIALIZED VIEW' THEN 'materialized_view' WHEN 'DYNAMIC TABLE' THEN 'dynamic_table' ELSE concat('unknown:', table_type) END AS kind " +
    `${DEMO}) AS objects GROUP BY kind`,
  views: `SELECT name AS object_name, num_rows, data_compressed_size, comment ${DEMO} AND table_type = 'VIEW' ORDER BY name`,
  columns: (object: string) =>
    `SELECT name AS column_name, data_type, is_nullable, default_kind, default_expression, comment FROM \`default\`.system.columns WHERE database = 'libredb_demo' AND \`table\` = '${object}'`,
  materializedSource: (object: string) => `SHOW CREATE MATERIALIZED VIEW \`default\`.\`libredb_demo\`.\`${object}\``,
  overviewVersion: "SELECT version() AS server_version",
  overviewTables: `SELECT count(*) AS table_count, sum(data_compressed_size) AS compressed_bytes, sum(index_size) AS index_bytes ${BASE_TABLES}`,
  activeQueries:
    "SELECT current_query_id AS query_id, count(*) OVER () AS running FROM default.system.processes WHERE command = 'Query' ORDER BY created_time DESC LIMIT 500",
  indexCount: "SELECT count(*) AS index_count FROM default.system.indexes",
  tableStats: (database: string) =>
    `SELECT database AS schema_name, name AS table_name, num_rows, data_compressed_size, index_size ${BASE_TABLES} AND database = '${database}' ORDER BY data_compressed_size DESC`,
  indexStats:
    "SELECT database AS schema_name, `table` AS table_name, name AS index_name, `type` AS index_type, definition FROM default.system.indexes ORDER BY database, `table`, name",
  storage: `SELECT database AS database_name, sum(data_compressed_size) AS compressed_bytes, sum(index_size) AS index_bytes ${BASE_TABLES} GROUP BY database ORDER BY database`,
  kill: (pid: string) => `KILL QUERY '${pid}'`,
};

const EMPTY_OK: TextResponse = { status: 200, contentType: "application/json", retryAfter: null, text: "{}" };

const column = (name: string, type = "String") => ({ name, type });

/** The answers an open reads: the probe, the `auth_type` caution, and the default catalog's databases. */
function connectAnswer(sql: string): Reply | undefined {
  if (sql === DATABEND_VERSION_SQL) return { schema: [column("server_version")], data: [["v1.2.951-nightly"]] };
  if (sql === SQL.authType) return { schema: [column("auth_type")], data: [["sha256_password"]] };
  if (sql === SQL.databases("default")) {
    return { schema: [column("database_name")], data: [["default"], ["libredb_demo"]] };
  }
  return undefined;
}

interface FakeServer {
  readonly factory: (options: TextTransportOptions) => TextTransport;
  readonly requests: Seen[];
  /** What happened, in order: every request as `METHOD path`, and every hang an abort ended as `aborted path`. */
  readonly events: string[];
  /** Statement POSTs whose answer has not arrived yet, and the most there ever were at once. */
  inflight: number;
  maxInflight: number;
  built: number;
  sqls(): string[];
}

/**
 * `answer` decides each statement POST by its text (the open's reads answer as above unless it says otherwise);
 * `page` decides each page GET, which hangs by default. A ROLLBACK answers that the transaction ended; a kill, a final
 * and a logout answer 200 unless `close` says otherwise, later when it answers a promise, or never when it hangs.
 */
function fakeDatabend({
  answer = () => ({}),
  page = () => "hang",
  close = () => EMPTY_OK,
  rollback = { txn_state: "AutoCommit" },
}: {
  readonly answer?: (sql: string) => Reply | Promise<Reply>;
  readonly page?: (path: string, queryId: string) => Reply | Promise<Reply>;
  readonly close?: (path: string) => TextResponse | Promise<TextResponse> | "hang";
  /** The session fields a ROLLBACK answers with. */
  readonly rollback?: Fields;
} = {}): FakeServer {
  const server: FakeServer = {
    factory: (options) => {
      server.built += 1;
      return {
        async request(request: TextRequest): Promise<TextResponse> {
          if (request.signal.aborted) throw abortFailure(request.signal);
          const path = new URL(request.url).pathname;
          const headers = { ...options.headers, ...request.headers };
          const sql = request.body === undefined ? undefined : (JSON.parse(request.body) as { sql?: string }).sql;
          const ids = wireIds(headers);
          server.requests.push({
            method: request.method,
            path,
            ...(sql === undefined ? {} : { sql }),
            queryId: ids.queryId,
          });
          server.events.push(`${request.method} ${path}`);
          const queryId = path.split("/")[3] ?? ids.queryId;
          let decided: Reply | Promise<Reply>;
          if (request.method === "POST" && path === "/v1/query" && sql === "ROLLBACK") {
            decided = { session: { ...(answerBody({}).session as Fields), ...rollback } };
          } else if (request.method === "POST" && path === "/v1/query") {
            decided = answer(sql as string);
          } else if (path.includes("/page/")) {
            decided = page(path, queryId);
          } else {
            const closed = close(path);
            decided = closed === "hang" ? closed : Promise.resolve(closed).then((reply) => ({ reply }));
          }
          const statement = request.method === "POST";
          if (statement) {
            server.inflight += 1;
            server.maxInflight = Math.max(server.maxInflight, server.inflight);
          }
          let abort = () => {};
          const aborted = new Promise<never>((_resolve, reject) => {
            abort = () => {
              server.events.push(`aborted ${path}`);
              reject(abortFailure(request.signal));
            };
            request.signal.addEventListener("abort", abort, { once: true });
          });
          // A request that is answered never reads the abort's rejection.
          aborted.catch(() => {});
          try {
            const reply = await Promise.race([Promise.resolve(decided), aborted]);
            if (reply === "hang") return await aborted;
            // `Fields` is any record, so the narrowing cannot tell a reply of its own from fields named `reply`.
            if ("reply" in reply) return (reply as { readonly reply: TextResponse }).reply;
            const body = answerBody({ id: queryId, session_id: ids.sessionId, ...reply });
            // The placeholders `PAGE` and `FINAL` stand for this statement's own links.
            if (body.next_uri === "PAGE") body.next_uri = `/v1/query/${queryId}/page/1`;
            if (body.next_uri === "FINAL") body.next_uri = `/v1/query/${queryId}/final`;
            return { status: 200, contentType: "application/json", retryAfter: null, text: JSON.stringify(body) };
          } finally {
            request.signal.removeEventListener("abort", abort);
            if (statement) server.inflight -= 1;
          }
        },
        close() {},
      };
    },
    requests: [],
    events: [],
    inflight: 0,
    maxInflight: 0,
    built: 0,
    sqls: () => server.requests.flatMap((request) => (request.sql === undefined ? [] : [request.sql])),
  };
  return server;
}

/** The rows of each page Studio asks for (`max_rows_per_page`), which a page of Databend never exceeds. */
const PAGE_ROWS = 10_000;

/**
 * One statement's rows as Databend sends them: at most a page in each answer, the first in the POST's answer and each
 * next one at the page its link names, the last pointing at the final link. `first` is the POST's answer, `page` the
 * fake's page reply.
 */
function paged(schema: readonly unknown[], rows: readonly unknown[][]) {
  const pages = Math.ceil(rows.length / PAGE_ROWS);
  const slice = (n: number) => rows.slice(n * PAGE_ROWS, (n + 1) * PAGE_ROWS);
  return {
    first: { schema, data: slice(0), next_uri: pages > 1 ? "PAGE" : "FINAL" } as Fields,
    page: (path: string, queryId: string): Reply => {
      const n = Number(path.split("/").at(-1));
      const next = n + 1 < pages ? `/v1/query/${queryId}/page/${n + 1}` : `/v1/query/${queryId}/final`;
      return { schema, data: slice(n), next_uri: next };
    },
  };
}

/** A fake whose statements answer `answers` first and the open's reads otherwise. */
function withConnect(answers: (sql: string) => Reply | Promise<Reply> | undefined = () => undefined) {
  return (sql: string): Reply | Promise<Reply> => answers(sql) ?? connectAnswer(sql) ?? {};
}

// ============================================================================
// The record over the fake
// ============================================================================

const opened: { readonly session: DatabendSession; readonly time: ReturnType<typeof transportDeps> }[] = [];

afterEach(async () => {
  await Promise.allSettled(
    opened.splice(0).map(({ session, time }) => {
      const closing = impl().close(session, testCallContext(time.now()));
      // A close a failed test left unanswered ends on its own budget, so the close cannot hang.
      time.fire(5_000);
      return closing;
    }),
  );
});

/** The implementation with production deps, which a close reads nothing of. */
function impl(): ProviderImpl<DatabendSession> {
  return databendProviderImpl();
}

interface Harness {
  readonly record: ProviderImpl<DatabendSession>;
  readonly time: ReturnType<typeof transportDeps>;
  /** Opens a session over the test connection with `overrides`, the open's TLS settings `tls`. */
  open(): Promise<OpenAnswer<DatabendSession>>;
  /** The context of a call made now, under `signal` when it is given. */
  ctx(signal?: AbortSignal): CallContext;
}

/** The record over `fake` with injected time; `overrides` go onto the loopback test connection. */
function build(
  fake: FakeServer,
  overrides: Record<string, unknown> = {},
  { tls }: { readonly tls?: { readonly mode: "require" | "verify-system" } } = {},
): Harness {
  const time = transportDeps(scriptedNodeTransport());
  const record = databendProviderImpl({ ...time.deps, createTransport: fake.factory });
  return {
    record,
    time,
    async open() {
      const answer = await record.open(testOpenContext(time.now(), overrides, tls === undefined ? {} : { tls }));
      opened.push({ session: answer.handle, time });
      return answer;
    },
    ctx: (signal) => testCallContext(time.now(), signal === undefined ? {} : { signal }),
  };
}

/** A harness over `fake` with its session open. */
async function openOn(fake: FakeServer, overrides: Record<string, unknown> = {}) {
  const harness = build(fake, overrides);
  const { handle: session } = await harness.open();
  const { record, ctx } = harness;
  return {
    ...harness,
    session,
    /** Console execute of `sql` under the run id `runId`, in a call of its own. */
    run: (sql: string, runId?: string, signal?: AbortSignal) =>
      record.console.execute(
        session,
        { statement: sql, page: { unlimited: true }, ...(runId === undefined ? {} : { runId }) },
        ctx(signal),
      ),
    cancel: async (runId: string) =>
      (await (record.console.cancel as NonNullable<typeof record.console.cancel>)(session, { runId }, ctx())).cancelled,
    containers: async (parent?: readonly string[]) => {
      const answer = await treeOf(record)(
        session,
        { action: "containers", ...(parent === undefined ? {} : { parent }) },
        ctx(),
      );
      return (answer as TreeAnswerOf<"containers">).containers;
    },
    close: () => record.close(session, ctx()),
  };
}

/** The tree call, which the record offers. */
function treeOf(record: ProviderImpl<DatabendSession>) {
  return record.objects?.tree as NonNullable<NonNullable<ProviderImpl<DatabendSession>["objects"]>["tree"]>;
}

/** The kind a failure is raised as at the record's boundary, read from the SDK's record. */
function kindOf(error: unknown): string | undefined {
  return (error as Record<symbol, ProviderErrorRecord | undefined>)[PROVIDER_ERROR_KEY]?.kind;
}

/** What an execute answered, read whole: its columns, its rows keyed by column, its count, warnings and bound. */
async function read(answer: ExecuteAnswer) {
  const [result] = answer.results;
  const rows: unknown[][] = [];
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each batch follows the one before it.
    const batch = await result.next({ maxRows: 1_000_000, maxBytes: Number.MAX_SAFE_INTEGER, measure: () => 0 });
    rows.push(...batch.rows.map((row) => [...row]));
    if (batch.done) break;
  }
  await result.close();
  const fields = result.columns.map((columnOf) => columnOf.name);
  return {
    fields,
    rows: rows.map((row) => Object.fromEntries(fields.map((name, position) => [name, row[position]]))),
    rowCount: result.rowCount,
    columnTypes: Object.fromEntries(result.columns.map((columnOf) => [columnOf.name, columnOf.type])),
    warnings: answer.warnings,
    boundApplied: answer.boundApplied,
    executionTimeMs: answer.executionTimeMs,
  };
}

/** Yields to the event loop until `ready()` holds; a real zero-length wait, never a deadline. */
async function until(ready: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !ready(); turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each turn yields once, then reads the condition again.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(ready()).toBe(true);
}

/** A promise a test settles later. */
function gate<T = Reply>() {
  let open: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** The 200 answer of an in-body statement error. */
function failed(code: number, message: string): Fields {
  return { state: "Failed", error: { code, message, detail: null }, schema: [], data: [] };
}

// ============================================================================
// The open (design 5.4, 6.4) [X07] [X12]
// ============================================================================

describe("the open", () => {
  test("a connection the options refuse fails the open of the config kind, before any transport or socket", async () => {
    const fake = fakeDatabend();
    const failure = await build(fake, { user: undefined, warehouse: "not a warehouse!" })
      .open()
      .catch((error: unknown) => error);
    expect(kindOf(failure)).toBe("config");
    expect((failure as Error).message).toContain("User is required");
    expect(fake.built).toBe(0);
    expect(fake.requests).toEqual([]);
  });

  test("runs the version probe, then the best-effort cautions, each under the surface deadline", async () => {
    const fake = fakeDatabend({ answer: withConnect() });
    const { open, time } = build(fake, { database: "libredb_demo" });
    const answer = await open();
    expect(fake.sqls()).toEqual([DATABEND_VERSION_SQL, SQL.databases("default"), SQL.authType]);
    expect(time.deadlines.filter((deadline) => deadline.ms === 10_000)).toHaveLength(3);
    expect(answer.cautions).toBeUndefined();
    expect(answer.engineUser).toBe(TEST_USER);
  });

  test("names a database missing from the default catalog, never one of the two it generates", async () => {
    const missing = await build(fakeDatabend({ answer: withConnect() }), { database: "nope" }).open();
    expect(missing.cautions).toEqual([{ id: "database-missing" }]);

    const generated = await build(fakeDatabend({ answer: withConnect() }), { database: "system" }).open();
    expect(generated.cautions).toBeUndefined();
  });

  test("a database read that fails is no caution and no failed open", async () => {
    const answers = withConnect((sql) => (sql === SQL.databases("default") ? failed(1063, "denied") : undefined));
    const answer = await build(fakeDatabend({ answer: answers }), { database: "libredb_demo" }).open();
    expect(answer.cautions).toBeUndefined();
  });

  test("names a no_password user from the auth_type read, and omits it when that read fails [X12]", async () => {
    const noPassword = withConnect((sql) =>
      sql === SQL.authType ? { schema: [column("auth_type")], data: [["no_password"]] } : undefined,
    );
    const named = await build(fakeDatabend({ answer: noPassword })).open();
    expect(named.cautions).toEqual([{ id: "no-password" }]);

    const refused = withConnect((sql) => (sql === SQL.authType ? failed(1063, "Permission denied") : undefined));
    const quiet = await build(fakeDatabend({ answer: refused })).open();
    expect(quiet.cautions).toBeUndefined();
  });

  test("an unverified TLS certificate with a password is a caution; without a password it is none", async () => {
    const withPassword = await build(fakeDatabend({ answer: withConnect() }), {}, { tls: { mode: "require" } }).open();
    expect(withPassword.cautions).toEqual([{ id: "unverified-tls" }]);

    const without = await build(
      fakeDatabend({ answer: withConnect() }),
      { password: undefined },
      { tls: { mode: "require" } },
    ).open();
    expect(without.cautions).toBeUndefined();
  });

  test("a refused probe fails the open of the authentication kind, and closes what it opened", async () => {
    const refusal: TextResponse = {
      status: 401,
      contentType: "application/json",
      retryAfter: null,
      text: JSON.stringify({ error: { code: 5100, message: "wrong password" } }),
    };
    const fake = fakeDatabend({ answer: () => ({ reply: refusal }) });
    const failure = await build(fake)
      .open()
      .catch((error: unknown) => error);
    expect(kindOf(failure)).toBe("authentication");
    expect((failure as Error).message).toContain(DATABEND_ERROR_SENTENCES.signInRefused);
    expect(fake.sqls()).toEqual([DATABEND_VERSION_SQL]);
  });

  test("with Warehouse set, a probe outlasting Test Connection's 10 s gives the resuming sentence [X07]", async () => {
    const fake = fakeDatabend({ answer: () => "hang" });
    const { open, time } = build(fake, { warehouse: "wh-1" });
    const connecting = open().catch((error: unknown) => error);
    await until(() => fake.requests.length === 1);
    time.fire(10_000);
    const failure = await connecting;
    // The connection kind, so Test Connection shows the sentence itself (GAP-CL-1).
    expect(kindOf(failure)).toBe("connection");
    expect((failure as Error).message).toBe(DATABEND_ERROR_SENTENCES.resuming("wh-1", "10"));
  });

  test("an older Cloud host names its warehouse in the resuming sentence, and only Warehouse is sent as the header", async () => {
    const cloud = { host: "tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com", port: 443 };
    const probe = async (overrides: Record<string, unknown>) => {
      const fake = fakeDatabend({ answer: () => "hang" });
      const headers: Partial<Record<string, string>>[] = [];
      const watched: FakeServer = {
        ...fake,
        factory: (options) => {
          headers.push({ ...options.headers });
          return fake.factory(options);
        },
      };
      const { open, time } = build(watched, { ...cloud, ...overrides }, { tls: { mode: "verify-system" } });
      const connecting = open().catch((error: unknown) => error);
      await until(() => fake.requests.length === 1);
      time.fire(10_000);
      const failure = await connecting;
      expect(headers).toHaveLength(1);
      return { kind: kindOf(failure), message: (failure as Error).message, header: headers[0]["x-databend-warehouse"] };
    };
    expect(await probe({})).toEqual({
      kind: "connection",
      message: DATABEND_ERROR_SENTENCES.resuming("eric", "10"),
      header: undefined,
    });
    expect(await probe({ warehouse: "wh-1" })).toEqual({
      kind: "connection",
      message: DATABEND_ERROR_SENTENCES.resuming("wh-1", "10"),
      header: "wh-1",
    });
    // The gateway host carries no warehouse, so nothing is named: its own refusal asks for Warehouse (section 4.4).
    expect(await probe({ host: "tn3ftqihs.gw.aws-us-east-2.default.databend.com" })).toEqual({
      kind: "timeout",
      message: DATABEND_ERROR_SENTENCES.deadline("10"),
      header: undefined,
    });
  });
});

// ============================================================================
// Console execute (design 2.3, 3.7, section 4)
// ============================================================================

describe("console execute", () => {
  async function connected(
    answers?: (sql: string) => Reply | Promise<Reply> | undefined,
    overrides = {},
    page?: (path: string, queryId: string) => Reply | Promise<Reply>,
  ) {
    const fake = fakeDatabend({ answer: withConnect(answers), ...(page === undefined ? {} : { page }) });
    const built = await openOn(fake, overrides);
    return { fake, ...built, sent: () => fake.requests.length };
  }

  test("the statement guard refuses before any socket", async () => {
    const { run, sent } = await connected();
    const before = sent();
    const failure = await run("SELECT 1; SELECT 2").catch((error: unknown) => error);
    expect(kindOf(failure)).toBe("query");
    expect((failure as Error).message).toBe(DATABEND_MULTIPLE_STATEMENTS);
    expect(sent()).toBe(before);
  });

  test("bound parameters are refused before any socket; an empty list binds nothing", async () => {
    const { record, session, ctx, sent } = await connected();
    const before = sent();
    const refused = await record.console
      .execute(session, { statement: "SELECT ?", params: [1], page: { unlimited: true } }, ctx())
      .catch((error: unknown) => error);
    expect(kindOf(refused)).toBe("query");
    expect((refused as Error).message).toBe(DATABEND_PROVIDER_SENTENCES.params);
    expect(sent()).toBe(before);
    const answer = await record.console.execute(
      session,
      { statement: "SELECT 1", params: [], page: { unlimited: true } },
      ctx(),
    );
    expect((await read(answer)).rowCount).toBe(0);
  });

  test("decodes rows by the declared types, keeping them on the columns", async () => {
    const { run } = await connected((sql) =>
      sql === "SELECT n, b FROM t"
        ? {
            schema: [column("n", "Nullable(Int32)"), column("b", "Boolean")],
            data: [
              ["1", "1"],
              [null, "0"],
            ],
          }
        : undefined,
    );
    const result = await read(await run("SELECT n, b FROM t"));
    expect(result.fields).toEqual(["n", "b"]);
    expect(result.rows).toEqual([
      { n: 1, b: true },
      { n: null, b: false },
    ]);
    expect(result.rowCount).toBe(2);
    expect(result.columnTypes).toEqual({ n: "Nullable(Int32)", b: "Boolean" });
    expect(result.warnings).toEqual([]);
    expect(result.boundApplied).toBeUndefined();
    expect(typeof result.executionTimeMs).toBe("number");
  });

  test("a DML count row is kept and its count is the rowCount, as the Trino provider package reports it", async () => {
    const { run } = await connected(() => ({
      schema: [column("number of rows inserted", "UInt64")],
      data: [["3"]],
    }));
    const result = await read(await run("INSERT INTO t VALUES (1), (2), (3)"));
    expect(result.rows).toEqual([{ "number of rows inserted": 3 }]);
    expect(result.rowCount).toBe(3);
  });

  test("a statement with no result set answers no column, no row and a count of none", async () => {
    const { run } = await connected(() => ({ has_result_set: false }));
    const result = await read(await run("CREATE TABLE t (a INT)"));
    expect(result.fields).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(0);
  });

  const session = (fields: Fields) => ({ session: { ...(answerBody({}).session as Fields), ...fields } });

  test.each([
    ["USE", { affect: { type: "UseDB", name: "other" } }, [USE_NOT_CARRIED]],
    [
      "SET and SET GLOBAL",
      { affect: { type: "ChangeSettings", keys: ["a", "b"], values: ["1", "2"], is_globals: [false, true] } },
      [SETTINGS_NOT_CARRIED, globalSettingsChangedWarning(["b"])],
    ],
    ["SET ROLE", session({ role: "public" }), [ROLE_NOT_CARRIED]],
    ["BEGIN, rolled back", session({ txn_state: "Active" }), [TRANSACTION_ENDED]],
    ["a temporary table", session({ need_keep_alive: true }), [TEMP_TABLES_DROPPED]],
    ["a server warning", { warnings: ["setting x is ignored"] }, ["setting x is ignored"]],
    [
      "another result mode",
      session({ settings: { http_json_result_mode: "json" } }),
      [DATABEND_ANSWER_SENTENCES.resultMode("json")],
    ],
  ])("%s becomes the session.ts or answer.ts sentence as a warning", async (_name, fields, messages) => {
    const { run } = await connected((sql) => (sql === "SELECT 1" ? fields : undefined));
    const result = await run("SELECT 1");
    expect(result.warnings).toEqual(messages.map((message) => ({ message })));
  });

  test("a ROLLBACK that does not end the transaction, and a logout that fails, are warnings too", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) =>
        sql === "SELECT 1" ? session({ txn_state: "Active", need_keep_alive: true }) : undefined,
      ),
      rollback: { txn_state: "Active", need_keep_alive: true },
      close: (path) => (path === "/v1/session/logout" ? { ...EMPTY_OK, status: 404 } : EMPTY_OK),
    });
    const { run } = await openOn(fake);
    const result = await run("SELECT 1");
    expect(result.warnings).toEqual([
      { message: TRANSACTION_MAY_STAY_OPEN },
      { message: DATABEND_PROVIDER_SENTENCES.closeRefused("logout") },
    ]);
  });

  test("a logout that gets no answer in time is a warning that says so", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) => (sql === "SELECT 1" ? session({ need_keep_alive: true }) : undefined)),
      close: (path) =>
        path === "/v1/session/logout"
          ? Promise.reject(new TransportError("timeout", "The request did not finish within its time limit"))
          : EMPTY_OK,
    });
    const { run } = await openOn(fake);
    const result = await run("SELECT 1");
    expect(result.warnings).toEqual([{ message: DATABEND_PROVIDER_SENTENCES.closeFailed("logout") }]);
    expect(DATABEND_PROVIDER_SENTENCES.closeFailed("logout")).toStartWith(
      "The statement finished, but Studio's request to",
    );
    expect(DATABEND_PROVIDER_SENTENCES.closeFailed("logout")).toEndWith("got no answer within 5 seconds.");
  });

  test("warnings past the first 100 different ones are one warning that counts them (F4)", async () => {
    const warnings = Array.from({ length: 103 }, (_, n) => `w${n}`);
    const { run } = await connected((sql) => (sql === "SELECT 1" ? { warnings } : undefined));
    const result = await run("SELECT 1");
    expect(result.warnings).toEqual([
      ...warnings.slice(0, 100).map((message) => ({ message })),
      { message: DATABEND_PROVIDER_SENTENCES.warningsLeftOut(3) },
    ]);
    expect(DATABEND_PROVIDER_SENTENCES.warningsLeftOut(3)).toBe(
      "Studio shows the first 100 different warnings of this statement and left out the 3 more that Databend sent past them, repeats included.",
    );
  });

  test("a sign-in refused on the final leaves the logout unsent, and says so rather than that it went unanswered", async () => {
    const refused: TextResponse = {
      status: 401,
      contentType: "application/json",
      retryAfter: null,
      text: JSON.stringify({ error: { code: 5100, message: "Authentication failed: incorrect password" } }),
    };
    const fake = fakeDatabend({
      answer: withConnect((sql) =>
        sql === "SELECT 1" ? { ...session({ need_keep_alive: true }), next_uri: "FINAL" } : undefined,
      ),
      close: (path) => (path.endsWith("/final") ? refused : EMPTY_OK),
    });
    const { run } = await openOn(fake);
    const result = await run("SELECT 1");
    expect(result.warnings).toEqual([
      { message: DATABEND_PROVIDER_SENTENCES.closeRefused("final") },
      { message: DATABEND_PROVIDER_SENTENCES.closeSkipped("logout") },
    ]);
    expect(DATABEND_PROVIDER_SENTENCES.closeRefused("final")).toBe(
      "The statement finished, but Studio's request to close the finished statement (final) was answered with an error.",
    );
    expect(fake.events.filter((event) => event.endsWith("/v1/session/logout"))).toEqual([]);
    expect(DATABEND_PROVIDER_SENTENCES.closeSkipped("logout")).toBe(
      "The statement finished, but Databend then refused the sign-in, so Studio did not send its request to end its session (logout), or any further request for this statement.",
    );
  });

  test("a result cut at the statement budget is stated as the provider's own bound and warned about", async () => {
    const width = 5;
    const rows = Array.from({ length: 50_001 }, () => Array.from({ length: width }, () => "1"));
    const wide = paged(
      Array.from({ length: width }, (_, index) => column(`c${index}`, "Int32")),
      rows,
    );
    const { run } = await connected((sql) => (sql === "SELECT * FROM wide" ? wide.first : undefined), {}, wide.page);
    const result = await read(await run("SELECT * FROM wide"));
    expect(result.rows).toHaveLength(50_000);
    expect(result.boundApplied).toBe(true);
    expect(result.warnings).toEqual([
      { message: DATABEND_PROVIDER_SENTENCES.resultCut({ bound: "cells", limit: 250_000 }) },
    ]);
    expect(DATABEND_PROVIDER_SENTENCES.resultCut({ bound: "rows", limit: DATABEND_SURFACE_ROW_CUT })).toBe(
      "The result reached Studio's statement budget of 100,000 rows, so only the rows before it are shown.",
    );
  });

  test("an in-body statement error is of the query kind, its position on the Databend error it carries", async () => {
    const { run } = await connected((sql) =>
      sql === "SELECT nope" ? failed(1065, "error: no column nope\n--> SQL:1:8") : undefined,
    );
    const failure = (await run("SELECT nope").catch((error: unknown) => error)) as Error;
    expect(kindOf(failure)).toBe("query");
    expect(failure.message).toContain("no column nope");
    expect(failure.cause).toBeInstanceOf(DatabendError);
    expect((failure.cause as DatabendError).position).toBe(8);
  });

  test("cancel answers false for an unknown id and sends nothing", async () => {
    const { cancel, sent } = await connected();
    const before = sent();
    expect(await cancel("q-unknown")).toBe(false);
    expect(sent()).toBe(before);
  });

  test("cancel stops a running statement: its kill is sent and the run is cancelled", async () => {
    const { run, cancel, fake } = await connected((sql) =>
      sql === "SELECT sleep(9)" ? { state: "Running", next_uri: "PAGE" } : undefined,
    );
    const running = run("SELECT sleep(9)", "q-1").catch((error: unknown) => error);
    await until(() => pagesOpened(fake) === 1);
    expect(await cancel("q-1")).toBe(true);
    expect(kindOf(await running)).toBe("cancelled");
    expect(fake.events.some((event) => /^GET \/v1\/query\/\w+\/kill$/.test(event))).toBe(true);
  });

  test("a run id of the wrong shape, or one already running, is refused of the query kind and sends nothing", async () => {
    const { run, sent, fake } = await connected((sql) =>
      sql === "SELECT sleep(9)" ? { state: "Running", next_uri: "PAGE" } : undefined,
    );
    const before = sent();
    const shape = await run("SELECT 1", "not a run id!").catch((error: unknown) => error);
    expect(kindOf(shape)).toBe("query");
    expect(sent()).toBe(before);
    // Settled by the close after the test.
    run("SELECT sleep(9)", "q-1").catch(() => {});
    await until(() => pagesOpened(fake) === 1);
    const running = sent();
    const again = await run("SELECT 1", "q-1").catch((error: unknown) => error);
    expect(kindOf(again)).toBe("query");
    expect((again as Error).message).toContain("already running or waiting");
    expect(sent()).toBe(running);
  });
});

// ============================================================================
// Cancel answers what Databend did with the kill (design 3.10) [X02]
// ============================================================================

describe("cancel answers true only for a run that ended cancelled", () => {
  const KILL = /^GET \/v1\/query\/\w+\/kill$/;

  /** An open session running `SELECT sleep(9)` under `q-1`, its first answer read and its page held open. */
  async function running(close: (path: string) => TextResponse | Promise<TextResponse> | "hang" = () => EMPTY_OK) {
    const fake = fakeDatabend({
      answer: withConnect((sql) => (sql === "SELECT sleep(9)" ? { state: "Running", next_uri: "PAGE" } : undefined)),
      close,
    });
    const built = await openOn(fake);
    const run = built.run("SELECT sleep(9)", "q-1").catch((error: unknown) => error);
    await until(() => pagesOpened(fake) === 1);
    return { fake, ...built, running: run };
  }

  /** The cancel's answer as it settles, read without waiting for it. */
  function watch(cancel: Promise<boolean>): { answer(): boolean | undefined } {
    let answered: boolean | undefined;
    void cancel.then((value) => {
      answered = value;
    });
    return { answer: () => answered };
  }

  test("a kill Databend acknowledges answers true, and only once the run has ended cancelled", async () => {
    const kill = gate<TextResponse>();
    const { cancel, fake, running: run } = await running((path) => (path.endsWith("/kill") ? kill.promise : EMPTY_OK));
    const cancelling = cancel("q-1");
    const watched = watch(cancelling);
    await until(() => fake.events.some((event) => KILL.test(event)));
    await settle();
    expect(watched.answer()).toBeUndefined();
    kill.open(EMPTY_OK);
    expect(await cancelling).toBe(true);
    expect(kindOf(await run)).toBe("cancelled");
  });

  test("a kill that gets no answer within its 5 s answers false: the statement may still finish", async () => {
    const { cancel, fake, time, running: run } = await running((path) => (path.endsWith("/kill") ? "hang" : EMPTY_OK));
    const cancelling = cancel("q-1");
    const watched = watch(cancelling);
    await until(() => fake.events.some((event) => KILL.test(event)));
    await settle();
    expect(watched.answer()).toBeUndefined();
    time.fire(5_000);
    expect(await cancelling).toBe(false);
    const outcome = (await run) as Error;
    expect(kindOf(outcome)).toBe("connection");
    expect(outcome.message).toBe(DATABEND_ERROR_SENTENCES.cancelUnanswered);
  });

  const REFUSALS: readonly (readonly [string, TextResponse])[] = [
    [
      "an HTTP 404 for a query id the node does not know",
      { status: 404, contentType: "text/plain", retryAfter: null, text: "Query ID q not found on node n" },
    ],
    [
      "a gateway's refusal over HTTP 200",
      {
        status: 200,
        contentType: "application/json",
        retryAfter: null,
        text: JSON.stringify({ error: { kind: "ForbiddenAccessUser", message: "Permission denied" } }),
      },
    ],
  ];

  test.each(REFUSALS)("a kill Databend refuses answers false: %s", async (_case, refusal) => {
    const { cancel, running: run } = await running((path) => (path.endsWith("/kill") ? refusal : EMPTY_OK));
    expect(await cancel("q-1")).toBe(false);
    const outcome = (await run) as Error;
    expect(kindOf(outcome)).toBe("connection");
    expect(outcome.message).toBe(DATABEND_ERROR_SENTENCES.cancelUnanswered);
  });

  test("a run that ended before the cancel answers false and sends nothing", async () => {
    const fake = fakeDatabend({ answer: withConnect() });
    const { run, cancel } = await openOn(fake);
    await run("SELECT 1", "q-1");
    const before = fake.requests.length;
    expect(await cancel("q-1")).toBe(false);
    expect(fake.requests).toHaveLength(before);
  });

  test("a run whose statement finished while its final is still out answers false once it ends", async () => {
    const final = gate<TextResponse>();
    const fake = fakeDatabend({
      answer: withConnect((sql) =>
        sql === "SELECT 2" ? { schema: [column("n", "UInt8")], data: [["2"]], next_uri: "FINAL" } : undefined,
      ),
      close: (path) => (path.endsWith("/final") ? final.promise : EMPTY_OK),
    });
    const { run, cancel } = await openOn(fake);
    const ran = run("SELECT 2", "q-1");
    await until(() => fake.requests.some((request) => request.path.endsWith("/final")));
    const cancelling = cancel("q-1");
    const watched = watch(cancelling);
    await settle();
    expect(watched.answer()).toBeUndefined();
    final.open(EMPTY_OK);
    expect(await cancelling).toBe(false);
    expect((await read(await ran)).rows).toEqual([{ n: 2 }]);
    expect(fake.events.some((event) => KILL.test(event))).toBe(false);
  });

  test("a run still closing past its kill, ROLLBACK and logout budgets answers false at 15 s", async () => {
    const { cancel, fake, time, running: run } = await running((path) => (path.endsWith("/kill") ? "hang" : EMPTY_OK));
    const cancelling = cancel("q-1");
    await until(() => fake.events.some((event) => KILL.test(event)));
    expect(time.deadlines.filter((deadline) => deadline.ms === 15_000)).toHaveLength(1);
    time.fire(15_000);
    expect(await cancelling).toBe(false);
    // The run itself still ends on its own kill's budget.
    time.fire(5_000);
    expect(kindOf(await run)).toBe("connection");
  });

  test("a run stopped while it waits for a permit answers true: nothing was sent", async () => {
    const fake = fakeDatabend({ answer: withConnect((sql) => (sql === SQL.catalogs ? "hang" : undefined)) });
    const { containers, run, cancel, close } = await openOn(fake);
    const holding = [containers(), containers()].map((call) => call.catch((error: unknown) => error));
    await until(() => fake.inflight === 2);
    const queued = run("SELECT 3", "q-3").catch((error: unknown) => error);
    await settle();
    expect(await cancel("q-3")).toBe(true);
    expect(kindOf(await queued)).toBe("cancelled");
    expect(fake.sqls()).not.toContain("SELECT 3");
    await close();
    await Promise.all(holding);
  });
});

/** The page GETs the fake has received. */
function pagesOpened(fake: FakeServer): number {
  return fake.requests.filter((request) => request.path.includes("/page/")).length;
}

/** The index in `fake.requests` of the first request `matches` accepts, or -1. */
function requestAt(fake: FakeServer, matches: (request: Seen) => boolean): number {
  return fake.requests.findIndex(matches);
}

/** A few turns of the event loop, for a call that must NOT have sent anything yet. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- the turns run one after another, which is the point.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// ============================================================================
// The limiter (design 2.3, 3.12) [X04] [X16]
// ============================================================================

describe("the limiter over every statement", () => {
  test("eight concurrent surface calls on two sessions never have more than two statements in flight [X04]", async () => {
    const held: Array<() => void> = [];
    const answers = withConnect((sql) => {
      if (sql !== SQL.catalogs) return undefined;
      const wait = gate();
      held.push(() => wait.open({ schema: [column("catalog_name")], data: [["default"]] }));
      return wait.promise;
    });
    const fake = fakeDatabend({ answer: answers });
    const first = await openOn(fake);
    const second = await openOn(fake);
    fake.maxInflight = 0;

    const calls = [first, second].flatMap((opened) => [1, 2, 3, 4].map(() => opened.containers()));
    for (let released = 0; released < 8; released += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one statement is released at a time, after the bound is read.
      await until(() => held.length > 0);
      expect(fake.inflight).toBeLessThanOrEqual(2);
      (held.shift() as () => void)();
    }
    const answered = await Promise.all(calls);
    expect(answered.every((containers) => containers[0].name === "default")).toBe(true);
    expect(fake.maxInflight).toBe(2);
  });

  test("a final, a ROLLBACK, a logout and a kill take no permit while both are held and calls wait [X04]", async () => {
    const open = { ...(answerBody({}).session as Fields), txn_state: "Active", need_keep_alive: true };
    const pages = new Map<string, (reply: Reply) => void>();
    const fake = fakeDatabend({
      answer: withConnect((sql) =>
        sql.startsWith("SELECT sleep") ? { state: "Running", next_uri: "PAGE", session: open } : undefined,
      ),
      page: (_path, queryId) => {
        const wait = gate();
        pages.set(queryId, wait.open);
        return wait.promise;
      },
      rollback: { txn_state: "AutoCommit", need_keep_alive: true },
    });
    const { run, cancel, close } = await openOn(fake);
    const one = run("SELECT sleep(1)", "q-1").catch((error: unknown) => error);
    const two = run("SELECT sleep(2)", "q-2").catch((error: unknown) => error);
    await until(() => pages.size === 2);
    const three = run("SELECT sleep(3)", "q-3").catch((error: unknown) => error);
    await settle();
    expect(fake.sqls()).not.toContain("SELECT sleep(3)");

    // The first statement fails on its page: the server ended it, so its final, ROLLBACK and logout go out before
    // the waiting statement gets the permit it frees.
    const [firstId, secondId] = [...pages.keys()];
    (pages.get(firstId) as (reply: Reply) => void)({
      ...failed(1006, "division by zero"),
      next_uri: "FINAL",
      session: open,
    });
    expect(kindOf(await one)).toBe("query");
    await until(() => fake.sqls().includes("SELECT sleep(3)"));
    const third = requestAt(fake, (request) => request.sql === "SELECT sleep(3)");
    const final = requestAt(fake, (request) => request.path === `/v1/query/${firstId}/final`);
    const rollback = requestAt(fake, (request) => request.sql === "ROLLBACK");
    const logout = requestAt(fake, (request) => request.path === "/v1/session/logout");
    expect(final).toBeGreaterThan(-1);
    expect(rollback).toBeGreaterThan(final);
    expect(logout).toBeGreaterThan(rollback);
    expect(third).toBeGreaterThan(logout);

    // Two and three hold the permits and four waits: the cancel's kill still goes out before four is sent.
    const four = run("SELECT sleep(4)", "q-4").catch((error: unknown) => error);
    await settle();
    expect(await cancel("q-2")).toBe(true);
    expect(kindOf(await two)).toBe("cancelled");
    await until(() => fake.sqls().includes("SELECT sleep(4)"));
    const kill = requestAt(fake, (request) => request.path === `/v1/query/${secondId}/kill`);
    expect(kill).toBeGreaterThan(third);
    expect(requestAt(fake, (request) => request.sql === "SELECT sleep(4)")).toBeGreaterThan(kill);
    await close();
    expect(kindOf(await three)).toBe("cancelled");
    expect(kindOf(await four)).toBe("cancelled");
  });

  test("a full queue refuses at once and sends nothing [X04]", async () => {
    const fake = fakeDatabend({ answer: withConnect((sql) => (sql === "SELECT 1" ? "hang" : undefined)) });
    const { run, close } = await openOn(fake);
    const holding = [run("SELECT 1"), run("SELECT 1")].map((ran) => ran.catch((error: unknown) => error));
    await until(() => fake.inflight === 2);
    const queued = Array.from({ length: 64 }, () => run("SELECT 2").catch((error: unknown) => error));
    const before = fake.requests.length;
    const refused = await run("SELECT 3").catch((error: unknown) => error);
    expect(kindOf(refused)).toBe("query");
    expect((refused as Error).message).toContain("64 calls waiting for its 2 in-flight slots");
    expect(fake.requests.length).toBe(before);

    await close();
    for (const outcome of await Promise.all(queued)) expect(kindOf(outcome)).toBe("cancelled");
    await Promise.all(holding);
    expect(fake.sqls()).not.toContain("SELECT 2");
  });

  test("a statement queued behind two permits expires at the call's deadline, unsent [X16]", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) => (sql === SQL.catalogs ? "hang" : undefined)),
    });
    const { containers, run, close } = await openOn(fake);
    const holding = [containers(), containers()].map((call) => call.catch((error: unknown) => error));
    await until(() => fake.inflight === 2);
    const deadline = runSignal();
    const queued = run("SELECT 1", undefined, deadline.signal).catch((error: unknown) => error);
    await settle();
    deadline.expire();
    const failure = await queued;
    // Nothing was sent, so this is no statement's timeout: the connection kind, whose sentence a route shows
    // (GAP-CL-1).
    expect(kindOf(failure)).toBe("connection");
    expect((failure as Error).message).toBe(DATABEND_PROVIDER_SENTENCES.slotsBusy("60"));
    expect(fake.sqls()).not.toContain("SELECT 1");
    await close();
    await Promise.all(holding);
  });

  test("with Warehouse set, a surface read queued past its deadline is not the resuming sentence [X07] [X16]", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) => (sql === SQL.catalogs ? "hang" : undefined)),
    });
    const { containers, time } = await openOn(fake, { warehouse: "wh-1" });
    const holding = [containers(), containers()].map((call) => call.catch((error: unknown) => error));
    await until(() => fake.inflight === 2);
    const budgets = time.deadlines.length;
    const queued = containers().catch((error: unknown) => error);
    await until(() => time.deadlines.length === budgets + 1);
    // The holding reads were sent, so theirs is the resuming sentence; the queued one sent nothing.
    time.fire(10_000);
    const failure = await queued;
    expect(kindOf(failure)).toBe("connection");
    expect((failure as Error).message).toBe(DATABEND_PROVIDER_SENTENCES.slotsBusy("10"));
    // The two sent reads are killed; the queued third never posts.
    expect(fake.sqls().filter((sql) => sql === SQL.catalogs)).toHaveLength(2);
    for (const held of await Promise.all(holding)) {
      expect(kindOf(held)).toBe("connection");
      expect((held as Error).message).toBe(DATABEND_ERROR_SENTENCES.resuming("wh-1", "10"));
    }
  });
});

// ============================================================================
// The kind a read that ran out of time is raised as (GAP-CL-1) [X07]
// ============================================================================

// Studio's routes answer the connection kind with HTTP 503 and the sentence itself, and the timeout kind with 504.
describe("the resuming and slot-wait sentences are raised as written, of the kind a route shows them by", () => {
  test("a tree read past its budget on a named warehouse is of the connection kind with the resuming sentence", async () => {
    const fake = fakeDatabend({ answer: withConnect((sql) => (sql === SQL.catalogs ? "hang" : undefined)) });
    const { containers, time } = await openOn(fake, { warehouse: "wh-1" });
    const reading = containers().catch((error: unknown) => error);
    await until(() => fake.sqls().includes(SQL.catalogs));
    time.fire(10_000);
    const failure = await reading;
    expect(kindOf(failure)).toBe("connection");
    expect((failure as Error).message).toBe(DATABEND_ERROR_SENTENCES.resuming("wh-1", "10"));
  });

  test("a statement that waited for a permit past its deadline is of the connection kind with the slot sentence", async () => {
    const fake = fakeDatabend({ answer: withConnect((sql) => (sql === SQL.catalogs ? "hang" : undefined)) });
    const { containers, run, close } = await openOn(fake, { warehouse: "wh-1" });
    const holding = [containers(), containers()].map((call) => call.catch((error: unknown) => error));
    await until(() => fake.inflight === 2);
    const deadline = runSignal();
    const queued = run("SELECT 1", undefined, deadline.signal).catch((error: unknown) => error);
    await settle();
    deadline.expire();
    const failure = await queued;
    expect(kindOf(failure)).toBe("connection");
    expect((failure as Error).message).toBe(DATABEND_PROVIDER_SENTENCES.slotsBusy("60"));
    await close();
    await Promise.all(holding);
  });

  test("a user statement's own deadline on a named warehouse stays of the timeout kind", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) => (sql === "SELECT sleep(9)" ? { state: "Running", next_uri: "PAGE" } : undefined)),
    });
    const { run } = await openOn(fake, { warehouse: "wh-1" });
    const deadline = runSignal();
    const running = run("SELECT sleep(9)", undefined, deadline.signal).catch((error: unknown) => error);
    await until(() => pagesOpened(fake) === 1);
    deadline.expire();
    const failure = await running;
    expect(kindOf(failure)).toBe("timeout");
    expect((failure as Error).message).toBe(DATABEND_ERROR_SENTENCES.deadline("60"));
  });
});

// ============================================================================
// Statement budgets on the object surface, end to end [X05]
// ============================================================================

describe("a statement budget cut on the object surface [X05]", () => {
  const COLUMN_SCHEMA = [
    "object_name",
    "column_name",
    "data_type",
    "is_nullable",
    "default_kind",
    "default_expression",
  ];
  const CUT = { bound: "cells" as const, limit: 250_000 };

  test("a cut inside a table drops that table and says so", async () => {
    const columns = paged(
      COLUMN_SCHEMA.map((name) => column(name)),
      [
        ["t1", "a", "Int32", "NO", "", ""],
        ["t1", "b", "String", "YES", "", ""],
        ...Array.from({ length: 41_665 }, (_, index) => ["t2", `c${index}`, "Int32", "NO", "", ""]),
      ],
    );
    const fake = fakeDatabend({
      answer: withConnect((sql) => {
        if (sql.startsWith("SELECT name AS object_name")) {
          return { schema: [column("object_name")], data: [["t1"], ["t2"]] };
        }
        return sql.startsWith("SELECT `table` AS object_name") ? columns.first : undefined;
      }),
      page: columns.page,
    });
    const { record, session, ctx } = await openOn(fake);
    const batch = (await treeOf(record)(
      session,
      { action: "describeMany", container: ["default", "libredb_demo"], kind: "table" },
      ctx(),
    )) as TreeAnswerOf<"describeMany">;
    expect(batch.details.map((detail) => detail.path)).toEqual([["default", "libredb_demo", "t1"]]);
    expect(batch.details[0].columns.map((columnOf) => columnOf.name)).toEqual(["a", "b"]);
    expect(batch.truncated).toEqual({ limit: 1, reason: DATABEND_OBJECT_SENTENCES.bulkCut(CUT) });
  });

  test("an over-budget describe refuses, naming the bound", async () => {
    const sql = SQL.columns("wide");
    const columns = paged(
      COLUMN_SCHEMA.slice(1)
        .concat("comment")
        .map((name) => column(name)),
      Array.from({ length: 41_667 }, (_, index) => [`c${index}`, "Int32", "NO", "", "", ""]),
    );
    const fake = fakeDatabend({
      answer: withConnect((sent) => (sent === sql ? columns.first : undefined)),
      page: columns.page,
    });
    const { record, session, ctx } = await openOn(fake);
    const failure = await treeOf(record)(
      session,
      { action: "describe", path: ["default", "libredb_demo", "wide"], kind: "table" },
      ctx(),
    ).catch((error: unknown) => error);
    expect(kindOf(failure)).toBe("query");
    expect((failure as Error).message).toBe(DATABEND_OBJECT_SENTENCES.incomplete("column list", CUT));
  });
});

// ============================================================================
// The close [X31]
// ============================================================================

describe("the close", () => {
  test("aborts both open long polls, then sends each kill under its own 5 s [X31]", async () => {
    const fake = fakeDatabend({
      answer: withConnect((sql) =>
        sql.startsWith("SELECT sleep") ? { state: "Running", next_uri: "PAGE" } : undefined,
      ),
    });
    const { run, close, time } = await openOn(fake);
    const runs = [
      run("SELECT sleep(1)").catch((error: unknown) => error),
      run("SELECT sleep(2)").catch((error: unknown) => error),
    ];
    await until(() => pagesOpened(fake) === 2);
    const closesBefore = time.deadlines.filter((deadline) => deadline.ms === 5_000).length;
    await close();
    for (const outcome of await Promise.all(runs)) expect(kindOf(outcome)).toBe("cancelled");

    const aborts = fake.events.flatMap((event, index) => (event.startsWith("aborted ") ? [index] : []));
    const kills = fake.events.flatMap((event, index) => (/^GET \/v1\/query\/\w+\/kill$/.test(event) ? [index] : []));
    expect(aborts).toHaveLength(2);
    expect(kills).toHaveLength(2);
    expect(Math.max(...aborts)).toBeLessThan(Math.min(...kills));
    const closeBudgets = time.deadlines.filter((deadline) => deadline.ms === 5_000);
    expect(closeBudgets.length - closesBefore).toBe(2);
    expect(closeBudgets.every((deadline) => !deadline.signal.aborted)).toBe(true);
  });
});

// ============================================================================
// Delegation: the object surface and monitoring (design 5.4, 5.5)
// ============================================================================

describe("the object surface and monitoring delegate to objects.ts and introspect.ts", () => {
  async function connected(answers?: (sql: string) => Reply | Promise<Reply> | undefined, overrides = {}) {
    const fake = fakeDatabend({ answer: withConnect(answers) });
    const opened = await openOn(fake, overrides);
    const before = fake.sqls().length;
    const { record, session, ctx } = opened;
    const panel = record.monitoring?.panel;
    const source = record.objects?.source;
    const maintenance = record.maintenance?.run;
    if (panel === undefined || source === undefined || maintenance === undefined) {
      throw new Error("the record offers the monitoring panel, the source and the maintenance run its manifest offers");
    }
    return {
      ...opened,
      fake,
      sent: () => fake.sqls().slice(before),
      tree: (request: Parameters<ReturnType<typeof treeOf>>[1]) => treeOf(record)(session, request, ctx()),
      panel: (request: Parameters<typeof panel>[1]) => panel(session, request, ctx()),
      source: (path: readonly string[], kind: string) => source(session, { path, kind }, ctx()),
      maintenance: (request: { operation: "kill" | "vacuum"; target?: string }) => maintenance(session, request, ctx()),
    };
  }

  type Connected = Awaited<ReturnType<typeof connected>>;

  test.each([
    ["the top-level containers", (c: Connected) => c.tree({ action: "containers" }), [SQL.catalogs]],
    [
      "a catalog's containers",
      (c: Connected) => c.tree({ action: "containers", parent: ["default"] }),
      [SQL.databases("default")],
    ],
    ["a database's containers", (c: Connected) => c.tree({ action: "containers", parent: ["default", "x"] }), []],
    ["the count", (c: Connected) => c.tree({ action: "count", container: ["default", "libredb_demo"] }), [SQL.counts]],
    [
      "the list",
      (c: Connected) => c.tree({ action: "list", container: ["default", "libredb_demo"], kind: "view" }),
      [SQL.views],
    ],
    [
      "the source",
      (c: Connected) => c.source(["default", "libredb_demo", "t"], "materialized_view"),
      [SQL.materializedSource("t")],
    ],
    [
      "the overview panel",
      (c: Connected) => c.panel({ panel: "overview" }),
      [SQL.overviewVersion, SQL.overviewTables, SQL.activeQueries, SQL.indexCount],
    ],
    [
      "the slow queries panel",
      (c: Connected) => c.panel({ panel: "slowQueries", limit: 5 }),
      [databendSlowQueriesSql(5)],
    ],
    [
      "the active sessions panel",
      (c: Connected) => c.panel({ panel: "activeSessions", limit: DATABEND_DEFAULT_SESSION_LIMIT }),
      [databendSessionsSql(DATABEND_DEFAULT_SESSION_LIMIT)],
    ],
    ["the tables panel", (c: Connected) => c.panel({ panel: "tables", schema: "x" }), [SQL.tableStats("x")]],
    ["the indexes panel", (c: Connected) => c.panel({ panel: "indexes" }), [SQL.indexStats]],
    ["the storage panel", (c: Connected) => c.panel({ panel: "storage" }), [SQL.storage]],
  ])("%s sends exactly its module's statements", async (_name, call, expected) => {
    // A definition read raises on an answer with no definition text, so the source statement answers one.
    const ddl = { schema: [column("Table"), column("Create Table")], data: [["t", "CREATE MATERIALIZED VIEW t"]] };
    const opened = await connected((sql) => (sql === SQL.materializedSource("t") ? ddl : undefined));
    await call(opened);
    expect(opened.sent()).toEqual(expected);
  });

  test("health reads the overview, then slow queries and sessions", async () => {
    const { record, session, ctx, sent } = await connected();
    const health = await (record.health as NonNullable<typeof record.health>)(session, ctx());
    expect(health.cacheHitRatio).toBe("N/A");
    expect(sent().slice(0, 4)).toEqual([SQL.overviewVersion, SQL.overviewTables, SQL.activeQueries, SQL.indexCount]);
    expect(sent()).toHaveLength(6);
  });

  test("the performance panel measures nothing and sends nothing", async () => {
    const { panel, sent } = await connected();
    expect(await panel({ panel: "performance" })).toEqual({ performance: {} });
    expect(sent()).toEqual([]);
  });

  test("the session database is marked in the default catalog only", async () => {
    const answers = (sql: string): Reply | undefined =>
      sql === SQL.databases("other")
        ? { schema: [column("database_name")], data: [["default"], ["libredb_demo"]] }
        : undefined;
    const pinned = await connected(answers, { database: "libredb_demo" });
    const marked = (containers: readonly { name: string; isSessionDefault?: boolean }[]) =>
      containers.filter((container) => container.isSessionDefault).map((container) => container.name);
    expect(marked(await pinned.containers(["default"]))).toEqual(["libredb_demo"]);
    expect(marked(await pinned.containers(["other"]))).toEqual([]);
    const unpinned = await connected(answers);
    expect(marked(await unpinned.containers(["default"]))).toEqual(["default"]);
  });

  test("describe reads its columns, and its indexes in the default catalog", async () => {
    const sql = SQL.columns("t");
    const { tree, sent } = await connected((sent) =>
      sent === sql
        ? {
            schema: ["column_name", "data_type", "is_nullable", "default_kind", "default_expression", "comment"].map(
              (name) => column(name),
            ),
            data: [["a", "Int32", "NO", "", "", ""]],
          }
        : undefined,
    );
    const answer = (await tree({
      action: "describe",
      path: ["default", "libredb_demo", "t"],
      kind: "table",
    })) as TreeAnswerOf<"describe">;
    expect(answer.detail.columns.map((columnOf) => columnOf.name)).toEqual(["a"]);
    expect(sent()[0]).toBe(sql);
    expect(sent()).toHaveLength(2);
  });

  test("a path of the wrong shape or an undeclared kind is refused before any statement", async () => {
    const { tree, source, sent } = await connected();
    await expect(tree({ action: "count", container: ["default"] })).rejects.toThrow('received ["default"]');
    await expect(tree({ action: "describe", path: ["default", "t"], kind: "table" })).rejects.toThrow(
      'received ["default","t"]',
    );
    await expect(tree({ action: "describe", path: ["default", "d", "t"], kind: "index" })).rejects.toThrow(
      DATABEND_OBJECT_SENTENCES.unknownKind("index"),
    );
    expect(kindOf(await source(["default", "d", "t"], "index").catch((error: unknown) => error))).toBe("query");
    expect(sent()).toEqual([]);
  });

  test("a definition Databend refuses with 1063 is the part's refusal in Databend's own words", async () => {
    const denied =
      "Permission denied: privilege [Select] is required on 'default'.'libredb_demo'.'every_type' for user 'analyst'@'%' with roles [public,analyst]";
    const { source } = await connected((sql) =>
      sql === SQL.materializedSource("t") ? failed(1063, denied) : undefined,
    );
    expect(await source(["default", "libredb_demo", "t"], "materialized_view")).toEqual({
      path: ["default", "libredb_demo", "t"],
      kind: "materialized_view",
      parts: [{ id: "definition", label: DATABEND_OBJECT_SENTENCES.sourceLabel, unavailable: denied }],
    });
  });

  // Both answers as the pinned image gave them, with the connection's Database left at `default`, which exists.
  test("an unknown database is hinted at Database on a user statement, never on a tree read that named a full path", async () => {
    const statement = "SHOW CREATE TABLE `default`.`no_such_db`.`t` WITH QUOTED_IDENTIFIERS";
    const typed = "SELECT * FROM no_such_db.t";
    const unknown = `error: \n  --> SQL:1:15\n  |\n1 | ${typed}\n  |               ^^^^^^^^^^ Unknown database "default"."no_such_db" .\n\n`;
    const { source, run } = await connected((sql) => {
      if (sql === statement) return failed(1003, "Unknown database 'no_such_db'");
      return sql === typed ? failed(1003, unknown) : undefined;
    });
    const tree = await source(["default", "no_such_db", "t"], "table").catch((error: unknown) => error);
    expect(kindOf(tree)).toBe("query");
    expect((tree as Error).message).toBe("Unknown database 'no_such_db'");
    const user = (await run(typed).catch((error: unknown) => error)) as Error;
    expect(kindOf(user)).toBe("query");
    expect(user.message).toBe(`${unknown.trimEnd()} ${DATABEND_ERROR_SENTENCES.currentDatabase}`);
    expect((user.cause as DatabendError).position).toBe(15);
  });

  test("a surface statement's failure is raised of the query kind, with Databend's words", async () => {
    const { containers } = await connected((sql) =>
      sql === SQL.catalogs ? failed(1006, "catalogs unreadable") : undefined,
    );
    const failure = (await containers().catch((error: unknown) => error)) as Error;
    expect(kindOf(failure)).toBe("query");
    expect(failure.message).toContain("catalogs unreadable");
  });

  test("maintenance run sends the kill of one session, and refuses every other operation unsent", async () => {
    const { maintenance, sent } = await connected();
    const result = await maintenance({ operation: "kill", target: "abc-1" });
    expect(result.success).toBe(true);
    expect(result.message).toBe(DATABEND_MONITORING_SENTENCES.killAsked("abc-1"));
    expect(sent()).toEqual([SQL.kill("abc-1")]);
    await expect(maintenance({ operation: "kill" })).rejects.toThrow(DATABEND_MONITORING_SENTENCES.killNeedsId);
    const refused = await maintenance({ operation: "vacuum", target: "t" }).catch((error: unknown) => error);
    expect(kindOf(refused)).toBe("query");
    expect((refused as Error).message).toBe(DATABEND_PROVIDER_SENTENCES.maintenanceRefused("vacuum"));
    expect(sent()).toHaveLength(1);
  });
});

// ============================================================================
// Studio's own statements in the Sessions panel and the active count (design 5.5, CL-OPS-1)
// ============================================================================

describe("Studio's own statements are left out of the Sessions panel and the active count by query id", () => {
  /** One running statement as `system.processes` lists it: its session id, the query id it was sent under, its text. */
  interface Listed {
    readonly session: string;
    readonly queryId: string;
    readonly text: string;
  }

  const SESSIONS_SQL = databendSessionsSql(DATABEND_DEFAULT_SESSION_LIMIT);
  const SESSION_COLUMNS = [
    column("session_id"),
    column("query_id"),
    column("user_name"),
    column("host", "Nullable(String)"),
    column("database_name"),
    column("command"),
    column("query_text"),
    column("created_time", "Timestamp"),
    column("elapsed_seconds", "UInt64"),
  ];
  /** A user's statement of another client, which no text tells from Studio's: only its query id is not Studio's. */
  const USER: Listed = { session: "user-session", queryId: "0f".repeat(16), text: "SELECT sleep(2) AS user_statement" };
  /** A user's statement led by a literal, which no text rule may take for Studio's. */
  const LITERAL_LED: Listed = {
    session: "literal-session",
    queryId: "1e".repeat(16),
    text: "SELECT 'studio' AS marker, sleep(2) AS listed",
  };

  /**
   * A fake whose `system.processes` lists `running()` and, last, the reading statement itself under the query id its
   * request carried, as Databend lists a running read: both reads answer from it as the pinned image does.
   */
  function processesServer(running: (fake: FakeServer) => Listed[], held: Record<string, Promise<Reply>> = {}) {
    const fake: FakeServer = fakeDatabend({
      answer: withConnect((sql) => {
        if (held[sql] !== undefined) return held[sql];
        if (sql !== SESSIONS_SQL && sql !== SQL.activeQueries) return undefined;
        const reading = fake.requests.at(-1) as Seen;
        const listed = [...running(fake), { session: "reading-session", queryId: reading.queryId, text: sql }];
        if (sql === SQL.activeQueries) {
          return {
            schema: [column("query_id"), column("running", "UInt64")],
            data: listed.map((row) => [row.queryId, String(listed.length)]),
          };
        }
        return {
          schema: SESSION_COLUMNS,
          data: listed.map((row) => [
            row.session,
            row.queryId,
            TEST_USER,
            "172.20.0.1",
            "default",
            "Query",
            row.text,
            "2026-10-08 13:00:00.000000",
            "1",
          ]),
        };
      }),
    });
    return fake;
  }

  /** The query id the fake saw `sql` sent under. */
  const queryIdOf = (fake: FakeServer, sql: string) => fake.requests.find((request) => request.sql === sql)?.queryId;

  /** The Sessions panel and the overview's active count, read as the host asks for them. */
  function panels(opened: Awaited<ReturnType<typeof openOn>>) {
    const { record, session, ctx } = opened;
    const panel = record.monitoring?.panel as NonNullable<NonNullable<typeof record.monitoring>["panel"]>;
    return {
      sessions: async () =>
        (
          (await panel(session, { panel: "activeSessions", limit: DATABEND_DEFAULT_SESSION_LIMIT }, ctx())) as Extract<
            MonitoringPanelAnswer,
            { activeSessions: unknown }
          >
        ).activeSessions,
      active: async () =>
        ((await panel(session, { panel: "overview" }, ctx())) as Extract<MonitoringPanelAnswer, { overview: unknown }>)
          .overview.activeConnections,
    };
  }

  test("an idle server lists no session and counts no active statement: the reads themselves are Studio's own", async () => {
    const fake = processesServer(() => []);
    const panel = panels(await openOn(fake));
    expect(await panel.sessions()).toEqual([]);
    expect(await panel.active()).toBe(0);
  });

  test("the tree's read in flight beside the panel is left out; a user's statements stay, one led by a literal included", async () => {
    const tree = gate();
    const fake = processesServer(
      (server) => [
        USER,
        { session: "tree-session", queryId: queryIdOf(server, SQL.catalogs) ?? "", text: SQL.catalogs },
        LITERAL_LED,
      ],
      { [SQL.catalogs]: tree.promise },
    );
    const opened = await openOn(fake);
    const panel = panels(opened);
    const listing = opened.containers();
    // Settled by the close after the test when an assertion fails first.
    listing.catch(() => {});
    await until(() => fake.sqls().includes(SQL.catalogs));
    const sessions = await panel.sessions();
    expect(sessions.map((session) => session.pid)).toEqual([USER.session, LITERAL_LED.session]);
    expect(sessions.map((session) => session.activity)).toEqual(["active", "active"]);
    expect(await panel.active()).toBe(2);
    tree.open({ schema: [column("catalog_name")], data: [["default"]] });
    expect((await listing).map((container) => container.name)).toEqual(["default"]);
  });

  test("the editor's statement is a user's: listed and counted while it runs", async () => {
    const editor = "SELECT sleep(2) AS editor_statement";
    const answer = gate();
    const fake = processesServer(
      (server) => [{ session: "editor-session", queryId: queryIdOf(server, editor) ?? "", text: editor }],
      { [editor]: answer.promise },
    );
    const opened = await openOn(fake);
    const panel = panels(opened);
    const running = opened.run(editor, "q-editor");
    running.catch(() => {});
    await until(() => fake.sqls().includes(editor));
    expect((await panel.sessions()).map((session) => session.query)).toEqual([editor]);
    expect(await panel.active()).toBe(1);
    answer.open({ schema: [column("editor_statement", "UInt8")], data: [["0"]] });
    expect((await read(await running)).rowCount).toBe(1);
  });
});
