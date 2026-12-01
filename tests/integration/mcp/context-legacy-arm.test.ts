/**
 * The MCP tools' acquisition of a legacy engine's connection (#246): concurrent first acquisitions of one connection and
 * profile open one provider, keyed on the factory's own cache key, so the same id with different credentials is a
 * different key, a profile is a different key, and a failed first acquisition is retried by the next caller.
 *
 * Providers are counted on the connect of the fake legacy provider (tests/helpers/fake-legacy-provider.ts), which the
 * factory calls exactly once for each provider it constructs (src/lib/db/factory.ts). The fake is mounted on its
 * engine's provider module at the file's top, so it is a file of its own: tests/integration/mcp/context.test.ts opens
 * that engine's real provider in its cases of a seed's Vault reference and agent credential.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_CONNECTIONS_UNREADABLE, McpConnectionContext } from "@/lib/mcp/context";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import {
  builtLegacyStandIn,
  FakeLegacyProvider,
  fakeLegacyModule,
  LEGACY_STAND_IN,
} from "../../helpers/fake-legacy-provider";
import {
  countMethod,
  failNextCall,
  gateMethod,
  holdGate,
  pinMcpTestEnvironment,
  resetMcpTestState,
  writeSeedFile,
} from "../../helpers/mcp-fixtures";

mock.module(LEGACY_STAND_IN.module, fakeLegacyModule);

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-context-legacy-"));
const alice = { username: "alice", role: "admin" } as const;

afterEach(async () => {
  await resetMcpTestState();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A caller's wait that never ends, for an acquisition whose wait the test does not read. */
const noWait = (): OpenWait => ({ signal: new AbortController().signal });

function seedShop(): void {
  writeSeedFile(dir, [{ id: "shop", type: LEGACY_STAND_IN.type, host: "db.example.test", database: "shop" }]);
}

async function shopConnection(context: McpConnectionContext) {
  const connection = await context.resolve("seed:shop");
  if (connection === null || connection === MCP_CONNECTIONS_UNREADABLE)
    throw new Error("the seed connection seed:shop did not resolve");
  return connection;
}

test("the provider the factory built is the fake", async () => {
  expect(await builtLegacyStandIn()).toBeInstanceOf(FakeLegacyProvider);
});

describe("acquire", () => {
  test("joins twelve concurrent first acquisitions of one connection and profile into one provider", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const gate = gateMethod(FakeLegacyProvider.prototype, "connect");
    try {
      const acquisitions = Array.from({ length: 12 }, () => context.acquire(connection, "agent-read-only", noWait()));
      await gate.entered;
      await holdGate();
      expect(gate.calls).toBe(1);
      gate.release();
      const providers = await Promise.all(acquisitions);

      expect(gate.calls).toBe(1);
      expect(new Set(providers).size).toBe(1);
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test("an acquisition hands the factory the caller's wait", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const gate = gateMethod(FakeLegacyProvider.prototype, "connect");
    try {
      const leaving = new AbortController();
      const left = context.acquire(connection, "agent-read-only", { signal: leaving.signal });
      const staying = context.acquire(connection, "agent-read-only", noWait());
      await gate.entered;
      // The second caller joins the open after its own cache key is read, which can end after the first reached the
      // connect, so the gate is held until it has joined: the open then has a caller still waiting when one leaves.
      await holdGate();
      const reason = new Error("the caller stopped waiting");
      leaving.abort(reason);

      // The open releases the caller whose wait ended with its reason, while it goes on for the one still waiting.
      expect(await left.catch((error: unknown) => error)).toBe(reason);
      gate.release();
      const provider = await staying;
      expect(provider.isConnected()).toBe(true);
      expect(gate.calls).toBe(1);
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test("opens one provider per profile", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const connects = countMethod(FakeLegacyProvider.prototype, "connect");
    try {
      const [readOnly, operations] = await Promise.all([
        context.acquire(connection, "agent-read-only", noWait()),
        context.acquire(connection, "agent-operations", noWait()),
      ]);

      expect(connects.calls).toBe(2);
      expect(readOnly).not.toBe(operations);
    } finally {
      connects.restore();
    }
  });

  test("does not join two connections that share an id but not their credentials", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const other = { ...connection, password: randomUUID() };
    const connects = countMethod(FakeLegacyProvider.prototype, "connect");
    try {
      await Promise.all([
        context.acquire(connection, "agent-read-only", noWait()),
        context.acquire(other, "agent-read-only", noWait()),
      ]);

      expect(connects.calls).toBe(2);
    } finally {
      connects.restore();
    }
  });

  test("lets the next caller retry after a first acquisition that failed", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const failing = failNextCall(FakeLegacyProvider.prototype, "connect", new Error("the first open failed"));
    try {
      await expect(context.acquire(connection, "agent-read-only", noWait())).rejects.toThrow("the first open failed");
      const provider = await context.acquire(connection, "agent-read-only", noWait());

      expect(provider.isConnected()).toBe(true);
      expect(failing.calls).toBe(2);
    } finally {
      failing.restore();
    }
  });
});
