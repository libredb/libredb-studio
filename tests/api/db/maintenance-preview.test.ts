import { afterAll, beforeAll, describe, test, expect, mock, beforeEach } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { createMockProvider } from "../../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { DatabaseProvider, MaintenanceOperation, MaintenancePreview } from "@/lib/db/types";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { withEngineRecord } from "../../helpers/package-catalog";
import { STAND_IN_TYPE } from "../../helpers/stand-in-vocabulary";
import { publishedPlantedClientCatalog } from "../../helpers/planted-client-catalog";
import { editorEntryOf } from "../../helpers/editor-session-entry";
import {
  QueryError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  TimeoutError,
  AuthenticationError,
  PoolExhaustedError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import { SYNTHETIC_ENTITY_CAPABILITIES, SYNTHETIC_PREVIEW } from "../../fixtures/maintenance-entity-operations";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The route previews through the process's host core (src/lib/provider-host/instance.ts), so this file composes its
// own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The type id of a planted package engine whose declaration offers no maintenance. */
const PLANTED_NONE = "acmemaintnone";

// The routes read an engine's maintenance list off its installed record, before the factory, so this file installs a
// catalog of its own: the published one, with the stand-in and the planted engine above admitted beside it and the
// stand-in's record offering the synthetic declaration's `compact`, `defragment` and `disarm`.
beforeAll(() =>
  installServerCatalog(
    withEngineRecord(publishedPlantedClientCatalog([STAND_IN_TYPE, PLANTED_NONE]).server, STAND_IN_TYPE, (engine) => ({
      ...engine,
      maintenance: Object.freeze(["compact", "defragment", "disarm"] as const),
    })),
  ),
);
afterAll(forgetServerCatalog);

/**
 * `POST /api/db/maintenance/preview` (spec 3.11, E36): an admin-only read beside the maintenance route. It makes the
 * maintenance route's request checks, requires a target because a preview is per object, and calls the provider's
 * `previewMaintenance` and nothing else. The provider is the synthetic declaration of
 * `tests/fixtures/maintenance-entity-operations.ts`; no shipped provider declares a preview.
 */

// ─── Mocks, the maintenance route's own set ─────────────────────────────────
const mockProvider = createMockProvider({ capabilities: SYNTHETIC_ENTITY_CAPABILITIES });
const declaredCapabilities = mockProvider.getCapabilities();
const mockPreviewMaintenance = mock(
  async (_type: MaintenanceOperation, _path: readonly string[]): Promise<MaintenancePreview> => SYNTHETIC_PREVIEW,
);
const mockGetOrCreateProvider = mock(async () => mockProvider as never);
/**
 * The provider the factory stand-in last built, whose capabilities the declarations read answers: a route's connected
 * checks and the session's maintenance then agree, as they do for every shipped provider.
 */
let lastBuilt: { getCapabilities(): unknown } = mockProvider;
const mockReadProviderDeclarations = mock(async (...args: unknown[]) => {
  void args;
  return { capabilities: lastBuilt.getCapabilities(), labels: {}, supportsQueryCancel: false };
});
const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);
const mockAuditPush = mock((_event?: unknown) => ({}));

// The spread form, not a hand-written five-key stub: `src/lib/auth.ts` exports more
// names than such a stub carries, and only one of them is being replaced here (backlog D85).
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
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

mock.module("@/lib/audit", () => ({
  getServerAuditBuffer: () => ({ push: mockAuditPush }),
  emitAuditEvent: (event: Record<string, unknown>) => mockAuditPush(event as never),
  AuditRingBuffer: class {},
  loadAuditFromStorage: () => [],
  saveAuditToStorage: () => {},
}));

