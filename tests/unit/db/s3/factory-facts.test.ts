/**
 * S3's legacy provider as the factory builds it: describe "createDatabaseProvider" > "creates provider for type \"s3\""
 * and "an s3 connection with readOnly: true is built, since its provider keeps the mode", moved out of the shared test
 * tests/isolated/factory.test.ts with their titles, describe path, inputs, assertions and comment kept, and the
 * file-local `makeConnection` and `assertReadOnlyHonoured` they read copied (the password is generated at run time).
 * The rules over every engine, the factory building an unconnected provider and a read-only connection, stay in that
 * file on the other engines' titles. S3's provider connects nothing when it is built, so this file mocks no driver
 * package. S3's switch ports or removes tests/unit/db/s3/ and names each title here in its case table.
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
  test('creates provider for type "s3"', async () => {
    // A blank key pair is an unsigned connection, and an empty Bucket pins nothing. The constructor validates nothing
    // and opens nothing, so the provider is built, and declares its language, its dialect and its read-only
    // enforcement, with no S3 server running.
    const conn = makeConnection("s3", { port: 9000, user: undefined, password: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("s3");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("s3");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("an s3 connection with readOnly: true is built, since its provider keeps the mode", async () => {
    const conn = {
      ...makeConnection("s3", { port: 9000, user: undefined, password: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("s3");
  });
});
