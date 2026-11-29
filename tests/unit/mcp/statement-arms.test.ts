/**
 * The MCP statement arms: one per statement language, total over the language ids, each built from its language's MCP
 * facet, reading its engines from the one served-engine resolver, and each non-SQL arm reading and fencing its statement
 * with the agent's own adapter, so an MCP client meets the agent's sentences. Every tool-name list MCP keeps is derived
 * from the arms.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { type AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import {
  agentLanguageMcpFacets,
  type AgentDeclaredMcpTool,
  type AgentLanguageMcpFacet,
  type AgentLanguageMcpTool,
  MODULE_MCP_TOOLS,
} from "@/lib/agent/languages/mcp";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import { composeDeclaredMcpFacet } from "@/lib/agent/languages/declared-mcp";
import { shippedStatementLanguages } from "../../helpers/declared-language-census";
import { shippedDeclaredLanguage, shippedDeclaredMcpTool } from "../../helpers/shipped-declared-language";
import { languageServer, serverLanguageClientPack } from "@/lib/agent/languages/server";
import { namedList } from "@/lib/agent/engine-support";
import { getDBConfig } from "@/lib/db-ui-config";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { ByteBudgetRefusal, RowBudgetRefusal, UnknownProviderError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { typeIdRefusal, unknownTypeSentence } from "@/lib/db/type-id";
import { relationKindIds } from "@/lib/db/object-kinds";
import type { McpToolAction } from "@/lib/mcp/audit";
import { MCP_ENGINE_NOT_OFFERED_TEXT } from "@/lib/mcp/availability";
import type { McpConnectionContext } from "@/lib/mcp/context";
import { MCP_UNTRUSTED_NOTICE } from "@/lib/mcp/output";
import { mcpToolInputSchemas, type McpToolName } from "@/lib/mcp/tools";
import { listedConnectionSchema, registerListConnections } from "@/lib/mcp/tools/list-connections";
import {
  classifyReadQueryFailure,
  MCP_STATEMENT_LIMITS,
  MCP_TIMEOUT_BOUNDS_MS,
} from "@/lib/mcp/tools/read-query-limits";
import { RUN_READ_QUERY_DESCRIPTION, RUN_READ_QUERY_TYPES } from "../../helpers/run-read-query";
import { registerStatementTools } from "@/lib/mcp/tools/run-statement";
import { mcpStatementEngines } from "@/lib/mcp/tools/served-engines";
import {
  type McpStatementSurface,
  mcpStatementSurface,
  type McpStatementTool,
  mcpStatementArm,
  mcpStatementToolFor,
  mcpTablelessReadTool,
  listedStatementArms,
  mcpWithholdsDatabase,
  servingStatementArms,
} from "@/lib/mcp/tools/statement-arms";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../../helpers/census-connection";
import { admittedFor, admittedManifest, withCatalog } from "../../helpers/package-catalog";
import { mcpPackageLanguageCatalog } from "../../helpers/agent-package-catalog";
import { acmereadData } from "../../helpers/declared-agent-language";
import { legacyRegisterTable, legacyStatementLanguageTable } from "../../helpers/legacy-register";
import { AGENT_LANGUAGE_COPY } from "../../helpers/bundled-agent-registry";

const statementRead = legacyRegisterTable("statementRead");
/** The SDK's manifest schema, from this file's directory. */
const SDK_SCHEMA = "../../../packages/provider-sdk/src/manifest/manifest.schema.json";
const statementLanguage = legacyStatementLanguageTable();

/**
 * The bundled set's arms: nothing is installed when this file loads, and every case that reads them runs with nothing
 * installed, so they are the composition every read of the accessor answers here.
 */
const BUNDLED_ARMS = mcpStatementSurface().arms;
const ARMS = Object.values(BUNDLED_ARMS).flatMap((arm) => (arm === null ? [] : [arm]));
const RUN_READ_QUERY_ARM = mcpStatementArm("run_read_query");
const RUN_KUBECTL_READ_ARM = mcpStatementArm("run_kubectl_read");
const RUN_MONGO_COMMAND_ARM = mcpStatementArm("run_mongo_command");
const RUN_LIBREDB_READ_ARM = mcpStatementArm("run_libredb_read");
const RUN_QDRANT_READ_ARM = mcpStatementArm("run_qdrant_read");
const RUN_ETCD_READ_ARM = mcpStatementArm("run_etcd_read");
const RUN_RABBITMQ_READ_ARM = mcpStatementArm("run_rabbitmq_read");
const RUN_CYPHER_READ_ARM = mcpStatementArm("run_cypher_read");
const RUN_REDIS_READ_ARM = mcpStatementArm("run_redis_read");
const RUN_WEAVIATE_READ_ARM = mcpStatementArm("run_weaviate_read");
const RUN_MTCONNECT_READ_ARM = mcpStatementArm("run_mtconnect_read");
const RUN_MILVUS_READ_ARM = mcpStatementArm("run_milvus_read");
const RUN_MQTT_READ_ARM = mcpStatementArm(shippedDeclaredMcpTool("mqttread"));
const RUN_SPARKPLUG_READ_ARM = mcpStatementArm("run_sparkplug_read");
const RUN_SNMP_READ_ARM = mcpStatementArm("run_snmp_read");
const RUN_OPCUA_READ_ARM = mcpStatementArm("run_opcua_read");
const RUN_S3_READ_ARM = mcpStatementArm("run_s3_read");
const RunKubectlReadInputSchema = RUN_KUBECTL_READ_ARM.inputSchema;
const RunReadQueryInputSchema = RUN_READ_QUERY_ARM.inputSchema;
const RunMongoCommandInputSchema = RUN_MONGO_COMMAND_ARM.inputSchema;
const RunLibredbReadInputSchema = RUN_LIBREDB_READ_ARM.inputSchema;
const RunQdrantReadInputSchema = RUN_QDRANT_READ_ARM.inputSchema;
const RunRabbitmqReadInputSchema = RUN_RABBITMQ_READ_ARM.inputSchema;
const RunCypherReadInputSchema = RUN_CYPHER_READ_ARM.inputSchema;
const RunRedisReadInputSchema = RUN_REDIS_READ_ARM.inputSchema;
const RunMtconnectReadInputSchema = RUN_MTCONNECT_READ_ARM.inputSchema;
const RunS3ReadInputSchema = RUN_S3_READ_ARM.inputSchema;

/** True only when `A` and `B` are the same union, member for member. */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** The tools every engine shares, which no language's facet declares. */
const SHARED_TOOLS = ["list_connections", "inspect_schema"] as const;

