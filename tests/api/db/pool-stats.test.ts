import { describe, test, expect, mock, beforeEach, afterEach, beforeAll, afterAll, spyOn } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { ConnectionError, QueryError } from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { PoolStatsRecord } from "@/lib/provider-host/core/monitoring";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseProvider } from "@/lib/db/types";
import { MockProviderSlot, packageEntryOf } from "../../helpers/mock-provider-session";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";

// PostgreSQL, the connection type the cases here name, is served by its committed provider package (#3177), its
// implementation the provider double's (`MockProviderSlot` in tests/helpers/mock-provider-session.ts): the record and
// grants are the package's own, and each session the double the route's open is handed. The cases ran a legacy double
// through the legacy bridge before LibreDB, the last legacy engine, moved into its provider package (#3182); the bridge
// goes with the legacy machinery in M18a (backlog PP398).
const slot = new MockProviderSlot(createMockProvider());
const fileCatalogValue = await servingCommittedPackageOver("provider-postgres", slot.impl as never);
/** The factory cache's entry of a session over `provider`, opened for `connection` as the record `engine`. */
const sessionEntry = (connection: unknown, engine: unknown, provider: unknown) =>
  packageEntryOf(slot, provider as DatabaseProvider, connection as never, engine as never);
beforeAll(() => installServerCatalog(fileCatalogValue));
afterAll(forgetServerCatalog);

// ─── Mock provider ──────────────────────────────────────────────────────────
const mockProvider = createMockProvider();
const mockGetOrCreateProvider = mock(async () => mockProvider);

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

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  const connectionOfBody = mock(async (body: Record<string, unknown>) => {
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    return body.connection;
  });
  return {
    // The served resolve the route reads: the same resolution, with the record of the resolved type's engine, a legacy
    // engine's, as the server catalog holds it, and its refusal of a type it does not serve.
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

// ─── Mock @/lib/db/factory BEFORE importing the route ───────────────────────
/** The metadata session's opener (docs/providers/CONTRACT.md, clause C-66), which this route never reads. */
const mockGetOrCreateMetadataProvider = mock(async () => {
  throw new Error("getOrCreateMetadataProvider is not read by this route");
});
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  // tests/helpers/mock-provider-session.ts opens each session through the factory's one open function.
  openEngineOnce: realFactory.openEngineOnce,
  getOrCreateProvider: mockGetOrCreateProvider,
  createDatabaseProvider: mock(async () => mockProvider),
  // The barrel `@/lib/db` re-exports it from this module, and the route loads the barrel; never called here.
  readProviderDeclarations: mock(async () => {
    throw new Error("readProviderDeclarations is not read by this route");
  }),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module.
  findCachedEditorEntry: mock(() => null),
  // The barrel `@/lib/db` re-exports it from this module too; this route reads no object tree and no panel.
  getOrCreateMetadataProvider: mockGetOrCreateMetadataProvider,
  // The route opens the editor's session through it: the entry a legacy record's open answers for the provider the
  // editor's stand-in answers with the same arguments.
  getOrCreateEditorSession: async (connection: unknown, engine: unknown, execution: unknown, wait?: unknown) =>
    sessionEntry(
      connection,
      engine,
      await (mockGetOrCreateProvider as (...args: unknown[]) => Promise<typeof mockProvider>)(
        connection,
        {},
        execution,
        wait,
      ),
    ),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route reads no object tree.
  getOrCreateMetadataSession: mock(async () => {
    throw new Error("getOrCreateMetadataSession is not read by this route");
  }),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route opens no read-only statement session.
  getOrCreateReadOnlyStatementSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyStatementSession is not read by this route");
  }),
  getOrCreateReadOnlyMetadataSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyMetadataSession is not read by this route");
  }),
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/pool-stats/route");

