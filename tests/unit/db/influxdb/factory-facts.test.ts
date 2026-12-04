/**
 * InfluxDB's and InfluxDB 3's legacy providers as the factory builds them: describe "createDatabaseProvider" > "the
 * execution context rides along to influxdb3: queryReadOnly answers only under the agent profile", "the execution
 * context rides along to influxdb: queryReadOnly answers only under the agent profile", 'creates provider for type
 * "influxdb"', "an influxdb connection with readOnly: true is built, since its provider keeps the mode (InfluxDB spec
 * I8)", 'creates provider for type "influxdb3"' and "an influxdb3 connection with readOnly: true is built, since its
 * provider keeps the mode (InfluxDB spec I8)", moved out of the shared test tests/isolated/factory.test.ts with their
 * titles, describe path, inputs, assertions and comments kept, and the file-local `makeConnection`,
 * `assertReadOnlyHonoured` and `AGENT_BUDGET` they read copied as Kubernetes' copy
 * (tests/unit/db/kubernetes/factory-facts.test.ts) writes them. The tokens and the default password are generated at
 * run time and asserted on nowhere. The rules over every engine, the factory building an unconnected provider, a
 * read-only connection and the execution context reaching the provider, stay in that file on the other engines'
 * titles (the firestore and neo4j build and read-only titles among them). Neither InfluxDB provider opens a driver
 * package when it is built, so this file mocks none. The pair's switch ports or removes tests/unit/db/influxdb/ and
 * names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearProviderCache, createDatabaseProvider } from "@/lib/db/factory";
import { assertReadOnlyHonoured as assertReadOnlyOf } from "@/lib/db/open-check";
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
  test("the execution context rides along to influxdb3: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("influxdb3", {
      port: 18181,
      user: undefined,
      password: randomUUID(),
      database: "home",
    });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session in place of a connect, whose client answers one row, so only the context tells the two apart.
    const sent: string[] = [];
    const client = {
      send: async (request: { values: { q: string } }) => {
        sent.push(request.values.q);
        return { status: 200, contentType: "application/jsonl", text: '{"x":1}\n' };
      },
      close: () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, {
        session: {
          client,
          options: { surfaceTimeoutMs: 1_000, callTimeoutMs: 1_000, endpoint: {}, secretForms: [] },
          version: { generation: "v3", reported: "3.12.0", build: "Core" },
          database: "home",
        },
        ensureConnected: () => undefined,
      });
    }
    await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent).toEqual(["SELECT 1"]);
  });

  test("the execution context rides along to influxdb: queryReadOnly answers only under the agent profile", async () => {
    const conn = makeConnection("influxdb", { port: 18086, user: "", password: randomUUID(), database: "home" });
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // A session in place of a connect, whose client answers a 2.x read-only token's proof and then one row, so only
    // the context tells the two apart.
    const sent: string[] = [];
    const listing =
      '{"results":[{"statement_id":0,"series":[{"name":"databases","columns":["name"],"values":[["home"]]}]}]}';
    const client = {
      send: async (request: { values: { q: string } }) => {
        sent.push(request.values.q);
        if (request.values.q === "SHOW DATABASES") return { status: 200, contentType: null, text: listing };
        if (request.values.q.startsWith("DELETE")) {
          return {
            status: 200,
            contentType: null,
            text: '{"results":[{"statement_id":0,"error":"insufficient permissions"}]}',
          };
        }
        return {
          status: 200,
          contentType: null,
          text: '{"results":[{"statement_id":0,"series":[{"name":"m","columns":["x"],"values":[[1]]}]}]}',
        };
      },
      close: () => undefined,
    };
    for (const provider of [profiled, editor]) {
      Object.assign(provider, {
        session: {
          client,
          options: {
            surfaceTimeoutMs: 1_000,
            callTimeoutMs: 1_000,
            endpoint: {},
            secretForms: [],
            headers: {},
            database: "home",
          },
          version: { generation: "v2", reported: "2.9.1", build: null },
          visible: ["home"],
          visibleCut: false,
        },
        ensureConnected: () => undefined,
      });
    }
    await expect(editor.queryReadOnly("SELECT x FROM m", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(sent).toEqual([]);
    await expect(profiled.queryReadOnly("SELECT x FROM m", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
    expect(sent.at(-1)).toBe("SELECT x FROM m");
  });

  test('creates provider for type "influxdb"', async () => {
    // No `database`: an empty one lists every database the credential reads, resolved in connect(). The
    // constructor validates nothing and opens nothing, so the provider is built, and declares its language with no
    // dialect, its read-only enforcement and no maintenance, with no server running.
    const conn = makeConnection("influxdb", { port: 8086, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("influxdb");
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("influxql");
    expect(capabilities.queryDialect).toBeUndefined();
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("none");
    expect(capabilities.supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("an influxdb connection with readOnly: true is built, since its provider keeps the mode (InfluxDB spec I8)", async () => {
    const conn = { ...makeConnection("influxdb", { port: 8086, database: undefined }), readOnly: true };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("influxdb");
  });

  test('creates provider for type "influxdb3"', async () => {
    // No user: InfluxDB 3 has none, and the token rides in `password`. The constructor validates nothing and opens
    // nothing, so the provider is built, and declares SQL, its read-only enforcement and no maintenance, with no
    // server running.
    const conn = makeConnection("influxdb3", { port: 8181, user: undefined, database: undefined });
    const provider = await createDatabaseProvider(conn);
    expect(provider.type).toBe("influxdb3");
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("sql");
    expect(capabilities.queryDialect).toBeUndefined();
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("none");
    expect(capabilities.supportsMaintenance).toBe(false);
    expect(provider.isConnected()).toBe(false);
  });

  test("an influxdb3 connection with readOnly: true is built, since its provider keeps the mode (InfluxDB spec I8)", async () => {
    const conn = {
      ...makeConnection("influxdb3", { port: 8181, user: undefined, database: undefined }),
      readOnly: true,
    };
    expect(() => assertReadOnlyHonoured(conn)).not.toThrow();
    expect((await createDatabaseProvider(conn)).type).toBe("influxdb3");
  });
});
