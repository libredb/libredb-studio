/**
 * Which connections an MCP token reaches (#246): only seed entries that opt in with mcp: true,
 * within the role filter, never the built-in samples; and a seed file that cannot be loaded is an
 * explicit error on every tool and on tools/list, while initialize and server/discover, which read no connection, work.
 */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { MCP_CONNECTIONS_UNREADABLE_TEXT } from "@/lib/mcp/context";
import { MCP_NOT_VISIBLE_TEXT } from "@/lib/mcp/output";
import { servingStatementArms } from "@/lib/mcp/tools/statement-arms";
import { getManagedConnections, resetCache } from "@/lib/seed";
import { resetSampleSeedStates } from "@/lib/seed/samples";
import { pinMcpTestEnvironment, resetMcpTestState, type SeedEntry, writeSeedFile } from "../../helpers/mcp-fixtures";
import { connectClient, handlerServe, testAuthInfo } from "../../helpers/mcp-harness";
import { plantMcpSqlSeeds } from "../../helpers/mcp-planted-sql-seed";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { registeredMcpToolNames } from "../../helpers/mcp-tool-names";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
} from "../../helpers/planted-declared-sample";
import { seedSamples } from "../../helpers/sample-seeding";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-opt-in-"));
const admin = handlerServe(testAuthInfo({ username: "alice", role: "admin" }));
const user = handlerServe(testAuthInfo({ username: "bob", role: "user" }));
const SAMPLE_PATHS = [PLANTED_SAMPLE_PATH, SECOND_SAMPLE_PATH];

/** The planted SQL engine (tests/helpers/mcp-planted-sql-seed.ts) every seed of this file is of. */
const providers = scratchDirectory("studio-mcp-opt-in-planted-");
let sql = "";

/** A seed of the planted SQL engine named `id`, with `fields` beside it. */
const seed = (id: string, fields: Partial<SeedEntry> = {}): SeedEntry => ({
  id,
  type: sql,
  host: "db.example.test",
  ...fields,
});

beforeAll(async () => {
  sql = (await plantMcpSqlSeeds(providers)).sql.id;
});

afterEach(async () => {
  for (const name of SAMPLE_PATHS) delete process.env[name];
  resetSampleSeedStates();
  await resetMcpTestState();
});

afterAll(() => {
  forgetServerCatalog();
  removeScratch(providers);
  rmSync(dir, { recursive: true, force: true });
});

/** A statement as text, and one as a command document: every statement tool's input schema admits one of them. */
const STATEMENTS: readonly unknown[] = ["SELECT 1", { ping: 1 }];

/** Arguments `tool`'s input schema admits: none, a connection, or a connection and one statement. */
function admittedArguments(tool: string): Record<string, unknown> {
  if (tool === "list_connections") return {};
  const arm = servingStatementArms().find((serving) => serving.tool === tool);
  if (arm === undefined) return { connection_id: "seed:shop" };
  for (const statement of STATEMENTS) {
    const args = { connection_id: "seed:shop", [arm.argument]: statement };
    if (arm.inputSchema.safeParse(args).success) return args;
  }
  throw new Error(`no statement in STATEMENTS is admitted by ${tool}'s input schema`);
}

async function callTool(serve: typeof admin, name: string, args: Record<string, unknown>) {
  const session = await connectClient(serve);
  try {
    return (await session.client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
      structuredContent?: Record<string, any>;
    };
  } finally {
    await session.close();
  }
}

const listedIds = async (serve: typeof admin) =>
  (await callTool(serve, "list_connections", {})).structuredContent?.connections.map(
    (connection: { id: string }) => connection.id,
  );