// The route reads the pool statistics through the process's host core (src/lib/provider-host/instance.ts), so this
// file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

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
describe("POST /api/db/pool-stats", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider);
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  test("an error that holds the connection's credential keeps its status and code and holds none of it", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    const send = () => POST(createMockRequest("/api/db/pool-stats", { method: "POST", body: { connection } }) as never);
    const refusing = (message: string) => ({
      ...createMockProvider(),
      getPoolStats: mock(() => {
        throw new QueryError(message, "postgres");
      }),
    });
    mockGetOrCreateProvider.mockResolvedValueOnce(refusing(`pool read refused for ${password}`));
    const withheld = await send();
    const body = await parseResponseJSON<Record<string, unknown>>(withheld);
    expect(withheld.status).toBe(400);
    expect(body).toMatchObject({ code: "QUERY_ERROR", error: withheldErrorMessage("QueryError") });
    expect(JSON.stringify(body)).not.toContain(password);

    mockGetOrCreateProvider.mockResolvedValueOnce(refusing("pool read refused"));
    const clean = await send();
    expect(clean.status).toBe(400);
    expect(await parseResponseJSON(clean)).toMatchObject({ code: "QUERY_ERROR", error: "pool read refused" });
  });

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/pool-stats", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("returns pool stats when provider supports getPoolStats", async () => {
    const providerWithPoolStats = {
      ...createMockProvider(),
      getPoolStats: mock(() => ({ total: 10, idle: 5, active: 3, waiting: 2 })),
    };
    mockGetOrCreateProvider.mockResolvedValueOnce(providerWithPoolStats);

    const req = createMockRequest("/api/db/pool-stats", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      total: number;
      idle: number;
      active: number;
      waiting: number;
    }>(res);

    expect(res.status).toBe(200);
    expect(data.total).toBe(10);
    expect(data.idle).toBe(5);
    expect(data.active).toBe(3);
    expect(data.waiting).toBe(2);
  });

  test("passes the configured maximum through when the provider reports one", async () => {
    const providerWithMax = {
      ...createMockProvider(),
      getPoolStats: mock(() => ({ total: 2, max: 10, idle: 0, active: 2, waiting: 0 })),
    };
    mockGetOrCreateProvider.mockResolvedValueOnce(providerWithMax);

    const res = await POST(
      createMockRequest("/api/db/pool-stats", { method: "POST", body: { connection: validConnection } }) as never,
    );
    const data = await parseResponseJSON<{ total: number; max: number }>(res);

    expect(data.total).toBe(2);
    expect(data.max).toBe(10);
  });

  test("returns fallback stats when provider lacks getPoolStats", async () => {
    // Default mockProvider does not have getPoolStats
    const req = createMockRequest("/api/db/pool-stats", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      total: number;
      idle: number;
      active: number;
      waiting: number;
      message: string;
    }>(res);

    expect(res.status).toBe(200);
    expect(data.total).toBe(0);
    expect(data.idle).toBe(0);
    expect(data.active).toBe(0);
    expect(data.waiting).toBe(0);
    expect(data.message).toContain("not available");
  });

  test("returns 400 when connection is missing", async () => {
    const req = createMockRequest("/api/db/pool-stats", {
      method: "POST",
      body: {},
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  // PostgreSQL is served by its provider package (#3177): a failure its open raises is the package's, answered as a
  // connection that was never sent anything, where a legacy provider's raw error was Studio's 500.
  test("answers a failed open 503, a connection that sent nothing", async () => {
    mockGetOrCreateProvider.mockRejectedValueOnce(new Error("Provider creation failed"));

    const req = createMockRequest("/api/db/pool-stats", {
      method: "POST",
      body: { connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(503);
    expect(data).toMatchObject({ error: "Provider creation failed", code: "CONNECTION_ERROR", outcome: "not-sent" });
  });
});

// A JSON `null` body or one that is not JSON at all answered 500 INTERNAL_ERROR with the runtime's own text ("Cannot destructure property 'connection' ...").
// Any body that is not a JSON object is the caller's malformed request, answered before any connection resolves.
describe("POST /api/db/pool-stats: a body that is not a JSON object", () => {
  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["a string", '"x"'],
    ["text that is not JSON", "{not json"],
  ])("a body that is %s answers 400 and opens no provider", async (_label, raw) => {
    mockGetOrCreateProvider.mockClear();
    const res = await POST(
      new Request("http://localhost:3000/api/db/pool-stats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON(res)).toEqual({ error: "Invalid request body" });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
  });
});

/**
 * What the pool-stats route answers today, at the provider's own `getPoolStats`, which the host core keeps when the
 * route reads the session's pool through monitoring.poolStats, its not-available answer the one for a session that
 * does not offer that facet.
 */
describe("what the pool-stats route answers today, which the host core keeps", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider);
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  const send = () =>
    POST(createMockRequest("/api/db/pool-stats", { method: "POST", body: { connection: validConnection } }) as never);

  test("the provider's pool statistics are read once, with no argument, and answered as they are, with or without a ceiling", async () => {
    for (const stats of [
      { total: 5, max: 10, idle: 2, active: 3, waiting: 1 },
      { total: 4, idle: 1, active: 3, waiting: 0 },
    ]) {
      const getPoolStats = mock(() => stats);
      const pooled = { ...createMockProvider(), getPoolStats };
      mockGetOrCreateProvider.mockResolvedValueOnce(pooled);
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each answer is its own provider's.
      const res = await send();

      expect(res.status).toBe(200);
      // oxlint-disable-next-line no-await-in-loop -- the answer of the request above.
      expect(await parseResponseJSON(res)).toEqual(stats);
      expect(getPoolStats.mock.calls).toEqual([[]]);
    }
  });

  test("a provider with no pool statistics answers zeros and the sentence that says they are not available", async () => {
    const res = await send();

    expect(res.status).toBe(200);
    expect(await parseResponseJSON(res)).toEqual({
      total: 0,
      idle: 0,
      active: 0,
      waiting: 0,
      message: "Pool statistics not available for this provider",
    });
  });

  test("a pool statistics read that throws answers by its class", async () => {
    const words = crypto.randomUUID();
    const cases: [Error, number, Record<string, unknown>][] = [
      [
        new ConnectionError(words, "postgres", "localhost", 5432),
        503,
        { error: words, code: "CONNECTION_ERROR", retryable: true, kind: "connection", outcome: "unknown" },
      ],
      [new Error(words), 500, { error: words, code: "INTERNAL_ERROR" }],
    ];

    for (const [error, status, expected] of cases) {
      const getPoolStats = mock(() => {
        throw error;
      });
      const pooled = { ...createMockProvider(), getPoolStats };
      mockGetOrCreateProvider.mockResolvedValueOnce(pooled);
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each answer is its own error's.
      const res = await send();

      expect([error.name, res.status]).toEqual([error.name, status]);
      // oxlint-disable-next-line no-await-in-loop -- the answer of the request above.
      expect(await parseResponseJSON(res)).toEqual({ ...expected, statusCode: status });
    }
  });
});

describe("the pool-stats route on the host core", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  afterEach(() => {
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider);
  });

  /** A pool-stats request for `provider`, whose signal is `signal`, as a browser that may leave sends it. */
  function poolStatsWith(provider: unknown, signal?: AbortSignal): Promise<Response> {
    mockGetOrCreateProvider.mockImplementation(async () => provider as never);
    return POST(
      new Request("http://localhost:3000/api/db/pool-stats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: validConnection }),
        ...(signal === undefined ? {} : { signal }),
      }) as never,
    );
  }

  test("a pool statistics read whose request leaves answers 499 at once, outcome unknown", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const pending = Promise.withResolvers<never>();
    const reached = Promise.withResolvers<void>();
    const getPoolStats = mock(() => {
      reached.resolve();
      return pending.promise;
    });
    const caller = new AbortController();
    try {
      const answering = poolStatsWith({ ...createMockProvider(), getPoolStats }, caller.signal);
      await reached.promise;
      caller.abort(new DOMException("The request went away.", "AbortError"));
      const response = await answering;

      expect(response.status).toBe(499);
      expect(await parseResponseJSON(response)).toMatchObject({ code: "QUERY_CANCELLED", outcome: "unknown" });
      pending.reject(new Error(crypto.randomUUID()));
      await pending.promise.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      warn.mockRestore();
    }
  });

  test("a pool statistics read whose request is already gone answers 499 not-sent and reads nothing", async () => {
    const getPoolStats = mock(() => ({ total: 1, idle: 1, active: 0, waiting: 0 }));
    const caller = new AbortController();
    caller.abort(new DOMException("The request went away.", "AbortError"));

    const response = await poolStatsWith({ ...createMockProvider(), getPoolStats }, caller.signal);

    expect(response.status).toBe(499);
    expect(await parseResponseJSON(response)).toMatchObject({ code: "QUERY_CANCELLED", outcome: "not-sent" });
    expect(getPoolStats).not.toHaveBeenCalled();
  });

  test("a pool statistics read past its deadline answers 504 studio-timeout-refusal naming the read", async () => {
    const real = hostCore();
    const stopping: HostCore = {
      ...real,
      poolStatsCall: async (): Promise<PoolStatsRecord> => ({
        kind: "stopped",
        reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
        settled: Promise.resolve(),
      }),
    };
    const getPoolStats = mock(() => ({ total: 1, idle: 1, active: 0, waiting: 0 }));
    forgetHostCore();
    installHostCore(stopping, "test");
    let response: Response;
    try {
      response = await poolStatsWith({ ...createMockProvider(), getPoolStats });
    } finally {
      forgetHostCore();
      installHostCore(real, "test");
    }
    const body = await parseResponseJSON<Record<string, unknown>>(response);

    expect(response.status).toBe(504);
    expect(body).toMatchObject({ code: "TIMEOUT_ERROR", kind: "studio-timeout-refusal", outcome: "unknown" });
    expect(body.error).toBe(
      "The pool statistics read did not answer within the statement timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.",
    );
  });

  test("pool statistics are read on the editor's provider and never on the metadata session, since they describe the editor's pool", async () => {
    const stats = { total: 10, idle: 0, active: 10, waiting: 3, max: 10 };
    const editor = { ...createMockProvider(), getPoolStats: mock(() => stats) };
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateMetadataProvider.mockClear();

    const res = await poolStatsWith(editor);

    expect(res.status).toBe(200);
    expect(await parseResponseJSON(res)).toEqual(stats);
    expect(mockGetOrCreateProvider).toHaveBeenCalledTimes(1);
    expect(editor.getPoolStats).toHaveBeenCalledTimes(1);
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
  });

  // The session's open states whether it offers pool statistics: the double's inherited member is offered, and a double
  // that states none withdraws the call. The bridged session's own reading of a member that is not a function, the
  // legacy bridge's mechanics, left with LibreDB's move into its provider package (#3182) and goes with the bridge in
  // M18a (backlog PP398).
  test("whether pool statistics are offered is read from the session's open", async () => {
    const getPoolStats = mock(() => ({ total: 1, idle: 1, active: 0, waiting: 0 }));
    const inherited = Object.setPrototypeOf({ ...createMockProvider() }, { getPoolStats });
    const statesNone = createMockProvider();

    const offered = await poolStatsWith(inherited);
    const withdrawn = await poolStatsWith(statesNone);

    expect(offered.status).toBe(200);
    expect(await parseResponseJSON(offered)).toEqual({ total: 1, idle: 1, active: 0, waiting: 0 });
    expect(getPoolStats).toHaveBeenCalledTimes(1);
    expect(withdrawn.status).toBe(200);
    expect(await parseResponseJSON(withdrawn)).toEqual({
      total: 0,
      idle: 0,
      active: 0,
      waiting: 0,
      message: "Pool statistics not available for this provider",
    });
  });
});
