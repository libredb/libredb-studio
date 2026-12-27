/**
 * `POST /api/agent/containers` and `POST /api/agent/containers/counts`: what a person chooses schemas or databases from.
 *
 * Driven through the real route handlers and provider factory over planted packages, admitted by Studio's own admission.
 * Replaced: the session read and the connection a request names.
 *
 * What is pinned: what is refused before anything is opened, that the agent's own user is the one that lists, which
 * container is told as the default, that a part that fails stands beside the others, and that nothing is read for a
 * client that left.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TreeContainersAnswer } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import {
  admitLimitedEngines,
  connectionOf,
  COUNTED,
  FLAT,
  NAMING,
  ONE,
  PLANT,
  READER,
  SCOPED,
  SERVER,
  serve,
  SHOP,
  SILENT,
  TWO,
} from "../../helpers/limited-question-engines";
import { createMockRequest } from "../../helpers/mock-next";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { servedResolveOver } from "../../helpers/served-resolve";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import * as realSettings from "@/lib/governance/settings";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import * as realSeed from "@/lib/seed/resolve-connection";

/** The connection a request's id names, or why the person has none of that id. */
let resolved: (Record<string, unknown> & { readonly type: string }) | Error;
let isSignedIn = true;
let isAiOn = true;

mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () =>
    isSignedIn ? { kind: "authenticated", session: { username: "ada", role: "user" } } : { kind: "anonymous" },
}));
const resolveConnection = mock(async () => {
  if (resolved instanceof Error) throw resolved;
  return resolved;
});
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: servedResolveOver(resolveConnection),
}));
const ownSetting = realSettings.runtimeSetting;
mock.module("@/lib/governance/settings", () => ({
  ...realSettings,
  runtimeSetting: ((name) => (name === "ai.enabled" && !isAiOn ? false : ownSetting(name))) as typeof ownSetting,
}));

const { clearProviderCache } = await import("@/lib/db/factory");
const lists = await import("@/app/api/agent/containers/route");
const counts = await import("@/app/api/agent/containers/counts/route");

const providers = scratchDirectory("studio-agent-containers-");
beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitLimitedEngines(providers);
});
afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  removeScratch(providers);
});
beforeEach(() => {
  configureAgentModel();
  clearRateLimitState();
  resolveConnection.mockClear();
  resolved = connectionOf(ONE);
  [isSignedIn, isAiOn] = [true, true];
});
afterEach(async () => {
  restoreAgentModel();
  await clearProviderCache();
});

const ROUTES = {
  list: { post: lists.POST, path: "/api/agent/containers", body: {} },
  count: { post: counts.POST, path: "/api/agent/containers/counts", body: { containers: [["erp"]] } },
} as const;
type Route = keyof typeof ROUTES;
const request = (route: Route, body: unknown) =>
  createMockRequest(ROUTES[route].path, { method: "POST", body: body as Record<string, unknown> });
