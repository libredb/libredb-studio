/**
 * `POST /api/db/multi-query` on PostgreSQL, the engine its provider package serves (#3177), through the real provider
 * factory and the real host core: the package's manifest, register row and record are the committed ones, and its
 * implementation is this file's (`servingCommittedPackageOver`), whose execute answers each unit with what a case
 * states (`mockQuery`, in a compact form of rows, fields, row count, warnings and column types the implementation
 * turns into the package's answer), whose cancel and scope end a case reads, and whose open answers a refinement a case
 * states, so no case dials a database. The cases pin the route's own behaviour: its request checks, the dialect's split
 * and units, which unit Studio bounds in PostgreSQL's paging, the main result and the statements' channels, the
 * provider text it withholds, the script's one scope and its end, the request's abort, the query events, the server's
 * confirmation and the host core's stops. The legacy provider's own path (its `prepareQuery`, its open's error classes
 * and its `endOpenQueryTransaction`) is deleted in M18a (backlog PP398), and its cases left this file when PostgreSQL
 * moved into its package.
 *
 * The barrel's provider entries answer this file's provider double, which no case reaches: a case that refuses a
 * request before anything opens reads that the double was never asked for.
 */
import { afterAll, beforeAll, describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test";
import {
  type CallContext,
  CLEANUP_DEADLINE_MS,
  type EndScopeAnswer,
  type EndScopeRequest,
  type ExecuteAnswer,
  type ExecuteRequest,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
  type QueryStat,
  type Refinement,
  rowsSource,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { installStandInRecord, standInRecord } from "../../helpers/stand-in-record";
import { STAND_IN_TYPE } from "../../helpers/stand-in-vocabulary";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { craftedCatalog } from "../../helpers/package-catalog";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";
import { batchScriptGrammar, proceduralScriptGrammar } from "../../helpers/planted-sql-grammar";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import type { QueryEventRow } from "@/lib/query-events/types";
import type { QueryEventBatchWrite, QueryEventWriteFailure } from "@/lib/query-events/postgres-sink";
import * as admission from "@/lib/query-events/admission";
import { CONFIRMATION_FIELD_MESSAGE } from "@/lib/api/run-confirmation";
import { forgetUsedRunConfirmations } from "@/lib/api/run-confirmation-token";
import type { EndScopeRecord } from "@/lib/provider-host/core/console";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection, JsonCellText, QueryPagination, QueryWarning } from "@/lib/types";

// The script's end reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** Runs `body` with `core` installed in place of the file's own, and puts the file's own back after it. */
async function withCore<T>(core: HostCore, body: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(core, "test");
  try {
    return await body();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

// ─── PostgreSQL's package, over this file's implementation ──────────────────
/**
 * What a unit answers, in a compact form: its rows, each a record of its fields, under the fields in order, the
 * engine's own row count where it states one, its warnings, its declared column types and its documents' texts.
 */
interface Answered {
  readonly rows?: readonly Record<string, unknown>[];
  readonly fields?: readonly string[];
  readonly rowCount?: number;
  readonly executionTime?: number;
  readonly warnings?: readonly Warning[];
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly jsonTexts?: readonly JsonCellText[];
  readonly stats?: readonly QueryStat[];
  /** Each result a unit of several statements answers, in order, in place of the one its other members state. */
  readonly resultSets?: readonly Answered[];
}

/** One result of `answered`'s rows, each row's cells in the order of its fields. */
function resultOf(answered: Answered): ExecuteAnswer["results"][number] {
  const { rows = [], fields = [], rowCount, columnTypes = {}, jsonTexts } = answered;
  const cells = rows.map((row) => fields.map((field) => row[field]));
  const columns = fields.map((name) =>
    columnTypes[name] === undefined ? { name } : { name, type: columnTypes[name] },
  );
  // The texts, only where the answer has them.
  return { ...rowsSource(columns, cells, rowCount), ...(jsonTexts === undefined ? {} : { jsonTexts }) };
}

/** The package's answer of `answered`: one result, or one per result set where it states several. */
function executeAnswer(answered: Answered): ExecuteAnswer {
  return {
    results: (answered.resultSets ?? [answered]).map(resultOf),
    warnings: answered.warnings ?? [],
    executionTimeMs: 1,
    pageApplied: false,
    ...(answered.stats === undefined ? {} : { stats: answered.stats }),
  };
}

/** One row of Alice, the answer of every unit a case does not state. */
const ALICE = async (): Promise<Answered> => ({
  rows: [{ id: 1, name: "Alice" }],
  fields: ["id", "name"],
  rowCount: 1,
});

/** What each unit sent to the package's execute answers: the statement and the whole request it was sent in. */
const mockQuery = mock<(statement: string, request: ExecuteRequest) => Promise<Answered>>(ALICE);
/** What the package's cancel answers each run it is asked to stop. */
const mockCancel = mock<(runId: string) => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: true }));
/** What the package's scope end answers: no transaction was open, unless a case states one. */
const mockEndScope = mock<(scope: string) => Promise<EndScopeAnswer>>(async () => ({ openTransaction: "none" }));
/** The open's answer beside its handle: the refinement a case states; none by default. */
let openRefinement: Refinement | undefined;
/** An open's default answer: a fresh handle, and the refinement a case states. */
const freshOpen = async (): Promise<OpenAnswer<object>> => ({
  handle: {},
  ...(openRefinement === undefined ? {} : { refine: openRefinement }),
});
/** Each open answers `freshOpen`'s answer, unless a case holds it. */
const mockOpen = mock<(ctx: OpenContext) => Promise<OpenAnswer<object>>>(freshOpen);
const IMPL: ProviderImpl<object> = {
  open: (ctx) => mockOpen(ctx),
  close: async () => {},
  health: () => Promise.reject(new Error("the multi-query route reads no health")),
  console: {
    execute: async (_handle, request: ExecuteRequest) => executeAnswer(await mockQuery(request.statement, request)),
    cancel: (_handle, request) => mockCancel(request.runId),
    endScope: (_handle, request) => mockEndScope(request.scope),
    transaction: () => Promise.reject(new Error("this route opens no transaction of its own")),
  },
};

/** The statements the package's execute was sent, in order. */
const sent = (): string[] => mockQuery.mock.calls.map(([statement]) => statement);
/** The scope each unit was sent under, in order. */
const scopesSent = (): (string | undefined)[] => mockQuery.mock.calls.map(([, request]) => request.scope);

const fileCatalog = await servingCommittedPackageOver("provider-postgres", IMPL as ProviderImpl<unknown>);
beforeAll(() => installServerCatalog(fileCatalog));
afterAll(forgetServerCatalog);

/** Installs `catalog` in place of the file's own for the cases of the describe that calls it, and the file's after them. */
function inPlaceOfFileCatalog(catalog: () => ReturnType<typeof craftedCatalog>): void {
  beforeAll(() => {
    forgetServerCatalog();
    installServerCatalog(catalog());
  });
  afterAll(() => {
    forgetServerCatalog();
    installServerCatalog(fileCatalog);
  });
}

// ─── The provider double the barrel answers, which no case reaches ──────────
const mockProvider = createMockProvider();
/** The stand-in the factory hands out: the file's own provider, typed as the engine of the connection it opens. */
const standInFor = async (connection: DatabaseConnection) => ({ ...mockProvider, type: connection.type }) as never;
const mockGetOrCreateProvider =
  mock<(connection: DatabaseConnection, options?: unknown, context?: unknown, wait?: OpenWait) => Promise<never>>(
    standInFor,
  );

const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => ({
  role: "admin",
  username: "admin",
}));

// ─── Mock auth + seed resolution BEFORE importing route ─────────────────────
mock.module("@/lib/auth", () => ({
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
  signJWT: mock(async () => "mock-token"),
  verifyJWT: mock(async () => null),
  login: mock(async () => {}),
  logout: mock(async () => {}),
}));

/** What the served resolve answers instead of the default below, for the governance tests at the end of this file. */
let resolveConnectionOverride: ((body: Record<string, unknown>) => Promise<unknown>) | undefined;

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
      public code?: string,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  const connectionOfBody = async (body: Record<string, unknown>) => {
    if (resolveConnectionOverride !== undefined) return resolveConnectionOverride(body);
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    return body.connection;
  };
  return {
    // The route's resolve: the connection with the server catalog's record of its type, as the real one answers it.
    resolveServedConnection: mock(async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as DatabaseConnection;
      return { connection, engine: servedEngineRecord(connection.type) };
    }),
    SeedConnectionError,
  };
});

// ─── The editor's session, as the route opens it ────────────────────────────
//
// The route opens the editor's session of the connection's record (`editorTarget`). PostgreSQL's record opens through
// the real factory, its package's open the implementation above, and each open is counted. The real function is held
// before its module is mocked: a mocked module's namespace object answers the mock, so a delegate read through it would
// call itself.
let editorOpens = 0;
const realFactory = { ...(await import("@/lib/db/factory")) };
const openEditorSession = realFactory.getOrCreateEditorSession;
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateEditorSession: async (
    connection: DatabaseConnection,
    engine: Parameters<typeof openEditorSession>[1],
    execution: Parameters<typeof openEditorSession>[2],
    wait?: OpenWait,
  ) => {
    editorOpens += 1;
    return openEditorSession(connection as never, engine, execution, wait);
  },
}));

