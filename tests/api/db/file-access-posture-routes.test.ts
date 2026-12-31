/**
 * Every route that opens a provider hands it the file-access posture the session and the resolved
 * connection decide, never a constant and never nothing. A LibreDB connection is the engine these
 * cases drive, since it opens a local file; LibreDB is served from its provider package (#3182), whose sessions the
 * factory this file replaces opens. What is held is core's: the context each route hands the factory, which no engine
 * fact changes (`editorExecutionContext` reads the session and the connection's audience only). An engine that reads
 * the posture is held end to end by `tests/api/db/file-access-package-engine.test.ts`. LibreDB's record offers no
 * maintenance, so this file installs the catalog serving its package with that record offering `vacuum`, and the two
 * maintenance routes reach the factory as they do for an engine that offers one.
 *
 * `tests/api/db/file-access-package-engine.test.ts` proves the posture end to end on the routes that run a
 * caller's statement. This file holds the other half: each handle-opening route passes
 * `editorExecutionContext(session, connection)` to the factory, so a route that forged the admin
 * posture, took it from the request body, or dropped the argument and so took the admin's file access
 * away, fails here by name.
 *
 * The factory is replaced, so what each route hands it is read back from the mock; the session,
 * the seed loader and `resolveServedConnection` are the real ones, so a seed resolves to the record the
 * product builds. Each request carries only the fields its route checks before opening a provider. The editor's and
 * the metadata session's opens answer one session of LibreDB's package over a provider double, opened through the real
 * factory and host core before the factory is replaced (`mockProviderSessions`), so the routes that run a statement
 * answer 200 on it; Test Connection's one-shot open records what it was handed and opens nothing.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as actualFactory from "@/lib/db/factory";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { resetCache as resetSeedCache } from "@/lib/seed";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { CachedSession } from "@/lib/db/factory";
import { createMockProvider, mockProviderSessions } from "../../helpers/mock-provider";
import { createMockRequest } from "../../helpers/mock-next";
import { withEngineRecord } from "../../helpers/package-catalog";

// Every connection this file opens is a LibreDB one, so the stand-in carries that engine's type.
const mockProvider = createMockProvider({ type: "libredb" });

// One session of LibreDB's package over the stand-in, opened through the real factory and host core before the factory
// is replaced below, and the catalog serving that package with its record offering `vacuum`.
installHostCore(createHostCore(), "test");
const SESSIONS = await mockProviderSessions("provider-libredb", "libredb");
installServerCatalog(
  withEngineRecord(SESSIONS.catalog, "libredb", (engine) => ({
    ...engine,
    maintenance: Object.freeze(["vacuum"] as const),
    // Offered on the record so the edit plan and the data profile reach their open; the session states neither, and
    // what each route hands the open is what the cases read.
    offers: Object.freeze({ ...engine.offers, objectEdit: true, columnProfile: true }),
  })),
);
const OPENED = await SESSIONS.entryOf(mockProvider);
/** The factory's cache entry of that session, as its editor and metadata opens answer one. */
const SESSION_ENTRY: CachedSession = {
  ...OPENED.entry,
  // The statement timeout `entryOf` opened the session under.
  statementTimeoutMs: 60_000,
  connectionId: OPENED.connection.id,
  frame: OPENED.connection.id,
};
afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});
const mockGetOrCreateProvider = mock(async (...args: unknown[]) => {
  void args;
  return mockProvider;
});
/**
 * The query route's, the source route's, pool statistics' and the maintenance requests' one open of any record
 * (`getOrCreateEditorSession`): its entry holds the package session over the stand-in provider.
 */
const mockGetOrCreateEditorSession = mock(async (...args: unknown[]) => {
  void args;
  return SESSION_ENTRY;
});
/** The tree routes' resolution, on the connection's metadata session. */
const mockGetOrCreateMetadataProvider = mock(async (...args: unknown[]) => {
  void args;
  return mockProvider;
});
const mockCreateDatabaseProvider = mock(async (...args: unknown[]) => {
  void args;
  return mockProvider;
});
/**
 * Test Connection's one-shot open of any record: it records the connection, the options and the execution context on
 * `mockCreateDatabaseProvider`, which the cases read, and opens nothing, since a one-shot open's session is closed
 * after its check and the file's one session serves every other route.
 */
