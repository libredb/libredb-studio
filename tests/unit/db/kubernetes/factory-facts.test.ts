/**
 * Kubernetes' legacy provider as the factory builds it: describe "createDatabaseProvider" > "a kubernetes connection is
 * built unconnected, with the kubectl dialect, and keeps readOnly" and "the execution context rides along to
 * kubernetes: queryReadOnly answers only under the agent profile", moved out of the shared test
 * tests/isolated/factory.test.ts with their titles, describe path, inputs, assertions and comments kept, and the
 * file-local `makeConnection`, `assertReadOnlyHonoured` and `AGENT_BUDGET` they read copied (the password is generated
 * at run time). The rules over every engine, the factory building an unconnected provider, a read-only connection and
 * the execution context reaching the provider, stay in that file on the other engines' titles. Kubernetes' provider
 * connects nothing when it is built, so this file mocks no driver package. Kubernetes' switch ports or removes
 * tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearProviderCache, createDatabaseProvider } from "@/lib/db/factory";
import { assertReadOnlyHonoured as assertReadOnlyOf } from "@/lib/db/open-check";
import { MACHINE_PROFILE_SENTENCE } from "@/lib/db/providers/platform/kubernetes/machine-read";
import { legacyProviderEngine } from "@/lib/db/server-catalog";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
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

/** Enforcement caps for the agent-profile assertions below. */
const AGENT_BUDGET: ReadOnlyStatementBudget = {
  statementTimeoutMs: 5_000,
  maxResultRows: 100,
  maxResultBytes: 64 * 1024,
};

afterEach(async () => {
  await clearProviderCache();
});

describe("createDatabaseProvider", () => {
  test("a kubernetes connection is built unconnected, with the kubectl dialect, and keeps readOnly", async () => {
    const conn = {
      ...makeConnection("kubernetes", { port: 6443, database: undefined, user: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("kubernetes");
    expect(provider.getCapabilities().queryDialect).toBe("kubectl");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("the execution context rides along to kubernetes: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("kubernetes", { port: 6443, database: undefined, user: undefined });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Unconnected, both refuse at the session before the profile is consulted.
    await expect(profiled.queryReadOnly("get pods", AGENT_BUDGET)).rejects.toThrow("Provider is not connected");
    // With a session in place, and a statement the console refuses before sending anything, only the provider built
    // without the context stops at the profile.
    const lifetime = new AbortController();
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { requireSession: () => ({ surface: {}, explainCache: null, lifetime }) });
    }
    const write = "delete pod web-1";
    await expect(editor.queryReadOnly(write, AGENT_BUDGET)).rejects.toThrow(MACHINE_PROFILE_SENTENCE);
    const refusal = await profiled.queryReadOnly(write, AGENT_BUDGET).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).message).toContain("it is not read-only");
    expect((refusal as Error).message).not.toContain(MACHINE_PROFILE_SENTENCE);
    lifetime.abort();
  });
});
