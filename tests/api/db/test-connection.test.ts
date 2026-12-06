import { describe, test, expect, mock, beforeEach, afterEach, beforeAll, afterAll, spyOn } from "bun:test";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { ConnectionError, DatabaseConfigError } from "@/lib/db/errors";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { TransportError } from "@/lib/db/http/node-transport";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import type { QueryWarning } from "@/lib/types";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";
import { MockProviderSlot } from "../../helpers/mock-provider-session";
import { withEngineRecord } from "../../helpers/package-catalog";

// ─── Create mock objects ────────────────────────────────────────────────────
const mockProvider = createMockProvider();

// PostgreSQL, the connection type the cases here name, is served by its committed provider package (#3177), its
// implementation the provider double's (`MockProviderSlot` in tests/helpers/mock-provider-session.ts): the record and
// grants are the package's own, and the session Test Connection opens is the double the build below answers. The cases
// opened a legacy provider through the legacy bridge before LibreDB, the last legacy engine, moved into its provider
// package (#3182); a case whose subject was the legacy provider's own mechanics left with it, each with a sentence, and
// the bridge goes with the legacy machinery in M18a (backlog PP398).
const slot = new MockProviderSlot(mockProvider);
// Its Test Connection check is withdrawn: the double states none, and a check's cautions are a package's own
// (tests/api/db/test-connection-package-engine.test.ts holds them).
const fileCatalogValue = withEngineRecord(
  await servingCommittedPackageOver("provider-postgres", slot.impl as never),
  "postgres",
  (engine) => {
    const served = engine.source.package;
    if (served === null) throw new Error("PostgreSQL's record is served by no package");
    const calls = {
      ...served.session.calls,
      testConnection: { ...served.session.calls.testConnection, check: "not-offered" },
    };
    return {
      ...engine,
      source: { ...engine.source, package: { ...served, session: { ...served.session, calls } } },
    } as never;
  },
);
beforeAll(() => installServerCatalog(fileCatalogValue));
afterAll(forgetServerCatalog);
/** The double the factory's one-shot open (`openEngineOnce`, wrapped below) opens the session over, recorded per open. */
const mockCreateDatabaseProvider = mock(
  async (connection?: unknown, options?: unknown, execution?: unknown, statementTimeoutMs?: unknown) => {
    // The parameters are declared so `mock.calls` carries what the route built the provider from:
    // the connection proves the SSH tunnel endpoint was used (#457), the execution context
    // proves which file-access posture the handle opens under (non-admin DuckDB file access), and the statement
    // timeout is the one the open is handed beside the options.
    void connection;
    void options;
    void execution;
    void statementTimeoutMs;
    return mockProvider;
  },
);

/**
 * The writable provider already holding a single-writer file, when one is open
 * (#498). Null by default: a case that borrows sets it.
 */
const borrowedProvider = createMockProvider();
const mockFindOpenSingleWriterProvider = mock((connection?: unknown, allowExternalFileAccess?: boolean): unknown => {
  void connection;
  void allowExternalFileAccess;
  return null;
});
/** Whether a handle of ANY file-access posture holds the file (non-admin DuckDB file access). False by default. */
const mockIsSingleWriterFileOpen = mock((): boolean => false);

/** The connect budget the resolved record states while a case sets one, else the record's own. */
let budgetOverride: number | undefined;

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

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
  return {
    resolveServedConnection: mock(async (body: Record<string, unknown>) => {
      if (!body.connection && !body.connectionId) {
        throw new SeedConnectionError("Either connection or connectionId is required", 400);
      }
      const connection = body.connection as { type?: unknown };
      // The catalog's record of the type, read as the real resolve reads it: a type that names no engine is refused there.
      const engine = servedEngineRecord(connection.type);
      // The case that needs the test's deadline to pass sets the record's budget to a few tens of milliseconds.
      return {
        connection,
        engine:
          budgetOverride === undefined
            ? engine
            : { ...engine, catalog: { ...engine.catalog, connectBudgetMs: budgetOverride } },
      };
    }),
    SeedConnectionError,
  };
});

