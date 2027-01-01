/**
 * `POST /api/db/connection-containers`: a connection as typed in the dialog is opened once, the names its container
 * field can take are read from the top of its object tree, and the session is closed. It runs through the real
 * `resolveServedConnection`, the factory's real one-shot open and the real host core, on planted provider packages
 * whose functions record each open, tree read and close; only the session readers and the SSH tunnel module are stood in
 * for.
 *
 * The route takes a password and dials an address a person typed, so each guard Test Connection holds is met here by a
 * request that would open a session without it, and every refusal is read beside the opens it left at none.
 *
 * The packages are in-memory records composed against a register of their own (tests/helpers/package-catalog.ts
 * `packageRow`). The deadline case runs on an engine record whose budget is 300 ms and settles on the route's own
 * answer, never on a timer the test awaits.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, so the opens seen are its own.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CallContext, OpenContext, ProviderImpl, TreeRequest } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { UNGRANTED_SSH_TUNNEL_SENTENCE } from "@/lib/db/claim-grants";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { parseGrantRegister } from "@/lib/grant-register";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  withDeclaredFields,
} from "../../helpers/package-catalog";
import { DATABASE_SERVER_LEVEL, SCHEMA_MODEL, SERVER_LEVEL_ROW } from "../../helpers/server-level-package";

const mockReadSession = mock(async (): Promise<unknown> => ADMIN);
const ADMIN = { kind: "authenticated", session: { role: "admin", username: "admin" } };

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, readSession: mockReadSession }));

/** Every tunnel dialled, session opened or closed and tunnel closed, in order. */
const events: string[] = [];
/** The far end and options of each dial. */
const dials: { host: string; port: number; options: unknown }[] = [];
const TUNNEL_LOCAL_PORT = 54_321;
/** Settles when a tunnel was closed. */
let tunnelClosed: PromiseWithResolvers<void>;
mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number, options?: unknown) => {
    dials.push({ host, port, options });
    events.push("dial");
    return {
      localHost: "127.0.0.1",
      localPort: TUNNEL_LOCAL_PORT,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        events.push("close tunnel");
        tunnelClosed.resolve();
      },
    };
  },
  closeSSHTunnel: async () => undefined,
  releaseUnopenedTunnel: async () => undefined,
  tunnelProviderOpened: () => undefined,
  getTunnelInfo: () => undefined,
}));

const { POST } = await import("@/app/api/db/connection-containers/route");

/** An engine whose container field is `database`, with no register row: its own words never reach a client. */
const LISTED = "acmelisted";
/** The same engine with its words granted through core's scrub. */
const LISTED_WORDS = "acmelistedwords";
/** The same engine on a connect budget of {@link BRIEF_BUDGET_MS}. */
const LISTED_BRIEF = "acmelistedbrief";
/** The same engine granted an SSH tunnel, and that one on the brief budget. */
const TUNNELLED = "acmelistedtunnel";
const TUNNELLED_BRIEF = "acmelistedtunnelbrief";
/** An engine that states no container field. */
const UNLISTED = "acmeunlisted";
/** An engine that reaches a whole server when its database is empty, granted, and one its record does not grant. */
const SERVER = "acmeserver";
const SERVER_WITHHELD = "acmeserverwithheld";
/** The server's engine whose database a second field, `serviceName`, names too. */
const SERVER_SERVICE = "acmeserverservice";
/** Long enough for an open that answers at once, short enough that a listing that never answers ends the run soon. */
const BRIEF_BUDGET_MS = 300;

/** Each open a case saw: its context, with the connection the package was handed. */
const opens: OpenContext[] = [];
/** Each tree request a case saw. */
const reads: TreeRequest[] = [];
/** How many sessions the package was asked to close. */
let closes = 0;
/** Settles when a session was closed. */
let closed: PromiseWithResolvers<void>;
/** What the package's open and its listing do, set per case. */
let onOpen: (ctx: OpenContext) => Promise<unknown>;
let onList: (ctx: CallContext) => Promise<unknown>;