describe("the opt-in", () => {
  test("lists a seed with mcp: true, and neither one without it nor one with mcp: false", async () => {
    writeSeedFile(dir, [seed("opted-in"), seed("silent", { mcp: null }), seed("opted-out", { mcp: false })]);
    expect(await listedIds(admin)).toEqual(["seed:opted-in"]);
  });

  test.each(["inspect_schema", "run_read_query"])(
    "%s answers a seed that did not opt in exactly as a made-up id",
    async (tool) => {
      writeSeedFile(dir, [seed("silent", { mcp: null })]);
      for (const connectionId of ["seed:silent", "seed:made-up"]) {
        const result = await callTool(admin, tool, { connection_id: connectionId, sql: "SELECT 1" });
        expect(result.content).toEqual([{ type: "text", text: MCP_NOT_VISIBLE_TEXT }]);
      }
    },
  );

  test("keeps the role filter: an admin-only seed is visible to an admin token and not to a user token", async () => {
    writeSeedFile(dir, [seed("admins", { roles: ["admin"] })]);
    expect(await listedIds(admin)).toEqual(["seed:admins"]);
    expect(await listedIds(user)).toEqual([]);
  });

  test("never shows the built-in samples, even when both files exist", async () => {
    // Two bundled packages' declared samples, in the planted order.
    const planted = plantDeclaredSample(join(dir, "artifact"));
    const second = plantSecondDeclaredSample(join(dir, "second-artifact"));
    const plantedSample = join(dir, PLANTED_SAMPLE_FILE);
    writeFileSync(plantedSample, "");
    const secondSample = join(dir, SECOND_SAMPLE_FILE);
    writeFileSync(secondSample, "");
    process.env[PLANTED_SAMPLE_PATH] = plantedSample;
    process.env[SECOND_SAMPLE_PATH] = secondSample;
    await seedSamples({ declared: [planted.declared, second.declared], refused: new Map() }, PLANTED_FIRST_ORDER);
    writeSeedFile(dir, [seed("opted-in")]);
    // Control: the seed listing offers both samples to an admin.
    expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toEqual([
      "opted-in",
      PLANTED_SAMPLE_SEED_ID,
      SECOND_SAMPLE_SEED_ID,
    ]);
    expect(await listedIds(admin)).toEqual(["seed:opted-in"]);
    for (const connectionId of [`seed:${PLANTED_SAMPLE_SEED_ID}`, `seed:${SECOND_SAMPLE_SEED_ID}`]) {
      const result = await callTool(admin, "inspect_schema", { connection_id: connectionId });
      expect(result.content).toEqual([{ type: "text", text: MCP_NOT_VISIBLE_TEXT }]);
    }
  });
});

describe("a seed file that cannot be loaded", () => {
  function brokenSeed(kind: "not-json" | "mcp-not-boolean"): void {
    const file = join(dir, "seed-connections.json");
    writeFileSync(
      file,
      kind === "not-json"
        ? "{ this is not json"
        : JSON.stringify({
            version: "1",
            connections: [{ ...seed("shop"), name: "Shop", roles: ["*"], mcp: "yes" }],
          }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
  }

  test.each(["not-json", "mcp-not-boolean"] as const)(
    "answers every tool with the unreadable-configuration error (%s)",
    async (kind) => {
      brokenSeed(kind);
      const errorLog = spyOn(logger, "error").mockImplementation(() => {});
      try {
        // Every registered tool, each with arguments its input schema admits, so the answer is the seed file's.
        for (const tool of registeredMcpToolNames()) {
          const result = await callTool(admin, tool, admittedArguments(tool));
          expect(result).toMatchObject({
            isError: true,
            content: [{ type: "text", text: MCP_CONNECTIONS_UNREADABLE_TEXT }],
          });
          expect(result.structuredContent).toBeUndefined();
        }
        const events = getServerAuditBuffer()
          .getAll()
          .filter((event) => event.type === "mcp_operation");
        expect(events.map((event) => [event.action, event.reason])).toEqual(
          registeredMcpToolNames().map((tool) => [tool, "mcp_connections_unreadable"]),
        );
        expect(errorLog).toHaveBeenCalled();
        expect(errorLog.mock.calls.every(([message]) => message === "Could not load managed connections for MCP")).toBe(
          true,
        );
      } finally {
        errorLog.mockRestore();
      }
    },
  );

  test.each(["legacy", "pinned"] as const)(
    "leaves initialize and server/discover working, and answers tools/list with -32603 and the unreadable sentence (%s)",
    async (negotiation) => {
      // The legacy client connects with initialize, the pinned one with server/discover.
      brokenSeed("not-json");
      const errorLog = spyOn(logger, "error").mockImplementation(() => {});
      const session = await connectClient(admin, { negotiation });
      try {
        expect(session.client.getProtocolEra()).toBe(negotiation === "legacy" ? "legacy" : "modern");
        await expect(session.client.listTools()).rejects.toMatchObject({
          code: -32603,
          message: MCP_CONNECTIONS_UNREADABLE_TEXT,
        });
      } finally {
        await session.close();
        errorLog.mockRestore();
      }
    },
  );

  test("never sends the file's path or the parser's words to the client", async () => {
    brokenSeed("not-json");
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const text = JSON.stringify(await callTool(admin, "list_connections", {}));
      expect(text).not.toContain(dir);
      expect(text).not.toContain("JSON");
    } finally {
      errorLog.mockRestore();
    }
  });
});