// The real scope opens an unshared SSH tunnel and rewrites host/port to its local
// endpoint. Standing in for it with a pass-through that performs that rewrite is what
// lets these tests assert the route connects THROUGH the tunnel rather than around it
// (#457). `disconnectsAtScopeExit` records how many disconnect() calls had happened by
// the time the scope was about to close its tunnel - the ordering the route must honour.
let disconnectsAtScopeExit = -1;
const mockWithEngineOneShotTunnel = mock(
  async (
    connection: Record<string, unknown>,
    _engine: unknown,
    _scrub: unknown,
    run: (c: Record<string, unknown>) => Promise<unknown>,
  ) => {
    try {
      return await run({ ...connection, host: "127.0.0.1", port: 54321 });
    } finally {
      disconnectsAtScopeExit = (mockProvider.disconnect as ReturnType<typeof mock>).mock.calls.length;
    }
  },
);

// ─── Mock dependencies BEFORE importing route ───────────────────────────────
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  createDatabaseProvider: mockCreateDatabaseProvider,
  findOpenSingleWriterProvider: mockFindOpenSingleWriterProvider,
  isSingleWriterFileOpen: mockIsSingleWriterFileOpen,
  withEngineOneShotTunnel: mockWithEngineOneShotTunnel,
  getOrCreateProvider: mock(async () => mockProvider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
  // Test Connection opens every engine through it: the real open, over the double the build answers for its arguments.
  openEngineOnce: async (...args: Parameters<typeof realFactory.openEngineOnce>) => {
    const [connection, , execution, , options, statementTimeoutMs] = args;
    slot.current = (await mockCreateDatabaseProvider(
      connection,
      options,
      execution,
      statementTimeoutMs,
    )) as typeof mockProvider;
    return realFactory.openEngineOnce(...args);
  },
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/test-connection/route");

// Test Connection reads health through the process's host core (src/lib/provider-host/instance.ts), so this file
// composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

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
describe("POST /api/db/test-connection", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockCreateDatabaseProvider.mockClear();
    mockWithEngineOneShotTunnel.mockClear();
    disconnectsAtScopeExit = -1;
    (mockProvider.connect as ReturnType<typeof mock>).mockClear();
    (mockProvider.disconnect as ReturnType<typeof mock>).mockClear();
    (mockProvider.getHealth as ReturnType<typeof mock>).mockClear();
    mockFindOpenSingleWriterProvider.mockClear();
    mockFindOpenSingleWriterProvider.mockImplementation(() => null);
    mockIsSingleWriterFileOpen.mockClear();
    mockIsSingleWriterFileOpen.mockImplementation(() => false);
    for (const method of ["connect", "disconnect", "getHealth"] as const) {
      (borrowedProvider[method] as ReturnType<typeof mock>).mockClear();
    }
    (borrowedProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => ({
      activeConnections: 1,
      databaseSize: "12 KB",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    }));

    // Reset implementations to defaults
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
    mockCreateDatabaseProvider.mockImplementation(async () => mockProvider);
    (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {});
    (mockProvider.disconnect as ReturnType<typeof mock>).mockImplementation(async () => {});
    (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => ({
      activeConnections: 5,
      databaseSize: "256 MB",
      cacheHitRatio: "99.2%",
      slowQueries: [],
      activeSessions: [],
    }));
  });

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("returns success with latency for valid connection", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ success: boolean; message: string; latency: number }>(res);

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.message).toBe("Connection successful");
    expect(typeof data.latency).toBe("number");
    // A provider that reports no connect cautions adds no key to the answer.
    expect("warnings" in data).toBe(false);
  });

  // The cautions an open names and the Test Connection check's cautions are a package's (clause M-93): the legacy
  // provider's `connectWarnings` (#1401) and `testConnectionWarnings` it read before LibreDB, the last legacy engine,
  // moved into its provider package (#3182) are held on the package path by
  // tests/api/db/test-connection-package-engine.test.ts ("a package engine's declared caution named by its open is shown
  // with its values, ...", "a package engine that declares no caution is answered as before, ...", "a package's Test
  // Connection check answers its cautions, and a check that throws answers Studio's caution", "a malformed check answer
  // answers Studio's caution, ...", "a check's cautions follow the open's named ones, ..." and "a package engine's cautions
  // are read only from the session the test opened, never from a borrowed handle"); the legacy reads go with the legacy
  // machinery in M18a (backlog PP398).

  test("returns 400 when connection type is missing", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { host: "localhost" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ code: string; error: string }>(res);

    // The resolve refuses a connection whose type names no engine, by name, before anything is tested.
    expect(res.status).toBe(400);
    expect(data.code).toBe("PROVIDER_UNKNOWN");
  });

  test("returns 400 when body is empty object", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: {},
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ code: string; error: string }>(res);

    // The resolve refuses a connection whose type names no engine, by name, before anything is tested.
    expect(res.status).toBe(400);
    expect(data.code).toBe("PROVIDER_UNKNOWN");
  });

  test("returns 400 when DatabaseConfigError is thrown", async () => {
    mockCreateDatabaseProvider.mockImplementation(async () => {
      throw new DatabaseConfigError("Invalid database configuration");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toBe("Invalid database configuration");
    expect(data.code).toBe("CONFIG_ERROR");
  });

  // A package's open that fails is a connection that could not be opened, nothing sent: the legacy bridge answered an
  // unclassed connect failure as Studio's internal error before LibreDB's move into its provider package (#3182).
  test("returns 503 when connection error occurs", async () => {
    (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("ECONNREFUSED");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(503);
    expect(data.error).toBe("ECONNREFUSED");
    expect(data.code).toBe("CONNECTION_ERROR");
  });

  describe("a server that never answers", () => {
    const post = async () => {
      const res = await POST(
        createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never,
      );
      return { res, data: await parseResponseJSON<{ error: string; code: string; retryable?: boolean }>(res) };
    };

    test("a connect that never completed answers 503 with the host, port and seconds, never a query", async () => {
      const sentence =
        "No answer from 10.255.255.1:6443 after 10 seconds: check the address, the port and the network path.";
      (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new TransportError("unreachable", sentence);
      });
      const { res, data } = await post();
      expect(res.status).toBe(503);
      expect(data.error).toBe(sentence);
      expect(data.code).toBe("CONNECTION_ERROR");
    });

    test("a test with no answer within the engine's connect budget answers 503 CONNECTION_ERROR with the test's sentence, and closes its provider once the connect settles", async () => {
      const held = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(() => held.promise);
      (mockProvider.disconnect as ReturnType<typeof mock>).mockImplementation(async () => {
        closed.resolve();
      });
      budgetOverride = 40;
      try {
        const { res, data } = await post();
        expect(res.status).toBe(503);
        expect(data.code).toBe("CONNECTION_ERROR");
        expect(data.error).toBe(
          "The connection test got no answer within 0.1 seconds: check the address, the port, the network path and that the server is running.",
        );
        expect(mockProvider.disconnect).not.toHaveBeenCalled();

        held.resolve();
        await closed.promise;
        expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
        expect(mockProvider.getHealth).not.toHaveBeenCalled();
      } finally {
        budgetOverride = undefined;
      }
    });

    // "a deadline in the connect answers 503 with the connection's sentence, which a browser does not resend" read a
    // legacy provider's TimeoutError raised while it connected as the connection's sentence: a package states a connect
    // it could not finish by its kind, and that reading left with LibreDB's move into its provider package (#3182),
    // going with the legacy machinery in M18a (backlog PP398). An open whose package answers the timeout kind answers
    // Studio's query timeout sentence, a note for the parity sweep (#3146).
  });

  /*
    A connect that succeeded and a health read that did not are two different facts,
    and this route used to publish one word for both. Measured 2026-08-24
    against scylladb/scylla:2026.2.4: `connect`, `query` and `getSchema` all answer
    while `getHealth()` throws `Keyspace system_views does not exist`, because ScyllaDB
    has no `system_views` keyspace. `handleConnect` gates the dialog's save on this
    response, so a `success: false` here meant no ScyllaDB connection could be created
    at all - and StarRocks and SingleStore sat on the same gate.
  */
  test("a health read that fails after a successful connect is a degraded success, not a failure", async () => {
    (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("Keyspace system_views does not exist");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      success: boolean;
      degraded?: boolean;
      message: string;
      latency?: number;
    }>(res);

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.degraded).toBe(true);
    // The server's own sentence: it is the only thing that names the surface.
    expect(data.message).toContain("Keyspace system_views does not exist");
    // No latency, because the read it would have measured did not complete.
    expect(data.latency).toBeUndefined();
  });

  test("a connect that fails is still a failure, degraded by nothing", async () => {
    // The distinction the change rests on: a health read cannot excuse a connection
    // that does not exist.
    (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("ECONNREFUSED");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ success?: boolean; degraded?: boolean; error: string }>(res);

    // A package's open that fails answers the connection error, nothing sent.
    expect(res.status).toBe(503);
    expect(data.degraded).toBeUndefined();
    expect(data.error).toBe("ECONNREFUSED");
  });

  test("a connect failure that holds the connection's credential keeps its status and code", async () => {
    const password = crypto.randomUUID();
    (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new ConnectionError(`password authentication failed: ${password}`, "postgres");
    });
    const errors = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await POST(
        createMockRequest("/api/db/test-connection", {
          method: "POST",
          body: { ...validConnection, password },
        }) as never,
      );
      const data = await parseResponseJSON<Record<string, unknown>>(res);
      expect(res.status).toBe(503);
      expect(data).toEqual({
        error: withheldErrorMessage("ConnectionError"),
        code: "CONNECTION_ERROR",
        statusCode: 503,
        retryable: true,
        kind: "connection",
        outcome: "not-sent",
      });
      expect(JSON.stringify(errors.mock.calls)).not.toContain(password);
    } finally {
      errors.mockRestore();
    }
  });

  test("a health read that rejects with a non-Error still names what it threw", async () => {
    // A driver that rejects with a string would otherwise report "[object Object]" or
    // an empty sentence, which tells the user nothing about what to change.
    (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
      throw "no monitoring endpoint";
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const data = await parseResponseJSON<{ success: boolean; message: string }>(await POST(req as never));

    expect(data.success).toBe(true);
    expect(data.message).toContain("no monitoring endpoint");
  });

  test("calls connect and disconnect on successful test", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    await POST(req as never);

    expect(mockProvider.connect).toHaveBeenCalledTimes(1);
    expect(mockProvider.getHealth).toHaveBeenCalledTimes(1);
    expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
  });

  test("calls disconnect on error", async () => {
    (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("Health check failed");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    await POST(req as never);

    expect(mockProvider.connect).toHaveBeenCalledTimes(1);
    expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
  });

  // ─── SSH tunnel (#457) ────────────────────────────────────────────────────
  // This route builds its provider with createDatabaseProvider, outside both provider
  // caches, so it does not inherit the tunnel handling the cached paths have. Until
  // #457 it connected to the raw database host: a tunnelled connection could never be
  // tested, and because the dialog gates its only save button on a passing test, never
  // be saved either.

  test("connects through the connection's SSH tunnel rather than to the raw host", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: {
        ...validConnection,
        host: "db.internal",
        sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
      },
    });

    await POST(req as never);

    expect(mockWithEngineOneShotTunnel).toHaveBeenCalledTimes(1);
    expect(mockWithEngineOneShotTunnel.mock.calls[0]?.[0]).toMatchObject({ host: "db.internal" });
    expect(mockCreateDatabaseProvider.mock.calls[0]?.[0]).toMatchObject({ host: "127.0.0.1", port: 54321 });
  });

  test("disconnects the provider before the tunnel scope tears the tunnel down", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    await POST(req as never);

    // Closing the tunnel under a still-connected provider would leave the driver
    // shutting down a socket whose transport is already gone.
    expect(disconnectsAtScopeExit).toBe(1);
  });

  test("disconnects the provider inside the tunnel scope when the health check fails", async () => {
    (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("Health check failed");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    await POST(req as never);

    expect(disconnectsAtScopeExit).toBe(1);
  });

  // ─── Single-writer files (#498) ───────────────────────────────────────────
  // The single-writer borrow (#498) was the legacy factory's (`findOpenSingleWriterProvider`, `isSingleWriterFileOpen`):
  // a package keeps its own handles per file (LibreDB's package, packages/provider-libredb/src/handles.ts, held by its
  // tests/integration/single-writer.test.ts), and a package session is never lent, so the six borrow cases left with
  // LibreDB's move into its provider package (#3182); the borrow goes with the legacy machinery in M18a (backlog PP398).
});

// A JSON `null` body or one that is not JSON at all answered 500 INTERNAL_ERROR with the runtime's own text ("null is not an object (evaluating 'body.connectionId')").
// Any body that is not a JSON object is the caller's malformed request, answered before any connection resolves.
describe("POST /api/db/test-connection: a body that is not a JSON object", () => {
  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["a string", '"x"'],
    ["text that is not JSON", "{not json"],
  ])("a body that is %s answers 400 and opens no provider", async (_label, raw) => {
    mockCreateDatabaseProvider.mockClear();
    const res = await POST(
      new Request("http://localhost:3000/api/db/test-connection", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON(res)).toEqual({ success: false, error: "Invalid request body" });
    expect(mockCreateDatabaseProvider).not.toHaveBeenCalled();
  });
});