const impl = {
  open: (ctx: OpenContext) => {
    opens.push(ctx);
    events.push("open");
    return onOpen(ctx);
  },
  close: async () => {
    closes += 1;
    events.push("close session");
    closed.resolve();
  },
  health: () => Promise.reject(new Error("no case reads health")),
  console: { execute: () => Promise.reject(new Error("no case runs a statement")) },
  monitoring: { panel: () => Promise.reject(new Error("no case reads a panel")) },
  objects: {
    tree: (_handle: unknown, request: TreeRequest, ctx: CallContext) => {
      reads.push(request);
      return onList(ctx);
    },
  },
} as unknown as ProviderImpl<unknown>;

const container = (name: string) => ({ path: [name], name, level: 0 });

/** The planted package serving `id`, its tree offered, its engine changed by `edit`. */
function planted(id: string, edit: (engine: EditableEngine) => void = () => undefined) {
  const manifest = admittedManifest(
    id,
    (engine) => {
      engine.objects = structuredClone(SCHEMA_MODEL) as never;
      edit(engine);
    },
    [],
    (raw) => {
      (raw.calls as Record<string, Record<string, unknown>>).objects.tree = "offered";
    },
  );
  return admittedFor(`package-${id}`, manifest, { impl });
}

/** Declares `database` the container field, and a rule on the host, as a shipped engine's dialog does. */
function listsDatabases(engine: EditableEngine): void {
  engine.connection.fieldRules = [{ field: "host", required: "Enter the host. Nothing was sent." }];
  engine.connection.dialog = { ...(engine.connection.dialog as Record<string, unknown>), containerField: "database" };
}

function listsServer(engine: EditableEngine): void {
  listsDatabases(engine);
  engine.connection.serverLevel = { ...DATABASE_SERVER_LEVEL };
}

/** Declares `serviceName` a field of the engine's own that names its database too. */
function listsServerByService(engine: EditableEngine): void {
  withDeclaredFields([
    { name: "serviceName", class: "identity", cacheKey: false, fingerprint: true, agentIdentity: true },
  ])(engine);
  listsServer(engine);
  engine.connection.serverLevel = { ...DATABASE_SERVER_LEVEL, alsoNamedBy: ["serviceName"] };
}

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  const words = planted(LISTED_WORDS, listsDatabases);
  const server = planted(SERVER, listsServer);
  const service = planted(SERVER_SERVICE, listsServerByService);
  const tunnelled = planted(TUNNELLED, listsDatabases);
  const tunnelledBrief = planted(TUNNELLED_BRIEF, listsDatabases);
  const composed = composeServerCatalog(
    [
      planted(LISTED, listsDatabases),
      words,
      planted(LISTED_BRIEF, listsDatabases),
      planted(UNLISTED),
      server,
      service,
      tunnelled,
      tunnelledBrief,
      planted(SERVER_WITHHELD, listsServer),
    ],
    [],
    parseGrantRegister(
      [
        packageRow(words, LISTED_WORDS, { ownWords: "scrubbed" }),
        packageRow(server, SERVER, SERVER_LEVEL_ROW),
        packageRow(service, SERVER_SERVICE, SERVER_LEVEL_ROW),
        packageRow(tunnelled, TUNNELLED, { sshTunnel: null }),
        packageRow(tunnelledBrief, TUNNELLED_BRIEF, { sshTunnel: null }),
      ],
      [],
    ),
  );
  const brief = (id: string): [string, EngineRecord] => {
    const record = composed.engines.get(id) as EngineRecord;
    return [id, { ...record, catalog: { ...record.catalog, connectBudgetMs: BRIEF_BUDGET_MS } }];
  };
  installServerCatalog({
    engines: new Map([...composed.engines, brief(LISTED_BRIEF), brief(TUNNELLED_BRIEF)]),
    unavailable: composed.unavailable,
    unloadedFieldClasses: composed.unloadedFieldClasses,
    notInUse: composed.notInUse,
  });
});
afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});

/** The environment a case may change, put back after each. */
const ENV = [
  "ALLOW_CUSTOM_CONNECTIONS",
  "GOVERNANCE_SOURCE",
  "LIBREDB_ENABLED_PROVIDERS",
  "RATE_LIMIT_QUERY_MAX",
] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
const restoreEnv = () => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
};
afterAll(restoreEnv);

let error: ReturnType<typeof spyOn<typeof logger, "error">>;
let warn: ReturnType<typeof spyOn<typeof logger, "warn">>;

