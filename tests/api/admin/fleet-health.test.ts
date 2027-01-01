import { describe, test, expect, mock, beforeEach, afterEach, beforeAll, afterAll, spyOn } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { MockProviderSlot, packageEntryOf } from "../../helpers/mock-provider-session";
import { servingCommittedPackageOver, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { ConnectionError } from "@/lib/db/errors";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import type { DatabaseOverview, DatabaseProvider, HealthInfo } from "@/lib/db/types";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { HealthRecord, PanelRecord } from "@/lib/provider-host/core/monitoring";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { randomUUID } from "node:crypto";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  admittedFor,
  admittedManifest,
  leavingOut,
  withBilledCompute,
  withEngineRecord,
} from "../../helpers/package-catalog";

// ─── Mock provider ──────────────────────────────────────────────────────────
const mockProvider = createMockProvider();
const mockGetOrCreateProvider = mock(async () => mockProvider);
/**
 * The metadata session each row's health and overview are read on, answered by default with the same `mockProvider`, so
 * a title written against the provider the route opens passes unchanged. The route opens it through
 * `getOrCreateMetadataSession`, whose stand-in in the factory's mock below answers the entry a legacy record's open
 * answers for the provider this stand-in answers with the same arguments; the editor's stand-in in the barrel's mock is
 * never called.
 */
const mockGetOrCreateMetadataProvider = mock<(...args: unknown[]) => Promise<DatabaseProvider>>(
  async () => mockProvider,
);
/**
 * The factory's lookup of a connection's open metadata session, which an auto-refresh reads instead of opening one
 * (#3534): none by default, so an auto-refresh row finds no open session.
 */
const mockFindCachedMetadataEntry = mock<(...args: unknown[]) => Promise<unknown>>(async () => null);
// The real factory is evaluated before its mock below replaces it: a module the route loads imports members of it the
// mock does not list, and they bind to the real module's.
await import("@/lib/db/factory");
const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => ({
  role: "admin",
  username: "admin",
}));

// ─── Mock @/lib/auth BEFORE importing the route ─────────────────────────────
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

// LibreDB, the connection type the cases here name, is served by its committed provider package (#3182), its
// implementation the provider double's (`MockProviderSlot` in tests/helpers/mock-provider-session.ts): the record, its
// panels and its grants are the package's own, and each session the double the route's open is handed. The cases ran
// the double through the legacy bridge before LibreDB, the last legacy engine, moved into its provider package; the
// bridge goes with the legacy machinery in M18a (backlog PP398).
const slot = new MockProviderSlot(createMockProvider());
const fileCatalogValue = await servingCommittedPackageOver("provider-libredb", slot.impl as never);
beforeAll(() => installServerCatalog(fileCatalogValue));
afterAll(forgetServerCatalog);

/** The file's catalog with LibreDB's record withdrawing the overview panel, as a session that cannot read it. */
function overviewlessCatalog() {
  return withEngineRecord(fileCatalogValue, "libredb", (engine) => {
    const served = engine.source.package;
    if (served === null) throw new Error("LibreDB's record is served by no package");
    const panels = { ...served.session.panels, overview: "not-offered" as const };
    return { ...engine, source: { ...engine.source, package: { ...served, session: { ...served.session, panels } } } };
  });
}

// ─── Mock @/lib/db/factory BEFORE importing the route ───────────────────────
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  // tests/helpers/mock-provider-session.ts opens each session through the factory's one open function.
  openEngineOnce: realFactory.openEngineOnce,
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route reads no cached entry.
  findCachedEditorEntry: mock(() => null),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route opens no editor session.
  getOrCreateEditorSession: mock(async () => {
    throw new Error("getOrCreateEditorSession is not read by this route");
  }),
  findCachedMetadataEntry: (connection: unknown, engine: unknown, execution: unknown) =>
    mockFindCachedMetadataEntry(connection, engine, execution),
  getOrCreateMetadataSession: async (connection: unknown, engine: unknown, execution: unknown) =>
    packageEntryOf(
      slot,
      (await mockGetOrCreateMetadataProvider(connection, {}, execution)) as DatabaseProvider,
      connection as never,
      engine as never,
    ),
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/admin/fleet-health/route");

