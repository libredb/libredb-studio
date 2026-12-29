/**
 * `POST /api/db/profile` on PostgreSQL, the engine its provider package serves (#3177), through the real provider
 * factory and the real host core: the package's manifest, register row and record are the committed ones, and its
 * implementation is this file's (`servingCommittedPackageOver`), whose execute answers each statement the profile
 * composes with what a case states, so no case dials a database. The cases pin the route's own behaviour: the
 * statements it composes from the object's address, how each measure's refusal is reported and which failure ends the
 * profile, the provider text it withholds, how the host core's stops reach the answer, and the query event it records
 * under governance. The legacy provider's own path (its connected capabilities read after connect, its `prepareQuery`
 * bound and its error classes) is deleted in M18a (backlog PP398), and its cases left this file when PostgreSQL moved
 * into its package; a package engine's record refusal, its failed open and its own words are held in
 * tests/api/db/profile-package-engine.test.ts.
 *
 * `@/lib/auth`, the served connection resolve and the query event sink are mocked; the factory's editor open is
 * wrapped to count the route's opens, calling the real function. Nothing awaits a timer before asserting on a promise
 * a later timer settles: a held read signals when the package was reached, and is settled with a plain `await`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ExecuteAnswer, ExecuteRequest, OpenAnswer, OpenContext, ProviderImpl } from "@libredb/provider-sdk/calls";
import { deadlineSignal } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { grantedSnapshot } from "../../helpers/governance/granted-snapshot";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { governanceEnabled } from "@/lib/governance/config";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { validateSettings } from "@/lib/governance/settings";
import { buildQueryEvent, queryEventPolicy } from "@/lib/query-events/build";
import type { QueryEventInput } from "@/lib/query-events/types";
import type { QueryEventSinkState } from "@/lib/query-events/sink";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { withRecordingHostCore } from "../../helpers/recording-host-core";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";

// The route reads every statement through the host core, so the file installs one, as the server's composition root
// does.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── The package's implementation ───────────────────────────────────────────
/** What a statement answers: its rows, each a record of its fields, under the fields in order. */
interface Answered {
  readonly rows: readonly Record<string, unknown>[];
  readonly fields: readonly string[];
}

/** An answer of `rows` under `fields`. */
function answered(rows: Record<string, unknown>[], fields: string[]): Answered {
  return { rows, fields };
}

/** What a held read answers once its test has asserted: no row, after the profile stopped waiting for it. */
const NO_ROWS: Answered = { rows: [], fields: [] };

/**
 * What the package's execute answers each statement: `answer`'s rows as one result, each row's cells in the order of
 * its fields, in batches no larger than the pump asks for.
 */
function executeAnswer({ rows, fields }: Answered): ExecuteAnswer {
  const cells = rows.map((row) => fields.map((field) => row[field]));
  let at = 0;
  return {
    results: [
      {
        columns: fields.map((name) => ({ name })),
        next: (limit) => {
          const batch = cells.slice(at, at + limit.maxRows);
          at += batch.length;
          return Promise.resolve({ rows: batch, done: at >= cells.length });
        },
        close: () => Promise.resolve(),
      },
    ],
    warnings: [],
    executionTimeMs: 0,
    pageApplied: false,
  };
}

/** A profile of `id` over two rows, the sample rows as `sample` gives them. */
function profiledSql(sample: () => Record<string, unknown>[] = () => [{ id: 1 }, { id: 2 }]) {
  return async (statement: string): Promise<Answered> => {
    if (statement.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 2 }], ["total"]);
    if (statement.includes("non_null_count")) {
      const row = { total_count: 2, non_null_count: 2, distinct_count: 2, min_value: 1, max_value: 2 };
      return answered([row], Object.keys(row));
    }
    return answered(sample(), ["id"]);
  };
}

/** Each statement the package's execute is sent answers what this mock answers; a profile of two rows by default. */
const mockQuery = mock<(statement: string, request: ExecuteRequest) => Promise<Answered>>(
  profiledSql() as (statement: string, request: ExecuteRequest) => Promise<Answered>,
);
/** Each open answers a fresh handle, unless a case holds it. */
const mockOpen = mock<(ctx: OpenContext) => Promise<OpenAnswer<object>>>(async () => ({ handle: {} }));
const IMPL: ProviderImpl<object> = {
  open: (ctx) => mockOpen(ctx),
  close: async () => {},
  health: () => Promise.reject(new Error("the profile route reads no health")),
  console: {
    execute: async (_handle, request: ExecuteRequest) => executeAnswer(await mockQuery(request.statement, request)),
  },
};

/** The statements the package's execute was sent, in order. */
const sent = (): string[] => mockQuery.mock.calls.map(([statement]) => statement);

beforeAll(async () => {
  installServerCatalog(await servingCommittedPackageOver("provider-postgres", IMPL as ProviderImpl<unknown>));
});
afterAll(forgetServerCatalog);

const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => ({
  role: "admin",
  username: "admin",
}));

// ─── Mock auth + seed resolution BEFORE importing the route ─────────────────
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

