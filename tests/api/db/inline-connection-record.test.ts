import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as realAuth from "@/lib/auth";
import { ALL_ROUTES, CONNECTION_ROUTES } from "../../security/helpers/provider-routes";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackageOver } from "../../helpers/committed-package-catalog";
import { createMockProvider, mockProviderImpl } from "../../helpers/mock-provider";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

/** The sessions the file's package opened: the detector of a build. */
let opened = 0;
// PostgreSQL, the connection type the cases here name, is served by its committed provider package (#3177), its
// implementation the provider double's (tests/helpers/mock-provider.ts), each open counted: a package's session is
// what a route builds for a connection since LibreDB, the last legacy engine, moved into its provider package (#3182).
const doubleImpl = mockProviderImpl(createMockProvider());
const fileCatalogValue = await servingCommittedPackageOver("provider-postgres", {
  ...doubleImpl,
  open: (ctx: Parameters<typeof doubleImpl.open>[0]) => {
    opened += 1;
    return doubleImpl.open(ctx);
  },
} as never);
beforeAll(() => installServerCatalog(fileCatalogValue));
// The control's open runs through the process's host core, so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
afterAll(forgetServerCatalog);

/**
 * An inline connection whose `type` is missing, empty or not a string, or a string that names no provider, is answered
 * 400 PROVIDER_UNKNOWN with the sentence that names its type (FND-1), and one whose `name` is present and not a
 * string, `null` included, is answered 400 CONFIG_ERROR, "Valid connection configuration is required", by every route
 * that resolves a caller's connection, before any provider is built.
 *
 * Measured on 2026-11-04 on the production server (Node 24) before the change, with an inline record sent to every
 * route below. A type of `5`, or a name of `5` or an object, answered 500 `INTERNAL_ERROR`, "e.replace is not a
 * function", on every route but the statement analysis, which refused it, and the disconnect route, which answered 200.
 * A missing or `null` type answered 500 with the runtime's own TypeError ("Cannot read properties of undefined (reading
 * 'length')") on the query, multi-query, transaction, cancel, pool-stats, profile and both maintenance routes, and 500
 * "Failed to disconnect" on the disconnect route; the health, monitoring, provider-meta, object and key-scan routes
 * refused it in this sentence without a code, and the test-connection route in a sentence of its own. An empty type
 * answered the factory's "Unknown database type" on the routes without a check of their own, and a `null` name was
 * built as a connection with no name everywhere but the statement analysis. The fleet health check reported the
 * runtime's TypeError as the item's error. Until FND-1 every type refusal was the CONFIG_ERROR sentence above, and a
 * string type that names no provider, such as "acmefoo", passed this check and was built by the factory before its
 * default branch refused it.
 *
 * The routes are the connection route inventory, `CONNECTION_ROUTES` in tests/security/helpers/provider-routes.ts,
 * which tests/security/governance-grants.test.ts holds equal to every provider route that passes its request body to
 * `resolveServedConnection`, so a route added there is sent these records too. `POST /api/db/disconnect`, which
 * resolves a record of the caller's own only to name the cache entries it removes, `POST /api/db/connection-containers`,
 * which takes no stored connection, and `POST /api/admin/fleet-health`, which resolves each item of its list and reports
 * a refusal as that item's error, are sent them beside the inventory.
 *
 * Only the session reader is replaced, with an admin session, so the admin-only routes reach their connection handling
 * too. `resolveServedConnection` and the factory are the real ones. A provider is counted where it is built, by the
 * package's open of a session, as tests/security/custom-connections.test.ts counts it, and the control at the end sees
 * that open for a well-formed record. The legacy adapter's `[DB] Creating <type> provider` line counted it before
 * LibreDB, the last legacy engine, moved into its provider package (#3182).
 */

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }));

// Spread over the real module: a partial replacement stays installed process-wide and breaks the next importer of an
// export this one forgot.
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } =
  await import("@/lib/db/type-id-sentences");

const SENTENCE = "Valid connection configuration is required";
const REFUSAL = { status: 400, body: { error: SENTENCE, code: "CONFIG_ERROR", statusCode: 400 } };

