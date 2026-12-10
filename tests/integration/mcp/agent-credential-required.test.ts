/**
 * An engine MCP reads only under a seed's own agent credential, refused without one at open.
 *
 * Studio's grant of the claim names no engine this file can rely on, so this file grants it to Postgres, with the
 * shipped rows unchanged. PostgreSQL is served from its provider package (#3177), whose implementation this file
 * replaces with one whose open records the user it was opened as and stops (`stoppedOpenImpl`), so every case reads
 * the catalog serving that package. The MCP context at open reads the grant from the engine record the connection's
 * type names (`servedEngineRecord` in src/lib/db/server-catalog.ts), so the case that must read it installs that
 * catalog with Postgres's record granting the claim around the step that reads it, and the file's catalog again after.
 * So a refusal it stopped making is a failure here.
 *
 * The open is MCP's: a connection that was loaded while the
 * record did not grant the claim is still in the seed cache when the record grants it, which is a connection loaded
 * past the schema, and both tools are driven against it through /api/mcp with a token minted at run time. The package's
 * open is stood in for, so a refusal that came too late shows up as an open.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as route from "@/app/api/mcp/route";
import { forgetServerCatalog, installServerCatalog, type ServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { craftedCatalog } from "../../helpers/package-catalog";
import {
  servingCommittedPackageOver,
  stoppedOpenImpl,
  withCatalogInPlaceOf,
} from "../../helpers/committed-package-catalog";
import { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../../helpers/mcp-fixtures";
import { connectClient, routeServe } from "../../helpers/mcp-harness";
import { mintTestToken, useMcpChannel } from "../../helpers/mcp-token";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

let opened: unknown[] = [];
let served: ServerCatalog | undefined;
const fileCatalog = (): ServerCatalog => {
  if (served === undefined) throw new Error("the file's catalog is not composed: its beforeAll did not run");
  return served;
};
beforeAll(async () => {
  served = await servingCommittedPackageOver(
    "provider-postgres",
    stoppedOpenImpl((ctx) => {
      opened.push(ctx.connection.user);
      return new Error("the test stopped the open here");
    }),
  );
  installServerCatalog(served);
});
afterAll(forgetServerCatalog);

const STAND_IN_PASSWORD = ["not", "a", "real", "password"].join("-");

/** The file's catalog with Postgres's record granting the claim. */
const requiredOnPostgres = () => craftedCatalog({ postgres: { agentCredentialRequired: true } }, {}, fileCatalog());

pinMcpTestEnvironment();

const serve = routeServe(route);
const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-agent-credential-required-"));

interface ToolAnswer {
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text: string }[];
}

let session: Awaited<ReturnType<typeof connectClient>> | null = null;
let restoreChannel: () => void = () => {};

async function call(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  session ??= await connectClient(serve, { token: await mintTestToken() });
  return (await session.client.callTool({ name, arguments: args })) as unknown as ToolAnswer;
}

/** A Postgres seed opted into MCP that carries no agent credential, as the file a test writes. */
function seedWithoutAgentCredential(): string {
  return writeSeedFile(dir, [
    { id: "warehouse", type: "postgres", host: "127.0.0.1", user: "owner", password: STAND_IN_PASSWORD },
  ]);
}

beforeEach(() => {
  restoreChannel = useMcpChannel();
  opened = [];
});

afterEach(async () => {
  await session?.close();
  session = null;
  process.env.SEED_CACHE_TTL_MS = "0";
  restoreChannel();
  await resetMcpTestState();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("an engine the registry reads only under an agent credential", () => {
  // The load's refusal and its control left with PostgreSQL's legacy provider (#3177): the refusal is
  // `SeedConnectionSchema`'s (`refuseMcpWithoutAgentCredential` in src/lib/seed/types.ts), whose rules a provider
  // package engine's entry is not parsed by, so on the package only the open's refusal below holds.

  test("refuses the open of a connection loaded past the schema, in both tools, in Studio's words", async () => {
    const refusal =
      'Connection "seed:warehouse" is read by MCP only under a read credential of its own (agentUser and agentPassword), and it has none: an operator sets agentUser and agentPassword on this seed.';
    process.env.SEED_CACHE_TTL_MS = "600000";
    seedWithoutAgentCredential();
    const listed = await call("list_connections", {});
    expect(JSON.stringify(listed)).toContain("seed:warehouse");

    const [inspected, read] = await withCatalogInPlaceOf(fileCatalog, requiredOnPostgres(), async () => [
      await call("inspect_schema", { connection_id: "seed:warehouse" }),
      await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" }),
    ]);

    expect(inspected).toMatchObject({ isError: true, content: [{ type: "text", text: refusal }] });
    expect(read.isError).toBe(true);
    expect(read.content).toHaveLength(1);
    expect(read.content[0]?.text).toStartWith(`run_read_query cannot run on this connection: ${refusal.slice(0, -1)}`);
    expect(JSON.stringify([inspected, read])).not.toContain("The database refused or failed the call");
    expect(opened).toEqual([]);
  });

  test("opens the same cached connection while the row is false, so the open's refusal is the row's", async () => {
    process.env.SEED_CACHE_TTL_MS = "600000";
    seedWithoutAgentCredential();

    const inspected = await call("inspect_schema", { connection_id: "seed:warehouse" });

    expect(inspected.isError).toBe(true);
    expect(opened).toEqual(["owner"]);
  });
});