// The route reads health and the overview through the process's host core (src/lib/provider-host/instance.ts), so
// this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * A mock provider of `type` without the overview panel's member: a session whose provider cannot read a panel its
 * engine's row offers does not offer that panel, so the overview is never asked of it.
 */
function withoutOverview(type: DatabaseProvider["type"]): ReturnType<typeof createMockProvider> {
  const provider = createMockProvider({ type });
  Reflect.deleteProperty(provider, "getOverview");
  return provider;
}

// ─── Fixtures ───────────────────────────────────────────────────────────────
const connections = [
  {
    id: "conn-1",
    name: "Production DB",
    type: "libredb",
    host: "prod.example.com",
    port: 5432,
    database: "prod",
    createdAt: new Date(),
  },
  {
    id: "conn-2",
    name: "Staging DB",
    type: "libredb",
    host: "staging.example.com",
    port: 1521,
    database: "staging",
    createdAt: new Date(),
  },
];

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("control 0.7, 3.43: POST /api/admin/fleet-health", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockClear();
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateMetadataProvider.mockClear();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
    (mockProvider.getHealth as ReturnType<typeof mock>).mockClear();
  });

  test("returns health results for all connections as admin", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{
      results: { connectionId: string; connectionName: string; status: string; latencyMs: number }[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.results).toBeArray();
    expect(data.results.length).toBe(2);
    expect(data.results[0].connectionId).toBe("conn-1");
    expect(data.results[0].connectionName).toBe("Production DB");
    expect(data.results[0].status).toBe("healthy");
    expect(data.results[0].latencyMs).toBeDefined();
  });

  // Issue #540: the fleet total used to re-parse `databaseSize`'s display string, which had no
  // "tb" branch and counted a 1 TB database as 1 byte. The route now projects the provider's own
  // byte figure from getOverview() instead, so the dashboard never has to parse a string at all.
  test("carries the provider's byte figure from getOverview alongside the display string", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{
      results: { connectionId: string; databaseSize?: string; databaseSizeBytes?: number }[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.results[0].databaseSize).toBe("256 MB");
    expect(data.results[0].databaseSizeBytes).toBe(268435456);
  });

  test("omits databaseSizeBytes, not a fabricated 0, when the provider publishes no byte figure", async () => {
    const noByteProvider = createMockProvider({
      overview: {
        version: "Cassandra 4.1",
        uptime: "10 days",
        maxConnections: 100,
        databaseSize: "1 MiB",
        tableCount: 5,
        indexCount: 2,
      },
    });
    mockGetOrCreateMetadataProvider.mockImplementation(async () => noByteProvider);

    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections: [connections[0]] },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ results: { databaseSizeBytes?: number }[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results[0].databaseSizeBytes).toBeUndefined();
  });

  test("a getOverview failure omits the byte figure without turning a healthy connection into an error", async () => {
    const throwingProvider = createMockProvider();
    (throwingProvider.getOverview as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("overview query timed out");
    });
    mockGetOrCreateMetadataProvider.mockImplementation(async () => throwingProvider);

    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections: [connections[0]] },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ results: { status: string; databaseSizeBytes?: number }[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results[0].status).toBe("healthy");
    expect(data.results[0].databaseSizeBytes).toBeUndefined();
  });

  test("a session that does not offer the overview panel is never asked for it, and its row carries no byte figure", async () => {
    const provider = withoutOverview("libredb");
    mockGetOrCreateMetadataProvider.mockImplementation(async () => provider);
    const panelCall = spyOn(hostCore(), "panelCall");

    try {
      const req = createMockRequest("/api/admin/fleet-health", {
        method: "POST",
        body: { connections: [connections[0]] },
      });
      // A session's panels are its record's: LibreDB's record crafted to withdraw the overview.
      const res = await withCatalogInPlaceOf(
        () => fileCatalogValue,
        overviewlessCatalog(),
        () => POST(req),
      );
      const data = await parseResponseJSON<{ results: { status: string; databaseSizeBytes?: number }[] }>(res);

      expect(res.status).toBe(200);
      expect(data.results[0].status).toBe("healthy");
      expect(provider.getHealth).toHaveBeenCalledTimes(1);
      expect(panelCall).not.toHaveBeenCalled();
      expect("databaseSizeBytes" in data.results[0]).toBe(false);
    } finally {
      panelCall.mockRestore();
    }
  });

  test("returns 403 for non-admin user", async () => {
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });

    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(403);
    expect(data.error).toContain("Unauthorized");
  });

  // Guarded by guardRoute now: an unauthenticated caller is rejected at the session check,
  // before the route's own admin-role check ever runs, so this is 401 ("not authenticated"),
  // distinct from "returns 403 for non-admin user" above ("authenticated but forbidden").
  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("returns 400 when connections is missing", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: {},
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("connections");
  });

  test("connection error results in error status for that item", async () => {
    let callCount = 0;
    mockGetOrCreateMetadataProvider.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error("Connection refused");
      }
      return mockProvider;
    });

    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{
      results: { connectionId: string; status: string; error?: string }[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.results.length).toBe(2);
    const errorItem = data.results.find((r) => r.status === "error");
    expect(errorItem).toBeDefined();
    expect(errorItem!.error).toContain("Connection refused");
  });

  test("an item whose check fails with an error holding its connection's credential answers the withheld sentence, and the other items are unchanged", async () => {
    const password = crypto.randomUUID();
    const failing = (error: Error) => {
      const provider = createMockProvider();
      (provider.getHealth as ReturnType<typeof mock>).mockRejectedValue(error);
      return provider;
    };
    const providers: Record<string, ReturnType<typeof createMockProvider>> = {
      "conn-1": failing(new ConnectionError(`could not connect as ${password}`, "postgres")),
      "conn-2": mockProvider,
      "conn-3": failing(new ConnectionError("could not connect", "postgres")),
    };
    mockGetOrCreateMetadataProvider.mockImplementation(
      (async (resolved: { id: string }) => providers[resolved.id]) as never,
    );
    const items = [
      { ...connections[0], password },
      connections[1],
      { ...connections[0], id: "conn-3", name: "Reporting DB", password: password },
    ];

    const res = await POST(
      createMockRequest("/api/admin/fleet-health", { method: "POST", body: { connections: items } }),
    );
    const data = await parseResponseJSON<{ results: { connectionId: string; status: string; error?: string }[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results.map(({ connectionId, status, error }) => ({ connectionId, status, error }))).toEqual([
      { connectionId: "conn-1", status: "error", error: withheldErrorMessage("ConnectionError") },
      { connectionId: "conn-2", status: "healthy", error: undefined },
      { connectionId: "conn-3", status: "error", error: "could not connect" },
    ]);
    expect(JSON.stringify(data)).not.toContain(password);
  });

  test("an item whose check throws a value that is not an Error answers Connection failed", async () => {
    mockGetOrCreateMetadataProvider.mockImplementation((async (resolved: { id: string }) => {
      if (resolved.id !== "conn-1") return mockProvider;
      const provider = createMockProvider();
      (provider.getHealth as ReturnType<typeof mock>).mockRejectedValue("socket closed");
      return provider;
    }) as never);

    const res = await POST(createMockRequest("/api/admin/fleet-health", { method: "POST", body: { connections } }));
    const data = await parseResponseJSON<{ results: { connectionId: string; status: string; error?: string }[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results[0]).toMatchObject({ connectionId: "conn-1", status: "error", error: "Connection failed" });
    expect(data.results[1]).toMatchObject({ connectionId: "conn-2", status: "healthy" });
  });

  test("invalid JSON body returns 500", async () => {
    const req = new Request("http://localhost:3000/api/admin/fleet-health", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-valid-json{{{",
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(500);
    expect(data.code).toBe("INTERNAL_ERROR");
  });

  // ALLOW_CUSTOM_CONNECTIONS off: a connection the caller supplied is refused by resolveServedConnection
  // before the factory is reached, and the refusal is reported as that item's error.
  test("reports a connection of the caller's own as refused, and builds nothing, while custom connections are off", async () => {
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
    try {
      const req = createMockRequest("/api/admin/fleet-health", {
        method: "POST",
        body: { connections: [connections[0]] },
      });

      const res = await POST(req);
      const data = await parseResponseJSON<{
        results: { connectionId: string; status: string; error?: string }[];
      }>(res);

      expect(res.status).toBe(200);
      expect(data.results).toEqual([
        expect.objectContaining({
          connectionId: "conn-1",
          status: "error",
          error: "Custom connections are disabled on this server",
        }),
      ]);
      expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
    } finally {
      delete process.env.ALLOW_CUSTOM_CONNECTIONS;
    }
  });

  test("empty connections array returns empty results", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections: [] },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{
      results: unknown[];
    }>(res);

    expect(res.status).toBe(200);
    expect(data.results).toBeArray();
    expect(data.results.length).toBe(0);
  });
});

// ─── Billed compute ─────────────────────────────────────────────────────────
// A connection whose provider declares `resumesBilledCompute` (a Databend Cloud warehouse) wakes
// on any statement and is charged until it suspends again, so a fleet check every 60 s would keep
// it awake for as long as the dashboard is open. The route reads the declaration off an unconnected
// provider and answers that row `not-checked`, building no cached provider and sending nothing.
describe("POST /api/admin/fleet-health auto-refresh (#3534)", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateMetadataProvider.mockClear();
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
    mockFindCachedMetadataEntry.mockReset();
    mockFindCachedMetadataEntry.mockImplementation(async () => null);
    (mockProvider.getHealth as ReturnType<typeof mock>).mockClear();
  });

  async function post(body: Record<string, unknown>) {
    const res = await POST(createMockRequest("/api/admin/fleet-health", { method: "POST", body }));
    return { res, data: await parseResponseJSON<{ results: Record<string, unknown>[]; error?: string }>(res) };
  }

  test("an auto-refresh row whose connection has no open session answers not-checked, no open session, and opens none", async () => {
    const { res, data } = await post({ connections: [connections[0]], mode: "open-only" });

    expect(res.status).toBe(200);
    expect(data.results).toEqual([
      {
        connectionId: "conn-1",
        connectionName: "Production DB",
        type: "libredb",
        status: "not-checked",
        reason: "no-open-session",
        latencyMs: 0,
      },
    ]);
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
    expect(mockProvider.getHealth).not.toHaveBeenCalled();
  });

  test("an auto-refresh row whose connection has an open session reads its health there and leaves its idle clock where it was", async () => {
    let entry: { lastUsed: number; running: number } | undefined;
    mockFindCachedMetadataEntry.mockImplementation(async (connection, engine) => {
      const found = await packageEntryOf(slot, mockProvider, connection as never, engine as never);
      found.lastUsed = 12_345;
      entry = found;
      return found;
    });

    const { res, data } = await post({ connections: [connections[0]], mode: "open-only" });

    expect(res.status).toBe(200);
    expect(data.results[0]).toMatchObject({ connectionId: "conn-1", status: "healthy" });
    expect(mockProvider.getHealth).toHaveBeenCalled();
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
    expect(entry).toMatchObject({ lastUsed: 12_345, running: 0 });
  });

  test("a request that names no mode opens what is not open, as the first load and Refresh do", async () => {
    const { res, data } = await post({ connections: [connections[0]] });

    expect(res.status).toBe(200);
    expect(data.results[0]).toMatchObject({ status: "healthy" });
    expect(mockGetOrCreateMetadataProvider).toHaveBeenCalledTimes(1);
    expect(mockFindCachedMetadataEntry).not.toHaveBeenCalled();
  });

  test("a mode other than open or open-only answers 400 and opens nothing", async () => {
    const { res, data } = await post({ connections: [connections[0]], mode: "lazy" });

    expect(res.status).toBe(400);
    expect(data.error).toBe('mode must be "open" or "open-only"');
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/fleet-health billed compute", () => {
  const billed = {
    id: "conn-billed",
    name: "Cloud Warehouse",
    type: "libredb",
    host: "warehouse.example.com",
    port: 443,
    database: "default",
    environment: "production",
    createdAt: new Date(),
  };

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateMetadataProvider.mockClear();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
  });

  // "a resumesBilledCompute connection is answered not-checked, with no cached provider and no statement" read a legacy
  // provider's declarations, which no engine has since LibreDB moved into its provider package (#3182); the case below
  // holds the same claim on a package engine's grant, and the legacy declarations read goes with the legacy machinery in
  // M18a (backlog PP398).

  test("a package engine's connection that resumes billed compute is answered not-checked before any open, and one that does not is checked", async () => {
    const id = "acmefleetbilled";
    const catalog = composeServerCatalog(
      // Its sessions are the provider double's (the file's slot), so the checked row reads the double's health.
      [admittedFor("acme-fleet-billed", admittedManifest(id, withBilledCompute()), { impl: slot.impl })],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const item = (connectionId: string, host: string) => ({
      id: connectionId,
      name: "Acme",
      type: id,
      host,
      port: 443,
      password: randomUUID(),
      environment: "production",
    });
    const answered = await withCatalogInPlaceOf(
      () => fileCatalogValue,
      catalog,
      async () => {
        const res = await POST(
          createMockRequest("/api/admin/fleet-health", {
            method: "POST",
            body: {
              connections: [item("conn-cloud", "tenant.gw.acme-cloud.example"), item("conn-own", "db.internal")],
            },
          }),
        );
        return [res.status, await parseResponseJSON<{ results: Record<string, unknown>[] }>(res)] as const;
      },
    );

    const [status, data] = answered;
    expect(status).toBe(200);
    expect(data.results[0]).toEqual({
      connectionId: "conn-cloud",
      connectionName: "Acme",
      type: id,
      environment: "production",
      status: "not-checked",
      latencyMs: 0,
    });
    // The other row went on to its metadata session's open, the only open the request asked for.
    expect(data.results[1]).toMatchObject({ connectionId: "conn-own", status: "healthy" });
    expect(mockGetOrCreateMetadataProvider.mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual([
      "conn-own",
    ]);
  });

  test("a connection of an engine that is on the server and not in use is answered not-checked, not in use, and nothing is opened", async () => {
    const answered = await withCatalogInPlaceOf(
      () => fileCatalogValue,
      leavingOut(fileCatalogValue, "libredb"),
      async () => {
        const body = { connections: [{ ...connections[0], environment: "production" }] };
        const res = await POST(createMockRequest("/api/admin/fleet-health", { method: "POST", body }));
        return [res.status, await parseResponseJSON<{ results: Record<string, unknown>[] }>(res)] as const;
      },
    );

    // An engine somebody left out of use is no fault of the fleet, so the row carries no error.
    expect(answered).toEqual([
      200,
      {
        results: [
          {
            connectionId: "conn-1",
            connectionName: "Production DB",
            type: "libredb",
            environment: "production",
            status: "not-checked",
            reason: "not-in-use",
            latencyMs: 0,
          },
        ],
      },
    ]);
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
  });

  // The tunnelled connection's case left with PostgreSQL's legacy provider (#3177): no legacy engine left takes a tunnel,
  // and LibreDB, the stand-in here, refuses one.

  test("other connections are checked as before", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ results: { status: string }[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results.map((r) => r.status)).toEqual(["healthy", "healthy"]);
    // A package engine's billed compute is its grant's, read with no open: the legacy provider declarations read twice
    // before LibreDB's move into its provider package (#3182) goes with the legacy machinery (backlog PP398).
    expect(mockGetOrCreateMetadataProvider).toHaveBeenCalledTimes(2);
  });
});