async function call(route: Route, body: Record<string, unknown> = {}) {
  const response = await ROUTES[route].post(request(route, { connectionId: "seed:shop", ...body }));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const refusal = (error: string) => ({ status: 400, body: { error } });
const answer = (body: Record<string, unknown>) => ({ status: 200, body });

describe.each(["list", "count"] as const)("%s: before anything is opened", (route) => {
  const { body } = ROUTES[route];
  const none = async () => {
    const { opens } = serve(ONE, SHOP);
    const answered = await call(route, body);
    expect(opens).toEqual([]);
    return answered;
  };

  test("a request without a session", async () => {
    isSignedIn = false;
    expect((await none()).status).toBe(401);
    expect(resolveConnection).not.toHaveBeenCalled();
  });

  test("AI assistance is switched off", async () => {
    isAiOn = false;
    expect(await none()).toMatchObject({ status: 403, body: { code: ApiErrorCode.AI_DISABLED } });
  });

  test("the agent is switched off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";
    try {
      expect(await none()).toMatchObject({ status: 404, body: { code: ApiErrorCode.AGENT_OFF } });
      expect(resolveConnection).not.toHaveBeenCalled();
    } finally {
      delete process.env[AGENT_ENABLED_ENV];
    }
  });

  test("a body that is no JSON object", async () => {
    for (const sent of ["{", "null", "[]", '"erp"']) {
      const response = await ROUTES[route].post(
        new Request(`http://studio${ROUTES[route].path}`, { method: "POST", body: sent }),
      );
      expect([sent, response.status, await response.json()]).toEqual([
        sent,
        400,
        { error: "Request body must be a JSON object" },
      ]);
    }
  });

  test.each([
    ["a connection in the body", { connection: { host: "x" } }, /an inline connection cannot be read again$/],
    ["no connection", { connectionId: " " }, /^connectionId must be a non-empty string$/],
    ["a database that is no name", { catalog: "" }, /^catalog must be a non-empty string when provided$/],
  ])("%s", async (_, sent, error) => {
    const refused = await call(route, { ...body, ...sent });
    expect(refused).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
    expect(resolveConnection).not.toHaveBeenCalled();
  });

  test("a connection of somebody else", async () => {
    resolved = new realSeed.SeedConnectionError("Connection not found", 404);
    expect(await none()).toMatchObject({ status: 404, body: { error: "Connection not found" } });
  });

  test("an engine without a level, and one that lists nothing for the agent", async () => {
    for (const [engine, error] of [
      [FLAT, /has no schemas or databases that a question could be limited to$/],
      [SILENT, /lists nothing for the agent/],
    ] as const) {
      resolved = connectionOf(engine);
      const { opens } = serve(engine, SHOP);
      expect(await call(route, body)).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
      expect(opens).toEqual([]);
    }
  });

  test("a database named where the connection names its own, and none where it reaches a whole server", async () => {
    expect(await call(route, { ...body, catalog: "shop" })).toEqual({
      status: 400,
      body: { error: expect.stringMatching(/^catalog names a database only on/) },
    });
    resolved = connectionOf(SERVER, { database: undefined });
    const { opens } = serve(SERVER, SHOP);
    expect(await call(route, body)).toEqual({
      status: 400,
      body: { error: expect.stringMatching(/name the database the question reads in catalog$/) },
    });
    expect(opens).toEqual([]);
  });
});

describe("the paths of a request", () => {
  const PARTS = "names each container by its parts, such as a database and a schema, and none of them may be empty";
  const many = (count: number) => Array.from({ length: count }, (_, at) => [`d${at}`]);

  test.each([
    ["parents that are no list", "list", { parents: "Sales" }, '"parents" must be an array of container paths'],
    ["a parent without a part", "list", { parents: [[]] }, `parents ${PARTS}`],
    ["an empty name", "list", { parents: [[""]] }, `parents ${PARTS}`],
    [
      "a name that is too long",
      "list",
      { parents: [["e".repeat(1_001)]] },
      "parents holds a name of 1001 characters, and at most 1000 fit",
    ],
    ["too many parents", "list", { parents: many(21) }, "parents names at most 20 containers, and this one has 21"],
    ["nothing to count", "count", { containers: undefined }, "containers must name what is to be counted"],
    ["an empty list to count", "count", { containers: [] }, "containers must name what is to be counted"],
    [
      "too many to count",
      "count",
      { containers: many(11) },
      "containers names at most 10 containers, and this one has 11",
    ],
  ] as const)("%s", async (_, route, sent, error) => {
    const { opens } = serve(ONE, SHOP);
    expect(await call(route, sent as Record<string, unknown>)).toEqual(refusal(error));
    expect(resolveConnection).not.toHaveBeenCalled();
    expect(opens).toEqual([]);
  });

  test("of a depth the engine has nothing at", async () => {
    resolved = connectionOf(TWO);
    const { opens } = serve(TWO, PLANT);
    for (const [route, sent, error] of [
      ["list", { parents: [["Sales", "erp"]] }, /has nothing to list below \["Sales","erp"\]$/],
      ["list", { parents: [["srv", "Sales", "erp"]] }, /^.* declares a container depth of 2, and "parents" has 3/],
      ["count", { containers: [["Sales"]] }, /counts no objects of \["Sales"\], only of what lies below it$/],
      ["count", { containers: [["srv", "Sales", "erp"]] }, /declares a container depth of 2/],
    ] as const) {
      expect(await call(route, sent)).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
    }
    expect(opens).toEqual([]);
  });
});