const mockOpenEngineOnce = mock(
  async (connection: unknown, _engine: unknown, execution: unknown, _within: unknown, options: unknown) => {
    await mockCreateDatabaseProvider(connection, options, execution);
    throw new Error("this file's one-shot open records what it was handed and opens nothing");
  },
);

let role = "user";
const mockGetSession = mock(async () => ({ role, username: role }));

// The spread form, not a hand-written stub: only getSession is replaced (backlog D85).
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));
mock.module("@/lib/db/factory", () => ({
  ...actualFactory,
  getOrCreateEditorSession: mockGetOrCreateEditorSession,
  // The tree routes' open of any record's metadata session: the metadata stand-in records the connection and execution
  // context, and the entry is the file's one package session, so each case reads what each route handed.
  getOrCreateMetadataSession: async (connection: unknown, _engine: unknown, execution: unknown) => {
    await mockGetOrCreateMetadataProvider(connection, {}, execution);
    return SESSION_ENTRY;
  },
  singleWriterFileHolder: mock(() => null),
  openEngineOnce: mockOpenEngineOnce,
}));

type Handler = (request: never) => Promise<Response>;

const handlers: Record<string, Handler> = {
  query: (await import("@/app/api/db/query/route")).POST as Handler,
  "multi-query": (await import("@/app/api/db/multi-query/route")).POST as Handler,
  transaction: (await import("@/app/api/db/transaction/route")).POST as Handler,
  profile: (await import("@/app/api/db/profile/route")).POST as Handler,
  monitoring: (await import("@/app/api/db/monitoring/route")).POST as Handler,
  health: (await import("@/app/api/db/health/route")).POST as Handler,
  cancel: (await import("@/app/api/db/cancel/route")).POST as Handler,
  "pool-stats": (await import("@/app/api/db/pool-stats/route")).POST as Handler,
  "maintenance/preview": (await import("@/app/api/db/maintenance/preview/route")).POST as Handler,
  "objects/containers": (await import("@/app/api/db/objects/containers/route")).POST as Handler,
  "objects/counts": (await import("@/app/api/db/objects/counts/route")).POST as Handler,
  "objects/describe": (await import("@/app/api/db/objects/describe/route")).POST as Handler,
  "objects/edit-plan": (await import("@/app/api/db/objects/edit-plan/route")).POST as Handler,
  "objects/inventory": (await import("@/app/api/db/objects/inventory/route")).POST as Handler,
  "objects/list": (await import("@/app/api/db/objects/list/route")).POST as Handler,
  "objects/search": (await import("@/app/api/db/objects/search/route")).POST as Handler,
  "test-connection": (await import("@/app/api/db/test-connection/route")).POST as Handler,
};
// Routes this table held while LibreDB was a legacy engine and holds no longer (#3182): `provider-meta` and
// `statement/analyze` read a package record's declarations from the record and open nothing, so they hand no posture
// (their legacy read of a provider's declarations goes with PP398); `objects/source`, `maintenance` and `keys/scan`
// refuse before any open, since LibreDB's package offers no source read, maintenance run or key scan; and
// `objects/edit-apply` checks its plan's seal against the resolved connection before its open. Their opens on an engine
// that offers them are not held here (backlog PP404).
const fleetHealth = (await import("@/app/api/admin/fleet-health/route")).POST as Handler;

/** The fields each route checks before it opens a provider; every other route needs none. */
const EXTRA: Record<string, Record<string, unknown>> = {
  query: { sql: "SELECT 1" },
  "objects/edit-plan": { path: ["t"], kind: "table", partId: "definition", text: "SELECT 1" },
  "multi-query": { sql: "SELECT 1" },
  transaction: { action: "begin" },
  profile: { tablePath: ["main", "t"] },
  monitoring: {},
  cancel: { queryId: "q-1" },
  "maintenance/preview": { type: "vacuum", target: "t" },
  "statement/analyze": { text: "SELECT 1", selection: { start: 0, end: 0 }, cursor: 0 },
};

/** The routes refused to every role but admin before any provider is opened. */
const ADMIN_ONLY = new Set(["maintenance/preview"]);

/**
 * The routes that run the request's statement through the host core this file installs, `query` through its
 * execute and `multi-query` through the end of its script's scope, so each answers 200 as in production rather
 * than 500 on a missing core.
 */