// ─── The query event insert, faked: the sink, the builder and the admission gate stay real ──────
const realPostgresSink = await import("@/lib/query-events/postgres-sink");
/** Every row the sink handed to an insert that took it. */
const insertedEvents: QueryEventRow[] = [];
/** When set, every insert fails this way and keeps its batch queued, so the sink backs off. */
let insertFailure: QueryEventWriteFailure | null = null;
mock.module("@/lib/query-events/postgres-sink", () => ({
  ...realPostgresSink,
  writeQueryEventBatch: mock(async (rows: readonly QueryEventRow[]): Promise<QueryEventBatchWrite> => {
    if (insertFailure !== null) return { settled: 0, rejections: [], failure: insertFailure };
    insertedEvents.push(...rows);
    return { settled: rows.length, rejections: [], failure: null };
  }),
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/multi-query/route");
const { queryTimeoutError } = await import("@/lib/api/editor-query");
const { clearProviderCache } = await import("@/lib/db/factory");
afterAll(clearProviderCache);

/** Every case starts with no PostgreSQL session open, the package's default answers and nothing counted. */
async function freshPackage(): Promise<void> {
  await clearProviderCache();
  editorOpens = 0;
  openRefinement = undefined;
  mockOpen.mockReset();
  mockOpen.mockImplementation(freshOpen);
  mockQuery.mockReset();
  mockQuery.mockImplementation(ALICE);
  mockCancel.mockReset();
  mockCancel.mockImplementation(async () => ({ cancelled: true }));
  mockEndScope.mockReset();
  mockEndScope.mockImplementation(async () => ({ openTransaction: "none" }));
}

// ─── Helpers ────────────────────────────────────────────────────────────────
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("control 3.43: POST /api/db/multi-query", () => {
  beforeEach(async () => {
    clearRateLimitState();
    await freshPackage();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    // The double no case reaches, its bound a marker.
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateProvider.mockImplementation(standInFor);
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockImplementation(async () => ({
      rows: [{ id: 1, name: "Alice" }],
      fields: ["id", "name"],
      rowCount: 1,
      executionTime: 10,
    }));
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockImplementation((query: string) => ({
      query: `${query} LIMIT 50`,
      wasLimited: true,
      limit: 50,
      offset: 0,
    }));
  });

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("single statement returns multiStatement results", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      multiStatement: boolean;
      statementCount: number;
      executedCount: number;
      hasError: boolean;
      statements: unknown[];
      rows: unknown[];
      fields: string[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.multiStatement).toBe(true);
    expect(data.statementCount).toBe(1);
    expect(data.executedCount).toBe(1);
    expect(data.hasError).toBe(false);
    expect(data.statements).toHaveLength(1);
    expect(data.rows).toBeDefined();
    expect(data.fields).toBeDefined();
  });

  // #2271: the script's last successful statement is the main result, even with no rows.
  test("a script ending in an empty SELECT shows that statement, not the rows before it (#2271)", async () => {
    let call = 0;
    mockQuery.mockImplementation(async () => {
      call++;
      return call === 1
        ? { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 5 }
        : { rows: [], fields: ["n"], rowCount: 0, executionTime: 5 };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT id FROM t; SELECT n FROM u WHERE 1 = 0" },
    });

    const data = await parseResponseJSON<{
      rows: unknown[];
      fields: string[];
      rowCount: number;
      statements: { status: string }[];
    }>(await POST(req as never));

    expect(data.rows).toEqual([]);
    expect(data.fields).toEqual(["n"]);
    expect(data.rowCount).toBe(0);
    expect(data.statements).toHaveLength(2);
    expect(data.statements.every((s) => s.status === "success")).toBe(true);
  });

  test("keeps the last statement's columns when every statement of the script is empty (#2271)", async () => {
    let call = 0;
    mockQuery.mockImplementation(async () => {
      call++;
      return call === 1
        ? { rows: [], fields: ["a"], rowCount: 0, executionTime: 5 }
        : { rows: [], fields: ["n"], rowCount: 0, executionTime: 5 };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT a FROM x WHERE 1 = 0; SELECT n FROM b WHERE 1 = 0" },
    });

    const data = await parseResponseJSON<{ rows: unknown[]; fields: string[]; rowCount: number }>(
      await POST(req as never),
    );

    expect(data.rows).toEqual([]);
    expect(data.fields).toEqual(["n"]);
    expect(data.rowCount).toBe(0);
  });

  test("a script ending in a write shows the write's count, not the SELECT before it (#2271)", async () => {
    let call = 0;
    mockQuery.mockImplementation(async () => {
      call++;
      return call === 1
        ? { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 5 }
        : { rows: [], fields: [], rowCount: 7, executionTime: 5 };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT id FROM t; UPDATE t SET a = 1" },
    });

    const data = await parseResponseJSON<{ rows: unknown[]; fields: string[]; rowCount: number }>(
      await POST(req as never),
    );

    expect(data.rows).toEqual([]);
    expect(data.fields).toEqual([]);
    expect(data.rowCount).toBe(7);
  });

  // `JSON.stringify` writes NaN and both infinities as `null`; the main result and the
  // statement it came from both carry them as words.
  test("answers NaN and the infinities as words on the main result and its statement", async () => {
    mockQuery.mockImplementation(async () => ({
      rows: [{ f: Number.NaN, r: Number.POSITIVE_INFINITY, n: Number.NEGATIVE_INFINITY, ok: 1.5, z: null }],
      fields: ["f", "r", "n", "ok", "z"],
      rowCount: 1,
      executionTime: 1,
    }));
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM floats" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ rows: unknown[]; statements: Array<{ rows: unknown[] }> }>(res);

    const words = [{ f: "NaN", r: "Infinity", n: "-Infinity", ok: 1.5, z: null }];
    expect(res.status).toBe(200);
    expect(data.rows).toEqual(words);
    expect(data.statements[0].rows).toEqual(words);
  });

  // ── Warnings and declared column types travel with their statement (#285) ──
  //
  // #273 gave the shared result both channels and the providers fill them, but
  // this route builds each statement result from an explicit field list, so both
  // stopped here. Silent field-dropping is only caught by asserting the far end.

  test("carries each statement's warnings and column types onto that statement", async () => {
    let call = 0;
    mockQuery.mockImplementation(async () => {
      call++;
      return {
        rows: [{ id: call }],
        fields: ["id"],
        rowCount: 1,
        executionTime: 5,
        warnings: [{ message: `notice ${call}`, code: call }],
        columnTypes: { id: call === 1 ? "BIGINT" : "INTEGER" },
      };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1; SELECT 2" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      statements: Array<{
        warnings?: { message: string; code?: number | string }[];
        columnTypes?: Record<string, string>;
      }>;
    }>(res);

    expect(data.statements[0].warnings).toEqual([{ message: "notice 1", code: 1 }]);
    expect(data.statements[0].columnTypes).toEqual({ id: "BIGINT" });
    expect(data.statements[1].warnings).toEqual([{ message: "notice 2", code: 2 }]);
    expect(data.statements[1].columnTypes).toEqual({ id: "INTEGER" });
  });

  test("the main result carries the channels of the statement it shows", async () => {
    // The main result is the last successful statement, so its rows and
    // these notices come from the same run. Merging every statement's warnings
    // would attribute one statement's notice to another's rows.
    let call = 0;
    mockQuery.mockImplementation(async () => {
      call++;
      return call === 1
        ? { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 5, warnings: [{ message: "first" }] }
        : {
            rows: [{ total: 2 }],
            fields: ["total"],
            rowCount: 1,
            executionTime: 5,
            warnings: [{ message: "second" }],
            columnTypes: { total: "BIGINT" },
          };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1; SELECT count(*) AS total FROM t" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      warnings?: { message: string }[];
      columnTypes?: Record<string, string>;
    }>(res);

    expect(data.warnings).toEqual([{ message: "second" }]);
    expect(data.columnTypes).toEqual({ total: "BIGINT" });
  });

  test("the main result carries the texts of the documents it shows, once, and no statement's entry carries any", async () => {
    const textOf = (n: string) => [{ row: 0, column: 0, text: `{"n": ${n}}` }];
    const documentOf = (n: string): Answered => ({ rows: [{ doc: { n } }], fields: ["doc"], jsonTexts: textOf(n) });
    const run = async (sql: string) => {
      const body = { connection: validConnection, sql };
      const res = await POST(createMockRequest("/api/db/multi-query", { method: "POST", body }) as never);
      return parseResponseJSON<{ jsonTexts?: unknown; statements: Array<{ jsonTexts?: unknown }> }>(res);
    };

    mockQuery.mockImplementationOnce(async () => documentOf("9007199254740993"));
    mockQuery.mockImplementationOnce(async () => documentOf("9007199254740995"));
    const both = await run("SELECT doc FROM a; SELECT doc FROM b");
    expect(both.jsonTexts).toEqual(textOf("9007199254740995"));
    expect(both.statements.map((statement) => "jsonTexts" in statement)).toEqual([false, false]);

    // The last statement's rows are shown, so the texts of the first one's are no member of the main result.
    mockQuery.mockImplementationOnce(async () => documentOf("9007199254740993"));
    const first = await run("SELECT doc FROM a; SELECT id, name FROM b");
    expect("jsonTexts" in first).toBe(false);

    // A script that stops on an error shows the rows before it, and their texts.
    mockQuery.mockImplementationOnce(async () => documentOf("9007199254740993"));
    mockQuery.mockImplementationOnce(async () => {
      throw new Error('relation "b" does not exist');
    });
    expect((await run("SELECT doc FROM a; SELECT doc FROM b")).jsonTexts).toEqual(textOf("9007199254740993"));
  });

  test("carries each statement's figures onto that statement and the main result", async () => {
    const figures = (rowsRead: number): QueryStat[] => [
      { key: "rowsRead", label: "Rows read", value: rowsRead, unit: "rows", inline: true },
    ];
    mockQuery.mockImplementationOnce(async () => ({
      rows: [{ id: 1 }],
      fields: ["id"],
      rowCount: 1,
      executionTime: 5,
      stats: figures(2),
    }));
    mockQuery.mockImplementationOnce(async () => ({
      rows: [{ id: 2 }],
      fields: ["id"],
      rowCount: 1,
      executionTime: 5,
      stats: figures(9),
    }));

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1; SELECT 2" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      stats?: readonly QueryStat[];
      statements: Array<{ stats?: readonly QueryStat[] }>;
    }>(res);

    expect(data.statements.map((statement) => statement.stats)).toEqual([figures(2), figures(9)]);
    expect(data.stats).toEqual(figures(9));
  });

  test("omits both channels when the engine reported neither", async () => {
    // Absent rather than empty: the grid decides whether to render anything from
    // the field's presence alone.
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1; SELECT 2" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect("warnings" in data).toBe(false);
    expect("columnTypes" in data).toBe(false);
    expect("stats" in data).toBe(false);
    expect("warnings" in (data.statements as Record<string, unknown>[])[0]).toBe(false);
    expect("stats" in (data.statements as Record<string, unknown>[])[0]).toBe(false);
  });

  test("multiple statements are all executed", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(async () => {
      callCount++;
      return {
        rows: [{ result: callCount }],
        fields: ["result"],
        rowCount: 1,
        executionTime: 5,
      };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "INSERT INTO users (name) VALUES ('Alice'); INSERT INTO users (name) VALUES ('Bob'); SELECT * FROM users",
      },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      multiStatement: boolean;
      statementCount: number;
      executedCount: number;
      hasError: boolean;
      statements: Array<{ status: string; index: number }>;
    }>(res);

    expect(res.status).toBe(200);
    expect(data.statementCount).toBe(3);
    expect(data.executedCount).toBe(3);
    expect(data.hasError).toBe(false);
    expect(data.statements.every((s) => s.status === "success")).toBe(true);
  });

  test("error in second statement stops execution and sets hasError", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(async () => {
      callCount++;
      if (callCount === 2) {
        throw providerError("query", { message: "Syntax error in statement 2" });
      }
      return {
        rows: [],
        fields: [],
        rowCount: 0,
        executionTime: 5,
      };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "INSERT INTO a VALUES (1); BAD SQL HERE; SELECT * FROM b",
      },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      statementCount: number;
      executedCount: number;
      hasError: boolean;
      statements: Array<{ status: string; error?: string }>;
    }>(res);

    expect(res.status).toBe(200);
    expect(data.statementCount).toBe(3);
    expect(data.executedCount).toBe(2); // Stopped after error on 2nd
    expect(data.hasError).toBe(true);
    expect(data.statements[0].status).toBe("success");
    expect(data.statements[1].status).toBe("error");
    expect(data.statements[1].error).toContain("Syntax error");
  });

  test("the last statement failing at the bound Studio added says so; an earlier one is left alone (SF-022)", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(async () => {
      callCount++;
      throw providerError("query", {
        message: callCount === 1 ? "unexpected 'LIMIT' in statement" : 'near "LIMIT": syntax error',
      });
    });
    const run = async (sql: string) => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql },
      });
      return parseResponseJSON<{ statements: Array<{ status: string; error?: string }> }>(await POST(req as never));
    };

    // The first statement of a script is sent as written, so its error is the engine's alone.
    expect((await run("SELECT 1 LIMIT; SELECT 2")).statements[0].error).toBe("unexpected 'LIMIT' in statement");
    callCount = 1;
    expect((await run("SELECT * FROM t WHERE")).statements[0].error).toBe(
      'near "LIMIT": syntax error Studio added the clause LIMIT 501 to this statement to bound its rows, so a position or token this error names may be in that clause rather than in your text.',
    );
  });

  test("missing connection returns 400", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  // A `sql` that is present but not a string reached the splitter and answered 500 with its own TypeError
  // ("input.slice is not a function"). It is refused in words before any provider resolves, a falsy one (0, false) included.
  for (const [label, sql] of [
    ["a number", 123],
    ["an object", { text: "SELECT 1" }],
    ["an array", ["SELECT 1"]],
    ["true", true],
    ["zero", 0],
    ["false", false],
  ] as const) {
    test(`answers 400 when sql is ${label}, before any provider resolves`, async () => {
      mockGetOrCreateProvider.mockClear();
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toBe("sql must be a string");
      expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    });
  }

  test("an empty sql keeps the answer of a missing one", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Connection and query are required");
  });

  test("a null sql keeps the answer of a missing one", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: null },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Connection and query are required");
  });

  test("missing sql returns 400", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("Connection and query are required");
  });

  test("only semicolons returns 400 (no valid statements)", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: ";;;" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("No valid SQL statements found");
  });

  // ─── The page options, held to the rule POST /api/db/query holds them to ───
  describe("page options", () => {
    const send = (options: unknown, sql = "SELECT * FROM users") =>
      POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: validConnection, sql, options },
        }) as never,
      );

    const refused: Array<[string, unknown, string]> = [
      ["a numeric string limit", { limit: "10" }, "options.limit must be a non-negative integer"],
      ["a fractional limit", { limit: 1.5 }, "options.limit must be a non-negative integer"],
      ["a negative limit", { limit: -1 }, "options.limit must be a non-negative integer"],
      ["an array limit", { limit: [10] }, "options.limit must be a non-negative integer"],
      [
        "a limit of Number.MAX_SAFE_INTEGER",
        { limit: Number.MAX_SAFE_INTEGER },
        "options.limit must be a non-negative integer",
      ],
      ["a limit of 1e21", { limit: 1e21 }, "options.limit must be a non-negative integer"],
      ["a numeric string offset", { offset: "10" }, "options.offset must be a non-negative integer"],
      ["a fractional offset", { offset: 1.5 }, "options.offset must be a non-negative integer"],
      ["a negative offset", { offset: -1 }, "options.offset must be a non-negative integer"],
      ["an array offset", { offset: [10] }, "options.offset must be a non-negative integer"],
      [
        "an offset of Number.MAX_SAFE_INTEGER",
        { offset: Number.MAX_SAFE_INTEGER },
        "options.offset must be a non-negative integer",
      ],
      ["an offset of 1e21", { offset: 1e21 }, "options.offset must be a non-negative integer"],
      ["null options", null, "options must be an object"],
      ["string options", "500", "options must be an object"],
    ];

    test.each(refused)("refuses %s with 400 before any provider resolves", async (_name, options, error) => {
      const res = await send(options);

      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(error);
      expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
      expect(mockProvider.prepareQuery).not.toHaveBeenCalled();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    // `;;;` splits into nothing to run, which the route refuses with its own sentence when the split runs first.
    test("refuses the options before the text is split", async () => {
      const res = await send({ limit: "10" }, ";;;");

      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(
        "options.limit must be a non-negative integer",
      );
    });

    // Each accepted page, and the statement Studio sends for it, one row past the page: the bound written in PostgreSQL's
    // paging, the default of 500 rows where the request names none, and Studio's ceiling of 100000 for an unlimited run.
    const accepted: Array<[string, unknown, string]> = [
      ["no options", undefined, "SELECT * FROM users LIMIT 501"],
      ["empty options", {}, "SELECT * FROM users LIMIT 501"],
      ["an integer limit and offset", { limit: 50, offset: 100 }, "SELECT * FROM users LIMIT 51 OFFSET 100"],
      ["a zero limit", { limit: 0 }, "SELECT * FROM users LIMIT 1"],
      [
        "one below Number.MAX_SAFE_INTEGER as limit and offset",
        { limit: Number.MAX_SAFE_INTEGER - 1, offset: Number.MAX_SAFE_INTEGER - 1 },
        `SELECT * FROM users LIMIT ${Number.MAX_SAFE_INTEGER} OFFSET ${Number.MAX_SAFE_INTEGER - 1}`,
      ],
      ["an unlimited run", { unlimited: true }, "SELECT * FROM users LIMIT 100001"],
    ];

    // The bound is written into the statement, which is then sent as written, under the script's one scope.
    test.each(accepted)("runs %s", async (_name, options, statement) => {
      const res = await send(options);

      expect(res.status).toBe(200);
      expect(mockQuery.mock.calls.map(([, request]) => request)).toEqual([
        { statement, page: { unlimited: true }, scope: expect.any(String) },
      ]);
    });
  });

  test("the last SELECT is bounded and the statements before it are sent as written", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "INSERT INTO users (name) VALUES ('test'); SELECT * FROM users",
      },
    });

    await POST(req as never);

    expect(sent()).toEqual(["INSERT INTO users (name) VALUES ('test')", "SELECT * FROM users LIMIT 501"]);
  });

  /** What a script answers of one statement's rows, and of its main result's. */
  interface AnsweredPage {
    readonly rows: { readonly n: unknown }[];
    readonly rowCount: number;
    readonly pagination?: QueryPagination;
    readonly warnings?: QueryWarning[];
  }

  /** The answer of POST for a script `sql` asking the page `options`. */
  const answerOf = async (sql: string, options: Record<string, unknown>) => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql, options },
    });
    return parseResponseJSON<AnsweredPage & { readonly statements: AnsweredPage[] }>(await POST(req as never));
  };

  test("a statement before the last answers its first rows beside its own count, the last the request's page, and each says whether it holds them all", async () => {
    // A small engine: a LIMIT cuts its table of 700 rows, and any other statement answers all of them.
    mockQuery.mockImplementation(async (statement) => {
      const [, limit = "700", offset = "0"] = /LIMIT (\d+)(?: OFFSET (\d+))?$/.exec(statement) ?? [];
      const table = Array.from({ length: 700 }, (_, n) => ({ n }));
      const rows = table.slice(Number(offset), Number(offset) + Number(limit));
      return { rows, fields: ["n"], rowCount: rows.length };
    });
    const page = { limit: 2, offset: 0, hasMore: false, totalReturned: 2, wasLimited: true };

    const cut = await answerOf("SELECT n FROM t; SELECT n FROM t", { limit: 2, offset: 5 });
    expect(cut.statements).toMatchObject([
      { rows: [{ n: 0 }, { n: 1 }], rowCount: 700, pagination: page },
      { rows: [{ n: 5 }, { n: 6 }], rowCount: 2, pagination: { ...page, offset: 5 } },
    ]);
    // The main result is the last one, its page with it.
    expect(cut).toMatchObject({ rows: [{ n: 5 }, { n: 6 }], rowCount: 2, pagination: { ...page, offset: 5 } });

    const whole = await answerOf("SELECT n FROM t; SELECT n FROM t", { limit: 700 });
    const every = { limit: 700, offset: 0, hasMore: false, totalReturned: 700, wasLimited: false };
    expect(whole.statements.map(({ rows, pagination }) => [rows.length, pagination])).toEqual([
      [700, every],
      [700, every],
    ]);
    expect(whole.pagination).toEqual(every);
  });

  test("a script's statements answer one page's bytes between them, the rows of the earliest giving way to the last one's", async () => {
    const mebibyte = "x".repeat(1024 * 1024);
    mockQuery.mockImplementation(async (statement) => {
      const count = statement.startsWith("SELECT n FROM small") ? 1 : 20;
      const rows = Array.from({ length: count }, () => ({ n: mebibyte }));
      return { rows, fields: ["n"], rowCount: count, warnings: [{ message: "its own" }] };
    });

    const data = await answerOf("SELECT n FROM t; SELECT n FROM small; SELECT n FROM t", {});

    expect(data.statements.map(({ rows, rowCount }) => [rows.length, rowCount])).toEqual([
      [0, 20],
      [1, 1],
      [20, 20],
    ]);
    expect(data.statements[0].pagination).toMatchObject({ totalReturned: 0, wasLimited: true });
    expect(data.statements[0].warnings?.map(({ message }) => message)).toEqual([
      "its own",
      expect.stringContaining("the rows of the statements after it fill what the answer of a script may hold"),
    ]);
    expect(data.statements[2].warnings).toEqual([{ message: "its own" }]);
    expect(data.rows).toHaveLength(20);
  });

  test("a script none of whose statements answered states no page", async () => {
    mockQuery.mockImplementation(async () => {
      throw providerError("query", { message: "no such table" });
    });

    const data = await answerOf("SELECT n FROM t", {});

    expect(data).toMatchObject({ rows: [], rowCount: 0 });
    expect("pagination" in data).toBe(false);
    expect("pagination" in data.statements[0]).toBe(false);
  });

  test("a last SELECT ... INTO is sent as written, so the copy holds every row", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1; SELECT * INTO copy FROM orders" },
    });

    await POST(req as never);

    expect(sent()).toEqual(["SELECT 1", "SELECT * INTO copy FROM orders"]);
  });

  test("a single non-SELECT statement is sent as written", async () => {
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "INSERT INTO users (name) VALUES ('test')",
      },
    });

    await POST(req as never);

    expect(sent()).toEqual(["INSERT INTO users (name) VALUES ('test')"]);
  });

  // ─── Which final statement gets bounded (#281) ─────────────────────────────
  // The route used to answer "is this a SELECT" with its own `/^\s*SELECT\b/i`,
  // which tolerates whitespace but not a comment, so an annotated final SELECT
  // reached the engine unbounded. It now reads the shared classifier.
  //
  // What is under test here is WHICH statement the route bounds: the bound itself is
  // Studio's, written in the paging PostgreSQL's record states (` LIMIT 501` where the
  // request names no page, one row past it), and the statement is then sent as written.
  // ── The split happens under the resolved connection's dialect (S1) ────────
  //
  // This is the one surface that EXECUTES what the splitter returns, so a fragment
  // invented by a reading the engine does not share is a statement the operator never
  // wrote. Measured on postgres 18 (container libredb-postgres): block comments nest,
  // so `/* a /* b */ ; DROP TABLE users; -- */ SELECT 1` is ONE read there - `ran = 1`,
  // and the table still in `pg_class` afterwards. The dialect-blind splitter cut it
  // into three and this route ran fragment two, a bare `DROP TABLE users`.
  describe("dialect-aware splitting", () => {
    const attack = "/* a /* b */ ; DROP TABLE users; -- */ SELECT 1";

    test("a PostgreSQL connection runs one statement and never the hidden DROP", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: attack },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ statementCount: number; statements: { sql: string }[] }>(res);
      const executed = mockQuery.mock.calls.map((call) => call[0]);

      expect(data.statementCount).toBe(1);
      expect(executed).not.toContain("DROP TABLE users");
      expect(data.statements[0].sql).toBe(attack);
    });
  });

  // #1312: what one request carries is the dialect's unit, not the `;`-statement.
  describe("execution units", () => {
    const executed = sent;

    // The batch cases read the file's served PostgreSQL package, with its statement grammar planted to run in batches
    // between GO lines: no engine is bundled since LibreDB's move into its provider package (#3182), and the package's
    // execute is the file's fake, which records each unit it is sent.
    inPlaceOfFileCatalog(() => craftedCatalog({}, { postgres: batchScriptGrammar() }, fileCatalog));
    const batches = { ...validConnection, type: "postgres" };

    test("a batch is ONE provider call, sent whole and unbounded", async () => {
      const sql = "DECLARE @x INT = 5; SELECT @x * 2 AS doubled;\nGO\nSELECT 3 AS c";
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: batches, sql },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ statementCount: number; statements: { sql: string }[] }>(res);

      expect(data.statementCount).toBe(2);
      // Only the script's last unit is bounded, as only its last statement was before.
      expect(executed()).toEqual(["DECLARE @x INT = 5; SELECT @x * 2 AS doubled", "SELECT 3 AS c LIMIT 501"]);
      expect(data.statements.map((statement) => statement.sql)).toEqual([
        "DECLARE @x INT = 5; SELECT @x * 2 AS doubled",
        "SELECT 3 AS c",
      ]);
    });

    test("the last batch's last read is bounded in place, the statements before it as written", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: batches, sql: "SELECT 1; SELECT * FROM big;" },
      });

      await POST(req as never);

      expect(executed()).toEqual(["SELECT 1; SELECT * FROM big LIMIT 501"]);
    });

    test.each([
      "CREATE PROCEDURE p AS SET NOCOUNT ON; SELECT * FROM big",
      "CREATE OR ALTER VIEW v AS SELECT 1 AS a; SELECT * FROM big",
      "ALTER FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 AS a; SELECT * FROM big",
    ])("a batch that is a module body is never bounded, its tail being the stored body: %s", async (sql) => {
      const req = createMockRequest("/api/db/multi-query", { method: "POST", body: { connection: batches, sql } });

      await POST(req as never);

      expect(executed()).toEqual([sql]);
    });

    test("a last batch that ends with a write is sent as written", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: batches, sql: "SELECT 1; DELETE FROM t" },
      });

      await POST(req as never);

      expect(executed()).toEqual(["SELECT 1; DELETE FROM t"]);
    });

    // The cases of a batch answering several result sets (#2286) read a legacy provider's `resultSets`, of which the route
    // showed the last; they left with LibreDB's move into its provider package (#3182), since no legacy engine is left, and
    // a package's execute answers its results as a list the route reads the first of (backlog PP398).

    test.each<[string, Record<string, unknown>, number]>([
      // One result set after a write: the engine's count is the INSERT's, not the shown rows'.
      [
        "INSERT INTO t VALUES (1),(2); SELECT * FROM t",
        { rows: [{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }, { a: 5 }], fields: ["a"], rowCount: 2 },
        5,
      ],
      // No result set at all: the engine's count is the only one there is.
      ["UPDATE t SET a = 1; UPDATE u SET b = 2", { rows: [], fields: [], rowCount: 7 }, 7],
    ])("a batch's count is its shown rows when it has a result set: %s", async (sql, answer, rowCount) => {
      mockQuery.mockImplementation(async () => ({ executionTime: 1, ...answer }));
      const req = createMockRequest("/api/db/multi-query", { method: "POST", body: { connection: batches, sql } });

      const data = await parseResponseJSON<{ statements: { rowCount: number }[] }>(await POST(req as never));

      expect(data.statements[0].rowCount).toBe(rowCount);
    });

    test("a batch before the last counts every row of the set it shows, beside the first ones it answers", async () => {
      const rows = Array.from({ length: 1200 }, (_, a) => ({ a }));
      mockQuery.mockImplementation(async () => ({ rows, fields: ["a"], rowCount: 2, executionTime: 1 }));
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: batches, sql: "UPDATE t SET a = 1; SELECT * FROM t\nGO\nSELECT 1 AS b" },
      });

      const data = await parseResponseJSON<{ statements: Record<string, unknown>[] }>(await POST(req as never));

      expect(data.statements[0]).toMatchObject({
        rows: rows.slice(0, 500),
        rowCount: 1200,
        pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 500, wasLimited: true },
      });
    });

    test("a single-statement unit keeps the engine's own result even when it carries several sets", async () => {
      mockQuery.mockImplementation(async () => ({
        rows: [{ a: 1 }],
        fields: ["a"],
        rowCount: 1,
        executionTime: 1,
        resultSets: [
          { rows: [{ a: 1 }], fields: ["a"] },
          { rows: [{ b: 2 }], fields: ["b"] },
        ],
      }));
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: batches, sql: "EXEC sp_help\nGO" },
      });

      const data = await parseResponseJSON<{ rows: unknown[] }>(await POST(req as never));

      expect(data.rows).toEqual([{ a: 1 }]);
    });
  });

  // This case reads the file's served PostgreSQL package, with its statement grammar planted to run procedural units
  // between `/` lines: no engine is bundled since LibreDB's move into its provider package (#3182).
  describe("procedural units", () => {
    const executed = sent;
    inPlaceOfFileCatalog(() => craftedCatalog({}, { postgres: proceduralScriptGrammar() }, fileCatalog));

    test("a procedural unit is one call that keeps its END;, and the `/` line is never sent", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: { ...validConnection, type: "postgres", port: 50000 },
          sql: "CREATE PROCEDURE p AS BEGIN UPDATE emp SET a = 1; END;\n/\nBEGIN p; END;",
        },
      });

      await POST(req as never);

      expect(executed()).toEqual(["CREATE PROCEDURE p AS BEGIN UPDATE emp SET a = 1; END;", "BEGIN p; END;"]);
    });
  });

  describe("final-statement classification", () => {
    test("comment-led final SELECT is bounded and the bounded SQL reaches the engine", async () => {
      const finalStatement = "-- final read\nSELECT * FROM users";

      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: `INSERT INTO users (name) VALUES ('a');\n${finalStatement}`,
          options: { limit: 50 },
        },
      });

      await POST(req as never);

      // The response echoes the original text, so the engine-visible bound is the
      // only honest assertion that the statement was actually limited.
      expect(sent().at(-1)).toBe(`${finalStatement} LIMIT 51`);
    });

    test("final statement that is not a SELECT is sent as written", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: "SELECT * FROM users;\n-- annotated write\nUPDATE users SET name = 'b'",
        },
      });

      await POST(req as never);

      expect(sent()).toEqual(["SELECT * FROM users", "-- annotated write\nUPDATE users SET name = 'b'"]);
    });

    test("non-final SELECT is sent as written", async () => {
      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: "-- first read\nSELECT * FROM a;\nINSERT INTO b VALUES (1)",
        },
      });

      await POST(req as never);

      expect(sent()).toEqual(["-- first read\nSELECT * FROM a", "INSERT INTO b VALUES (1)"]);
    });

    test("comment-led final read-only CTE is bounded", async () => {
      const finalStatement = "-- read\nWITH c AS (SELECT 1 AS a) SELECT * FROM c";

      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: `INSERT INTO t VALUES (1);\n${finalStatement}`,
        },
      });

      await POST(req as never);

      expect(sent().at(-1)).toBe(`${finalStatement} LIMIT 501`);
    });

    test("comment-led final data-modifying CTE is sent as written", async () => {
      // The shared classifier types a `WITH` by the keyword its CTE list operates
      // (#287), so the `SELECT` this statement supplies itself must not win it a
      // bound - that bound would cap the rows it WRITES.
      const finalStatement = "-- write\nWITH c AS (DELETE FROM logs RETURNING id) INSERT INTO audit SELECT id FROM c";

      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: `SELECT 1;\n${finalStatement}`,
        },
      });

      await POST(req as never);

      expect(sent().at(-1)).toBe(finalStatement);
    });

    // The route resolves its connection before it asks the classifier, so it asks
    // under THAT connection's dialect (#292). Without the dialect this statement
    // types `SELECT` - the block comment ends at its first closer, so the `)` inside
    // it closes the CTE body early - and the route would bound a `DELETE`. PostgreSQL nests block comments, so the whole comment is one.
    // Pinned here because this is the one caller layer where the route, not the
    // provider, decides whether the statement is a read.
    test("the final statement is classified under the connection's own dialect", async () => {
      const finalStatement = "WITH t AS (\n  /* a /* b */ ) SELECT here */\n  SELECT id FROM logs\n) DELETE FROM users";

      const req = createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: {
          connection: validConnection,
          sql: `SELECT 1;\n${finalStatement}`,
        },
      });

      await POST(req as never);

      expect(sent().at(-1)).toBe(finalStatement);
    });
  });

  test("a statement's error that holds the connection's credential is withheld and the earlier statements are unchanged", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    for (const [message, withheld] of [
      [`syntax error near ${password}`, true],
      ["syntax error near FORM", false],
    ] as const) {
      let call = 0;
      mockQuery.mockImplementation(async () => {
        call++;
        if (call === 2) throw providerError("query", { message });
        return { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 };
      });
      // oxlint-disable-next-line no-await-in-loop -- each case installs the package's answers that the next case replaces, so the cases run in order.
      const res = await POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection, sql: "SELECT 1; SELECT 2" },
        }) as never,
      );
      // oxlint-disable-next-line no-await-in-loop -- each case installs the package's answers that the next case replaces, so the cases run in order.
      const data = await parseResponseJSON<{ statements: Array<{ status: string; error?: string; rows?: unknown[] }> }>(
        res,
      );
      expect(res.status).toBe(200);
      expect(data.statements[0]).toMatchObject({ status: "success", rows: [{ id: 1 }] });
      expect(data.statements[1]?.status).toBe("error");
      expect(data.statements[1]?.error === message).toBe(!withheld);
      expect(JSON.stringify(data)).not.toContain(password);
    }
  });

  test("a statement's warnings and the main result's warnings that hold the credential are withheld", async () => {
    const password = crypto.randomUUID();
    mockQuery.mockImplementation(async () => ({
      rows: [{ id: 1 }],
      fields: ["id"],
      rowCount: 1,
      executionTime: 1,
      warnings: [
        { message: `a notice about ${password}`, code: 7, severity: "NOTICE" },
        { message: "a clean notice", code: "01000" },
      ],
    }));
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: { ...validConnection, password }, sql: "SELECT 1; SELECT 2" },
      }) as never,
    );
    const data = await parseResponseJSON<{ warnings?: unknown[]; statements: Array<{ warnings?: unknown[] }> }>(res);
    const expected = [
      { message: PROVIDER_TEXT_WITHHELD, code: 7, severity: "NOTICE" },
      { message: "a clean notice", code: "01000" },
    ];
    expect(data.statements[0].warnings).toEqual(expected);
    expect(data.statements[1].warnings).toEqual(expected);
    expect(data.warnings).toEqual(expected);
    expect(JSON.stringify(data)).not.toContain(password);
  });

  test("an error answer that holds the credential keeps its status and code", async () => {
    const password = crypto.randomUUID();
    mockOpen.mockImplementationOnce(async () => {
      throw providerError("connection", { message: `could not connect as ${password}` });
    });
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: { ...validConnection, password }, sql: "SELECT 1" },
      }) as never,
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);
    expect(res.status).toBe(503);
    expect(data).toMatchObject({ code: "CONNECTION_ERROR", kind: "connection" });
    expect(JSON.stringify(data)).not.toContain(password);

    mockEndScope.mockImplementation(async () => {
      throw providerError("query", { message: `rollback failed for ${password}` });
    });
    const ended = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: { ...validConnection, password }, sql: "SELECT 1" },
      }) as never,
    );
    expect(ended.status).toBe(400);
    const endedBody = await parseResponseJSON<Record<string, unknown>>(ended);
    expect(endedBody).toMatchObject({ code: "QUERY_ERROR" });
    expect(JSON.stringify(endedBody)).not.toContain(password);
  });

  // The open's failure answered by the legacy provider's error class (a QueryError's 400, a TimeoutError's 504) was the
  // legacy factory's, deleted in M18a (backlog PP398); a package's failed open is held in
  // tests/api/db/query-package-engine.test.ts.

  // ── An unfinished transaction never outlives the request (D71) ────────────
  //
  // Measured 2026-09-13 through the product's own routes. `BEGIN; CREATE TABLE
  // ...; SELECT * FROM <missing>` breaks out of the loop on the third statement
  // and the transaction the first one opened stays open on the cached session.
  // On PostgreSQL 17 the next request, a DIFFERENT user's on POST /api/db/query,
  // answered HTTP 500 "current transaction is aborted, commands ignored until end
  // of transaction block", and so did POST /api/db/maintenance minutes later. On
  // SQLite the loss is silent instead: the next user's INSERT answers 200 and reads
  // its own row back while an independent reader sees nothing, and a later ROLLBACK
  // destroys it with no error anywhere. The package's `console.endScope` ends the
  // script's scope and says whether a transaction was open there.

  /** The scope end answering `outcome` for every scope it is asked to end. */
  function endingTransactions(outcome: EndScopeAnswer["openTransaction"]) {
    mockEndScope.mockImplementation(async () => ({ openTransaction: outcome }));
    return mockEndScope;
  }

  test("ends a transaction the script left open and says so, when a statement failed", async () => {
    const endScope = endingTransactions("rolled-back");
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("no_such_table")) {
        throw providerError("query", { message: 'relation "no_such_table" does not exist' });
      }
      return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
    });

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "BEGIN; CREATE TABLE t(id int); SELECT * FROM no_such_table" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ hasError: boolean; openTransaction?: string }>(res);

    expect(endScope).toHaveBeenCalledTimes(1);
    expect(data.hasError).toBe(true);
    expect(data.openTransaction).toBe("rolled-back");
  });

  test("ends a transaction the script left open when every statement succeeded", async () => {
    // The deliberate answer to the question the defect raised: a script may NOT
    // leave a transaction open on a shared session, error or no error. `BEGIN;
    // INSERT;` with no COMMIT is rolled back and the author is told, rather than
    // handed to whoever borrows the session next.
    const endScope = endingTransactions("rolled-back");

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "BEGIN; INSERT INTO t VALUES (1)" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ hasError: boolean; openTransaction?: string }>(res);

    expect(endScope).toHaveBeenCalledTimes(1);
    expect(data.hasError).toBe(false);
    expect(data.openTransaction).toBe("rolled-back");
  });

  test("says nothing when the script left no transaction open", async () => {
    // Absent rather than "none": the client renders the notice from the field's
    // presence alone, the same rule the two channels above follow.
    const endScope = endingTransactions("none");

    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(endScope).toHaveBeenCalledTimes(1);
    expect("openTransaction" in data).toBe(false);
  });

  test("every statement and the ender run under ONE scope, this request's own (D87)", async () => {
    // The ender can only reach the clients the scope it is given ran on, so a script whose
    // statements ran under one scope and whose ender named another would end nothing,
    // and a script sharing a scope with another request would end that request's work.
    // MEASURED 2026-09-15 on PostgreSQL 18.4: with one shared pointer instead of a scope,
    // a plain read on /api/db/query rolled this route's script back mid-script while the
    // script was told all four of its statements had succeeded.
    const endScope = endingTransactions("rolled-back");

    const first = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: "BEGIN; INSERT INTO t VALUES (1); SELECT 1" },
      }) as never,
    );
    expect(first.status).toBe(200);

    const scopes = scopesSent();
    expect(scopes).toHaveLength(3);
    expect(new Set(scopes).size).toBe(1);
    expect(typeof scopes[0]).toBe("string");
    expect(endScope).toHaveBeenLastCalledWith(scopes[0]);

    // And the next request is a different one: a scope is this request's own.
    mockQuery.mockClear();
    await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1" },
      }) as never,
    );
    const second = scopesSent()[0];
    expect(second).not.toBe(scopes[0]);
    expect(endScope).toHaveBeenLastCalledWith(second);
  });

  /** A request to this route that the test can abort. */
  function leavingRequest(body: Record<string, unknown>, signal: AbortSignal): Request {
    return new Request("http://localhost:3000/api/db/multi-query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  }

  test("the script's scope is ended once through the host core's console.endScope, under a cleanup context the request's leaving does not end", async () => {
    const real = hostCore();
    const ends: { request: EndScopeRequest; ctx: CallContext; record: EndScopeRecord }[] = [];
    const spying: HostCore = {
      ...real,
      endScopeCall: async (session, request, ctx, ports) => {
        const record = await real.endScopeCall(session, request, ctx, ports);
        ends.push({ request, ctx, record });
        return record;
      },
    };
    const endScope = endingTransactions("rolled-back");
    const controller = new AbortController();

    const before = Date.now();
    const res = await withCore(spying, () =>
      POST(
        leavingRequest(
          { connection: validConnection, sql: "BEGIN; INSERT INTO t VALUES (1)" },
          controller.signal,
        ) as never,
      ),
    );
    const after = Date.now();
    const data = await parseResponseJSON<Record<string, unknown>>(res);
    controller.abort(new DOMException("The request went away.", "AbortError"));

    expect(res.status).toBe(200);
    expect(data.openTransaction).toBe("rolled-back");
    const scopes = scopesSent();
    expect(new Set(scopes).size).toBe(1);
    expect(endScope).toHaveBeenCalledTimes(1);
    expect(endScope).toHaveBeenCalledWith(scopes[0]);
    expect(ends).toHaveLength(1);
    const [end] = ends;
    expect(end?.request).toEqual({ scope: scopes[0] as string });
    expect(end?.record).toEqual({ kind: "answered", openTransaction: "rolled-back" });
    expect(end?.ctx.deadline).toBeGreaterThanOrEqual(before + CLEANUP_DEADLINE_MS);
    expect(end?.ctx.deadline).toBeLessThanOrEqual(after + CLEANUP_DEADLINE_MS);
    expect(end?.ctx.signal.aborted).toBe(false);

    // A session that does not offer the ender is sent no scope and asked to end none, and the body says nothing.
    await clearProviderCache();
    openRefinement = { calls: { console: { endScope: "not-offered" } } };
    mockQuery.mockClear();
    const plain = await withCore(spying, () =>
      POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: validConnection, sql: "SELECT 1" },
        }) as never,
      ),
    );
    expect(plain.status).toBe(200);
    expect("openTransaction" in (await parseResponseJSON<Record<string, unknown>>(plain))).toBe(false);
    expect(scopesSent()).toEqual([undefined]);
    // It is sent no scope, so the host core is asked to end none.
    expect(ends).toHaveLength(1);
  });

  test("a script whose end does not answer within 10 s answers 504 naming the end", async () => {
    const real = hostCore();
    endingTransactions("rolled-back");

    const res = await withCore(
      {
        ...real,
        endScopeCall: async () => ({
          kind: "stopped",
          reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
          settled: Promise.resolve(),
        }),
      },
      () =>
        POST(
          createMockRequest("/api/db/multi-query", {
            method: "POST",
            body: { connection: validConnection, sql: "BEGIN; INSERT INTO t VALUES (1)" },
          }) as never,
        ),
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(504);
    expect(data).toMatchObject({
      error:
        "Ending the transaction this request may have left open did not answer within 10 seconds, so Studio stopped waiting for it.",
      code: "TIMEOUT_ERROR",
      kind: "studio-timeout-refusal",
      outcome: "unknown",
    });
    expect("statements" in data).toBe(false);
  });

  test("a script the request leaves still ends its scope once the statement in flight settled", async () => {
    const real = hostCore();
    const order: string[] = [];
    let endCalls = 0;
    const counting: HostCore = {
      ...real,
      endScopeCall: (...args) => {
        endCalls += 1;
        return real.endScopeCall(...args);
      },
    };
    const started = Promise.withResolvers<void>();
    const statement = Promise.withResolvers<void>();
    mockQuery.mockImplementation(async () => {
      started.resolve();
      await statement.promise;
      order.push("statement settled");
      return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
    });
    // The route answers a request that left at once, and ends the scope once the statement settled, after the answer.
    const ended = Promise.withResolvers<void>();
    mockEndScope.mockImplementation(async () => {
      order.push("end");
      ended.resolve();
      return { openTransaction: "rolled-back" };
    });
    const controller = new AbortController();

    const answered = withCore(counting, async () => {
      const answer = POST(
        leavingRequest({ connection: validConnection, sql: "BEGIN; SELECT 2; SELECT 3" }, controller.signal) as never,
      );
      await started.promise;
      controller.abort(new DOMException("The request went away.", "AbortError"));
      expect(order).toEqual([]);
      statement.resolve();
      const response = await answer;
      await ended.promise;
      return response;
    });
    await answered;

    expect(mockQuery.mock.calls).toHaveLength(1);
    expect(order).toEqual(["statement settled", "end"]);
    expect(mockEndScope).toHaveBeenCalledWith(scopesSent()[0]);
    expect(endCalls).toBe(1);
  });

  test("a session that cannot end one is asked nothing and answers as before", async () => {
    openRefinement = { calls: { console: { endScope: "not-offered" } } };
    const req = createMockRequest("/api/db/multi-query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect("openTransaction" in data).toBe(false);
    expect(mockEndScope).not.toHaveBeenCalled();
  });
});

