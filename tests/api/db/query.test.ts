import { afterAll, beforeAll, describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test";
import { installStandInRecord } from "../../helpers/stand-in-record";
import { STAND_IN_TYPE } from "../../helpers/stand-in-vocabulary";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { editorEntryOf } from "../../helpers/editor-session-entry";
import { discoverRoutes } from "../../security/helpers/discover-routes";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { agentReadSqlInput } from "@/lib/db/operations/statement-guard";
import { OXIA_MAX_TEXT_BYTES } from "@/lib/languages/oxiacli/constants";
import {
  SNOWFLAKE_ERROR_SENTENCES,
  SnowflakeError,
  toDatabaseError as toSnowflakeDatabaseError,
} from "@/lib/db/providers/sql/snowflake/errors";
import {
  QueryError,
  TimeoutError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  QueryCancelledError,
  connectPhase,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import { PROVIDER_TEXT_WITHHELD, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import type { DatabaseConnection } from "@/lib/types";
import type { CachedSession } from "@/lib/db/factory";
import type { QueryEventRow } from "@/lib/query-events/types";
import type { QueryEventBatchWrite, QueryEventWriteFailure } from "@/lib/query-events/postgres-sink";
import * as admission from "@/lib/query-events/admission";
import {
  CONFIRMATION_FIELD_MESSAGE,
  CONFIRMATION_REQUIRED_MESSAGE,
  CONFIRMATION_TYPED_MESSAGE,
} from "@/lib/api/run-confirmation";
import {
  forgetUsedRunConfirmations,
  mintRunConfirmation,
  runConfirmationIssuerForSession,
} from "@/lib/api/run-confirmation-token";
import { INVALID_RUN_CONFIRMATION_SETTING } from "@/lib/config/run-confirmation";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servedEngineRecord } from "@/lib/db/server-catalog";

// The editor query reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── Mock provider ──────────────────────────────────────────────────────────
const mockProvider = createMockProvider();
/** The editor's one open of any record (`getOrCreateEditorSession`), answering the entry of `mockProvider`. */
const mockGetOrCreateEditorSession = mock<(...args: unknown[]) => Promise<CachedSession>>(async () =>
  editorEntryOf(mockProvider),
);
/** The legacy entry points the route's imports name and it never calls. */
const notReached = mock(async () => {
  throw new Error("The query route opens through getOrCreateEditorSession, not this entry point.");
});
/**
 * The declarations a route reads without connecting, `provider-meta`'s way (#457, FND-2 slice 5): read off the mock
 * provider, so a test that injects one `getCapabilities` answer shapes this read.
 */
const mockReadProviderDeclarations = mock(async (_connection: unknown) => ({
  capabilities: mockProvider.getCapabilities(),
  labels: mockProvider.getLabels(),
  supportsQueryCancel: false,
}));
const realFactory = { ...(await import("@/lib/db/factory")) };
const { readProviderDeclarations: realReadProviderDeclarations } = realFactory;

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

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
  const connectionOfBody = mock(async (body: Record<string, unknown>) => {
    if (resolveConnectionOverride !== undefined) return resolveConnectionOverride(body);
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    // A managed id resolves from the OPERATOR's config and everything the caller attached to the
    // request is discarded, which the real `resolveServedConnection` does for the same reason (a `seed:`
    // id is the operator's namespace, GHSA-3wh2-8x78). This is exactly the path the top-level
    // `database` field has to survive: nothing the caller sent on a connection reaches this object.
    if (typeof body.connectionId === "string" && body.connectionId.startsWith("seed:")) {
      return {
        id: body.connectionId,
        name: "Seed walk",
        type: LEGACY_STAND_IN.type,
        host: "seed-host",
        port: 6379,
        database: "0",
      };
    }
    return body.connection;
  });
  return {
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

// ─── Mock @/lib/db BEFORE importing the route ───────────────────────────────
mock.module("@/lib/db", () => ({
  getOrCreateProvider: notReached,
  readProviderDeclarations: mockReadProviderDeclarations,
  removeProvider: mock(),
  clearProviderCache: mock(),
  getProviderCacheStats: mock(),
  QueryError,
  TimeoutError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  QueryCancelledError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
  BaseDatabaseProvider: class {},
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

// ─── The editor's one open, replaced; the rest of the factory stays real ────
mock.module("@/lib/db/factory", () => ({ ...realFactory, getOrCreateEditorSession: mockGetOrCreateEditorSession }));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/query/route");
// The real check the factory runs first (#1089), over the engine's record as the factory reads it. This file replaces
// `@/lib/db`, the route's own import, and not `@/lib/db/open-check`, so the test below can run the real refusal inside
// the replaced factory.
const { assertReadOnlyHonoured } = await import("@/lib/db/open-check");
const { legacyProviderEngine } = await import("@/lib/db/server-catalog");
const { LEGACY_STAND_IN } = await import("../../helpers/fake-legacy-provider");

// ─── Fixtures ───────────────────────────────────────────────────────────────
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("POST /api/db/query", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  // `count` is what the engine answered to the statement that ran, which asks for one row past the
  // 50-row page (#1440): 50 is a page that ended exactly full, 51 is a page with a next one.
  for (const [count, providerLimited, expectedMore, expectedReturned, expectedLimited] of [
    [2, false, false, 2, false],
    [50, false, false, 50, false],
    [51, false, true, 50, true],
    [2, true, false, 2, true],
  ] as const) {
    test(`reports a ${count}-row answer with provider cut=${providerLimited} accurately`, async () => {
      (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
        rows: Array.from({ length: count }, (_, i) => ({ id: i + 1 })),
        fields: ["id"],
        rowCount: count,
        executionTime: 1,
        pagination: { limit: 50, offset: 0, hasMore: false, totalReturned: count, wasLimited: providerLimited },
      });
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT * FROM users" },
      });
      const res = await POST(req as never);
      const data = await parseResponseJSON<{ pagination: unknown }>(res);
      expect(res.status).toBe(200);
      expect(data.pagination).toEqual({
        limit: 50,
        offset: 0,
        hasMore: expectedMore,
        totalReturned: expectedReturned,
        wasLimited: expectedLimited,
      });
    });
  }

  // `JSON.stringify` writes NaN and both infinities as `null`, so a stored NaN reached the
  // grid as SQL NULL (PostgreSQL 18.6 `'NaN'::float8`, 2026-10-04). They travel as words.
  test("answers NaN and the infinities as words, not as null", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [
        {
          f: Number.NaN,
          r: Number.POSITIVE_INFINITY,
          n: Number.NEGATIVE_INFINITY,
          arr: [Number.NaN, 2],
          ok: 1.5,
          z: null,
        },
      ],
      fields: ["f", "r", "n", "arr", "ok", "z"],
      rowCount: 1,
      executionTime: 1,
    });
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM floats" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ rows: unknown[] }>(res);

    expect(res.status).toBe(200);
    expect(data.rows).toEqual([{ f: "NaN", r: "Infinity", n: "-Infinity", arr: ["NaN", 2], ok: 1.5, z: null }]);
  });

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("a queryId that is not a string returns 400 (#1364)", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1", queryId: 42 },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("queryId must be a string");
  });

  test("passes queryId to provider when cancellation is supported", async () => {
    const providerWithCancel = {
      ...createMockProvider(),
      cancelQuery: mock(async () => true),
    };
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(providerWithCancel));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users", queryId: "query-42" },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(providerWithCancel.query).toHaveBeenCalledWith(
      "SELECT * FROM users LIMIT 50",
      undefined,
      "query-42",
      undefined,
    );
  });

  test("answers a multi-result text with its first set and sends no copy of the others (#1312)", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [{ a: 1 }],
      fields: ["a"],
      rowCount: 1,
      executionTime: 1,
      resultSets: [
        { rows: [{ a: 1 }], fields: ["a"] },
        { rows: [{ b: 2 }], fields: ["b"] },
      ],
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "EXEC sp_help" },
    });
    const data = await parseResponseJSON<Record<string, unknown>>(await POST(req as never));

    expect(data.rows).toEqual([{ a: 1 }]);
    expect(Object.hasOwn(data, "resultSets")).toBe(false);
  });

  // ── Bound parameters (#290) ───────────────────────────────────────────────
  //
  // A generated statement (the inline row editor) sends its values here instead of
  // writing them into the SQL, so a value cannot close a string literal and have
  // the rest read as statement text. The route is the last hop before the driver's
  // bind path, so it is also where an unbindable value is refused.

  test("binds the request's parameters instead of running the statement unbound", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: `UPDATE users SET "name" = $1 WHERE "id" = $2`,
        params: ["\\' WHERE 1=1 -- ", 7],
      },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(mockProvider.query).toHaveBeenCalledWith(
      `UPDATE users SET "name" = $1 WHERE "id" = $2 LIMIT 50`,
      ["\\' WHERE 1=1 -- ", 7],
      undefined,
      undefined,
    );
  });

  test("binds parameters alongside a queryId when cancellation is supported", async () => {
    const providerWithCancel = {
      ...createMockProvider(),
      cancelQuery: mock(async () => true),
    };
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(providerWithCancel));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: `UPDATE users SET "name" = $1 WHERE "id" = $2`,
        params: ["Alice", 7],
        queryId: "query-42",
      },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(providerWithCancel.query).toHaveBeenCalledWith(
      `UPDATE users SET "name" = $1 WHERE "id" = $2 LIMIT 50`,
      ["Alice", 7],
      "query-42",
      undefined,
    );
  });

  test("returns 400 for a parameter the driver cannot bind as a scalar", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users WHERE id = $1", params: [{ nested: true }] },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("params");
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("returns 200 with rows and pagination for valid query", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      rows: unknown[];
      fields: string[];
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.rows).toBeDefined();
    expect(data.fields).toBeDefined();
    expect(data.pagination).toBeDefined();
    expect(data.pagination.limit).toBe(50);
    expect(data.pagination.offset).toBe(0);
    expect(data.pagination.wasLimited).toBe(false);
  });

  test("carries the engine's notices beside the result (#1401)", async () => {
    // Apache Cloudberry 2.1.0's own WARNING for a foreign key it accepts and will not enforce.
    const warning = {
      message:
        "referential integrity (FOREIGN KEY) constraints are not supported in Apache Cloudberry, will not be enforced",
      code: "01000",
      severity: "WARNING",
    };
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [],
      fields: [],
      rowCount: 0,
      executionTime: 1,
      warnings: [warning],
    });
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "ALTER TABLE orders ADD CONSTRAINT orders_cust_fk FOREIGN KEY (customer_id) REFERENCES customers(id)",
      },
    });

    const data = await parseResponseJSON<{ warnings?: unknown[] }>(await POST(req as never));

    expect(data.warnings).toEqual([warning]);
  });

  test("returns 400 when connection is missing", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  // A `sql` that is present but not a string reached the provider and answered 500 with the TypeError's own text.
  // It is refused in words before any provider resolves, a falsy one (0, false) included.
  for (const [label, sql] of [
    ["a number", 123],
    ["an object", { text: "SELECT 1" }],
    ["an array", ["SELECT 1"]],
    ["true", true],
    ["zero", 0],
    ["false", false],
  ] as const) {
    test(`answers 400 when sql is ${label}, before any provider resolves`, async () => {
      mockGetOrCreateEditorSession.mockClear();
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toBe("sql must be a string");
      expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    });
  }

  test("an empty sql keeps the answer of a missing one", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Connection and query are required");
  });

  test("a null sql keeps the answer of a missing one", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: null },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Connection and query are required");
  });

  test("returns 400 when sql is missing", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  // #1089. The factory refuses a readOnly the engine cannot keep before it builds anything, and this
  // route answers that refusal as the configuration error it is. The replaced factory runs the real
  // check on the connection the route resolved, so a route that dropped or rewrote the field on the way
  // would fail here too.
  // A provider is built with the connection's own statement timeout, so one that is not a whole number of milliseconds
  // made the host's deadline NaN and every query on the connection answered 500.
  test("an inline connection whose statement timeout is not a whole number of milliseconds answers 400 by name and builds nothing", async () => {
    // The provider the factory builds reads its statement timeout from the connection, as the real one does.
    mockGetOrCreateEditorSession.mockImplementation(async (...args: unknown[]) =>
      editorEntryOf(Object.assign(createMockProvider(), { config: args[0] as DatabaseConnection })),
    );
    try {
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: { ...validConnection, queryTimeout: "abc" }, sql: "SELECT * FROM users" },
      });
      const res = await POST(req as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toBe(
        "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.",
      );
      expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    } finally {
      mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(mockProvider));
    }
  });

  test("an inline read-only connection on an engine that does not enforce the mode answers 400 and runs nothing", async () => {
    mockReadProviderDeclarations.mockClear();
    mockGetOrCreateEditorSession.mockImplementationOnce(async (...args: unknown[]) => {
      const connection = args[0] as DatabaseConnection;
      assertReadOnlyHonoured(legacyProviderEngine(connection.type), connection);
      return editorEntryOf(mockProvider);
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: { ...validConnection, readOnly: true }, sql: "SELECT * FROM users" },
    });
    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.code).toBe("CONFIG_ERROR");
    expect(data.error).toBe(
      "readOnly: true is refused for postgres: its provider does not enforce a read-only mode, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.",
    );
    expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("returns 400 for QueryError", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new QueryError('syntax error at or near "FORM"'),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FORM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("syntax error");
    expect(data.code).toBe("QUERY_ERROR");
  });

  test("a syntax error that names the bound Studio added says so; one that does not is left alone (SF-022)", async () => {
    const send = async (message: string) => {
      (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(new QueryError(message));
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT * FROM D_PARENT WHERE" },
      });
      const res = await POST(req as never);
      return { status: res.status, data: await parseResponseJSON<{ error: string; code: string }>(res) };
    };

    const named = await send("SQL compilation error: syntax error line 1 at position 29 unexpected 'LIMIT'.");
    expect(named.status).toBe(400);
    expect(named.data.code).toBe("QUERY_ERROR");
    expect(named.data.error).toEndWith(
      "unexpected 'LIMIT'. Studio added the clause LIMIT 50 to this statement to bound its rows, so a position or token this error names may be in that clause rather than in your text.",
    );
    expect((await send("Object 'D_PARENT' does not exist or not authorized.")).data.error).toBe(
      "Object 'D_PARENT' does not exist or not authorized.",
    );
  });

  test("returns 504 for TimeoutError", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new TimeoutError("Query timed out after 30000ms"),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT pg_sleep(60)" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(504);
    expect(data.error).toContain("timed out");
  });

  test("a Snowflake statement past its deadline answers 400 QUERY_ERROR, not a retryable timeout, so the person is not invited to run it again", async () => {
    // A TimeoutError is retryable, and a second run would start the statement on the warehouse a second time; the Snowflake
    // provider cancels the statement at its deadline and throws a QueryError naming the timeout instead.
    const sql = "SELECT SYSTEM$WAIT(700000)";
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      toSnowflakeDatabaseError(new SnowflakeError("query", SNOWFLAKE_ERROR_SENTENCES.deadline(604_800)), sql),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(res.status).not.toBe(504);
    expect(data.code).toBe("QUERY_ERROR");
    expect(data.error).toBe(SNOWFLAKE_ERROR_SENTENCES.deadline(604_800));
  });

  test("returns 500 for DatabaseError", async () => {
    const dbError = new DatabaseError("Internal database failure", "postgres", "INTERNAL_ERROR");
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(dbError);

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toBe("Internal database failure");
    expect(data.code).toBe("INTERNAL_ERROR");
  });

  test("returns 499 for cancelled query", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new QueryCancelledError("Query was cancelled"),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM large_table" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(499);
    expect(data.code).toBe("QUERY_CANCELLED");
    expect(data.error).toContain("cancelled");
  });

  test("a PostgreSQL statement timeout answers 504 TIMEOUT_ERROR, not 499 (#1145)", async () => {
    // The end-to-end shape of the bug: the provider throws the mapped error a real
    // `statement_timeout` produces, and the route must answer a retryable 504 timeout
    // rather than the 499 QUERY_CANCELLED that kept the previous rows on screen and
    // never told the user the statement timed out.
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      mapDatabaseError(new Error("canceling statement due to statement timeout"), "postgres"),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT pg_sleep(5)" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string; retryable?: boolean }>(res);

    expect(res.status).toBe(504);
    expect(data.code).toBe("TIMEOUT_ERROR");
    expect(res.status).not.toBe(499);
  });

  test("returns 500 for generic error", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(new Error("Something unexpected happened"));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toBe("Something unexpected happened");
  });

  test("a connect that failed answers kind connection and outcome not-sent", async () => {
    const failed = await connectPhase(() =>
      Promise.reject(new ConnectionError("connect ECONNREFUSED 127.0.0.1:5432", "postgres")),
    ).catch((error: unknown) => error);
    mockGetOrCreateEditorSession.mockImplementationOnce(() => Promise.reject(failed));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });
    const res = await POST(req as never);

    expect(res.status).toBe(503);
    expect(await parseResponseJSON(res)).toEqual({
      error: "connect ECONNREFUSED 127.0.0.1:5432",
      code: "CONNECTION_ERROR",
      statusCode: 503,
      retryable: true,
      kind: "connection",
      outcome: "not-sent",
    });
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("a connection lost during the statement answers kind connection and outcome unknown", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new ConnectionError("Connection terminated unexpectedly", "postgres"),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1" },
    });
    const res = await POST(req as never);

    expect(res.status).toBe(503);
    expect(await parseResponseJSON(res)).toEqual({
      error: "Connection terminated unexpectedly",
      code: "CONNECTION_ERROR",
      statusCode: 503,
      retryable: true,
      kind: "connection",
      outcome: "unknown",
    });
  });

  test("a provider error that holds the connection's credential is withheld, keeping its status, code, kind and outcome", async () => {
    const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
    const connection = { ...validConnection, password };
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new QueryError(`syntax error near ${password}`, "postgres"),
    );
    const queryRes = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection, sql: "SELECT 1" } }) as never,
    );
    expect(queryRes.status).toBe(400);
    expect(await parseResponseJSON(queryRes)).toEqual({
      error: withheldErrorMessage("QueryError"),
      code: "QUERY_ERROR",
      statusCode: 400,
      kind: "query",
      outcome: "unknown",
    });

    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new ConnectionError(`could not connect to postgres://u:${encodeURIComponent(password)}@h/db`, "postgres"),
    );
    const connectRes = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection, sql: "SELECT 1" } }) as never,
    );
    expect(connectRes.status).toBe(503);
    const connectBody = await parseResponseJSON(connectRes);
    expect(connectBody).toEqual({
      error: withheldErrorMessage("ConnectionError"),
      code: "CONNECTION_ERROR",
      statusCode: 503,
      retryable: true,
      kind: "connection",
      outcome: "unknown",
    });
    expect(JSON.stringify(connectBody)).not.toContain(encodeURIComponent(password));
  });

  test("a provider error without the credential answers its own sentence", async () => {
    const connection = { ...validConnection, password: crypto.randomUUID() };
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new QueryError('syntax error at or near "FORM"', "postgres"),
    );
    const res = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection, sql: "SELECT 1" } }) as never,
    );
    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toBe('syntax error at or near "FORM"');
  });

  test("a warning that holds the connection's credential is withheld in the body", async () => {
    const password = crypto.randomUUID();
    const clean = { message: "a notice of its own", code: "01000", severity: "WARNING" };
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [],
      fields: [],
      rowCount: 0,
      executionTime: 1,
      warnings: [{ message: `a notice about ${password}`, code: "01000", severity: "WARNING" }, clean],
    });
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: { ...validConnection, password }, sql: "SELECT 1" },
      }) as never,
    );
    const data = await parseResponseJSON<{ warnings?: unknown[] }>(res);
    expect(data.warnings).toEqual([{ message: PROVIDER_TEXT_WITHHELD, code: "01000", severity: "WARNING" }, clean]);
  });

  // The probe adds one to the limit, so a limit that is not a number would be concatenated, not added.
  for (const options of [{ limit: "500" }, { limit: -1 }, { limit: 1.5 }, { offset: "0" }, { offset: -5 }, null]) {
    test(`refuses options ${JSON.stringify(options)} before any provider is reached`, async () => {
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT * FROM users", options },
      });

      const res = await POST(req as never);

      expect(res.status).toBe(400);
      expect(mockProvider.prepareQuery).not.toHaveBeenCalled();
      expect(mockProvider.query).not.toHaveBeenCalled();
    });
  }

  test("calls prepareQuery with sql and options", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "SELECT * FROM users",
        options: { limit: 100 },
      },
    });

    await POST(req as never);

    // The first call is the page the caller asked for; the second, made only because the limiter
    // bounded it, asks for one row more so the route can tell a full last page from a full page (#1440).
    expect(mockProvider.prepareQuery).toHaveBeenCalledTimes(2);
    expect(mockProvider.prepareQuery).toHaveBeenNthCalledWith(1, "SELECT * FROM users", { limit: 100 });
    expect(mockProvider.prepareQuery).toHaveBeenNthCalledWith(2, "SELECT * FROM users", {
      limit: 51,
      unlimited: false,
    });
  });

  test("the statement that runs is the one that asks for a row past the page, and the extra row is not answered", async () => {
    (mockProvider.prepareQuery as ReturnType<typeof mock>)
      .mockImplementationOnce(() => ({ query: "page", wasLimited: true, limit: 3, offset: 0 }))
      .mockImplementationOnce(() => ({ query: "page+1", wasLimited: true, limit: 4, offset: 0 }));
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
      fields: ["id"],
      rowCount: 4,
      executionTime: 10,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });
    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      rows: unknown[];
      rowCount: number;
      pagination: { hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect((mockProvider.query as ReturnType<typeof mock>).mock.calls.at(-1)?.[0]).toBe("page+1");
    expect(data.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(data.rowCount).toBe(3);
    expect(data.pagination).toMatchObject({ hasMore: true, totalReturned: 3, wasLimited: true });
  });

  test("a page that ends exactly full offers no further page (#1440)", async () => {
    const fiftyRows = Array.from({ length: 50 }, (_, i) => ({ id: i + 1 }));
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: fiftyRows,
      fields: ["id"],
      rowCount: 50,
      executionTime: 10,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { hasMore: boolean; totalReturned: number };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination.hasMore).toBe(false);
    expect(data.pagination.totalReturned).toBe(50);
  });

  /**
   * `hasMore` requires that the bound is OURS (#816).
   *
   * A statement the limiter DECLINED to rewrite comes back `wasLimited: false` with the
   * user's own bound still in the text — a ClickHouse query ending in `SETTINGS`, or a
   * hand-written `LIMIT 50`. Without this conjunct such a statement, returning exactly
   * `prepared.limit` rows, offered a Load More whose click re-ran it unchanged and
   * appended the rows already on screen. The two neighbouring tests both run with the
   * mock's default `wasLimited: true`, so neither can see this arm.
   */
  test("pagination hasMore is false at exactly limit rows when the bound is not ours", async () => {
    const declinedProvider = createMockProvider({
      prepareQueryResult: { query: "SELECT * FROM users LIMIT 50", wasLimited: false, limit: 50, offset: 0 },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(declinedProvider));
    (declinedProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: Array.from({ length: 50 }, (_, i) => ({ id: i + 1 })),
      fields: ["id"],
      rowCount: 50,
      executionTime: 10,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users LIMIT 50" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination.wasLimited).toBe(false);
    expect(data.pagination.totalReturned).toBe(50);
    expect(data.pagination.hasMore).toBe(false);
  });

  test("pagination hasMore is false when rows.length less than limit", async () => {
    const threeRows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: threeRows,
      fields: ["id"],
      rowCount: 3,
      executionTime: 5,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { hasMore: boolean; totalReturned: number };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination.hasMore).toBe(false);
    expect(data.pagination.totalReturned).toBe(3);
  });

  /**
   * A bound the PROVIDER applied reaches the response too (#1085, section 5.4).
   *
   * The route rebuilt `pagination` from `prepareQuery` alone, so a provider that cut its own
   * result said so into a field the response then overwrote. The fixture is that provider's
   * shape: its `prepareQuery` rewrites nothing, and its result carries its own `pagination`.
   * The rows fill `prepared.limit` exactly and the provider's own `hasMore` says true, so a
   * route that took `hasMore` from the provider, or from the joined `wasLimited`, would offer
   * a Load More that re-runs the same statement; and the provider's other four fields differ
   * from the route's, so only `wasLimited` may cross.
   */
  test("keeps a provider-reported wasLimited, and hasMore stays on the limiter's own bound", async () => {
    const selfBounded = createMockProvider({
      prepareQueryResult: { query: "up", wasLimited: false, limit: 3, offset: 0 },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(selfBounded));
    (selfBounded.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [{ value: 1 }, { value: 2 }, { value: 3 }],
      fields: ["value"],
      rowCount: 3,
      executionTime: 4,
      pagination: { limit: 500, offset: 7, hasMore: true, totalReturned: 500, wasLimited: true },
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "up" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination).toEqual({ limit: 3, offset: 0, hasMore: false, totalReturned: 3, wasLimited: true });
  });

  test("the control: the same provider with no pagination of its own reports the limiter's false", async () => {
    const unbounded = createMockProvider({
      prepareQueryResult: { query: "up", wasLimited: false, limit: 3, offset: 0 },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(unbounded));
    (unbounded.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [{ value: 1 }, { value: 2 }, { value: 3 }],
      fields: ["value"],
      rowCount: 3,
      executionTime: 4,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "up" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination).toEqual({ limit: 3, offset: 0, hasMore: false, totalReturned: 3, wasLimited: false });
  });

  test("a SQL result with no pagination of its own answers exactly what the route answered before", async () => {
    // Every shipped provider's shape: the mock's default `prepareQuery` rewrote the statement
    // (`wasLimited: true`, limit 50, `createMockProvider` in `tests/helpers/mock-provider.ts`) and the result
    // carries no `pagination`. The whole object is pinned, so no field of it moved.
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: Array.from({ length: 51 }, (_, i) => ({ id: i + 1 })),
      fields: ["id"],
      rowCount: 51,
      executionTime: 10,
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination).toEqual({ limit: 50, offset: 0, hasMore: true, totalReturned: 50, wasLimited: true });
  });

  test("a provider's own false cannot clear a bound the limiter applied", async () => {
    // The same limiter-bounded statement, and a result that says `wasLimited: false`. No shipped
    // provider sets `pagination`, so this is the arm that keeps an external implementer's
    // `false` from hiding the badge, and `hasMore` still answers from the limiter's bound.
    (mockProvider.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: Array.from({ length: 51 }, (_, i) => ({ id: i + 1 })),
      fields: ["id"],
      rowCount: 51,
      executionTime: 10,
      pagination: { limit: 50, offset: 0, hasMore: false, totalReturned: 51, wasLimited: false },
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination).toEqual({ limit: 50, offset: 0, hasMore: true, totalReturned: 50, wasLimited: true });
  });

  test("a provider's own false leaves an untouched statement unlimited", async () => {
    // The mirror of the test above: nothing bounded this statement, and the provider's result
    // carries a `pagination` that says `wasLimited: false`. Only a `true` crosses, so a
    // `pagination` that is present is not by itself a bound, and the badge stays off.
    const untouched = createMockProvider({
      prepareQueryResult: { query: "up", wasLimited: false, limit: 3, offset: 0 },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(untouched));
    (untouched.query as ReturnType<typeof mock>).mockResolvedValueOnce({
      rows: [{ value: 1 }, { value: 2 }, { value: 3 }],
      fields: ["value"],
      rowCount: 3,
      executionTime: 4,
      pagination: { limit: 3, offset: 0, hasMore: false, totalReturned: 3, wasLimited: false },
    });

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "up" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      pagination: { limit: number; offset: number; hasMore: boolean; totalReturned: number; wasLimited: boolean };
    }>(res);

    expect(res.status).toBe(200);
    expect(data.pagination).toEqual({ limit: 3, offset: 0, hasMore: false, totalReturned: 3, wasLimited: false });
  });

  test("returns 499 for interrupted query execution", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockRejectedValueOnce(
      new QueryCancelledError("Query execution was interrupted"),
    );

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(499);
    expect(data.code).toBe("QUERY_CANCELLED");
  });
});