describe("the statement arms", () => {
  test("is total over the statement languages, and keyed by the language each arm reads", () => {
    expect(Object.keys(BUNDLED_ARMS).sort()).toEqual(Object.keys(AGENT_LANGUAGE_COPY).sort());
    for (const [language, arm] of Object.entries(BUNDLED_ARMS)) {
      if (arm !== null) expect(arm.language).toBe(language as (typeof arm)["language"]);
    }
  });

  test("every declared facet has its arm, keyed by the facet's language and named by the facet's tool", () => {
    for (const [language, facet] of Object.entries(agentLanguageMcpFacets())) {
      if (facet === null) continue;
      const arm = BUNDLED_ARMS[language as keyof McpStatementSurface["arms"]];
      expect(arm?.tool).toBe(facet.tool);
      expect(arm?.language).toBe(language as never);
    }
  });

  test("the tool names are distinct, run_<word>_<read|query|command> shaped, a word a digit may end, and none is a metadata tool's", () => {
    const tools = ARMS.map((arm) => arm.tool);
    expect(new Set(tools).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool).toMatch(/^run_[a-z][a-z0-9]*_(?:read|query|command)$/);
      expect(SHARED_TOOLS as readonly string[]).not.toContain(tool);
    }
  });

  test("a language with no MCP tool yet has no arm, and its engine no read tool", () => {
    const idle = Object.entries(agentLanguageMcpFacets()).filter(([, facet]) => facet === null);
    expect(idle).not.toEqual([]);
    for (const [language] of idle) {
      expect(BUNDLED_ARMS[language as keyof McpStatementSurface["arms"]]).toBeNull();
      for (const type of SHIPPED_DATABASE_TYPES.filter((shipped) => statementLanguage[shipped] === language))
        expect(mcpStatementToolFor(type)).toBeNull();
    }
  });

  test("an arm's argument and refusal noun are its language's composed copy, the browser projection's own for every bundled language", () => {
    expect(ARMS.length).toBeGreaterThan(0);
    for (const language of Object.keys(AGENT_LANGUAGE_COPY) as (keyof typeof AGENT_LANGUAGE_COPY)[]) {
      // The copy the server composes for each language is the very object the browser's projection holds.
      expect([language, serverLanguageClientPack(language).copy === AGENT_LANGUAGE_COPY[language]]).toEqual([
        language,
        true,
      ]);
    }
    for (const arm of ARMS)
      expect([arm.tool, arm.argument]).toEqual([arm.tool, AGENT_LANGUAGE_COPY[arm.language].argument]);
    expect(() => serverLanguageClientPack("acmenone" as never)).toThrow("no client facet for acmenone");
  });

  test("is built from the languages' MCP facets, one arm per declared facet, in the registry's order", () => {
    expect(Object.keys(BUNDLED_ARMS)).toEqual(Object.keys(agentLanguageMcpFacets()));
    for (const [language, facet] of Object.entries(agentLanguageMcpFacets())) {
      const arm = BUNDLED_ARMS[language as keyof McpStatementSurface["arms"]];
      expect(arm === null).toBe(facet === null);
      if (facet === null) continue;
      expect(arm?.tool).toBe(facet?.tool);
      expect(arm?.title).toBe(facet?.title);
      expect(arm?.paging).toBe(facet?.paging);
      expect(arm?.holdsNoTables).toBe(facet?.holdsNoTables);
      expect(arm?.inputSchema.shape[arm.argument]).toBe(facet?.statementInput as never);
      expect(Object.hasOwn(arm?.inputSchema.shape ?? {}, "database")).toBe(facet?.takesDatabase);
    }
  });

  test("takes the shared least timeout, 500 ms, unless its facet declares one, and refuses below it in its words", () => {
    for (const arm of ARMS) {
      const facet = agentLanguageMcpFacets()[arm.language] as AgentLanguageMcpFacet;
      const least = facet.leastTimeout?.ms ?? 500;
      const timeoutIssues = (timeout_ms: number) =>
        (arm.inputSchema.safeParse({ connection_id: "seed:c", timeout_ms }).error?.issues ?? [])
          .filter((issue) => issue.path.join(".") === "timeout_ms")
          .map((issue) => issue.message);
      expect(timeoutIssues(least)).toEqual([]);
      expect(timeoutIssues(least - 1)).toHaveLength(1);
      if (facet.leastTimeout !== undefined) {
        expect(timeoutIssues(least - 1)).toEqual([
          `timeout_ms must be at least ${least} for ${arm.tool}: ${facet.leastTimeout.why}`,
        ]);
      }
    }
    expect<readonly string[]>(
      ARMS.filter((arm) => (agentLanguageMcpFacets()[arm.language] as AgentLanguageMcpFacet).leastTimeout).map(
        (arm) => arm.tool,
      ),
    ).toEqual(["run_sparkplug_read", "run_mqtt_read"]);
  });

  test("carries the provider's warnings as notes only where its facet says they are Studio's own sentences", () => {
    for (const arm of ARMS) {
      const facet = agentLanguageMcpFacets()[arm.language] as AgentLanguageMcpFacet;
      expect(arm.answersWarnings).toBe(facet.answersWarnings === true);
    }
    // The window tools say what a window cannot; SNMP names the withheld subtrees a read stepped over or answered; S3
    // says a pinned connection's bucket list holds its one bucket; OPC UA lists the read roots and counts a member's
    // references that lead outside them.
    for (const arm of [
      RUN_MQTT_READ_ARM,
      RUN_SPARKPLUG_READ_ARM,
      RUN_SNMP_READ_ARM,
      RUN_S3_READ_ARM,
      RUN_OPCUA_READ_ARM,
    ])
      expect(arm.answersWarnings).toBe(true);
    expect(RUN_READ_QUERY_ARM.answersWarnings).toBe(false);
    expect(RUN_ETCD_READ_ARM.answersWarnings).toBe(false);
  });

  test("leaves a connection's database setting out of list_connections where its facet says it is a stored value, or its engine is granted no statement language", () => {
    for (const arm of ARMS) {
      const facet = agentLanguageMcpFacets()[arm.language] as AgentLanguageMcpFacet;
      expect(arm.withholdsDatabase).toBe(facet.withholdsDatabase === true);
    }
    expect<readonly string[]>(ARMS.filter((arm) => arm.withholdsDatabase).map((arm) => arm.tool)).toEqual([
      "run_sparkplug_read",
      "run_mqtt_read",
    ]);
    expect(mcpWithholdsDatabase("mqtt")).toBe(true);
    expect(mcpWithholdsDatabase("sparkplug")).toBe(true);
    expect(mcpWithholdsDatabase("postgres")).toBe(false);
    // Spark's record grants it no statement language, so no reviewed facet says what its database setting is.
    expect(mcpWithholdsDatabase("spark")).toBe(true);
  });

  // A type that names no provider (FND-1) has no language row to read, and an inherited key such as `constructor` would
  // read `Object.prototype`'s: each lookup refuses it by name rather than answering a tool, null or false.
  test("mcpStatementToolFor, mcpTablelessReadTool and mcpWithholdsDatabase refuse a type that is no type id by name", () => {
    for (const type of ["acmefoo", "constructor", undefined] as unknown[]) {
      for (const read of [mcpStatementToolFor, mcpTablelessReadTool, mcpWithholdsDatabase]) {
        let thrown: unknown;
        try {
          read(type as DatabaseType);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(UnknownProviderError);
        expect((thrown as UnknownProviderError).message).toBe(typeIdRefusal(type)?.sentence as string);
      }
    }
  });

  test("the module languages' MCP tools boot hands the set rules are the tools the facet registry composes for them", () => {
    // With nothing installed, the registry holds the module languages and the bundled languages declared as data.
    const declared = new Set(
      [...LEGACY_ENGINES.values()].flatMap((record) => record.statementLanguageData?.name ?? []),
    );
    // A census pin: MQTT's mqttread is the one bundled language stated as data, since Kafka moved into its provider
    // package.
    expect([...declared]).toEqual(["mqttread"]);
    const composed = Object.entries(agentLanguageMcpFacets()).flatMap(([language, facet]) =>
      facet === null || declared.has(language) ? [] : [facet.tool],
    );
    expect(composed.length).toBeGreaterThan(0);
    expect(MODULE_MCP_TOOLS).toEqual(composed);
    expect(Object.isFrozen(MODULE_MCP_TOOLS)).toBe(true);
    // No bundled declared language's tool is among them: those the catalog's own set rule reads from the records.
    for (const record of LEGACY_ENGINES.values()) {
      const tool = record.statementLanguageData?.agent?.mcp?.tool;
      if (tool !== undefined) expect(MODULE_MCP_TOOLS).not.toContain(tool);
    }
  });

  test("finds an arm by its tool, and names the tool no language declares", () => {
    for (const arm of ARMS) expect(mcpStatementArm(arm.tool)).toBe(arm);
    expect(() => mcpStatementArm("run_nothing" as McpStatementTool)).toThrow("no MCP statement arm for run_nothing");
  });

  test.each(ARMS.map((arm) => [arm.tool, arm] as const))(
    "%s takes the agent's own argument and reads its engines from the resolver",
    (_tool, arm) => {
      expect(arm.argument).toBe(AGENT_LANGUAGE_COPY[arm.language].argument);
      expect(arm.inputSchema.shape).toHaveProperty(arm.argument);
      expect(arm.types).toEqual(mcpStatementEngines(arm.language).map((engine) => engine.id));
      for (const type of arm.types) expect(statementLanguage[type as string as DatabaseType]).toBe(arm.language);
    },
  );

  test.each(ARMS.map((arm) => [arm.tool, arm] as const))(
    "%s registers the schema the route validates against",
    (tool, arm) => {
      expect(mcpToolInputSchemas()[tool]).toBe(arm.inputSchema as never);
    },
  );

  test.each(ARMS.map((arm) => [arm.tool, arm] as const))(
    "%s describes itself in 2,048 characters, names its engines and ends with the notice",
    (_tool, arm) => {
      expect(arm.description.length).toBeLessThanOrEqual(2_048);
      expect(arm.description).toContain(`Runs on ${arm.engines}`);
      expect(arm.description.endsWith(MCP_UNTRUSTED_NOTICE)).toBe(true);
    },
  );
});

describe("the statement arms are composed after the MCP modules load", () => {
  test("each served engine's name in a description is its record's display name, which for every legacy engine is the label the descriptions named before", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect([type, servedEngineRecord(type).displayName]).toEqual([type, getDBConfig(type).label]);
    }
    for (const arm of ARMS) {
      expect(arm.engines).toBe(namedList(arm.types.map((id) => servedEngineRecord(id).displayName)));
      expect(arm.engines).toBe(namedList(arm.types.map((id) => getDBConfig(id as string as DatabaseType).label)));
    }
  });

  test("statement-arms.ts composes nothing when it loads: its only top-level exports are functions, types and the defect classes", () => {
    const source = readFileSync(join(import.meta.dir, "../../../src/lib/mcp/tools/statement-arms.ts"), "utf8");
    const exported = [...source.matchAll(/^export\s+(?:declare\s+)?(\w+)\s+(\w+)/gm)].map(([, kind, name]) => [
      kind,
      name,
    ]);
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.filter(([kind]) => !["function", "interface", "type", "class"].includes(kind as string))).toEqual(
      [],
    );
    expect(exported.filter(([kind]) => kind === "class")).toEqual([
      ["class", "McpCompositionOrderError"],
      ["class", "McpCatalogBootUnfinishedError"],
    ]);
    // No re-export or default export carries a value composed elsewhere.
    expect(source).not.toMatch(/^export\s+(?:default|\{|\*)/m);
  });
});

/**
 * MCP writes no tool name by hand: the audit actions, the route's schema map and `list_connections`' `read_tool` are
 * all derived from the arms, so a language that declares a facet reaches every one of them and edits none.
 */
describe("the tool names MCP keeps are the arms' own", () => {
  test("the statement tools are the facets' tools, and the audit actions are those and the shared tools", () => {
    const statementTools: SameUnion<McpStatementTool, AgentLanguageMcpTool> = true;
    const actions: SameUnion<McpToolAction, (typeof SHARED_TOOLS)[number] | AgentLanguageMcpTool> = true;
    const names: SameUnion<McpToolName, McpToolAction> = true;
    // A tool a language declares as data is one of them, by its brand; a bare string is none of them.
    const declared: SameUnion<Extract<McpToolName, AgentDeclaredMcpTool>, AgentDeclaredMcpTool> = true;
    // @ts-expect-error A bare string is not a statement tool: only a facet's literal or a declared tool's brand is.
    const bare: McpStatementTool = String("run_acme_read");
    expect([statementTools, actions, names, declared, typeof bare]).toEqual([true, true, true, true, "string"]);
  });

  test("list_connections' read_tool takes exactly the arms' tools, in record order", () => {
    expect(listedConnectionSchema(mcpStatementSurface().tools).shape.read_tool.unwrap().options).toEqual(
      ARMS.map((arm) => arm.tool),
    );
  });

  test("the route's schema map holds the shared tools, then exactly the arms' tools, in record order", () => {
    expect(Object.keys(mcpToolInputSchemas())).toEqual([...SHARED_TOOLS, ...ARMS.map((arm) => arm.tool)]);
  });
});

describe("the SQL arm", () => {
  test("is run_read_query as SQL clients knew it: sql, offset paging, the SQL fence", () => {
    expect(RUN_READ_QUERY_ARM.argument).toBe("sql");
    expect(RUN_READ_QUERY_ARM.paging).toBe("offset");
    expect<readonly string[]>(RUN_READ_QUERY_ARM.types).toEqual(RUN_READ_QUERY_TYPES);
    expect(RUN_READ_QUERY_ARM.description).toBe(RUN_READ_QUERY_DESCRIPTION);
    expect(RUN_READ_QUERY_ARM.inputSchema.shape).toHaveProperty("offset");
    expect(RUN_READ_QUERY_ARM.canonicalize("SELECT 1")).toBe("SELECT 1");
    expect(RUN_READ_QUERY_ARM.canonicalize({ sql: "SELECT 1" })).toBeNull();
    expect(RUN_READ_QUERY_ARM.fence("SELECT 1", "sqlite")).toBeNull();
    expect(RUN_READ_QUERY_ARM.fence("DROP TABLE users", "sqlite")).toStartWith(
      "The statement was refused before it reached the database (",
    );
    expect(RUN_READ_QUERY_ARM.tooLarge("SELECT 1", "sqlite")).toEqual({});
    // Elasticsearch SQL has no OFFSET, so its row refusal does not tell the client to page with offset.
    expect(RUN_READ_QUERY_ARM.tooLarge("SELECT k FROM probe_buckets LIMIT 2000", "elasticsearch")).toEqual({
      rows: "The result has more than 1000 rows, the most this server reads for one call. Add a LIMIT of 1000 or less, and page it in SQL: ORDER BY a unique field, and for the next page add WHERE that field > the last value read.",
    });
    // Nor does CQL's, which has no OFFSET either.
    expect(RUN_READ_QUERY_ARM.tooLarge("SELECT id FROM probe.customers LIMIT 2000", "cassandra")).toEqual({
      rows: "The result has more than 1000 rows, the most this server reads for one call. Add a LIMIT of 1000 or less, and page it in SQL: LIMIT n, and for the next page add WHERE token(the partition key) > token(the last one read), or, within one partition, WHERE the clustering column > the last value read.",
    });
  });

  test("takes a database, drops an unknown key rather than refusing it, and refuses an empty statement in its own words", () => {
    expect(RUN_READ_QUERY_ARM.title).toBe("Run a read-only query");
    expect(RUN_READ_QUERY_ARM.inputSchema.shape).toHaveProperty("database");
    const parsed = RunReadQueryInputSchema.safeParse({
      connection_id: "seed:s",
      sql: "SELECT 1",
      database: "app",
      extra: 1,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ connection_id: "seed:s", sql: "SELECT 1", database: "app" });
    expect(parsed.data).not.toHaveProperty("extra");
    const empty = RunReadQueryInputSchema.safeParse({ connection_id: "seed:s", sql: "" });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(["SQL cannot be empty"]);
  });

  test("sends a client on another engine to the read_tool list_connections names, not to inspect_schema", () => {
    expect(RUN_READ_QUERY_ARM.description).toContain(
      `Runs on ${RUN_READ_QUERY_ARM.engines}; other engines refuse it, and list_connections' read_tool names the tool that reads each connection.`,
    );
    expect(RUN_READ_QUERY_ARM.description).not.toContain("inspect_schema");
  });
});