mock.module("@/lib/db", () => ({
  getOrCreateProvider: async (...args: unknown[]) => {
    const built = await (mockGetOrCreateProvider as (...given: unknown[]) => Promise<{ getCapabilities(): unknown }>)(
      ...args,
    );
    lastBuilt = built;
    return built;
  },
  readProviderDeclarations: mockReadProviderDeclarations,
  createDatabaseProvider: mock(async () => mockProvider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
  QueryError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  TimeoutError,
  AuthenticationError,
  PoolExhaustedError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
}));

/**
 * The editor's session the preview is read on, opened through `getOrCreateEditorSession`, whose stand-in answers the
 * entry a legacy record's open answers for the provider the barrel's `getOrCreateProvider` stand-in answers with the
 * same arguments, recorded as the last one built, so the declarations read agrees.
 */
mock.module("@/lib/db/factory", () => ({
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route reads no cached entry.
  findCachedEditorEntry: mock(() => null),
  getOrCreateEditorSession: async (connection: unknown, _engine: unknown, execution: unknown) => {
    const provider = (await (mockGetOrCreateProvider as (...given: unknown[]) => Promise<unknown>)(
      connection,
      {},
      execution,
    )) as DatabaseProvider;
    lastBuilt = provider;
    return editorEntryOf(provider);
  },
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; a preview opens no metadata session.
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

const { POST } = await import("@/app/api/db/maintenance/preview/route");

// ─── Helpers ────────────────────────────────────────────────────────────────
/**
 * A connection on the stand-in type, whose record this file installs with the synthetic declaration's `compact`,
 * `defragment` and `disarm` as its maintenance list: the route reads that list before the factory.
 */
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: STAND_IN_TYPE,
  host: "localhost",
  port: 2379,
};

/** Every provider method that was called, by name: an admin's preview may call `getCapabilities` and `previewMaintenance` only. */
function calledMethods(): string[] {
  return Object.entries(mockProvider)
    .filter(
      ([, value]) =>
        typeof value === "function" && "mock" in value && (value as ReturnType<typeof mock>).mock.calls.length > 0,
    )
    .map(([name]) => name)
    .sort();
}

function preview(body: Record<string, unknown>): Promise<Response> {
  return POST(createMockRequest("/api/db/maintenance/preview", { method: "POST", body }) as never);
}

async function errorOf(response: Response): Promise<string> {
  return (await parseResponseJSON<{ error: string }>(response)).error;
}

describe("POST /api/db/maintenance/preview", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider as never);
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockImplementation(() => declaredCapabilities);
    mockPreviewMaintenance.mockImplementation(async () => SYNTHETIC_PREVIEW);
    (mockProvider as { previewMaintenance?: unknown }).previewMaintenance = mockPreviewMaintenance;
    mockGetSession.mockClear();
    mockGetOrCreateProvider.mockClear();
    mockAuditPush.mockClear();
    for (const value of Object.values(mockProvider)) {
      if (typeof value === "function" && "mock" in value) (value as ReturnType<typeof mock>).mockClear();
    }
  });

  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["text that is not JSON", "{"],
  ])("a body that is %s answers 400 with a fixed sentence and opens no provider", async (_label, raw) => {
    const res = await POST(
      new Request("http://localhost:3000/api/db/maintenance/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON<{ error: string }>(res)).toEqual({ error: "Invalid request body" });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
  });

  test("a user gets 403 and a permission_denied audit row, and no provider is opened", async () => {
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "bob" }));

    const res = await preview({ type: "compact", target: "orders", container: "app", connection: validConnection });

    expect(res.status).toBe(403);
    expect(await errorOf(res)).toContain("Admin access required");
    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    expect(mockAuditPush.mock.calls[0]![0]).toMatchObject({
      type: "permission_denied",
      reason: "insufficient_role",
      user: "bob",
      target: "POST /api/db/maintenance/preview",
    });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(calledMethods()).toEqual([]);
  });

  test("no session gets the guard's 401", async () => {
    mockGetSession.mockImplementation(async () => null);

    const res = await preview({ type: "compact", target: "orders", connection: validConnection });

    expect(res.status).toBe(401);
    expect(await errorOf(res)).toContain("Authentication required");
    expect(calledMethods()).toEqual([]);
  });

  // The cases that read a preview from the session, its answers, its failures and the host core's bounds on it, ran on a
  // legacy provider the factory stand-in built under the stand-in engine, through the legacy bridge. They left with
  // LibreDB's move into its provider package (#3182): the stand-in is a package engine, whose preview the route reads
  // from its package session, as tests/api/db/monitoring-package-engine.test.ts holds; the legacy bridge goes with the
  // legacy machinery (backlog PP398). The cases below hold the route's checks made before any session is reached.

  test.each<[string, Record<string, unknown>, string]>([
    ["a missing type", { target: "orders" }, "Maintenance type is required"],
    ["an object container", { type: "compact", target: "orders", container: { schema: "app" } }, "container"],
    ["a number container", { type: "compact", target: "orders", container: 7 }, "container"],
    ["an array container", { type: "compact", target: "orders", container: ["app"] }, "container"],
    ["a null container", { type: "compact", target: "orders", container: null }, "container"],
    ["a false container", { type: "compact", target: "orders", container: false }, "container"],
    ["an empty target", { type: "compact", target: "" }, "target"],
    ["a missing target", { type: "compact" }, "target"],
    ["a non-string target", { type: "compact", target: 7 }, "target"],
  ])("%s answers 400 before any provider is opened", async (_label, fields, fragment) => {
    const res = await preview({ ...fields, connection: validConnection });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toContain(fragment);
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(calledMethods()).toEqual([]);
  });

  test("an operation the provider does not declare answers 400 and previews nothing", async () => {
    const res = await preview({ type: "optimize", target: "orders", connection: validConnection });

    expect(res.status).toBe(400);
    expect(
      await parseResponseJSON<{ error: string; code: string; statusCode: number; kind: string; outcome: string }>(res),
    ).toEqual({
      error: `"optimize" is not a maintenance operation LibreDB Studio offers on ${servedEngineRecord(STAND_IN_TYPE).displayName}, which offers compact, defragment, disarm; no connection was opened and nothing was run.`,
      code: "FACET_NOT_OFFERED",
      statusCode: 400,
      kind: "not-offered",
      outcome: "not-sent",
    });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(calledMethods()).toEqual([]);
  });

  test("an operation the engine does not offer is refused FACET_NOT_OFFERED before any provider is built", async () => {
    // The planted package engine of this file's catalog, whose declaration offers no maintenance.
    const displayName = servedEngineRecord(PLANTED_NONE).displayName;
    const res = await preview({
      type: "compact",
      target: "orders",
      connection: { ...validConnection, type: PLANTED_NONE },
    });

    expect(res.status).toBe(400);
    expect(
      await parseResponseJSON<{ error: string; code: string; statusCode: number; kind: string; outcome: string }>(res),
    ).toEqual({
      error: `"compact" is not a maintenance operation LibreDB Studio offers on ${displayName}, which offers none; no connection was opened and nothing was run.`,
      code: "FACET_NOT_OFFERED",
      statusCode: 400,
      kind: "not-offered",
      outcome: "not-sent",
    });
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(calledMethods()).toEqual([]);
  });

  test("an engine with no maintenance answers 400 and previews nothing", async () => {
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockImplementation(() => ({
      ...declaredCapabilities,
      supportsMaintenance: false,
    }));

    const res = await preview({ type: "compact", target: "orders", connection: validConnection });

    // The installed record offers compact, so the refusal comes from the connected server, after connect.
    expect(res.status).toBe(400);
    expect(
      await parseResponseJSON<{ error: string; code: string; statusCode: number; kind: string; outcome: string }>(res),
    ).toEqual({
      error: `"compact" is not a maintenance operation the ${servedEngineRecord(STAND_IN_TYPE).displayName} server this connection reaches accepts, which accepts none; nothing was run.`,
      code: "FACET_NOT_OFFERED",
      statusCode: 400,
      kind: "not-offered",
      outcome: "not-sent",
    });
    expect(mockGetOrCreateProvider).toHaveBeenCalledTimes(1);
    expect(mockPreviewMaintenance).not.toHaveBeenCalled();
  });

  test.each<[string, unknown]>([
    ["the number 5", 5],
    ["true", true],
    ["an object", {}],
    ["an array", []],
  ])(
    "a type that is not text is refused with a fixed sentence before any provider is built: %s",
    async (_label, type) => {
      const res = await preview({ type, target: "orders", connection: validConnection });

      expect(res.status).toBe(400);
      expect(await parseResponseJSON<{ error: string }>(res)).toEqual({
        error: '"type" must be a string naming a maintenance operation',
      });
      expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
      expect(calledMethods()).toEqual([]);
    },
  );

  test("a whole-database operation answers the placement 400 in the provider's words", async () => {
    const res = await preview({ type: "defragment", target: "orders", connection: validConnection });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(
      "Defragment takes no target on this database: it runs over the whole database. Omit 'target'.",
    );
    expect(calledMethods()).toEqual(["getCapabilities"]);
  });

  test.each<[string, string, string]>([
    ["a typed-target operation", "disarm", STAND_IN_TYPE],
    // The case of an operation with no confirmation posted `analyze` on a second legacy engine's record, and LibreDB,
    // the stand-in, is the one legacy engine left since PostgreSQL's and DuckDB's moves (backlog PP398).
  ])("%s whose spec declares no preview answers 400", async (_label, type, engine) => {
    const res = await preview({ type, target: "orders", connection: { ...validConnection, type: engine } });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("This operation has no preview");
    expect(calledMethods()).toEqual(["getCapabilities"]);
  });

  test("a preview declared on an operation no row offers answers 400 and previews nothing", async () => {
    const specs = declaredCapabilities.maintenanceOperationSpecs ?? {};
    const compact = specs.compact;
    if (compact === undefined) throw new Error("the fixture declares no compact spec");
    (mockProvider.getCapabilities as ReturnType<typeof mock>).mockImplementation(() => ({
      ...declaredCapabilities,
      maintenanceOperationSpecs: { ...specs, compact: { ...compact, perEntity: false, global: false } },
    }));

    const res = await preview({ type: "compact", target: "orders", connection: validConnection });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("This operation has no preview");
    expect(mockPreviewMaintenance).not.toHaveBeenCalled();
  });

  test("a missing connection answers 400", async () => {
    const res = await preview({ type: "compact", target: "orders" });

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toContain("required");
    expect(calledMethods()).toEqual([]);
  });
});