/**
 * Regression for #328: the agent enforcement layer must not have followed the
 * operator into the editor. Everything #328 built — the read-only execution
 * profiles, the statement guard, the policy pipeline, the audited execution
 * glue — applies to the AGENT path only; a human running a write in the editor
 * is the product's primary use, and gating it would be a silent regression
 * that no test in the operations layer could see.
 */
describe("POST /api/db/query — the editor path stays outside the agent policy layer", () => {
  const writeStatement = "UPDATE orders SET status = 'shipped' WHERE id = 42";

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  test("executes a write the agent input contract refuses, through the shared provider", async () => {
    // The same statement, judged by both paths. If these ever agree, one of the
    // two is wrong: the agent contract must refuse it, the editor must run it.
    expect(agentReadSqlInput.safeParse({ sql: writeStatement }).success).toBe(false);

    const writeProvider = createMockProvider({
      prepareQueryResult: { query: writeStatement, wasLimited: false, limit: 0, offset: 0 },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(writeProvider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: writeStatement },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    // Reached the driver verbatim: not refused, not rewritten, not downgraded.
    expect(writeProvider.query).toHaveBeenCalledWith(writeStatement, undefined, undefined, undefined);
    // The shared, fully-privileged provider cache - never an execution profile.
    expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
  });

  /**
   * Read from disk rather than asserted through a behaviour, deliberately. The
   * behavioural version of this check would be "the route emits no
   * agent_operation audit event", and it cannot fail: `bun run test` runs this
   * directory in one process with tests/api/db/maintenance.test.ts, whose
   * `mock.module("@/lib/audit")` replaces `emitAuditEvent` itself
   * process-wide, so no destination — buffer or stdout — would see an emission
   * even if the glue WERE wired in. A source-level invariant has no such hole.
   *
   * `discoverRoutes` is reused rather than re-walked here (it lives under
   * tests/security/helpers because the security enumerations were its first
   * callers): it recurses, so it sees `db/schema/list` and `db/schema/relations`
   * alongside `db/schema` — the exact case its own doc comment names, and the
   * one a single-level listing silently drops. Its route keys map back to files
   * deterministically, which is all this assertion needs.
   */
  const DB_ROUTES_DIR = join(import.meta.dir, "..", "..", "..", "src", "app", "api", "db");

  const dbRouteFiles = discoverRoutes(DB_ROUTES_DIR).map(([routeKey]) =>
    join(DB_ROUTES_DIR, ...routeKey.split("/"), "route.ts"),
  );

  test("the route enumeration finds every one of today's sixteen /api/db routes", () => {
    // An enumeration bug that found nothing - or that missed the nested schema
    // routes - would make the next test quietly narrower than it claims.
    expect(dbRouteFiles.length).toBeGreaterThanOrEqual(16);
    expect(dbRouteFiles.every((file) => existsSync(file))).toBe(true);
  });

  /**
   * The one module of the directory a route may import is the core scrub of a provider's text
   * (`@/lib/db/operations/provider-text`): it is no policy, gate or audit of the agent, and the editor routes apply it
   * to what a provider answers, as the agent path does.
   */
  const CORE_SCRUB = "@/lib/db/operations/provider-text";

  test("no /api/db route imports the agent operations layer", () => {
    const gated = dbRouteFiles.filter((file) =>
      [...readFileSync(file, "utf8").matchAll(/@\/lib\/db\/operations[^"']*/g)].some(([found]) => found !== CORE_SCRUB),
    );
    expect(gated).toEqual([]);
  });

  test("a control: the guard sees a route that imports the core scrub, and lets it through", () => {
    const scrubbing = dbRouteFiles.filter((file) => readFileSync(file, "utf8").includes(CORE_SCRUB));
    expect(scrubbing.some((file) => file.endsWith(join("db", "query", "route.ts")))).toBe(true);
  });
});

// ─── Server-built EXPLAIN (#574) ────────────────────────────────────────────
//
// The Explain panel used to build the EXPLAIN statement in the browser from the
// static `explainFormat` that `POST /api/db/provider-meta` answers WITHOUT
// connecting (#457). On the MySQL wire family the accepted form is only knowable
// once connected: measured 2026-09-06, `EXPLAIN FORMAT=JSON SELECT 1` is errno
// 1105 on TiDB v8.5.1 ("explain format 'json' is not supported now") and Apache
// Doris 4.1.3 ("mismatched input '='"), and errno 1064 on StarRocks 3.3.22 and
// SingleStore, while plain `EXPLAIN SELECT 1` is accepted on all of them. So the
// statement is built here, where the CONNECTED provider is, and the client sends
// the original statement plus the mode it wants.
describe("POST /api/db/query with an explain request", () => {
  const explainCapableProvider = () => createMockProvider({ capabilities: { explainFormat: "postgres-json" } });

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  test("runs the statement the connected provider's strategy builds and names the format", async () => {
    const provider = explainCapableProvider();
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "SELECT * FROM users",
        options: {},
        explain: { mode: "estimate" },
      },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ explainFormat: string }>(res);

    expect(res.status).toBe(200);
    // The estimate plans without ANALYZE, so the statement is never executed (#1311).
    expect(provider.query).toHaveBeenCalledWith(
      "EXPLAIN (FORMAT JSON) SELECT * FROM users LIMIT 50",
      undefined,
      undefined,
      undefined,
    );
    expect(data.explainFormat).toBe("postgres-json");
  });

  test("an analyze request builds the executing form the Explain button asks for", async () => {
    const provider = explainCapableProvider();
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users", options: {}, explain: { mode: "analyze" } },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(provider.query).toHaveBeenCalledWith(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users LIMIT 50",
      undefined,
      undefined,
      undefined,
    );
  });

  /**
   * An EXPLAIN prefixes ONE statement. Handed `SELECT 1 AS a; INSERT ...` it explained
   * the SELECT and the simple-query protocol then ran the INSERT as a statement of its
   * own: measured on Materialize 26.44.1, AlloyDB Omni 17.9 and Cloudberry 2.1.0, a RUN
   * of that text applied the INSERT twice, once in the run and once in its background
   * plan request (#1311). Refused before any provider is opened, so nothing runs.
   */
  test.each<[string, string]>([
    ["a SELECT followed by a write", "SELECT 1 AS a; INSERT INTO t VALUES (7)"],
    ["two SELECTs", "SELECT 1; SELECT 2"],
    // `E'\\''` is one quote character to PostgreSQL, so the `;` after it ends the
    // statement and the INSERT is a second one. Whether a backslash escapes is not a
    // grammar fact the splitter carries, so it reads the run as unterminated and finds
    // no boundary: an unresolvable text is not a single statement either.
    ["a backslash-escaped string hiding a write", "SELECT E'\\''; INSERT INTO t VALUES (7)"],
    // PostgreSQL ends a `--` comment at a lone carriage return and CockroachDB, on the same type id, does not, so
    // whether the INSERT is code depends on the server, and such a text is not one statement to explain.
    ["a write after a lone carriage return in a line comment", "SELECT 1 -- x\r; INSERT INTO t VALUES (7)"],
  ])("returns 400 and runs nothing for an explain of %s", async (_label, sql) => {
    // No provider is queued: the refusal comes before one is opened, and a queued
    // `mockResolvedValueOnce` nobody consumed would leak into the next test.
    for (const mode of ["estimate", "analyze"]) {
      const req = createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql, explain: { mode } },
      });

      const res = await POST(req as never);
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toBe("Only a single statement can be explained");
    }
    expect(mockProvider.query).not.toHaveBeenCalled();
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
  });

  // A comment is not a statement: the splitter keeps a note after the last `;` as a
  // fragment of its own, and counting it refused a single SELECT the run itself accepts.
  test.each<[string, string]>([
    ["a trailing and a quoted semicolon", "SELECT ';' AS s;"],
    ["a trailing line comment", "SELECT 1; -- note"],
    ["a trailing block comment", "SELECT 1; /* c */"],
  ])("a statement with %s is still one statement", async (_label, sql) => {
    const provider = explainCapableProvider();
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql, options: {}, explain: { mode: "estimate" } },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(provider.query).toHaveBeenCalledTimes(1);
  });

  test("returns 400 and runs nothing when the provider declares no EXPLAIN support", async () => {
    const provider = createMockProvider({ capabilities: { supportsExplain: false, explainFormat: "postgres-json" } });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1", explain: { mode: "analyze" } },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("This server does not support EXPLAIN");
    expect(provider.query).not.toHaveBeenCalled();
  });

  test("returns 400 and runs nothing when the provider declares no explain format", async () => {
    // supportsExplain true with no format is the Elasticsearch shape: the button is
    // hidden because no format is declared, so a request for one is still refused.
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1", explain: { mode: "analyze" } },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("This server does not support EXPLAIN");
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("an explain on an engine whose text is not SQL is not counted as SQL statements: the provider's own gate answers", async () => {
    // A Firestore statement enforces one statement in its own parser; the SQL counter would read a `;` in its comment as a
    // second statement. On every other non-SQL engine no EXPLAIN is declared, so the answer moves from the statement-count
    // sentence to this one, and no UI path sends such a request (Firestore spec 3.2).
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: { ...validConnection, type: "mongodb" },
        sql: "first; second",
        explain: { mode: "estimate" },
      },
    });
    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);
    expect(res.status).toBe(400);
    expect(data.error).toBe("This server does not support EXPLAIN");
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("returns 400 and runs nothing when the provider names a format this build does not register", async () => {
    // `getExplainStrategy` indexes a Record, so a format outside the union comes back as
    // undefined rather than null. A strict null check let that fall through to
    // `strategy.buildSql` and a TypeError, which the error mapper reports as a 500 with
    // no sentence a user can act on. Unreachable from this repo's providers today; an
    // external implementer of the published interface can declare anything.
    const provider = createMockProvider({
      capabilities: { supportsExplain: true, explainFormat: "oracle-hierarchy" as never },
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1", explain: { mode: "analyze" } },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("This server does not support EXPLAIN");
    expect(provider.query).not.toHaveBeenCalled();
  });

  test("returns 400 and runs nothing for a statement the strategy declines", async () => {
    const provider = explainCapableProvider();
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "UPDATE users SET name = 'x'",
        explain: { mode: "analyze" },
      },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Only SELECT statements can be explained");
    expect(provider.query).not.toHaveBeenCalled();
  });

  test("binds an explain request's parameters to the statement the strategy built", async () => {
    // The strategies only PREFIX the statement, so the built statement carries the
    // same placeholders in the same order and the same values bind them. This is the
    // contract PR #304 relied on when the browser still built the EXPLAIN itself:
    // without it, every generated statement that sends its values separately would
    // lose its plan.
    const provider = explainCapableProvider();
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: {
        connection: validConnection,
        sql: "SELECT * FROM users WHERE id = $1",
        options: {},
        params: [7],
        explain: { mode: "estimate" },
      },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ explainFormat: string }>(res);

    expect(res.status).toBe(200);
    expect(provider.query).toHaveBeenCalledWith(
      "EXPLAIN (FORMAT JSON) SELECT * FROM users WHERE id = $1 LIMIT 50",
      [7],
      undefined,
      undefined,
    );
    expect(data.explainFormat).toBe("postgres-json");
  });

  test.each([
    ["a missing mode", {}],
    ["an unknown mode", { mode: "profile" }],
    ["a non-object explain", "estimate"],
    ["a null explain", null],
  ])("returns 400 for %s", async (_label, explain) => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT 1", explain },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("explain");
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("a request without an explain field runs the statement and names no format", async () => {
    const req = createMockRequest("/api/db/query", {
      method: "POST",
      body: { connection: validConnection, sql: "SELECT * FROM users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect(mockProvider.query).toHaveBeenCalledWith("SELECT * FROM users LIMIT 50", undefined, undefined, undefined);
    expect("explainFormat" in data).toBe(false);
  });
});

describe("POST /api/db/query and the transaction its own statement left open", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    // One test below installs a persistent provider double, so the default is put back
    // here rather than at the end of that test, where a failing assertion would skip it.
    mockGetOrCreateEditorSession.mockResolvedValue(editorEntryOf(mockProvider));
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
  });

  // ── WHY THIS ROUTE ENDS ITS OWN TRANSACTION, AND ONLY ITS OWN (D74, D87) ──
  //
  // A single statement CAN leave a transaction open here: MEASURED 2026-09-15 against
  // PostgreSQL 18.4 through this handler with the real provider and the real cache, a
  // lone `BEGIN` answered 200, released its pooled client in status `T`, and the next
  // request on the same cached provider ran its `CREATE TABLE` inside that stranger's
  // transaction, answered 200, and an independent reader saw no such table.
  //
  // The finally below was tried once WITHOUT D87 and reverted, because the ender it calls
  // named one shared pointer: it rolled back whichever client anybody had recorded last.
  // Measured on the same engine, a plain `SELECT pg_sleep(3)` sent here rolled back a
  // concurrent `/api/db/multi-query` script mid-flight — the script was told all four
  // statements had succeeded, its `COMMIT` included, and its `CREATE TABLE` was gone — and
  // also discarded an interactive `POST /api/db/transaction` session's committed work
  // while `commit` still answered "Transaction committed". Nothing threw in either run.
  //
  // So the route mints a scope, passes it to the statement it runs, and ends THAT scope.
  // The two tests below are the two halves: the serial leak closes, and the cross-request
  // probe leaves the other caller's transaction untouched.

  /**
   * A stand-in for the shared `PostgresProvider`: clients recorded per call SCOPE, and an
   * ender that can only reach the clients the scope it is given ran on. The scope is the
   * fourth argument of `query()`, which is what the route supplies.
   */
  function sharedProviderKeyedByScope() {
    const perScope = new Map<string, { inTransaction: boolean }>();
    let releaseSlowQuery = () => {};
    let slowQueryStarted = () => {};
    const slowQueryRunning = new Promise<void>((resolve) => {
      slowQueryStarted = resolve;
    });

    const provider = {
      ...createMockProvider(),
      query: mock(async (sql: string, _params?: unknown[], _queryId?: string, scope?: string) => {
        const client = { inTransaction: /^\s*BEGIN/i.test(sql) };
        // Only a call that left a transaction open is recorded, and only under the scope
        // that ran it, which is what the provider does with the server's own status byte.
        if (scope !== undefined && client.inTransaction) perScope.set(scope, client);
        if (sql.includes("pg_sleep")) {
          slowQueryStarted();
          await new Promise<void>((resolve) => {
            releaseSlowQuery = resolve;
          });
        }
        return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
      }),
      endOpenQueryTransaction: mock(async (scope: string) => {
        const client = perScope.get(scope);
        perScope.delete(scope);
        if (client === undefined || !client.inTransaction) return "none" as const;
        client.inTransaction = false;
        return "rolled-back" as const;
      }),
      openTransactionCount: () => [...perScope.values()].filter((c) => c.inTransaction).length,
    };
    return { provider, slowQueryRunning, releaseSlowQuery: () => releaseSlowQuery() };
  }

  test("ends the transaction its own statement left open and says so", async () => {
    const { provider } = sharedProviderKeyedByScope();
    mockGetOrCreateEditorSession.mockResolvedValue(editorEntryOf(provider));

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "BEGIN" },
      }) as never,
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect(data.openTransaction).toBe("rolled-back");
    // Nothing is left behind for the next user of this cached provider to walk into.
    expect(provider.openTransactionCount()).toBe(0);
  });

  test("says nothing about a transaction when its statement opened none", async () => {
    const { provider } = sharedProviderKeyedByScope();
    mockGetOrCreateEditorSession.mockResolvedValue(editorEntryOf(provider));

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1" },
      }) as never,
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect(provider.endOpenQueryTransaction).toHaveBeenCalledTimes(1);
    expect("openTransaction" in data).toBe(false);
  });

  test("does not discard a transaction another caller of the shared provider opened", async () => {
    const { provider, slowQueryRunning, releaseSlowQuery } = sharedProviderKeyedByScope();
    mockGetOrCreateEditorSession.mockResolvedValue(editorEntryOf(provider));

    // A: an ordinary slow read through this route. It opens nothing.
    const slow = POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT pg_sleep(3)" },
      }) as never,
    );
    await slowQueryRunning;

    // B: another caller of the same cached provider opens a transaction while A runs,
    // which is what a `/api/db/multi-query` script or the interactive session does. It
    // runs under a scope of its own, as every other caller does.
    await provider.query("BEGIN", undefined, undefined, "scope-of-another-caller");

    releaseSlowQuery();
    const res = await slow;
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    // B's transaction is still B's. A rolled nothing back, and A claimed nothing.
    expect(provider.openTransactionCount()).toBe(1);
    expect("openTransaction" in data).toBe(false);

    // The control that makes the two assertions above non-vacuous: named by its OWN scope,
    // the same ender reaches the very transaction A could not.
    expect(await provider.endOpenQueryTransaction("scope-of-another-caller")).toBe("rolled-back");
    expect(provider.openTransactionCount()).toBe(0);
  });

  test("ends the transaction a FAILING statement left open, which is where they come from", async () => {
    // The finally is a finally for this: a statement that raised inside its own BEGIN is
    // what releases a client in status `E`, and every later request that draws it answers
    // 500 until somebody ends it.
    const endOpenQueryTransaction = mock(async () => "rolled-back" as const);
    const provider = { ...createMockProvider(), endOpenQueryTransaction };
    (provider.query as ReturnType<typeof mock>).mockImplementationOnce(async () => {
      throw new QueryError(
        "current transaction is aborted, commands ignored until end of transaction block",
        "postgres",
      );
    });
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1" },
      }) as never,
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(400);
    expect(endOpenQueryTransaction).toHaveBeenCalledTimes(1);
    // The error response is the statement's own; the route invents no transaction verdict
    // on a body it is not returning.
    expect("openTransaction" in data).toBe(false);
  });

  test("leaves a provider that cannot name its own session exactly as it found it", async () => {
    // `endOpenQueryTransaction` is optional for the reason its declaration gives, and a
    // provider without it is not guessed at.
    const provider = createMockProvider();
    expect("endOpenQueryTransaction" in provider).toBe(false);
    mockGetOrCreateEditorSession.mockResolvedValueOnce(editorEntryOf(provider));

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "BEGIN" },
      }) as never,
    );
    const data = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect("openTransaction" in data).toBe(false);
    // A session that offers no console.endScope is sent no scope (docs/providers/CONTRACT.md, clause C-60).
    expect((provider.query as ReturnType<typeof mock>).mock.calls[0]?.[3]).toBeUndefined();
  });
});