// ─── Fan-out width ──────────────────────────────────────────────────────────
// Threat: guardRoute bounds how OFTEN this route may be called, never how WIDE one call fans out.
// Before the cap, a single admin-authenticated POST naming an arbitrarily long connections array
// opened that many provider connections concurrently and the rate limiter saw one request.
describe("POST /api/admin/fleet-health fan-out cap", () => {
  function fleet(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      id: `conn-${i}`,
      name: `DB ${i}`,
      type: "libredb",
      host: "localhost",
      port: 5432,
      database: "db",
      createdAt: new Date(),
    }));
  }

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateMetadataProvider.mockClear();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
  });

  test("returns 400 above the cap, names the bound, and opens nothing", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections: fleet(101) },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("100");
    expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
  });

  test("accepts exactly the cap", async () => {
    const req = createMockRequest("/api/admin/fleet-health", {
      method: "POST",
      body: { connections: fleet(100) },
    });

    const res = await POST(req);
    const data = await parseResponseJSON<{ results: unknown[] }>(res);

    expect(res.status).toBe(200);
    expect(data.results.length).toBe(100);
  });
});

// The role denial's audit line is asserted in tests/security/route-auth.test.ts, not here.

/**
 * What fleet health answers today, at the provider's own `getHealth` and `getOverview`, which the host core keeps when
 * the route reads them through the health call and monitoring.panel. `Date.now` reads a clock the test owns, which only
 * the health read advances, so a row's latency is the advance and no timer is awaited.
 */
