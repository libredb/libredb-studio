/**
 * list_connections (#246), through the production handler and the official client in both eras:
 * the opted-in connections without credentials or file paths, paged under the 32 KiB result cap,
 * in one compact JSON block with no untrusted-content notice, and one audit event per call.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { parseGrantRegister } from "@libredb/grant-register";
import type { McpServer } from "@modelcontextprotocol/server";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getServerAuditBuffer } from "@/lib/audit";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { getDBConfig, isFileBased } from "@/lib/db-ui-config";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { MCP_CONNECTION_UNAVAILABLE_TEXT, MCP_ENGINE_NOT_OFFERED_TEXT } from "@/lib/mcp/availability";
import { MCP_CONNECTIONS_UNREADABLE, type McpCaller, McpConnectionContext } from "@/lib/mcp/context";
import { MCP_RESULT_CAP_BYTES } from "@/lib/mcp/output";
import { agentLanguageMcpFacets } from "@/lib/agent/languages/mcp";
import { LIST_CONNECTIONS_DESCRIPTION, registerListConnections } from "@/lib/mcp/tools/list-connections";
import { mcpStatementToolFor, mcpWithholdsDatabase, servingStatementArms } from "@/lib/mcp/tools/statement-arms";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { resetCache } from "@/lib/seed";
import type { DatabaseType } from "@/lib/types";
import { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile, type SeedEntry } from "../../helpers/mcp-fixtures";
import { connectClient, handlerServe, testAuthInfo, type Negotiation } from "../../helpers/mcp-harness";
import { mcpPackageLanguageCatalog } from "../../helpers/agent-package-catalog";
import { acmereadData } from "../../helpers/declared-agent-language";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  opensLocalFile,
  packageRow,
} from "../../helpers/package-catalog";
import {
  legacyRegisterEngines,
  legacyRegisterTable,
  legacyStatementLanguageTable,
} from "../../helpers/legacy-register";
import {
  type PlantedMcpSqlSeeds,
  plantedRows,
  plantMcpSqlSeeds,
  servePlantedSql,
} from "../../helpers/mcp-planted-sql-seed";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

/** The engines whose legacy row of the grant register grants agent execution, in catalog order. */
const AGENT_EXECUTION = legacyRegisterEngines("agentExecution");

const exposable = legacyRegisterTable("exposable");
const statementRead = legacyRegisterTable("statementRead");
const statementLanguage = legacyStatementLanguageTable();

const STAND_IN_AGENT_PASSWORD_MARKER = ["not", "a", "real", "agent", "password", "marker"].join("-");

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-list-"));
const serve = handlerServe(testAuthInfo());
/**
 * The planted SQL and file engines (tests/helpers/mcp-planted-sql-seed.ts), installed for the describes above the one
 * of an admitted package's engine, whose cases install catalogs of their own.
 */
const providers = scratchDirectory("studio-mcp-list-planted-");
let planted: PlantedMcpSqlSeeds;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  planted = await plantMcpSqlSeeds(providers);
});

afterEach(async () => {
  await resetMcpTestState();
});

afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(providers);
  rmSync(dir, { recursive: true, force: true });
});

interface Listed {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, any>;
}

async function list(args: Record<string, unknown> = {}, negotiation: Negotiation = "legacy"): Promise<Listed> {
  const session = await connectClient(serve, { negotiation });
  try {
    return (await session.client.callTool({ name: "list_connections", arguments: args })) as Listed;
  } finally {
    await session.close();
  }
}

/** What the handler returned, measured as byte_size is: the era's own additions left out. */
const handlerBytes = (result: Listed) =>
  new TextEncoder().encode(JSON.stringify({ content: result.content, structuredContent: result.structuredContent }))
    .byteLength;

/** A seed of the planted file engine, offered to admins alone unless a case names its roles. */
const shop = (): SeedEntry => ({
  id: "shop",
  type: planted.file.id,
  database: "/srv/libredb/data/shop.db",
  environment: "production",
});
const ANALYTICS: SeedEntry = {
  id: "analytics",
  type: "postgres",
  host: "db.internal",
  port: 5432,
  database: "analytics",
};