// ─── the database a run reads (#1095) ────────────────────────────────────────
/**
 * A key lives in exactly one numbered database and `GET <key>` cannot name it, so a run that must
 * reach another one says which — as a field BESIDE the connection, because a managed connection
 * travels as an id and the server discards whatever the caller attached to it. The field is refused
 * outright on an engine that declares no key-space walk: on any other engine it would be a per-run
 * override of an operator-pinned `database` with no walk to justify it.
 */
describe("POST /api/db/query — the database a run reads", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    mockReadProviderDeclarations.mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockClear();
  });

  /** The connections the route asked to open, in order, with the typing the calls carry. */
  function openedConnections(): Array<Record<string, unknown>> {
    return (mockGetOrCreateEditorSession.mock.calls as unknown as Array<[Record<string, unknown>]>).map(
      (call) => call[0],
    );
  }

  test("applies a run's database to the connection a managed id resolved to", async () => {
    // `defaultCapabilities` declares no walk, and the gate reads the declaration: one walk-shaped
    // answer is injected for this request, exactly as the real provider declares it.
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockReturnValueOnce({
      keyScan: { defaultCount: 500, maxCount: 1000 },
      // A container level beside the walk: the field is taken only where there is a database to name
      // (spec 3.4).
      containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    });

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connectionId: "seed:test-walk-6380", sql: "GET db1:only:key", database: 3 },
      }) as never,
    );

    expect(res.status).toBe(200);
    // The declaration is read from the operator's config without a socket, and only the connection
    // with this run's database applied is opened. Before this field a caller had no way to produce
    // that connection at all, so the read fell back to the session's database while the key tab
    // claimed it had read another.
    expect(mockReadProviderDeclarations.mock.calls[0]?.[0]).toMatchObject({ host: "seed-host", database: "0" });
    const opened = openedConnections();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ host: "seed-host", database: "3" });
  });

  test("refuses a database on an engine that declares no key-space walk, without connecting", async () => {
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockReturnValueOnce({});

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1", database: 1 },
      }) as never,
    );
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("declares no key-space walk");
    // Refused from the declaration alone: an unreachable Postgres answered 503 here while the gate
    // ran after the connect, which reported a network fault for a request that was never valid.
    expect(mockReadProviderDeclarations).toHaveBeenCalledTimes(1);
    expect(openedConnections()).toHaveLength(0);
  });

  test("refuses a database on an engine that walks one key space, without connecting", async () => {
    // The walk declared and no container level to name, because one connection is one key space: etcd's
    // declaration, and the same declaration with the level left out rather than empty (spec 3.4, 4.1).
    const shapes = [
      {
        keyScan: {
          defaultCount: 500,
          maxCount: 1000,
          separator: "/",
          cursor: "opaque",
          pattern: "prefix",
          totalScope: "walk",
        },
        containerLevels: [],
      },
      { keyScan: { defaultCount: 500, maxCount: 1000 } },
    ];

    for (const capabilities of shapes) {
      (mockProvider.getCapabilities as ReturnType<typeof mock>).mockReturnValueOnce(capabilities);
      const res = await POST(
        createMockRequest("/api/db/query", {
          method: "POST",
          body: {
            connection: { id: "etcd-1", name: "etcd", type: "etcd", host: "127.0.0.1", port: 2379 },
            sql: "get /app/cfg",
            database: 0,
          },
        }) as never,
      );
      const data = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(400);
      expect(data.error).toBe(
        'etcd walks one key space and declares no database level: "database" names the numbered database a key was walked in, and this engine has none to name',
      );
    }
    // Decided from the unconnected declaration, so no provider, SSH forward or channel was opened or
    // cached for a value the engine refuses.
    expect(mockReadProviderDeclarations).toHaveBeenCalledTimes(2);
    expect(openedConnections()).toHaveLength(0);
  });

  test("refuses an invalid database with the sentence the walk route refuses with", async () => {
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1", database: -1 },
      }) as never,
    );
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    // `optionalDatabase`'s own sentence, shared with `POST /api/db/keys/scan` — the same words on both
    // routes is the point, so a change to one of them has to change this expectation too.
    expect(data.error).toBe('"database" must be a non-negative integer');
    // Refused before anything is opened at all.
    expect(openedConnections()).toHaveLength(0);
  });

  test("reads a tunnelled record's declaration without opening its tunnel (FND-2 slice 5)", async () => {
    mockReadProviderDeclarations.mockImplementationOnce(realReadProviderDeclarations as never);
    // The legacy stand-in's real declaration, read with no socket: it declares no key-space walk, so the run's database
    // is refused from the declaration alone, and the tunnel the record names is never opened for it.
    const tunnelled = {
      id: "walk-tunnelled",
      name: "walk-tunnelled",
      type: LEGACY_STAND_IN.type,
      host: "walk.internal",
      port: 6379,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
    };

    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: tunnelled, sql: "GET k", database: 2 },
      }) as never,
    );

    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toContain("declares no key-space walk");
    expect(mockReadProviderDeclarations).toHaveBeenCalledTimes(1);
    expect(openedConnections()).toHaveLength(0);
  });

  test("names no database at all when a run carries none, and opens the connection once", async () => {
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1" },
      }) as never,
    );

    expect(res.status).toBe(200);
    // Absent is not zero: one lookup, with the connection exactly as configured, and no
    // declaration to read.
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
    expect(openedConnections()).toHaveLength(1);
    expect(openedConnections()[0]).toMatchObject({ database: "testdb" });
  });
});

