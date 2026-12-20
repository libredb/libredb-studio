import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { MCP_CONNECTIONS_UNREADABLE, type McpCaller, McpConnectionContext } from "@/lib/mcp/context";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as storageFactory from "@/lib/storage/factory";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackages } from "../helpers/committed-package-catalog";
import { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../helpers/mcp-fixtures";

/**
 * Threat: an MCP token reaches a connection another user keeps in Studio's server storage and ticked Expose to MCP
 * clients (#3632). A token lists and opens the stored connections of its own user alone, whatever its role: the admin
 * role reaches no other user's row, and one stored id kept by two users names each user's own record.
 *
 * The store is a real SQLite store in a temporary directory, every row written through the factory's provider.
 */

pinMcpTestEnvironment();

const KEYS = [
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_ENCRYPTION_KEY",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "ALLOW_CUSTOM_CONNECTIONS",
  "SEED_CONFIG_PATH",
] as const;
const saved = new Map<string, string | undefined>();
let dir: string;

beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

beforeEach(() => {
  for (const key of KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  dir = mkdtempSync(join(tmpdir(), "libredb-own-connections-mcp-"));
  process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = join(dir, "store.db");
  process.env.JWT_SECRET = "own-connections-mcp-test-jwt-secret-32";
  forgetStorageLocation();
  resetStorageEncryptionKey();
  // One seed no MCP client is offered, so each listing is the caller's own connections alone.
  writeSeedFile(dir, [{ id: "warehouse", type: "postgres", host: "seed-db", roles: ["user", "admin"], mcp: null }]);
});

afterEach(async () => {
  await storageFactory.closeStorageProvider();
  await resetMcpTestState();
  for (const key of KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  forgetStorageLocation();
  resetStorageEncryptionKey();
  rmSync(dir, { recursive: true, force: true });
});

// A test value, never a credential anywhere: built by a call so no scanner reads it as one.
const secretText = (label: string) => `${label}-${"pw".repeat(2)}`;

const pg = (id: string, host: string): DatabaseConnection => ({
  id,
  name: id,
  type: "postgres",
  host,
  port: 5432,
  user: "app",
  password: secretText(host),
  createdAt: new Date(),
  mcp: true,
});

async function store(owner: string, records: DatabaseConnection[]): Promise<void> {
  const provider = await storageFactory.getStorageProvider();
  await provider!.setCollection(owner, "connections", records);
}

async function hosts(caller: McpCaller): Promise<(string | undefined)[]> {
  const visible = await new McpConnectionContext(caller).visibleConnections();
  if (visible === MCP_CONNECTIONS_UNREADABLE) throw new Error("the listing was unreadable");
  return visible.map((connection) => connection.host);
}

describe("an MCP token and another user's ticked connection", () => {
  test("another user's token, admin included, never lists or opens it", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);

    for (const role of ["user", "admin"] as const) {
      const bob = new McpConnectionContext({ username: "bob@example.com", role });
      expect(await bob.visibleConnections()).toEqual([]);
      expect(await bob.resolve("own:c1")).toBeNull();
    }
    expect(await hosts({ username: "ada@example.com", role: "user" })).toEqual(["ada-db"]);
  });

  test("the same stored id ticked by two users lists each user's own", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);
    await store("bob@example.com", [pg("c1", "bob-db")]);

    expect(await hosts({ username: "ada@example.com", role: "user" })).toEqual(["ada-db"]);
    expect(await hosts({ username: "bob@example.com", role: "admin" })).toEqual(["bob-db"]);
  });
});
