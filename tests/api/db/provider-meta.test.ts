import { describe, test, expect, mock, beforeEach, spyOn } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import {
  QueryError,
  TimeoutError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { declaredSessionModel, servedEngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { randomUUID } from "node:crypto";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  admittedFor,
  admittedManifest,
  plantedPresentation,
  presenting,
  withBilledCompute,
  withCatalog,
} from "../../helpers/package-catalog";
import {
  PLANTED_CAPABILITY_ENGINES,
  plantedCapabilitiesCatalog,
  plantedRecord,
} from "../../helpers/package-engine-capabilities";

const { createDatabaseProvider, readProviderDeclarations: realReadProviderDeclarations } = await import(
  "@/lib/db/factory"
);

// ─── Mock declarations ──────────────────────────────────────────────────────
// The route reads a provider's declarations through readProviderDeclarations, which hands back data: the mock's
// answer is what the real one reads off `provider`, with supportsQueryCancel off the provider's surface.
const mockProvider = createMockProvider();
const declarationsOf = (provider: ReturnType<typeof createMockProvider>) => ({
  capabilities: provider.getCapabilities(),
  labels: provider.getLabels(),
  supportsQueryCancel: typeof (provider as { cancelQuery?: unknown }).cancelQuery === "function",
});
const mockReadProviderDeclarations = mock(async () => declarationsOf(mockProvider));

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

// ─── Mock @/lib/db BEFORE importing the route ───────────────────────────────
mock.module("@/lib/db", () => ({
  getOrCreateProvider: mock(),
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
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
  BaseDatabaseProvider: class {},
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/provider-meta/route");

// ─── Fixtures ───────────────────────────────────────────────────────────────
// The declarations read is a legacy engine's, stood in for, so the connection is LibreDB's, a legacy engine left since
// PostgreSQL moved into its provider package (#3177).
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "libredb",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("POST /api/db/provider-meta", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockReadProviderDeclarations.mockClear();
    mockReadProviderDeclarations.mockImplementation(async () => declarationsOf(mockProvider));
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  // The four cases here read a legacy provider's declarations (`readProviderDeclarations`), which no engine has since
  // LibreDB, the last legacy engine, moved into its provider package (#3182): a package engine's body is composed from its
  // record with nothing built, held by the package engine cases below ("a package engine's body carries capabilities
  // composed from its record, ...", "a package engine's declared labels are answered, ..."); the masking exemption a record
  // holds is held by tests/unit/db/record-capabilities.test.ts. The declarations read goes with the legacy machinery in
  // M18a (backlog PP398).

  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("returns 400 when body is an empty object", async () => {
    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: {},
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("Empty");
  });

  // The tunnelled record's case left with PostgreSQL's legacy provider (#3177): no legacy engine left takes a tunnel.

  test("a package engine's body carries capabilities composed from its record, not offered where its declaration states nothing", async () => {
    const catalog = plantedCapabilitiesCatalog();
    const bodies = await withCatalog(catalog, async () => {
      const answered: [string, number, unknown][] = [];
      for (const id of Object.values(PLANTED_CAPABILITY_ENGINES)) {
        clearRateLimitState();
        const connection = { id: `conn-${id}`, name: "Acme", type: id, host: "acme.local", password: randomUUID() };
        const res = await POST(
          createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection } }) as never,
        );
        answered.push([id, res.status, await parseResponseJSON(res)]);
      }
      return answered;
    });
    for (const [id, status, body] of bodies) {
      const engine = plantedRecord(catalog, id);
      const model = declaredSessionModel(engine);
      expect([id, status, body]).toStrictEqual([
        id,
        200,
        {
          engine: { id, displayName: engine.displayName },
          objectModel: model,
          capabilities: JSON.parse(JSON.stringify(recordCapabilities(engine, model, servedPackage(engine).session))),
          runControls: "declared",
        },
      ]);
    }
    // Where the declaration states nothing, nothing is offered: no explain, no cancel, no transaction, no object tree, no
    // maintenance, no model.
    const plain = bodies.find(([id]) => id === PLANTED_CAPABILITY_ENGINES.plain)?.[2];
    expect(plain).toStrictEqual({
      engine: { id: PLANTED_CAPABILITY_ENGINES.plain, displayName: expect.any(String) },
      objectModel: null,
      runControls: "declared",
      capabilities: {
        queryLanguage: "sql",
        supportsExplain: false,
        supportsExternalQueryLimiting: false,
        supportsMaintenance: false,
        maintenanceOperations: [],
        supportsConnectionString: false,
        defaultPort: null,
        schemaRefreshPattern: "(?!)",
        supportsColumnProfiling: false,
        supportsSqlFormat: false,
        supportsQueryCancel: false,
        supportsTransactions: false,
        supportsObjectTree: false,
      },
    });
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
  });

  test("a package engine's connection with no id answers the declared calls", async () => {
    const catalog = plantedCapabilitiesCatalog();
    const id = PLANTED_CAPABILITY_ENGINES.cancel;
    const answered = await withCatalog(catalog, async () => {
      const connection = { name: "Acme", type: id, host: "acme.local", password: randomUUID() };
      const res = await POST(
        createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection } }) as never,
      );
      return [res.status, await parseResponseJSON(res)] as const;
    });
    const engine = plantedRecord(catalog, id);
    const model = declaredSessionModel(engine);
    expect(answered).toStrictEqual([
      200,
      {
        engine: { id, displayName: engine.displayName },
        objectModel: model,
        capabilities: JSON.parse(JSON.stringify(recordCapabilities(engine, model, servedPackage(engine).session))),
        runControls: "declared",
      },
    ]);
  });

  test("a package engine's connection that resumes billed compute is answered resumesBilledCompute, and one that does not states no such member", async () => {
    const id = "acmemetabilled";
    const catalog = composeServerCatalog(
      [admittedFor("acme-meta-billed", admittedManifest(id, withBilledCompute()))],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const answered = await withCatalog(catalog, async () => {
      const bodies: [string, number, Record<string, unknown>][] = [];
      for (const host of ["tenant.gw.acme-cloud.example", "db.internal"]) {
        clearRateLimitState();
        const connection = { id: `conn-${host}`, name: "Acme", type: id, host, port: 443, password: randomUUID() };
        const res = await POST(
          createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection } }) as never,
        );
        bodies.push([host, res.status, (await parseResponseJSON(res)) as Record<string, unknown>]);
      }
      return bodies;
    });
    const engine = plantedRecord(catalog, id);
    const declared = JSON.parse(
      JSON.stringify(recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session)),
    );
    const [billed, plain] = answered;
    expect([billed[0], billed[1], billed[2].capabilities]).toStrictEqual([
      "tenant.gw.acme-cloud.example",
      200,
      { ...declared, resumesBilledCompute: true },
    ]);
    expect([plain[0], plain[1], plain[2].capabilities]).toStrictEqual(["db.internal", 200, declared]);
    expect(Object.hasOwn(plain[2].capabilities as object, "resumesBilledCompute")).toBe(false);
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
  });

  test("a package engine's declared labels are answered, and none where it declares none", async () => {
    const presentation = plantedPresentation();
    const catalog = composeServerCatalog(
      [
        admittedFor("acme-meta-labelled", admittedManifest("acmemetalabelled", presenting(presentation))),
        admittedFor(
          "acme-meta-colour",
          admittedManifest("acmemetacolour", (engine) => (engine.presentation = { color: "hue-teal" })),
        ),
        admittedFor("acme-meta-bare", admittedManifest("acmemetabare")),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const bodies = await withCatalog(catalog, async () => {
      const answered = new Map<string, Record<string, unknown>>();
      for (const id of ["acmemetalabelled", "acmemetacolour", "acmemetabare"]) {
        clearRateLimitState();
        const connection = { id: `conn-${id}`, name: "Acme", type: id, host: "acme.local", password: randomUUID() };
        const res = await POST(
          createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection } }) as never,
        );
        expect([id, res.status]).toEqual([id, 200]);
        answered.set(id, (await parseResponseJSON(res)) as Record<string, unknown>);
      }
      return answered;
    });

    const labelled = bodies.get("acmemetalabelled");
    expect(labelled?.labels).toStrictEqual(presentation.labels);
    expect(Object.keys(labelled ?? {}).sort()).toEqual([
      "capabilities",
      "engine",
      "labels",
      "objectModel",
      "runControls",
    ]);
    // A presentation that states no labels, and none at all, answer today's body: no labels key.
    for (const id of ["acmemetacolour", "acmemetabare"]) {
      expect([id, Object.keys(bodies.get(id) ?? {}).sort()]).toEqual([
        id,
        ["capabilities", "engine", "objectModel", "runControls"],
      ]);
    }
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
  });

  test("returns 400 when body is empty", async () => {
    const req = new Request("http://localhost:3000/api/db/provider-meta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "",
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("Empty");
  });

  test("returns 400 when connection has no type", async () => {
    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: { id: "test-1", name: "No Type" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    // The resolve's refusal of a connection that names no type, before anything is read.
    expect(res.status).toBe(400);
    expect([data.code, data.error]).toEqual([
      "PROVIDER_UNKNOWN",
      "This connection names no type, so no provider in this LibreDB Studio can open it.",
    ]);
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
  });

  // The three failures of a legacy provider's declarations read ("returns 503 for ConnectionError", "returns 500 for
  // DatabaseError", "returns 500 for generic error") left with LibreDB's move into its provider package (#3182): a package
  // engine's metadata reads its record and opens nothing, so nothing fails there (backlog PP398).
});
