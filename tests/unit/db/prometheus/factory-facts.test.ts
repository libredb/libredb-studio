/**
 * Prometheus's legacy provider as the factory builds it: describe "createDatabaseProvider" > "creates provider for type
 * \"prometheus\"", moved out of the shared test tests/isolated/factory.test.ts with its title, describe path, inputs,
 * assertions and comment kept, and the file-local `makeConnection` it reads copied (the password is generated at run
 * time). The rule over every engine, that the factory builds an unconnected provider that declares its language, stays
 * in that file on the cassandra, influxdb, neo4j and s3 titles. Prometheus's provider connects nothing when it is built,
 * so this file mocks no driver package. Prometheus's switch ports or removes tests/unit/db/prometheus/ and names each
 * title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearProviderCache, createDatabaseProvider } from "@/lib/db/factory";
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

afterEach(async () => {
  await clearProviderCache();
});

describe("createDatabaseProvider", () => {
  test('creates provider for type "prometheus"', async () => {
    // No `database`: the server holds one TSDB and every API read is addressed to it, so the
    // helper's default database is cleared. Building the provider reads nothing from the network,
    // so it is built, and declares its language, with no server running.
    const conn = makeConnection("prometheus", { port: 9090, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("prometheus");
    expect(provider.getCapabilities().queryLanguage).toBe("promql");
  });
});