/**
 * A type that declares a console text bound runs one statement per request, so this route, whose SQL splitter would
 * turn one console text into several requests, refuses it before splitting anything.
 */
describe("POST /api/db/multi-query: a type that declares a console text bound", () => {
  const REFUSAL =
    "This connection type runs one statement per request: send it to POST /api/db/query, because this route would split its text into several requests.";
  let remove: () => void = () => {};

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateProvider.mockClear();
    forgetServerCatalog();
    remove = installStandInRecord({ maxTextBytes: 64 });
  });

  afterEach(() => {
    remove();
    remove = () => {};
    installServerCatalog(fileCatalog);
  });

  test("is refused with 400 naming POST /api/db/query, before the text is split or a provider acquired", async () => {
    // `;` alone splits into no statement, which answers "No valid SQL statements found" when the split runs first.
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: { id: "stand-in-1", name: "Stand-in", type: STAND_IN_TYPE }, sql: ";" },
      }) as never,
    );
    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(REFUSAL);
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
  });

  test("a type that declares no bound is split and run as before", async () => {
    // The unbounded type here is PostgreSQL, served from its provider package (#3177) by the file's catalog, with the
    // planted stand-in's bounded record beside it.
    remove();
    installServerCatalog({
      engines: new Map([...fileCatalog.engines, [STAND_IN_TYPE, standInRecord({ maxTextBytes: 64 })]]),
      unavailable: fileCatalog.unavailable,
      unloadedFieldClasses: fileCatalog.unloadedFieldClasses,
      notInUse: fileCatalog.notInUse,
    });
    remove = forgetServerCatalog;
    mockQuery.mockClear();
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1; SELECT 2" },
      }) as never,
    );
    expect(res.status).toBe(200);
    expect(sent()).toHaveLength(2);
  });
});

