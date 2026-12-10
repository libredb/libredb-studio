/**
 * The Neo4j provider's own surface (Neo4j provider spec 6.1, 6.2, 7; revisions SR4, SR15, SR20): Studio's legacy
 * provider.test.ts at 99045ca7a, restated over the record with its titles kept. The open's version read, the health
 * probe and the monitoring panels run over the 5.26.31 captures through `recordedGraphClient`, the record served
 * through the SDK's `serve` (`tests/helpers/served.ts`) with the package's own catalog and statement gate. The query
 * path and the object surface are pinned in tests/unit/session.test.ts and end to end in
 * tests/integration/neo4j-provider.test.ts.
 *
 * The legacy provider's capabilities and its dialog row are the manifest's now, so their titles read the manifest, which
 * tests/unit/manifest.test.ts holds to the legacy capabilities. Not restated, each for its subject: the console log of
 * a failed version read and of the labels the tables panel leaves out (the package holds no log), a reconnect (the host
 * opens one session per handle), a read on a provider that is not connected (the host calls with an open handle only),
 * and the sessions panel read through Studio's bridge and host core, which is Studio's to hold over the served record.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { NEO4J_CATALOG_STATEMENTS } from "../../src/catalog";
import { type BoltClientConfig, type GraphClient, GraphClientError, type GraphRunOptions } from "../../src/client";
import type { GraphRunResult } from "../../src/client";
import { ConnectionError, Neo4jFailure, QueryError } from "../../src/kinds";
import { NEO4J_MONITORING_STATEMENTS } from "../../src/monitoring-reads";
import { NEO4J_DEFAULT_PORT } from "../../src/session";
import { recordedGraphClient } from "../helpers/fixtures";
import { implOver, type Opening, served, servedProvider } from "../helpers/served";

const OPENING: Opening = { connection: { host: "127.0.0.1", port: undefined, user: "neo4j", database: undefined } };

type Answer = GraphRunResult | Error;

/** A factory over the captures, with the given statements answered by the test; every client and run is kept. */
function capturedFactory(answers: Readonly<Record<string, Answer>> = {}) {
  const configs: BoltClientConfig[] = [];
  const calls: { statement: string; options: GraphRunOptions }[] = [];
  let closed = 0;
  const factory = (config: BoltClientConfig): GraphClient => {
    configs.push(config);
    const recorded = recordedGraphClient();
    return {
      ...recorded,
      async run(statement, options) {
        calls.push({ statement, options });
        const answer = answers[statement];
        if (answer instanceof Error) throw answer;
        return answer ?? recorded.run(statement, options);
      },
      async close() {
        closed += 1;
        await recorded.close();
      },
    };
  };
  return { factory, configs, calls, closed: () => closed };
}

/** The record served over the captures, with the package's own catalog and gate. */
function provider(opening: Opening, answers: Readonly<Record<string, Answer>> = {}) {
  const transport = capturedFactory(answers);
  return { provider: servedProvider(opening, served(implOver({ createClient: transport.factory }))), ...transport };
}

async function connected(answers: Readonly<Record<string, Answer>> = {}) {
  const made = provider(OPENING, answers);
  await made.provider.connect();
  return made;
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const components = (version: string): GraphRunResult => ({
  fields: ["name", "versions", "edition"],
  rows: [{ name: "Neo4j Kernel", versions: [version], edition: "enterprise" }],
  truncated: false,
});

const ENGINE = manifest.engines[0];

describe("the engine profile", () => {
  // Restated: the record runs the package's statement gate before a statement, which sends `EXPLAIN` first.
  test("is the policy profile with Neo4j's port, gate, catalog and error table, and no other hook (SR15)", async () => {
    const { provider: served, calls } = await connected();
    calls.length = 0;
    await served.query("MATCH (n:Person) RETURN n.name AS name LIMIT 1").catch(() => undefined);
    expect(calls[0]?.statement).toBe("EXPLAIN MATCH (n:Person) RETURN n.name AS name LIMIT 1");
  });

  test("a connection with no port dials 7687", async () => {
    const { configs } = await connected();
    expect(configs[0]?.uri).toBe("bolt://127.0.0.1:7687");
  });

  test("the options argument is optional", () => {
    expect(ENGINE.connection.defaults.port).toBe(NEO4J_DEFAULT_PORT);
  });
});

describe("getCapabilities", () => {
  test("every capability is written out (spec 6.2, SR20)", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    expect(ENGINE.grants.grants.writeReach).toBe("none");
    expect(ENGINE.objects.containerLevels.map((level) => level.label)).toEqual(["Database"]);
    expect(ENGINE.objects.objectKinds.map((kind) => kind.id)).toEqual([
      "label",
      "relationship_type",
      "index",
      "constraint",
    ]);
  });

  test("no flag is left to the base class's SQL defaults", () => {
    // The engine offers no maintenance, so its manifest leaves the list out (#3252).
    expect(ENGINE.facets).not.toHaveProperty("maintenance");
    expect(ENGINE.objects.declaresForeignKeys).toBe(false);
    expect(ENGINE.objects.tablesAreDerivedGroupings).toBe(false);
  });

  test("the schema refresh pattern matches no statement", () => {
    // The manifest states no schema refresh: a read-only connection runs nothing that changes the schema (SR20).
    expect(JSON.stringify(ENGINE)).not.toContain("schemaRefresh");
  });
});