describe("what fleet health answers today, which the host core keeps", () => {
  type Mocked = ReturnType<typeof mock>;
  let clock = 1_700_000_000_000;
  let now: ReturnType<typeof spyOn>;

  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    now = spyOn(Date, "now").mockImplementation(() => clock);
  });

  afterEach(() => {
    now.mockRestore();
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
  });

  const health: HealthInfo = {
    activeConnections: 7,
    databaseSize: "8 MB",
    cacheHitRatio: "99%",
    slowQueries: [],
    activeSessions: [],
  };

  /** A provider whose health read advances the test's clock by `advance` ms, then answers `answer`. */
  function timedProvider(advance: number, answer: () => Promise<HealthInfo>) {
    const provider = createMockProvider();
    (provider.getHealth as Mocked).mockImplementation(async () => {
      clock += advance;
      return answer();
    });
    mockGetOrCreateMetadataProvider.mockImplementation(async () => provider);
    return provider;
  }

  async function rowOf(): Promise<Record<string, unknown>> {
    const res = await POST(
      createMockRequest("/api/admin/fleet-health", { method: "POST", body: { connections: [connections[0]] } }),
    );
    expect(res.status).toBe(200);
    const data = await parseResponseJSON<{ results: Record<string, unknown>[] }>(res);
    expect(data.results).toHaveLength(1);
    return data.results[0] as Record<string, unknown>;
  }

  test("a row is healthy up to 5,000 ms of health latency and degraded past it", async () => {
    timedProvider(5000, async () => health);
    const atBound = await rowOf();
    timedProvider(5001, async () => health);
    const past = await rowOf();

    expect([atBound.status, atBound.latencyMs]).toEqual(["healthy", 5000]);
    expect([past.status, past.latencyMs]).toEqual(["degraded", 5001]);
  });

  test("a row carries the health read's connection count and size, and the overview's byte figure where the engine offers the overview", async () => {
    const databaseSize = crypto.randomUUID();
    const overview: DatabaseOverview = {
      version: crypto.randomUUID(),
      uptime: "3 days",
      maxConnections: 100,
      databaseSize,
      databaseSizeBytes: 8_388_608,
      tableCount: 2,
      indexCount: 1,
    };
    const provider = timedProvider(12, async () => ({ ...health, databaseSize }));
    (provider.getOverview as Mocked).mockImplementation(async () => overview);

    const row = await rowOf();

    expect((provider.getHealth as Mocked).mock.calls).toEqual([[]]);
    expect((provider.getOverview as Mocked).mock.calls).toEqual([[]]);
    expect(row).toEqual({
      connectionId: "conn-1",
      connectionName: "Production DB",
      type: "libredb",
      status: "healthy",
      latencyMs: 12,
      activeConnections: 7,
      databaseSize,
      databaseSizeBytes: 8_388_608,
    });
  });

  test("a row whose health read fails answers error with the error's sentence and the time it took", async () => {
    const sentence = `connection to ${crypto.randomUUID()} refused`;
    const provider = timedProvider(1234, async () => {
      throw new ConnectionError(sentence, "postgres", "localhost", 5432);
    });

    const row = await rowOf();

    expect(row).toEqual({
      connectionId: "conn-1",
      connectionName: "Production DB",
      type: "libredb",
      status: "error",
      latencyMs: 1234,
      error: sentence,
    });
    expect(provider.getOverview).not.toHaveBeenCalled();
  });
});