describe("the MongoDB arm", () => {
  const server = languageServer("mongo");
  const find = JSON.stringify({ collection: "orders", operation: "find" });

  test("takes the command object, no offset, and sends the command as written", () => {
    expect(RUN_MONGO_COMMAND_ARM.title).toBe("Run a read-only MongoDB command");
    expect(RUN_MONGO_COMMAND_ARM.argument).toBe("command");
    expect(RUN_MONGO_COMMAND_ARM.paging).toBe("none");
    expect(RUN_MONGO_COMMAND_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(
      RunMongoCommandInputSchema.safeParse({ connection_id: "seed:m", command: { operation: "find" }, offset: 5 })
        .success,
    ).toBe(false);
  });

  test("offers no database: a MongoDB connection reads the database it is bound to, as the agent's tool does", () => {
    expect(RUN_MONGO_COMMAND_ARM.inputSchema.shape).not.toHaveProperty("database");
    expect(
      RunMongoCommandInputSchema.safeParse({ connection_id: "seed:m", command: { operation: "find" }, database: "app" })
        .success,
    ).toBe(false);
  });

  test("reads its argument with the agent's canonicalize, in the order the command was written", () => {
    const command = { collection: "orders", operation: "find", options: { sort: { b: 1, a: 1 } } };
    expect(RUN_MONGO_COMMAND_ARM.canonicalize(command)).toBe(server.canonicalize(command));
    expect(RUN_MONGO_COMMAND_ARM.canonicalize(command)).toBe(JSON.stringify(command));
    expect(RUN_MONGO_COMMAND_ARM.canonicalize({})).toBeNull();
  });

  test("fences with the agent's admission and quotes its sentence", () => {
    expect(RUN_MONGO_COMMAND_ARM.fence(find, "mongodb")).toBeNull();
    const out = JSON.stringify({ collection: "orders", operation: "aggregate", pipeline: [{ $out: "copy" }] });
    const refusal = server.admit?.(out);
    expect(refusal).not.toBeNull();
    expect(RUN_MONGO_COMMAND_ARM.fence(out, "mongodb")).toBe(
      `The command was refused before it reached the database (${refusal?.code}). ${refusal?.message}`,
    );
    const insert = JSON.stringify({ collection: "orders", operation: "insertOne", document: { a: 1 } });
    expect(RUN_MONGO_COMMAND_ARM.fence(insert, "mongodb")).toStartWith(
      "The command was refused before it reached the database (",
    );
  });

  test("answers a row refusal with the language's row-cap advice for the operation", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_MONGO_COMMAND_ARM.tooLarge(find, "mongodb"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(find, "1000")}`,
    });
    const bytes = classifyReadQueryFailure(
      new ByteBudgetRefusal("Read-only execution exceeded the byte budget: 2 > 1"),
      1,
      2,
      RUN_MONGO_COMMAND_ARM.tooLarge(find, "mongodb"),
    );
    expect(bytes).toEqual({ kind: "too-large", text: RUN_MONGO_COMMAND_ARM.tooLarge(find, "mongodb").bytes as string });
    expect(RUN_MONGO_COMMAND_ARM.tooLarge(find, "mongodb").bytes).not.toContain("LIMIT");
  });

  test("names no SQL clause where more rows exist, says the tool takes no offset, and pages with skip", () => {
    const hint = RUN_MONGO_COMMAND_ARM.moreRows(find, "mongodb", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(find, "100")} To read past the 100 rows returned, skip them with a find's "skip" or a $skip stage.`,
    );
    expect(RUN_MONGO_COMMAND_ARM.rowOverCap).not.toContain("column");
    expect(RUN_MONGO_COMMAND_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Narrow the read to fewer or smaller fields, and run it again.",
    );
  });

  test("a cut at one row names one document and one row", () => {
    expect(RUN_MONGO_COMMAND_ARM.moreRows(find, "mongodb", { maxRows: 1, shown: 1, cut: "max_rows" })).toBe(
      'More rows exist than this result holds, and this tool does not page with offset. Ask for at most 1 document: narrow the filter, or set "options": {"limit": 1}, and run it again. To read past the 1 row returned, skip it with a find\'s "skip" or a $skip stage.',
    );
    expect(RUN_MONGO_COMMAND_ARM.moreRows(find, "mongodb", { maxRows: 100, shown: 1, cut: "result_bytes" })).toBe(
      'More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Project fewer fields to fit more rows, and to read past the 1 row returned, skip it with a find\'s "skip" or a $skip stage.',
    );
  });

  test("a cut at the result cap advises fewer fields and skipping the rows that fitted, never the same limit", () => {
    const limited = JSON.stringify({ collection: "orders", operation: "find", options: { limit: 100 } });
    const hint = RUN_MONGO_COMMAND_ARM.moreRows(limited, "mongodb", { maxRows: 100, shown: 15, cut: "result_bytes" });
    expect(hint).toBe(
      `More rows exist than the 32 KiB result limit holds, and 15 of them fitted; this tool does not page with offset. Project fewer fields to fit more rows, and to read past the 15 rows returned, skip them with a find's "skip" or a $skip stage.`,
    );
    expect(hint).not.toContain(`"limit": 100`);
  });
});