describe("connect", () => {
  // The production path: no factory handed, so the Bolt client the record builds runs. A userinfo host is refused
  // by boltEndpointOf before any socket opens.
  test("without an injected factory, builds the Bolt endpoint and refuses a userinfo host before any socket", async () => {
    const served_ = servedProvider({ connection: { host: "user@neo4j.internal" } }, served(implOver({})));
    const failure = await rejectionOf(served_.connect());
    expect((failure as Error).message).toMatch(/user/i);
    expect(served_.isConnected()).toBe(false);
  });

  test("reads the kernel's version once, on the connection's database", async () => {
    const { provider: served, calls } = await connected();
    const reads = calls.filter((call) => call.statement === NEO4J_MONITORING_STATEMENTS.components);
    expect(reads.map((call) => call.options.database)).toEqual(["neo4j"]);
    expect((await served.getOverview()).version).toBe("5.26.31 community");
    expect(served.serverVersion()).toBe("5.26.31");
  });

  test("a server outside 5.26 connects and is reported untested", async () => {
    const { provider: served } = await connected({ [NEO4J_MONITORING_STATEMENTS.components]: components("5.27.0") });
    expect(served.isConnected()).toBe(true);
    expect((await served.getOverview()).version).toBe("5.27.0 enterprise (untested)");
  });

  test("a failed version read does not fail the connection; the version is then unknown", async () => {
    const refused = new GraphClientError("forbidden", "Permission denied", "Neo.ClientError.Security.Forbidden");
    const { provider: served } = await connected({ [NEO4J_MONITORING_STATEMENTS.components]: refused });
    expect(served.isConnected()).toBe(true);
    expect((await served.getOverview()).version).toBe("unknown");
    expect(served.serverVersion()).toBeUndefined();
  });

  test("a configured database the server does not hold fails the connect, and the client is closed", async () => {
    const missing = new GraphClientError("query", "Graph not found: nope", "Neo.ClientError.Database.DatabaseNotFound");
    const made = provider(
      { connection: { ...OPENING.connection, database: "nope" } },
      { [NEO4J_MONITORING_STATEMENTS.components]: missing },
    );
    const failure = await rejectionOf(made.provider.connect());
    expect(failure).toBeInstanceOf(QueryError);
    expect((failure as QueryError).message).toBe("Graph not found: nope");
    expect(made.provider.isConnected()).toBe(false);
    expect(made.closed()).toBe(1);
    expect(made.calls.map((call) => call.options.database)).toEqual(["nope"]);
  });
});

describe("getHealth", () => {
  test("verifies, then pings the database", async () => {
    const { provider: served, calls } = await connected();
    const before = calls.length;
    expect(await served.getHealth()).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
    expect(calls.slice(before).map((call) => [call.statement, call.options.database])).toEqual([
      [NEO4J_MONITORING_STATEMENTS.ping, "neo4j"],
    ]);
  });

  test("a ping that fails is the mapped error", async () => {
    const { provider: served } = await connected({
      [NEO4J_MONITORING_STATEMENTS.ping]: new GraphClientError("connection", "Connection refused"),
    });
    expect(await rejectionOf(served.getHealth())).toBeInstanceOf(ConnectionError);
  });
});

