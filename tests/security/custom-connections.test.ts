import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import * as realAuth from "@/lib/auth";
import {
  FakePackageProvider,
  fakePackageCatalog,
  PACKAGE_STAND_IN,
  resetFakePackage,
} from "../helpers/fake-package-provider";
import { discoverRoutes } from "./helpers/discover-routes";
import { PROVIDER_OPENERS, ROUTE_HELPER_OPENERS } from "./helpers/provider-openers";

/**
 * Threat: a signed-in account opening a connection to a host the operator never seeded.
 *
 * Studio connects from wherever it runs. Deployed on an overlay network it shares with other
 * services, a connection a user types in reaches every one of them by service name: a platform's
 * own database, its control plane, anything listening. `ALLOW_CUSTOM_CONNECTIONS=false` is the
 * operator's answer, and this file proves it is a server rule and not a hidden button: every route
 * that builds a database provider refuses a connection the caller supplied, before any provider is
 * built, while a seed keeps opening.
 *
 * Every route.ts under src/app/api is enumerated from disk, like `route-auth.test.ts` does, so a
 * provider-building route added anywhere in the API tree later is red here by default instead of
 * silently exempt. A route under src/app/api/db is sent a caller's connection and must refuse it;
 * one there that builds no provider needs an entry below with its reason. A route anywhere else
 * whose own source calls a provider builder fails the census until it is listed below with the
 * reason a caller's connection cannot reach the factory through it, and the modules under src/lib
 * that build a provider outside the factory are pinned to a known set the same way.
 *
 * A route or module builds a provider when its source calls a provider opener: PROVIDER_OPENERS in
 * tests/security/helpers/provider-openers.ts lists every exported function under src/lib/db,
 * src/lib/provider-host and src/lib/ssh that opens a provider, a package session or an SSH tunnel for
 * a connection its caller hands it, and tests/security/kubernetes-access-callers.test.ts gates the same list and holds it complete. In a
 * route, the src/lib/api helpers ROUTE_HELPER_OPENERS lists beside it count too; the helpers of ROUTE_HELPER_LOOKUPS
 * there do not, since each only looks up a session the cache already holds. The planted cases in the census section
 * plant a route and a src/lib module that call each opener and expect this census to fail on them.
 *
 * This census matches an opener's name followed by a call in the comment-stripped source, so it
 * sees a call by that name only. The Kubernetes access caller census reads the import forms, and it
 * is the one that sees an opener imported under another name, called with type arguments, taken
 * as a value or re-exported under another name; no form passes both.
 *
 * The detector is the fake package's own count: the connection is of the engine the fake package
 * provider of tests/helpers/fake-package-provider.ts serves, so every session the factory opens for
 * it is one of the fake's, counted from the start of each case, and the databases those sessions
 * connected to are a second witness. The control at the bottom proves the detector sees a build, so
 * a zero above it is a measurement and not a blind spot.
 *
 * The agent runtime and the MCP endpoint are not sent a connection here because neither accepts
 * one at all: an agent run is opened on a connection id and refuses an inline connection with 400
 * (`tests/api/agent/runs.test.ts`), which PROVIDER_ROUTES_OUTSIDE_DB records for the catalog it
 * admits, and an MCP tool reaches only the listing `src/lib/mcp/context.ts` builds: the seeds that
 * opted in, and the caller's own stored connections ticked for MCP, which are listed only while
 * custom connections are on (`ownConnectionsAvailability`). What each of the two opens is pinned by
 * its own tests and by the Kubernetes access caller census.
 */

const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => ({
  role: "admin",
  username: "admin",
}));

// Before any route loads the factory, so a provider it builds for the stand-in's type is the fake.
beforeAll(async () => installServerCatalog(await fakePackageCatalog()));
afterAll(forgetServerCatalog);

// Spread over the real module: a partial replacement stays installed process-wide and breaks the
// next importer of an export this one forgot. An admin session, so the admin-only routes reach
// their connection handling too.
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));