/**
 * A connection type's console text bound. It is read after `resolveServedConnection` and the
 * `!sql` check and before the bound parameters, the provider and the statement cache, and the answer never repeats
 * the text. Milvus and Qdrant declare one; the stand-in below pins the rule apart from them, and the 9 MiB case pins
 * an engine that declares none.
 */
describe("POST /api/db/query: a declared console text bound", () => {
  const LIMIT = 64;
  const standIn = { id: "stand-in-1", name: "Stand-in", type: STAND_IN_TYPE };
  let remove: () => void = () => {};

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    remove = installStandInRecord({ maxTextBytes: LIMIT });
  });

  afterEach(() => {
    remove();
    remove = () => {};
  });

  async function post(body: Record<string, unknown>) {
    const res = await POST(createMockRequest("/api/db/query", { method: "POST", body }) as never);
    return { res, data: await parseResponseJSON<{ error?: string }>(res) };
  }

  test("answers 413 one byte over, naming the size and the bound, never the text, before any provider", async () => {
    const sql = `SECRET-${"x".repeat(LIMIT - 6)}`;
    const { res, data } = await post({ connection: standIn, sql });
    expect(res.status).toBe(413);
    expect(data.error).toBe(
      "The statement is 65 bytes in UTF-8, over the 64-byte limit for this connection type. Shorten it to run it.",
    );
    expect(JSON.stringify(data)).not.toContain("SECRET");
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    expect(mockProvider.prepareQuery).not.toHaveBeenCalled();
  });

  test("counts UTF-8 bytes, not characters", async () => {
    const { res, data } = await post({ connection: standIn, sql: "é".repeat(40) });
    expect(res.status).toBe(413);
    expect(data.error).toContain("80 bytes");
  });

  test("refuses before it reads the bound parameters", async () => {
    const { res } = await post({ connection: standIn, sql: "x".repeat(LIMIT + 1), params: "not-an-array" });
    expect(res.status).toBe(413);
  });

  test("lets a text of exactly the bound through to the provider", async () => {
    const sql = "x".repeat(LIMIT);
    const { res } = await post({ connection: standIn, sql });
    expect(res.status).toBe(200);
    expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toBe(sql);
  });

  test("refuses a sql that is not a string where the type declares a bound", async () => {
    const { res, data } = await post({ connection: standIn, sql: ["x"] });
    expect(res.status).toBe(400);
    expect(data.error).toBe("sql must be a string");
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
  });

  test("an engine that declares no bound runs a 9 MiB statement as before", async () => {
    const sql = `SELECT 1 -- ${"x".repeat(9 * 1024 * 1024)}`;
    const { res } = await post({ connection: validConnection, sql });
    expect(res.status).toBe(200);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toHaveLength(sql.length);
  });
});