/** A record of the caller's own that would reach a server if anything let it through: nothing listens on port 1. */
const RECORD = { id: "user-probe", host: "127.0.0.1", port: 1, user: "u", password: "p", database: "d" };

/** A record whose type names no provider, and the sentence its refusal carries. */
const NO_PROVIDER: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
  ["no type", { ...RECORD, name: "Probe" }, ABSENT_TYPE_SENTENCE],
  ["an empty type", { ...RECORD, name: "Probe", type: "" }, ABSENT_TYPE_SENTENCE],
  ["a type that is a number", { ...RECORD, name: "Probe", type: 5 }, MALFORMED_TYPE_SENTENCE],
  ["a type that is null", { ...RECORD, name: "Probe", type: null }, ABSENT_TYPE_SENTENCE],
  ["an unknown type", { ...RECORD, name: "Probe", type: "acmefoo" }, unknownTypeSentence("acmefoo")],
  [
    "a prototype key as its type",
    { ...RECORD, name: "Probe", type: "constructor" },
    unknownTypeSentence("constructor"),
  ],
];

const providerUnknown = (sentence: string) => ({
  status: 400,
  body: { error: sentence, code: "PROVIDER_UNKNOWN", statusCode: 400, kind: "unknown-provider", outcome: "unknown" },
});

const MALFORMED: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["a name that is a number", { ...RECORD, type: "postgres", name: 5 }],
  ["a name that is an object", { ...RECORD, type: "postgres", name: { first: "orders" } }],
  ["a name that is null", { ...RECORD, type: "postgres", name: null }],
];

/** The two routes that also read a bare connection object as the whole body. */
const ACCEPTS_A_BARE_CONNECTION = new Set(["db/provider-meta", "db/test-connection"]);

/** The inventory, and the two routes that resolve a record of the caller's own without being in it. */
const ROUTES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  ...CONNECTION_ROUTES,
  "db/connection-containers": {},
  "db/disconnect": {},
};

const ROUTE_MODULES = new Map(ALL_ROUTES);

type Handler = (request: Request) => Promise<Response>;

async function postHandler(route: string): Promise<Handler> {
  const load = ROUTE_MODULES.get(route);
  if (load === undefined) throw new Error(`"${route}" is not a route`);
  const { POST } = await load();
  if (typeof POST !== "function") throw new Error(`"${route}" exports no POST`);
  return POST as unknown as Handler;
}