/**
 * Fleet health on the host core: each row's health read and overview read are host core calls, each under its own
 * deadline and the request's signal. A core of the test's own answers a stop where the real one would only at a real
 * deadline; `Date.now` reads a clock the test owns, so no timer is awaited.
 */
describe("fleet health on the host core", () => {
  type Mocked = ReturnType<typeof mock>;
  let clock = 1_700_000_000_000;
  let now: ReturnType<typeof spyOn>;

  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    now = spyOn(Date, "now").mockImplementation(() => clock);
  });

  afterEach(() => {
    now.mockRestore();
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
  });

  /** Runs `body` with the core `make` builds from the real one installed, then puts the real one back. */
  async function withCore<T>(make: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
    const real = hostCore();
    forgetHostCore();
    installHostCore(make(real), "test");
    try {
      return await body();
    } finally {
      forgetHostCore();
      installHostCore(real, "test");
    }
  }

  /**
   * The rows fleet health answers for `items`, each served by a mock provider of its own type, the request's signal
   * `signal`; a connection whose id is in `overviewless` is served by a provider without the overview panel's member.
   * The providers are keyed by connection id: both rows are LibreDB's, the one legacy engine left (#3177).
   */
  async function rowsOf(
    items: readonly { readonly id: string; readonly type: string }[],
    signal?: AbortSignal,
    overviewless: ReadonlySet<string> = new Set(),
  ): Promise<{ rows: Record<string, unknown>[]; providers: Map<string, ReturnType<typeof createMockProvider>> }> {
    const providers = new Map<string, ReturnType<typeof createMockProvider>>();
    mockGetOrCreateMetadataProvider.mockImplementation((async (connection: { id: string; type: string }) => {
      const provider = overviewless.has(connection.id)
        ? withoutOverview(connection.type as never)
        : createMockProvider({ type: connection.type as never });
      providers.set(connection.id, provider);
      return provider;
    }) as never);
    const res = await POST(
      new Request("http://localhost:3000/api/admin/fleet-health", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connections: items }),
        ...(signal === undefined ? {} : { signal }),
      }) as never,
    );
    expect(res.status).toBe(200);
    const data = await parseResponseJSON<{ results: Record<string, unknown>[] }>(res);
    return { rows: data.results, providers };
  }

  test("each row's health and overview are read through the host core, the overview only where the engine offers it", async () => {
    const health: unknown[] = [];
    const panels: unknown[] = [];
    const { rows, providers } = await withCore(
      (real) => ({
        ...real,
        healthCall: (session, ctx, ports) => {
          health.push(ctx);
          return real.healthCall(session, ctx, ports);
        },
        panelCall: (session, request, ctx, ports) => {
          panels.push(request);
          return real.panelCall(session, request, ctx, ports);
        },
      }),
      () => rowsOf(connections),
    );

    // Both rows are LibreDB's, whose record offers the overview; a record that withdraws it is never asked for it
    // ("a session that does not offer the overview panel is never asked for it ..."). The overviewless row here was a
    // legacy provider without the overview member before LibreDB's move into its provider package (#3182): a session's
    // panels are its record's now.
    expect(health).toHaveLength(2);
    expect(panels).toEqual([{ panel: "overview" }, { panel: "overview" }]);
    expect(rows.map((row) => row.status)).toEqual(["healthy", "healthy"]);
    expect(rows[0]?.databaseSizeBytes).toBe(268435456);
    expect(rows[1]?.databaseSizeBytes).toBe(268435456);
    for (const id of ["conn-1", "conn-2"]) {
      const provider = providers.get(id);
      if (provider === undefined) throw new Error("A provider per row was expected.");
      expect([id, (provider.getOverview as Mocked).mock.calls]).toEqual([id, [[]]]);
      expect([id, (provider.getHealth as Mocked).mock.calls]).toEqual([id, [[]]]);
    }
  });

  test("a row whose health read the host stopped at its deadline answers error with the health read's sentence", async () => {
    const { rows, providers } = await withCore(
      (real) => ({
        ...real,
        healthCall: async (): Promise<HealthRecord> => {
          clock += 70_000;
          return {
            kind: "stopped",
            reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
            settled: Promise.resolve(),
          };
        },
      }),
      () => rowsOf([connections[0] as { id: string; type: string }]),
    );

    expect(rows).toEqual([
      {
        connectionId: "conn-1",
        connectionName: "Production DB",
        type: "libredb",
        status: "error",
        latencyMs: 70_000,
        error:
          "The health read did not answer within the statement timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.",
      },
    ]);
    expect(providers.get("conn-1")?.getOverview).not.toHaveBeenCalled();
  });

  test("a row whose overview read the host stopped stays healthy and carries no byte figure", async () => {
    const { rows } = await withCore(
      (real) => ({
        ...real,
        panelCall: async (): Promise<PanelRecord> => ({
          kind: "stopped",
          reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
          settled: Promise.resolve(),
        }),
      }),
      () => rowsOf([connections[0] as { id: string; type: string }]),
    );

    expect(rows[0]?.status).toBe("healthy");
    expect("databaseSizeBytes" in (rows[0] as object)).toBe(false);
  });

  test("a request already gone answers each row error with the cancelled sentence and reads no health", async () => {
    const caller = new AbortController();
    caller.abort(new DOMException("The request went away.", "AbortError"));

    const { rows, providers } = await rowsOf(connections, caller.signal);

    expect(rows.map((row) => [row.status, row.error])).toEqual([
      ["error", "The query was cancelled."],
      ["error", "The query was cancelled."],
    ]);
    for (const provider of providers.values()) {
      expect(provider.getHealth).not.toHaveBeenCalled();
      expect(provider.getOverview).not.toHaveBeenCalled();
    }
    expect(providers.size).toBe(2);
  });
});