describe("POST /api/db/query: an oxia buffer", () => {
  const oxia = { id: "oxia-1", name: "Oxia", type: "oxia", host: "127.0.0.1", port: 6648 };

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
  });

  test("reaches the provider whole, its # comment and its quotes kept (SB2-4.3)", async () => {
    // One `oxia client` read command is not SQL text: the route reads no SQL comment out of it and splits nothing.
    const sql = "# the keys of one tenant\nlist --key-min '/t a/' --key-max \"/t a0\" # until the next tenant\n";
    const res = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql } }) as never,
    );
    expect(res.status).toBe(200);
    expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toBe(sql);
  });

  test("answers 413 one byte past the real row's bound, before any provider, and lets the bound itself through", async () => {
    // The route reads the bound from oxia's own vocabulary row, so this is what the registration adds here.
    const over = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 4)}`;
    const refused = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql: over } }) as never,
    );
    expect(refused.status).toBe(413);
    expect((await parseResponseJSON<{ error?: string }>(refused)).error).toBe(
      `The statement is ${OXIA_MAX_TEXT_BYTES + 1} bytes in UTF-8, over the ${OXIA_MAX_TEXT_BYTES}-byte limit for this connection type. Shorten it to run it.`,
    );
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();

    const atBound = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 5)}`;
    expect(atBound).toHaveLength(OXIA_MAX_TEXT_BYTES);
    const res = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql: atBound } }) as never,
    );
    expect(res.status).toBe(200);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toBe(atBound);
  });
});

