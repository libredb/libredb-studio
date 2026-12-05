/**
 * A seed's agent secret reaches the provider it signs in with, and nothing else: no response body, no log line, no
 * audit event and no MCP answer, on the paths that read a seed and on every way one is refused.
 *
 * The agent password is a marker the test looks for everywhere it could land. Each path is driven as a caller drives
 * it: the managed connection list a browser reads, `list_connections`, `inspect_schema` and `run_read_query` through
 * /api/mcp with a token minted at run time, the load's refusals of a seed file, the MCP open's refusal of an engine
 * read only under an agent credential. PostgreSQL is served from its provider package (#3177), over an implementation
 * whose open is stopped after it read its login (`stoppedOpenImpl`), and the package's own copy of the marker is the
 * proof that it was in play.
 *
 * The same holds for an engine a provider package serves: a planted package (tests/helpers/package-session-fixture.ts)
 * whose grant takes an agent user and password, read through the same paths, its two read-only sessions' opens the
 * control, and each of the factory's refusals of an agent credential on those sessions. Its marker is generated at run
 * time and reaches the seed file only as an environment reference.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test, beforeAll } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as realAuth from "@/lib/auth";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "alice" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "admin", username: "alice" } })),
}));

const { GET: listManaged } = await import("@/app/api/connections/managed/route");
const route = await import("@/app/api/mcp/route");
const { getServerAuditBuffer } = await import("@/lib/audit");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { logger } = await import("@/lib/logger");
const { assertAgentCredentialWhereRequired } = await import("@/lib/mcp/context");
const { getManagedConnections, resetCache } = await import("@/lib/seed");
const { projectSeedConnection } = await import("@/lib/seed/connection-filter");
const { resetPlaintextWarnings } = await import("@/lib/seed/credential-resolver");
const { SeedConfigSchema } = await import("@/lib/seed/types");
const { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } = await import("../helpers/mcp-fixtures");
const { connectClient, routeServe } = await import("../helpers/mcp-harness");
const { mintTestToken, useMcpChannel } = await import("../helpers/mcp-token");
const { legacyRegisterTable } = await import("../helpers/legacy-register");
const { STUDIO_GRANT_REGISTER } = await import("@/lib/db/claim-grants");
const { forgetServerCatalog, installServerCatalog } = await import("@/lib/db/server-catalog");
const { composeServerCatalog } = await import("@/lib/db/server-catalog-compose");
const { admittedFor, admittedManifest, packageRow, plantedAgentCredential, withApiKeyPair } = await import(
  "../helpers/package-catalog"
);
const { admitSessionPackages, setHooks } = await import("../helpers/package-session-fixture");
const { removeScratch, scratchDirectory } = await import("../helpers/provider-artifacts");
const { servingCommittedPackageOver, servingCommittedPackagesBeside, stoppedOpenImpl } = await import(
  "../helpers/committed-package-catalog"
);
const { mcpPackageLanguageRow, withMcpPackageLanguage } = await import("../helpers/agent-package-catalog");
const { acmereadData } = await import("../helpers/declared-agent-language");
const { PLANTED_TREE_MODEL } = await import("../helpers/package-engine-capabilities");
const { languageDataSha256 } = await import("@/lib/db/language-digest");
const { getOrCreateReadOnlyMetadataSession, getOrCreateReadOnlyStatementSession, clearProviderCache } = await import(
  "@/lib/db/factory"
);
const { servedEngineRecord } = await import("@/lib/db/server-catalog");

const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");

/** A planted package engine whose agent credential is a secret and whose fields take a user. */
const PLANTED_FORM_ENGINE = "acmesecretuser";

/** A planted package engine whose agent credential is a pair and which declares one published default pair. */
const PLANTED_PAIR_ENGINE = "acmedefaultpair";

/** A planted package engine that takes no agent credential: its manifest declares none and its row requires none. */
const PLANTED_NO_AGENT_ENGINE = "acmenoagent";

/**
 * A planted package engine that takes the API key pair (`withApiKeyPair`) and signs in with it in preference to a user
 * and password, so its agent credential is a pair the API key pair supersedes.
 */
const PLANTED_KEY_PAIR_ENGINE = "acmekeypairagent";

/** The published default pair {@link PLANTED_PAIR_ENGINE} warns about, its password generated at run time. */
const PLANTED_DEFAULT_PAIR = {
  kind: "pair",
  user: "acmeadmin",
  password: randomUUID(),
  message: `acmeadmin is Acme's default administrator (${randomUUID()}).`,
} as const;