describe("the answer", () => {
  test.each(["legacy", "pinned"] as const)(
    "is the connections structured, in one compact JSON block and no notice (%s)",
    async (negotiation) => {
      writeSeedFile(dir, [shop(), ANALYTICS]);
      const result = await list({}, negotiation);
      expect(result.isError ?? false).toBe(false);
      expect(result.structuredContent).toEqual({
        connections: [
          {
            id: "seed:shop",
            name: "shop",
            engine: planted.file.id,
            database: "shop.db",
            environment: "production",
            read_tool: "run_read_query",
          },
          {
            id: "seed:analytics",
            name: "analytics",
            engine: "postgres",
            database: "analytics",
            read_tool: "run_read_query",
          },
        ],
        total_connections: 2,
        has_more: false,
        next_offset: null,
      });
      expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
      // No notice of any kind: every notice opens with these words, so the check cannot pass on a reworded one.
      expect(result.content.some((block) => block.text.startsWith("The next content block"))).toBe(false);
    },
  );

  test("carries no read_only, host, port, user, password, connection string or file path", async () => {
    writeSeedFile(dir, [shop(), { ...ANALYTICS, environment: "production" }]);
    const text = JSON.stringify(await list());
    for (const hidden of ["read_only", "db.internal", "5432", "/srv/libredb", "password", "connectionString"]) {
      expect(text).not.toContain(hidden);
    }
  });

  test("carries no server-side marker of whom a seed is offered to", async () => {
    writeSeedFile(dir, [{ ...ANALYTICS, roles: ["admin", "user"] }]);
    const result = await list();
    expect(result.structuredContent?.connections).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("sharedWithNonAdminRoles");
  });

  test("carries neither field of an agent credential, nor either value, on any page", async () => {
    const agent = { agentUser: "not-a-real-agent-user-marker", agentPassword: STAND_IN_AGENT_PASSWORD_MARKER };
    const many = Array.from({ length: 40 }, (_, index) => ({ ...ANALYTICS, id: `analytics-${index}`, ...agent }));
    writeSeedFile(dir, [shop(), ...many]);
    let offset: number | null = 0;
    let listed = 0;
    while (offset !== null) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the offset of the one after it.
      const result: Listed = await list({ offset });
      const text = JSON.stringify(result);
      for (const hidden of ["agentUser", "agentPassword", "agent_user", "not-a-real-agent"]) {
        expect(text).not.toContain(hidden);
      }
      listed += result.structuredContent?.connections.length ?? 0;
      offset = result.structuredContent?.next_offset ?? null;
    }
    expect(listed).toBe(41);
  });

  test("names a file-based database by its file name alone, a Windows path included", async () => {
    writeSeedFile(dir, [
      { id: "warehouse", type: "duckdb", database: "C:\\data\\warehouse.duckdb" },
      { id: "notes", type: "libredb", database: "/var/lib/studio/notes.libredb" },
    ]);
    const databases = (await list()).structuredContent?.connections.map(
      (connection: { database: string }) => connection.database,
    );
    expect(databases).toEqual(["warehouse.duckdb", "notes.libredb"]);
  });

  test("names the tool that runs a statement on each connection, and null where inspect_schema is the read", async () => {
    // The expected tool of each row comes from the served-engine resolver, which list_connections also answers from,
    // so the two independent pins are the wire's own tools/list and the records read directly, in both directions:
    // a row names a tool exactly when agent mode executes on the engine, MCP offers it, its statement read is open
    // and its language declares a facet, and then the facet's own tool. Druid is the control seed that only its
    // statement-read record keeps closed; Snowflake and InfluxDB over InfluxQL are closed by their other records.
    const CLUSTER = {
      id: "cluster",
      type: "kubernetes",
      host: "api.example",
      port: 6443,
      database: "shop",
      password: "TEST_PASSWORD",
    };
    const WAREHOUSE = {
      id: "warehouse",
      type: "snowflake",
      host: "org-account",
      user: "svc",
      role: "RO",
      password: "token",
      authMethod: "pat",
    };
    const seeds = [
      { id: "events", type: "clickhouse", host: "127.0.0.1", port: 8123, database: "demo" },
      { id: "metrics", type: "influxdb3", host: "127.0.0.1", port: 8181, database: "home" },
      { id: "legacy-metrics", type: "influxdb", host: "127.0.0.1", port: 8086, database: "home" },
      { id: "search", type: "elasticsearch", host: "127.0.0.1", port: 9200 },
      { id: "fork-search", type: "opensearch", host: "127.0.0.1", port: 9201 },
      { id: "ledger", type: "oracle", host: "127.0.0.1", port: 1521, database: "FREEPDB1" },
      { id: "mainframe", type: "db2", host: "127.0.0.1", port: 50000, database: "SAMPLE" },
      { id: "ring", type: "cassandra", host: "127.0.0.1", port: 9042, database: "shop" },
      { id: "mongo", type: "mongodb", host: "127.0.0.1", port: 27017, database: "app" },
      { id: "travel", type: "couchbase", host: "127.0.0.1", port: 8091, database: "travel" },
      CLUSTER,
      { id: "kv", type: "libredb", database: join(dir, "kv.libredb") },
      { id: "semantic", type: "weaviate", host: "127.0.0.1", port: 8080 },
      { id: "vectors", type: "qdrant", host: "127.0.0.1", port: 6333 },
      { id: "embeddings", type: "milvus", host: "127.0.0.1", port: 19530 },
      { id: "broker", type: "rabbitmq", host: "127.0.0.1", port: 15672 },
      { id: "cache", type: "redis", host: "127.0.0.1", port: 6379 },
      { id: "olap", type: "druid", host: "127.0.0.1", port: 8888 },
      WAREHOUSE,
    ];
    writeSeedFile(dir, seeds);
    const session = await connectClient(serve);
    try {
      const listed = new Set((await session.client.listTools()).tools.map((tool) => tool.name));
      const answer = (await session.client.callTool({ name: "list_connections", arguments: {} })) as Listed;
      const rows: Array<{ id: string; read_tool: string | null }> = answer.structuredContent?.connections;
      expect(rows.map((row) => [row.id, row.read_tool])).toEqual(
        seeds.map((seed) => [`seed:${seed.id}`, mcpStatementToolFor(seed.type as DatabaseType)]),
      );
      const served = new Set<string>(servingStatementArms().flatMap((arm) => arm.types));
      for (const [index, row] of rows.entries()) {
        const type = seeds[index].type as DatabaseType;
        if (row.read_tool !== null) expect(listed.has(row.read_tool)).toBe(true);
        expect(row.read_tool === null).toBe(!served.has(type));
        const language = statementLanguage[type];
        const facet = language === null ? null : agentLanguageMcpFacets()[language];
        const open = AGENT_EXECUTION.includes(type) && exposable[type] && statementRead[type];
        expect([row.id, row.read_tool]).toEqual([row.id, open && facet !== null ? facet.tool : null]);
      }
      const closed = new Set(["seed:legacy-metrics", "seed:olap", "seed:warehouse"]);
      expect(rows.filter((row) => closed.has(row.id)).map((row) => [row.id, row.read_tool])).toEqual([
        ["seed:legacy-metrics", null],
        ["seed:olap", null],
        ["seed:warehouse", null],
      ]);
      expect([AGENT_EXECUTION.includes("druid"), exposable.druid, statementRead.druid]).toEqual([true, true, false]);
    } finally {
      await session.close();
    }
  });

  test("with no seed file at all is the empty list", async () => {
    process.env.SEED_CONFIG_PATH = join(dir, "absent-seed-connections.yaml");
    resetCache();
    expect((await list()).structuredContent).toEqual({
      connections: [],
      total_connections: 0,
      has_more: false,
      next_offset: null,
    });
  });

  test("is filtered by environment before it is counted", async () => {
    writeSeedFile(dir, [shop(), ANALYTICS]);
    const result = await list({ environment: "production" });
    expect(result.structuredContent?.connections.map((connection: { id: string }) => connection.id)).toEqual([
      "seed:shop",
    ]);
    expect(result.structuredContent?.total_connections).toBe(1);
  });
});