describe("the kubectl arm", () => {
  const server = languageServer("kubectl");

  test("takes one statement line, no offset and no database, and sends it as written", () => {
    expect(RUN_KUBECTL_READ_ARM.title).toBe("Run a read-only kubectl read");
    expect(RUN_KUBECTL_READ_ARM.argument).toBe("statement");
    expect(RUN_KUBECTL_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_KUBECTL_READ_ARM.types).toEqual(["kubernetes"]);
    expect(RUN_KUBECTL_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_KUBECTL_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "shop" }, { sql: "SELECT 1" }]) {
      expect(
        RunKubectlReadInputSchema.safeParse({ connection_id: "seed:k", statement: "get pods", ...extra }).success,
      ).toBe(false);
    }
    expect(RunKubectlReadInputSchema.safeParse({ connection_id: "seed:k", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_KUBECTL_READ_ARM.canonicalize("get pods -n shop")).toBe(server.canonicalize("get pods -n shop"));
    expect(RUN_KUBECTL_READ_ARM.canonicalize({ statement: "get pods" })).toBeNull();
  });

  test.each([
    ["exec", "exec web -- sh"],
    ["a write", "delete pod web -n shop"],
    ["the paging line", "get pods -n shop\n# libredb:page offset=0 limit=10"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_KUBECTL_READ_ARM.fence(line, "kubernetes")).toBe(
      `The statement was refused before it reached the cluster (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read", () => {
    expect(RUN_KUBECTL_READ_ARM.fence("get pods -n shop", "kubernetes")).toBeNull();
    expect(RUN_KUBECTL_READ_ARM.fence("kubectl get secrets -n shop", "kubernetes")).toBeNull();
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_KUBECTL_READ_ARM.tooLarge("get pods -A", "kubernetes"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("get pods -A", "1000")}`,
    });
  });

  test("a cut at one row names one pod and one row", () => {
    expect(RUN_KUBECTL_READ_ARM.moreRows("top pods -A", "kubernetes", { maxRows: 1, shown: 1, cut: "max_rows" })).toBe(
      "More rows exist than this result holds, and this tool does not page with offset. Ask for at most 1 pod: name a namespace with -n, or narrow with -l, and run it again. To read past the 1 row returned, split the read into narrower ones, since a kubectl read is never paged.",
    );
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a kubectl read is not paged", () => {
    const hint = RUN_KUBECTL_READ_ARM.moreRows("get pods -A", "kubernetes", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("get pods -A", "100")} To read past the 100 rows returned, split the read into narrower ones, since a kubectl read is never paged.`,
    );
    const bytes = RUN_KUBECTL_READ_ARM.moreRows("get pods -A -o yaml", "kubernetes", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read fewer fields, without -o wide, -o yaml or -o json, to fit more rows, and to read past the 4 rows returned, split the read into narrower ones, since a kubectl read is never paged.",
    );
    for (const text of [hint, bytes, RUN_KUBECTL_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_KUBECTL_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read it in a shorter form, without -o yaml or -o json, and run it again.",
    );
  });

  test("describes the commands it takes, the refusals, the masking and its engine", () => {
    const description = RUN_KUBECTL_READ_ARM.description;
    expect(description.startsWith("Run one read-only kubectl read")).toBe(true);
    expect(description).toContain("Runs on Kubernetes; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("exec");
    expect(description).toContain("<redacted>");
  });
});

describe("the Weaviate arm", () => {
  const server = languageServer("weaviateapi");
  const Input = RUN_WEAVIATE_READ_ARM.inputSchema;

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_WEAVIATE_READ_ARM.title).toBe("Run a read-only Weaviate metadata read");
    expect(RUN_WEAVIATE_READ_ARM.argument).toBe("statement");
    expect(RUN_WEAVIATE_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_WEAVIATE_READ_ARM.types).toEqual(["weaviate"]);
    expect(RUN_WEAVIATE_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_WEAVIATE_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "Note" }, { sql: "SELECT 1" }]) {
      expect(Input.safeParse({ connection_id: "seed:w", statement: "GET /v1/meta", ...extra }).success).toBe(false);
    }
    expect(Input.safeParse({ connection_id: "seed:w", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_WEAVIATE_READ_ARM.canonicalize("GET /v1/schema")).toBe(server.canonicalize("GET /v1/schema"));
    expect(RUN_WEAVIATE_READ_ARM.canonicalize({ statement: "GET /v1/schema" })).toBeNull();
  });

  test.each([
    ["an object read", "GET /v1/objects?class=Note"],
    ["a search", 'POST /v1/search/Note/bm25 {"query": "x"}'],
    ["an aggregate's groupBy", 'POST /v1/aggregate/Note {"groupBy": ["body"]}'],
    ["a write", "DELETE /v1/schema/Note"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, statement) => {
    const refusal = server.admit?.(statement);
    expect(refusal).not.toBeNull();
    expect(RUN_WEAVIATE_READ_ARM.fence(statement, "weaviate")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each metadata read", () => {
    for (const statement of [
      "GET /v1/meta",
      "GET /v1/schema/Note",
      "GET /v1/schema/Tenanted/tenants",
      "GET /v1/aliases",
      "GET /v1/nodes?output=verbose",
      'POST /v1/aggregate/Tenanted {"tenant": "hot"}',
    ]) {
      expect(RUN_WEAVIATE_READ_ARM.fence(statement, "weaviate")).toBeNull();
    }
  });

  test("answers a row refusal with the request's own row-cap advice", () => {
    const statement = "GET /v1/schema/Tenanted/tenants";
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_WEAVIATE_READ_ARM.tooLarge(statement, "weaviate"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(statement, "1000")}`,
    });
  });

  test("says how to narrow a cut result in Weaviate's words, never with a stage, a clause or an offset", () => {
    const statement = "GET /v1/schema/Tenanted/tenants";
    const hint = RUN_WEAVIATE_READ_ARM.moreRows(statement, "weaviate", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(statement, "100")} To read past the 100 rows returned, read one collection, tenant or alias at a time, since a Weaviate read is never paged.`,
    );
    const bytes = RUN_WEAVIATE_READ_ARM.moreRows("GET /v1/schema", "weaviate", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read one collection's schema, tenants or nodes rather than the whole server's to fit more rows, and to read past the 4 rows returned, read one collection, tenant or alias at a time, since a Weaviate read is never paged.",
    );
    for (const text of [hint, bytes, RUN_WEAVIATE_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_WEAVIATE_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one collection, tenant or alias instead, and run it again.",
    );
  });

  test("describes the reads it takes, the refusals, what an answer carries, the key and its engine", () => {
    const description = RUN_WEAVIATE_READ_ARM.description;
    expect(description.startsWith("Run one read-only Weaviate metadata read")).toBe(true);
    expect(description).toContain("Runs on Weaviate; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored object, property or vector");
    expect(description).toContain("viewer");
    expect(description).toContain("more than 1000 tenants");
  });
});
describe("the qdrantapi arm", () => {
  const server = languageServer("qdrantapi");

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_QDRANT_READ_ARM.title).toBe("Run a read-only Qdrant metadata read");
    expect(RUN_QDRANT_READ_ARM.argument).toBe("statement");
    expect(RUN_QDRANT_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_QDRANT_READ_ARM.types).toEqual(["qdrant"]);
    expect(RUN_QDRANT_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_QDRANT_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "plain" }, { sql: "SELECT 1" }]) {
      expect(
        RunQdrantReadInputSchema.safeParse({ connection_id: "seed:q", statement: "GET /collections", ...extra })
          .success,
      ).toBe(false);
    }
    expect(RunQdrantReadInputSchema.safeParse({ connection_id: "seed:q", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_QDRANT_READ_ARM.canonicalize("GET /collections")).toBe(server.canonicalize("GET /collections"));
    expect(RUN_QDRANT_READ_ARM.canonicalize({ statement: "GET /collections" })).toBeNull();
  });

  test.each([
    ["a point read", 'POST /collections/plain/points\n{"ids": [1]}'],
    ["a query", 'POST /collections/plain/points/query\n{"query": [0.1, 0.2]}'],
    ["a count filter", 'POST /collections/plain/points/count\n{"filter": {"must": []}}'],
    ["a write", 'PUT /collections/plain/points\n{"points": []}'],
    ["a request past 4,096 characters", `GET /collections/${"a".repeat(4_100)}`],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, request) => {
    const refusal = server.admit?.(request);
    expect(refusal).not.toBeNull();
    expect(RUN_QDRANT_READ_ARM.fence(request, "qdrant")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a metadata read and a bare count", () => {
    expect(RUN_QDRANT_READ_ARM.fence("GET /collections", "qdrant")).toBeNull();
    expect(RUN_QDRANT_READ_ARM.fence('POST /collections/plain/points/count\n{"exact": true}', "qdrant")).toBeNull();
  });

  test("answers a row refusal with the request's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_QDRANT_READ_ARM.tooLarge("GET /aliases", "qdrant"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("GET /aliases", "1000")}`,
    });
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a Qdrant read is not paged", () => {
    const hint = RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("GET /aliases", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read a narrower route, since a Qdrant read is never paged.`,
    );
    const bytes = RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read a narrower route, one collection instead of a whole list, or a collection's count, aliases or cluster layout instead of its full description, to fit more rows, and to read past the 4 rows returned, read a narrower route, since a Qdrant read is never paged.",
    );
    expect(bytes).not.toContain("max_rows");
    // A read of one collection is already narrow: its hint must not tell the client to read one collection on its own.
    const one = RUN_QDRANT_READ_ARM.moreRows("GET /collections/plain", "qdrant", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(one).toContain("raise max_rows (at most 500)");
    expect(one).not.toContain("read each collection on its own");
    for (const text of [hint, bytes, RUN_QDRANT_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_QDRANT_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one collection on its own, and run it again.",
    );
  });

  test("a cut at one row names one row, and a byte cut never advises raising max_rows", () => {
    expect(RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 1, shown: 1, cut: "max_rows" })).toBe(
      "More rows exist than this result holds, and this tool does not page with offset. Ask for at most 1 row: read one collection's aliases with GET /collections/{collection}/aliases instead of every alias, and run it again. To read past the 1 row returned, raise max_rows (at most 500), or read a narrower route, since a Qdrant read is never paged.",
    );
    expect(
      RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 100, shown: 1, cut: "result_bytes" }),
    ).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read a narrower route, one collection instead of a whole list, or a collection's count, aliases or cluster layout instead of its full description, to fit more rows, and to read past the 1 row returned, read a narrower route, since a Qdrant read is never paged.",
    );
  });

  test("describes the reads it takes, the refusals, the proof and its engine", () => {
    const description = RUN_QDRANT_READ_ARM.description;
    expect(description.startsWith("Run one read-only Qdrant metadata read")).toBe(true);
    expect(description).toContain("Runs on Qdrant; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored payload or vector");
    expect(description).toContain("an empty alias update and an empty point delete");
  });
});

describe("the etcdctl arm", () => {
  const server = languageServer("etcdctl");
  const RunEtcdReadInputSchema = RUN_ETCD_READ_ARM.inputSchema;

  test("takes one command, no offset and no database, and sends it as written", () => {
    expect(RUN_ETCD_READ_ARM.title).toBe("Run a read-only etcd metadata read");
    expect(RUN_ETCD_READ_ARM.argument).toBe("statement");
    expect(RUN_ETCD_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_ETCD_READ_ARM.types).toEqual(["etcd"]);
    expect(RUN_ETCD_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_ETCD_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "app" }, { sql: "SELECT 1" }]) {
      expect(
        RunEtcdReadInputSchema.safeParse({ connection_id: "seed:e", statement: "endpoint status", ...extra }).success,
      ).toBe(false);
    }
    expect(RunEtcdReadInputSchema.safeParse({ connection_id: "seed:e", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_ETCD_READ_ARM.canonicalize("  member list ")).toBe(server.canonicalize("  member list "));
    expect(RUN_ETCD_READ_ARM.canonicalize({ statement: "member list" })).toBeNull();
  });

  test.each([
    ["a prefix get", "get /app/ --prefix"],
    ["a prefix count", "get /registry/ --prefix --count-only"],
    ["a keys-only get", "get /app/config --keys-only"],
    ["a lease's keys", "lease timetolive 694d8147df1dc4c8 --keys"],
    ["a watch", "watch /app/config"],
    ["a write", "put /app/config value"],
    ["a second command", "member list; endpoint status"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, command) => {
    const refusal = server.admit?.(command);
    expect(refusal).not.toBeNull();
    expect(RUN_ETCD_READ_ARM.fence(command, "etcd")).toBe(
      `The command was refused before it reached the cluster (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits the metadata reads and the get of one key", () => {
    for (const command of ["endpoint status", "member list", "lease list", "get /app/config"]) {
      expect(RUN_ETCD_READ_ARM.fence(command, "etcd")).toBeNull();
    }
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_ETCD_READ_ARM.tooLarge("lease list", "etcd"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("lease list", "1000")}`,
    });
  });

  test("says an etcd read is not paged, and a byte cut never advises raising max_rows", () => {
    expect(RUN_ETCD_READ_ARM.moreRows("lease list", "etcd", { maxRows: 100, shown: 100, cut: "max_rows" })).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("lease list", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read one lease with lease timetolive, since an etcd read is never paged.`,
    );
    const bytes = RUN_ETCD_READ_ARM.moreRows("lease list", "etcd", { maxRows: 100, shown: 1, cut: "result_bytes" });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read one lease with lease timetolive, or the cluster with endpoint status, instead of a whole list, to fit more rows, and to read past the 1 row returned, read one lease with lease timetolive, since an etcd read is never paged.",
    );
    expect(bytes).not.toContain("max_rows");
    expect(RUN_ETCD_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one lease or one key on its own, and run it again.",
    );
  });

  test("describes the reads it takes, the refusals, the proof, inspect_schema and its engine", () => {
    const description = RUN_ETCD_READ_ARM.description;
    expect(description.startsWith("Run one read-only etcd metadata read")).toBe(true);
    expect(description).toContain("Runs on etcd; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a key name, a stored value or a member's address");
    expect(description).toContain("on no Kubernetes storage prefix and not on every key");
    expect(description).toContain("A key outside the user's READ ranges is refused alike whether it exists or not.");
    expect(description).toContain("inspect_schema lists no key prefix of an etcd connection");
  });
});