// The query event sink, standing in for the real one: it keeps what a route records, and only under governance, as
// the real `recordQueryEvent()` does, and reports the state a test gives it, which the admission gate reads.
const recordedEvents: QueryEventInput[] = [];
let sinkState: QueryEventSinkState = {
  queued: 0,
  dropped: 0,
  rejected: 0,
  lastFlushAt: null,
  backingOff: false,
  lastSqlstate: null,
};
mock.module("@/lib/query-events/sink", () => ({
  QUERY_EVENT_QUEUE_CAPACITY: 10_000,
  QUERY_EVENT_BATCH_ROWS: 500,
  recordQueryEvent: (input: QueryEventInput) => {
    if (governanceEnabled()) recordedEvents.push(input);
  },
  queryEventSinkState: () => sinkState,
  queryEventSinkClosed: () => false,
  flushQueryEvents: async () => {},
  resetQueryEventSink: () => {},
}));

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
  return {
    resolveServedConnection: mock(async (body: Record<string, unknown>) => {
      if (!body.connection && !body.connectionId) {
        throw new SeedConnectionError("Either connection or connectionId is required", 400);
      }
      const connection = body.connection as { type: string };
      return { connection, engine: servedEngineRecord(connection.type) };
    }),
    SeedConnectionError,
  };
});

// ─── The factory's editor open, counted around the real one ─────────────────
/**
 * How many editor opens the route asked for, around the real function, which is held before its module is mocked: a
 * mocked module's namespace object answers the mock, so a delegate read through it would call itself.
 */
let editorOpens = 0;
const realFactory = { ...(await import("@/lib/db/factory")) };
const openEditorSession = realFactory.getOrCreateEditorSession;
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateProvider: () => Promise.reject(new Error("the legacy provider's open was reached")),
  getOrCreateEditorSession: (...args: Parameters<typeof openEditorSession>) => {
    editorOpens += 1;
    return openEditorSession(...args);
  },
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/profile/route");
const { contextOn, EXECUTE_SLACK_MS, queryTimeoutError } = await import("@/lib/api/editor-query");
const { DEFAULT_QUERY_TIMEOUT } = await import("@/lib/db/types");
const { clearProviderCache } = await import("@/lib/db/factory");
afterAll(clearProviderCache);

/** Every case starts with no session open, a profile of two rows answered, and nothing counted. */
async function freshState(): Promise<void> {
  await clearProviderCache();
  clearRateLimitState();
  editorOpens = 0;
  mockOpen.mockReset();
  mockOpen.mockImplementation(async () => ({ handle: {} }));
  mockQuery.mockReset();
  mockQuery.mockImplementation(profiledSql());
}

// ─── Fixtures ───────────────────────────────────────────────────────────────
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