const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { resetCache } = await import("@/lib/seed");
const { CUSTOM_CONNECTIONS_DISABLED_MESSAGE } = await import("@/lib/config/custom-connections");

/** The body every route answers a refused connection with, beside `statusCode: 403`. */
const REFUSAL = { error: CUSTOM_CONNECTIONS_DISABLED_MESSAGE, code: "CUSTOM_CONNECTIONS_DISABLED" };

const SRC_DIR = join(import.meta.dir, "..", "..", "src");
const API_DIR = join(SRC_DIR, "app", "api");
const LIB_DIR = join(SRC_DIR, "lib");
const DB_API_DIR = join(API_DIR, "db");
const DB_ROUTES = discoverRoutes(DB_API_DIR);

/** Routes under src/app/api/db that build no provider, each with its reason. */
const ROUTES_THAT_BUILD_NO_PROVIDER: Record<string, string> = {
  disconnect:
    "closes a provider already in the cache and never builds one; it resolves a connection the caller supplies only to name the cache entries it closes, so while custom connections are off it is refused there with the same 403 (tests/api/db/disconnect.test.ts)",
};

/** The two routes that also read a bare connection object as the whole body. */
const ACCEPTS_A_BARE_CONNECTION = new Set(["provider-meta", "test-connection"]);

const PROVIDER_ROUTES = DB_ROUTES.filter(([key]) => !(key in ROUTES_THAT_BUILD_NO_PROVIDER));

/**
 * Routes outside src/app/api/db whose own source calls a provider builder, each with the reason a
 * connection the caller supplies never reaches the factory through it.
 */
const PROVIDER_ROUTES_OUTSIDE_DB: Record<string, string> = {
  "admin/fleet-health":
    "resolves every item through resolveServedConnection before the factory sees it; the fleet health case below sends it a caller's connection",
  "agent/containers":
    "answerContainerLists (src/lib/api/agent-container-lists.ts) lists only on the connection it resolved from the request's connectionId through resolveServedConnection, and refuses a connection supplied inline with 400 before it resolves anything (tests/api/agent/containers.test.ts)",
  "agent/containers/counts":
    "answerContainerCounts (src/lib/api/agent-container-lists.ts) counts only on the connection it resolved from the request's connectionId through resolveServedConnection, and refuses a connection supplied inline with 400 before it resolves anything (tests/api/agent/containers.test.ts)",
  "agent/runs":
    "admits a run's catalog through admitAgentDatabase only on the connection it resolved from the request's connectionId through resolveServedConnection, and refuses a connection supplied inline with 400 before it resolves anything (tests/api/agent/runs.test.ts)",
};

/**
 * Modules under src/lib, outside the factory in src/lib/db, that build a provider, each with where
 * its connection comes from. Paths are relative to src/lib.
 */
const PROVIDER_MODULES_IN_LIB: Record<string, string> = {
  "api/agent-database.ts":
    "admitAgentDatabase admits a catalog on the connection its caller hands it, and its callers, POST /api/agent/runs and the two container routes of the agent (tests/security/kubernetes-access-callers.test.ts), resolved it through resolveServedConnection first",
  "api/editor-provider.ts":
    "its helpers in ROUTE_HELPER_OPENERS build for the connection their caller hands them, and REVIEWED_CALLERS in tests/security/kubernetes-access-callers.test.ts lists every caller of each with where its connection comes from: resolveServedConnection, or MCP's own listing (src/lib/mcp/context.ts): the seeds that opted in and the caller's own stored connections ticked for MCP, which ownConnectionsAvailability keeps off while custom connections are off or the access review is on",
  "api/one-shot-session.ts":
    "withOneShotSession opens the connection its caller hands it, and its callers are testConnection and connectionContainers (tests/security/kubernetes-access-callers.test.ts), whose one caller each in src is POST /api/db/test-connection (pinned by the caller test below) and POST /api/db/connection-containers, which resolved it through resolveServedConnection first",
  "provider-host/library-admission.ts":
    "the published library's entry points open the connection an embedder hands them through its session-backed providers, after the library's admission, with no Studio session; nothing in the app imports it (tests/security/kubernetes-access-callers.test.ts)",
  "provider-host/open-engine.ts":
    "openEngine, the one open function, opens a package session through openContractSession for the connection its caller hands it, and its callers are the factory's opens in src/lib/db (tests/security/kubernetes-access-callers.test.ts)",
  "provider-host/session-backed-provider.ts":
    "the published library's session-backed provider opens the connection an embedder hands it, with no Studio session; nothing in the app imports it (tests/security/kubernetes-access-callers.test.ts)",
};