describe("the Cypher arm", () => {
  const server = languageServer("cypher");
  const read = "MATCH (n:Person) RETURN n.name AS name LIMIT 10";

  test("takes one statement, no offset and no database, and sends it as written", () => {
    expect(RUN_CYPHER_READ_ARM.title).toBe("Run a read-only Cypher statement");
    expect(RUN_CYPHER_READ_ARM.argument).toBe("statement");
    expect(RUN_CYPHER_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_CYPHER_READ_ARM.types).toEqual(["neo4j"]);
    expect(RUN_CYPHER_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_CYPHER_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "neo4j" }, { sql: "SELECT 1" }]) {
      expect(RunCypherReadInputSchema.safeParse({ connection_id: "seed:g", statement: read, ...extra }).success).toBe(
        false,
      );
    }
    expect(RunCypherReadInputSchema.safeParse({ connection_id: "seed:g", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_CYPHER_READ_ARM.canonicalize(read)).toBe(server.canonicalize(read));
    expect(RUN_CYPHER_READ_ARM.canonicalize({ statement: read })).toBeNull();
  });

  test.each([
    ["a write", "CREATE (:Probe)"],
    ["LOAD CSV", "LOAD CSV FROM 'file:///probe.csv' AS row RETURN row"],
    ["USE", "USE other MATCH (n) RETURN n LIMIT 1"],
    ["a procedure outside the schema reads", "CALL db.checkpoint()"],
    ["a comment", "MATCH (n) RETURN n LIMIT 1 // why"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, statement) => {
    const refusal = server.admit?.(statement);
    expect(refusal).not.toBeNull();
    expect(RUN_CYPHER_READ_ARM.fence(statement, "neo4j")).toBe(
      `The statement was refused before it reached the database (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read, a schema procedure and an index listing", () => {
    for (const statement of [read, "CALL db.labels()", "SHOW INDEXES"]) {
      expect(RUN_CYPHER_READ_ARM.fence(statement, "neo4j")).toBeNull();
    }
  });

  test("answers a row refusal with the language's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_CYPHER_READ_ARM.tooLarge(read, "neo4j"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(read, "1000")}`,
    });
  });

  test("names no SQL clause or MongoDB stage where more rows exist, and pages with SKIP and LIMIT", () => {
    const hint = RUN_CYPHER_READ_ARM.moreRows(read, "neo4j", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(read, "100")} To read past the 100 rows returned, ORDER BY a unique property and add SKIP 100 before the LIMIT.`,
    );
    const bytes = RUN_CYPHER_READ_ARM.moreRows(read, "neo4j", { maxRows: 100, shown: 4, cut: "result_bytes" });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Return fewer or smaller properties to fit more rows, and to read past the 4 rows returned, ORDER BY a unique property and add SKIP 4 before the LIMIT.",
    );
    for (const text of [hint, bytes, RUN_CYPHER_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("FETCH");
    }
    expect(RUN_CYPHER_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Return fewer or smaller properties instead of whole nodes, and run it again.",
    );
  });

  test("describes the reads it takes, the refusals, the user proof and its engine", () => {
    const description = RUN_CYPHER_READ_ARM.description;
    expect(description.startsWith("Run one read-only Cypher statement")).toBe(true);
    expect(description).toContain("Runs on Neo4j; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("LOAD CSV");
    expect(description).toContain("Enterprise Edition");
  });
});

describe("the Redis arm", () => {
  const server = languageServer("rediscli");

  test("states the two effects a read has on the server, within 2,048 characters", () => {
    const description = RUN_REDIS_READ_ARM.description;
    expect(description).toContain("a read of a key whose time to live has passed deletes it");
    expect(description).toContain("notify-keyspace-events");
    expect(description).toContain("publishes a keymiss event");
    expect(description.length).toBeLessThanOrEqual(2_048);
    // docs/MCP.md's run_redis_read bullet says the same thing.
    const guide = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "MCP.md"), "utf8");
    expect(guide).toContain("a read of a key whose time to live has passed deletes it");
  });

  test("takes one command line, no offset and no database, and sends it as written", () => {
    expect(RUN_REDIS_READ_ARM.title).toBe("Run a read-only Redis metadata read");
    expect(RUN_REDIS_READ_ARM.argument).toBe("statement");
    expect(RUN_REDIS_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_REDIS_READ_ARM.types).toEqual(["redis"]);
    expect(RUN_REDIS_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_REDIS_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "1" }, { sql: "SELECT 1" }]) {
      expect(
        RunRedisReadInputSchema.safeParse({ connection_id: "seed:r", statement: "DBSIZE", ...extra }).success,
      ).toBe(false);
    }
    const empty = RunRedisReadInputSchema.safeParse({ connection_id: "seed:r", statement: "" });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(["statement cannot be empty"]);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_REDIS_READ_ARM.canonicalize("TYPE user:42")).toBe(server.canonicalize("TYPE user:42"));
    expect(RUN_REDIS_READ_ARM.canonicalize({ statement: "DBSIZE" })).toBeNull();
  });

  test.each([
    ["a write", "SET user:42 x"],
    ["a key listing", "SCAN 0"],
    ["a value read", "GET user:42"],
    ["INFO", "INFO keyspace"],
    ["a second command", "DBSIZE\nDEL user:42"],
    ["MEMORY USAGE sampling every nested value", "MEMORY USAGE user:42 SAMPLES 0"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_REDIS_READ_ARM.fence(line, "redis")).toBe(
      `The command was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
    // The refusal never repeats the key the command named.
    expect(RUN_REDIS_READ_ARM.fence(line, "redis")).not.toContain("user:42");
  });

  test("admits each read of the closed table", () => {
    for (const line of [
      "DBSIZE",
      "TYPE user:42",
      "EXISTS user:42",
      "TTL user:42",
      "PTTL user:42",
      "STRLEN user:42",
      "LLEN user:42",
      "HLEN user:42",
      "SCARD user:42",
      "ZCARD user:42",
      "XLEN user:42",
      "OBJECT ENCODING user:42",
      "MEMORY USAGE user:42 SAMPLES 5",
    ]) {
      expect({ line, fence: RUN_REDIS_READ_ARM.fence(line, "redis") }).toEqual({ line, fence: null });
    }
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 2 rows > 1 allowed"),
      1,
      2,
      RUN_REDIS_READ_ARM.tooLarge("DBSIZE", "redis"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("DBSIZE", "1000")}`,
    });
  });

  test("says a Redis read answers one row and is never paged, naming no SQL clause or MongoDB stage", () => {
    const hint = RUN_REDIS_READ_ARM.moreRows("DBSIZE", "redis", { maxRows: 1, shown: 1, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("DBSIZE", "1")} To read past the 1 rows returned, read one key at a time, since a Redis read answers one row and is never paged.`,
    );
    const bytes = RUN_REDIS_READ_ARM.moreRows("DBSIZE", "redis", { maxRows: 100, shown: 0, cut: "result_bytes" });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 0 of them fitted; this tool does not page with offset. Read one key at a time to fit more rows, and to read past the 0 rows returned, read one key at a time, since a Redis read answers one row and is never paged.",
    );
    for (const text of [hint, bytes, RUN_REDIS_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_REDIS_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one key at a time, and run it again.",
    );
  });

  test("describes the reads it takes, what an answer withholds, the proof and its engine", () => {
    const description = RUN_REDIS_READ_ARM.description;
    expect(description.startsWith("Run one read-only Redis metadata read")).toBe(true);
    expect(description).toContain("Runs on Redis; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    for (const word of ["DBSIZE", "MEMORY USAGE", "SCAN", "KEYS", "INFO", "never repeats the key"]) {
      expect(description).toContain(word);
    }
    // The data-scope promise: what a call reads is bounded by the ACL user's key patterns, enforced by the server.
    expect(description).toContain(
      "The connection's ACL user is proved read-only by the server before every command, and a key outside that user's key patterns is refused by the server.",
    );
  });
});

describe("the mtconnectread arm", () => {
  const server = languageServer("mtconnectread");

  test("takes one request line, no offset and no database, and sends it as written", () => {
    expect(RUN_MTCONNECT_READ_ARM.title).toBe("Run a read-only MTConnect read");
    expect(RUN_MTCONNECT_READ_ARM.argument).toBe("statement");
    expect(RUN_MTCONNECT_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_MTCONNECT_READ_ARM.types).toEqual(["mtconnect"]);
    expect(RUN_MTCONNECT_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_MTCONNECT_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "LATHE" }, { sql: "SELECT 1" }]) {
      expect(
        RunMtconnectReadInputSchema.safeParse({ connection_id: "seed:m", statement: "/current", ...extra }).success,
      ).toBe(false);
    }
    expect(RunMtconnectReadInputSchema.safeParse({ connection_id: "seed:m", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_MTCONNECT_READ_ARM.canonicalize("/current")).toBe(server.canonicalize("/current"));
    expect(RUN_MTCONNECT_READ_ARM.canonicalize({ statement: "/current" })).toBeNull();
  });

  test.each([
    ["a PUT", "PUT /probe"],
    ["a POST", "POST /LATHE?x=1"],
    ["/cancel", "/cancel/id=1"],
    ["a streaming parameter", "/sample?interval=1000"],
    ["a second request line", "/current\n/sample"],
    ["a path outside agent mode's subset", '/current?path=//DataItem[starts-with(@id,"_")]'],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_MTCONNECT_READ_ARM.fence(line, "mtconnect")).toBe(
      `The request was refused before it reached the agent (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read of each route", () => {
    for (const line of ["/probe", "/LATHE/current", "/sample?count=-5", "/assets", "/asset/TOOL-1"]) {
      expect(RUN_MTCONNECT_READ_ARM.fence(line, "mtconnect")).toBeNull();
    }
  });

  test("answers a row refusal with the request language's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_MTCONNECT_READ_ARM.tooLarge("/current", "mtconnect"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("/current", "1000")}`,
    });
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a read is never paged", () => {
    const hint = RUN_MTCONNECT_READ_ARM.moreRows("/current", "mtconnect", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("/current", "100")} To read past the 100 rows returned, read /sample from the sequence after the last one returned, or split the read by device or path, since an MTConnect read is never paged.`,
    );
    const bytes = RUN_MTCONNECT_READ_ARM.moreRows("/assets", "mtconnect", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Name one device, narrow the path or give /sample or /assets a smaller count to fit more rows, and to read past the 4 rows returned, read the assets by type with /assets?type=..., by device with /{device}/assets or by id with /asset/{assetIds}, since an MTConnect read is never paged.",
    );
    // An asset row carries no sequence, so an asset read is never pointed at /sample; every other read is.
    for (const line of ["/assets", "/LATHE/assets?type=CuttingTool", "/asset/TOOL-1;TOOL-2"]) {
      for (const cut of ["max_rows", "result_bytes"] as const) {
        const text = RUN_MTCONNECT_READ_ARM.moreRows(line, "mtconnect", { maxRows: 100, shown: 4, cut });
        expect(text).toContain(
          "read the assets by type with /assets?type=..., by device with /{device}/assets or by id with /asset/{assetIds}",
        );
        expect(text).not.toContain("/sample from");
      }
    }
    for (const line of ["/current", "/sample?count=-5", "/probe", "/assets/TOOL-1"]) {
      const text = RUN_MTCONNECT_READ_ARM.moreRows(line, "mtconnect", { maxRows: 100, shown: 4, cut: "result_bytes" });
      expect(text).toContain("read /sample from the sequence after the last one returned");
    }
    for (const text of [hint, bytes, RUN_MTCONNECT_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_MTCONNECT_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit, as an asset with a long document can be, and a row is never cut. Read other rows, with a narrower path or other asset ids, and run it again.",
    );
  });

  test("describes the routes it takes, the refusals, what is withheld and its engine", () => {
    const description = RUN_MTCONNECT_READ_ARM.description;
    expect(description.startsWith("Run one read-only MTConnect read")).toBe(true);
    expect(description).toContain("Runs on MTConnect; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("/cancel");
    expect(description).toContain("adapter connections");
    expect(description).toContain(
      "after a URL's start (a scheme and its colon in any case, or two slashes or backslashes) and the slashes or backslashes that follow, up to the last @ in the value",
    );
    expect(description).toContain("its user name, password, query string and fragment never reach the answer");
    expect(description).toContain(
      "Values are read after NFKC and percent-decoding: a word with a : before an @ is withheld from its start, past a scheme and //, to its last @",
    );
    expect(description).toContain("asset ids in observations alike");
  });
});

describe("the s3api arm", () => {
  const server = languageServer("s3api");

  test("takes one command, no offset and no database, and sends it as written", () => {
    expect(RUN_S3_READ_ARM.title).toBe("Run a read-only S3 metadata read");
    expect(RUN_S3_READ_ARM.argument).toBe("statement");
    expect(RUN_S3_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_S3_READ_ARM.types).toEqual(["s3"]);
    expect(RUN_S3_READ_ARM.withholdsDatabase).toBe(false);
    expect(RUN_S3_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_S3_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "sales" }, { sql: "SELECT 1" }]) {
      expect(
        RunS3ReadInputSchema.safeParse({ connection_id: "seed:s", statement: "aws s3api list-buckets", ...extra })
          .success,
      ).toBe(false);
    }
    expect(RunS3ReadInputSchema.safeParse({ connection_id: "seed:s", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_S3_READ_ARM.canonicalize("aws s3api list-buckets")).toBe(server.canonicalize("aws s3api list-buckets"));
    expect(RUN_S3_READ_ARM.canonicalize({ statement: "aws s3api list-buckets" })).toBeNull();
  });

  test.each([
    ["an object listing", "aws s3api list-objects-v2 --bucket sales"],
    ["a key listing", "aws s3 ls s3://sales/"],
    ["a count over a prefix", "aws s3 ls s3://sales/2026/ --recursive --summarize"],
    ["a --prefix", "aws s3api head-bucket --bucket sales --prefix a"],
    ["an object read", "aws s3api get-object --bucket sales --key a.csv out.csv"],
    ["a preview", "preview s3://sales/a.csv"],
    ["a write", "aws s3api put-object --bucket sales --key a.csv"],
    ["an endpoint", "aws s3api list-buckets --endpoint-url http://elsewhere"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_S3_READ_ARM.fence(line, "s3")).toBe(
      `The command was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each of the six reads", () => {
    for (const line of [
      "aws s3api list-buckets",
      "aws s3api head-bucket --bucket sales",
      "aws s3api get-bucket-location --bucket sales",
      "aws s3api get-bucket-versioning --bucket sales",
      "aws s3 ls s3://sales --recursive --summarize",
      "aws s3api head-object --bucket sales --key a.csv",
    ]) {
      expect(RUN_S3_READ_ARM.fence(line, "s3")).toBeNull();
    }
  });

  test("points past a cut bucket list at one bucket the request names, never at a page", () => {
    const rows = RUN_S3_READ_ARM.moreRows("aws s3api list-buckets", "s3", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(rows).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("aws s3api list-buckets", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read one bucket you name with head-bucket, since an S3 read is never paged.`,
    );
    const bytes = RUN_S3_READ_ARM.moreRows("aws s3api list-buckets", "s3", {
      maxRows: 500,
      shown: 1,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read one bucket you name with head-bucket instead of the bucket list to fit more rows, and to read past the 1 row returned, read one bucket you name with head-bucket, since an S3 read is never paged.",
    );
    expect(RUN_S3_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit, which a name, a count and a flag never are. Run the read again.",
    );
  });

  test("describes the six reads, what is withheld, the seed's separate read key and its engine", () => {
    const description = RUN_S3_READ_ARM.description;
    expect(description.startsWith("Run one read-only S3 metadata read")).toBe(true);
    expect(description).toContain("Runs on S3-compatible object storage; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain(
      "object keys, bodies, user metadata, tags, ETags, version ids, owners, ACLs, policies and the endpoint are withheld",
    );
    expect(description).toContain(
      "Every read is signed with the seed's separate read key, never the connection's own key",
    );
    expect(description).toContain(
      "a bucket or key it may not read answers in the same sentence as one that does not exist",
    );
    expect(description).toContain("inspect_schema refuses an S3 connection");
  });
});

describe("the Milvus arm", () => {
  const server = languageServer("milvusrpc");
  const collections = "POST /v2/vectordb/collections/list";

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_MILVUS_READ_ARM.title).toBe("Run a read-only Milvus metadata read");
    expect(RUN_MILVUS_READ_ARM.argument).toBe("statement");
    expect(RUN_MILVUS_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_MILVUS_READ_ARM.types).toEqual(["milvus"]);
    expect(RUN_MILVUS_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_MILVUS_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "default" }, { sql: "SELECT 1" }]) {
      expect(
        RUN_MILVUS_READ_ARM.inputSchema.safeParse({ connection_id: "seed:m", statement: collections, ...extra })
          .success,
      ).toBe(false);
    }
    expect(RUN_MILVUS_READ_ARM.inputSchema.safeParse({ connection_id: "seed:m", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_MILVUS_READ_ARM.canonicalize(collections)).toBe(server.canonicalize(collections));
    expect(RUN_MILVUS_READ_ARM.canonicalize({ route: "collections/list" })).toBeNull();
  });

  test.each([
    ["a query of stored values", 'POST /v2/vectordb/entities/query\n{"collectionName": "docs", "filter": "id > 0"}'],
    ["a search", 'POST /v2/vectordb/entities/search\n{"collectionName": "docs", "annsField": "vec", "data": [[0.1]]}'],
    ["a write", 'POST /v2/vectordb/collections/drop\n{"collectionName": "docs"}'],
    ["a Load", 'POST /v2/vectordb/collections/load\n{"collectionName": "docs"}'],
    ["every alias of the database", "POST /v2/vectordb/aliases/list"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, request) => {
    const refusal = server.admit?.(request);
    expect(refusal).not.toBeNull();
    expect(RUN_MILVUS_READ_ARM.fence(request, "milvus")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each metadata read", () => {
    for (const request of [
      collections,
      "POST /v2/vectordb/databases/list",
      'POST /v2/vectordb/collections/describe\n{"collectionName": "docs"}',
      'POST /v2/vectordb/aliases/list\n{"collectionName": "docs"}',
      'POST /v2/vectordb/aliases/describe\n{"aliasName": "docs_alias"}',
    ]) {
      expect(RUN_MILVUS_READ_ARM.fence(request, "milvus")).toBeNull();
    }
  });

  test("answers a row refusal with the read's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_MILVUS_READ_ARM.tooLarge(collections, "milvus"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(collections, "1000")}`,
    });
  });

  test("reads past a cut with a narrower route, never an offset, a SQL clause or a MongoDB stage", () => {
    const hint = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(collections, "100")} To read past the 100 rows returned, read a narrower route, one collection instead of a whole list, since a Milvus read is never paged.`,
    );
    const bytes = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 40, cut: "result_bytes" });
    expect(bytes).toContain("40 of them fitted; this tool does not page with offset.");
    for (const text of [hint, bytes, RUN_MILVUS_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
  });

  test("a cut at one row names one row", () => {
    const hint = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 1, shown: 1, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(collections, "1")} To read past the 1 row returned, read a narrower route, one collection instead of a whole list, since a Milvus read is never paged.`,
    );
    const bytes = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 1, cut: "result_bytes" });
    expect(bytes).toContain("to read past the 1 row returned,");
  });

  test("describes the reads, what is never read, the data scope, the proof and its engine", () => {
    const description = RUN_MILVUS_READ_ARM.description;
    expect(description.startsWith("Run one read-only Milvus metadata read")).toBe(true);
    expect(description).toContain("Runs on Milvus; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    for (const route of ["databases/list", "collections/list", "collections/describe", "aliases/describe"]) {
      expect(description).toContain(route);
    }
    expect(description).toContain("never a stored field value or vector");
    expect(description).toContain("only of the collections collections/list lists the connection's user");
    expect(description).toContain("before every read the server must prove the user read-only");
  });
});