describe("the lists", () => {
  test("one level: the top as the agent's own user is listed it, and which one the session is in", async () => {
    resolved = connectionOf(ONE, { agentUser: READER, agentPassword: randomUUID() });
    const { opens, listings } = serve(ONE, SHOP);
    expect(await call("list")).toEqual(
      answer({
        listings: [
          {
            parent: [],
            containers: [{ path: ["crm"] }, { path: ["erp"] }, { path: ["hr"] }, { path: ["public"], isDefault: true }],
          },
        ],
      }),
    );
    expect(opens).toEqual([{ user: READER, readOnly: true, database: "shop" }]);
    expect(listings).toEqual([""]);
  });

  test.each([TWO, SCOPED])("two levels: the top, and below it only the session's own on %s", async (engine) => {
    resolved = connectionOf(engine);
    const { listings } = serve(engine, PLANT);
    expect(await call("list")).toEqual(
      answer({
        listings: [
          { parent: [], containers: [{ path: ["Accounting"] }, { path: ["Sales"], isDefault: true }] },
          {
            parent: ["Sales"],
            containers: [{ path: ["Sales", "dbo"], isDefault: true }, { path: ["Sales", "erp"] }],
          },
        ],
      }),
    );
    expect(listings).toEqual(["", "Sales"]);
  });

  test("two levels where the session is in none", async () => {
    resolved = connectionOf(TWO);
    serve(TWO, { ...PLANT, "": ["Accounting", "Sales"] });
    expect(await call("list")).toEqual(
      answer({ listings: [{ parent: [], containers: [{ path: ["Accounting"] }, { path: ["Sales"] }] }] }),
    );
  });

  test("below named parents, in their order and each once, a default only in the session's own database", async () => {
    resolved = connectionOf(TWO);
    const { listings } = serve(TWO, PLANT);
    expect(await call("list", { parents: [["Accounting"], ["Gone"], ["Sales"], ["Accounting"]] })).toEqual(
      answer({
        listings: [
          { parent: ["Accounting"], containers: [{ path: ["Accounting", "dbo"] }, { path: ["Accounting", "audit"] }] },
          // Not listed, so the package is not asked about it.
          { parent: ["Gone"], containers: [] },
          {
            parent: ["Sales"],
            containers: [{ path: ["Sales", "dbo"], isDefault: true }, { path: ["Sales", "erp"] }],
          },
        ],
      }),
    );
    expect(listings).toEqual(["", "Accounting", "Sales"]);
  });

  test("a parent that cannot be listed answers its sentence beside the others, and is logged once without its name", async () => {
    resolved = connectionOf(TWO);
    serve(TWO, PLANT, (parent) =>
      parent === "Accounting"
        ? Promise.reject(providerError("permission", { message: "no right to list" }))
        : undefined,
    );
    const lines = (["info", "warn", "error"] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => undefined),
    );
    try {
      expect((await call("list", { parents: [["Accounting"], ["Sales"]] })).body.listings).toEqual([
        { parent: ["Accounting"], failure: "no right to list" },
        { parent: ["Sales"], containers: [{ path: ["Sales", "dbo"], isDefault: true }, { path: ["Sales", "erp"] }] },
      ]);
      const written = lines.flatMap((spy) => spy.mock.calls);
      expect(written).toHaveLength(1);
      expect(JSON.stringify(written)).not.toContain("Accounting");
    } finally {
      for (const spy of lines) spy.mockRestore();
    }
  });

  test("ten thousand are named in one answer, and what is left out of each list is counted", async () => {
    resolved = connectionOf(TWO);
    const names = (count: number) => Array.from({ length: count }, (_, at) => `s${at}`);
    serve(TWO, { ...PLANT, Accounting: names(9_999), Sales: names(3) });
    const { listings } = (await call("list", { parents: [["Accounting"], ["Sales"]] })).body as {
      listings: readonly { containers: readonly unknown[]; notNamed?: number }[];
    };
    expect(listings.map(({ containers, notNamed }) => [containers.length, notNamed])).toEqual([
      [9_999, undefined],
      [1, 2],
    ]);
  });

  test("on a whole server the schemas of the named database are listed", async () => {
    resolved = connectionOf(SERVER, { database: undefined });
    let databases = true;
    const { opens } = serve(SERVER, SHOP, () => {
      if (!databases) return undefined;
      databases = false;
      return Promise.resolve({ containers: [{ path: ["shop"], name: "shop", level: 0 }] });
    });
    const { status, body } = await call("list", { catalog: "shop" });
    expect(status).toBe(200);
    expect(JSON.stringify(body)).toContain('{"path":["public"],"isDefault":true}');
    expect(opens.map(({ database }) => database)).toEqual([undefined, "shop"]);
  });

  test.each([
    [
      "the session does not open",
      () =>
        serve(ONE, SHOP, undefined, async () => {
          throw providerError("authentication", { message: "no login for reader" });
        }),
      { status: 401, body: { error: "no login for reader" } },
    ],
    [
      "the top level cannot be listed",
      () => serve(ONE, SHOP, () => Promise.reject(providerError("permission", { message: "no right to list" }))),
      { status: 403, body: { error: "no right to list" } },
    ],
    [
      "the inventory needs configuration",
      () => serve(ONE, SHOP, () => Promise.resolve({ containers: [], needsConfiguration: "Name a project first." })),
      { status: 400, body: { error: "Name a project first." } },
    ],
  ])("%s: the request fails as a question does, and is logged once", async (_, fail, answered) => {
    fail();
    const lines = (["info", "warn", "error"] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => undefined),
    );
    try {
      expect(await call("list")).toMatchObject(answered);
      expect(lines.flatMap((spy) => spy.mock.calls)).toHaveLength(1);
    } finally {
      for (const spy of lines) spy.mockRestore();
    }
  });

  test("what the server says where its databases cannot be listed is answered without the connection's password", async () => {
    const password = randomUUID();
    resolved = connectionOf(SERVER, { database: undefined, password });
    serve(SERVER, SHOP, () => Promise.reject(new Error(`no login for owner with ${password}`)));
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const { status, body } = await call("list", { catalog: "shop" });
      expect(status).toBe(500);
      expect(body.error).toBeString();
      expect(JSON.stringify([body, logged.mock.calls])).not.toContain(password);
    } finally {
      logged.mockRestore();
    }
  });

  test("a client that left is answered nothing, and no further list is read for it", async () => {
    resolved = connectionOf(TWO);
    const left = new AbortController();
    const reached = Promise.withResolvers<void>();
    const { listings } = serve(TWO, PLANT, (parent) => {
      if (parent !== "Accounting") return undefined;
      reached.resolve();
      return new Promise<TreeContainersAnswer>(() => undefined);
    });
    const body = { connectionId: "seed:shop", parents: [["Accounting"], ["Sales"]] };
    const asking = lists.POST(new Request(request("list", body), { signal: left.signal }));
    await reached.promise;
    left.abort();
    expect((await asking).status).toBe(499);
    expect(listings).toEqual(["", "Accounting"]);
  });
});