describe("a connection no tool can read", () => {
  const ALICE: McpCaller = { username: "alice", role: "admin" };
  const BOB: McpCaller = { username: "bob", role: "user" };
  let savedGovernance: string | undefined;
  let savedEnabledProviders: string | undefined;

  // The listing and editorExecutionContext both read GOVERNANCE_SOURCE, and acquiring a provider reads
  // LIBREDB_ENABLED_PROVIDERS, so a developer's setting of either is set aside.
  beforeEach(() => {
    savedGovernance = process.env.GOVERNANCE_SOURCE;
    delete process.env.GOVERNANCE_SOURCE;
    savedEnabledProviders = process.env.LIBREDB_ENABLED_PROVIDERS;
    delete process.env.LIBREDB_ENABLED_PROVIDERS;
  });

  afterEach(() => {
    if (savedGovernance === undefined) delete process.env.GOVERNANCE_SOURCE;
    else process.env.GOVERNANCE_SOURCE = savedGovernance;
    if (savedEnabledProviders === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
    else process.env.LIBREDB_ENABLED_PROVIDERS = savedEnabledProviders;
  });

  /** One list_connections call with no arguments, through the production handler, as `caller`'s token. */
  async function listAs(caller: McpCaller): Promise<Listed> {
    const session = await connectClient(handlerServe(testAuthInfo(caller)));
    try {
      return (await session.client.callTool({ name: "list_connections", arguments: {} })) as Listed;
    } finally {
      await session.close();
    }
  }

  test.each([
    ["every role, to an admin token", ALICE, ["*"]],
    ["the user role, to a user token", BOB, ["user"]],
    ["admin and user, to an admin token, as a seed another role can use opens for no caller", ALICE, ["admin", "user"]],
  ] as const)(
    "a seed of an engine whose record refuses denied file access, offered to %s, lists read_tool null and the unavailable sentence",
    async (_, caller, roles) => {
      writeSeedFile(dir, [{ ...shop(), roles }]);
      expect((await listAs(caller)).structuredContent?.connections).toEqual([
        {
          id: "seed:shop",
          name: "shop",
          engine: planted.file.id,
          database: "shop.db",
          environment: "production",
          read_tool: null,
          unavailable: MCP_CONNECTION_UNAVAILABLE_TEXT,
        },
      ]);
    },
  );

  test("a seed of an engine whose record refuses denied file access, offered to admins alone, keeps its read tool for an admin token, and carries no unavailable", async () => {
    writeSeedFile(dir, [{ ...shop(), roles: ["admin"] }]);
    expect((await listAs(ALICE)).structuredContent?.connections).toEqual([
      {
        id: "seed:shop",
        name: "shop",
        engine: planted.file.id,
        database: "shop.db",
        environment: "production",
        read_tool: "run_read_query",
      },
    ]);
  });

  test("a DuckDB seed offered to every role keeps its read tool, since DuckDB confines a handle opened with file access denied", async () => {
    writeSeedFile(dir, [
      { id: "warehouse", type: "duckdb", database: "/srv/libredb/data/warehouse.duckdb", roles: ["*"] },
    ]);
    expect((await listAs(BOB)).structuredContent?.connections).toEqual([
      {
        id: "seed:warehouse",
        name: "warehouse",
        engine: "duckdb",
        database: "warehouse.duckdb",
        read_tool: "run_read_query",
      },
    ]);
  });

  test("a connection lists unavailable exactly where opening it for the token's caller is refused, for its statements and its metadata", async () => {
    const file = join(dir, "agree.db");
    const type = planted.file.id;
    servePlantedSql(type, () => plantedRows([], []));
    writeSeedFile(dir, [
      { id: "everyone", type, database: file, roles: ["*"] },
      { id: "both", type, database: file, roles: ["admin", "user"] },
      { id: "users", type, database: file, roles: ["user"] },
      { id: "admins", type, database: file, roles: ["admin"] },
    ]);
    const outcomeOf = (acquisition: Promise<unknown>) =>
      acquisition.then(
        () => "opened",
        (error: unknown) =>
          error instanceof Error && error.message.includes(planted.fileRefusal) ? "refused" : String(error),
      );
    const seen: Array<[string, string, boolean, string, string]> = [];
    for (const caller of [ALICE, BOB]) {
      // oxlint-disable-next-line no-await-in-loop -- one caller at a time.
      const rows: Array<{ id: string; unavailable?: string }> = (await listAs(caller)).structuredContent?.connections;
      const context = new McpConnectionContext(caller);
      for (const row of rows) {
        // oxlint-disable-next-line no-await-in-loop -- one caller at a time.
        const connection = await context.resolve(row.id);
        if (connection === null || connection === MCP_CONNECTIONS_UNREADABLE)
          throw new Error(`${row.id} did not resolve`);
        // oxlint-disable-next-line no-await-in-loop -- one caller at a time.
        const readOnly = await outcomeOf(context.statementTarget(connection, { signal: new AbortController().signal }));
        // oxlint-disable-next-line no-await-in-loop -- one caller at a time.
        const operations = await outcomeOf(
          context.metadataTarget(connection, { signal: new AbortController().signal }),
        );
        seen.push([caller.role, row.id, row.unavailable !== undefined, readOnly, operations]);
      }
    }
    expect(seen).toEqual([
      ["admin", "seed:everyone", true, "refused", "refused"],
      ["admin", "seed:both", true, "refused", "refused"],
      ["admin", "seed:admins", false, "opened", "opened"],
      ["user", "seed:everyone", true, "refused", "refused"],
      ["user", "seed:both", true, "refused", "refused"],
      ["user", "seed:users", true, "refused", "refused"],
    ]);
  });

  test("a page holding an unavailable connection is one audit event, as every list is", async () => {
    writeSeedFile(dir, [{ ...shop(), roles: ["*"] }, ANALYTICS]);
    await listAs(ALICE);
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "mcp_operation");
    expect(events.map((event) => [event.action, event.target, event.result, event.reason])).toEqual([
      ["list_connections", "mcp/decision", "success", undefined],
    ]);
  });
});