beforeEach(() => {
  for (const name of ENV) delete process.env[name];
  clearRateLimitState();
  opens.length = 0;
  reads.length = 0;
  closes = 0;
  events.length = 0;
  dials.length = 0;
  closed = Promise.withResolvers<void>();
  tunnelClosed = Promise.withResolvers<void>();
  onOpen = async () => ({ handle: {} });
  onList = async () => ({ containers: [container("crm"), container("shop")] });
  mockReadSession.mockImplementation(async () => ADMIN);
  error = spyOn(logger, "error").mockImplementation(() => undefined);
  warn = spyOn(logger, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  error.mockRestore();
  warn.mockRestore();
});

/** A connection as the dialog posts it, of the engine `type`. */
const typedOf = (type: string) => ({ id: "typed-1", name: "Mine", type, host: "db.local", user: "writer" });
const typed = typedOf(LISTED);

/** The route's answer to `request`. */
async function answerOf(request: Request): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await POST(request as never);
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

const post = (body: unknown) => answerOf(createMockRequest("/api/db/connection-containers", { method: "POST", body }));

describe("POST /api/db/connection-containers", () => {
  test("the list is read once on the connection as typed, and the session is closed", async () => {
    const answer = await post({ connection: { ...typed, database: "shop" } });
    expect(answer).toEqual({ status: 200, body: { containers: ["crm", "shop"] } });
    expect(opens.map(({ connection, serverLevel }) => [connection.database, serverLevel])).toEqual([
      ["shop", undefined],
    ]);
    expect(reads).toEqual([{ action: "containers" }]);
    expect(closes).toBe(1);
  });

  test("the names are answered in the package's own order, and an empty list as an empty list", async () => {
    onList = async () => ({ containers: ["zeta", "Alpha", "mid"].map(container) });
    expect((await post({ connection: typed })).body).toEqual({ containers: ["zeta", "Alpha", "mid"] });
    onList = async () => ({ containers: [] });
    expect(await post({ connection: typed })).toEqual({ status: 200, body: { containers: [] } });
    expect(closes).toBe(2);
  });

  test("an engine with a server level is listed on the server, whatever the field holds", async () => {
    for (const fields of [{ database: "shop" }, { database: "" }, {}]) {
      opens.length = 0;
      const answer = await post({ connection: { ...typedOf(SERVER), ...fields } });
      expect(answer).toEqual({ status: 200, body: { containers: ["crm", "shop"] } });
      expect(opens.map(({ connection, serverLevel }) => ["database" in connection, serverLevel])).toEqual([
        [false, true],
      ]);
    }
    expect(closes).toBe(3);
  });

  test("a connection that names its database in another field its server level lists is offered no list", async () => {
    const service = (serviceName: string) => post({ connection: { ...typedOf(SERVER_SERVICE), serviceName } });
    const { status, body } = await service("orders");
    expect([status, body.code, body.outcome]).toEqual([400, "CONFIG_ERROR", "not-sent"]);
    expect(body.error).toMatch(/^.+ offers no list of names for this connection\.$/);
    expect(opens).toEqual([]);

    // A blank names nothing, so the server is listed, and the package is handed no blank name.
    expect(await service(" ")).toEqual({ status: 200, body: { containers: ["crm", "shop"] } });
    expect(opens.map(({ connection, serverLevel }) => ["serviceName" in connection, serverLevel])).toEqual([
      [false, true],
    ]);
  });

  test("an engine that states no container field, and one whose server level is not granted, offer no list", async () => {
    for (const type of [UNLISTED, SERVER_WITHHELD]) {
      const { status, body } = await post({ connection: { ...typedOf(type), database: "shop" } });
      expect([type, status, body.code, body.outcome]).toEqual([type, 400, "CONFIG_ERROR", "not-sent"]);
      expect(body.error).toMatch(/^.+ offers no list of names for this connection\.$/);
    }
    expect(opens).toEqual([]);
  });
});

describe("the guards before anything is opened", () => {
  test("no session answers 401 before the body is read", async () => {
    mockReadSession.mockImplementation(async () => ({ kind: "anonymous" }));
    const request = createMockRequest("/api/db/connection-containers", { method: "POST", body: { connection: typed } });
    expect((await answerOf(request)).status).toBe(401);
    expect(request.bodyUsed).toBe(false);
    expect(opens).toEqual([]);
  });

  test("a request past the query bucket answers 429 and opens nothing", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "1";
    expect((await post({ connection: typed })).status).toBe(200);
    expect(await post({ connection: typed })).toMatchObject({ status: 429, body: { code: "RATE_LIMITED" } });
    expect(opens).toHaveLength(1);
  });

  test("a body that is not a JSON object, or names no connection, answers 400", async () => {
    expect(await post([typed])).toEqual({ status: 400, body: { error: "Invalid request body" } });
    for (const body of [{}, { connection: null }, { connection: "text" }, typed]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(opens).toEqual([]);
  });

  test("a stored connection is refused before it resolves", async () => {
    for (const body of [
      { connectionId: "seed:main" },
      { connectionId: "own:c1", connection: typed },
      { connection: { ...typed, id: "seed:main" } },
      { connection: { ...typed, id: "own:c1" } },
    ]) {
      expect(await post(body)).toMatchObject({
        status: 400,
        body: { error: "Only a connection typed in the dialog can list its server's names." },
      });
    }
    expect(opens).toEqual([]);
  });

  test("custom connections off answers 403 and opens nothing", async () => {
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
    expect(await post({ connection: typed })).toMatchObject({
      status: 403,
      body: { code: "CUSTOM_CONNECTIONS_DISABLED" },
    });
    expect(opens).toEqual([]);
  });

  test("under governance a typed connection answers 403 and opens nothing", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(await post({ connection: typed })).toMatchObject({
      status: 403,
      body: { code: "CUSTOM_CONNECTIONS_DISABLED" },
    });
    expect(opens).toEqual([]);
  });

  test("a field only the operator's seed file sets, and an engine nothing serves, are refused", async () => {
    const roots = await post({ connection: { ...typed, agentReadRoots: ["/"] } });
    expect([roots.status, roots.body.code]).toEqual([400, "CONFIG_ERROR"]);
    expect(roots.body.error).toStartWith("agentReadRoots is set only on a seed connection");
    const unknown = await post({ connection: typedOf("acmenowhere") });
    expect([unknown.status, unknown.body.code]).toEqual([400, "PROVIDER_UNKNOWN"]);
    expect(opens).toEqual([]);
  });

  test("the field rules and the open checks refuse as Test Connection does", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...typed, host: "" }, "Enter the host. Nothing was sent."],
      [
        { ...typed, sshTunnel: { enabled: true, host: "b", port: 22, username: "u", authMethod: "password" } },
        UNGRANTED_SSH_TUNNEL_SENTENCE,
      ],
    ];
    for (const [connection, sentence] of cases) {
      const { status, body } = await post({ connection });
      expect([status, body.code, body.error, body.outcome]).toEqual([400, "CONFIG_ERROR", sentence, "not-sent"]);
    }
    process.env.LIBREDB_ENABLED_PROVIDERS = SERVER;
    const left = await post({ connection: typed });
    expect([left.status, left.body.error]).toEqual([
      400,
      `The ${LISTED} provider is not available in this distribution of LibreDB Studio.`,
    ]);
    expect(opens).toEqual([]);
  });

  test("a non-admin's file access posture reaches the open checks", async () => {
    mockReadSession.mockImplementation(async () => ({
      kind: "authenticated",
      session: { role: "user", username: "user" },
    }));
    const { status, body } = await post({ connection: typed });
    expect([status, body.code]).toEqual([400, "CONFIG_ERROR"]);
    expect(body.error).toStartWith("Connections of this engine require an administrator");
    expect(opens).toEqual([]);
  });

  test("the open and the listing dial through the egress service, whose refusal is Studio's own", async () => {
    const dial = async (ctx: Pick<CallContext, "socketEgress">) => {
      (ctx.socketEgress as { lookup: (host: string) => unknown }).lookup("169.254.169.254");
      throw new Error("the egress service let a link-local address through");
    };
    const list = onList;
    for (const refused of ["open", "listing"]) {
      onOpen = refused === "open" ? dial : async () => ({ handle: {} });
      onList = refused === "listing" ? dial : list;
      const { status, body } = await post({ connection: typed });
      expect([refused, status, body.code, body.outcome]).toEqual([refused, 400, "CONFIG_ERROR", "not-sent"]);
      expect(body.error).toContain("link-local");
    }
    // The failed open answered no session, so the listing's alone is closed.
    expect(closes).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("a connection through an SSH tunnel", () => {
  const throughTunnel = (type: string) => ({
    ...typedOf(type),
    port: 7001,
    sshTunnel: {
      enabled: true,
      host: "bastion.example",
      port: 22,
      username: "jump",
      authMethod: "password",
      password: randomUUID(),
    },
  });

  test("is listed on the tunnel's local end, and its session closes before the tunnel", async () => {
    const answer = await post({ connection: throughTunnel(TUNNELLED) });
    expect(answer).toEqual({ status: 200, body: { containers: ["crm", "shop"] } });
    expect(dials).toEqual([{ host: "db.local", port: 7001, options: { shared: false } }]);
    expect(opens.map(({ connection, tunnelFarEnd }) => [connection.host, connection.port, tunnelFarEnd])).toEqual([
      ["127.0.0.1", TUNNEL_LOCAL_PORT, { host: "db.local", port: 7001 }],
    ]);
    expect(events).toEqual(["dial", "open", "close session", "close tunnel"]);
  });

  test("whose server never answers the listing ends at the budget, with the session and the tunnel closed", async () => {
    onList = () => new Promise(() => undefined);
    const { status, body } = await post({ connection: throughTunnel(TUNNELLED_BRIEF) });
    expect([status, body.code]).toEqual([503, "CONNECTION_ERROR"]);
    expect(body.error).toStartWith("The server did not list its names within 0.3 seconds: ");
    await tunnelClosed.promise;
    expect(reads).toHaveLength(1);
    expect(events).toEqual(["dial", "open", "close session", "close tunnel"]);
  });
});

describe("a listing that does not answer", () => {
  test("an error whose text holds the password is withheld and logged once, from the open and from the listing", async () => {
    for (const type of [LISTED, LISTED_WORDS]) {
      for (const failing of ["open", "tree read"]) {
        for (const raise of [
          (text: string) => new Error(text),
          (text: string) => providerError("authentication", { message: text }),
        ]) {
          const password = randomUUID();
          const fail = () => Promise.reject(raise(`denied for ${password}`));
          onOpen = failing === "open" ? fail : async () => ({ handle: {} });
          onList = fail;
          closes = 0;
          error.mockClear();
          warn.mockClear();
          const { status, body } = await post({ connection: { ...typedOf(type), password } });
          expect(status).toBeGreaterThanOrEqual(400);
          if (type === LISTED_WORDS) expect(body.error).toStartWith("(Studio withheld ");
          else expect(body.error).toStartWith(`The provider package's ${failing} failed (`);
          expect(JSON.stringify(body)).not.toContain(password);
          expect(error.mock.calls.map(([line]) => line)).toEqual([`A provider package's ${failing} failed`]);
          expect(error.mock.calls.map(([, logged]) => String(logged)).join()).not.toContain(password);
          expect(warn).not.toHaveBeenCalled();
          expect(closes).toBe(failing === "open" ? 0 : 1);
        }
      }
    }
  });

  test("a listing past the budget answers the budget's sentence, and the session is closed", async () => {
    onList = () => new Promise(() => undefined);
    const { status, body } = await post({ connection: typedOf(LISTED_BRIEF) });
    expect([status, body.code]).toEqual([503, "CONNECTION_ERROR"]);
    expect(body.error).toBe(
      "The server did not list its names within 0.3 seconds: check the address, the port, the network path and that the server is running.",
    );
    await closed.promise;
    expect([opens.length, reads.length, closes]).toEqual([1, 1, 1]);
    // The read the deadline stopped is no failure of the package's.
    expect(error.mock.calls.map(([line]) => line)).not.toContain("A provider package's tree read failed");
  });

  test("a person who left ends the listing, and the session is closed", async () => {
    const leaving = new AbortController();
    let stopped: AbortSignal | undefined;
    onList = (ctx) => {
      stopped = ctx.signal;
      leaving.abort();
      return new Promise(() => undefined);
    };
    const request = new Request(
      createMockRequest("/api/db/connection-containers", { method: "POST", body: { connection: typed } }),
      { signal: leaving.signal },
    );
    const { status, body } = await answerOf(request);
    expect([status, body.code]).toEqual([499, "QUERY_CANCELLED"]);
    expect(stopped?.aborted).toBe(true);
    expect(closes).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });
});