// ─── Server-level connections (#1530) ───────────────────────────────────────
describe("POST /api/db/query on a server-level connection (#1530)", () => {
  const serverConnection = { ...validConnection, id: "server-1", database: "" };

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
  });

  test("runs the statement in the session of the database the request names", async () => {
    const session = createMockProvider();
    const capabilities = mockProvider.getCapabilities as ReturnType<typeof mock>;
    const defaults = mockProvider.getCapabilities();
    capabilities.mockImplementation(() => ({ ...defaults, catalogSessions: true }));
    const server = mockProvider as typeof mockProvider & { forCatalog?: unknown; config: DatabaseConnection };
    const forCatalog = mock(async (_catalog: string) => session);
    server.forCatalog = forCatalog;
    // The provider stands for the server-level connection, which `catalogChoice` reads (M-57).
    const config = server.config;
    server.config = serverConnection as DatabaseConnection;
    try {
      const res = await POST(
        createMockRequest("/api/db/query", {
          method: "POST",
          body: { connection: serverConnection, sql: "SELECT current_database()", catalog: "shop" },
        }) as never,
      );
      expect(res.status).toBe(200);
      expect(forCatalog.mock.calls).toEqual([["shop"]]);
      expect(session.query).toHaveBeenCalledTimes(1);
      expect(mockProvider.query).not.toHaveBeenCalled();
    } finally {
      capabilities.mockImplementation(() => defaults);
      delete server.forCatalog;
      server.config = config;
    }
  });

  test("a provider that declares catalog sessions on a connection naming its database runs nothing in another: the catalog is refused by name", async () => {
    const capabilities = mockProvider.getCapabilities as ReturnType<typeof mock>;
    const defaults = mockProvider.getCapabilities();
    capabilities.mockImplementation(() => ({ ...defaults, catalogSessions: true }));
    const server = mockProvider as typeof mockProvider & { forCatalog?: unknown };
    const forCatalog = mock(async () => createMockProvider());
    server.forCatalog = forCatalog;
    try {
      const res = await POST(
        createMockRequest("/api/db/query", {
          method: "POST",
          body: { connection: validConnection, sql: "SELECT 1", catalog: "shop" },
        }) as never,
      );
      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(
        'This postgres connection runs every request in its own database and cannot run one in "shop": it names its own database, so Studio honours no session per database its provider declares',
      );
      expect(forCatalog).not.toHaveBeenCalled();
      expect(mockProvider.query).not.toHaveBeenCalled();
    } finally {
      capabilities.mockImplementation(() => defaults);
      delete server.forCatalog;
    }
  });

  test("refuses a catalog on a connection pinned to its database", async () => {
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT 1", catalog: "shop" },
      }) as never,
    );
    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toContain('cannot run one in "shop"');
    expect(mockProvider.query).not.toHaveBeenCalled();
  });

  test("refuses a catalog that is not a database name", async () => {
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: serverConnection, sql: "SELECT 1", catalog: 3 },
      }) as never,
    );
    expect(res.status).toBe(400);
    expect(mockProvider.query).not.toHaveBeenCalled();
  });
});

describe("POST /api/db/query: the request's abort", () => {
  function abortableRequest(body: Record<string, unknown>, signal: AbortSignal): Request {
    return new Request("http://localhost:3000/api/db/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  }

  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  test("an abort during the call cancels the bound id once", async () => {
    let release: (() => void) | undefined;
    const cancelQuery = mock(async (_id: string) => {
      release?.();
      return true;
    });
    const provider = Object.assign(createMockProvider(), { cancelQuery });
    (provider.query as ReturnType<typeof mock>).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new QueryCancelledError("The query was cancelled.");
    });
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));
    const controller = new AbortController();
    const answer = POST(
      abortableRequest(
        { connection: validConnection, sql: "SELECT 1", queryId: "q-9-one" },
        controller.signal,
      ) as never,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await answer;
    expect(cancelQuery).toHaveBeenCalledTimes(1);
    expect(cancelQuery).toHaveBeenCalledWith("q-9-one");
  });

  test("a request already aborted calls provider.query zero times", async () => {
    const provider = Object.assign(createMockProvider(), { cancelQuery: mock(async () => true) });
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));
    const controller = new AbortController();
    controller.abort();
    await POST(
      abortableRequest(
        { connection: validConnection, sql: "SELECT 1", queryId: "q-9-two" },
        controller.signal,
      ) as never,
    );
    expect(provider.query).not.toHaveBeenCalled();
  });

  test("the provider opens under the request's own open wait", async () => {
    const provider = createMockProvider();
    const waits: { signal: AbortSignal }[] = [];
    mockGetOrCreateEditorSession.mockImplementation((async (...args: unknown[]) => {
      waits.push(args[3] as { signal: AbortSignal });
      return editorEntryOf(provider);
    }) as never);
    const controller = new AbortController();
    const request = abortableRequest(
      { connection: validConnection, sql: "SELECT 1", queryId: "q-9-wait" },
      controller.signal,
    );

    const res = await POST(request as never);
    const reason = new Error(`left ${crypto.randomUUID()}`);
    controller.abort(reason);

    expect(res.status).toBe(200);
    expect(waits).toHaveLength(1);
    expect(waits[0]?.signal.aborted).toBe(true);
    expect(waits[0]?.signal.reason).toBe(request.signal.reason);
  });

  test("a request that leaves while its connection opens answers 499 not-sent and runs nothing", async () => {
    const provider = createMockProvider();
    let reached: () => void = () => {};
    const opening = new Promise<void>((resolve) => {
      reached = resolve;
    });
    mockGetOrCreateEditorSession.mockImplementation((async (...args: unknown[]) => {
      const wait = args[3] as { signal: AbortSignal };
      reached();
      // An open that never connects: only the request's own wait ends it, as `openOnce` ends a caller's wait.
      return new Promise((_resolve, reject) => {
        wait.signal.addEventListener("abort", () => reject(wait.signal.reason), { once: true });
      });
    }) as never);
    const controller = new AbortController();
    const answer = POST(
      abortableRequest(
        { connection: validConnection, sql: "SELECT 1", queryId: "q-9-opening" },
        controller.signal,
      ) as never,
    );
    await opening;
    controller.abort();

    const res = await answer;
    const body = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(499);
    expect(body).toMatchObject({ code: "QUERY_CANCELLED", kind: "cancelled", outcome: "not-sent" });
    expect(provider.prepareQuery).not.toHaveBeenCalled();
    expect(provider.query).not.toHaveBeenCalled();
  });

  test("a provider without cancelQuery sees no cancel", async () => {
    const provider = createMockProvider();
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));
    const controller = new AbortController();
    const answer = POST(
      abortableRequest(
        { connection: validConnection, sql: "SELECT 1", queryId: "q-9-three" },
        controller.signal,
      ) as never,
    );
    controller.abort();
    await answer;
    expect("cancelQuery" in provider).toBe(false);
  });
});

describe("POST /api/db/query: the page's byte budget", () => {
  const MIB = 1_048_576;
  const mebibyte = "x".repeat(MIB);

  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  function answering(rows: Record<string, unknown>[]) {
    const provider = createMockProvider();
    (provider.query as ReturnType<typeof mock>).mockImplementation(async () => ({
      rows,
      fields: ["n"],
      rowCount: rows.length,
      executionTime: 1,
    }));
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));
  }

  test("a page over the byte budget answers the rows that fit, with Load More after them", async () => {
    answering(Array.from({ length: 40 }, () => ({ n: mebibyte })));
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT n FROM t", options: { limit: 50 } },
      }) as never,
    );
    const body = await parseResponseJSON<{ rows: unknown[]; rowCount: number; pagination: Record<string, unknown> }>(
      res,
    );
    const holds = Math.floor(33_554_432 / (MIB + 4));

    expect(res.status).toBe(200);
    expect(body.rows).toHaveLength(holds);
    expect(body.rowCount).toBe(holds);
    expect(body.pagination).toEqual({ limit: 50, offset: 0, hasMore: true, totalReturned: holds, wasLimited: true });
  });

  test("a row over the byte budget answers 400 with the byte budget's kind", async () => {
    answering([{ n: "x".repeat(33 * MIB) }]);
    const res = await POST(
      createMockRequest("/api/db/query", {
        method: "POST",
        body: { connection: validConnection, sql: "SELECT n FROM t" },
      }) as never,
    );
    const body = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("QUERY_ERROR");
    expect(body.kind).toBe("studio-byte-budget-refusal");
    expect(body.outcome).toBe("unknown");
  });
});

const { recordGovernanceSnapshot, resetGovernanceState } = await import("@/lib/governance/state");
const { validateSettings } = await import("@/lib/governance/settings");
const { grantedSnapshot } = await import("../../helpers/governance/granted-snapshot");
const { queryEventInput } = await import("../../helpers/governance/query-event-input");
const { flushQueryEvents, queryEventSinkState, recordQueryEvent, resetQueryEventSink } = await import(
  "@/lib/query-events/sink"
);
const { SeedConnectionError: MockedSeedConnectionError } = (await import(
  "@/lib/seed/resolve-connection"
)) as unknown as {
  SeedConnectionError: new (message: string, statusCode: number, code?: string) => Error;
};
const { logger } = await import("@/lib/logger");

/**
 * The editor's query events (docs/GOVERNANCE.md#query-events): under governance one `editor` event per request that
 * ran, with its status, its rows and the level of the grant it ran with, and one `refused` event per request turned
 * away before it ran. The sink, the builder and the admission gate are the real ones; only the insert is faked, and
 * every test reads the rows the sink handed to it.
 */