describe("the tool each engine is read with", () => {
  test("is the tool whose arm serves it, and null where none does", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const language = statementLanguage[type];
      const arm = language === null ? null : BUNDLED_ARMS[language];
      expect(mcpStatementToolFor(type)).toBe(arm !== null && arm.types.some((id) => id === type) ? arm.tool : null);
    }
  });

  test("an engine of a served language whose own records keep it closed has no read tool", () => {
    const closed = SHIPPED_DATABASE_TYPES.filter((type) => {
      const language = statementLanguage[type];
      return language !== null && BUNDLED_ARMS[language] !== null && !statementRead[type];
    });
    expect(closed).not.toEqual([]);
    for (const type of closed) expect(mcpStatementToolFor(type)).toBeNull();
  });

  test("the tools registered are the arms that serve an engine", () => {
    expect(servingStatementArms()).toEqual(ARMS.filter((arm) => arm.types.length > 0));
  });

  test("an arm that serves no engine is neither listed nor registered", () => {
    const idle = Object.freeze({ ...RUN_MONGO_COMMAND_ARM, types: [] });
    const arms = {
      ...Object.fromEntries(Object.keys(BUNDLED_ARMS).map((language) => [language, null])),
      sql: RUN_READ_QUERY_ARM,
      mongo: idle,
    } as unknown as McpStatementSurface["arms"];
    expect(servingStatementArms(arms)).toEqual([RUN_READ_QUERY_ARM]);
    const registerTool = mock<(name: string) => undefined>(() => undefined);
    registerStatementTools({ registerTool } as unknown as McpServer, {} as McpConnectionContext, undefined, arms);
    expect(registerTool.mock.calls.map(([name]) => name)).toEqual(["run_read_query"]);
    const reachMongo = mock<(name: string) => undefined>(() => undefined);
    registerStatementTools(
      { registerTool: reachMongo } as unknown as McpServer,
      {} as McpConnectionContext,
      new Set(["mongodb"]),
      arms,
    );
    expect(reachMongo.mock.calls).toEqual([]);
    const reachSqlite = mock<(name: string) => undefined>(() => undefined);
    registerStatementTools(
      { registerTool: reachSqlite } as unknown as McpServer,
      {} as McpConnectionContext,
      new Set(["sqlite"]),
      arms,
    );
    expect(reachSqlite.mock.calls.map(([name]) => name)).toEqual(["run_read_query"]);
  });
});

describe("list_connections on a connection whose type names no provider (FND-1)", () => {
  test("lists its type as written, no read tool, the refusal's sentence and no database, reading no per-engine fact", async () => {
    let handler: ((args: unknown, ctx: unknown) => Promise<{ structuredContent?: unknown }>) | undefined;
    const registerTool = (_name: string, _config: unknown, callback: typeof handler) => {
      handler = callback;
    };
    const record = {
      id: "seed:acme",
      name: "Acme Store",
      type: "acmefoo",
      database: "/srv/acme/store.db",
      environment: "production",
      createdAt: new Date(),
      managed: true,
      roles: ["*"],
      seedId: "acme",
    };
    const context = {
      caller: { username: "alice", role: "admin" },
      visibleConnections: async () => [record],
    } as unknown as McpConnectionContext;
    registerListConnections({ registerTool } as unknown as McpServer, context);
    if (handler === undefined) throw new Error("list_connections was not registered");

    const result = await handler(
      { environment: "all", offset: 0 },
      { mcpReq: { signal: new AbortController().signal } },
    );

    expect(result.structuredContent).toEqual({
      connections: [
        {
          id: "seed:acme",
          name: "Acme Store",
          engine: "acmefoo",
          environment: "production",
          read_tool: null,
          unavailable: unknownTypeSentence("acmefoo"),
        },
      ],
      total_connections: 1,
      has_more: false,
      next_offset: null,
    });
  });
});

