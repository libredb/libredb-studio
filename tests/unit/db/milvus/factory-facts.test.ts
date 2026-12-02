/**
 * Milvus's legacy provider as the factory builds it: Milvus's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its title, describe path, inputs and assertions kept, and the file-local
 * `makeConnection` and `assertReadOnlyHonoured` they read copied (the password is generated at run time). The rules
 * over every engine stay in that file: the execution context reaching the provider is held there by the other "the
 * execution context rides along to" titles, and the factory building an unconnected provider by the other "creates
 * provider for type" titles. Milvus's provider connects nothing when it is built, so this file mocks no driver
 * package. Milvus's switch removes tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ExecutionProfileError } from "@/lib/db/errors";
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
  test("the execution context rides along to milvus: an agent open that names no user is refused before any request", async () => {
    // Port 1 on loopback answers nothing, so an open that dialled would fail as unreachable, not as this refusal.
    const conn = makeConnection("milvus", { host: "127.0.0.1", port: 1, user: "", password: "" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const error = await profiled.connect().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    const operations = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: false });
    await expect(operations.connect()).rejects.not.toBeInstanceOf(ExecutionProfileError);
  });

  test('creates provider for type "milvus"', async () => {
    // The constructor validates nothing and opens nothing, as etcd's, so the provider is built, and declares its
    // language, its dialect and its read-only enforcement, with no Milvus running (vector-family spec 5.7).
    const conn = makeConnection("milvus", { port: 19530, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("milvus");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("milvus");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("guarded");
    expect(provider.isConnected()).toBe(false);
  });

  test("a milvus connection with readOnly: true is built, since its provider keeps the mode (vector-family E8)", async () => {
    const conn = { ...makeConnection("milvus", { port: 19530, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("milvus");
  });
});