describe("POST /api/db/query: query events under governance", () => {
  const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
  const governedSession = { role: "user", username: "alice@example.com", idpSubject: SUBJECT };
  /** A governed record as `resolveServedConnection` hands it out under a write grant. */
  const governedConnection = {
    id: "seed:orders",
    name: "Orders",
    type: "postgres",
    host: "orders.db.example.internal",
    port: 5432,
    database: "orders",
    user: "writer",
    password: "example-only-write-password",
    managed: true,
    literal: true,
    grantLevel: "write",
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
    return POST(createMockRequest("/api/db/query", { method: "POST", body }) as never);
  }

  beforeEach(() => {
    saved = {};
    for (const [name, value] of Object.entries(ENV)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    clearRateLimitState();
    insertedEvents.length = 0;
    insertFailure = null;
    settings();
    resolveConnectionOverride = async () => governedConnection;
    mockGetSession.mockImplementation(async () => governedSession);
    mockGetOrCreateEditorSession.mockClear();
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(mockProvider));
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockImplementation(async () => ({
      rows: [{ id: 1 }, { id: 2 }],
      fields: ["id"],
      rowCount: 2,
      executionTime: 3,
    }));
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

  test("governance: a successful statement records one editor event with rows, duration and the grant level", async () => {
    const res = await run({ connectionId: "seed:orders", sql: "SELECT id FROM orders" });

    expect(res.status).toBe(200);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: "editor",
      status: "success",
      subject: SUBJECT,
      username: "alice@example.com",
      session_role: "user",
      connection_id: "orders",
      connection_name: "Orders",
      engine: "postgres",
      access_level: "write",
      statement_type: "SELECT",
      explain: null,
      row_count: 2,
      unit_index: null,
      correlation_id: null,
      error_code: null,
    });
    expect(Number.isInteger(events[0].duration_ms)).toBe(true);
    expect(events[0].duration_ms).toBeGreaterThanOrEqual(0);
  });

  test("governance: a failing statement records status error with its SQLSTATE", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockImplementation(async (sql: string) => {
      throw mapDatabaseError(
        Object.assign(new Error('relation "missing" does not exist'), { code: "42P01" }),
        "postgres",
        sql,
      );
    });

    const res = await run({ connectionId: "seed:orders", sql: "SELECT * FROM missing" });

    expect(res.status).toBe(400);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: "editor", status: "error", error_code: "42P01", row_count: null });
  });

  test("governance: a rollback that fails after the statement answered is answered in the statement's place and recorded as the run's error, as the finally always did", async () => {
    const failing = new DatabaseError(
      "Could not roll back the transaction this request left open on 1 of 1 pooled clients",
      "postgres",
    );
    const provider = Object.assign(createMockProvider(), {
      endOpenQueryTransaction: mock(async () => {
        throw failing;
      }),
    });
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));

    const res = await run({ connectionId: "seed:orders", sql: "BEGIN" });
    const data = await parseResponseJSON<{ code: string }>(res);

    expect(res.status).toBe(500);
    expect(data.code).toBe("DATABASE_ERROR");
    expect(provider.endOpenQueryTransaction).toHaveBeenCalledTimes(1);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: "editor", status: "error", row_count: null });
  });

  test("governance: a cancelled statement records status cancelled", async () => {
    (mockProvider.query as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new QueryCancelledError("The query was cancelled.");
    });

    await run({ connectionId: "seed:orders", sql: "SELECT pg_sleep(60)" });

    const events = await recordedEvents();
    expect(events.map((event) => event.status)).toEqual(["cancelled"]);
  });

  test("governance: the event keeps the text the user submitted, not the EXPLAIN or the bound built from it", async () => {
    settings({ key: "queryLog.statementCapture", value: "full" });
    const provider = createMockProvider({ capabilities: { explainFormat: "postgres-json" } });
    mockGetOrCreateEditorSession.mockImplementation(async () => editorEntryOf(provider));

    const res = await run({ connectionId: "seed:orders", sql: "SELECT * FROM orders", explain: { mode: "estimate" } });

    expect(res.status).toBe(200);
    expect(provider.query).toHaveBeenCalledWith(
      "EXPLAIN (FORMAT JSON) SELECT * FROM orders LIMIT 50",
      undefined,
      undefined,
      undefined,
    );
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ statement: "SELECT * FROM orders", explain: "plan", status: "success" });
  });

  test("governance: refuse mode with a backing-off sink answers 503 AUDIT_UNAVAILABLE before any provider call and records a refused event", async () => {
    settings({ key: "queryLog.onSinkFailure", value: "refuse" });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      // One earlier event whose insert fails: the sink now backs off.
      insertFailure = { sqlstate: "08006", reason: "08006" };
      recordQueryEvent(queryEventInput());
      await flushQueryEvents();
      expect(queryEventSinkState().backingOff).toBe(true);

      const res = await run({ connectionId: "seed:orders", sql: "DELETE FROM orders" });
      const data = await parseResponseJSON<{ code: string }>(res);

      expect(res.status).toBe(503);
      expect(data.code).toBe("AUDIT_UNAVAILABLE");
      expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
      expect(mockProvider.query).not.toHaveBeenCalled();

      insertFailure = null;
      const refused = (await recordedEvents()).filter((event) => event.status === "refused");
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({
        source: "editor",
        connection_id: "orders",
        engine: "postgres",
        access_level: "write",
        statement_type: "DELETE",
        error_code: "AUDIT_UNAVAILABLE",
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("governance: a failed unit's query event under full capture records the withheld sentence", async () => {
    settings({ key: "queryLog.statementCapture", value: "full" });
    const password = crypto.randomUUID();
    resolveConnectionOverride = async () => ({ ...governedConnection, password });
    (mockProvider.query as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new QueryError(`syntax error near ${password}`, "postgres");
    });

    const res = await run({ connectionId: "seed:orders", sql: "SELECT 1" });

    expect(res.status).toBe(400);
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "error",
      error_code: "QUERY_ERROR",
      error_message: withheldErrorMessage("QueryError"),
    });
    expect(JSON.stringify(events)).not.toContain(password);
  });

  test("governance: a non-granted id records a refused event with null engine and access level", async () => {
    settings({ key: "queryLog.statementCapture", value: "full" });
    resolveConnectionOverride = async () => {
      throw new MockedSeedConnectionError(
        "Connection not found: it does not exist or is not granted to you",
        404,
        "CONNECTION_NOT_FOUND",
      );
    };

    const res = await run({ connectionId: "seed:payroll", sql: "SELECT * FROM salaries" });

    expect(res.status).toBe(404);
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    const events = await recordedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: "editor",
      status: "refused",
      connection_id: "payroll",
      connection_name: null,
      engine: null,
      access_level: null,
      // The engine that would read the text is unknown, so none is kept in any mode.
      statement: null,
      error_code: "CONNECTION_NOT_FOUND",
    });
  });

  test("governance: a refusal for an id outside the seed: namespace records nothing", async () => {
    resolveConnectionOverride = async () => {
      throw new MockedSeedConnectionError("Invalid connection ID format", 400);
    };

    const res = await run({ connectionId: "not-a-seed", sql: "SELECT 1" });

    expect(res.status).toBe(400);
    expect(await recordedEvents()).toEqual([]);
  });

  test("governance: a request refused as malformed before admission records nothing", async () => {
    const res = await run({ connectionId: "seed:orders", sql: "SELECT 1", queryId: 7 });

    expect(res.status).toBe(400);
    expect(await recordedEvents()).toEqual([]);
  });

  test("governance: a write on a production connection with no confirmation field is asked in advisory and records nothing", async () => {
    resolveConnectionOverride = async () => ({ ...governedConnection, environment: "production" });
    // A signed session carries its issue time, which the 428's token binds.
    mockGetSession.mockImplementation(async () => ({ ...governedSession, iat: 1_700_000_000 }));

    const res = await run({ connectionId: "seed:orders", sql: "DELETE FROM orders" });

    expect(res.status).toBe(428);
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    expect(await recordedEvents()).toEqual([]);
  });

  test("with governance off the route records nothing", async () => {
    process.env.GOVERNANCE_SOURCE = "";

    const res = await run({ connectionId: "seed:orders", sql: "SELECT id FROM orders" });

    expect(res.status).toBe(200);
    expect(queryEventSinkState().queued).toBe(0);
    expect(await recordedEvents()).toEqual([]);
  });
});

// A JSON `null` body or one that is not JSON at all answered 500 INTERNAL_ERROR with the runtime's own text ("Cannot destructure property 'sql' ...").
// Any body that is not a JSON object is the caller's malformed request, answered before any connection resolves.
describe("POST /api/db/query: a body that is not a JSON object", () => {
  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["a string", '"x"'],
    ["text that is not JSON", "{not json"],
  ])("a body that is %s answers 400 and opens no provider", async (_label, raw) => {
    mockGetOrCreateEditorSession.mockClear();
    const res = await POST(
      new Request("http://localhost:3000/api/db/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON(res)).toEqual({ error: "Invalid request body" });
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
  });
});