// An engine only a refused package names (docs/providers/CONTRACT.md, clause C-107) is listed as the type that names no
// provider is: its type as written, no read tool, and the server catalog's refusal, which names the refusal code. An
// admitted package's engine is listed by its record, and with no register row offering it to MCP it carries the
// exposure refusal.
describe("list_connections on a connection of an engine a provider package serves or a refused package names", () => {
  afterEach(() => {
    forgetServerCatalog();
  });

  test("lists a refused package's engine with the server catalog's refusal and an admitted one with the exposure refusal, its type as written and no read tool, reading no per-engine fact", async () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-list-served", admittedManifest("acmelistserved"))],
        [{ name: "acme-list-gone", version: "1.0.0", engines: ["acmelistgone"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    let handler: ((args: unknown, ctx: unknown) => Promise<{ structuredContent?: unknown }>) | undefined;
    const registerTool = (_name: string, _config: unknown, callback: typeof handler) => {
      handler = callback;
    };
    const record = (type: string) => ({
      id: `seed:${type}`,
      name: "Acme Store",
      type,
      database: "/srv/acme/store.db",
      createdAt: new Date(),
      managed: true,
      roles: ["*"],
      seedId: type,
    });
    const context = {
      caller: { username: "alice", role: "admin" },
      visibleConnections: async () => [record("acmelistgone"), record("acmelistserved")],
    } as unknown as McpConnectionContext;
    registerListConnections({ registerTool } as unknown as McpServer, context);
    if (handler === undefined) throw new Error("list_connections was not registered");

    const result = await handler(
      { environment: "all", offset: 0 },
      { mcpReq: { signal: new AbortController().signal } },
    );

    expect(result.structuredContent).toEqual({
      connections: [
        {
          id: "seed:acmelistgone",
          name: "Acme Store",
          engine: "acmelistgone",
          read_tool: null,
          unavailable:
            'The connection type "acmelistgone" is served by a provider package this LibreDB Studio refused when it started (PROVIDER_LOAD_FAILED), so no provider can open it; the server\'s log names the package and why.',
        },
        {
          id: "seed:acmelistserved",
          name: "Acme Store",
          engine: "acmelistserved",
          read_tool: null,
          unavailable: MCP_ENGINE_NOT_OFFERED_TEXT,
        },
      ],
      total_connections: 2,
      has_more: false,
      next_offset: null,
    });
  });
});

describe("listedStatementArms", () => {
  test("lists no statement tool for an empty reach", () => {
    expect(listedStatementArms(new Set())).toEqual([]);
  });

  test("lists the arm that serves a reached engine", () => {
    expect(listedStatementArms(new Set(["mongodb"]))).toEqual([RUN_MONGO_COMMAND_ARM]);
  });

  test("lists nothing for an engine no statement tool serves", () => {
    expect(listedStatementArms(new Set(["druid", "prometheus", "databend"]))).toEqual([]);
  });

  test("lists each arm once, in record order, however many of its engines are reached", () => {
    expect(listedStatementArms(new Set(["redis", "duckdb", "sqlite"]))).toEqual([
      RUN_READ_QUERY_ARM,
      RUN_REDIS_READ_ARM,
    ]);
  });

  test("never lists an arm that serves nothing, whatever the reach", () => {
    const idle = Object.freeze({ ...RUN_MONGO_COMMAND_ARM, types: [] });
    const arms = {
      ...Object.fromEntries(Object.keys(BUNDLED_ARMS).map((language) => [language, null])),
      sql: RUN_READ_QUERY_ARM,
      mongo: idle,
    } as unknown as McpStatementSurface["arms"];
    expect(listedStatementArms(new Set(["mongodb", "sqlite"]), arms)).toEqual([RUN_READ_QUERY_ARM]);
  });

  test("lists every serving arm for a reach of every served engine", () => {
    const served = new Set(
      SHIPPED_DATABASE_TYPES.filter((type) =>
        servingStatementArms().some((arm) => arm.types.some((id) => id === type)),
      ),
    );
    expect(listedStatementArms(served)).toEqual(servingStatementArms());
  });
});

describe("the libredbkv arm", () => {
  const server = languageServer("libredbkv");

  test("takes one command, no offset and no database, and sends it as written", () => {
    expect(RUN_LIBREDB_READ_ARM.title).toBe("Run a read-only LibreDB command");
    expect(RUN_LIBREDB_READ_ARM.argument).toBe("statement");
    expect(RUN_LIBREDB_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_LIBREDB_READ_ARM.types).toEqual(["libredb"]);
    expect(RUN_LIBREDB_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    // A LibreDB connection's database is its file's path, which the seed names: a client never names another file.
    expect(RUN_LIBREDB_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "/tmp/other.libredb" }, { sql: "SELECT 1" }]) {
      expect(
        RunLibredbReadInputSchema.safeParse({ connection_id: "seed:kv", statement: "get users:1", ...extra }).success,
      ).toBe(false);
    }
    const empty = RunLibredbReadInputSchema.safeParse({ connection_id: "seed:kv", statement: "" });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(["statement cannot be empty"]);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_LIBREDB_READ_ARM.canonicalize("prefix users:")).toBe(server.canonicalize("prefix users:"));
    expect(RUN_LIBREDB_READ_ARM.canonicalize({ get: "users:1" })).toBeNull();
  });

  test.each([
    ["a put", "put users:1 x"],
    ["a delete", "delete users:1"],
    ["a quoted write", '"put" users:1 x'],
    ["a second line", "get users:1\nput users:1 x"],
    ["text that is no command", "SELECT 1"],
    ["a command longer than the agent takes", `get ${"k".repeat(4_100)}`],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, statement) => {
    const refusal = server.admit?.(statement);
    expect(refusal).not.toBeNull();
    expect(RUN_LIBREDB_READ_ARM.fence(statement, "libredb")).toBe(
      `The command was refused before it reached the file (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each read", () => {
    for (const statement of ["get users:1", "prefix users:", "range users:1 users:9", 'get "a key"']) {
      expect(RUN_LIBREDB_READ_ARM.fence(statement, "libredb")).toBeNull();
    }
  });

  test("names no SQL clause or MongoDB stage where more rows exist, and reads on with a range", () => {
    const hint = RUN_LIBREDB_READ_ARM.moreRows("prefix users:", "libredb", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("prefix users:", "100")} To read past the 100 rows returned, read on with range <the last key returned> <end>: a range includes its start, so its first row is the last one returned again.`,
    );
    const bytes = RUN_LIBREDB_READ_ARM.moreRows("prefix users:", "libredb", {
      maxRows: 100,
      shown: 40,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 40 of them fitted; this tool does not page with offset. Read keys whose values are smaller to fit more rows, and to read past the 40 rows returned, read on with range <the last key returned> <end>: a range includes its start, so its first row is the last one returned again.",
    );
    for (const text of [hint, bytes, RUN_LIBREDB_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_LIBREDB_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit: a key's value is answered whole, never cut. Read keys whose values are smaller.",
    );
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_LIBREDB_READ_ARM.tooLarge("range a b", "libredb"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("range a b", "1000")}`,
    });
  });

  test("describes the commands it takes, the handle it reads through, the refusals and its engine", () => {
    const description = RUN_LIBREDB_READ_ARM.description;
    expect(description.startsWith("Run one read-only LibreDB command")).toBe(true);
    expect(description).toContain("Runs on LibreDB; other engines refuse it.");
    expect(description).toContain("get <key>");
    expect(description).toContain("prefix <p>");
    expect(description).toContain("range <start> <end>");
    expect(description).toContain("put, delete and anything else are refused before the file is opened");
    expect(description).toContain(
      "opens the connection's file read-only, on a handle of its own that takes no lock and cannot write",
    );
    expect(description).toContain(
      "this tool takes no offset, so narrow the read with a longer prefix or a closer range",
    );
  });
});

describe("the rabbitread arm", () => {
  const server = languageServer("rabbitread");
  const read = JSON.stringify({ vhost: "/", stream: "orders", from: "first", limit: 50 });

  test("takes one read request, no offset and no database, and sends it as written", () => {
    expect(RUN_RABBITMQ_READ_ARM.title).toBe("Run a read-only RabbitMQ stream read");
    expect(RUN_RABBITMQ_READ_ARM.argument).toBe("statement");
    expect(RUN_RABBITMQ_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_RABBITMQ_READ_ARM.types).toEqual(["rabbitmq"]);
    expect(RUN_RABBITMQ_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_RABBITMQ_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "/" }, { sql: "SELECT 1" }]) {
      expect(RunRabbitmqReadInputSchema.safeParse({ connection_id: "seed:r", statement: read, ...extra }).success).toBe(
        false,
      );
    }
    const empty = RunRabbitmqReadInputSchema.safeParse({ connection_id: "seed:r", statement: "" });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(["statement cannot be empty"]);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_RABBITMQ_READ_ARM.canonicalize(read)).toBe(server.canonicalize(read));
    expect(RUN_RABBITMQ_READ_ARM.canonicalize({ vhost: "/" })).toBeNull();
  });

  test.each([
    ["a key the request does not take", JSON.stringify({ vhost: "/", stream: "orders", headers: { a: "b" } })],
    ["a limit past 500", JSON.stringify({ vhost: "/", stream: "orders", limit: 501 })],
    ["text that is no read request", "queue.purge orders"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, statement) => {
    const refusal = server.admit?.(statement);
    expect(refusal).not.toBeNull();
    expect(RUN_RABBITMQ_READ_ARM.fence(statement, "rabbitmq")).toBe(
      `The read request was refused before it reached the broker (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read", () => {
    expect(RUN_RABBITMQ_READ_ARM.fence(read, "rabbitmq")).toBeNull();
    expect(RUN_RABBITMQ_READ_ARM.fence(JSON.stringify({ vhost: "/", stream: "orders" }), "rabbitmq")).toBeNull();
  });

  test("names no SQL clause or MongoDB stage where more rows exist, and reads on from the next offset", () => {
    const hint = RUN_RABBITMQ_READ_ARM.moreRows(read, "rabbitmq", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(read, "100")} To read past the 100 rows returned, start the next read at {"offset": n}, where n is the last offset returned plus one.`,
    );
    const bytes = RUN_RABBITMQ_READ_ARM.moreRows(read, "rabbitmq", { maxRows: 100, shown: 40, cut: "result_bytes" });
    expect(bytes).toBe(
      'More rows exist than the 32 KiB result limit holds, and 40 of them fitted; this tool does not page with offset. A row is only an offset and a body size and cannot be made smaller, so read on in later reads, from {"offset": n} or a later start, to fit more rows, and to read past the 40 rows returned, start the next read at {"offset": n}, where n is the last offset returned plus one.',
    );
    for (const text of [hint, bytes, RUN_RABBITMQ_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_RABBITMQ_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit, though a row holds only an offset and a body size. Run the read again.",
    );
  });

  test("answers a row refusal with the read's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_RABBITMQ_READ_ARM.tooLarge(read, "rabbitmq"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(read, "1000")}`,
    });
  });

  test("describes the request it takes, what it withholds, the refusals and its engine", () => {
    const description = RUN_RABBITMQ_READ_ARM.description;
    expect(description.startsWith("Run one read-only read of one RabbitMQ stream")).toBe(true);
    expect(description).toContain("Runs on RabbitMQ; other engines refuse it.");
    expect(description).toContain("its offset and its body size, and nothing else");
    expect(description).toContain("a classic or quorum queue is refused");
    expect(description).toContain('this tool takes no offset, so read on with "from": {"offset": n}');
  });

  test("says what an early stop and a read from next answer, since an MCP answer carries no warning text", () => {
    const description = RUN_RABBITMQ_READ_ARM.description;
    expect(description).toContain(
      'A read that stops before its limit because no message arrived for 1 s answers the messages it read, and that stop is not proof of the stream\'s end. "next" answers only messages published after the read starts, so a read from "next" that nothing is published to during the read answers no rows.',
    );
  });
});

/**
 * An engine that holds no object inspect_schema lists is refused there by name, rather than answered an empty page,
 * and the refusal names its statement tool. The arm declares it for its language, and every engine it serves is held
 * to its provider's own declaration: no relation kind where the arm says none, at least one where it does not.
 */
describe("the arms whose engines hold no table", () => {
  test("kubectl, MQTT and S3 declare it, SQL, MongoDB, libredbkv, Weaviate, Qdrant, etcd, rabbitread, Cypher, Milvus, Redis, MTConnect, Sparkplug and SNMP do not", () => {
    expect(RUN_KUBECTL_READ_ARM.holdsNoTables).toBe(true);
    expect(RUN_READ_QUERY_ARM.holdsNoTables).toBe(false);
    expect(RUN_MONGO_COMMAND_ARM.holdsNoTables).toBe(false);
    // A LibreDB table, collection and keyspace are relations, so inspect_schema lists them.
    expect(RUN_WEAVIATE_READ_ARM.holdsNoTables).toBe(false);
    expect(RUN_LIBREDB_READ_ARM.holdsNoTables).toBe(false);
    expect(RUN_QDRANT_READ_ARM.holdsNoTables).toBe(false);
    // A key prefix is a relation kind; every agent-mode handle lists none, so inspect_schema answers an empty page.
    expect(RUN_ETCD_READ_ARM.holdsNoTables).toBe(false);
    // A RabbitMQ stream is a relation, so inspect_schema lists the streams and their agent columns.
    expect(RUN_RABBITMQ_READ_ARM.holdsNoTables).toBe(false);
    expect(RUN_CYPHER_READ_ARM.holdsNoTables).toBe(false);
    expect(RUN_MILVUS_READ_ARM.holdsNoTables).toBe(false);
    // A Redis key grouping is a `keyspace` relation, which inspect_schema lists.
    expect(RUN_REDIS_READ_ARM.holdsNoTables).toBe(false);
    expect(RUN_MTCONNECT_READ_ARM.holdsNoTables).toBe(false);
    // An MQTT broker declares no relation kind: a topic is a key, so inspect_schema refuses it by name.
    expect(RUN_MQTT_READ_ARM.holdsNoTables).toBe(true);
    // An edge node and a device are relation kinds; an agent-mode handle declares none, so inspect_schema answers an
    // empty page.
    expect(RUN_SPARKPLUG_READ_ARM.holdsNoTables).toBe(false);
    // A conceptual table and a group of scalars are relation kinds, so inspect_schema lists the bundled catalog's.
    expect(RUN_SNMP_READ_ARM.holdsNoTables).toBe(false);
    // A bucket and an object are config kinds, not relations, so inspect_schema refuses an S3 connection by name.
    expect(RUN_S3_READ_ARM.holdsNoTables).toBe(true);
  });

  test.each(ARMS.flatMap((arm) => arm.types.map((type) => [arm.tool, type, arm] as const)))(
    "%s on %s declares what the provider's own relation kinds say",
    async (_tool, type, arm) => {
      const capabilities = (
        await createDatabaseProvider(censusConnection(type as string as DatabaseType))
      ).getCapabilities();
      expect(relationKindIds(capabilities).length === 0).toBe(arm.holdsNoTables);
    },
  );

  test("names the statement tool of an engine whose arm holds no table, and null everywhere else", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const language = statementLanguage[type];
      const arm = language === null ? null : BUNDLED_ARMS[language];
      const served = arm !== null && arm.types.some((id) => id === type);
      expect(mcpTablelessReadTool(type)).toBe(served && arm.holdsNoTables ? arm.tool : null);
    }
  });

  test("inspect_schema's refusal names a tableless engine by its record's display name, the connection form label it named before", () => {
    const tableless = SHIPPED_DATABASE_TYPES.filter((type) => mcpTablelessReadTool(type) !== null);
    expect(tableless.length).toBeGreaterThan(0);
    for (const type of tableless) {
      expect([type, servedEngineRecord(type).displayName]).toEqual([type, getDBConfig(type).label]);
    }
  });
});