describe("POST /api/db/multi-query: the request's abort", () => {
  const SCRIPT = "SELECT 1; SELECT 2; SELECT 3";

  function abortableRequest(body: Record<string, unknown>, signal: AbortSignal): Request {
    return new Request("http://localhost:3000/api/db/multi-query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  }

  /**
   * The package's answers where its first unit waits until it is cancelled, then ends cancelled: the run id each unit
   * was sent, and a promise resolved once the first unit was reached.
   */
  function cancellableUnits() {
    const registered: (string | undefined)[] = [];
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mockCancel.mockImplementation(async () => {
      release.resolve();
      return { cancelled: true };
    });
    mockQuery.mockImplementation(async (_statement, request) => {
      registered.push(request.runId);
      if (registered.length === 1) {
        reached.resolve();
        await release.promise;
        throw providerError("cancelled", { message: "The query was cancelled." });
      }
      return { rows: [{ n: 1 }], fields: ["n"], rowCount: 1, executionTime: 1 };
    });
    return { registered, reached: reached.promise, release: release.resolve };
  }

  beforeEach(async () => {
    clearRateLimitState();
    await freshPackage();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  test("an abort during unit 1 of 3 cancels the request's id once and starts no further unit", async () => {
    const { registered, reached } = cancellableUnits();
    const controller = new AbortController();
    const answer = POST(
      abortableRequest({ connection: validConnection, sql: SCRIPT, queryId: "q-1-script" }, controller.signal) as never,
    );
    await reached;
    controller.abort();
    await answer;
    expect(registered).toEqual(["q-1-script"]);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockCancel).toHaveBeenCalledWith("q-1-script");
  });

  test("a unit that ends cancelled starts no further unit, with no abort at all", async () => {
    mockQuery.mockImplementation(async () => {
      throw providerError("cancelled", { message: "The query was cancelled." });
    });
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: SCRIPT, queryId: "q-2-script" },
      }) as never,
    );
    const body = await parseResponseJSON<{ executedCount: number }>(res);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(body.executedCount).toBe(1);
  });

  test("a request aborted before the handler starts no statement", async () => {
    const { registered } = cancellableUnits();
    const controller = new AbortController();
    controller.abort();
    const res = await POST(
      abortableRequest({ connection: validConnection, sql: SCRIPT, queryId: "q-3-script" }, controller.signal) as never,
    );
    expect(registered).toEqual([]);
    expect([400, 499]).toContain(res.status);
  });

  test("a session without cancel is asked nothing and the loop still stops", async () => {
    openRefinement = { calls: { console: { cancel: "not-offered" } } };
    const seen: (string | undefined)[] = [];
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mockQuery.mockImplementation(async (_statement, request) => {
      seen.push(request.runId);
      reached.resolve();
      await release.promise;
      return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
    });
    const controller = new AbortController();
    const answer = POST(
      abortableRequest({ connection: validConnection, sql: SCRIPT, queryId: "q-4-script" }, controller.signal) as never,
    );
    await reached.promise;
    controller.abort();
    release.resolve();
    await answer;
    // The unit carries the request's id as its run's name, the session is asked no cancel, and unit 2 never starts.
    expect(seen).toEqual(["q-4-script"]);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  test("a queryId that is not a string is refused before any provider work", async () => {
    const res = await POST(
      createMockRequest("/api/db/multi-query", {
        method: "POST",
        body: { connection: validConnection, sql: SCRIPT, queryId: 42 },
      }) as never,
    );
    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toBe("queryId must be a string");
    expect(editorOpens).toBe(0);
  });

  test("a cancel that rejects still lets the route answer, and logs no secret", async () => {
    const { registered, reached, release } = cancellableUnits();
    mockCancel.mockImplementation(async () => {
      release();
      throw new Error("token sentinel-SECRET-9");
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const controller = new AbortController();
      const answer = POST(
        abortableRequest(
          { connection: validConnection, sql: SCRIPT, queryId: "q-5-script" },
          controller.signal,
        ) as never,
      );
      await reached;
      controller.abort();
      const res = await answer;
      expect(res.status).toBe(200);
      expect(registered).toEqual(["q-5-script"]);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("sentinel-SECRET-9");
    } finally {
      warn.mockRestore();
    }
  });
});

const { recordGovernanceSnapshot, resetGovernanceState } = await import("@/lib/governance/state");
const { validateSettings } = await import("@/lib/governance/settings");
const { grantedSnapshot } = await import("../../helpers/governance/granted-snapshot");
const { queryEventInput } = await import("../../helpers/governance/query-event-input");
const { flushQueryEvents, queryEventSinkState, recordQueryEvent, resetQueryEventSink } =
  await import("@/lib/query-events/sink");
const { SeedConnectionError: MockedSeedConnectionError } =
  (await import("@/lib/seed/resolve-connection")) as unknown as {
    SeedConnectionError: new (message: string, statusCode: number, code?: string) => Error;
  };
const { logger } = await import("@/lib/logger");

/**
 * The query events of a script (docs/GOVERNANCE.md#query-events): under governance one `multi-query` event per unit
 * that ran, with its index and one correlation id for the whole request, no row for a unit that never ran, and one
 * `refused` event for a request turned away before any unit ran. The sink, the builder and the admission gate are the
 * real ones; only the insert is faked, and every test reads the rows the sink handed to it.
 */
describe("control 3.43, 3.47: POST /api/db/multi-query: query events under governance", () => {
  const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
  const governedSession = {
    role: "user",
    username: "alice@example.com",
    idpSubject: SUBJECT,
    idpIssuer: "https://idp.example.test",
  };
  /** A governed record as `resolveServedConnection` hands it out under a read grant. */
  const governedConnection = {
    id: "seed:orders",
    name: "Orders",
    type: "postgres",
    host: "orders.db.example.internal",
    port: 5432,
    database: "orders",
    user: "reader",
    password: "example-only-read-password",
    managed: true,
    literal: true,
    grantLevel: "read",
  };
  const ENV: Readonly<Record<string, string>> = {
    GOVERNANCE_SOURCE: "postgres",
    GOVERNANCE_POSTGRES_URL: "postgresql://libredb_studio@db.internal:5432/libredb?sslmode=verify-full",
    GOVERNANCE_INSTANCE_ID: "libredb-studio",
  };
  let saved: Record<string, string | undefined> = {};

  function settings(...rows: { readonly key: string; readonly value: unknown }[]): void {
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings(
        rows.map(({ key, value }) => ({ key, value, updated_at: new Date() })),
        1,
      ),
    });
  }

  /** Every event the sink holds, inserted at once, as the shutdown flush inserts them. */
  async function recordedEvents(): Promise<QueryEventRow[]> {
    await flushQueryEvents();
    return insertedEvents;
  }

  function run(body: Record<string, unknown>) {
    return POST(createMockRequest("/api/db/multi-query", { method: "POST", body }) as never);
  }

  beforeEach(async () => {
    saved = {};
    for (const [name, value] of Object.entries(ENV)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    clearRateLimitState();
    insertedEvents.length = 0;
    insertFailure = null;
    settings({ key: "queryLog.statementCapture", value: "full" });
    resolveConnectionOverride = async () => governedConnection;
    mockGetSession.mockImplementation(async () => governedSession);
    await freshPackage();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("missing")) {
        throw providerError("query", { message: 'relation "missing" does not exist', sqlState: "42P01" });
      }
      return { rows: [{ id: 1 }, { id: 2 }, { id: 3 }], fields: ["id"], rowCount: 3, executionTime: 2 };
    });
  });

  afterEach(() => {
    resetQueryEventSink();
    resetGovernanceState();
    resolveConnectionOverride = undefined;
    insertFailure = null;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  test("governance: a failed unit's query event records no part of the credential its error held", async () => {
    const password = crypto.randomUUID();
    resolveConnectionOverride = async () => ({ ...governedConnection, password });
    mockQuery.mockImplementation(async () => {
      throw providerError("query", { message: `syntax error near ${password}` });
    });

    const res = await run({ connectionId: "seed:orders", sql: "SELECT 1" });

    expect(res.status).toBe(200);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "error", error_code: "QUERY_ERROR" });
    expect(JSON.stringify(events)).not.toContain(password);
  });

  test("governance: one event per executed unit and none after the first error", async () => {
    const res = await run({
      connectionId: "seed:orders",
      sql: "SELECT id FROM orders; SELECT * FROM missing; SELECT id FROM customers",
    });

    expect(res.status).toBe(200);
    const events = await recordedEvents();
    expect(events.map((event) => [event.unit_index, event.status])).toEqual([
      [0, "success"],
      [1, "error"],
    ]);
    expect(events[0]).toMatchObject({
      source: "multi-query",
      subject: SUBJECT,
      connection_id: "orders",
      engine: "postgres",
      access_level: "read",
      statement: "SELECT id FROM orders",
      row_count: 3,
    });
    expect(events[1]).toMatchObject({ statement: "SELECT * FROM missing", error_code: "42P01", row_count: null });
    const correlationId = events[0].correlation_id;
    expect(correlationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(events[1].correlation_id).toBe(correlationId);
  });

  test("governance: the last unit keeps the text the user wrote, not the bound added to it", async () => {
    await run({ connectionId: "seed:orders", sql: "SELECT id FROM orders" });

    const events = await recordedEvents();
    expect(sent()).toEqual(["SELECT id FROM orders LIMIT 501"]);
    expect(events.map((event) => event.statement)).toEqual(["SELECT id FROM orders"]);
  });

  test("governance: each request has a correlation id of its own", async () => {
    await run({ connectionId: "seed:orders", sql: "SELECT 1" });
    await run({ connectionId: "seed:orders", sql: "SELECT 2" });

    const events = await recordedEvents();
    expect(events).toHaveLength(2);
    expect(events[0].correlation_id).not.toBe(events[1].correlation_id);
  });

  test("governance: a cancelled unit records status cancelled", async () => {
    mockQuery.mockImplementation(async () => {
      throw providerError("cancelled", { message: "The query was cancelled." });
    });

    await run({ connectionId: "seed:orders", sql: "SELECT pg_sleep(60); SELECT 2" });

    const events = await recordedEvents();
    expect(events.map((event) => [event.unit_index, event.status])).toEqual([[0, "cancelled"]]);
  });

  test("governance: refuse mode with a backing-off sink answers 503 AUDIT_UNAVAILABLE and records one refused event", async () => {
    settings({ key: "queryLog.onSinkFailure", value: "refuse" });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      insertFailure = { sqlstate: "08006", reason: "08006" };
      recordQueryEvent(queryEventInput());
      await flushQueryEvents();

      const res = await run({ connectionId: "seed:orders", sql: "SELECT 1; SELECT 2" });

      expect(res.status).toBe(503);
      expect(((await res.json()) as { code: string }).code).toBe("AUDIT_UNAVAILABLE");
      expect(editorOpens).toBe(0);
      expect(mockQuery).not.toHaveBeenCalled();

      insertFailure = null;
      const refused = (await recordedEvents()).filter((event) => event.source === "multi-query");
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({
        status: "refused",
        engine: "postgres",
        access_level: "read",
        unit_index: null,
        error_code: "AUDIT_UNAVAILABLE",
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("governance: a non-granted id records a refused event with null engine and access level", async () => {
    resolveConnectionOverride = async () => {
      throw new MockedSeedConnectionError(
        "Connection not found: it does not exist or is not granted to you",
        404,
        "CONNECTION_NOT_FOUND",
      );
    };

    const res = await run({ connectionId: "seed:payroll", sql: "SELECT 1; SELECT 2" });

    expect(res.status).toBe(404);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: "multi-query",
      status: "refused",
      connection_id: "payroll",
      engine: null,
      access_level: null,
      statement: null,
      error_code: "CONNECTION_NOT_FOUND",
    });
  });

  test("governance: a request refused as malformed records nothing", async () => {
    const res = await run({ connectionId: "seed:orders", sql: "   " });

    expect(res.status).toBe(400);
    expect(await recordedEvents()).toEqual([]);
  });

  test("governance: a script that writes on a production connection with no confirmation field is asked in advisory and records nothing", async () => {
    resolveConnectionOverride = async () => ({ ...governedConnection, environment: "production" });
    // A signed session carries its issue time, which the 428's token binds.
    mockGetSession.mockImplementation(async () => ({ ...governedSession, iat: 1_700_000_000 }));

    const res = await run({ connectionId: "seed:orders", sql: "SELECT 1; DELETE FROM orders" });

    expect(res.status).toBe(428);
    expect(editorOpens).toBe(0);
    expect(await recordedEvents()).toEqual([]);
  });

  test("with governance off the route records nothing", async () => {
    process.env.GOVERNANCE_SOURCE = "";

    const res = await run({ connectionId: "seed:orders", sql: "SELECT 1; SELECT * FROM missing" });

    expect(res.status).toBe(200);
    expect(queryEventSinkState().queued).toBe(0);
    expect(await recordedEvents()).toEqual([]);
  });
});

// A JSON `null` body or one that is not JSON at all answered 500 INTERNAL_ERROR with the runtime's own text ("Cannot destructure property 'sql' ...").
// Any body that is not a JSON object is the caller's malformed request, answered before any connection resolves.
describe("POST /api/db/multi-query: a body that is not a JSON object", () => {
  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["a string", '"x"'],
    ["text that is not JSON", "{not json"],
  ])("a body that is %s answers 400 and opens no session", async (_label, raw) => {
    editorOpens = 0;
    const res = await POST(
      new Request("http://localhost:3000/api/db/multi-query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON(res)).toEqual({ error: "Invalid request body" });
    expect(editorOpens).toBe(0);
  });
});

// ─── The server's confirmation of a run (FND-5) ─────────────────────────────
describe("control 3.47: POST /api/db/multi-query: the server's confirmation of a run", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  const session = { role: "user" as const, username: "alice", iat: 1_700_000_000 };
  const SCRIPT = "SELECT 1; DROP TABLE t";
  let warn: ReturnType<typeof spyOn>;
  let admit: ReturnType<typeof spyOn>;

  function run(body: Record<string, unknown>) {
    return POST(createMockRequest("/api/db/multi-query", { method: "POST", body }) as never);
  }

  function nothingRan(): void {
    expect(editorOpens).toBe(0);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    clearRateLimitState();
    forgetUsedRunConfirmations();
    await freshPackage();
    mockGetSession.mockImplementation(async () => session);
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    admit = spyOn(admission, "admitQueryExecution");
  });

  afterEach(() => {
    warn.mockRestore();
    admit.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  describe("server confirmation, advisory", () => {
    test("a script that writes, sent without the field, runs and its answer says unconfirmed", async () => {
      const res = await run({ connection: validConnection, sql: SCRIPT });
      expect(res.status).toBe(200);
      const body = await parseResponseJSON<{ confirmation?: string; executedCount: number }>(res);
      expect(body.confirmation).toBe("unconfirmed");
      expect(body.executedCount).toBe(2);
      expect(
        warn.mock.calls.filter(
          (call: unknown[]) => (call[1] as { route?: string } | undefined)?.route === "api/db/multi-query",
        ),
      ).toEqual([
        [
          "A statement that needs a confirmation ran without one",
          { route: "api/db/multi-query", type: "postgres", user: "alice" },
        ],
      ]);
    });

    test("a script of reads runs with no field in its answer", async () => {
      const res = await run({ connection: validConnection, sql: "SELECT 1; SELECT 2" });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
    });
  });

  describe("server confirmation, ask", () => {
    test.each(["advisory", "required"])("a script that writes and asks is answered 428 in %s mode", async (mode) => {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      const res = await run({ connection: validConnection, sql: SCRIPT, confirmation: "ask" });
      expect(res.status).toBe(428);
      expect(await parseResponseJSON(res)).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
      nothingRan();
    });

    test.each(["advisory", "required"])(
      "a script that writes and asks as a result is answered 200 with the offer in %s mode, and its token runs it once",
      async (mode) => {
        process.env.LIBREDB_RUN_CONFIRMATION = mode;
        const res = await run({ connection: validConnection, sql: SCRIPT, confirmation: "ask-as-result" });
        expect(res.status).toBe(200);
        const body = await parseResponseJSON<{ outcome: string; confirmation: { token: unknown } }>(res);
        const { token } = body.confirmation;
        expect(typeof token).toBe("string");
        expect(body.outcome).toBe("confirmation-required");
        nothingRan();
        const confirmed = { connection: validConnection, sql: SCRIPT, confirmation: { token } };
        expect((await run(confirmed)).status).toBe(200);
        expect(mockQuery).toHaveBeenCalledTimes(2);
        const again = await run(confirmed);
        expect(again.status).toBe(400);
        expect(await parseResponseJSON(again)).toMatchObject({ code: "CONFIRMATION_INVALID" });
      },
    );

    test("a malformed field is refused before anything is built", async () => {
      const res = await run({ connection: validConnection, sql: SCRIPT, confirmation: ["ask"] });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toEqual({ error: CONFIRMATION_FIELD_MESSAGE });
      nothingRan();
    });
  });

  describe("server confirmation, required", () => {
    beforeEach(() => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
    });

    test("the 428's token runs the script once, and a second use is refused", async () => {
      const asked = await run({ connection: validConnection, sql: SCRIPT });
      expect(asked.status).toBe(428);
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(asked)).confirmation;
      const confirmed = { connection: validConnection, sql: SCRIPT, confirmation: { token } };
      const ran = await run(confirmed);
      expect(ran.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(ran)).not.toHaveProperty("confirmation");
      const again = await run(confirmed);
      expect(again.status).toBe(400);
      expect(await parseResponseJSON(again)).toEqual({
        error: "this confirmation has already been used",
        code: "CONFIRMATION_INVALID",
      });
    });

    test("a token issued for the single-statement route is refused here", async () => {
      // The same statement, asked on POST /api/db/query's route name, through the token module itself.
      const { mintRunConfirmation, runConfirmationIssuerForSession } = await import("@/lib/api/run-confirmation-token");
      const issued = await mintRunConfirmation({
        issuer: runConfirmationIssuerForSession(session),
        connection: validConnection as never,
        fingerprintFields: [],
        catalog: undefined,
        route: "query",
        statement: SCRIPT,
        params: undefined,
        verdict: { decision: "confirm", unreadable: false, typedConfirmation: null, classificationFailed: false },
      });
      const res = await run({ connection: validConnection, sql: SCRIPT, confirmation: { token: issued.token } });
      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(
        "this confirmation was issued for another route",
      );
    });
  });

  describe("server confirmation, a statement the client let through", () => {
    test("required answers 428 for a script whose second statement is the write, and runs nothing", async () => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      const res = await run({ connection: validConnection, sql: SCRIPT });
      expect(res.status).toBe(428);
      nothingRan();
    });
  });

  describe("server confirmation, order", () => {
    test.each([
      ["a missing statement", { connection: validConnection, confirmation: "ask" }],
      ["bad page bounds", { connection: validConnection, sql: SCRIPT, options: { offset: -1 }, confirmation: "ask" }],
      ["a statement that is not text", { connection: validConnection, sql: 7, confirmation: "ask" }],
    ] as const)("%s is refused for its fields whatever the confirmation holds", async (_label, body) => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      const res = await run(body as Record<string, unknown>);
      expect(res.status).toBe(400);
      nothingRan();
    });
  });

  describe("server confirmation, production", () => {
    test("advisory asks a script that writes on production and sends no field, and nothing runs", async () => {
      const name = crypto.randomUUID();
      const production = { ...validConnection, name, environment: "production" };
      const res = await run({ connection: production, sql: "SELECT 1; DELETE FROM t" });
      expect(res.status).toBe(428);
      const { confirmation } = await parseResponseJSON<{
        confirmation: { token: string; typedConfirmation: unknown };
      }>(res);
      expect(confirmation.token).toEqual(expect.any(String));
      expect(confirmation.typedConfirmation).toEqual({ type: "connection-name", expected: name, targets: [] });
      nothingRan();
    });

    test("advisory still runs a script that writes with no field off production, marked unconfirmed", async () => {
      const staging = { ...validConnection, name: crypto.randomUUID(), environment: "staging" };
      const res = await run({ connection: staging, sql: "SELECT 1; DELETE FROM t" });
      expect(res.status).toBe(200);
      expect((await parseResponseJSON<{ confirmation?: string }>(res)).confirmation).toBe("unconfirmed");
    });

    test("advisory runs a read script on production with no field", async () => {
      const production = { ...validConnection, name: crypto.randomUUID(), environment: "production" };
      const res = await run({ connection: production, sql: "SELECT 1; SELECT 2" });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
    });

    test("a script that writes on production asks for the name, and runs once with it", async () => {
      const name = crypto.randomUUID();
      const production = { ...validConnection, name, environment: "production" };
      const script = "SELECT 1; DELETE FROM t";
      const asked = await run({ connection: production, sql: script, confirmation: "ask" });
      expect(asked.status).toBe(428);
      const { confirmation } = await parseResponseJSON<{
        confirmation: { token: string; typedConfirmation: unknown };
      }>(asked);
      expect(confirmation.typedConfirmation).toEqual({ type: "connection-name", expected: name, targets: [] });
      const tokenOnly = await run({ connection: production, sql: script, confirmation: { token: confirmation.token } });
      expect(tokenOnly.status).toBe(428);
      const wrong = await run({
        connection: production,
        sql: script,
        confirmation: { token: confirmation.token, typed: crypto.randomUUID() },
      });
      expect(wrong.status).toBe(400);
      nothingRan();
      const ran = await run({
        connection: production,
        sql: script,
        confirmation: { token: confirmation.token, typed: name },
      });
      expect(ran.status).toBe(200);
      expect(await parseResponseJSON<{ executedCount: number }>(ran)).toMatchObject({ executedCount: 2 });
    });
  });
});

