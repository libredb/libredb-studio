/**
 * etcd's legacy provider as the factory builds it: etcd's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its title, describe path, inputs and assertions kept, and the file-local
 * `makeConnection` and `assertReadOnlyHonoured` they read copied (the password is generated at run time). The rules
 * over every engine stay in that file: the factory building an unconnected provider and a read-only connection on the
 * firestore, influxdb, influxdb3, neo4j and s3 titles, and a string readOnly refused before anything is built under its
 * describe "assertReadOnlyHonoured". etcd's provider connects nothing when it is built, so this file mocks no driver
 * package. etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearProviderCache, createDatabaseProvider } from "@/lib/db/factory";
import { assertReadOnlyHonoured as assertReadOnlyOf } from "@/lib/db/open-check";
import { legacyProviderEngine } from "@/lib/db/server-catalog";
import { summarizeWriteReach } from "@/lib/db/write-reach";
import type { DatabaseConnection } from "@/lib/types";

function makeConnection(type: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `test-${type}`,
    name: `Test ${type}`,
    type,
    host: "localhost",
    port: 5432,
    database: "testdb",
    user: "test",
    password: randomUUID(),
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

/** `assertReadOnlyHonoured` of `connection`, read with its engine's record as the factory's entry points read it. */
function assertReadOnlyHonoured(connection: DatabaseConnection): void {
  assertReadOnlyOf(legacyProviderEngine(connection.type), connection);
}

afterEach(async () => {
  await clearProviderCache();
});

describe("createDatabaseProvider", () => {
  test('creates provider for type "etcd"', async () => {
    // No `database`: one connection is one cluster. The constructor validates nothing and opens nothing, the
    // connection's rules running in connect() before any client exists (#1089 3.1), so the provider is built,
    // and declares its language, its dialect and its read-only enforcement, with no etcd running.
    const conn = makeConnection("etcd", { port: 2379, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("etcd");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("etcd");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("guarded");
    expect(provider.isConnected()).toBe(false);
  });

  test("an etcd connection with readOnly: true is built, since its provider keeps the mode (#1089 E6)", async () => {
    const conn = { ...makeConnection("etcd", { port: 2379, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("etcd");
  });

  test('an etcd connection with readOnly: "true" is refused before anything is built (#1089 E6)', async () => {
    const conn = {
      ...makeConnection("etcd", { port: 2379, database: undefined }),
      readOnly: "true" as unknown as boolean,
    };
    expect(() => assertReadOnlyHonoured(conn)).toThrow("readOnly must be true or false.");
    await expect(createDatabaseProvider(conn)).rejects.toThrow("readOnly must be true or false.");
  });
});