describe("a provider package's own language", () => {
  test("a package language granted by its row composes its arm with no composer change", async () => {
    const data = acmereadData("acmemcparmql", "run_acmemcparm_read");
    const mcp = data.agent?.mcp;
    if (mcp === null || mcp === undefined) throw new Error("the crafted language states an MCP tool");
    const language = data.name as AgentStatementLanguageId;
    const id = "acmemcparm";
    // The MCP modules loaded at the top of this file; the catalog is installed after them.
    await withCatalog(mcpPackageLanguageCatalog({ id, data }), () => {
      const arm = mcpStatementSurface().arms[language];
      if (arm === null || arm === undefined) throw new Error("the installed catalog composes the language's arm");
      const displayName = servedEngineRecord(id).displayName;
      expect<string>(arm.tool).toBe(mcp.tool);
      expect<string>(arm.title).toBe(mcp.text.title as string);
      expect<readonly string[]>(arm.types).toEqual([id]);
      expect(arm.engines).toBe(displayName);
      const argument = serverLanguageClientPack(language).copy.argument;
      expect<string>(arm.argument).toBe(argument);
      expect(Object.keys(arm.inputSchema.shape)).toEqual(["connection_id", argument, "max_rows", "timeout_ms"]);
      // Strict: an unknown key is refused, and neither a database nor an offset is taken.
      const call = { connection_id: "c", [argument]: '{"read":"topics"}' };
      expect(arm.inputSchema.safeParse(call).success).toBe(true);
      for (const extra of [{ database: "d" }, { offset: 1 }, { unknown: true }]) {
        expect([extra, arm.inputSchema.safeParse({ ...call, ...extra }).success]).toEqual([extra, false]);
      }
      expect(arm.paging).toBe("none");
      expect(arm.description).toBe(
        `${mcp.text.description[0] as string} Runs on ${displayName}. ${MCP_STATEMENT_LIMITS}. ${MCP_UNTRUSTED_NOTICE}`,
      );
      expect(arm.description.length).toBeLessThanOrEqual(2048);
      // The fence is the language's own admission: a request its form refuses answers the declared sentence.
      const topicRefusal = data.agent?.request.reads[0]?.refuses[0]?.refusal;
      expect(arm.fence('{"read":"topics","topic":"orders"}', id as DatabaseType)).toContain(
        topicRefusal?.sentence as string,
      );
      expect(arm.fence('{"read":"topics"}', id as DatabaseType)).toBeNull();
      expect(arm.holdsNoTables).toBe(true);
      expect<string | null>(mcpStatementToolFor(id as DatabaseType)).toBe(mcp.tool);
      expect<string | null>(mcpTablelessReadTool(id as DatabaseType)).toBe(mcp.tool);
      expect(mcpWithholdsDatabase(id as DatabaseType)).toBe(false);
      expect<string[]>(servingStatementArms().map((serving) => serving.tool)).toContain(mcp.tool);
    });
    // Forgotten: the bundled set, which declares no such language.
    expect(mcpStatementSurface().arms[language]).toBeUndefined();
  });

  test("a declared MCP tool's least timeout refuses a smaller timeout_ms before anything is acquired, and its withheld database is left out of list_connections", async () => {
    const data = acmereadData("acmeleastql", "run_acmeleast_read");
    const mcp = data.agent?.mcp;
    if (mcp === null || mcp === undefined) throw new Error("the crafted language states an MCP tool");
    const why = `Each read waits for its window ${randomUUID()}`;
    const declared = {
      ...data,
      agent: {
        ...data.agent,
        mcp: { ...mcp, leastTimeout: { ms: 5000, why: [why, "."] }, withholdsDatabase: true },
      },
    } as typeof data;
    const language = data.name as AgentStatementLanguageId;
    const id = "acmeleast";
    await withCatalog(mcpPackageLanguageCatalog({ id, data: declared }), async () => {
      const arm = mcpStatementSurface().arms[language];
      if (arm === null || arm === undefined) throw new Error("the installed catalog composes the language's arm");
      const call = { connection_id: "c", [arm.argument]: '{"read":"topics"}' };
      // The schema refuses a smaller timeout in the declared words, so the call is refused before a connection is read.
      expect(
        arm.inputSchema.safeParse({ ...call, timeout_ms: 4999 }).error?.issues.map((issue) => issue.message),
      ).toEqual([`timeout_ms must be at least 5000 for run_acmeleast_read: ${why}.`]);
      expect(arm.inputSchema.safeParse({ ...call, timeout_ms: 5000 }).success).toBe(true);
      // A call that names no timeout runs under the default, which the SDK's ceiling keeps at or above the least.
      expect(arm.inputSchema.parse(call).timeout_ms).toBe(10000);
      expect(mcpWithholdsDatabase(id as DatabaseType)).toBe(true);

      let handler: ((args: unknown, ctx: unknown) => Promise<{ structuredContent?: unknown }>) | undefined;
      const registerTool = (_name: string, _config: unknown, callback: typeof handler) => {
        handler = callback;
      };
      const record = {
        id: `seed:${id}`,
        name: "Acme Store",
        type: id,
        database: `filter-${randomUUID()}`,
        createdAt: new Date(),
        managed: true,
        // The planted package's engine opens host files, which an admin reaches only on a seed limited to admins.
        roles: ["admin"],
        seedId: id,
      };
      const context = {
        caller: { username: "alice", role: "admin" },
        visibleConnections: async () => [record],
      } as unknown as McpConnectionContext;
      registerListConnections({ registerTool } as unknown as McpServer, context);
      if (handler === undefined) throw new Error("list_connections was not registered");
      const result = await handler(
        { environment: "all", offset: 0 },
        { mcpReq: { signal: new AbortController().signal } },
      );
      const [listed] = (result.structuredContent as { connections: Record<string, unknown>[] }).connections;
      expect(listed?.read_tool).toBe("run_acmeleast_read");
      expect(listed !== undefined && Object.hasOwn(listed, "database")).toBe(false);
      expect(JSON.stringify(result)).not.toContain(record.database);
    });
    // The SDK bounds a declared least above the shared least and at most the default a call that names no timeout
    // takes, so that call is never below it.
    const least = JSON.parse(readFileSync(join(import.meta.dir, SDK_SCHEMA), "utf8")).$defs.agentMcpLeastTimeout;
    expect(least.properties.ms.minimum).toBe(MCP_TIMEOUT_BOUNDS_MS.min + 1);
    expect(least.properties.ms.maximum).toBe(
      RUN_READ_QUERY_ARM.inputSchema.parse({ connection_id: "c", sql: "x" }).timeout_ms,
    );
  });
});

describe("run_mqtt_read", () => {
  test("run_mqtt_read is served from MQTT's declared data with its least timeout and its withheld database", () => {
    const data = shippedStatementLanguages().find(({ engine }) => engine === "mqtt")?.data;
    if (data?.agent === null || data?.agent === undefined) throw new Error("MQTT's declaration states no agent data.");
    const composed = composeDeclaredMcpFacet(data.agent);
    const arm = mcpStatementArm(shippedDeclaredMcpTool("mqttread"));
    const facet = agentLanguageMcpFacets()[shippedDeclaredLanguage("mqttread")];

    // mqttread is a declared language, never a module of Studio's.
    expect(Object.hasOwn(MODULE_CLIENT_PACKS, "mqttread")).toBe(false);
    expect(MODULE_MCP_TOOLS).not.toContain("run_mqtt_read");
    // The served facet is the one composed from the data, member for member.
    const members = (value: AgentLanguageMcpFacet | null) => ({
      paging: value?.paging,
      fence: value?.fence,
      tool: value?.tool,
      title: value?.title,
      holdsNoTables: value?.holdsNoTables,
      leastTimeout: value?.leastTimeout,
      answersWarnings: value?.answersWarnings,
      withholdsDatabase: value?.withholdsDatabase,
      description: value?.describe({ engines: "MQTT", limits: "Limits" }),
      words:
        value?.paging === "none"
          ? [value.words.fewerFields, value.words.readPast(1, "max_rows", "{}"), value.words.rowOverCap]
          : null,
    });
    expect(members(facet)).toEqual(members(composed));
    expect(members(facet)).toMatchObject({
      paging: "none",
      fence: "language-admission",
      tool: "run_mqtt_read",
      holdsNoTables: true,
      leastTimeout: { ms: 5000 },
      answersWarnings: true,
      withholdsDatabase: true,
    });
    expect(arm.answersWarnings).toBe(true);
    expect(arm.withholdsDatabase).toBe(true);
    expect(mcpWithholdsDatabase("mqtt")).toBe(true);
    // A timeout below the least is refused in main's words, before anything is acquired; the least itself is taken.
    const timeoutIssues = (timeout_ms: number) =>
      (
        arm.inputSchema.safeParse({ connection_id: "seed:c", statement: '{"read":"window"}', timeout_ms }).error
          ?.issues ?? []
      ).map((issue) => issue.message);
    expect(timeoutIssues(4999)).toEqual([
      "timeout_ms must be at least 5000 for run_mqtt_read: an MQTT read listens for a 3,000 ms window and needs 4,000 ms with its dial, after the connection's own handshake, and a window is never shortened, so nothing was sent.",
    ]);
    expect(timeoutIssues(5000)).toEqual([]);
  });
});