// ─── The server's confirmation of a run (FND-5) ─────────────────────────────
describe("POST /api/db/query: the server's confirmation of a run", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  const session = { role: "user" as const, username: "alice", iat: 1_700_000_000 };
  let warn: ReturnType<typeof spyOn>;
  let admit: ReturnType<typeof spyOn>;

  function run(body: Record<string, unknown>) {
    return POST(createMockRequest("/api/db/query", { method: "POST", body }) as never);
  }

  /** The token of a 428 answer. */
  async function askedToken(body: Record<string, unknown>): Promise<string> {
    const res = await run({ ...body, confirmation: "ask" });
    expect(res.status).toBe(428);
    return (await parseResponseJSON<{ confirmation: { token: string } }>(res)).confirmation.token;
  }

  function nothingRan(): void {
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
    expect(mockProvider.query).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    clearRateLimitState();
    forgetUsedRunConfirmations();
    mockGetOrCreateEditorSession.mockClear();
    mockReadProviderDeclarations.mockClear();
    (mockProvider.query as ReturnType<typeof mock>).mockClear();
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
    test("a write sent without the field runs, its answer says unconfirmed, and one warning names no statement", async () => {
      const res = await run({ connection: validConnection, sql: "DELETE FROM t" });
      expect(res.status).toBe(200);
      expect((await parseResponseJSON<{ confirmation?: string }>(res)).confirmation).toBe("unconfirmed");
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
      const lines = warn.mock.calls.filter(
        (call: unknown[]) => (call[1] as { route?: string } | undefined)?.route === "api/db/query",
      );
      expect(lines).toEqual([
        [
          "A statement that needs a confirmation ran without one",
          { route: "api/db/query", type: "postgres", user: "alice" },
        ],
      ]);
      expect(JSON.stringify(lines)).not.toContain("DELETE");
    });

    test("a read runs with no field in its answer and no warning", async () => {
      const res = await run({ connection: validConnection, sql: "SELECT 1" });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
      expect(
        warn.mock.calls.filter(
          (call: unknown[]) => (call[1] as { route?: string } | undefined)?.route === "api/db/query",
        ),
      ).toEqual([]);
    });
  });

  describe("server confirmation, ask", () => {
    test.each(["advisory", "required"])(
      "a write that asks is answered 428 in %s mode, and nothing is built or run",
      async (mode) => {
        process.env.LIBREDB_RUN_CONFIRMATION = mode;
        const res = await run({ connection: validConnection, sql: "DELETE FROM t", confirmation: "ask" });
        expect(res.status).toBe(428);
        const body = await parseResponseJSON<Record<string, unknown>>(res);
        expect(body).toEqual({
          error: CONFIRMATION_REQUIRED_MESSAGE,
          code: "CONFIRMATION_REQUIRED",
          confirmation: {
            token: expect.any(String),
            expiresAt: expect.any(String),
            unreadable: false,
            typedConfirmation: null,
            classificationFailed: false,
          },
        });
        nothingRan();
      },
    );

    test("the token of the 428 runs the request it was issued for", async () => {
      const token = await askedToken({ connection: validConnection, sql: "DELETE FROM t" });
      const res = await run({ connection: validConnection, sql: "DELETE FROM t", confirmation: { token } });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
    });

    test("a read that asks runs", async () => {
      const res = await run({ connection: validConnection, sql: "SELECT 1", confirmation: "ask" });
      expect(res.status).toBe(200);
    });

    test("a malformed field is refused before anything is built", async () => {
      const res = await run({ connection: validConnection, sql: "SELECT 1", confirmation: "yes" });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toEqual({ error: CONFIRMATION_FIELD_MESSAGE });
      nothingRan();
    });

    test("an explain request is not classified: the route's own explain rules answer it", async () => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      const res = await run({ connection: validConnection, sql: "DELETE FROM t", explain: { mode: "estimate" } });
      // Past the gate: the provider was built, and its explain strategy, not a confirmation, answers the DELETE.
      expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(400);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
      expect(mockProvider.query).not.toHaveBeenCalled();
    });
  });

  describe("server confirmation, required", () => {
    beforeEach(() => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
    });

    test("a write sent without the field is answered 428 and nothing runs", async () => {
      const res = await run({ connection: validConnection, sql: "DELETE FROM t" });
      expect(res.status).toBe(428);
      nothingRan();
    });

    test("the 428's token runs the request once, and a second use is refused", async () => {
      const res = await run({ connection: validConnection, sql: "DELETE FROM t" });
      const { token } = (await parseResponseJSON<{ confirmation: { token: string } }>(res)).confirmation;
      const confirmed = { connection: validConnection, sql: "DELETE FROM t", confirmation: { token } };
      expect((await run(confirmed)).status).toBe(200);
      const again = await run(confirmed);
      expect(again.status).toBe(400);
      expect(await parseResponseJSON(again)).toEqual({
        error: "this confirmation has already been used",
        code: "CONFIRMATION_INVALID",
      });
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
    });

    test("a token issued for another statement is refused", async () => {
      const token = await askedToken({ connection: validConnection, sql: "DELETE FROM t WHERE id = 1" });
      const res = await run({ connection: validConnection, sql: "DELETE FROM t", confirmation: { token } });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toEqual({
        error: "this confirmation was issued for another statement",
        code: "CONFIRMATION_INVALID",
      });
      expect(mockProvider.query).not.toHaveBeenCalled();
    });

    test("a token issued on another route is refused", async () => {
      const issued = await mintRunConfirmation({
        issuer: runConfirmationIssuerForSession(session),
        connection: validConnection as DatabaseConnection,
        fingerprintFields: [],
        catalog: undefined,
        route: "transaction",
        statement: "DELETE FROM t",
        params: undefined,
        verdict: { decision: "confirm", unreadable: false, typedConfirmation: null, classificationFailed: false },
      });
      const res = await run({
        connection: validConnection,
        sql: "DELETE FROM t",
        confirmation: { token: issued.token },
      });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toEqual({
        error: "this confirmation was issued for another route",
        code: "CONFIRMATION_INVALID",
      });
    });

    test("a token issued for other bound values is refused", async () => {
      const sql = "DELETE FROM t WHERE id = $1";
      const token = await askedToken({ connection: validConnection, sql, params: [1] });
      const res = await run({ connection: validConnection, sql, params: [2], confirmation: { token } });
      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(
        "this confirmation was issued for another statement",
      );
    });

    test("an unreadable mode is refused by name and nothing runs", async () => {
      process.env.LIBREDB_RUN_CONFIRMATION = "strict";
      const res = await run({ connection: validConnection, sql: "DELETE FROM t" });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toMatchObject({
        error: INVALID_RUN_CONFIRMATION_SETTING,
        code: "CONFIG_ERROR",
      });
      nothingRan();
    });
  });

  describe("server confirmation, a statement the client let through", () => {
    const mysql = { ...validConnection, type: "mysql", port: 3306 };

    test("required answers 428 for a MySQL REPLACE sent without the field, and runs nothing", async () => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      const res = await run({ connection: mysql, sql: "REPLACE INTO t VALUES (1)" });
      expect(res.status).toBe(428);
      nothingRan();
    });

    test("advisory runs it and marks the answer unconfirmed", async () => {
      const res = await run({ connection: mysql, sql: "REPLACE INTO t VALUES (1)" });
      expect(res.status).toBe(200);
      expect((await parseResponseJSON<{ confirmation?: string }>(res)).confirmation).toBe("unconfirmed");
    });

    test("an unreadable statement asks, and its 428 says so", async () => {
      const res = await run({ connection: validConnection, sql: "SELECT E'\\'; DELETE FROM t", confirmation: "ask" });
      expect(res.status).toBe(428);
      expect(await parseResponseJSON(res)).toMatchObject({ confirmation: { unreadable: true } });
    });
  });

  describe("server confirmation, order", () => {
    test.each([
      ["a missing statement", { connection: validConnection, confirmation: "ask" }, 400],
      ["a statement that is not text", { connection: validConnection, sql: 1, confirmation: "ask" }, 400],
      ["a missing connection", { sql: "DELETE FROM t", confirmation: "ask" }, 400],
      [
        "bad page bounds",
        { connection: validConnection, sql: "DELETE FROM t", options: { limit: -1 }, confirmation: "ask" },
        400,
      ],
      ["bad bound values", { connection: validConnection, sql: "DELETE FROM t", params: {}, confirmation: "ask" }, 400],
      [
        "a bad explain field",
        { connection: validConnection, sql: "DELETE FROM t", explain: 1, confirmation: "ask" },
        400,
      ],
    ] as const)("%s is refused for its fields whatever the confirmation holds", async (_label, body, status) => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      const res = await run(body as Record<string, unknown>);
      expect(res.status).toBe(status);
      expect(await parseResponseJSON<{ code?: string }>(res)).not.toHaveProperty("code", "CONFIRMATION_REQUIRED");
    });

    test("the token binds the database the run reaches, after the database override", async () => {
      process.env.LIBREDB_RUN_CONFIRMATION = "required";
      // The declaration each request reads before the override applies: a walk with a database level.
      const declaresDatabases = () =>
        (mockProvider.getCapabilities as ReturnType<typeof mock>).mockReturnValueOnce({
          keyScan: { defaultCount: 500, maxCount: 1000 },
          containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
        });
      declaresDatabases();
      const token = await askedToken({ connectionId: "seed:test-walk", sql: "DELETE FROM t", database: 3 });
      declaresDatabases();
      const other = await run({
        connectionId: "seed:test-walk",
        sql: "DELETE FROM t",
        database: 4,
        confirmation: { token },
      });
      expect(other.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(other)).error).toBe(
        "this confirmation was issued for another connection",
      );
      declaresDatabases();
      const same = await run({
        connectionId: "seed:test-walk",
        sql: "DELETE FROM t",
        database: 3,
        confirmation: { token },
      });
      expect(same.status).toBe(200);
    });
  });

  describe("server confirmation, production", () => {
    let name: string;
    let production: Record<string, unknown>;
    const WRITE = "DELETE FROM t";

    beforeEach(() => {
      name = crypto.randomUUID();
      production = { ...validConnection, name, environment: "production" };
    });

    async function typedAsk(res: Response): Promise<{ token: string; typedConfirmation: unknown }> {
      expect(res.status).toBe(428);
      const body = await parseResponseJSON<{
        error: string;
        confirmation: { token: string; typedConfirmation: unknown };
      }>(res);
      expect(body.error).toBe(CONFIRMATION_TYPED_MESSAGE);
      return body.confirmation;
    }

    test.each([
      ["advisory", undefined],
      ["advisory", "ask"],
      ["required", undefined],
      ["required", "ask"],
    ] as const)(
      "a write without the typed name is answered 428 in %s mode (%p), and nothing runs",
      async (mode, field) => {
        process.env.LIBREDB_RUN_CONFIRMATION = mode;
        const asked = await typedAsk(await run({ connection: production, sql: WRITE, confirmation: field }));
        expect(asked.typedConfirmation).toEqual({ type: "connection-name", expected: name, targets: [] });
        nothingRan();
      },
    );

    test("the token alone is answered 428 again, and nothing runs", async () => {
      const { token } = await typedAsk(await run({ connection: production, sql: WRITE, confirmation: "ask" }));
      await typedAsk(await run({ connection: production, sql: WRITE, confirmation: { token } }));
      nothingRan();
    });

    test("a wrong name is refused, and nothing runs", async () => {
      const { token } = await typedAsk(await run({ connection: production, sql: WRITE, confirmation: "ask" }));
      const res = await run({
        connection: production,
        sql: WRITE,
        confirmation: { token, typed: crypto.randomUUID() },
      });
      expect(res.status).toBe(400);
      expect(await parseResponseJSON(res)).toEqual({
        error: "the typed confirmation does not match what this statement asks to be typed",
        code: "CONFIRMATION_INVALID",
      });
      nothingRan();
    });

    test("the right name with its token runs once", async () => {
      const { token } = await typedAsk(await run({ connection: production, sql: WRITE, confirmation: "ask" }));
      const res = await run({ connection: production, sql: WRITE, confirmation: { token, typed: name } });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
    });

    test.each(["advisory", "required"])("a read runs with no field in %s mode", async (mode) => {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      const res = await run({ connection: production, sql: "SELECT 1" });
      expect(res.status).toBe(200);
      expect(await parseResponseJSON<Record<string, unknown>>(res)).not.toHaveProperty("confirmation");
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
    });

    test("advisory still runs a write with no field on a staging connection, marked unconfirmed", async () => {
      const res = await run({ connection: { ...production, environment: "staging" }, sql: WRITE });
      expect(res.status).toBe(200);
      expect((await parseResponseJSON<{ confirmation?: string }>(res)).confirmation).toBe("unconfirmed");
      expect(mockProvider.query).toHaveBeenCalledTimes(1);
    });

    test("a write on a development connection is confirmed by the token alone, as before", async () => {
      const development = { ...production, environment: "development" };
      const token = await askedToken({ connection: development, sql: WRITE });
      const res = await run({ connection: development, sql: WRITE, confirmation: { token } });
      expect(res.status).toBe(200);
    });
  });
});