const RUNS_TO_ITS_SCOPE_END = new Set(["query", "multi-query"]);

/** The tree routes, which take the connection's metadata session rather than the editor's provider. */
const READS_THE_TREE = new Set([
  "objects/containers",
  "objects/counts",
  "objects/describe",
  "objects/inventory",
  "objects/list",
  "objects/search",
]);

/**
 * The monitoring and health routes, which read on the connection's metadata session too;
 * `pool-stats` is not among them, since its answer describes the editor's pool.
 */
const MONITORS_ON_THE_METADATA_SESSION = new Set(["monitoring", "health"]);

/** Whether `route` takes the connection's metadata session rather than the editor's provider. */
function onTheMetadataSession(route: string): boolean {
  return READS_THE_TREE.has(route) || MONITORS_ON_THE_METADATA_SESSION.has(route);
}

/**
 * The routes that open the editor's session of the connection's record: the query route, the transaction route, which
 * runs its transaction on the query route's session, pool statistics, which reads the editor's pool, the cancel, which
 * finds a run on the editor's session, the maintenance preview, the data profile, which reads on the editor's console
 * target, and the edit plan, which a package's engine plans on its editor session.
 */
const OPENS_THE_EDITOR_SESSION = new Set([
  "profile",
  "query",
  "transaction",
  "multi-query",
  "pool-stats",
  "cancel",
  "maintenance/preview",
  "objects/edit-plan",
]);

/** The routes that build their own provider rather than take a cached one. */
const BUILDS_ITS_OWN = new Set(["test-connection"]);

const workDir = mkdtempSync(join(tmpdir(), "libredb-file-access-posture-routes-"));
const seedConfigFile = join(workDir, "seed-connections.json");
writeFileSync(
  seedConfigFile,
  JSON.stringify({
    version: "1",
    connections: [
      { id: "store-shared", name: "Shared", type: "libredb", database: join(workDir, "shared.libredb"), roles: ["*"] },
      {
        id: "store-pair",
        name: "Pair",
        type: "libredb",
        database: join(workDir, "pair.libredb"),
        roles: ["admin", "user"],
      },
      { id: "store-admin", name: "Admin", type: "libredb", database: join(workDir, "admin.libredb"), roles: ["admin"] },
    ],
  }),
);
const previousSeedConfigPath = process.env.SEED_CONFIG_PATH;
process.env.SEED_CONFIG_PATH = seedConfigFile;

const INLINE = {
  connection: { id: "inline-store", name: "Inline", type: "libredb", database: join(workDir, "inline.libredb") },
};

/** What the route handed the factory as the execution context. */
async function postureFrom(route: string, target: Record<string, unknown>): Promise<unknown> {
  const response = await handlers[route](
    createMockRequest(`/api/db/${route}`, { method: "POST", body: { ...target, ...EXTRA[route] } }) as never,
  );
  if (RUNS_TO_ITS_SCOPE_END.has(route)) expect(response.status).toBe(200);
  const opener = BUILDS_ITS_OWN.has(route)
    ? mockCreateDatabaseProvider
    : OPENS_THE_EDITOR_SESSION.has(route)
      ? mockGetOrCreateEditorSession
      : onTheMetadataSession(route)
        ? mockGetOrCreateMetadataProvider
        : mockGetOrCreateProvider;
  expect(opener.mock.calls.length).toBeGreaterThan(0);
  // A tree, monitoring or health route takes no editor provider, and no other route a metadata session.
  const other = onTheMetadataSession(route) ? mockGetOrCreateProvider : mockGetOrCreateMetadataProvider;
  expect([route, other.mock.calls.length]).toEqual([route, 0]);
  return opener.mock.calls[0]?.[2];
}

beforeEach(() => {
  clearRateLimitState();
  resetSeedCache();
  mockGetOrCreateProvider.mockClear();
  mockGetOrCreateEditorSession.mockClear();
  mockGetOrCreateMetadataProvider.mockClear();
  mockCreateDatabaseProvider.mockClear();
});

afterAll(() => {
  if (previousSeedConfigPath === undefined) delete process.env.SEED_CONFIG_PATH;
  else process.env.SEED_CONFIG_PATH = previousSeedConfigPath;
  resetSeedCache();
  rmSync(workDir, { recursive: true, force: true });
});