/**
 * Installs Studio's catalog with PostgreSQL's committed provider package served, {@link PLANTED_FORM_ENGINE} beside it,
 * its register row granting the secret form, and
 * {@link PLANTED_PAIR_ENGINE} beside it, its register row granting the pair form, {@link PLANTED_NO_AGENT_ENGINE},
 * whose manifest declares no agent credential and whose register row requires none, and
 * {@link PLANTED_KEY_PAIR_ENGINE}, whose register row grants the pair form the API key pair supersedes.
 */
function installSecretBesideUser(): void {
  const secret = { form: "secret", supersededBy: [] } as const;
  const pkg = admittedFor(
    `acme-${PLANTED_FORM_ENGINE}`,
    admittedManifest(PLANTED_FORM_ENGINE, (engine) => {
      engine.policy = { ...engine.policy, agentCredentialForm: "token" };
      engine.connection.agentCredential = { ...secret };
    }),
  );
  const row = packageRow(pkg, PLANTED_FORM_ENGINE, { agentCredentialForm: "token", agentCredential: secret });
  const pair = plantedAgentCredential("pair");
  const pairPkg = admittedFor(
    `acme-${PLANTED_PAIR_ENGINE}`,
    admittedManifest(PLANTED_PAIR_ENGINE, (engine) => {
      pair.edit(engine);
      engine.connection.credentialWarnings = [{ ...PLANTED_DEFAULT_PAIR }];
    }),
  );
  const pairRow = packageRow(pairPkg, PLANTED_PAIR_ENGINE, pair.row);
  const noAgentPkg = admittedFor(`acme-${PLANTED_NO_AGENT_ENGINE}`, admittedManifest(PLANTED_NO_AGENT_ENGINE));
  const noAgentRow = packageRow(noAgentPkg, PLANTED_NO_AGENT_ENGINE, { agentCredentialRequired: false });
  const superseded = { form: "pair", supersededBy: ["apiKeyId", "apiKeySecret"] } as const;
  const keyPairPkg = admittedFor(
    `acme-${PLANTED_KEY_PAIR_ENGINE}`,
    admittedManifest(PLANTED_KEY_PAIR_ENGINE, (engine) => {
      withApiKeyPair(engine);
      engine.connection.agentCredential = { form: superseded.form, supersededBy: [...superseded.supersededBy] };
    }),
  );
  const keyPairRow = packageRow(keyPairPkg, PLANTED_KEY_PAIR_ENGINE, { agentCredential: superseded });
  installServerCatalog(
    servingCommittedPackagesBeside(
      [pkg, pairPkg, noAgentPkg, keyPairPkg],
      [row, pairRow, noAgentRow, keyPairRow],
      "provider-postgres",
    ),
  );
}

/** Installs the catalog serving PostgreSQL's package over an open that records its login and stops there. */
async function installStoppedPostgres(): Promise<void> {
  installServerCatalog(
    await servingCommittedPackageOver(
      "provider-postgres",
      stoppedOpenImpl((ctx) => {
        opened.push([ctx.connection.user, ctx.connection.password]);
        return new Error("the test stopped the open here");
      }),
    ),
  );
}

pinMcpTestEnvironment();

const serve = routeServe(route);
const dir = mkdtempSync(join(tmpdir(), "libredb-seed-agent-leak-"));
const MARKER = "not-a-real-agent-password-marker-5c1e";

let written: string[] = [];
let opened: unknown[][] = [];
let sent: string[] = [];
const spies: { mockRestore(): void }[] = [];
let restoreChannel: () => void = () => {};

/** Every argument a log method or the stdout audit line was given, as text. */
function captureOutput(): void {
  for (const method of ["debug", "info", "warn", "error"] as const) {
    spies.push(
      spyOn(logger, method).mockImplementation((...args: unknown[]) => {
        written.push(
          args.map((arg) => (arg instanceof Error ? `${arg.message}\n${arg.stack}` : JSON.stringify(arg))).join(" "),
        );
      }),
    );
  }
  spies.push(
    spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(" "));
    }),
  );
}

/** Everything a caller could read, with every audit event, as one text the marker is looked for in. */
function everythingSent(): string {
  const audit = getServerAuditBuffer()
    .getAll()
    .map((event) => JSON.stringify(event));
  return [...sent, ...audit].join("\n");
}

