/**
 * MCP needs no model (#2252, part 1): the client's model reads the answers, so Studio serves MCP with no LLM provider
 * configured and agent mode switched off.
 *
 * Every LLM_* and LIBREDB_AGENT_* variable is deleted, so a developer's shell or .env cannot decide the outcome, and
 * LIBREDB_AGENT_ENABLED is then set to false. process.env sits behind a proxy that records each read, existence check
 * or descriptor lookup of an LLM_* or LIBREDB_AGENT_* name and each enumeration of the environment while the route
 * module is imported and while the route serves. The real LLM config and factory modules load under that proxy too,
 * since the route's own import graph reaches the config module. createLLMProvider and resolveConfig, the two functions
 * that turn LLM_* into a model, are then replaced so that a call records itself and throws; every other export of
 * their modules is kept, and neither may be called while the route is imported or while it serves. Bun.env and
 * import.meta.env are separate objects the proxy cannot see, so a read through either is outside the pin.
 * A token minted at run time then initializes, lists the tools and calls list_connections, inspect_schema and
 * run_read_query on an admin-only seed of the planted SQL engine (tests/helpers/mcp-planted-sql-seed.ts) through the
 * real POST handler, its package answering the table and the rows the test states.
 *
 * This held before the test existed, and the test keeps it: a read of LLM_PROVIDER placed on the MCP path fails it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const modelCalls: string[] = [];

/** The model's settings and agent mode's: nothing on the MCP path reads either family. */
const WATCHED = /^(?:LLM_|LIBREDB_AGENT_)/;

for (const name of Object.keys(process.env)) if (WATCHED.test(name)) delete process.env[name];
process.env.LIBREDB_AGENT_ENABLED = "false";

const environmentUses: string[] = [];
let recording = false;
const realEnvironment = process.env;
process.env = new Proxy(realEnvironment, {
  get(target, key) {
    if (recording && typeof key === "string" && WATCHED.test(key)) environmentUses.push(`read ${key}`);
    return Reflect.get(target, key);
  },
  // Bun's process.env takes only a whole data descriptor, and an assignment through a proxy hands an existing key a
  // partial one, so every write goes to the real object itself.
  set(target, key, value) {
    return Reflect.set(target, key, value);
  },
  has(target, key) {
    if (recording && typeof key === "string" && WATCHED.test(key)) environmentUses.push(`asked for ${key}`);
    return Reflect.has(target, key);
  },
  getOwnPropertyDescriptor(target, key) {
    if (recording && typeof key === "string" && WATCHED.test(key)) environmentUses.push(`described ${key}`);
    return Reflect.getOwnPropertyDescriptor(target, key);
  },
  ownKeys(target) {
    if (recording) environmentUses.push("enumerated the environment");
    return Reflect.ownKeys(target);
  },
});

/** Runs the work with the proxy recording, and answers what it recorded beside the work's own answer. */
async function recorded<T>(work: () => Promise<T>): Promise<{ readonly answer: T; readonly uses: readonly string[] }> {
  environmentUses.length = 0;
  recording = true;
  try {
    const answer = await work();
    return { answer, uses: [...environmentUses] };
  } finally {
    recording = false;
  }
}

const imported = await recorded(async () => {
  const realLlmConfig = await import("@/lib/llm/utils/config");
  const realLlmFactory = await import("@/lib/llm/factory");
  mock.module("@/lib/llm/utils/config", () => ({
    ...realLlmConfig,
    resolveConfig: () => {
      modelCalls.push("resolveConfig");
      throw new Error("resolveConfig was called on the MCP path");
    },
  }));
  mock.module("@/lib/llm/factory", () => ({
    ...realLlmFactory,
    createLLMProvider: async () => {
      modelCalls.push("createLLMProvider");
      throw new Error("createLLMProvider was called on the MCP path");
    },
  }));
  return import("@/app/api/mcp/route");
});
const route = imported.answer;
/** What the replaced functions recorded while the route was imported, kept before beforeEach clears the record. */
const modelCallsWhileImporting = [...modelCalls];
const { MCP_SERVER_NAME } = await import("@/lib/mcp/server");
const { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } = await import("../../helpers/mcp-fixtures");
const { forgetServerCatalog } = await import("@/lib/db/server-catalog");
const { plantedRows, plantMcpSqlSeeds, servePlantedSql } = await import("../../helpers/mcp-planted-sql-seed");
const { removeScratch, scratchDirectory } = await import("../../helpers/provider-artifacts");
const { legacyPost, readJsonRpc } = await import("../../helpers/mcp-harness");
const { mintTestToken, useMcpChannel } = await import("../../helpers/mcp-token");
const { listedMcpToolNames } = await import("../../helpers/mcp-tool-names");

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-llm-independence-"));
const providers = scratchDirectory("studio-mcp-llm-independence-");
const planted = await plantMcpSqlSeeds(providers);
/** The planted package answers one table, `items`, of two columns, and its one row; `executes` holds what it was sent. */
const executes = servePlantedSql(
  planted.sql.id,
  () => plantedRows(["id", "name"], [[1, "apple"]]),
  (request) => {
    if (request.action === "list") {
      const items = request.kind === "table" ? ["items"] : [];
      return { objects: items.map((name) => ({ path: [...request.container, name], name, kind: request.kind })) };
    }
    if (request.action === "describe") {
      const columns = [
        { name: "id", type: "integer", nullable: false, isPrimary: true },
        { name: "name", type: "text", nullable: true, isPrimary: false },
      ];
      return { detail: { path: request.path, columns, indexes: [], foreignKeys: [] } };
    }
    throw new Error(`the test states no answer to the tree read ${request.action}`);
  },
);