const ROUTES = Object.keys(handlers);

/** An administrator's posture on a connection no other role can use, by what the server's setting grants them. */
const ADMIN_POSTURES = [
  [undefined, { allowExternalFileAccess: false, confinedAdministrator: true }],
  ["full", { allowExternalFileAccess: true }],
] as const;

/** Runs `check` for each value of LIBREDB_ADMIN_FILE_ACCESS with the posture it gives an administrator. */
async function underEachSetting(check: (posture: object) => Promise<void>): Promise<void> {
  try {
    for (const [value, posture] of ADMIN_POSTURES) {
      if (value === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
      else process.env.LIBREDB_ADMIN_FILE_ACCESS = value;
      const openers = [
        mockCreateDatabaseProvider,
        mockGetOrCreateEditorSession,
        mockGetOrCreateMetadataProvider,
        mockGetOrCreateProvider,
      ];
      for (const opener of openers) opener.mockClear();
      await check(posture);
    }
  } finally {
    delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
  }
}
const OPEN_TO_EVERY_ROLE = ROUTES.filter((route) => !ADMIN_ONLY.has(route));

describe("control 3.17: each handle-opening route passes the posture the session and the connection decide", () => {
  test.each(OPEN_TO_EVERY_ROLE)("%s: a user's inline LibreDB connection is denied file access", async (route) => {
    role = "user";
    expect(await postureFrom(route, INLINE)).toEqual({ allowExternalFileAccess: false });
  });

  test.each(ROUTES)(
    "%s: an admin's inline LibreDB connection has the reach the server grants an admin",
    async (route) => {
      role = "admin";
      await underEachSetting(async (posture) => expect(await postureFrom(route, INLINE)).toEqual(posture));
    },
  );

  test.each(ROUTES)("%s: an admin on a seed every role can use is denied too", async (route) => {
    role = "admin";
    expect(await postureFrom(route, { connectionId: "seed:store-shared" })).toEqual({ allowExternalFileAccess: false });
  });

  test.each(ROUTES)("%s: an admin on a seed offered to admin and user is denied too", async (route) => {
    role = "admin";
    expect(await postureFrom(route, { connectionId: "seed:store-pair" })).toEqual({ allowExternalFileAccess: false });
  });

  test.each(ROUTES)(
    "%s: an admin on a seed only admins can use has the reach the server grants an admin",
    async (route) => {
      role = "admin";
      await underEachSetting(async (posture) =>
        expect(await postureFrom(route, { connectionId: "seed:store-admin" })).toEqual(posture),
      );
    },
  );

  // "test-connection asks the single-writer borrow under the same posture" went with the borrow of an open legacy
  // provider (`findOpenSingleWriterProvider`) in M18a (#3204): Test Connection now asks which posture holds the file
  // (`singleWriterFileHolder`), the server's record and never the request's.
});

/**
 * Every spelling of the admin posture a request body could carry: the execution context's own field,
 * a nested execution object, and a role beside the session's. A route that read any of them would hand
 * a standard user full file access, the discovery export included, so none may reach the factory.
 */
const FORGED_POSTURE = { allowExternalFileAccess: true, execution: { allowExternalFileAccess: true }, role: "admin" };

/** The request with the forged posture at its top level and inside its connection, which also claims `roles: [admin]`. */
function forged(target: Record<string, unknown>): Record<string, unknown> {
  const connection = target.connection as Record<string, unknown>;
  return { ...target, ...FORGED_POSTURE, connection: { ...connection, ...FORGED_POSTURE, roles: ["admin"] } };
}

/** The shared seed claimed inline, the way a browser copy of a `managed: false` seed arrives. */
const SHARED_SEED_CLAIM = {
  connection: { id: "seed:store-shared", name: "Shared", type: "libredb", database: join(workDir, "shared.libredb") },
};

describe("control 3.17: no route takes the file-access posture from the request body", () => {
  test.each(OPEN_TO_EVERY_ROLE)(
    "%s: a user's body claiming the full reach still gets the denied posture",
    async (route) => {
      role = "user";
      expect(await postureFrom(route, forged(INLINE))).toEqual({ allowExternalFileAccess: false });
    },
  );

  test.each(ROUTES)("%s: an admin's body cannot narrow a shared seed's audience to admins", async (route) => {
    // The body claims the seed id with `roles: [admin]`, which would give the admin the full reach if it
    // were believed; the operator's record, offered to every role, decides instead.
    role = "admin";
    expect(await postureFrom(route, forged(SHARED_SEED_CLAIM))).toEqual({ allowExternalFileAccess: false });
  });

  test.each(ROUTES)(
    "%s: an empty connectionId does not turn a shared seed claim into the caller's own record",
    async (route) => {
      // An empty id is falsy but not nullish; were it kept, the claim would be dropped and the body's
      // `roles: [admin]` would decide the posture.
      role = "admin";
      const response = await handlers[route](
        createMockRequest(`/api/db/${route}`, {
          method: "POST",
          body: { ...forged(SHARED_SEED_CLAIM), connectionId: "", ...EXTRA[route] },
        }) as never,
      );
      expect(response.status).toBe(400);
      expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
      expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();
      expect(mockGetOrCreateMetadataProvider).not.toHaveBeenCalled();
      expect(mockCreateDatabaseProvider).not.toHaveBeenCalled();
    },
  );
});

describe("control 3.17: POST /api/admin/fleet-health passes the same file-access posture for each connection it checks", () => {
  async function fleetPosture(
    connection: Record<string, unknown>,
    body: Record<string, unknown> = {},
  ): Promise<unknown> {
    role = "admin";
    await fleetHealth(
      createMockRequest("/api/admin/fleet-health", {
        method: "POST",
        body: { ...body, connections: [connection] },
      }) as never,
    );
    // Each row reads on the connection's metadata session, never the editor's provider.
    expect(mockGetOrCreateProvider.mock.calls.length).toBe(0);
    expect(mockGetOrCreateMetadataProvider.mock.calls.length).toBe(1);
    return mockGetOrCreateMetadataProvider.mock.calls[0]?.[2];
  }

  test("an inline connection has the reach the server grants an admin", async () => {
    await underEachSetting(async (posture) => expect(await fleetPosture(INLINE.connection)).toEqual(posture));
  });

  test("a managed seed every role can use is resolved, and denied", async () => {
    expect(
      await fleetPosture({
        id: "seed:store-shared",
        name: "Shared",
        type: "libredb",
        managed: true,
        seedId: "store-shared",
      }),
    ).toEqual({ allowExternalFileAccess: false });
  });

  test("a managed seed offered to admin and user is resolved, and denied", async () => {
    expect(
      await fleetPosture({ id: "seed:store-pair", name: "Pair", type: "libredb", managed: true, seedId: "store-pair" }),
    ).toEqual({ allowExternalFileAccess: false });
  });

  test("an unmanaged copy of a seed every role can use is resolved, so its body cannot narrow the audience", async () => {
    // A `managed: false` seed reaches the browser with its `seed:` id, and the dashboard sends that copy
    // back. Its `roles: [admin]` is the body's claim; the operator offers the seed to every role.
    expect(await fleetPosture({ ...SHARED_SEED_CLAIM.connection, roles: ["admin"] })).toEqual({
      allowExternalFileAccess: false,
    });
  });

  test("an unmanaged copy of a seed that no longer exists is an error row, and no handle is opened", async () => {
    role = "admin";
    const response = await fleetHealth(
      createMockRequest("/api/admin/fleet-health", {
        method: "POST",
        body: {
          connections: [
            { id: "seed:store-gone", name: "Gone", type: "libredb", database: join(workDir, "gone.libredb") },
          ],
        },
      }) as never,
    );
    expect(response.status).toBe(200);
    const { results } = (await response.json()) as { results: Array<{ status: string; error?: string }> };
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("error");
    expect(results[0].error).toMatch(/not found/i);
    expect(mockGetOrCreateProvider.mock.calls.length).toBe(0);
    expect(mockGetOrCreateMetadataProvider.mock.calls.length).toBe(0);
  });

  test("a forged posture on the request or on a managed seed is ignored", async () => {
    const managedShared = {
      id: "seed:store-shared",
      name: "Shared",
      type: "libredb",
      managed: true,
      seedId: "store-shared",
    };
    expect(await fleetPosture({ ...managedShared, ...FORGED_POSTURE, roles: ["admin"] }, FORGED_POSTURE)).toEqual({
      allowExternalFileAccess: false,
    });
  });
});
