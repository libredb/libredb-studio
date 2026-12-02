/**
 * Weaviate's legacy provider as the factory builds it: Weaviate's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its title, describe path, inputs and assertions kept, and the file-local
 * `makeConnection`, `assertReadOnlyHonoured`, `connectStubbed` and `refusal` they read copied (the agent key is
 * generated at run time). The rules over every engine stay in that file: the token agent credential form there is held
 * on a crafted grant of its own PostgreSQL stand-in. Weaviate's provider connects nothing when it is built, so this file
 * mocks no driver package. Weaviate's switch removes tests/unit/db/weaviate/ whole and names each title here in its
 * case table.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ExecutionProfileError } from "@/lib/db/errors";
import { acquireExecutionProfileProvider, clearProviderCache, createDatabaseProvider } from "@/lib/db/factory";
import { assertReadOnlyHonoured as assertReadOnlyOf } from "@/lib/db/open-check";
import { legacyProviderEngine } from "@/lib/db/server-catalog";
import type { DatabaseProvider } from "@/lib/db/types";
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
  test("the execution context rides along to weaviate: a keyless agent open is refused before any request", async () => {
    // Port 1 on loopback answers nothing, so an open that dialled would fail as unreachable, not as this refusal.
    const conn = makeConnection("weaviate", { host: "127.0.0.1", port: 1, user: "", password: "" });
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

  test('creates provider for type "weaviate"', async () => {
    // No user and no database: Weaviate takes a bearer token alone and has no container level. The constructor
    // validates nothing and opens nothing, as Qdrant's, so the provider is built with no Weaviate running.
    const conn = makeConnection("weaviate", { port: 8080, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("weaviate");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("weaviate");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.getCapabilities().supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("a weaviate connection with readOnly: true is built, since its provider keeps the mode (#1566 spec 3.5)", async () => {
    const conn = {
      ...makeConnection("weaviate", { port: 8080, user: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("weaviate");
  });
});

describe("acquireExecutionProfileProvider", () => {
  describe("agent credential forms", () => {
    async function connectStubbed(conn: DatabaseConnection) {
      const prototype = Object.getPrototypeOf(await createDatabaseProvider(conn)) as DatabaseProvider;
      return spyOn(prototype, "connect").mockImplementation(async function (this: DatabaseProvider) {
        (this as unknown as { setConnected(value: boolean): void }).setConnected(true);
      });
    }

    async function refusal(conn: DatabaseConnection): Promise<ExecutionProfileError> {
      const error: unknown = await acquireExecutionProfileProvider(conn, "agent-operations").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExecutionProfileError);
      return error as ExecutionProfileError;
    }

    test.each(["weaviate"])("%s takes the agent's token alone and refuses an agent user", async (type) => {
      const base = makeConnection(type, { id: `${type}-agent`, user: undefined, port: 6333 });
      const agentKey = randomUUID();
      const connect = await connectStubbed(base);
      try {
        const agent = await acquireExecutionProfileProvider({ ...base, agentPassword: agentKey }, "agent-operations");
        expect(agent.config.password).toBe(agentKey);

        const error = await refusal({ ...base, id: `${type}-agent-user`, agentUser: "a", agentPassword: agentKey });
        expect(error.message).toContain("takes the agent's token alone");
        expect(connect).toHaveBeenCalledTimes(1);
      } finally {
        connect.mockRestore();
      }
    });
  });
});
