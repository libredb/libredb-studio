import { describe, test, expect, mock, beforeEach, afterEach, beforeAll, afterAll, spyOn } from "bun:test";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { ConnectionError, DatabaseConfigError, TimeoutError } from "@/lib/db/errors";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { TransportError } from "@/lib/db/http/node-transport";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import type { QueryWarning } from "@/lib/types";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

// PostgreSQL, the connection type the cases here name, is served by its provider package (#3177), so the file installs
// the catalog serving it.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

// ─── Create mock objects ────────────────────────────────────────────────────
const mockProvider = createMockProvider();
/** The build the factory's one-shot open (`openEngineOnce`, stood in for below) makes of a legacy record's provider. */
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
 * (#498). Null by default: every engine but LibreDB is in that state.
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
mock.module("@/lib/db/factory", () => ({
  createDatabaseProvider: mockCreateDatabaseProvider,
  findOpenSingleWriterProvider: mockFindOpenSingleWriterProvider,
  isSingleWriterFileOpen: mockIsSingleWriterFileOpen,
  withEngineOneShotTunnel: mockWithEngineOneShotTunnel,
  getOrCreateProvider: mock(async () => mockProvider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
  // Test Connection opens every engine through it; every case here tests a legacy engine, whose open answers the
  // provider built and not connected.
  openEngineOnce: async (
    connection: unknown,
    _engine: unknown,
    execution: unknown,
    _within: unknown,
    options: unknown,
    statementTimeoutMs?: unknown,
  ) => ({
    form: "provider",
    provider: await mockCreateDatabaseProvider(connection, options, execution, statementTimeoutMs),
  }),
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

  describe("what the server cautioned while the connection opened (#1401)", () => {
    // Materialize v26.44.1's own startup NOTICE, measured 2026-10-04.
    const caution = { message: 'session database "nosuchdb" does not exist', code: "MZ004", severity: "NOTICE" };
    const withCautions = mockProvider as typeof mockProvider & { connectWarnings?: () => unknown[] };

    afterEach(() => {
      delete withCautions.connectWarnings;
    });

    test("rides along with a successful answer", async () => {
      withCautions.connectWarnings = () => [caution];
      const res = await POST(
        createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never,
      );
      const data = await parseResponseJSON<{ success: boolean; warnings?: unknown[] }>(res);

      expect(data.success).toBe(true);
      expect(data.warnings).toEqual([caution]);
    });

    test("rides along with a degraded answer too", async () => {
      withCautions.connectWarnings = () => [caution];
      (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new Error("no health here");
      });
      const res = await POST(
        createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never,
      );
      const data = await parseResponseJSON<{ degraded?: boolean; warnings?: unknown[] }>(res);

      expect(data.degraded).toBe(true);
      expect(data.warnings).toEqual([caution]);
    });

    test("is left out when the provider has the channel and the server said nothing", async () => {
      withCautions.connectWarnings = () => [];
      const res = await POST(
        createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never,
      );
      expect("warnings" in (await parseResponseJSON<Record<string, unknown>>(res))).toBe(false);
    });
  });

  describe("the extra checks a provider runs only on Test Connection", () => {
    // Shapes, not any engine's words: the route carries whatever the provider hands it.
    const connectCaution = { message: "a fact connect() learned" };
    const probeCaution = { message: "a fact only a Test Connection probe finds" };
    const probing = mockProvider as typeof mockProvider & {
      connectWarnings?: () => QueryWarning[];
      testConnectionWarnings?: () => Promise<QueryWarning[]>;
    };
    const lending = borrowedProvider as typeof borrowedProvider & {
      connectWarnings?: () => QueryWarning[];
      testConnectionWarnings?: () => Promise<QueryWarning[]>;
    };
    const CHECKS_DID_NOT_FINISH =
      "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";
    const post = async () =>
      parseResponseJSON<{
        success: boolean;
        degraded?: boolean;
        message: string;
        latency?: number;
        warnings?: unknown[];
      }>(await POST(createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never));
    // A rejection is logged; the spy keeps that log out of the run's output and is restored
    // even when an assertion fails.
    let logged: ReturnType<typeof spyOn<typeof logger, "error">>;

    beforeEach(() => {
      logged = spyOn(logger, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      logged.mockRestore();
      delete probing.connectWarnings;
      delete probing.testConnectionWarnings;
      delete lending.connectWarnings;
      delete lending.testConnectionWarnings;
    });

    test("appends its cautions after connectWarnings()'s, on a successful answer", async () => {
      probing.connectWarnings = () => [connectCaution];
      probing.testConnectionWarnings = async () => [probeCaution];

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.message).toBe("Connection successful");
      expect(data.warnings).toEqual([connectCaution, probeCaution]);
    });

    test("runs after connect() and connectWarnings() and before getHealth(), once", async () => {
      const order: string[] = [];
      (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
        order.push("connect");
      });
      probing.connectWarnings = () => {
        order.push("connectWarnings");
        return [];
      };
      probing.testConnectionWarnings = async () => {
        order.push("testConnectionWarnings");
        return [];
      };
      (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
        order.push("getHealth");
        return {
          activeConnections: 1,
          databaseSize: "1 KB",
          cacheHitRatio: "N/A",
          slowQueries: [],
          activeSessions: [],
        };
      });

      await post();

      expect(order).toEqual(["connect", "connectWarnings", "testConnectionWarnings", "getHealth"]);
    });

    test("a method that finds nothing adds no warnings key, so the dialog stays green", async () => {
      probing.connectWarnings = () => [];
      probing.testConnectionWarnings = async () => [];

      const data = await post();

      expect(data.success).toBe(true);
      expect("warnings" in data).toBe(false);
    });

    test("its cautions alone make the warnings key, with no connectWarnings() declared", async () => {
      probing.testConnectionWarnings = async () => [probeCaution];

      expect((await post()).warnings).toEqual([probeCaution]);
    });

    test("its cautions ride along with a degraded answer too", async () => {
      probing.connectWarnings = () => [connectCaution];
      probing.testConnectionWarnings = async () => [probeCaution];
      (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new Error("no health here");
      });

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.degraded).toBe(true);
      expect(data.warnings).toEqual([connectCaution, probeCaution]);
    });

    test("a rejection becomes one caution of the route's own and the connection still counts as tested", async () => {
      probing.connectWarnings = () => [connectCaution];
      probing.testConnectionWarnings = async () => {
        throw new Error("socket hang up at 10.0.0.7:8443");
      };

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.message).toBe("Connection successful");
      expect(typeof data.latency).toBe("number");
      // The route's own sentence, never the thrown text: a rejection here is a provider
      // defect, and its message is not a caution the provider chose to show.
      expect(data.warnings).toEqual([connectCaution, { message: CHECKS_DID_NOT_FINISH }]);
      expect(JSON.stringify(data)).not.toContain("socket hang up");
      expect(mockProvider.getHealth).toHaveBeenCalledTimes(1);
      expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
      // The log is the only place the thrown text survives, and it carries no connection field.
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0][0]).toBe("Test Connection checks rejected");
      expect(logged.mock.calls[0][2]).toEqual({ route: "api/db/test-connection", provider: mockProvider.type });
    });

    test("a rejection with a non-Error is the same one caution", async () => {
      probing.testConnectionWarnings = () => Promise.reject("not an Error");

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
    });

    test("a resolution that is not an array is the same one caution, not a failed test", async () => {
      // The published type forbids it, but a JavaScript implementer or a cast can still resolve
      // undefined; spreading it would throw outside the method's try and turn a connection that
      // connected into a 500.
      probing.testConnectionWarnings = async () => undefined as unknown as QueryWarning[];

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.message).toBe("Connection successful");
      expect(data.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0][2]).toEqual({ route: "api/db/test-connection", provider: mockProvider.type });
    });

    test.each([
      ["null", null],
      ["a single caution object", { message: "one caution, not a list" }],
    ])("a resolution of %s is the same one caution, after connectWarnings()'s", async (_, resolved) => {
      probing.connectWarnings = () => [connectCaution];
      probing.testConnectionWarnings = async () => resolved as unknown as QueryWarning[];

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.warnings).toEqual([connectCaution, { message: CHECKS_DID_NOT_FINISH }]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test("a rejection followed by a failed health read is a degraded success carrying the caution", async () => {
      probing.testConnectionWarnings = async () => {
        throw new Error("probe failed");
      };
      (mockProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new Error("no health here");
      });

      const data = await post();

      expect(data.success).toBe(true);
      expect(data.degraded).toBe(true);
      expect(data.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
      expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
    });

    test("is never called when connect() fails", async () => {
      const probe = mock(async () => [probeCaution]);
      probing.testConnectionWarnings = probe;
      (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new Error("ECONNREFUSED");
      });

      const res = await POST(
        createMockRequest("/api/db/test-connection", { method: "POST", body: validConnection }) as never,
      );

      expect(res.status).toBe(500);
      expect(probe).not.toHaveBeenCalled();
    });

    test("is never called on a borrowed provider, which is not this route's fresh one", async () => {
      // The live handle of a single-writer file is the editor's own session, not a provider
      // this click built, so its probes are not this route's to run.
      mockFindOpenSingleWriterProvider.mockImplementation(() => borrowedProvider);
      const probe = mock(async () => [probeCaution]);
      lending.testConnectionWarnings = probe;

      const data = await parseResponseJSON<{ success: boolean; warnings?: unknown[] }>(
        await POST(
          createMockRequest("/api/db/test-connection", {
            method: "POST",
            body: { ...validConnection, type: "libredb", database: "/data/sample.libredb" },
          }) as never,
        ),
      );

      expect(data.success).toBe(true);
      expect(probe).not.toHaveBeenCalled();
      expect("warnings" in data).toBe(false);
    });

    test("connectWarnings() is never read on a borrowed provider", async () => {
      // A borrowed handle's connect was the editor's, not this test's, so what it learned is not a caution about the
      // connection under test (docs/providers/CONTRACT.md, clause C-120).
      mockFindOpenSingleWriterProvider.mockImplementation(() => borrowedProvider);
      const read = mock(() => [connectCaution]);
      lending.connectWarnings = read;

      const data = await parseResponseJSON<{ success: boolean; warnings?: unknown[] }>(
        await POST(
          createMockRequest("/api/db/test-connection", {
            method: "POST",
            body: { ...validConnection, type: "libredb", database: "/data/sample.libredb" },
          }) as never,
        ),
      );

      expect(data.success).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect("warnings" in data).toBe(false);
    });

    test("a provider without the method answers exactly as before", async () => {
      const data = await post();

      expect(data.success).toBe(true);
      expect(data.message).toBe("Connection successful");
      expect("warnings" in data).toBe(false);
      expect(mockProvider.connect).toHaveBeenCalledTimes(1);
      expect(mockProvider.getHealth).toHaveBeenCalledTimes(1);
      expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
    });
  });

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

  test("returns 500 when connection error occurs", async () => {
    (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("ECONNREFUSED");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toBe("ECONNREFUSED");
    expect(data.code).toBe("INTERNAL_ERROR");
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

    test("a deadline in the connect answers 503 with the connection's sentence, which a browser does not resend", async () => {
      (mockProvider.connect as ReturnType<typeof mock>).mockImplementation(async () => {
        throw new TimeoutError("The server did not answer the request within 10 s.", "postgres", 10000);
      });
      const { res, data } = await post();
      expect(res.status).toBe(503);
      expect(data.error).toMatch(
        /^The connection got no answer after \d+(?:\.\d)? seconds?: check the address, the port, the network path and that the server is running\.$/,
      );
      expect(data.error.toLowerCase()).not.toContain("query");
      expect(data.code).toBe("CONNECTION_ERROR");
    });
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

    expect(res.status).toBe(500);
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
  // An engine that declares `ProviderCapabilities.singleWriterFile` admits ONE handle
  // per file, so building a second provider to test it is refused by the lock the live
  // connection itself holds. The dialog tests before it saves, so that made the
  // built-in LibreDB sample impossible to EDIT: the edit was discarded with a toast
  // about a connection error, as if the sample were broken.

  test("reuses the provider already holding a single-writer file instead of opening a second one", async () => {
    mockFindOpenSingleWriterProvider.mockImplementation(() => borrowedProvider);

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/sample.libredb" },
    });

    const data = await parseResponseJSON<{ success: boolean; message: string; latency: number }>(
      await POST(req as never),
    );

    expect(data.success).toBe(true);
    expect(data.message).toBe("Connection successful");
    expect(typeof data.latency).toBe("number");
    // No second handle was built, and the open one was not re-connected.
    expect(mockCreateDatabaseProvider).not.toHaveBeenCalled();
    expect(borrowedProvider.connect).not.toHaveBeenCalled();
    expect(borrowedProvider.getHealth).toHaveBeenCalledTimes(1);
  });

  test("never disconnects a provider it borrowed", async () => {
    // Closing it would close the file under the live connection that opened it - the
    // editor's own session - which is worse than the failed test this replaced.
    mockFindOpenSingleWriterProvider.mockImplementation(() => borrowedProvider);

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/sample.libredb" },
    });

    await POST(req as never);

    expect(borrowedProvider.disconnect).not.toHaveBeenCalled();
    expect(disconnectsAtScopeExit).toBe(0);
  });

  test("a failed health read on a borrowed provider is a degraded success, and still closes nothing", async () => {
    mockFindOpenSingleWriterProvider.mockImplementation(() => borrowedProvider);
    (borrowedProvider.getHealth as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("no monitoring endpoint");
    });

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/sample.libredb" },
    });

    const data = await parseResponseJSON<{ success: boolean; degraded?: boolean; message: string }>(
      await POST(req as never),
    );

    expect(data.success).toBe(true);
    expect(data.degraded).toBe(true);
    expect(data.message).toContain("no monitoring endpoint");
    expect(borrowedProvider.disconnect).not.toHaveBeenCalled();
  });

  test("builds its own provider when nothing holds the file, and closes that one", async () => {
    // The other half: reuse is not a new default. With no open handle the route opens,
    // tests and closes its own, exactly as it does for every client-server engine.
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/other.libredb" },
    });

    await POST(req as never);

    expect(mockFindOpenSingleWriterProvider).toHaveBeenCalledTimes(1);
    expect(mockCreateDatabaseProvider).toHaveBeenCalledTimes(1);
    expect(mockProvider.connect).toHaveBeenCalledTimes(1);
    expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
  });

  // Since the non-admin DuckDB file-access change, a DuckDB handle is borrowed only under the
  // caller's own posture, so a file can be open under the OTHER posture with nothing to borrow. A
  // second read-write handle there checkpoints its own view over the file when it closes; the test
  // handle opens read-only. A LibreDB connection stands in: its record keeps one handle per file, which is all the
  // route reads.

  test("opens its own handle read-only when a handle of the other posture holds the file", async () => {
    mockIsSingleWriterFileOpen.mockImplementation(() => true);

    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/held.libredb" },
    });

    const data = await parseResponseJSON<{ success: boolean }>(await POST(req as never));

    expect(data.success).toBe(true);
    expect(mockCreateDatabaseProvider).toHaveBeenCalledTimes(1);
    expect(mockCreateDatabaseProvider.mock.calls[0]).toEqual([
      expect.objectContaining({ type: "libredb", database: "/data/held.libredb" }),
      {},
      { readOnly: true },
      10000,
    ]);
    // Still this route's own handle, so it is still closed.
    expect(mockProvider.disconnect).toHaveBeenCalledTimes(1);
  });

  test("opens its own handle under the caller's posture when nothing holds the file", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: { ...validConnection, type: "libredb", database: "/data/free.libredb" },
    });

    await POST(req as never);

    // The admin session of this file, on an inline connection: the requester decides.
    expect(mockCreateDatabaseProvider.mock.calls[0]?.[2]).toEqual({ allowExternalFileAccess: true });
    expect(mockFindOpenSingleWriterProvider.mock.calls[0]).toEqual([
      expect.objectContaining({ database: "/data/free.libredb" }),
      true,
    ]);
  });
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
