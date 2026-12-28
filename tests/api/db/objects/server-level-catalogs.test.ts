/**
 * A server-level connection of a provider package's engine: one whose engine states `connection.serverLevel`, whose
 * grant Studio holds, and which leaves the server level's field empty and names no connection string.
 * `POST /api/db/provider-meta` answers its object model with the level the engine names above the declared levels and
 * capabilities that state catalog sessions (`connectionObjectModel` and `servesCatalogSessions` in
 * src/lib/db/catalog-scope.ts), and the provider factory lists its databases on a server session and opens each one's
 * requests on a session in that database (`admitCatalog`, `getOrCreateCatalogSession` in src/lib/db/factory.ts).
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/server-level-package.ts); each function calls the hook a case sets. Only `@/lib/auth` is mocked.
 * Nothing awaits a timer and no file mode, link or line ending is read, so every platform reaches the same step.
 */
// oxlint-disable no-await-in-loop -- each connection form is read after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { composeObjectModel } from "@libredb/provider-sdk/manifest";
import { parseResponseJSON } from "../../../helpers/mock-next";
import { admitSessionPackages, hooksKey, type SessionHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import {
  DATABASE_SERVER_LEVEL,
  isServerOpen,
  openedDatabase,
  openedField,
  type PlantedOpen,
  type RoutedCall,
  routedServerHooks,
  routedServerPackage,
  SCHEMA_MODEL,
  SERVER_LEVEL_ROW,
  serverConnection,
  serverLevelHooks,
  serverLevelPackage,
} from "../../../helpers/server-level-package";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

const providerMeta = await import("@/app/api/db/provider-meta/route");
/** The routes a catalog's requests reach, by their path under /api/db. */
const ROUTES: Readonly<Record<string, { POST: (request: never) => Promise<Response> }>> = {
  "objects/containers": await import("@/app/api/db/objects/containers/route"),
  "objects/counts": await import("@/app/api/db/objects/counts/route"),
  "objects/list": await import("@/app/api/db/objects/list/route"),
  "objects/describe": await import("@/app/api/db/objects/describe/route"),
  "objects/inventory": await import("@/app/api/db/objects/inventory/route"),
  "objects/search": await import("@/app/api/db/objects/search/route"),
  "objects/source": await import("@/app/api/db/objects/source/route"),
  "objects/edit-plan": await import("@/app/api/db/objects/edit-plan/route"),
  query: await import("@/app/api/db/query/route"),
  transaction: await import("@/app/api/db/transaction/route"),
  monitoring: await import("@/app/api/db/monitoring/route"),
  health: await import("@/app/api/db/health/route"),
  "pool-stats": await import("@/app/api/db/pool-stats/route"),
  maintenance: await import("@/app/api/db/maintenance/route"),
  cancel: await import("@/app/api/db/cancel/route"),
};
const factory = await import("@/lib/db/factory");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { logger } = await import("@/lib/logger");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { installHostCore } = await import("@/lib/provider-host/instance");
type EngineRecord = import("@/lib/db/server-catalog").EngineRecord;
type EngineConnection = import("@/lib/db/server-catalog").EngineConnection;

/** An engine whose server level Studio grants, and one whose package requests it with no row granting it. */
const SERVED = "acmeserverlevel";
const WITHHELD = "acmeserverwithheld";
/** An engine whose server level Studio grants, offering every call a catalog's requests reach. */
const ROUTED = "acmeserverrouted";
/** An engine whose server level Studio grants, its databases selected by `serviceName` and named in its own words. */
const SERVICE = "acmeserverservice";
const SERVICE_LEVEL = Object.freeze({
  field: "serviceName",
  label: "Pluggable database",
  labelPlural: "Pluggable databases",
});
/** An engine whose server level Studio grants, its database named by `database` or by `serviceName`. */
const EITHER = "acmeservereither";
/** The level of an engine whose database a second field, `serviceName`, names too. */
const EITHER_LEVEL = Object.freeze({ ...DATABASE_SERVER_LEVEL, alsoNamedBy: Object.freeze(["serviceName"] as const) });
const DATABASES = ["crm", "shop"];
const DATABASE_LEVEL = { id: "catalog", label: "Database", labelPlural: "Databases" };
/** `SCHEMA_MODEL` as the declared session holds it and provider-meta answers it: composed at its absent readings. */
const SERVED_MODEL = composeObjectModel(SCHEMA_MODEL);
const providers = scratchDirectory("studio-server-level-catalogs-");
let served: EngineRecord;
let routed: EngineRecord;
let service: EngineRecord;
let either: EngineRecord;

/** An administrator's execution context: the planted rows grant no confined file access, so only an administrator opens. */
const ADMIN = Object.freeze({ allowExternalFileAccess: true });

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const engines = await admitSessionPackages(
    providers,
    [
      serverLevelPackage("acme-server-level", SERVED),
      serverLevelPackage("acme-server-withheld", WITHHELD),
      routedServerPackage("acme-server-routed", ROUTED),
      serverLevelPackage("acme-server-service", SERVICE, SERVICE_LEVEL),
      serverLevelPackage("acme-server-either", EITHER, EITHER_LEVEL),
    ],
    {
      [SERVED]: SERVER_LEVEL_ROW,
      [ROUTED]: SERVER_LEVEL_ROW,
      [SERVICE]: SERVER_LEVEL_ROW,
      [EITHER]: SERVER_LEVEL_ROW,
    },
  );
  served = engines.get(SERVED) as EngineRecord;
  routed = engines.get(ROUTED) as EngineRecord;
  service = engines.get(SERVICE) as EngineRecord;
  either = engines.get(EITHER) as EngineRecord;
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/** What provider-meta answers for `connection`. */
async function meta(connection: Record<string, unknown>): Promise<{
  status: number;
  body: { objectModel: unknown; capabilities: Record<string, unknown> };
}> {
  clearRateLimitState();
  const response = await providerMeta.POST(
    new Request("http://localhost:3000/api/db/provider-meta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON(response) };
}

describe("provider-meta on a server-level connection", () => {
  test("provider-meta answers a Database level above the declared levels and catalog sessions on a connection that names no database", async () => {
    const answer = await meta(serverConnection(SERVED));
    expect(answer.status).toBe(200);
    expect(answer.body.objectModel).toEqual({
      ...SERVED_MODEL,
      containerLevels: [DATABASE_LEVEL, ...SCHEMA_MODEL.containerLevels],
    });
    expect(answer.body.capabilities).toMatchObject({
      catalogSessions: true,
      containerLevels: [DATABASE_LEVEL, { id: "schema", label: "Folder", labelPlural: "Folders" }],
    });
  });

  test("a connection that names a database, or a connection string, answers the declared model and no catalog sessions", async () => {
    for (const fields of [{ database: "shop" }, { connectionString: "acme://server.local/shop" }]) {
      const answer = await meta(serverConnection(SERVED, fields));
      expect([fields, answer.status]).toEqual([fields, 200]);
      expect(answer.body.objectModel).toEqual(SERVED_MODEL);
      expect(answer.body.capabilities.catalogSessions).toBeUndefined();
      expect(answer.body.capabilities.containerLevels).toEqual([
        { id: "schema", label: "Folder", labelPlural: "Folders" },
      ]);
    }
  });

  test("a blank is handed on as written where the grant withholds the server level", async () => {
    const opens = serverLevelHooks(WITHHELD, DATABASES);
    await post("objects/containers", { connection: serverConnection(WITHHELD, { database: " " }) });
    expect(opens.map(openedDatabase)).toEqual([" "]);
  });

  test("an engine whose grant withholds the server level answers the declared model", async () => {
    const answer = await meta(serverConnection(WITHHELD));
    expect(answer.status).toBe(200);
    expect(answer.body.objectModel).toEqual(SERVED_MODEL);
    expect(answer.body.capabilities.catalogSessions).toBeUndefined();
  });
});

describe("the sessions of a server-level connection", () => {
  test("a planted package that states a server-level model lists its catalogs on a server session, and opens a catalog's session in that catalog", async () => {
    const opens = serverLevelHooks(SERVED, DATABASES);
    const connection = serverConnection(SERVED) as unknown as EngineConnection;
    // The server session's top-level listing, the databases each at level 0, admits the catalog, and not one it omits.
    await factory.admitCatalog(connection, served, ADMIN, "shop");
    await expect(factory.admitCatalog(connection, served, ADMIN, "other")).rejects.toThrow(
      '"other" is not a database this connection can open',
    );
    const entry = await factory.getOrCreateCatalogSession(connection, served, ADMIN, "shop");
    // The entry carries the server level its session was opened at, the record's grant, for every reader of it.
    expect(entry.scope).toEqual({ kind: "catalog", catalog: "shop", level: DATABASE_SERVER_LEVEL });
    // The server session was opened with the server level and no database, the catalog's with its database alone.
    expect(opens.map((open) => [isServerOpen(open), openedDatabase(open), open.ctx.serverLevel])).toEqual([
      [true, undefined, true],
      [false, "shop", undefined],
    ]);
  });
});

describe("a server-level engine that selects its database by a field of its own", () => {
  const SERVICE_DATABASE_LEVEL = { id: "catalog", label: SERVICE_LEVEL.label, labelPlural: SERVICE_LEVEL.labelPlural };

  test("provider-meta answers the engine's own level words above the declared levels where its field is empty, whatever database names, and the declared model where its field is set", async () => {
    for (const fields of [{}, { database: "shop" }, { serviceName: "" }]) {
      const answer = await meta(serverConnection(SERVICE, fields));
      expect([fields, answer.status]).toEqual([fields, 200]);
      expect(answer.body.objectModel).toEqual({
        ...SERVED_MODEL,
        containerLevels: [SERVICE_DATABASE_LEVEL, ...SCHEMA_MODEL.containerLevels],
      });
      expect(answer.body.capabilities).toMatchObject({
        catalogSessions: true,
        containerLevels: [SERVICE_DATABASE_LEVEL, { id: "schema", label: "Folder", labelPlural: "Folders" }],
      });
    }
    for (const fields of [{ serviceName: "shop" }, { connectionString: "acme://server.local/shop" }]) {
      const answer = await meta(serverConnection(SERVICE, fields));
      expect([fields, answer.status]).toEqual([fields, 200]);
      expect(answer.body.objectModel).toEqual(SERVED_MODEL);
      expect(answer.body.capabilities.catalogSessions).toBeUndefined();
    }
  });

  test("each database's session opens with the engine's field set to that database, and database as the connection gave it", async () => {
    const opens = serverLevelHooks(SERVICE, DATABASES);
    const connection = serverConnection(SERVICE, { database: "orders" }) as unknown as EngineConnection;
    await factory.admitCatalog(connection, service, ADMIN, "shop");
    await expect(factory.admitCatalog(connection, service, ADMIN, "other")).rejects.toThrow(
      '"other" is not a database this connection can open',
    );
    const entry = await factory.getOrCreateCatalogSession(connection, service, ADMIN, "shop");
    expect(entry.scope).toEqual({ kind: "catalog", catalog: "shop", level: SERVICE_LEVEL });
    expect(opens.map((open) => [isServerOpen(open), openedField(open, "serviceName"), openedDatabase(open)])).toEqual([
      [true, undefined, "orders"],
      [false, "shop", "orders"],
    ]);
  });
});

describe("a server level whose database another field names too", () => {
  test("a connection that sets either field keeps its own database and serves no catalog session", async () => {
    for (const fields of [{ database: "shop" }, { serviceName: "shop" }, { database: " ", serviceName: "shop" }]) {
      const answer = await meta(serverConnection(EITHER, fields));
      expect([fields, answer.status, answer.body.capabilities.catalogSessions]).toEqual([fields, 200, undefined]);
      expect(answer.body.objectModel).toEqual(SERVED_MODEL);
      const opens = serverLevelHooks(EITHER, DATABASES);
      const connection = serverConnection(EITHER, fields) as unknown as EngineConnection;
      await expect(factory.getOrCreateCatalogSession(connection, either, ADMIN, "crm")).rejects.toThrow(
        "it names its own database",
      );
      expect(opens).toEqual([]);
    }
  });

  test("a blank in either field names nothing: the server is reached, and no session is handed the blank", async () => {
    const blank = { database: " ", serviceName: "\t" };
    const connection = serverConnection(EITHER, blank);
    expect((await meta(connection)).body.capabilities.catalogSessions).toBe(true);
    const opens = serverLevelHooks(EITHER, DATABASES);
    await factory.getOrCreateCatalogSession(connection as unknown as EngineConnection, either, ADMIN, "shop");
    expect(opens.map((open) => [isServerOpen(open), openedDatabase(open), openedField(open, "serviceName")])).toEqual([
      [true, undefined, undefined],
      [false, "shop", undefined],
    ]);
  });
});

/** The status and body `route` answers for `body`. */
async function post(route: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  clearRateLimitState();
  const handler = ROUTES[route] as { POST: (request: never) => Promise<Response> };
  const response = await handler.POST(
    new Request(`http://localhost:3000/api/db/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<unknown>(response) };
}

/** Each open of `opens` as whether it is a server session's and the database it was handed. */
const opened = (opens: readonly PlantedOpen[]) => opens.map((open) => [isServerOpen(open), openedDatabase(open)]);

/** Each call of `calls` but `names`, as its name, the database its session was opened in, and its request. */
const reached = (calls: readonly RoutedCall[], ...names: string[]) =>
  calls
    .filter((call) => names.length === 0 || names.includes(call.name))
    .map((call) => [call.name, call.open === undefined ? "no open" : openedDatabase(call.open), call.request]);

describe("the object routes on a server-level connection", () => {
  test("a planted package that states a server-level model lists its catalogs above their schemas", async () => {
    const { opens } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    // The top level is the server's databases, read on the server session; below one, that database's schemas, read on
    // its own session, each path with the database in front and each level one deeper.
    expect(await post("objects/containers", { connection })).toEqual({
      status: 200,
      body: [
        { path: ["crm"], name: "crm", level: 0 },
        { path: ["shop"], name: "shop", level: 0 },
      ],
    });
    expect(await post("objects/containers", { connection, parent: ["shop"] })).toEqual({
      status: 200,
      body: [{ path: ["shop", "public"], name: "public", level: 1, isSessionDefault: true }],
    });
    expect(opens.map((open) => [isServerOpen(open), openedDatabase(open), open.ctx.serverLevel])).toEqual([
      [true, undefined, true],
      [false, "shop", undefined],
    ]);
  });

  test("a per-catalog request reaches a session for that catalog", async () => {
    const { opens, calls } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    const thing = { path: ["crm", "public", "thing"], name: "thing", kind: "item" };
    const requests: [string, Record<string, unknown>, unknown][] = [
      ["objects/counts", { connection, container: ["crm", "public"] }, { item: { count: 1 } }],
      ["objects/list", { connection, container: ["crm", "public"], kind: "item" }, [thing]],
      [
        "objects/describe",
        { connection, path: ["crm", "public", "thing"], kind: "item" },
        { path: ["crm", "public", "thing"], columns: [], indexes: [], foreignKeys: [] },
      ],
      [
        "objects/inventory",
        { connection, containers: [["crm", "public"]], kinds: ["item"], includeColumns: true },
        expect.objectContaining({
          objects: [thing],
          details: [{ path: ["crm", "public", "thing"], columns: [], indexes: [], foreignKeys: [] }],
        }),
      ],
    ];
    for (const [route, body, answer] of requests) {
      expect([route, await post(route, body)]).toEqual([route, { status: 200, body: answer }]);
    }
    const source = await post("objects/source", { connection, path: ["crm", "public", "thing"], kind: "item" });
    expect([source.status, (source.body as { path: unknown }).path]).toEqual([200, ["crm", "public", "thing"]]);
    const plan = await post("objects/edit-plan", {
      connection,
      path: ["crm", "public", "thing"],
      kind: "item",
      partId: "definition",
      text: "SELECT 2",
    });
    expect([plan.status, (plan.body as { plan?: { path: unknown } }).plan?.path]).toEqual([
      200,
      ["crm", "public", "thing"],
    ]);
    // The server session was opened for the routing's listing only; every read went to the session of crm, its address
    // without the database.
    expect(opened(opens)).toEqual([
      [true, undefined],
      [false, "crm"],
    ]);
    expect(reached(calls)).toEqual([
      ["tree", undefined, { action: "containers" }],
      ["tree", "crm", { action: "count", container: ["public"] }],
      ["tree", "crm", { action: "list", container: ["public"], kind: "item" }],
      ["tree", "crm", { action: "describe", path: ["public", "thing"], kind: "item" }],
      // The inventory of a named container: its listing, then its descriptions.
      ["tree", "crm", { action: "list", container: ["public"], kind: "item" }],
      ["tree", "crm", expect.objectContaining({ action: "describeMany", container: ["public"], kind: "item" })],
      ["source", "crm", { path: ["public", "thing"], kind: "item" }],
      [
        "edit",
        "crm",
        { action: "plan", path: ["public", "thing"], kind: "item", partId: "definition", text: "SELECT 2" },
      ],
    ]);
  });

  test("a database whose name is only white space is refused before any session opens for it, by one sentence in a path and in a body", async () => {
    const { opens } = routedServerHooks(ROUTED, [" ", ...DATABASES]);
    const connection = serverConnection(ROUTED);
    const text = { kind: "item", partId: "definition", text: "SELECT 2" };
    for (const [route, body] of [
      ["objects/containers", { connection, parent: [" "] }],
      ["objects/list", { connection, container: [" ", "public"], kind: "item" }],
      ["objects/edit-plan", { connection, path: [" ", "public", "thing"], ...text }],
      ["query", { connection, catalog: " ", sql: "SELECT 1" }],
      ["health", { connection, catalog: " " }],
    ] as [string, Record<string, unknown>][]) {
      const answer = await post(route, body);
      expect([route, answer.status]).toEqual([route, 400]);
      expect(answer.body).toMatchObject({
        error:
          'Studio reads " " as no database name, since it is empty or only white space, so it opens no session in that database',
        code: "CONFIG_ERROR",
        outcome: "not-sent",
      });
    }
    expect(opened(opens).filter(([server]) => server === false)).toEqual([]);
  });

  test("a catalog the server session does not list, and a read below the top level that names no database, are refused before any session opens in it", async () => {
    const { opens } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    const refused = await post("objects/containers", { connection, parent: ["template1"] });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ error: '"template1" is not a database this connection can open' });
    expect(opened(opens)).toEqual([[true, undefined]]);
    // An address that names no database below the top level is refused before any read.
    const unnamed = await post("objects/counts", { connection, container: [] });
    expect(unnamed.status).toBe(400);
    // A containers read whose parent is empty asks below the top level and names no database: refused not-sent, by
    // Studio's sentence, before any session opens.
    const parentless = await post("objects/containers", { connection, parent: [] });
    expect(parentless).toEqual({
      status: 400,
      body: expect.objectContaining({
        error:
          "This connection reaches every database on its server, so a request below its databases names the database first.",
        outcome: "not-sent",
      }),
    });
    expect(opened(opens)).toEqual([[true, undefined]]);
  });

  test("a catalog session's failed open and its own failed read are answered as the package's", async () => {
    routedServerHooks(ROUTED, DATABASES);
    const hooks = (globalThis as Record<symbol, SessionHooks>)[hooksKey(ROUTED)] as SessionHooks;
    const { open, tree } = hooks;
    const away = `crm is away ${randomUUID()}`;
    const failed = `the walk failed ${randomUUID()}`;
    // The session of crm fails to open, and every read of shop's session fails, each in the package's own words.
    hooks.open = (...args: unknown[]) =>
      (args[0] as { connection: { database?: string } }).connection.database === "crm"
        ? Promise.reject(new Error(away))
        : (open as (...a: unknown[]) => unknown)(...args);
    hooks.tree = async (...args: unknown[]) => {
      const request = args[1] as { action: string };
      if (request.action !== "containers" || (args[1] as { parent?: unknown }).parent !== undefined) {
        throw new Error(failed);
      }
      return (tree as (...a: unknown[]) => unknown)(...args);
    };
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const connection = serverConnection(ROUTED);
      // Granted no words, so each is answered in Studio's sentence naming the call, and logged once as the package's.
      const opening = await post("objects/containers", { connection, parent: ["crm"] });
      expect([opening.status, opening.body]).toEqual([
        503,
        expect.objectContaining({ code: "CONNECTION_ERROR", outcome: "not-sent" }),
      ]);
      expect((opening.body as { error: string }).error).toMatch(/^The provider package's open failed \(.+\)/);
      const reading = await post("objects/counts", { connection, container: ["shop", "public"] });
      expect(reading.status).toBe(500);
      expect((reading.body as { error: string }).error).toMatch(/^The provider package's tree read failed \(.+\)/);
      expect(error.mock.calls.map(([line]) => line)).toEqual([
        "A provider package's open failed",
        "A provider package's tree read failed",
      ]);
    } finally {
      error.mockRestore();
    }
  });

  test("an inventory or a search over every container of a server-level connection is refused by name", async () => {
    const { calls } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    const sentence = `This ${ROUTED} connection reaches every database on its server: name the containers to read`;
    for (const [route, body] of [
      ["objects/inventory", { connection }],
      ["objects/search", { connection, term: "thing" }],
    ] as const) {
      const answer = await post(route, body);
      expect([route, answer.status, answer.body]).toEqual([route, 400, expect.objectContaining({ error: sentence })]);
    }
    expect(reached(calls)).toEqual([]);
  });
});

describe("statements, transactions, monitoring and maintenance on a server-level connection", () => {
  test("a query naming a catalog runs on that catalog's session, and one naming none is refused by the package as before", async () => {
    const { opens } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    const inShop = await post("query", { connection, sql: "SELECT 1", catalog: "shop" });
    expect([inShop.status, (inShop.body as { rows: unknown }).rows]).toEqual([200, [{ database: "shop" }]]);
    // The connection's own editor session, in no database of its own, where the package refuses the statement; granted
    // no words, it is answered in Studio's sentence naming the execute.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const own = await post("query", { connection, sql: "SELECT 1" });
      expect(own.status).toBe(500);
      expect((own.body as { error: string }).error).toMatch(/^The provider package's execute failed \(.+\)/);
      expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's execute failed"]);
    } finally {
      error.mockRestore();
    }
    // The catalog's session was admitted on the server session's listing; the connection's own session names no
    // database and is no server session.
    expect(opened(opens)).toEqual([
      [true, undefined],
      [false, "shop"],
      [false, undefined],
    ]);
  });

  test("a transaction begun in a catalog runs its statements there", async () => {
    const { calls } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    for (const body of [{ action: "begin" }, { action: "query", sql: "SELECT 1" }, { action: "commit" }] as Record<
      string,
      unknown
    >[]) {
      const answer = await post("transaction", { connection, catalog: "crm", ...body });
      expect([body.action, answer.status]).toEqual([body.action, 200]);
    }
    expect(
      reached(calls, "transaction", "execute").map(([name, database, request]) => [
        name,
        database,
        (request as { action?: string }).action ?? "statement",
      ]),
    ).toEqual([
      ["transaction", "crm", "state"],
      ["transaction", "crm", "begin"],
      ["transaction", "crm", "state"],
      ["execute", "crm", "statement"],
      ["transaction", "crm", "state"],
      ["transaction", "crm", "commit"],
    ]);
  });

  test("a monitoring read and a maintenance run naming a catalog run there, a kill naming none on the connection's own session", async () => {
    const { opens, calls } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    for (const [route, body] of [
      ["monitoring", { connection, catalog: "shop" }],
      ["health", { connection, catalog: "shop" }],
      ["pool-stats", { connection, catalog: "shop" }],
      ["maintenance", { connection, catalog: "shop", type: "vacuum" }],
      ["maintenance", { connection, type: "kill", target: "4242" }],
    ] as const) {
      const answer = await post(route, body);
      expect([route, answer.status]).toEqual([route, 200]);
    }
    expect(reached(calls, "panel", "health", "poolStats", "run").map(([name, database]) => [name, database])).toEqual([
      ["panel", "shop"],
      ["health", "shop"],
      ["poolStats", "shop"],
      ["run", "shop"],
      ["run", undefined],
    ]);
    expect(opened(opens)).toEqual([
      [true, undefined],
      [false, "shop"],
      [false, undefined],
    ]);
  });

  test("a catalog on a connection that names its own database is refused, not-sent", async () => {
    const { opens } = routedServerHooks(ROUTED, DATABASES);
    const sentence = `This ${ROUTED} connection runs every request in its own database and cannot run one in "crm": it names its own database`;
    for (const fields of [{ database: "shop" }, { connectionString: "acme://server.local/shop" }]) {
      const connection = serverConnection(ROUTED, fields);
      for (const [route, body] of [
        ["query", { connection, sql: "SELECT 1", catalog: "crm" }],
        ["transaction", { connection, action: "begin", catalog: "crm" }],
        ["monitoring", { connection, catalog: "crm" }],
        ["maintenance", { connection, catalog: "crm", type: "vacuum" }],
      ] as const) {
        const answer = await post(route, body);
        expect([route, answer.status, answer.body]).toEqual([
          route,
          400,
          expect.objectContaining({ error: sentence, outcome: "not-sent" }),
        ]);
      }
    }
    expect(opens).toEqual([]);
  });
});

describe("a cancel on a server-level connection", () => {
  test("a cancel reaches a run in a catalog's session", async () => {
    const { calls } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    const queryId = `q-${randomUUID()}`;
    const ran = await post("query", { connection, sql: "SELECT 1", catalog: "shop", queryId });
    expect(ran.status).toBe(200);
    expect(await post("cancel", { connection, queryId })).toEqual({ status: 200, body: { cancelled: true } });
    // The cancel was sent to the connection's own editor session, opened for it, and to the cached session of shop.
    expect(reached(calls, "cancel")).toEqual([
      ["cancel", undefined, { runId: queryId }],
      ["cancel", "shop", { runId: queryId }],
    ]);
  });

  test("a cancel never reaches another owner's catalog session, and opens no catalog session", async () => {
    const { opens, calls, runs } = routedServerHooks(ROUTED, DATABASES);
    const connection = serverConnection(ROUTED);
    // Another owner's session of shop, holding a run under the id the cancel names.
    const queryId = `q-${randomUUID()}`;
    await factory.getOrCreateCatalogSession(
      connection as unknown as EngineConnection,
      routed,
      { ...ADMIN, owner: `owner-${randomUUID()}`, ownerPoolMax: 3 },
      "shop",
    );
    const theirs = opens.filter((open) => openedDatabase(open) === "shop");
    expect(theirs).toHaveLength(1);
    runs.set((theirs[0] as PlantedOpen).handle.id, new Set([queryId]));

    expect(await post("cancel", { connection, queryId })).toEqual({ status: 200, body: { cancelled: false } });
    // Only the caller's own editor session was opened, in no database, and the cancel reached it alone.
    expect(opened(opens)).toEqual([
      [true, undefined],
      [false, "shop"],
      [false, undefined],
    ]);
    expect(reached(calls, "cancel")).toEqual([["cancel", undefined, { runId: queryId }]]);
  });
});