describe("paging under the 32 KiB cap", () => {
  const MANY: SeedEntry[] = Array.from({ length: 300 }, (_, index) => ({
    id: `conn-${index}`,
    type: "postgres",
    host: "db.internal",
    database: `database_${index}`,
    name: `${"connection name written out at length ".repeat(3)}${index}`,
  }));

  test("lists every connection exactly once across pages, each page within the cap", async () => {
    writeSeedFile(dir, MANY);
    const seen: string[] = [];
    let offset = 0;
    let pages = 0;
    for (;;) {
      const result = await list({ offset });
      pages += 1;
      expect(handlerBytes(result)).toBeLessThanOrEqual(MCP_RESULT_CAP_BYTES);
      seen.push(...result.structuredContent?.connections.map((connection: { id: string }) => connection.id));
      if (!result.structuredContent?.has_more) break;
      expect(result.structuredContent.next_offset).toBe(offset + result.structuredContent.connections.length);
      offset = result.structuredContent.next_offset;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(MANY.map((entry) => `seed:${entry.id}`));
  });

  test("an entry that alone does not fit ends the page before it, and is then refused by name and recorded as too large", async () => {
    writeSeedFile(dir, [
      ANALYTICS,
      { id: "huge", type: "postgres", host: "db.internal", database: "d".repeat(40_000) },
    ]);
    const first = await list();
    expect(first.structuredContent).toMatchObject({ has_more: true, next_offset: 1 });
    const refused = await list({ offset: 1 });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toBeUndefined();
    expect(refused.content).toEqual([
      {
        type: "text",
        text: "The connection seed:huge cannot be listed within the 32 KiB result limit on its own. Ask the operator to shorten that seed entry.",
      },
    ]);
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "mcp_operation");
    expect(events.map((event) => [event.action, event.result, event.reason])).toEqual([
      ["list_connections", "success", undefined],
      ["list_connections", "failure", "mcp_result_too_large"],
    ]);
  });
});

