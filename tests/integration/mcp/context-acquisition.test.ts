/**
 * The MCP tools' acquisition of a provider package engine's connection (#246): concurrent first acquisitions of one
 * connection and session open one session, keyed on the factory's own cache key, so the same id with different
 * credentials is a different key, the read-only metadata session and the read-only statement session are different
 * keys, and a failed first acquisition is retried by the next caller. It held the legacy arm (`acquire`) until LibreDB,
 * the last legacy engine, moved into its provider package (#3182); the arm goes with the legacy machinery (backlog
 * PP398), and these cases hold the package arm (`metadataTarget`, `statementTarget`).
 *
 * Opens are counted on the connect of the fake package session (tests/helpers/fake-package-provider.ts), which its
 * open calls exactly once for each session it builds. The file's catalog serves the stand-in's package with the fake,
 * so it is a file of its own: tests/integration/mcp/context.test.ts opens real packages in its cases of a seed's Vault
 * reference and agent credential.
 */
import { afterAll, afterEach, describe, expect, mock, test, beforeAll } from "bun:test";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_CONNECTIONS_UNREADABLE, McpConnectionContext } from "@/lib/mcp/context";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import {
  openedPackageStandIn,
  FakePackageProvider,
  fakePackageCatalog,
  PACKAGE_STAND_IN,
  resetFakePackage,
} from "../../helpers/fake-package-provider";
import {
  countMethod,
  failNextCall,
  gateMethod,
  holdGate,
  pinMcpTestEnvironment,
  resetMcpTestState,
  writeSeedFile,
} from "../../helpers/mcp-fixtures";

beforeAll(async () => installServerCatalog(await fakePackageCatalog()));
afterAll(forgetServerCatalog);

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-context-acquisition-"));
const alice = { username: "alice", role: "admin" } as const;

afterEach(async () => {
  resetFakePackage();
  await resetMcpTestState();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A caller's wait that never ends, for an acquisition whose wait the test does not read. */
const noWait = (): OpenWait => ({ signal: new AbortController().signal });

function seedShop(): void {
  writeSeedFile(dir, [{ id: "shop", type: PACKAGE_STAND_IN.type, database: "shop" }]);
}

async function shopConnection(context: McpConnectionContext) {
  const connection = await context.resolve("seed:shop");
  if (connection === null || connection === MCP_CONNECTIONS_UNREADABLE)
    throw new Error("the seed connection seed:shop did not resolve");
  return connection;
}

test("the provider the factory built is the fake", async () => {
  expect(await openedPackageStandIn()).toBeInstanceOf(FakePackageProvider);
});

describe("acquire", () => {
  test("joins twelve concurrent first acquisitions of one connection and session into one open", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const gate = gateMethod(FakePackageProvider.prototype, "connect");
    try {
      const acquisitions = Array.from({ length: 12 }, () => context.metadataTarget(connection, noWait()));
      await gate.entered;
      await holdGate();
      expect(gate.calls).toBe(1);
      gate.release();
      await Promise.all(acquisitions);

      expect(gate.calls).toBe(1);
      expect(FakePackageProvider.opened).toHaveLength(1);
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test("an acquisition hands the factory the caller's wait", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const gate = gateMethod(FakePackageProvider.prototype, "connect");
    try {
      const leaving = new AbortController();
      const left = context.metadataTarget(connection, { signal: leaving.signal });
      const staying = context.metadataTarget(connection, noWait());
      await gate.entered;
      // The second caller joins the open after its own cache key is read, which can end after the first reached the
      // connect, so the gate is held until it has joined: the open then has a caller still waiting when one leaves.
      await holdGate();
      const reason = new Error("the caller stopped waiting");
      leaving.abort(reason);

      // The open releases the caller whose wait ended with its reason, while it goes on for the one still waiting.
      expect(await left.catch((error: unknown) => error)).toBe(reason);
      gate.release();
      await staying;
      expect(FakePackageProvider.opened.map((session) => session.isConnected())).toEqual([true]);
      expect(gate.calls).toBe(1);
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test("opens one session per kind, metadata and statements", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const connects = countMethod(FakePackageProvider.prototype, "connect");
    try {
      const [metadata, statements] = await Promise.all([
        context.metadataTarget(connection, noWait()),
        context.statementTarget(connection, noWait()),
      ]);

      expect(connects.calls).toBe(2);
      expect(metadata).not.toBe(statements);
    } finally {
      connects.restore();
    }
  });

  test("does not join two connections that share an id but not their credentials", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const other = { ...connection, password: randomUUID() };
    const connects = countMethod(FakePackageProvider.prototype, "connect");
    try {
      await Promise.all([context.metadataTarget(connection, noWait()), context.metadataTarget(other, noWait())]);

      expect(connects.calls).toBe(2);
    } finally {
      connects.restore();
    }
  });

  test("lets the next caller retry after a first acquisition that failed", async () => {
    seedShop();
    const context = new McpConnectionContext(alice);
    const connection = await shopConnection(context);
    const failing = failNextCall(FakePackageProvider.prototype, "connect", new Error("the first open failed"));
    try {
      await expect(context.metadataTarget(connection, noWait())).rejects.toThrow("the first open failed");
      await context.metadataTarget(connection, noWait());

      expect(FakePackageProvider.opened.at(-1)?.isConnected()).toBe(true);
      expect(failing.calls).toBe(2);
    } finally {
      failing.restore();
    }
  });
});
