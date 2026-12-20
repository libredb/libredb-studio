/**
 * A seed's `${vault:...}` secret on MCP: read when a tool opens the connection, as the editor and agent routes read it,
 * and never written into an MCP answer, a log line or an audit event.
 *
 * Driven through /api/mcp with a token minted at run time. The Vault answer is a stub, and PostgreSQL, served from its
 * provider package (#3177), is served over an implementation whose open is stopped after it read its password
 * (`stoppedOpenImpl`), so the secret is a marker the test can look for everywhere it could land, and the package's own
 * copy of it is the proof that it was in play.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as route from "@/app/api/mcp/route";
import { getServerAuditBuffer } from "@/lib/audit";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { resetVaultCache } from "@/lib/seed/vault-client";
import { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../../helpers/mcp-fixtures";
import { servingCommittedPackageOver, stoppedOpenImpl } from "../../helpers/committed-package-catalog";
import { connectClient, routeServe, type TestClient } from "../../helpers/mcp-harness";
import { mintTestToken, useMcpChannel } from "../../helpers/mcp-token";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

pinMcpTestEnvironment();

const serve = routeServe(route);
const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-vault-secret-"));
const MARKER = "not-a-real-password-marker-7f3a";
const VAULT_DETAIL = "not-a-real-vault-detail";
const realFetch = globalThis.fetch;

interface ToolAnswer {
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text: string }[];
}

let restoreChannel: () => void = () => {};
let session: TestClient | null = null;
let written: string[] = [];
let opened: unknown[] = [];
const spies: { mockRestore(): void }[] = [];
/** The error the package's open fails with, handed the password it was opened with; a case may state its own. */
let stop: (password: unknown) => Error;
const stopHere = () => new Error("the test stopped the open here");

beforeAll(async () =>
  installServerCatalog(
    await servingCommittedPackageOver(
      "provider-postgres",
      stoppedOpenImpl((ctx) => {
        opened.push(ctx.connection.password);
        return stop(ctx.connection.password);
      }),
    ),
  ),
);
afterAll(forgetServerCatalog);

function vaultAnswers(status: number, body: unknown): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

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

function seedWarehouse(password: string): void {
  writeSeedFile(dir, [{ id: "warehouse", type: "postgres", host: "127.0.0.1", user: "reader", password }]);
}

async function call(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  session ??= await connectClient(serve, { token: await mintTestToken() });
  return (await session.client.callTool({ name, arguments: args })) as unknown as ToolAnswer;
}

function everythingSent(answers: readonly ToolAnswer[]): string {
  const audit = getServerAuditBuffer()
    .getAll()
    .map((event) => JSON.stringify(event));
  return [...answers.map((answer) => JSON.stringify(answer)), ...audit].join("\n");
}

beforeEach(async () => {
  clearRateLimitState();
  resetVaultCache();
  restoreChannel = useMcpChannel();
  process.env.VAULT_ADDR = "http://127.0.0.1:8200";
  process.env.VAULT_TOKEN = "not-a-real-token";
  written = [];
  opened = [];
  captureOutput();
  stop = stopHere;
});

afterEach(async () => {
  await session?.close();
  session = null;
  for (const spy of spies.splice(0)) spy.mockRestore();
  globalThis.fetch = realFetch;
  delete process.env.VAULT_ADDR;
  delete process.env.VAULT_TOKEN;
  restoreChannel();
  resetVaultCache();
  await resetMcpTestState();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("control 3.43: a secret a seed reads from Vault", () => {
  test("reaches the provider, and no answer, log line or audit event", async () => {
    vaultAnswers(200, { data: { data: { password: MARKER } } });
    seedWarehouse("${vault:secret/data/mcp/warehouse#password}");

    const listed = await call("list_connections", {});
    const inspected = await call("inspect_schema", { connection_id: "seed:warehouse" });
    const read = await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" });
    const answers = [listed, inspected, read];

    // The control: both opens were handed the secret, so a leak would have had it to leak.
    expect(opened).toEqual([MARKER, MARKER]);
    expect(everythingSent(answers)).not.toContain(MARKER);
    expect(written.join("\n")).not.toContain(MARKER);
  });
});

describe("a provider's error that echoes the Vault-resolved password", () => {
  test("a provider's error that echoes the Vault-resolved password is withheld", async () => {
    const resolved = crypto.randomUUID();
    vaultAnswers(200, { data: { data: { password: resolved } } });
    seedWarehouse("${vault:secret/data/mcp/warehouse#password}");
    stop = (password) => new Error(`password authentication failed for ${String(password)}`);

    const inspected = await call("inspect_schema", { connection_id: "seed:warehouse" });
    const read = await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" });

    // The control: the provider was handed the resolved secret, which the listed connection never holds.
    expect(opened).toEqual([resolved, resolved]);
    for (const answer of [inspected, read]) {
      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer)).toContain(PROVIDER_TEXT_WITHHELD);
    }
    expect(everythingSent([inspected, read])).not.toContain(resolved);
    expect(written.join("\n")).not.toContain(resolved);
  });
});

describe("a Vault reference that cannot be read", () => {
  const REFUSAL =
    'Connection "seed:warehouse" could not be opened: a secret reference in its seed entry could not be read from Vault, so nothing was sent to the database. The server log names the cause.';

  test("is answered by both tools in Studio's words, with no engine prefix and no Vault detail", async () => {
    vaultAnswers(503, { errors: [VAULT_DETAIL] });
    seedWarehouse("${vault:secret/data/mcp/warehouse#password}");

    const inspected = await call("inspect_schema", { connection_id: "seed:warehouse" });
    const read = await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" });

    expect(inspected).toMatchObject({ isError: true, content: [{ type: "text", text: REFUSAL }] });
    expect(read.isError).toBe(true);
    expect(read.content).toHaveLength(1);
    expect(read.content[0]?.text).toStartWith(`run_read_query cannot run on this connection: ${REFUSAL.slice(0, -1)}`);
    expect(opened).toEqual([]);
    expect(everythingSent([inspected, read])).not.toContain(VAULT_DETAIL);
    expect(everythingSent([inspected, read])).not.toContain("secret/data/mcp/warehouse");
    expect(everythingSent([inspected, read])).not.toContain("The database refused or failed the call");
  });

  test("of a password that only looks like one keeps that text out of every answer and audit event", async () => {
    vaultAnswers(200, {});
    seedWarehouse(`\${vault:${MARKER}`);

    const inspected = await call("inspect_schema", { connection_id: "seed:warehouse" });
    const read = await call("run_read_query", { connection_id: "seed:warehouse", sql: "SELECT 1" });
    const answers = [inspected, read];

    expect(answers.map((answer) => answer.isError)).toEqual([true, true]);
    expect(inspected.content[0]?.text).toBe(REFUSAL);
    expect(opened).toEqual([]);
    // The server log may quote a malformed reference, as it does for every seed route; a caller never reads it.
    expect(everythingSent(answers)).not.toContain(MARKER);
  });
});