/** A request on `signal`, as a browser's request is aborted when its client leaves. */
function abortableRequest(body: Record<string, unknown>, signal: AbortSignal): Request {
  return new Request("http://localhost:3000/api/db/profile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/** Runs `run` on a core `make` builds around the installed one, and puts the installed one back however it ends. */
async function withCoreAround<T>(make: (real: HostCore) => HostCore, run: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(make(real), "test");
  try {
    return await run();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

/** Runs `run` with the second execute call given a deadline `ms` out and a signal that aborts at it alone. */
function withSecondCallDeadline<T>(ms: number, run: () => Promise<T>): Promise<T> {
  let calls = 0;
  return withCoreAround(
    (real) => ({
      ...real,
      executeCall: (session, request, ctx, limits, ports) => {
        calls += 1;
        if (calls !== 2) return real.executeCall(session, request, ctx, limits, ports);
        const deadline = Date.now() + ms;
        return real.executeCall(session, request, contextOn(deadline, deadlineSignal(deadline)), limits, ports);
      },
    }),
    run,
  );
}

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("control 3.43: POST /api/db/profile", () => {
  beforeEach(async () => {
    await freshState();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
  });

  // The column name arrives in the request. It used to be embedded as a string literal
  // (`'<col>' as column_name`), which needed the dialect's literal quoting (#290); the
  // statement no longer carries the name as a value at all, only as a quoted identifier.
  test("never writes the column name into the statement as a string literal", async () => {
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: {
        connection: validConnection,
        tablePath: ["public", "users"],
        columns: ["a\\' UNION SELECT 1 -- "],
      },
    });

    await POST(req as never);

    const emitted = sent().join("\n");
    expect(emitted).toContain(`"a\\' UNION SELECT 1 -- "`);
    expect(emitted).not.toContain("column_name");
  });

  test("no statement carries a PostgreSQL cast, and the sample is sent with its page", async () => {
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["public", "users"], columns: ["id", "name"] },
    });

    await POST(req as never);

    for (const statement of sent()) expect(statement).not.toContain("::");
    // The sample's bound is written by Studio in the paging PostgreSQL's record states, one row past five, and the
    // statement is then sent as written.
    expect(mockQuery.mock.calls.at(-1)?.[1]).toEqual({
      statement: 'SELECT "id", "name" FROM public.users LIMIT 6',
      page: { unlimited: true },
    });
  });

  test("reads result aliases whatever case the engine folded them to", async () => {
    // Oracle folds an unquoted alias to upper case: `total` comes back as `TOTAL`.
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ TOTAL: 3 }], ["TOTAL"]);
      if (sql.includes("non_null_count")) {
        const row = {
          TOTAL_COUNT: 3,
          NON_NULL_COUNT: 2,
          DISTINCT_COUNT: 2,
          MIN_VALUE: "2026-01-02T00:00:00.000Z",
          MAX_VALUE: BigInt("12345678901234567890"),
        };
        return answered([row], Object.keys(row));
      }
      return answered([{ ID: 1 }, { ID: null }], ["ID"]);
    });
    const body = { connection: validConnection, tablePath: ["APP", "EMP"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ totalRows: number; columns: Record<string, unknown>[] }>(res);

    expect(res.status).toBe(200);
    expect(data.totalRows).toBe(3);
    expect(data.columns[0]).toMatchObject({
      name: "id",
      totalRows: 3,
      nullCount: 1,
      nullPercent: 33,
      distinctCount: 2,
      minValue: "2026-01-02T00:00:00.000Z",
      maxValue: "12345678901234567890",
      sampleValues: ["1", "NULL"],
    });
  });

  test("a measure the engine refuses is reported with its reason, and the others are kept", async () => {
    // SQL Server refuses COUNT(DISTINCT) on `text`; PostgreSQL has no MIN(boolean). The
    // one-statement profile fails, and each measure is then asked on its own.
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 4 }], ["total"]);
      if (sql.includes("COUNT(DISTINCT")) {
        throw providerError("query", { message: "The text data type cannot be selected as DISTINCT" });
      }
      if (sql.includes("MIN(")) return answered([{ min_value: null, max_value: null }], ["min_value", "max_value"]);
      if (sql.includes("non_null_count")) {
        return answered([{ total_count: 4, non_null_count: 3 }], ["total_count", "non_null_count"]);
      }
      return answered([], []);
    });
    const body = { connection: validConnection, tablePath: ["dbo", "notes"], columns: ["body"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(res.status).toBe(200);
    expect(data.columns[0]).toEqual({
      name: "body",
      totalRows: 4,
      nullCount: 1,
      nullPercent: 25,
      warnings: ["Distinct count: The text data type cannot be selected as DISTINCT"],
      sampleValues: [],
    });
    expect(sent().slice(1, 5)).toEqual([
      'SELECT COUNT(*) AS total_count, COUNT("body") AS non_null_count, COUNT(DISTINCT "body") AS distinct_count, MIN("body") AS min_value, MAX("body") AS max_value FROM dbo.notes',
      'SELECT COUNT(*) AS total_count, COUNT("body") AS non_null_count FROM dbo.notes',
      'SELECT COUNT(DISTINCT "body") AS distinct_count FROM dbo.notes',
      'SELECT MIN("body") AS min_value, MAX("body") AS max_value FROM dbo.notes',
    ]);
  });

  test("an error that holds the connection's credential keeps its status and code and holds none of it", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    const failing = (message: string) =>
      mockQuery.mockImplementation(async () => {
        throw providerError("query", { message });
      });
    const send = () =>
      POST(
        createMockRequest("/api/db/profile", {
          method: "POST",
          body: { connection, tablePath: ["public", "users"], columns: ["id"] },
        }) as never,
      );

    failing(`relation for ${password} does not exist`);
    const withheld = await send();
    const body = await parseResponseJSON<Record<string, unknown>>(withheld);
    expect(withheld.status).toBe(400);
    expect(body).toMatchObject({ code: "QUERY_ERROR" });
    expect(JSON.stringify(body)).not.toContain(password);

    failing("relation does not exist");
    const clean = await send();
    expect(clean.status).toBe(400);
    expect(await parseResponseJSON(clean)).toMatchObject({ code: "QUERY_ERROR", error: "relation does not exist" });
  });

  test("a column refusal that holds the connection's credential answers no part of it in its error and warnings", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 4 }], ["total"]);
      if (sql.includes("geom")) throw providerError("query", { message: `type refused for ${password}` });
      if (sql.includes("COUNT(DISTINCT")) {
        throw providerError("query", { message: `DISTINCT refused for ${password}` });
      }
      if (sql.includes("MIN(")) throw providerError("query", { message: "MIN refused" });
      if (sql.includes("non_null_count")) {
        return answered([{ total_count: 4, non_null_count: 3 }], ["total_count", "non_null_count"]);
      }
      return answered([], []);
    });
    const body = { connection, tablePath: ["dbo", "notes"], columns: ["body", "geom"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(res.status).toBe(200);
    const warnings = data.columns[0].warnings as string[];
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.startsWith("Distinct count: ")).toBe(true);
    expect(warnings[1]).toBe("Min/max: MIN refused");
    expect(data.columns[1]).toMatchObject({ name: "geom", totalRows: 4 });
    expect(JSON.stringify(data)).not.toContain(password);
  });

  test("a range the engine refuses is reported with its reason", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 2 }], ["total"]);
      if (sql.includes("MIN(")) throw providerError("query", { message: "function min(boolean) does not exist" });
      if (sql.includes("COUNT(DISTINCT")) return answered([{ distinct_count: 2 }], ["distinct_count"]);
      if (sql.includes("non_null_count")) {
        return answered([{ total_count: 2, non_null_count: 2 }], ["total_count", "non_null_count"]);
      }
      return answered([], []);
    });
    const body = { connection: validConnection, tablePath: ["public", "flags"], columns: ["on"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(data.columns[0]).toMatchObject({
      name: "on",
      nullCount: 0,
      distinctCount: 2,
      warnings: ["Min/max: function min(boolean) does not exist"],
    });
  });

  test("a column no aggregate takes still has its nulls counted through IS NULL", async () => {
    // SQL Server `text` and Oracle CLOB refuse COUNT(col) itself, measured on both.
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ TOTAL: 200 }], ["TOTAL"]);
      if (sql.includes("IS NULL")) return answered([{ NULL_COUNT: 50 }], ["NULL_COUNT"]);
      if (sql.startsWith('SELECT "bio" FROM')) return answered([], []);
      throw providerError("query", {
        message: "ORA-22849: Type CLOB is not supported for this function or operator.",
      });
    });
    const body = { connection: validConnection, tablePath: ["APP", "EMP"], columns: ["bio"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(data.columns[0]).toEqual({
      name: "bio",
      totalRows: 200,
      nullCount: 50,
      nullPercent: 25,
      warnings: ["Distinct count and min/max: ORA-22849: Type CLOB is not supported for this function or operator."],
      sampleValues: [],
    });
    // The two other aggregates are not sent to be refused a second time.
    expect(sent().slice(1)).toEqual([
      'SELECT COUNT(*) AS total_count, COUNT("bio") AS non_null_count, COUNT(DISTINCT "bio") AS distinct_count, MIN("bio") AS min_value, MAX("bio") AS max_value FROM "APP"."EMP"',
      'SELECT COUNT(*) AS total_count, COUNT("bio") AS non_null_count FROM "APP"."EMP"',
      'SELECT COUNT(*) AS null_count FROM "APP"."EMP" WHERE "bio" IS NULL',
      'SELECT "bio" FROM "APP"."EMP" LIMIT 6',
    ]);
  });

  test("an IS NULL count that answers no row is not read as zero nulls", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 7 }], ["total"]);
      if (sql.includes("IS NULL")) return answered([], []);
      throw providerError("query", { message: "Operand data type text is invalid for count operator." });
    });
    const body = { connection: validConnection, tablePath: ["dbo", "notes"], columns: ["body"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(data.columns[0]).toEqual({
      name: "body",
      totalRows: 7,
      error: "Operand data type text is invalid for count operator.",
    });
  });

  // A timeout, a lost connection or a cancel says nothing about the column, and on a table
  // big enough to time out every further measure is one more full scan: the profile ends there.
  test("a timeout ends the profile at once, with the timeout's own response", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 1e9 }], ["total"]);
      throw providerError("timeout", { message: "canceling statement due to statement timeout" });
    });
    const body = { connection: validConnection, tablePath: ["public", "events"], columns: ["a", "b"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);

    expect(res.status).toBe(504);
    expect(sent()).toHaveLength(2);
  });

  test("a connection lost between measures ends the profile with a 503, not a column warning", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 3 }], ["total"]);
      if (sql.includes("MIN(") && !sql.includes("DISTINCT")) {
        throw providerError("connection", { message: "Connection terminated" });
      }
      if (sql.includes("COUNT(DISTINCT")) {
        throw providerError("query", { message: "could not identify an equality operator for type json" });
      }
      return answered([{ total_count: 3, non_null_count: 3 }], ["total_count", "non_null_count"]);
    });
    const body = { connection: validConnection, tablePath: ["public", "docs"], columns: ["meta"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(503);
    expect(data.error).toBe("Connection terminated");
  });

  // A grant the credential lacks refuses every measure of the column alike, so asking each one again only meets it
  // again: the profile ends with the refusal's own 403.
  test("a missing privilege ends the profile with a 403, not a column warning", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 3 }], ["total"]);
      throw providerError("permission", { message: "permission denied for table salaries" });
    });
    const body = { connection: validConnection, tablePath: ["public", "salaries"], columns: ["amount", "grade"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(403);
    expect(data).toMatchObject({ error: "permission denied for table salaries", code: "PERMISSION_DENIED" });
    expect(sent()).toHaveLength(2);
  });

  test("refuses column names that are not strings", async () => {
    for (const columns of ["id", [1], ["id", null]]) {
      const body = { connection: validConnection, tablePath: ["public", "users"], columns };
      const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toContain("columns");
    }
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("a column the engine cannot count says why", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 9 }], ["total"]);
      if (sql.includes("geom")) throw providerError("query", { message: "type geometry is not supported" });
      return answered([], []);
    });
    const body = { connection: validConnection, tablePath: ["APP", "SHAPES"], columns: ["geom"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(data.columns).toEqual([{ name: "geom", totalRows: 9, error: "type geometry is not supported" }]);
  });

  test("profiles the first 20 columns and names the ones it left out", async () => {
    const columns = Array.from({ length: 22 }, (_, i) => `c${i + 1}`);
    const body = { connection: validConnection, tablePath: ["public", "wide"], columns };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: { name: string }[]; omittedColumns?: string[] }>(res);

    expect(data.columns.map((c) => c.name)).toEqual(columns.slice(0, 20));
    expect(data.omittedColumns).toEqual(["c21", "c22"]);
  });

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["public", "users"], columns: ["id"] },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("returns column profiles for a SQL engine with columns", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 100 }], ["total"]);
      if (sql.includes("non_null_count")) {
        const row = { total_count: 100, non_null_count: 100, distinct_count: 100, min_value: 1, max_value: 100 };
        return answered([row], Object.keys(row));
      }
      return answered([{ id: 1 }], ["id"]);
    });

    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["public", "users"], columns: ["id"] },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ tableName: string; totalRows: number; columns: Record<string, unknown>[] }>(
      res,
    );

    expect(res.status).toBe(200);
    expect(data).toEqual({
      tableName: "users",
      totalRows: 100,
      columns: [
        {
          name: "id",
          totalRows: 100,
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 100,
          minValue: "1",
          maxValue: "100",
          sampleValues: ["1"],
        },
      ],
    });
  });

  test("returns 400 for a SQL engine with no columns", async () => {
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["public", "users"], columns: [] },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("No columns");
  });

  test("returns 400 when connection is missing", async () => {
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { tablePath: ["public", "users"], columns: ["id"] },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  test("returns 400 when the address is missing, empty or not segments", async () => {
    // Four shapes, because `Array.isArray` alone accepts three of them: a caller that lost
    // the address, one that sent an empty one, one that sent the old dotted STRING, and one
    // whose array holds something that is not a segment (memory: cast-is-not-a-check).
    for (const tablePath of [undefined, [], "public.users", ["public", null]]) {
      const req = createMockRequest("/api/db/profile", {
        method: "POST",
        body: { connection: validConnection, ...(tablePath === undefined ? {} : { tablePath }), columns: ["id"] },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toContain("tablePath");
    }
  });

  test("a session that fails to open answers the open's failure and sends nothing", async () => {
    mockOpen.mockImplementation(async () => {
      throw providerError("connection", { message: "Database unavailable" });
    });

    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["public", "users"], columns: ["id"] },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(503);
    expect(await parseResponseJSON(res)).toMatchObject({ code: "CONNECTION_ERROR", outcome: "not-sent" });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  /**
   * The defect Task 35 closed, at the one seam that could still only see a label (#789).
   *
   * The fixture is the collision itself, as a live SQL Server held it: `libredb_objects.app.customers`
   * and `shop.dbo.customers`, read here on PostgreSQL's record, since the route's addressing is Studio's own. The
   * request below asks for the SECOND, and the assertion is that the statement the engine is sent addresses THAT one -
   * a route that keeps the object's own segment, or that qualifies it from the wrong container, profiles the other
   * table and answers 200 with somebody else's statistics.
   */
  test("profiles the object at the ADDRESS it was given, not the label's first match", async () => {
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["shop", "dbo", "customers"], columns: ["id"] },
    });

    await POST(req as never);

    expect(sent().length).toBeGreaterThan(0);
    for (const sql of sent()) {
      expect(sql).toContain("FROM shop.dbo.customers");
      expect(sql).not.toContain("libredb_objects");
    }
  });

  test("a segment containing a dot is ONE segment, not two qualifiers", async () => {
    // ClickHouse really holds `demo`.`.inner_id.fake`. The string form split it into
    // `""."inner_id"."fake"`, which is the last instance of the defect `path` exists to retire.
    const req = createMockRequest("/api/db/profile", {
      method: "POST",
      body: { connection: validConnection, tablePath: ["demo", ".inner_id.fake"], columns: ["id"] },
    });

    await POST(req as never);

    expect(sent()[0]).toContain('FROM demo.".inner_id.fake"');
  });

  // The language refusals this file held (#1085: PromQL, Cypher, JSON with and without a dialect of its own, and a SQL
  // provider declaring `supportsColumnProfiling: false`) read a legacy provider's capabilities after it connected,
  // the legacy path deleted in M18a (backlog PP398); a package engine is refused by its record's dialect before any
  // open, which tests/api/db/profile-package-engine.test.ts holds.
});