/**
 * Every function that opens a provider or a package session for the connection its caller hands it, from
 * PROVIDER_OPENERS (tests/security/helpers/provider-openers.ts), which the Kubernetes access caller census gates too.
 */
const PROVIDER_BUILDERS = [...new Set(Object.values(PROVIDER_OPENERS).flat())];

/** In a route, a call of a src/lib/api helper that opens, from ROUTE_HELPER_OPENERS beside them, builds too. */
const ROUTE_BUILDS = new RegExp(
  `\\b(${[...PROVIDER_BUILDERS, ...Object.values(ROUTE_HELPER_OPENERS).flat()].join("|")})\\s*\\(`,
);

/**
 * In src/lib, where `handleObjectRequest` is declared, only the openers count, and an opener's own declaration is no
 * call of it.
 */
const LIB_BUILDS = new RegExp(`(?<!\\bfunction\\s+)\\b(${PROVIDER_BUILDERS.join("|")})\\s*\\(`);

/** Blanks out comments the way `route-auth.test.ts` does, so a mention in prose is not a call. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function calls(file: string, pattern: RegExp): boolean {
  return pattern.test(withoutComments(readFileSync(file, "utf8")));
}

/** Every route.ts under src/app/api, by its route key, with its text. */
const API_ROUTES: ReadonlyMap<string, string> = new Map(
  discoverRoutes(API_DIR).map(([key]) => [key, readFileSync(join(API_DIR, key, "route.ts"), "utf8")]),
);

/** Every TypeScript module under src/lib outside the factory's src/lib/db, by its path relative to src/lib, with its text. */
const LIB_MODULES: ReadonlyMap<string, string> = new Map(
  readdirSync(LIB_DIR, { recursive: true })
    .map((path) => String(path).split(sep).join("/"))
    .filter((path) => /\.tsx?$/.test(path) && !path.startsWith("db/"))
    .map((path) => [path, readFileSync(join(LIB_DIR, path), "utf8")]),
);

/**
 * What the census of the API tree finds wrong in `routes` (route key -> route.ts text): a route outside src/app/api/db
 * whose source calls a provider builder and is not in PROVIDER_ROUTES_OUTSIDE_DB, a db route exempted as building no
 * provider that calls one, and a stale or unexplained entry of PROVIDER_ROUTES_OUTSIDE_DB.
 */
function routeCensus(routes: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  const builders = [...routes].filter(([, source]) => ROUTE_BUILDS.test(withoutComments(source))).map(([key]) => key);

  for (const key of builders) {
    if (key.startsWith("db/")) {
      if (key.slice("db/".length) in ROUTES_THAT_BUILD_NO_PROVIDER) {
        problems.push(`"${key}" is exempted as building no provider, but its route.ts calls a provider builder`);
      }
    } else if (!(key in PROVIDER_ROUTES_OUTSIDE_DB)) {
      problems.push(
        `"${key}" builds a database provider outside src/app/api/db: resolve its connection through resolveServedConnection, add a case above that sends it a caller's connection, and record the reason in PROVIDER_ROUTES_OUTSIDE_DB`,
      );
    }
  }
  for (const [key, reason] of Object.entries(PROVIDER_ROUTES_OUTSIDE_DB)) {
    if (!builders.includes(key)) {
      problems.push(`"${key}" is listed in PROVIDER_ROUTES_OUTSIDE_DB but no longer builds a provider: drop its entry`);
    }
    if (reason.length <= 20) problems.push(`"${key}" in PROVIDER_ROUTES_OUTSIDE_DB needs a reason`);
  }
  return problems;
}