/**
 * The script's units on the host core: each unit is one host core console execute, under its own deadline and the
 * request's signal; the connection opens within its engine's connect budget and while the request stays; a malformed
 * statement timeout is refused before anything is split or opened; and a script run before the host core is installed
 * sends nothing. The unit deadline itself is held by tests/unit/lib/api/editor-script.test.ts and its bounded child;
 * here a core of the test's answers the stop.
 */
describe("POST /api/db/multi-query: the host core", () => {
  /** A request to this route that the test can abort. */
  function leavingRequest(body: Record<string, unknown>, signal: AbortSignal): Request {
    return new Request("http://localhost:3000/api/db/multi-query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  }

  beforeEach(async () => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
    await freshPackage();
    mockQuery.mockImplementation(async () => ({ rows: [{ n: 1 }], fields: ["n"], rowCount: 1, executionTime: 1 }));
  });

  test("every unit of a script runs through the host core's console execute, one call per unit", async () => {
    const real = hostCore();
    const statements: string[] = [];
    const counting: HostCore = {
      ...real,
      executeCall: (session, request, ctx, limits, ports) => {
        statements.push(request.statement);
        return real.executeCall(session, request, ctx, limits, ports);
      },
    };

    const res = await withCore(counting, () =>
      POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: validConnection, sql: "SELECT 1; SELECT 2; SELECT 3" },
        }) as never,
      ),
    );

    expect(res.status).toBe(200);
    // Studio bounds the last unit in PostgreSQL's paging before the call, so the host core is handed it bounded.
    expect(statements).toEqual(["SELECT 1", "SELECT 2", "SELECT 3 LIMIT 501"]);
    expect(sent()).toEqual(statements);
  });

  test("a unit that does not answer within its deadline is answered as that unit's error with Studio's sentence, and no further unit starts", async () => {
    const real = hostCore();
    const settled = Promise.withResolvers<void>();
    const endReached = Promise.withResolvers<void>();
    mockEndScope.mockImplementation(async () => {
      endReached.resolve();
      return { openTransaction: "rolled-back" };
    });
    let calls = 0;
    const stopping: HostCore = {
      ...real,
      executeCall: (...args) => {
        calls += 1;
        if (calls !== 2) return real.executeCall(...args);
        return Promise.resolve({
          kind: "stopped",
          reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
          settled: settled.promise,
        });
      },
    };

    const res = await withCore(stopping, async () => {
      const answered = await POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: validConnection, sql: "BEGIN; SELECT 2; SELECT 3" },
        }) as never,
      );
      // The scope is ended once the stopped unit settled, after the answer.
      expect(mockEndScope).not.toHaveBeenCalled();
      settled.resolve();
      await endReached.promise;
      return answered;
    });
    const data = await parseResponseJSON<{
      executedCount: number;
      hasError: boolean;
      openTransaction?: string;
      statements: { status: string; error?: string }[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.executedCount).toBe(2);
    expect(data.hasError).toBe(true);
    expect(data.statements[1]).toMatchObject({
      status: "error",
      error:
        "The statement did not answer within its timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.",
    });
    expect("openTransaction" in data).toBe(false);
    expect(calls).toBe(2);
    const scopes = scopesSent();
    expect(scopes).toHaveLength(1);
    expect(mockEndScope.mock.calls).toEqual([[scopes[0] as string]]);
  });

  test("a malformed connection queryTimeout is refused with the query route's sentence before anything is split or opened", async () => {
    for (const queryTimeout of ["abc", 0, 1.5]) {
      // oxlint-disable-next-line no-await-in-loop -- one value at a time, so each answer is read alone.
      const res = await POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: { ...validConnection, queryTimeout }, sql: "SELECT 1; SELECT 2" },
        }) as never,
      );

      expect(res.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- the answer of the value just sent.
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(queryTimeoutError(queryTimeout) as string);
    }
    expect(queryTimeoutError("abc")).toBe(
      "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.",
    );
    expect(editorOpens).toBe(0);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("a request that leaves while its connection opens is answered 499 at once and runs no unit", async () => {
    const opening = Promise.withResolvers<void>();
    mockOpen.mockImplementation((ctx) => {
      // An open that never connects: only the caller's signal can end it.
      opening.resolve();
      return new Promise<never>((_resolve, reject) => {
        ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
      });
    });
    const controller = new AbortController();

    const answer = POST(
      leavingRequest({ connection: validConnection, sql: "SELECT 1; SELECT 2" }, controller.signal) as never,
    );
    await opening.promise;
    controller.abort(new DOMException("The request went away.", "AbortError"));
    const res = await answer;

    expect(res.status).toBe(499);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("a script run before the host core is installed fails by name and sends no unit", async () => {
    const real = hostCore();
    const errors: unknown[][] = [];
    const error = spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    forgetHostCore();
    let res: Response;
    try {
      res = await POST(
        createMockRequest("/api/db/multi-query", {
          method: "POST",
          body: { connection: validConnection, sql: "SELECT 1; SELECT 2" },
        }) as never,
      );
    } finally {
      installHostCore(real, "test");
      error.mockRestore();
    }

    expect(res.status).toBe(500);
    expect(errors.some((args) => args.some((arg) => arg instanceof HostCoreBootOrderError))).toBe(true);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