describe("the counts", () => {
  const count = (sent: Record<string, unknown>, engine = COUNTED, count?: Parameters<typeof serve>[4]) => {
    resolved = connectionOf(engine);
    const watched = serve(engine, SHOP, undefined, undefined, count);
    return { watched, answered: call("count", sent) };
  };
  type Counts = Awaited<ReturnType<NonNullable<Parameters<typeof serve>[4]>>>;
  const TABLES = { label: "Table", labelPlural: "Tables", held: 0 };
  const VIEWS = { label: "View", labelPlural: "Views", held: 0 };

  test("each state of a count, of the relations alone and in the engine's order", async () => {
    const { watched, answered } = count(
      { containers: [["erp"], ["crm"], ["hr"]] },
      COUNTED,
      async (container): Promise<Counts> => {
        if (container === "erp") return { view: { count: 40 }, table: { count: 6_000 }, routine: { count: 7 } };
        if (container === "crm") return { table: { count: 17, sampledFrom: "the first page" }, view: { count: 0 } };
        return { table: { unavailable: "no right to count" } };
      },
    );
    expect(await answered).toEqual(
      answer({
        counts: [
          {
            container: ["erp"],
            kinds: [
              { ...TABLES, count: 6_000 },
              { ...VIEWS, count: 40 },
            ],
          },
          {
            container: ["crm"],
            kinds: [
              { ...TABLES, count: 17, atLeast: true },
              { ...VIEWS, count: 0 },
            ],
          },
          { container: ["hr"], kinds: [TABLES, VIEWS] },
        ],
      }),
    );
    expect(watched.counted).toEqual(["erp", "crm", "hr"]);
    expect(watched.listings).toEqual([]);
  });

  test("a container that names its kinds has none of a kind it does not count", async () => {
    const { answered } = count({ containers: [["erp"]] }, NAMING, async () => ({ view: { count: 2 } }));
    expect((await answered).body.counts).toEqual([{ container: ["erp"], kinds: [{ ...VIEWS, count: 2 }] }]);
  });

  test("one that cannot be counted answers its sentence beside the others", async () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const { answered } = count({ containers: [["erp"], ["crm"]] }, COUNTED, async (container): Promise<Counts> => {
        if (container === "erp") throw providerError("permission", { message: "no right to count" });
        return { table: { count: 1 }, view: { count: 0 } };
      });
      expect((await answered).body.counts).toMatchObject([
        { container: ["erp"], failure: "no right to count" },
        { container: ["crm"], kinds: [{ count: 1 }, { count: 0 }] },
      ]);
    } finally {
      logged.mockRestore();
    }
  });
});