describe("the audit record", () => {
  test("is one mcp_operation event for the token's user, with no connection", async () => {
    writeSeedFile(dir, [shop()]);
    await list();
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "mcp_operation");
    expect(events).toEqual([
      expect.objectContaining({ action: "list_connections", target: "mcp/decision", user: "alice", result: "success" }),
    ]);
    expect(events[0].connectionName).toBeUndefined();
  });

  test("that cannot be written withholds the list behind the fixed error", async () => {
    writeSeedFile(dir, [shop()]);
    const sink = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const result = await list();
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: "text", text: "The call was not run because its audit record could not be written." },
      ]);
      expect(errorLog).toHaveBeenCalledTimes(1);
    } finally {
      sink.mockRestore();
      errorLog.mockRestore();
    }
  });
});

describe("the registration", () => {
  test.each(["legacy", "pinned"] as const)(
    "gives the tool its title, description, annotations and output schema (%s)",
    async (negotiation) => {
      writeSeedFile(dir, [shop()]);
      const session = await connectClient(serve, { negotiation });
      try {
        const tool = (await session.client.listTools()).tools.find(
          (candidate) => candidate.name === "list_connections",
        );
        expect(tool?.title).toBe("List connections");
        expect(tool?.description).toBe(LIST_CONNECTIONS_DESCRIPTION);
        expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
        expect(tool?.outputSchema?.type).toBe("object");
        expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(["environment", "offset"]);
      } finally {
        await session.close();
      }
    },
  );

  test("says a connection that carries unavailable cannot be read by any tool, right after what read_tool names", () => {
    expect(LIST_CONNECTIONS_DESCRIPTION).toContain(
      "Each connection's read_tool names the tool that runs a statement on it, or is null where inspect_schema is the only read. A connection that carries unavailable cannot be read by any tool, and unavailable says why and what an operator changes.",
    );
  });
});