let restoreChannel: () => void = () => {};

beforeEach(() => {
  restoreChannel = useMcpChannel();
  modelCalls.length = 0;
  writeSeedFile(dir, [{ id: "shop", type: planted.sql.id, host: "db.example.test" }]);
});

afterEach(async () => {
  restoreChannel();
  await resetMcpTestState();
});

afterAll(() => {
  process.env = realEnvironment;
  forgetServerCatalog();
  removeScratch(providers);
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP with no LLM provider and agent mode off", () => {
  test("the environment holds no LLM_* variable and no LIBREDB_AGENT_* one but the switch, which is off", () => {
    expect(Object.keys(realEnvironment).filter((name) => WATCHED.test(name))).toEqual(["LIBREDB_AGENT_ENABLED"]);
    expect(realEnvironment.LIBREDB_AGENT_ENABLED).toBe("false");
  });

  test("the proxy records a read, a descriptor lookup and an enumeration, so an empty record means none happened", async () => {
    const { uses } = await recorded(async () => [
      process.env.LLM_PROVIDER,
      Object.hasOwn(process.env, "LLM_API_KEY"),
      Object.keys(process.env).length,
    ]);
    expect(uses).toEqual([
      "read LLM_PROVIDER",
      "described LLM_API_KEY",
      "enumerated the environment",
      "described LIBREDB_AGENT_ENABLED",
    ]);
  });

  test("importing the route reads no LLM_* or LIBREDB_AGENT_* variable, enumerates nothing and calls no model function", () => {
    expect(imported.uses).toEqual([]);
    expect(modelCallsWhileImporting).toEqual([]);
  });

  test("a minted token lists its tools and reads an admin-only seed, and nothing reads the model's settings", async () => {
    const token = await mintTestToken();
    let id = 0;
    const post = async (method: string, params?: Record<string, unknown>) =>
      readJsonRpc(
        await route.POST(
          legacyPost({ jsonrpc: "2.0", id: ++id, method, ...(params === undefined ? {} : { params }) }, { token }),
        ),
      );
    const call = (name: string, args: Record<string, unknown>) => post("tools/call", { name, arguments: args });

    const { answer, uses } = await recorded(async () => ({
      initialized: await post("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "llm-independence", version: "1.0.0" },
      }),
      listed: await post("tools/list"),
      connections: await call("list_connections", {}),
      schema: await call("inspect_schema", { connection_id: "seed:shop" }),
      rows: await call("run_read_query", { connection_id: "seed:shop", sql: "SELECT id, name FROM items ORDER BY id" }),
    }));

    expect(answer.initialized.result?.serverInfo?.name).toBe(MCP_SERVER_NAME);
    expect(answer.listed.result?.tools.map((tool: { name: string }) => tool.name)).toEqual(
      listedMcpToolNames(new Set([planted.sql.id])),
    );
    expect(answer.connections.result?.structuredContent).toMatchObject({
      connections: [{ id: "seed:shop", engine: planted.sql.id, read_tool: "run_read_query" }],
    });
    expect(answer.schema.result?.isError ?? false).toBe(false);
    expect(answer.schema.result?.structuredContent?.tables.map((table: { name: string }) => table.name)).toEqual([
      "items",
    ]);
    expect(answer.rows.result?.isError ?? false).toBe(false);
    expect(answer.rows.result?.structuredContent?.rows).toEqual([{ id: 1, name: "apple" }]);
    // The package was sent the statement the call names, with Studio's page.
    expect(executes.map((request) => request.statement)).toEqual([
      expect.stringMatching(/^SELECT id, name FROM items ORDER BY id/),
    ]);
    expect(uses).toEqual([]);
    expect(modelCalls).toEqual([]);
  });
});