/** A refusal's text, or the absence of one, recorded as sent. */
async function refusalOf(run: () => unknown): Promise<void> {
  try {
    await run();
    sent.push("no refusal");
  } catch (error) {
    sent.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

const AGENT_SEED = {
  id: "warehouse",
  type: "postgres",
  host: "127.0.0.1",
  port: 5432,
  user: "owner",
  password: "${LEAK_TEST_OWNER_PASSWORD}",
  agentUser: "agent_reader",
  agentPassword: MARKER,
};

beforeEach(() => {
  clearRateLimitState();
  resetPlaintextWarnings();
  restoreChannel = useMcpChannel();
  process.env.LEAK_TEST_OWNER_PASSWORD = "not-a-real-owner-password";
  written = [];
  opened = [];
  sent = [];
  captureOutput();
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  restoreChannel();
  delete process.env.LEAK_TEST_OWNER_PASSWORD;
  await resetMcpTestState();
  forgetServerCatalog();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a seed's agent secret", () => {
  test("reaches the provider, and no managed list, MCP answer, log line or audit event", async () => {
    await installStoppedPostgres();
    writeSeedFile(dir, [AGENT_SEED]);

    const listed = await getManagedConnections(["admin"]);
    sent.push(JSON.stringify(listed.map((connection) => ({ ...connection, agentPassword: undefined }))));
    // The control for the list: the server-side listing does carry the secret, which the route strips.
    expect(listed[0]?.agentPassword).toBe(MARKER);
    const response = await listManaged();
    sent.push(await response.text());
    expect(response.status).toBe(200);

    const session = await connectClient(serve, { token: await mintTestToken() });
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        sent.push(JSON.stringify(await session.client.callTool({ name, arguments: args })));
      };
      await call("list_connections", {});
      await call("inspect_schema", { connection_id: "seed:warehouse" });
      await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" });
    } finally {
      await session.close();
    }

    // The control for MCP: both opens signed in as the agent, so a leak would have had the secret to leak.
    expect(opened).toEqual([
      ["agent_reader", MARKER],
      ["agent_reader", MARKER],
    ]);
    expect(everythingSent()).not.toContain(MARKER);
    expect(written.join("\n")).not.toContain(MARKER);
  });

  test("is in no load refusal, of the file or through the routes that read it", async () => {
    installSecretBesideUser();
    const refused = [
      { ...AGENT_SEED, type: PLANTED_NO_AGENT_ENGINE, user: undefined },
      { ...AGENT_SEED, agentUser: undefined },
      { ...AGENT_SEED, type: PLANTED_FORM_ENGINE, user: undefined },
      { ...AGENT_SEED, connectionString: "${LEAK_TEST_URL}" },
      {
        ...AGENT_SEED,
        agentUser: PLANTED_DEFAULT_PAIR.user,
        agentPassword: PLANTED_DEFAULT_PAIR.password,
        type: PLANTED_PAIR_ENGINE,
        password: "${P}",
        user: MARKER,
      },
      { ...AGENT_SEED, managed: false },
      { ...AGENT_SEED, type: PLANTED_KEY_PAIR_ENGINE, apiKeyId: "${LEAK_TEST_KEY_ID}" },
      { ...AGENT_SEED, type: PLANTED_FORM_ENGINE, agentUser: undefined, user: "owner" },
    ];
    for (const entry of refused) {
      const config = { version: "1", connections: [{ name: entry.id, roles: ["admin"], ...entry }] };
      const result = SeedConfigSchema.safeParse(config);
      expect([entry.type, result.success]).toEqual([entry.type, false]);
      sent.push(JSON.stringify(result.error?.issues));
      const file = join(dir, "refused.json");
      writeFileSync(file, JSON.stringify(config));
      process.env.SEED_CONFIG_PATH = file;
      resetCache();
      // oxlint-disable-next-line no-await-in-loop -- each file is loaded on its own.
      await refusalOf(() => getManagedConnections(["admin"]));
      // oxlint-disable-next-line no-await-in-loop -- and read through the route a browser calls.
      const response = await listManaged();
      // oxlint-disable-next-line no-await-in-loop -- the body of that one response.
      sent.push(await response.text());
    }
    const defaults = SeedConfigSchema.safeParse({
      version: "1",
      defaults: { agentPassword: MARKER },
      connections: [{ name: "x", roles: ["admin"], ...AGENT_SEED }],
    });
    sent.push(JSON.stringify(defaults.error?.issues));

    expect(sent.some((text) => text.includes("Seed connection"))).toBe(true);
    expect(everythingSent()).not.toContain(MARKER);
    expect(written.join("\n")).not.toContain(MARKER);
  });

  test("is in no open refusal of MCP", async () => {
    await installStoppedPostgres();
    // A provider package engine's entry: its type is not one of Studio's own type ids.
    const projected = projectSeedConnection(
      { name: "warehouse", roles: ["admin"], ...AGENT_SEED } as Parameters<typeof projectSeedConnection>[0],
      ["admin"],
    );
    await refusalOf(() =>
      assertAgentCredentialWhereRequired(
        { ...projected, agentUser: undefined, agentPassword: undefined, password: MARKER },
        (type) => ({ agentCredentialRequired: type === "postgres" || agentCredentialRequired[type] }),
      ),
    );
    // The factory's refusals of an agent credential its engine does not take were legacy acquisitions, and left with
    // PostgreSQL's legacy provider (#3177); a package engine's are its read-only sessions', held below ("is in no
    // refusal of a package engine's read-only sessions").

    expect(sent.filter((text) => text.startsWith("ExecutionProfileError"))).toHaveLength(1);
    expect(opened).toEqual([]);
    expect(everythingSent()).not.toContain(MARKER);
    expect(written.join("\n")).not.toContain(MARKER);
  });
});