/**
 * The route on the host core: every read is one host core execute, each composed read on a composed statement session
 * exactly as written and the sample on the console session bounded one row past five in the paging PostgreSQL's record
 * states, each under a deadline of its own and the request's signal. A deadline case gives one call a deadline 30 ms
 * out through a core around the real one and holds the package's read until after the answer, settled with a plain
 * `await` before asserting; a request-leaves case aborts once the package says the read reached it.
 */
describe("POST /api/db/profile on the host core", () => {
  beforeEach(async () => {
    await freshState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  const body = { connection: validConnection, tablePath: ["public", "users"], columns: ["id"] };

  test("every read of a SQL profile is one host core execute call: each composed read on a composed statement session exactly as written, and the sample on the console session bounded in the record's paging, each under its own deadline and the request's signal", async () => {
    const controller = new AbortController();
    const before = Date.now();

    const { res, record } = await withRecordingHostCore(async (recorded) => ({
      res: await POST(abortableRequest(body, controller.signal) as never),
      record: recorded,
    }));
    const after = Date.now();

    expect(res.status).toBe(200);
    const composed = [
      "SELECT COUNT(*) AS total FROM public.users",
      'SELECT COUNT(*) AS total_count, COUNT("id") AS non_null_count, COUNT(DISTINCT "id") AS distinct_count, MIN("id") AS min_value, MAX("id") AS max_value FROM public.users',
    ];
    expect(record.executes.map((execute) => execute.request)).toEqual([
      ...composed.map((statement) => ({ statement, page: { unlimited: true as const } })),
      { statement: 'SELECT "id" FROM public.users LIMIT 6', page: { unlimited: true } },
    ]);
    expect(record.executes.map((execute) => execute.readOnlyStatements)).toEqual([false, false, false]);
    // Each read reaches the package as the host core was handed it: the sample bounded in PostgreSQL's paging.
    expect(mockQuery.mock.calls.map(([, request]) => request)).toEqual(
      record.executes.map((execute) => execute.request),
    );
    const slack = DEFAULT_QUERY_TIMEOUT + EXECUTE_SLACK_MS;
    for (const { ctx } of record.executes) {
      // A package's session also hands each call its socket egress decision.
      expect(Reflect.ownKeys(ctx).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
      expect(ctx.deadline).toBeGreaterThanOrEqual(before + slack);
      expect(ctx.deadline).toBeLessThanOrEqual(after + slack);
      expect(ctx.signal.aborted).toBe(false);
    }
    expect(new Set(record.executes.map((execute) => execute.ctx.signal)).size).toBe(3);
    // Each read's deadline was released once it settled (#3531), so a request that leaves afterwards ends none of them;
    // one that leaves while a read runs is the next case.
    controller.abort();
    expect(record.executes.map((execute) => execute.ctx.signal.aborted)).toEqual([false, false, false]);
  });

  test("a read its deadline stops ends the profile with Studio's 504, and no further read is sent", async () => {
    const held = Promise.withResolvers<typeof NO_ROWS>();
    const answer = profiledSql();
    mockQuery.mockImplementation(async (sql: string) => (sql.includes("non_null_count") ? held.promise : answer(sql)));

    // A plain await of the profile, whose second read a 30 ms deadline ends.
    const res = await withSecondCallDeadline(30, () =>
      POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never),
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);
    held.resolve(NO_ROWS);
    await held.promise;

    expect(res.status).toBe(504);
    expect(data).toMatchObject({ code: "TIMEOUT_ERROR", kind: "studio-timeout-refusal", outcome: "unknown" });
    expect(mockQuery.mock.calls).toHaveLength(2);
  });

  test("a request that leaves while a read runs ends the profile at once with 499, and no further read is sent", async () => {
    const held = Promise.withResolvers<typeof NO_ROWS>();
    const reached = Promise.withResolvers<void>();
    const answer = profiledSql();
    mockQuery.mockImplementation(async (sql: string) => {
      if (!sql.includes("non_null_count")) return answer(sql);
      reached.resolve();
      return held.promise;
    });
    const controller = new AbortController();

    const pending = POST(abortableRequest(body, controller.signal) as never);
    await reached.promise;
    controller.abort();
    const res = await pending;
    const data = await parseResponseJSON<Record<string, unknown>>(res);
    held.resolve(NO_ROWS);
    await held.promise;

    expect(res.status).toBe(499);
    expect(data).toMatchObject({ code: "QUERY_CANCELLED", kind: "cancelled", outcome: "unknown" });
    expect(mockQuery.mock.calls).toHaveLength(2);
  });

  test("a request that leaves while its connection opens answers 499 not-sent and sends nothing", async () => {
    const opening = Promise.withResolvers<void>();
    mockOpen.mockImplementation(async (ctx) => {
      opening.resolve();
      // An open that never connects: only the caller's signal ends it.
      return new Promise((_resolve, reject) => {
        ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
      });
    });
    const controller = new AbortController();

    const pending = POST(abortableRequest(body, controller.signal) as never);
    await opening.promise;
    controller.abort();
    const res = await pending;

    expect(res.status).toBe(499);
    expect(await parseResponseJSON(res)).toMatchObject({
      code: "QUERY_CANCELLED",
      kind: "cancelled",
      outcome: "not-sent",
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("a connection queryTimeout the host cannot wait on is refused 400 before the connection opens", async () => {
    const timeouts = ["abc", 0, 1.5];
    const answers = await Promise.all(
      timeouts.map(async (queryTimeout) => {
        const refused = { ...body, connection: { ...validConnection, queryTimeout } };
        const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body: refused }) as never);
        return { status: res.status, body: await parseResponseJSON(res) };
      }),
    );

    expect(timeouts.map((queryTimeout) => queryTimeoutError(queryTimeout))).not.toContain(null);
    expect(answers).toEqual(
      timeouts.map((queryTimeout) => ({ status: 400, body: { error: queryTimeoutError(queryTimeout) } })),
    );
    expect(editorOpens).toBe(0);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  test("a profile run before the host core is installed fails by name and sends nothing", async () => {
    const real = hostCore();
    forgetHostCore();
    let res: Response;
    try {
      res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    } finally {
      installHostCore(real, "test");
    }
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toContain("The provider host core is not installed in this process");
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("a measure whose row is larger than one page is that measure's refusal in Studio's page sentence", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT COUNT(*) AS total FROM")) return answered([{ total: 4 }], ["total"]);
      if (sql.includes("COUNT(DISTINCT") && sql.includes("MIN(")) {
        throw providerError("query", { message: "one statement refused" });
      }
      if (sql.includes("COUNT(DISTINCT")) return answered([{ distinct_count: 3 }], ["distinct_count"]);
      if (sql.includes("non_null_count")) {
        return answered([{ total_count: 4, non_null_count: 3 }], ["total_count", "non_null_count"]);
      }
      return answered([], []);
    });

    // The real core answers this record only for a row over 32 MiB; a core around it answers it for the range read.
    const res = await withCoreAround(
      (real) => ({
        ...real,
        executeCall: (session, request, ctx, limits, ports) =>
          request.statement.startsWith("SELECT MIN(")
            ? Promise.resolve({
                kind: "refused" as const,
                called: true,
                refusals: [{ rule: "row-over-page" as const, pointer: "/rows/0", limit: 33554432 }],
              })
            : real.executeCall(session, request, ctx, limits, ports),
      }),
      () => POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never),
    );
    const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);

    expect(res.status).toBe(200);
    expect(data.columns[0]).toMatchObject({
      name: "id",
      nullCount: 1,
      distinctCount: 3,
      warnings: [
        "Min/max: A row of the result is larger than the 33554432 bytes one page of a result may hold, so Studio answers no page of it.",
      ],
    });
  });

  test("the sample asks the package one row past five and keeps five", async () => {
    const six = Array.from({ length: 6 }, (_, id) => ({ id: id + 1 }));
    mockQuery.mockImplementation(profiledSql(() => six));

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ columns: { sampleValues: string[] }[] }>(res);

    expect(res.status).toBe(200);
    expect(sent().at(-1)).toBe('SELECT "id" FROM public.users LIMIT 6');
    expect(data.columns[0]?.sampleValues).toEqual(["1", "2", "3", "4", "5"]);
  });
});

describe("control 3.43: POST /api/db/profile under governance", () => {
  const GOVERNANCE_ENV: Readonly<Record<string, string>> = {
    GOVERNANCE_SOURCE: "postgres",
    GOVERNANCE_POSTGRES_URL: "postgresql://libredb_studio@db.internal:5432/libredb?sslmode=verify-full",
    GOVERNANCE_INSTANCE_ID: "libredb-studio",
  };
  const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
  /** A governed connection as `resolveServedConnection` hands it to the route: a seed id and the grant's level. */
  const governedConnection = { ...validConnection, id: "seed:orders", name: "Orders", grantLevel: "read" };
  let saved: Record<string, string | undefined> = {};

  /** Swaps in a snapshot whose `settings_v1` holds `values`, as a load of the governance source does. */
  function settings(values: Record<string, unknown>): void {
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings(
        Object.entries(values).map(([key, value]) => ({ key, value, updated_at: new Date() })),
        1,
      ),
    });
  }

  /** The row the real builder makes of the one event the route recorded, under the policy in force. */
  function onlyRow() {
    expect(recordedEvents).toHaveLength(1);
    return buildQueryEvent(recordedEvents[0], queryEventPolicy(), { studioInstance: "libredb-studio" });
  }

  beforeEach(async () => {
    await freshState();
    saved = {};
    for (const [name, value] of Object.entries(GOVERNANCE_ENV)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    recordedEvents.length = 0;
    sinkState = { queued: 0, dropped: 0, rejected: 0, lastFlushAt: null, backingOff: false, lastSqlstate: null };
    mockGetSession.mockImplementation(async () => ({
      role: "user",
      username: "alice",
      idpSubject: SUBJECT,
      idpIssuer: "https://idp.example.test",
    }));
  });

  afterEach(() => {
    resetGovernanceState();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test("governance: a profile run records one profile event with the object path and the grant level", async () => {
    settings({ "queryLog.statementCapture": "full" });
    const body = { connection: governedConnection, tablePath: ["public", "users"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);

    expect(res.status).toBe(200);
    // The path exactly as the route quoted it into its reads.
    expect(sent()[0]).toBe("SELECT COUNT(*) AS total FROM public.users");
    expect(onlyRow()).toMatchObject({
      source: "profile",
      subject: SUBJECT,
      username: "alice",
      session_role: "user",
      connection_id: "orders",
      connection_name: "Orders",
      engine: "postgres",
      access_level: "read",
      statement_type: "SELECT",
      statement: "public.users",
      row_count: null,
      status: "success",
      error_code: null,
    });
  });

  test("governance: a run that fails records status error with the error's code and answers as before", async () => {
    settings({ "queryLog.statementCapture": "redacted" });
    mockQuery.mockImplementation(async () => {
      throw providerError("timeout", { message: "Query timed out" });
    });
    const body = { connection: governedConnection, tablePath: ["public", "users"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);

    expect(res.status).toBe(504);
    expect(onlyRow()).toMatchObject({
      status: "error",
      error_code: "TIMEOUT_ERROR",
      statement: "public.users",
      statement_type: "SELECT",
    });
  });

  test("governance: a profile that fails with an error holding the connection's credential records none of it", async () => {
    settings({ "queryLog.statementCapture": "full" });
    const password = crypto.randomUUID();
    mockQuery.mockImplementation(async () => {
      throw providerError("query", { message: `relation for ${password} does not exist` });
    });
    const body = { connection: { ...governedConnection, password }, tablePath: ["public", "users"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);

    expect(res.status).toBe(400);
    expect(onlyRow()).toMatchObject({ status: "error", error_code: "QUERY_ERROR" });
    expect(JSON.stringify(recordedEvents)).not.toContain(password);
  });

  test("governance: refuse mode with a backing-off sink answers 503 AUDIT_UNAVAILABLE before any read and records a refused event", async () => {
    settings({ "queryLog.onSinkFailure": "refuse" });
    sinkState = { ...sinkState, backingOff: true, queued: 3, lastSqlstate: "57P01" };
    const body = { connection: governedConnection, tablePath: ["public", "users"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ code: string }>(res);

    expect(res.status).toBe(503);
    expect(data.code).toBe("AUDIT_UNAVAILABLE");
    expect(mockQuery).not.toHaveBeenCalled();
    expect(onlyRow()).toMatchObject({
      source: "profile",
      status: "refused",
      engine: "postgres",
      access_level: "read",
      error_code: "AUDIT_UNAVAILABLE",
    });
  });

  test("governance: a profile whose request leaves while a read runs records it cancelled with QUERY_CANCELLED, and one whose read passed its deadline records TIMEOUT_ERROR", async () => {
    settings({ "queryLog.statementCapture": "full" });
    const body = { connection: governedConnection, tablePath: ["public", "users"], columns: ["id"] };
    /** The package's answers, its column read waiting on `held` and saying when it is reached. */
    const heldAtColumn = (held: Promise<typeof NO_ROWS>, reached: () => void) => {
      const answer = profiledSql();
      mockQuery.mockImplementation(async (sql: string) => {
        if (!sql.includes("non_null_count")) return answer(sql);
        reached();
        return held;
      });
    };

    const leftHeld = Promise.withResolvers<typeof NO_ROWS>();
    const leftReached = Promise.withResolvers<void>();
    heldAtColumn(leftHeld.promise, leftReached.resolve);
    const controller = new AbortController();
    const leaving = POST(abortableRequest(body, controller.signal) as never);
    await leftReached.promise;
    controller.abort();
    const left = await leaving;
    leftHeld.resolve(NO_ROWS);
    await leftHeld.promise;

    expect(left.status).toBe(499);
    expect(onlyRow()).toMatchObject({ source: "profile", status: "cancelled", error_code: "QUERY_CANCELLED" });

    recordedEvents.length = 0;
    const lateHeld = Promise.withResolvers<typeof NO_ROWS>();
    heldAtColumn(lateHeld.promise, () => {});
    // A plain await of the profile, whose second read a 30 ms deadline ends.
    const late = await withSecondCallDeadline(30, () =>
      POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never),
    );
    lateHeld.resolve(NO_ROWS);
    await lateHeld.promise;

    expect(late.status).toBe(504);
    expect(onlyRow()).toMatchObject({ source: "profile", status: "error", error_code: "TIMEOUT_ERROR" });
  });

  test("with governance off a profile records nothing and the refuse setting has no say", async () => {
    for (const name of Object.keys(GOVERNANCE_ENV)) delete process.env[name];
    sinkState = { ...sinkState, backingOff: true };
    const body = { connection: validConnection, tablePath: ["public", "users"], columns: ["id"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);

    expect(res.status).toBe(200);
    expect(recordedEvents).toEqual([]);
  });
});

// A JSON `null` body or one that is not JSON at all answered 500 INTERNAL_ERROR with the runtime's own text ("Cannot destructure property 'tablePath' ...").
// Any body that is not a JSON object is the caller's malformed request, answered before any connection resolves.
describe("POST /api/db/profile: a body that is not a JSON object", () => {
  beforeEach(freshState);

  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["a string", '"x"'],
    ["text that is not JSON", "{not json"],
  ])("a body that is %s answers 400 and opens no session", async (_label, raw) => {
    const res = await POST(
      new Request("http://localhost:3000/api/db/profile", {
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