/** The modules among `modules` (path relative to src/lib -> text) that call a provider opener, sorted. */
function libBuilders(modules: ReadonlyMap<string, string>): string[] {
  return [...modules]
    .filter(([, source]) => LIB_BUILDS.test(withoutComments(source)))
    .map(([path]) => path)
    .sort();
}

const scratch = mkdtempSync(join(tmpdir(), "libredb-custom-connections-"));

/**
 * A connection that would really open if anything let it through: the factory opens the fake package session for it,
 * and a refused request that reached a provider would leave its database among the ones the fake connected to.
 */
const CUSTOM_CONNECTION = {
  id: "custom-target",
  name: "Custom target",
  type: PACKAGE_STAND_IN.type,
  database: "refused",
  createdAt: "2026-10-04T00:00:00.000Z",
};

/** The database of every fake package session that connected, in order. */
const connectedDatabases: string[] = [];
const fakeConnect = FakePackageProvider.prototype.connect;
FakePackageProvider.prototype.connect = async function (this: FakePackageProvider) {
  connectedDatabases.push(this.database);
  return fakeConnect.call(this);
};

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** How many sessions the fake package opened since the case began: the file forgets them before each case. */
function sessionsOpened(): number {
  return FakePackageProvider.opened.length;
}
beforeEach(resetFakePackage);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

// Test Connection and fleet health read health through the process's host core (src/lib/provider-host/instance.ts), so
// this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