/** A planted package engine whose grant takes an agent user and password, served on MCP by its own language's tool. */
const PACKAGE_ENGINE = "acmeleakpair";
/**
 * The same grant on a planted engine MCP offers whose package answers the tree, read by `inspect_schema`: an engine
 * served by a language that reads engines with no table is pointed to its tool instead.
 */
const TREE_ENGINE = "acmeleaktree";
const PACKAGE_DATA = acmereadData("acmeleakql", "run_acmeleak_read");
/** The same grant on a planted engine read by the factory alone. */
const REFUSED_ENGINE = "acmeleakrefused";
/** The same grant on a declaration that names neither a user nor a password field. */
const UNFIELDED_ENGINE = "acmeleaknofield";
const PAIR_FORM = plantedAgentCredential("pair");

describe("a provider package engine's seed agent secret", () => {
  /** The scratch providers directories the cases admitted their packages from. */
  const directories: string[] = [];
  let marker = "";
  /** The user and password each open of the planted packages was handed, with its policy, in order. */
  let opens: [boolean, boolean, unknown, unknown][] = [];

  /**
   * Admits `packages` from a scratch providers directory, each granted `rows`, and sets every one's hooks to record
   * its opens and to fail each tree read and execute in words that carry the marker. A process admits an engine id
   * once, so each case plants engines of its own.
   */
  const admit = async (
    packages: Parameters<typeof admitSessionPackages>[1],
    rows: Parameters<typeof admitSessionPackages>[2],
  ) => {
    const providers = scratchDirectory("studio-seed-agent-leak-package-");
    directories.push(providers);
    await admitSessionPackages(providers, packages, rows);
    for (const { engine } of packages) {
      setHooks(engine, {
        open: (ctx: unknown) => {
          const { policy, connection } = ctx as {
            policy: { readOnly: boolean; sendsStatements: boolean };
            connection: { user?: unknown; password?: unknown };
          };
          opens.push([policy.readOnly, policy.sendsStatements, connection.user, connection.password]);
          return Promise.resolve({ handle: { session: randomUUID() } });
        },
        close: () => Promise.resolve(),
        tree: () => Promise.reject(new Error(`the tree read lost ${marker}`)),
        execute: () => Promise.reject(new Error(`the read lost ${marker}`)),
      });
    }
  };

  beforeEach(() => {
    marker = randomUUID();
    process.env.LEAK_TEST_AGENT_PASSWORD = marker;
    opens = [];
  });

  afterEach(async () => {
    await clearProviderCache();
    delete process.env.LEAK_TEST_AGENT_PASSWORD;
  });

  afterAll(() => {
    for (const directory of directories) removeScratch(directory);
  });

  test("a package engine's seed agent secret reaches its package's two read-only sessions, and no managed list, MCP answer, log line or audit event", async () => {
    await admit(
      [
        {
          name: "acme-leak-pair",
          engine: PACKAGE_ENGINE,
          honours: ["readOnly"],
          edit: (engine) => {
            withMcpPackageLanguage(PACKAGE_DATA)(engine);
            PAIR_FORM.edit(engine);
          },
        },
        {
          name: "acme-leak-tree",
          engine: TREE_ENGINE,
          offered: ["objects.tree"],
          edit: (engine) => {
            engine.mcp = { ...engine.mcp, exposable: true };
            PAIR_FORM.edit(engine);
            (engine as Record<string, unknown>).objects = structuredClone(PLANTED_TREE_MODEL);
          },
        },
      ],
      {
        [PACKAGE_ENGINE]: {
          ...mcpPackageLanguageRow(PACKAGE_DATA.name, languageDataSha256(PACKAGE_DATA)),
          ...PAIR_FORM.row,
          deniedFileAccessRefusal: null,
        },
        [TREE_ENGINE]: { exposable: true, readRootsRequired: false, ...PAIR_FORM.row, deniedFileAccessRefusal: null },
      },
    );
    writeSeedFile(dir, [
      {
        ...AGENT_SEED,
        id: "acmeleak",
        type: PACKAGE_ENGINE,
        port: 7000,
        agentPassword: "${LEAK_TEST_AGENT_PASSWORD}",
      },
      {
        ...AGENT_SEED,
        id: "acmeleaktree",
        type: TREE_ENGINE,
        port: 7000,
        agentPassword: "${LEAK_TEST_AGENT_PASSWORD}",
      },
    ]);

    const listed = await getManagedConnections(["admin"]);
    // The control for the list: the server-side listing does carry the secret, which the route strips.
    expect(listed.map(({ agentPassword }) => agentPassword)).toEqual([marker, marker]);
    const response = await listManaged();
    sent.push(await response.text());
    expect(response.status).toBe(200);

    const session = await connectClient(serve, { token: await mintTestToken() });
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        sent.push(JSON.stringify(await session.client.callTool({ name, arguments: args })));
      };
      await call("list_connections", {});
      await call("inspect_schema", { connection_id: "seed:acmeleaktree" });
      await call("run_acmeleak_read", { connection_id: "seed:acmeleak", statement: '{"read":"topics"}' });
    } finally {
      await session.close();
    }

    // The control: both read-only sessions opened as the agent, so a leak would have had the secret to leak; the
    // package's own failures carried it too.
    expect(opens).toEqual([
      [true, false, "agent_reader", marker],
      [true, true, "agent_reader", marker],
    ]);
    expect(everythingSent()).not.toContain(marker);
    expect(written.join("\n")).not.toContain(marker);
  });

  test("is in no refusal of a package engine's read-only sessions", async () => {
    await admit(
      [
        { name: "acme-leak-refused", engine: REFUSED_ENGINE, honours: ["readOnly"], edit: PAIR_FORM.edit },
        {
          name: "acme-leak-nofield",
          engine: UNFIELDED_ENGINE,
          honours: ["readOnly"],
          edit: (engine) => {
            PAIR_FORM.edit(engine);
            engine.connection.fields = ["host", "port", "database"];
          },
        },
      ],
      {
        [REFUSED_ENGINE]: { agentExecution: true, readRootsRequired: false, ...PAIR_FORM.row },
        [UNFIELDED_ENGINE]: { agentExecution: true, readRootsRequired: false, ...PAIR_FORM.row },
      },
    );
    const connection = (type: string, fields: Record<string, unknown> = {}) =>
      ({
        id: "seed:acmeleak",
        name: "Acme",
        type,
        host: "127.0.0.1",
        user: "owner",
        password: randomUUID(),
        agentUser: "agent_reader",
        agentPassword: marker,
        ...fields,
      }) as never;
    const refusedConnections = [
      // Beside a connection string.
      connection(REFUSED_ENGINE, { connectionString: "acme://127.0.0.1/x" }),
      // Half a pair.
      connection(REFUSED_ENGINE, { agentUser: undefined }),
      // A half the declaration names no field for.
      connection(UNFIELDED_ENGINE, { user: undefined, password: undefined }),
    ];
    for (const refused of refusedConnections) {
      const engine = servedEngineRecord((refused as { type: string }).type);
      for (const open of [getOrCreateReadOnlyStatementSession, getOrCreateReadOnlyMetadataSession]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read on its own.
        await refusalOf(() => open(refused, engine, { allowExternalFileAccess: true }));
      }
    }

    expect(sent.filter((text) => text.startsWith("ExecutionProfileError"))).toHaveLength(6);
    expect(opens).toEqual([]);
    expect(everythingSent()).not.toContain(marker);
    expect(written.join("\n")).not.toContain(marker);
  });
});
