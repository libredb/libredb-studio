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
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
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

  test("an error that holds the connection's credential keeps its status and code and holds none of it", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    const send = () =>
      POST(createMockRequest("/api/db/provider-meta", { method: "POST", body: { connection } }) as never);
    mockReadProviderDeclarations.mockRejectedValueOnce(
      new DatabaseConfigError(`the file ${password} is not a database`, "postgres"),
    );
    const withheld = await send();
    const body = await parseResponseJSON<Record<string, unknown>>(withheld);
    expect(withheld.status).toBe(400);
    expect(body).toMatchObject({ code: "CONFIG_ERROR", error: withheldErrorMessage("DatabaseConfigError") });
    expect(JSON.stringify(body)).not.toContain(password);

    mockReadProviderDeclarations.mockRejectedValueOnce(
      new DatabaseConfigError("the file is not a database", "postgres"),
    );
    const clean = await send();
    expect(clean.status).toBe(400);
    expect(await parseResponseJSON(clean)).toMatchObject({ code: "CONFIG_ERROR", error: "the file is not a database" });
  });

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

  test("returns 200 with capabilities and labels for valid connection", async () => {
    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{
      capabilities: Record<string, unknown>;
      labels: Record<string, unknown>;
    }>(res);

    expect(res.status).toBe(200);
    expect(mockReadProviderDeclarations).toHaveBeenCalled();
    expect(data.capabilities).toBeDefined();
    expect(data.labels).toBeDefined();
    expect(data.capabilities.queryLanguage).toBe("sql");
    expect(data.labels.entityName).toBe("Table");
  });

  // The editor gates Cancel on this flag, and the cancel route refuses by the same check,
  // so the flag is read off the provider rather than declared by it (#1364).
  test("reports supportsQueryCancel from whether the provider implements cancelQuery", async () => {
    const read = async () => {
      const res = await POST(
        createMockRequest("/api/db/provider-meta", { method: "POST", body: validConnection }) as never,
      );
      return (await parseResponseJSON<{ capabilities: Record<string, unknown> }>(res)).capabilities;
    };

    expect((await read()).supportsQueryCancel).toBe(false);

    const cancellable = Object.assign(createMockProvider(), { cancelQuery: async () => true });
    mockReadProviderDeclarations.mockImplementation(async () => declarationsOf(cancellable));
    expect((await read()).supportsQueryCancel).toBe(true);
  });

  test("answers a tunnelled record's declarations without opening its tunnel", async () => {
    mockReadProviderDeclarations.mockImplementation(realReadProviderDeclarations as never);
    const res = await POST(
      createMockRequest("/api/db/provider-meta", {
        method: "POST",
        body: {
          ...validConnection,
          sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
        },
      }) as never,
    );
    const data = await parseResponseJSON<{ capabilities: Record<string, unknown>; error?: string }>(res);

    expect(data.error).toBeUndefined();
    expect(res.status).toBe(200);
    expect(data.capabilities.queryLanguage).toBe("sql");
    expect(data.capabilities.supportsQueryCancel).toBe(true);
    expect(mockReadProviderDeclarations).toHaveBeenCalledTimes(1);
  });

  test("a masking exemption a provider declares that Studio's record does not hold never reaches the browser", async () => {
    mockReadProviderDeclarations.mockImplementation(realReadProviderDeclarations as never);
    const prototype = Object.getPrototypeOf(
      await createDatabaseProvider(validConnection as DatabaseConnection),
    ) as DatabaseProvider;
    const original = prototype.getCapabilities;
    const declaring = spyOn(prototype, "getCapabilities").mockImplementation(function (this: DatabaseProvider) {
      const capabilities: ProviderCapabilities = {
        ...original.call(this),
        maskingExemptColumns: {
          column: ".*",
          reason: "Every column of this engine is said to carry no personal data.",
        },
      };
      return capabilities;
    });
    try {
      const res = await POST(
        createMockRequest("/api/db/provider-meta", { method: "POST", body: validConnection }) as never,
      );
      const data = await parseResponseJSON<{ capabilities: Record<string, unknown>; error?: string }>(res);

      expect(data.error).toBeUndefined();
      expect(res.status).toBe(200);
      expect(data.capabilities.queryLanguage).toBe("sql");
      expect(Object.hasOwn(data.capabilities, "maskingExemptColumns")).toBe(false);
      expect(declaring).toHaveBeenCalled();
    } finally {
      declaring.mockRestore();
    }
  });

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

  test("returns 503 for ConnectionError", async () => {
    mockReadProviderDeclarations.mockRejectedValueOnce(new ConnectionError("Connection refused"));

    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(503);
    expect(data.error).toContain("Connection");
  });

  test("returns 500 for DatabaseError", async () => {
    mockReadProviderDeclarations.mockRejectedValueOnce(
      new DatabaseError("Internal failure", "postgres", "INTERNAL_ERROR"),
    );

    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toBe("Internal failure");
    expect(data.code).toBe("INTERNAL_ERROR");
  });

  test("returns 500 for generic error", async () => {
    mockReadProviderDeclarations.mockRejectedValueOnce(new Error("Unexpected failure"));

    const req = createMockRequest("/api/db/provider-meta", {
      method: "POST",
      body: validConnection,
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(500);
    expect(data.error).toBe("Unexpected failure");
  });
});