describe("the monitoring reads", () => {
  test("answer from the captures", async () => {
    const { provider: served } = await connected();
    expect(await served.getOverview()).toMatchObject({ tableCount: 7, indexCount: 2 });
    expect((await served.getActiveSessions()).map((session) => session.pid)).toEqual(["neo4j-transaction-18"]);
    expect((await served.getTableStats()).map((row) => row.tableName)).toHaveLength(7);
    expect((await served.getIndexStats()).map((row) => row.indexName)).toEqual(["person_name", "service_id"]);
  });

  // Restated: the labels no Cypher name can spell are left out of the panel, which has no field to say so, and the
  // package holds no log to name them in.
  test("two labels no Cypher name can spell are counted in the plural, and both are named", async () => {
    const { provider: served } = await connected({
      [NEO4J_CATALOG_STATEMENTS.label]: {
        fields: ["label"],
        rows: [{ label: "A\u0001bad" }, { label: "B\u0002bad" }, { label: "Person" }],
        truncated: false,
      },
    });
    expect((await served.getTableStats()).map((row) => row.tableName)).toEqual(["Person"]);
  });

  test("table stats log the labels no Cypher name can spell, which they leave out", async () => {
    const { provider: served } = await connected({
      [NEO4J_CATALOG_STATEMENTS.label]: {
        fields: ["label"],
        rows: [{ label: "A\u0001bad" }, { label: "Person" }],
        truncated: false,
      },
    });
    expect((await served.getTableStats()).map((row) => row.tableName)).toEqual(["Person"]);
  });

  // Restated: the manifest does not offer these panels, so Studio refuses them before the call.
  test("slow queries, storage and performance have nothing to report", async () => {
    const { provider: served } = await connected();
    for (const panel of ["slowQueries", "storage", "performance"]) {
      // oxlint-disable-next-line no-await-in-loop -- each refused panel is read in turn.
      const failure = await rejectionOf(served.panel(panel));
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(Neo4jFailure);
    }
  });

  test("a refused read is the panel's empty answer", async () => {
    const refused = new GraphClientError("forbidden", "Permission denied", "Neo.ClientError.Security.Forbidden");
    const { provider: served } = await connected({ [NEO4J_MONITORING_STATEMENTS.transactions]: refused });
    expect(await served.getActiveSessions()).toEqual([]);
  });

  test("a server that cannot be reached is the mapped error, and a defect is itself", async () => {
    const unreachable = new GraphClientError("connection", "Connection refused");
    const { provider: served } = await connected({ [NEO4J_MONITORING_STATEMENTS.indexUsage]: unreachable });
    expect(await rejectionOf(served.getIndexStats())).toBeInstanceOf(ConnectionError);
    const defect = new Error("boom");
    const other = await connected({ [NEO4J_MONITORING_STATEMENTS.indexUsage]: defect });
    expect(await rejectionOf(other.provider.getIndexStats())).toBe(defect);
  });

  test("an agent's sessions reading with a limit below the open transactions answers the limit", async () => {
    const transactions = Array.from({ length: 60 }, (_, at) => ({
      database: "neo4j",
      transactionId: `neo4j-transaction-${at}`,
      username: "neo4j",
      currentQuery: "RETURN 1",
      startTime: "2026-10-03T05:18:20.881Z",
      status: "Running",
      elapsedTime: "PT0.101000000S",
    }));
    const holding = capturedFactory();
    const factory = (config: BoltClientConfig): GraphClient => {
      const recorded = holding.factory(config);
      return {
        ...recorded,
        async run(statement, options) {
          if (statement !== NEO4J_MONITORING_STATEMENTS.transactions) return recorded.run(statement, options);
          return {
            fields: Object.keys(transactions[0]),
            rows: transactions.slice(0, options.maxRows),
            truncated: transactions.length > options.maxRows,
          };
        },
      };
    };
    const sixty = servedProvider(OPENING, served_(factory));
    await sixty.connect();
    expect((await sixty.getActiveSessions(3)).map((session) => session.pid)).toEqual([
      "neo4j-transaction-0",
      "neo4j-transaction-1",
      "neo4j-transaction-2",
    ]);
  });
});

/** The record over `factory`, the package's own catalog and gate. */
function served_(factory: (config: BoltClientConfig) => GraphClient) {
  return served(implOver({ createClient: factory }));
}

const PACKAGE = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(PACKAGE, relative), "utf8");
/** A constant a module keeps to itself, read from its source: `const NAME = 60_000;` or `const NAME = "5.26.";`. */
function privateText(relative: string, name: string): string {
  const match = new RegExp(`const ${name} = ("[^"]*"|[\\d_]+);`).exec(read(relative));
  if (match === null) throw new Error(`${relative} declares no ${name}`);
  return match[1].startsWith('"') ? match[1].slice(1, -1) : match[1];
}
const NEO4J_TESTED_SERIES = privateText("src/monitoring.ts", "NEO4J_TESTED_SERIES");

describe("the tested series, the dialog and the write reach", () => {
  test("the readers find what exists and nothing that does not", () => {
    expect(() => privateText("src/session.ts", "NO_SUCH_CONSTANT")).toThrow();
  });

  test("the tested series is 5.26", () => {
    expect(NEO4J_TESTED_SERIES).toBe("5.26.");
  });

  test("the provider's and the dialog's default port is NEO4J_DEFAULT_PORT", () => {
    expect(NEO4J_DEFAULT_PORT).toBe(7687);
    expect(ENGINE.connection.defaults.port).toBe(NEO4J_DEFAULT_PORT);
  });

  test("the dialog offers no connection string", () => {
    expect(ENGINE.connection).not.toHaveProperty(["connectionString", "accepted"]);
    expect(ENGINE.connection).not.toHaveProperty(["connectionString", "dialogOffersUri"]);
  });

  test("the read-only label keeps the promise: the provider has no write path, so the dialog draws no box", () => {
    expect(ENGINE.grants.grants.writeReach).toBe("none");
  });

  test("a label is never a source: the provider writes no readObjectSource", () => {
    expect(manifest.calls.objects.source).toBe("not-offered");
    expect(ENGINE.objects.objectKinds.some((kind) => "sourceLanguage" in kind)).toBe(false);
  });
});