// An admitted package's engine is listed by its record (docs/providers/CONTRACT.md, clause C-107): with no register row
// offering it to MCP it carries the exposure refusal; with one granting no statement language it is listed with no read
// tool, since no statement tool serves it, and no database, since no reviewed language says what that setting is; with
// one granting its own declared language it is listed with that language's tool; and its database is then listed whole,
// since a package's record opens no host file.
describe("a connection of an engine an admitted provider package serves", () => {
  // Each case installs a catalog of its own, so the planted one is forgotten first.
  beforeAll(() => {
    forgetServerCatalog();
  });

  afterEach(() => {
    forgetServerCatalog();
  });

  /** list_connections' handler over a context that lists `listed` for an admin. */
  async function listed(records: readonly Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
    let handler: ((args: unknown, ctx: unknown) => Promise<{ structuredContent?: unknown }>) | undefined;
    const registerTool = (_name: string, _config: unknown, callback: typeof handler) => {
      handler = callback;
    };
    const context = {
      caller: { username: "alice", role: "admin" },
      visibleConnections: async () => records,
    } as unknown as McpConnectionContext;
    registerListConnections({ registerTool } as unknown as McpServer, context);
    if (handler === undefined) throw new Error("list_connections was not registered");
    const result = await handler(
      { environment: "all", offset: 0 },
      { mcpReq: { signal: new AbortController().signal } },
    );
    return (result.structuredContent as { connections: Record<string, unknown>[] }).connections;
  }

  const record = (type: string, database = "/srv/acme/store.db") => ({
    id: `seed:${type}`,
    name: "Acme Store",
    type,
    database,
    createdAt: new Date(),
    managed: true,
    roles: ["admin"],
    seedId: type,
  });

  test("a package engine's connection is listed by its record, with the exposure refusal where no row grants it", async () => {
    const exposed = (engine: EditableEngine) => {
      engine.mcp = { ...engine.mcp, exposable: true };
    };
    const rowed = admittedFor("acme-list-rowed", admittedManifest("acmelistrowed", exposed));
    const bare = admittedFor("acme-list-bare", admittedManifest("acmelistbare", exposed));
    const register = parseGrantRegister(
      [
        packageRow(rowed, "acmelistrowed", {
          exposable: true,
          agentCredentialRequired: false,
          readRootsRequired: false,
          deniedFileAccessRefusal: null,
        }),
      ],
      LEGACY_ENGINE_IDS,
    );
    installServerCatalog(composeServerCatalog([rowed, bare], [], register));
    expect(await listed([record("acmelistbare"), record("acmelistrowed")])).toEqual([
      {
        id: "seed:acmelistbare",
        name: "Acme Store",
        engine: "acmelistbare",
        read_tool: null,
        unavailable: MCP_ENGINE_NOT_OFFERED_TEXT,
      },
      {
        id: "seed:acmelistrowed",
        name: "Acme Store",
        engine: "acmelistrowed",
        read_tool: null,
      },
    ]);
  });

  test("a package engine's database setting is withheld while its row grants no statement language", async () => {
    const exposed = (engine: EditableEngine) => {
      engine.mcp = { ...engine.mcp, exposable: true };
    };
    const pkg = admittedFor("acme-list-db", admittedManifest("acmelistdb", exposed));
    const register = parseGrantRegister(
      [
        packageRow(pkg, "acmelistdb", {
          exposable: true,
          agentCredentialRequired: false,
          readRootsRequired: false,
          deniedFileAccessRefusal: null,
        }),
      ],
      LEGACY_ENGINE_IDS,
    );
    installServerCatalog(composeServerCatalog([pkg], [], register));
    // Through a seed file, so the entry is the one the seed loader parses by its engine's record.
    writeSeedFile(dir, [{ id: "acmedb", type: "acmelistdb", host: "acme.internal", database: "acme" }]);
    expect((await list()).structuredContent?.connections).toEqual([
      { id: "seed:acmedb", name: "acmedb", engine: "acmelistdb", read_tool: null },
    ]);

    // A row granting a language whose arm does not withhold the setting lists it.
    forgetServerCatalog();
    const data = acmereadData("acmelistdbql", "run_acmelistdb_read");
    installServerCatalog(mcpPackageLanguageCatalog({ id: "acmelistdblang", data }));
    writeSeedFile(dir, [{ id: "acmedb", type: "acmelistdblang", host: "acme.internal", database: "acme" }]);
    expect((await list()).structuredContent?.connections).toEqual([
      {
        id: "seed:acmedb",
        name: "acmedb",
        engine: "acmelistdblang",
        database: "acme",
        read_tool: data.agent?.mcp?.tool,
      },
    ]);
  });

  test("a package engine granted its own language is listed with that language's tool as its read tool", async () => {
    const data = acmereadData("acmelistlangql", "run_acmelistlang_read");
    // Its row states that it opens no local file, so the database the assertion lists whole is no host file.
    installServerCatalog(mcpPackageLanguageCatalog({ id: "acmelistlang", data, row: { opensLocalFile: false } }));
    expect(await listed([record("acmelistlang")])).toEqual([
      {
        id: "seed:acmelistlang",
        name: "Acme Store",
        engine: "acmelistlang",
        database: "/srv/acme/store.db",
        read_tool: data.agent?.mcp?.tool,
      },
    ]);
  });

  test("a package engine granted a local file is listed by its file name alone, a Windows path included", async () => {
    const plant = (id: string, opens: boolean, declare?: (engine: EditableEngine) => void) => {
      forgetServerCatalog();
      const data = acmereadData(`${id}ql`, `run_${id}_read`);
      installServerCatalog(mcpPackageLanguageCatalog({ id, data, declare, row: { opensLocalFile: opens } }));
      return data.agent?.mcp?.tool;
    };
    // The path is text here and is never resolved, so both separators cut it on every platform.
    const tool = plant("acmelistfile", true, opensLocalFile);
    expect(await listed([record("acmelistfile", "/srv/acme/data/store.db")])).toEqual([
      { id: "seed:acmelistfile", name: "Acme Store", engine: "acmelistfile", database: "store.db", read_tool: tool },
    ]);
    expect((await listed([record("acmelistfile", "C:\\data\\store.db")]))[0]?.database).toBe("store.db");

    // Through a seed file, so the entry is the one the seed loader parses by its engine's record.
    writeSeedFile(dir, [{ id: "acmestore", type: "acmelistfile", database: "/srv/acme/data/store.db" }]);
    expect((await list()).structuredContent?.connections).toEqual([
      { id: "seed:acmestore", name: "acmestore", engine: "acmelistfile", database: "store.db", read_tool: tool },
    ]);

    // An engine that declares further fields still reads its database as the file the admission reads.
    plant("acmelistfields", true, (engine) => {
      opensLocalFile(engine);
      engine.connection.fields = ["database", "user"];
    });
    expect((await listed([record("acmelistfields")]))[0]?.database).toBe("store.db");

    // A row that grants no local file lists the setting whole.
    plant("acmelistnofile", false);
    expect((await listed([record("acmelistnofile")]))[0]?.database).toBe("/srv/acme/store.db");
  });

  test("each listed database is cut to a file name exactly where the engine's record holds a host file, the same as before for every legacy engine", async () => {
    const rows = await listed(SHIPPED_DATABASE_TYPES.map((type) => record(type, "/srv/acme/data/store.db")));
    expect(rows.map((row) => row.engine)).toEqual([...SHIPPED_DATABASE_TYPES]);
    for (const row of rows) {
      const type = row.engine as DatabaseType;
      const expected = mcpWithholdsDatabase(type)
        ? undefined
        : isFileBased(getDBConfig(type))
          ? "store.db"
          : "/srv/acme/data/store.db";
      expect([type, row.database]).toEqual([type, expected]);
    }
    // Vacuity: both answers occur.
    expect(rows.some((row) => row.database === "store.db")).toBe(true);
    expect(rows.some((row) => row.database === "/srv/acme/data/store.db")).toBe(true);
  });
});