describe("control 0.7: with ALLOW_CUSTOM_CONNECTIONS=false, no route builds a provider from a connection the caller supplied", () => {
  beforeEach(() => {
    clearRateLimitState();
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
  });

  afterEach(() => {
    delete process.env.ALLOW_CUSTOM_CONNECTIONS;
  });

  // A listing bug that found nothing would make every test below pass vacuously.
  test("the enumeration finds at least today's 22 provider-building routes under src/app/api/db", () => {
    expect(PROVIDER_ROUTES.length).toBeGreaterThanOrEqual(22);
  });

  test("every exemption names a route that exists and carries a reason", () => {
    for (const [key, reason] of Object.entries(ROUTES_THAT_BUILD_NO_PROVIDER)) {
      expect(DB_ROUTES.some(([routeKey]) => routeKey === key)).toBe(true);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  for (const [route, load] of PROVIDER_ROUTES) {
    test(`POST /api/db/${route} answers 403 with the operator's sentence and builds nothing`, async () => {
      const { POST } = await load();
      if (typeof POST !== "function") {
        throw new Error(`"db/${route}" builds a provider but exports no POST - exempt it with a reason or add one`);
      }
      const bodies: unknown[] = [{ connection: CUSTOM_CONNECTION }];
      if (ACCEPTS_A_BARE_CONNECTION.has(route)) bodies.push(CUSTOM_CONNECTION);

      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const answers = await Promise.all(bodies.map((body) => POST(post(`db/${route}`, body) as never)));
        const refusals = await Promise.all(answers.map(async (res) => (await res.json()) as Record<string, unknown>));

        expect(answers.map((res) => res.status)).toEqual(bodies.map(() => 403));
        // The code is what a client tells this refusal apart by: the role filter's 403 says AUTH_ERROR.
        expect(refusals).toEqual(bodies.map(() => expect.objectContaining(REFUSAL)));
        expect(sessionsOpened()).toBe(0);
      } finally {
        log.mockRestore();
      }
    });
  }

  test("POST /api/admin/fleet-health reports the connection as refused, beside the rest, and builds nothing", async () => {
    const { POST } = await import("@/app/api/admin/fleet-health/route");
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await POST(post("admin/fleet-health", { connections: [CUSTOM_CONNECTION] }));
      const data = (await res.json()) as { results: { connectionId: string; status: string; error?: string }[] };

      expect(res.status).toBe(200);
      expect(data.results).toEqual([
        expect.objectContaining({
          connectionId: "custom-target",
          status: "error",
          error: CUSTOM_CONNECTIONS_DISABLED_MESSAGE,
        }),
      ]);
      expect(sessionsOpened()).toBe(0);
    } finally {
      log.mockRestore();
    }
  });

  test("and the provider the refused connection named was never connected", () => {
    expect(connectedDatabases).toEqual([]);
  });
});

describe("control 0.7: the census reaches the whole API tree, not only src/app/api/db", () => {
  test("a route outside src/app/api/db builds a provider only with a recorded reason, and the db exemptions build none", () => {
    expect(routeCensus(API_ROUTES)).toEqual([]);
  });

  test("outside the factory, only the known src/lib modules build a provider", () => {
    // A new name here is a module that builds a provider from a connection nobody has classified.
    expect(libBuilders(LIB_MODULES)).toEqual(Object.keys(PROVIDER_MODULES_IN_LIB).sort());
  });

  /** What the route census answers the planted route `name` outside src/app/api/db that builds a provider. */
  const plantedProblem = (name: string): string =>
    `"${name}" builds a database provider outside src/app/api/db: resolve its connection through resolveServedConnection, add a case above that sends it a caller's connection, and record the reason in PROVIDER_ROUTES_OUTSIDE_DB`;

  /** For each opener the lists name, a source that calls it with its request's connection, under a name of its own. */
  const plantedCallers = (lists: Readonly<Record<string, readonly string[]>>): (readonly [string, string])[] =>
    Object.entries(lists).flatMap(([origin, openers], file) =>
      openers.map((fn) => {
        const source = [
          `import { ${fn} } from "@/${origin.slice("src/".length, -".ts".length)}";`,
          "export async function POST(req: Request) {",
          "  const { connection } = await req.json();",
          `  return Response.json(await ${fn}(connection));`,
          "}",
        ].join("\n");
        return [`probe-${file}-${fn}`, source] as const;
      }),
    );

  test("the src/lib detector reads an opener's own declaration as no call of it", () => {
    expect(LIB_BUILDS.test("export async function openContractSession(impl, ctx) {}")).toBe(false);
    expect(LIB_BUILDS.test("const record = await openContractSession(impl, ctx);")).toBe(true);
  });

  test("a planted route that opens a provider for its request's connection through cachedSessionBackedProvider fails the census", () => {
    const route = [
      'import { cachedSessionBackedProvider } from "@/lib/provider-host/session-backed-provider";',
      'import { servedEngineRecord } from "@/lib/db/server-catalog";',
      "export async function POST(req: Request) {",
      "  const { connection } = await req.json();",
      "  const provider = await cachedSessionBackedProvider(connection, servedEngineRecord(connection.type), {});",
      "  return Response.json(await provider.getHealth());",
      "}",
    ].join("\n");

    expect(routeCensus(new Map([...API_ROUTES, ["probe-schema", route]]))).toEqual([plantedProblem("probe-schema")]);
  });

  test("a planted route or src/lib module that calls any provider opener fails the census", () => {
    // Planted together: a census reads the whole tree, so one census for each opener would read it that many times.
    const planted = plantedCallers(PROVIDER_OPENERS);
    const modules = planted.map(([name, source]) => [`census-probe/${name}.ts`, source] as const);

    expect(routeCensus(new Map([...API_ROUTES, ...planted]))).toEqual(planted.map(([name]) => plantedProblem(name)));
    expect(libBuilders(new Map([...LIB_MODULES, ...modules]))).toEqual(
      [...Object.keys(PROVIDER_MODULES_IN_LIB), ...modules.map(([path]) => path)].sort(),
    );
  });

  test("a planted route outside src/app/api/db that opens through any src/lib/api helper fails the census", () => {
    const planted = plantedCallers(ROUTE_HELPER_OPENERS);

    expect(routeCensus(new Map([...API_ROUTES, ...planted]))).toEqual(planted.map(([name]) => plantedProblem(name)));
  });

  test("the route detector sees a route that builds only through testConnection", () => {
    const route = 'return Response.json(await testConnection(body.connection, context, "api/x"));';

    expect(ROUTE_BUILDS.test(withoutComments(route))).toBe(true);
  });

  test("the route detector sees a route that builds only through the metadata session", () => {
    const routes = [
      "const opened = await metadataMaintenanceOpening(guard.session, connection, engine, catalog);",
      "const entry = await getOrCreateMetadataSession(resolved, engine, execution);",
      "const target = await metadataMonitoringTarget(guard.session, connection, engine, requestCatalog(body));",
    ];

    expect(routes.map((route) => ROUTE_BUILDS.test(withoutComments(route)))).toEqual([true, true, true]);
  });

  test("testConnection has one caller in src, the db/test-connection route its exemption names", () => {
    const callers = readdirSync(SRC_DIR, { recursive: true })
      .map((path) => String(path).split(sep).join("/"))
      .filter((path) => /\.tsx?$/.test(path) && path !== "lib/api/test-connection.ts")
      .filter((path) => calls(join(SRC_DIR, path), /\btestConnection\s*\(/))
      .sort();

    // A new caller hands testConnection a connection the census has not seen resolved: route it
    // through resolveServedConnection, add a case that sends it a caller's connection, and say so above.
    expect(callers).toEqual(["app/api/db/test-connection/route.ts"]);
  });
});

describe("the controls: the detector sees a build, and a seed still opens", () => {
  const seedFile = join(scratch, "seed-connections.json");
  const originalSeedPath = process.env.SEED_CONFIG_PATH;
  const originalSeedTtl = process.env.SEED_CACHE_TTL_MS;

  beforeEach(() => {
    clearRateLimitState();
    connectedDatabases.length = 0;
  });

  afterEach(() => {
    delete process.env.ALLOW_CUSTOM_CONNECTIONS;
    if (originalSeedPath === undefined) delete process.env.SEED_CONFIG_PATH;
    else process.env.SEED_CONFIG_PATH = originalSeedPath;
    if (originalSeedTtl === undefined) delete process.env.SEED_CACHE_TTL_MS;
    else process.env.SEED_CACHE_TTL_MS = originalSeedTtl;
    resetCache();
  });

  test("with the switch unset, the same kind of connection is built and tested", async () => {
    const { POST } = await import("@/app/api/db/test-connection/route");
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await POST(post("db/test-connection", { ...CUSTOM_CONNECTION, database: "allowed" }) as never);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        success: true,
        message: "Connection successful",
        latency: expect.any(Number),
      });
      expect(sessionsOpened()).toBe(1);
      expect(connectedDatabases).toEqual(["allowed"]);
    } finally {
      log.mockRestore();
    }
  });

  test("with the switch off, a seed opens by its id and as an unmanaged seed's edited copy", async () => {
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "shop",
            name: "Shop",
            type: PACKAGE_STAND_IN.type,
            database: "shop",
            roles: ["admin"],
            managed: false,
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    process.env.SEED_CACHE_TTL_MS = "0";
    resetCache();
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
    const { POST } = await import("@/app/api/db/test-connection/route");

    const byId = await POST(post("db/test-connection", { connectionId: "seed:shop" }) as never);
    // The copy keeps the seed's id, so the server resolves the seed and ignores the copy's own database: nothing
    // connects to `elsewhere`.
    const editedCopy = await POST(
      post("db/test-connection", {
        connection: { ...CUSTOM_CONNECTION, id: "seed:shop", name: "My edited copy", database: "elsewhere" },
      }) as never,
    );

    expect(byId.status).toBe(200);
    expect(((await byId.json()) as { success?: boolean }).success).toBe(true);
    expect(editedCopy.status).toBe(200);
    expect(((await editedCopy.json()) as { success?: boolean }).success).toBe(true);
    expect(connectedDatabases).toEqual(["shop", "shop"]);
  });
});
