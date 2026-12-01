/**
 * ClickHouse's legacy provider as the factory builds it: ClickHouse's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its title, describe path, inputs and assertions kept, and the file-local
 * `makeConnection` and `AGENT_BUDGET` they read copied. The rules over every engine stay in that file. ClickHouse's
 * provider connects nothing when it is built, so this file mocks no driver package. ClickHouse's switch removes
 * tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";

/** Enforcement caps for the agent-profile assertions below. */
const AGENT_BUDGET: ReadOnlyStatementBudget = {
  statementTimeoutMs: 5_000,
  maxResultRows: 100,
  maxResultBytes: 64 * 1024,
};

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

describe("createDatabaseProvider", () => {
  test('creates provider for type "clickhouse"', async () => {
    const conn = makeConnection("clickhouse", { port: 8123, database: "demo" });
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("clickhouse");
  });

  test("the execution context rides along to clickhouse: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("clickhouse", { port: 8123, database: "demo" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A transport in place of a connection, answering one row, so only the context tells the two apart.
    const sent: string[] = [];
    const transport = {
      kind: "http",
      query: async (sql: string) => {
        sent.push(sql);
        return {
          rows: [{ x: 1 }],
          fieldNames: ["x"],
          columnTypes: null,
          executionTimeMs: 1,
          mutationCount: 0,
          rawText: null,
        };
      },
      close: async () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, { transport, connected: true });
      Object.assign(provider, { ensureConnected: () => undefined });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });
});
