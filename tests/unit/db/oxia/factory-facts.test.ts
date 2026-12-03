/**
 * Oxia's legacy provider as the factory builds it: Oxia's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its title, describe path, inputs and assertions kept, and the file-local
 * `makeConnection` and `assertReadOnlyHonoured` they read copied (the password is generated at run time), with the
 * agent credential forms' `connectStubbed` and `refusal`. The agent user refusal runs here as a one-row loop of the
 * shared loop, so its printed title is the shared one's. The rules over every engine stay in that file: the factory
 * building an unconnected provider and a read-only connection on the s3, kubernetes and neo4j titles, and an engine
 * that takes no user name refusing an agent user on the spark row. Oxia's provider connects nothing when it is built,
 * so this file mocks no driver package. Oxia's switch ports or retires each title here through its case table.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ExecutionProfileError } from "@/lib/db/errors";
import {
  acquireExecutionProfileProvider,
  clearProviderCache,
  createDatabaseProvider,
  getExecutionProfileCacheStats,
} from "@/lib/db/factory";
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
  test('creates provider for type "oxia"', async () => {
    // No user and no namespace: Oxia has no user name, and an empty namespace means default. The constructor
    // validates nothing and opens nothing, so the provider is built, and declares its language, its dialect and
    // its read-only enforcement, with no Oxia running (SB3-1.2).
    const conn = makeConnection("oxia", { port: 6648, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("oxia");
    expect(provider.getCapabilities().queryLanguage).toBe("json");
    expect(provider.getCapabilities().queryDialect).toBe("oxia");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
    expect(provider.isConnected()).toBe(false);
  });

  test("an oxia connection with readOnly: true is built, since its provider keeps the mode (DECISIONS O1)", async () => {
    const conn = { ...makeConnection("oxia", { port: 6648, user: undefined, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("oxia");
    expect(summarizeWriteReach(provider.getCapabilities().writeReach)).toBe("none");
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

    test.each(["oxia"])(
      "%s, which takes no user name, refuses an agent user by name rather than drop it, and connects nothing",
      async (type) => {
        const base = makeConnection(type, { id: `${type}-agent-pair`, user: undefined, database: undefined });
        const connect = await connectStubbed(base);
        try {
          const error = await refusal({ ...base, agentUser: "agent", agentPassword: crypto.randomUUID() });
          expect(error.reasonCode).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
          expect(error.message).toBe(
            `Connection "${type}-agent-pair" configures an agent user, and this engine takes no user name: clear the agent user`,
          );
          expect(connect).not.toHaveBeenCalled();
          expect(getExecutionProfileCacheStats().size).toBe(0);
        } finally {
          connect.mockRestore();
        }
      },
    );
  });
});