async function answer(route: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const handler = await postHandler(route);
  const response = await handler(
    new Request(`http://localhost/api/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as unknown };
}

/** The bodies a route is sent one record in: beside its own fields, and for two routes as the whole body. */
function bodiesFor(route: string, record: Record<string, unknown>): unknown[] {
  const bodies: unknown[] = [{ ...ROUTES[route], connection: record }];
  if (ACCEPTS_A_BARE_CONNECTION.has(route)) bodies.push(record);
  return bodies;
}

/** Runs `work`, and answers what it answered and how many sessions the file's package opened while it ran. */
async function counted<T>(work: () => Promise<T>): Promise<{ result: T; built: number }> {
  const before = opened;
  const result = await work();
  return { result, built: opened - before };
}

const previousCustomConnections = process.env.ALLOW_CUSTOM_CONNECTIONS;
const previousGovernanceSource = process.env.GOVERNANCE_SOURCE;

beforeAll(() => {
  // Custom connections on and governance off, the defaults, so an inline record reaches the record checks.
  delete process.env.ALLOW_CUSTOM_CONNECTIONS;
  delete process.env.GOVERNANCE_SOURCE;
});

afterAll(() => {
  if (previousCustomConnections !== undefined) process.env.ALLOW_CUSTOM_CONNECTIONS = previousCustomConnections;
  if (previousGovernanceSource !== undefined) process.env.GOVERNANCE_SOURCE = previousGovernanceSource;
});

beforeEach(() => {
  clearRateLimitState();
});

describe("the routes this file sends a record to", () => {
  // A listing bug that found nothing would make every route test below pass vacuously.
  test("are at least today's 23 connection routes and the two routes beside them", () => {
    expect(Object.keys(ROUTES).length).toBeGreaterThanOrEqual(25);
    for (const route of Object.keys(ROUTES)) expect(ROUTE_MODULES.has(route)).toBe(true);
  });
});

for (const route of Object.keys(ROUTES)) {
  describe(`POST /api/${route}`, () => {
    test.each(NO_PROVIDER)(
      "answers an inline connection with %s 400 PROVIDER_UNKNOWN, and builds nothing",
      async (_label, record, sentence) => {
        const { result, built } = await counted(() =>
          Promise.all(bodiesFor(route, record).map((body) => answer(route, body))),
        );

        expect(result).toEqual(bodiesFor(route, record).map(() => providerUnknown(sentence)));
        expect(built).toBe(0);
      },
    );

    test.each(MALFORMED)(
      "answers an inline connection with %s 400 CONFIG_ERROR, and builds nothing",
      async (_label, record) => {
        const { result, built } = await counted(() =>
          Promise.all(bodiesFor(route, record).map((body) => answer(route, body))),
        );

        expect(result).toEqual(bodiesFor(route, record).map(() => REFUSAL));
        expect(built).toBe(0);
      },
    );
  });
}

// The disconnect route reads the record's id before it resolves anything, and resolves a record only without governance
// and only for an id outside `seed:`, so the refusal above reaches it only there.
describe("POST /api/db/disconnect, where the record check does not reach", () => {
  test.each<[string, unknown]>([
    ["a string", "postgres"],
    ["a number", 5],
    ["an array", ["postgres"]],
    ["a record with no id", { host: "127.0.0.1", port: 1, name: "Probe", type: 5 }],
  ])("answers a connection that is %s in its own envelope, and builds nothing", async (_label, connection) => {
    const { result, built } = await counted(() => answer("db/disconnect", { connection }));

    expect(result).toEqual({
      status: 400,
      body: { success: false, error: "Either connection or connectionId is required" },
    });
    expect(built).toBe(0);
  });

  test.each([...NO_PROVIDER.map(([label, record]) => [label, record] as const), ...MALFORMED])(
    "under governance removes the caller's providers of a record with %s without reading it",
    async (_label, record) => {
      process.env.GOVERNANCE_SOURCE = "postgres";
      mockGetSession.mockImplementation(async () => ({
        role: "admin",
        username: "admin",
        idpSubject: "admin-subject",
        idpIssuer: "https://idp.example.test",
      }));
      try {
        const { result, built } = await counted(() => answer("db/disconnect", { connection: record }));

        expect(result).toEqual({ status: 200, body: { success: true } });
        expect(built).toBe(0);
      } finally {
        delete process.env.GOVERNANCE_SOURCE;
        mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
      }
    },
  );
});

describe("POST /api/admin/fleet-health", () => {
  test.each(NO_PROVIDER)(
    "reports an inline connection with %s as that item's refusal, naming its type, and builds nothing",
    async (_label, record, sentence) => {
      const { result, built } = await counted(() => answer("admin/fleet-health", { connections: [record] }));

      expect(result.status).toBe(200);
      expect((result.body as { results: unknown[] }).results).toEqual([
        expect.objectContaining({ connectionId: "user-probe", status: "error", error: sentence }),
      ]);
      expect(built).toBe(0);
    },
  );

  test.each(MALFORMED)(
    "reports an inline connection with %s as that item's refusal, and builds nothing",
    async (_label, record) => {
      const { result, built } = await counted(() => answer("admin/fleet-health", { connections: [record] }));

      expect(result.status).toBe(200);
      expect((result.body as { results: unknown[] }).results).toEqual([
        expect.objectContaining({ connectionId: "user-probe", status: "error", error: SENTENCE }),
      ]);
      expect(built).toBe(0);
    },
  );
});

describe("the control: the counter sees a build", () => {
  // POST /api/db/provider-meta built a legacy engine's provider and never connected it: a package engine's metadata is
  // read from its record with nothing opened, so the control is Test Connection's open (backlog PP398).
  test("a well-formed record with no name is opened by POST /api/db/test-connection", async () => {
    const { result, built } = await counted(() => answer("db/test-connection", { ...RECORD, type: "postgres" }));

    expect(result.status).toBe(200);
    expect(built).toBe(1);
  });
});