describe("fleet health on the metadata session", () => {
  type Mocked = ReturnType<typeof mock>;

  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async (): Promise<{ role: string; username: string } | null> => ({
      role: "admin",
      username: "admin",
    }));
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateMetadataProvider.mockClear();
  });

  afterEach(() => {
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider);
    mockGetOrCreateMetadataProvider.mockImplementation(async () => mockProvider);
  });

  const check = () => POST(createMockRequest("/api/admin/fleet-health", { method: "POST", body: { connections } }));

  test("each row's health and overview are read on the connection's metadata session, opened under the connection's posture", async () => {
    const metadata = new Map<string, ReturnType<typeof createMockProvider>>();
    mockGetOrCreateMetadataProvider.mockImplementation((async (connection: { id: string }) => {
      const provider = createMockProvider();
      metadata.set(connection.id, provider);
      return provider;
    }) as never);
    const editor = createMockProvider();
    mockGetOrCreateProvider.mockImplementation(async () => editor);

    const res = await check();

    expect(res.status).toBe(200);
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(mockGetOrCreateMetadataProvider).toHaveBeenCalledTimes(2);
    for (const [connection, options, execution] of mockGetOrCreateMetadataProvider.mock.calls) {
      const id = (connection as { id: string }).id;
      expect([id, options]).toEqual([id, {}]);
      // The row's open reads no legacy provider declarations, which held the same posture before LibreDB's move into its
      // provider package (#3182; backlog PP398).
      expect(execution).toEqual({ allowExternalFileAccess: false, confinedAdministrator: true });
      expect(metadata.has(id)).toBe(true);
      const provider = metadata.get(id) as DatabaseProvider;
      expect([id, (provider.getHealth as Mocked).mock.calls.length]).toEqual([id, 1]);
      expect([id, (provider.getOverview as Mocked).mock.calls.length]).toEqual([id, 1]);
    }
    expect([...metadata.keys()].sort()).toEqual(["conn-1", "conn-2"]);
    expect(editor.getHealth).not.toHaveBeenCalled();
    expect(editor.getOverview).not.toHaveBeenCalled();
  });

  test("a row answers while the editor's provider holds every read, without waiting for it", async () => {
    // The editor's provider holds: its health read signals `reached` and settles only when this test rejects it.
    const held = Promise.withResolvers<never>();
    const reached = Promise.withResolvers<"editor held">();
    const editor = createMockProvider();
    (editor.getHealth as Mocked).mockImplementation(() => {
      reached.resolve("editor held");
      return held.promise;
    });
    mockGetOrCreateProvider.mockImplementation(async () => editor);
    const databaseSize = crypto.randomUUID();
    const metadata = createMockProvider({
      health: { activeConnections: 3, databaseSize, cacheHitRatio: "99%", slowQueries: [], activeSessions: [] },
    });
    mockGetOrCreateMetadataProvider.mockImplementation(async () => metadata);

    const answering = check();
    const first = await Promise.race([answering, reached.promise]);
    held.reject(new Error("released by the test"));
    const response = await answering;
    await held.promise.catch(() => undefined);

    expect(first).toBeInstanceOf(Response);
    expect(response.status).toBe(200);
    const { results } = await parseResponseJSON<{ results: Record<string, unknown>[] }>(response);
    expect(results.map((row) => [row.connectionId, row.status, row.activeConnections, row.databaseSize])).toEqual([
      ["conn-1", "healthy", 3, databaseSize],
      ["conn-2", "healthy", 3, databaseSize],
    ]);
    expect(editor.getHealth).not.toHaveBeenCalled();
  });
});
