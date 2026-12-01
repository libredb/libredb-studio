/**
 * ClickHouse's provider calls over a scripted server: the open under the three policies, the close, the seven
 * monitoring panels and health, maintenance and the cancel of a running statement.
 *
 * Ported by title from Studio's tests/integration/db/clickhouse-provider.test.ts at the parent of the move (4ea90e7c0),
 * which drove the legacy provider through a replaced `fetch`. Here the package's calls run over a transport that
 * answers each statement with the same captured payload, read by the package's own response reader
 * (tests/helpers/scripted-server.ts), so only the request that carries a statement over HTTP is not exercised.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import {
  AGENT_PROOF_TIMEOUT_MS,
  CLICKHOUSE_NO_EGRESS_SERVICE,
  type ClickHouseSession,
  cancel,
  closeSession,
  health,
  maintenanceRun,
  openSession,
  panel,
  source,
  tree,
} from "../../src/provider";
import { quoteIdentifier } from "../../src/maintenance";
import { ClickHouseTransportError } from "../../src/transport";
import {
  callContext,
  DATABASE,
  DB_HOST,
  DENIED,
  exceptionReply,
  jsonReply,
  openContext,
  type Reply,
  type ScriptedServer,
  scriptedServer,
  writeReply,
} from "../helpers/scripted-server";

// ============================================================================
// Monitoring payloads (captured from ClickHouse 26.7.1.1315)
// ============================================================================

const IDENTITY_ROW = { version: "26.7.1.1315", uptimeSeconds: "1898" };
const CONNECTION_ROW = { connections: "1", maxConnections: "4096" };
const DATABASE_SIZE_ROW = { databaseSizeBytes: "3959" };
const TABLE_COUNT_ROW = { tableCount: "3" };
const INDEX_COUNT_ROW = { indexCount: "1" };

const EVENT_ROW = { cacheHits: "4", cacheMisses: "7", queryCount: "145", uptimeSeconds: "1898" };
// system.asynchronous_metrics is Float64, so these arrive unquoted - the readers have to accept both encodings.
const MEMORY_ROW = { memoryBytes: 1026949120, memoryTotalBytes: 67118129152 };

const SLOW_QUERY_ROWS = [
  {
    queryId: "7283842689206104996",
    query: "SELECT count() FROM orders WHERE status = 'paid'",
    calls: "3",
    totalMs: "1179",
    avgMs: 393,
    minMs: "281",
    maxMs: "505",
    resultRows: "3",
  },
];

const SESSION_ROWS = [
  {
    queryId: "1b39563e-105b-42dd-9a49-7fb7e0618f94",
    user: "libredb",
    database: DATABASE,
    clientAddr: "::ffff:172.17.0.1",
    elapsedSeconds: 12.5,
    query: "SELECT * FROM orders",
  },
  {
    queryId: "8a45dcda-0000-0000-0000-000000000000",
    user: "libredb",
    database: DATABASE,
    clientAddr: "::ffff:172.17.0.1",
    elapsedSeconds: 0.000923,
    query: "SELECT 1",
  },
];

const TABLE_STAT_ROWS = [
  { database: DATABASE, table: "orders", rowCount: "5", dataBytes: "621", indexBytes: "228", totalBytes: "2613" },
  { database: DATABASE, table: "users", rowCount: "3", dataBytes: "597", indexBytes: "132", totalBytes: "1346" },
];

const INDEX_STAT_ROWS = [
  {
    database: DATABASE,
    table: "orders",
    indexName: "idx_status",
    indexType: "set",
    expr: "status",
    indexSizeBytes: "219",
  },
  // A skipping index is declared over an EXPRESSION, and the expression may carry commas of its own - which is why it
  // is reported as one entry.
  {
    database: DATABASE,
    table: "orders",
    indexName: "idx_bucket",
    indexType: "minmax",
    expr: "cityHash64(user_id, status)",
    indexSizeBytes: "96",
  },
];

const DISK_ROWS = [
  { name: "default", path: "/var/lib/clickhouse/", totalBytes: "294147883008", freeBytes: "198620180480" },
];

const PART_SUMMARY_ROW = { partCount: "2", rowCount: "5", totalBytes: "2613" };

/** Route a statement onto the fixtures above, keyed on the column aliases the package itself chose. */
function defaultReply(sql: string): Reply {
  if (sql === "SELECT 1") return jsonReply([{ "1": 1 }]);
  if (sql.includes("version()")) return jsonReply([IDENTITY_ROW]);
  if (sql.includes("system.metrics")) return jsonReply([CONNECTION_ROW]);
  if (sql.includes("system.events")) return jsonReply([EVENT_ROW]);
  if (sql.includes("system.asynchronous_metrics")) return jsonReply([MEMORY_ROW]);
  if (sql.includes("system.query_log")) return jsonReply(SLOW_QUERY_ROWS);
  if (sql.includes("system.processes")) return jsonReply(SESSION_ROWS);
  if (sql.includes("system.disks")) return jsonReply(DISK_ROWS);
  if (sql.includes("system.tables")) return jsonReply([TABLE_COUNT_ROW]);
  if (sql.includes("system.data_skipping_indices")) {
    return sql.includes("indexCount") ? jsonReply([INDEX_COUNT_ROW]) : jsonReply(INDEX_STAT_ROWS);
  }
  if (sql.includes("system.parts")) {
    if (sql.includes("partCount")) return jsonReply([PART_SUMMARY_ROW]);
    return sql.includes("databaseSizeBytes") ? jsonReply([DATABASE_SIZE_ROW]) : jsonReply(TABLE_STAT_ROWS);
  }
  // OPTIMIZE and KILL QUERY both answer 200 with no body (measured).
  return writeReply("0");
}

/** The record and the words of a thrown provider error, or a failed expectation when it is not one. */
function recordOf(error: unknown): ProviderErrorRecord {
  const record = (error as { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord })[PROVIDER_ERROR_KEY];
  if (record === undefined) throw new Error(`expected a provider error, got ${String(error)}`);
  return record;
}

async function rejection(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

async function connect(
  server: ScriptedServer = scriptedServer(defaultReply),
  context = openContext(),
): Promise<{ server: ScriptedServer; session: ClickHouseSession }> {
  const answer = await openSession(server.openTransport, context);
  return { server, session: answer.handle };
}

// ============================================================================
// Lifecycle
// ============================================================================

describe("ClickHouse lifecycle", () => {
  test("connect proves the server, the credentials and the database with SELECT 1", async () => {
    const server = scriptedServer(defaultReply);
    const context = openContext();

    const answer = await openSession(server.openTransport, context);

    expect(server.statements()).toEqual(["SELECT 1"]);
    expect(server.sent[0]?.options).toEqual({ signal: context.signal });
    expect(answer.engineUser).toBe("libredb");
    expect(server.endpoints).toEqual([
      {
        host: DB_HOST,
        port: 8123,
        secure: false,
        identity: DB_HOST,
        user: "libredb",
        password: context.connection.password as string,
        database: DATABASE,
      },
    ]);
  });

  test("connect reports a non-existent database immediately rather than at first query", async () => {
    // Measured: a bad `database` parameter is not rejected when the connection is made - it fails 404 / code 81 on the
    // first statement - so without the probe the user would see it much later and somewhere else.
    const server = scriptedServer(() => exceptionReply(81, "UNKNOWN_DATABASE", "Database nope does not exist", 404));

    const error = await rejection(openSession(server.openTransport, openContext({ connection: { database: "nope" } })));

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toContain("Failed to connect to ClickHouse: Code: 81.");
    expect(server.closed).toBe(1);
  });

  test("connect maps rejected credentials to an AuthenticationError", async () => {
    const server = scriptedServer(() => exceptionReply(516, "AUTHENTICATION_FAILED", "Authentication failed", 403));

    const error = await rejection(openSession(server.openTransport, openContext()));

    expect(recordOf(error).kind).toBe("authentication");
    expect(server.closed).toBe(1);
  });

  test("connect maps an unreachable server to a ConnectionError", async () => {
    const server = scriptedServer(defaultReply);
    server.failure = new ClickHouseTransportError(
      `ClickHouse request failed: connect ECONNREFUSED ${DB_HOST}:8123`,
      0,
      undefined,
      "refused",
    );

    const error = await rejection(openSession(server.openTransport, openContext()));

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toBe(
      `Failed to connect to ClickHouse: ClickHouse request failed: connect ECONNREFUSED ${DB_HOST}:8123`,
    );
  });

  test("disconnect releases the transport and is safe to call twice", async () => {
    const { server, session } = await connect();

    await closeSession(session);
    await closeSession(session);

    expect(server.closed).toBe(2);
  });

  test("an open handed no egress service is refused before anything is built or sent", async () => {
    const server = scriptedServer(defaultReply);
    const withoutEgress = { ...openContext(), socketEgress: undefined };

    const error = await rejection(openSession(server.openTransport, withoutEgress));

    expect(recordOf(error).kind).toBe("config");
    expect(error.message).toBe(CLICKHOUSE_NO_EGRESS_SERVICE);
    expect(server.endpoints).toEqual([]);
  });

  test("requires a host or a connection string", async () => {
    const server = scriptedServer(defaultReply);

    const error = await rejection(
      openSession(server.openTransport, openContext({ connection: { host: undefined, connectionString: undefined } })),
    );

    expect(recordOf(error).kind).toBe("config");
    expect(error.message).toBe("ClickHouse requires a host or a connection string");
    expect(server.endpoints).toEqual([]);
  });

  test("through an SSH tunnel the certificate is checked against the far end, not the local end", async () => {
    const server = scriptedServer(defaultReply);

    await openSession(
      server.openTransport,
      openContext({
        connection: { host: "127.0.0.1", port: 40123 },
        tunnelFarEnd: { host: "[2001:db8::1]", port: 8443 },
      }),
    );

    expect(server.endpoints[0]).toMatchObject({ host: "127.0.0.1", port: 40123, identity: "2001:db8::1" });
  });
});

// ============================================================================
// The agent read-only execution profile, proven at open
// ============================================================================

const AGENT_POLICY = { readOnly: true, sendsStatements: true };

/** The open's proof for `agent_ro`, checked on 26.7.1.1315 and 26.9.23.15, then `answer` for the rest. */
function agentReply(answer: (sql: string) => Reply, version = "26.7.1.1315"): (sql: string) => Reply {
  return (sql) => {
    if (sql === "SELECT 1") return jsonReply([{ "1": 1 }]);
    if (sql.startsWith("SELECT version() AS version, currentUser()")) {
      return jsonReply([{ version, user: "agent_ro", readonly: "1" }]);
    }
    if (sql === "SELECT 1 SETTINGS readonly = 0") {
      return exceptionReply(164, "READONLY", "Cannot modify 'readonly' setting in readonly mode", 500);
    }
    if (sql.startsWith("CREATE DATABASE IF NOT EXISTS")) return DENIED();
    if (sql === "SHOW GRANTS FINAL") return jsonReply([{ "GRANTS FINAL": "GRANT SELECT ON demo.orders TO agent_ro" }]);
    if (sql === "SELECT 1 FROM system.query_log LIMIT 0") return DENIED();
    if (sql === "SELECT 1 FROM system.user_query_log LIMIT 0") {
      return exceptionReply(60, "UNKNOWN_TABLE", "Table system.user_query_log does not exist", 404);
    }
    if (sql.startsWith("SELECT database, name, engine FROM system.tables")) {
      return jsonReply(
        [],
        [
          { name: "database", type: "String" },
          { name: "name", type: "String" },
          { name: "engine", type: "String" },
        ],
      );
    }
    if (sql.startsWith("SELECT database, name FROM system.dictionaries")) return DENIED();
    if (sql.startsWith("SELECT name, origin FROM system.functions")) {
      return jsonReply(
        [],
        [
          { name: "name", type: "String" },
          { name: "origin", type: "String" },
        ],
      );
    }
    return answer(sql);
  };
}

/** An open as the agent's user under `policy`, against a server answering `replyFor`. */
function agentOpen(
  replyFor: (sql: string) => Reply,
  policy: { readOnly: boolean; sendsStatements: boolean } = AGENT_POLICY,
) {
  const server = scriptedServer(replyFor);
  return {
    server,
    opening: openSession(server.openTransport, openContext({ connection: { user: "agent_ro" }, policy })),
  };
}

describe("ClickHouse agent read-only profile at open", () => {
  test("a shared connection user with readable user_query_log is refused before an agent statement", async () => {
    const { server, opening } = agentOpen((sql) =>
      sql === "SELECT 1 FROM system.user_query_log LIMIT 0"
        ? jsonReply([], [{ name: "1", type: "UInt8" }])
        : agentReply(() => jsonReply([]), "26.9.23.15")(sql),
    );

    const error = await rejection(opening);

    expect(recordOf(error)).toEqual({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(error.message).toContain("system.user_query_log");
    expect(server.statements().at(-1)).toBe("SELECT 1 FROM system.user_query_log LIMIT 0");
    expect(server.closed).toBe(1);
  });

  test("a checked 26.9 server admits the profile", async () => {
    const { server, opening } = agentOpen(agentReply(() => jsonReply([]), "26.9.23.15"));

    const answer = await opening;

    expect(answer.handle.readOnlyProfile).toBe(true);
    expect(server.statements()).toContain("SHOW GRANTS FINAL");
    expect(server.closed).toBe(0);
  });

  test("a handle opened read-only for no statement is not proven at open", async () => {
    const { server, opening } = agentOpen(
      agentReply(() => jsonReply([])),
      { readOnly: true, sendsStatements: false },
    );

    const answer = await opening;

    expect(server.statements()).toEqual(["SELECT 1"]);
    expect(answer.handle.readOnlyProfile).toBe(false);
  });

  test("an open that sends statements proves the boundary, every probe under readonly = 1", async () => {
    const { server, opening } = agentOpen(agentReply(() => jsonReply([])));

    await opening;

    expect(server.statements()).toEqual([
      "SELECT 1",
      "SELECT version() AS version, currentUser() AS user, toString(getSetting('readonly')) AS readonly",
      "SELECT 1 SETTINGS readonly = 0",
      "CREATE DATABASE IF NOT EXISTS `demo`",
      "SHOW GRANTS FINAL",
      "SELECT 1 FROM system.query_log LIMIT 0",
      "SELECT 1 FROM system.user_query_log LIMIT 0",
      server.sqlWith("FROM system.tables"),
      "SELECT database, name FROM system.dictionaries LIMIT 1",
      server.sqlWith("FROM system.functions"),
    ]);
    for (const sent of server.sent.slice(1)) {
      expect(sent.options.settings).toEqual({
        readonly: 1,
        max_execution_time: AGENT_PROOF_TIMEOUT_MS / 1000,
        max_result_rows: 1_000,
        result_overflow_mode: "throw",
        cancel_http_readonly_queries_on_client_close: 1,
      });
      expect(sent.options.maxBodyBytes).toBe(2 * 1024 * 1024);
      expect(sent.options.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("an open whose proof fails is refused and left disconnected", async () => {
    const { server, opening } = agentOpen((sql) =>
      sql === "SHOW GRANTS FINAL"
        ? jsonReply([{ "GRANTS FINAL": "GRANT SELECT ON demo.orders, BACKUP ON demo.* TO agent_ro" }])
        : agentReply(() => jsonReply([]))(sql),
    );

    const error = await rejection(opening);

    expect(recordOf(error)).toEqual({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(server.closed).toBe(1);
  });

  test("an open on a server with an executable user-defined function is refused, naming it", async () => {
    const { server, opening } = agentOpen((sql) =>
      sql.startsWith("SELECT name, origin FROM system.functions")
        ? jsonReply([{ name: "libredb_lb_udf_echo", origin: "ExecutableUserDefined" }])
        : agentReply(() => jsonReply([]))(sql),
    );

    const error = await rejection(opening);

    expect(recordOf(error)).toEqual({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(error.message).toContain("can call libredb_lb_udf_echo (ExecutableUserDefined)");
    expect(server.closed).toBe(1);
  });

  test("an open whose proof cannot reach the server is a connection failure", async () => {
    const server = scriptedServer(agentReply(() => jsonReply([])));
    server.replyFor = (sql) => {
      if (sql === "SHOW GRANTS FINAL") {
        server.failure = new ClickHouseTransportError(
          "ClickHouse request failed: connection refused",
          0,
          undefined,
          "refused",
        );
      }
      return agentReply(() => jsonReply([]))(sql);
    };

    const error = await rejection(
      openSession(server.openTransport, openContext({ connection: { user: "agent_ro" }, policy: AGENT_POLICY })),
    );

    expect(recordOf(error).kind).toBe("connection");
    expect(server.closed).toBe(1);
  });
});

// ============================================================================
// Monitoring
// ============================================================================

/** Every read fails the way a user without monitoring grants sees it. */
function denyEverything(server: ScriptedServer): void {
  server.replyFor = () => DENIED();
}

describe("ClickHouse monitoring", () => {
  test("getOverview combines the ungated identity read with the gated catalogs", async () => {
    const { session } = await connect();

    const answer = await panel(session, { panel: "overview" }, callContext());

    if (!("overview" in answer)) throw new Error("expected the overview");
    const { overview } = answer;
    expect(overview.version).toBe("26.7.1.1315");
    expect(overview.uptime).toBe("31.63m");
    expect(overview.startTime).toBeInstanceOf(Date);
    expect(overview.activeConnections).toBe(1);
    expect(overview.maxConnections).toBe(4096);
    expect(overview.databaseSizeBytes).toBe(3959);
    expect(overview.databaseSize).toBe("3.87 KB");
    expect(overview.tableCount).toBe(3);
    expect(overview.indexCount).toBe(1);
  });

  test("getOverview zeroes out rather than throwing when every source is denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    const answer = await panel(session, { panel: "overview" }, callContext());

    expect(answer).toEqual({
      overview: {
        version: "unknown",
        uptime: "0ms",
        activeConnections: 0,
        maxConnections: 0,
        databaseSize: "0 B",
        databaseSizeBytes: 0,
        tableCount: 0,
        indexCount: 0,
      },
    });
  });

  test("getPerformanceMetrics derives the ratios the server does not publish directly", async () => {
    const { session } = await connect();

    expect(await panel(session, { panel: "performance" }, callContext())).toEqual({
      performance: { cacheHitRatio: 36.36, queriesPerSecond: 0.08, bufferPoolUsage: 1.53 },
    });
  });

  test("getPerformanceMetrics reports zero rather than a flattering score when denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "performance" }, callContext())).toEqual({
      performance: { cacheHitRatio: 0, queriesPerSecond: 0, bufferPoolUsage: 0 },
    });
  });

  test("getSlowQueries aggregates system.query_log by normalized statement", async () => {
    const { server, session } = await connect();

    expect(await panel(session, { panel: "slowQueries", limit: 5 }, callContext())).toEqual({
      slowQueries: [
        {
          queryId: "7283842689206104996",
          query: "SELECT count() FROM orders WHERE status = 'paid'",
          calls: 3,
          totalTime: 1179,
          avgTime: 393,
          minTime: 281,
          maxTime: 505,
          rows: 3,
        },
      ],
    });
    expect(server.sqlWith("system.query_log")).toContain("LIMIT 5");
  });

  test("getSlowQueries returns empty when query_log is switched off or ungranted", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "slowQueries", limit: 10 }, callContext())).toEqual({ slowQueries: [] });
  });

  test("getSlowQueries returns empty when the table does not exist at all", async () => {
    const { server, session } = await connect();
    server.replyFor = () => exceptionReply(60, "UNKNOWN_TABLE", "Table system.query_log does not exist", 404);

    expect(await panel(session, { panel: "slowQueries", limit: 10 }, callContext())).toEqual({ slowQueries: [] });
  });

  test("getActiveSessions reads system.processes and hides its own read", async () => {
    const { server, session } = await connect();

    const answer = await panel(session, { panel: "activeSessions", limit: 7 }, callContext());

    if (!("activeSessions" in answer)) throw new Error("expected the sessions");
    const sessions = answer.activeSessions;
    expect(sessions[0]?.pid).toBe("1b39563e-105b-42dd-9a49-7fb7e0618f94");
    expect(sessions[0]?.user).toBe("libredb");
    expect(sessions[0]?.database).toBe(DATABASE);
    expect(sessions[0]?.clientAddr).toBe("::ffff:172.17.0.1");
    expect(sessions[0]?.state).toBe("active");
    expect(sessions[0]?.activity).toBe("active");
    expect(sessions[1]?.activity).toBe("active");
    expect(sessions[0]?.durationMs).toBe(12500);
    expect(sessions[0]?.duration).toBe("12.50s");
    expect(sessions[1]?.durationMs).toBe(1);
    expect(server.sqlWith("system.processes")).toContain("NOT LIKE");
    expect(server.sqlWith("system.processes")).toContain("LIMIT 7");
  });

  test("getActiveSessions returns empty when the process list is denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "activeSessions", limit: 10 }, callContext())).toEqual({ activeSessions: [] });
  });

  test("getTableStats groups the active parts by table", async () => {
    const { session } = await connect();

    const answer = await panel(session, { panel: "tables" }, callContext());

    if (!("tables" in answer)) throw new Error("expected the tables");
    expect(answer.tables[0]).toEqual({
      schemaName: DATABASE,
      tableName: "orders",
      rowCount: 5,
      tableSize: "621 B",
      tableSizeBytes: 621,
      indexSize: "228 B",
      indexSizeBytes: 228,
      totalSize: "2.55 KB",
      totalSizeBytes: 2613,
    });
    expect(answer.tables).toHaveLength(2);
  });

  test("getTableStats narrows to one database when asked", async () => {
    const { server, session } = await connect();

    await panel(session, { panel: "tables", schema: "demo" }, callContext());

    expect(server.sqlWith("system.parts")).toContain("database = 'demo'");
  });

  test("getTableStats excludes the server's own databases when not narrowed", async () => {
    const { server, session } = await connect();

    await panel(session, { panel: "tables" }, callContext());

    expect(server.sqlWith("system.parts")).toContain(
      "database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')",
    );
  });

  test("getTableStats returns empty when system.parts is denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "tables" }, callContext())).toEqual({ tables: [] });
  });

  test("getIndexStats lists the data-skipping indexes with no scan counters", async () => {
    const { session } = await connect();

    const answer = await panel(session, { panel: "indexes" }, callContext());

    if (!("indexes" in answer)) throw new Error("expected the indexes");
    expect(answer.indexes[0]).toEqual({
      schemaName: DATABASE,
      tableName: "orders",
      indexName: "idx_status",
      indexType: "set",
      columns: ["status"],
      isUnique: false,
      isPrimary: false,
      indexSize: "219 B",
      indexSizeBytes: 219,
      scans: 0,
    });
    // The expression stays one entry: splitting on its commas would invent two columns.
    expect(answer.indexes[1]?.columns).toEqual(["cityHash64(user_id, status)"]);
  });

  test("getIndexStats narrows to one database when asked", async () => {
    const { server, session } = await connect();

    await panel(session, { panel: "indexes", schema: "demo" }, callContext());

    expect(server.sqlWith("indexName")).toContain("database = 'demo'");
  });

  test("getIndexStats returns empty when the index catalog is denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "indexes" }, callContext())).toEqual({ indexes: [] });
  });

  test("getStorageStats reports the disks the server stores parts on", async () => {
    const { session } = await connect();

    expect(await panel(session, { panel: "storage" }, callContext())).toEqual({
      storage: [
        {
          name: "default",
          location: "/var/lib/clickhouse/",
          size: "273.95 GB",
          sizeBytes: 294147883008,
          usagePercent: 32.48,
        },
      ],
    });
  });

  test("getStorageStats returns empty when system.disks is denied", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    expect(await panel(session, { panel: "storage" }, callContext())).toEqual({ storage: [] });
  });

  test("getHealth composes the degrading sources", async () => {
    const { server, session } = await connect();

    const answer = await health(session, callContext());

    expect(answer.activeConnections).toBe(1);
    expect(answer.databaseSize).toBe("3.87 KB");
    expect(answer.cacheHitRatio).toBe("36.4");
    expect(answer.slowQueries[0]?.calls).toBe(3);
    expect(answer.slowQueries[0]?.avgTime).toBe("393ms");
    expect(answer.activeSessions[0]?.pid).toBe("1b39563e-105b-42dd-9a49-7fb7e0618f94");
    expect(server.sqlWith("system.query_log")).toContain("LIMIT 5");
    expect(server.sqlWith("system.processes")).toContain("LIMIT 10");
  });

  test("getMonitoringData survives a user who may read nothing", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    const answer = await health(session, callContext());

    expect(answer).toEqual({
      activeConnections: 0,
      databaseSize: "0 B",
      cacheHitRatio: "0.0",
      slowQueries: [],
      activeSessions: [],
    });
  });

  test("a monitoring failure that is not a denial propagates, so no panel hides a bug", async () => {
    const { server, session } = await connect();
    server.replyFor = () => exceptionReply(62, "SYNTAX_ERROR", "Syntax error", 400);

    const error = await rejection(panel(session, { panel: "slowQueries", limit: 10 }, callContext()));

    expect(recordOf(error).kind).toBe("query");
  });

  test("every monitoring read carries the server's deadline and a client deadline of its own", async () => {
    const { server, session } = await connect();

    await panel(session, { panel: "storage" }, callContext());

    const sent = server.sent.find((statement) => statement.sql.includes("system.disks"));
    expect(sent?.options.settings).toEqual({ max_execution_time: 10 });
    expect(sent?.options.signal).toBeInstanceOf(AbortSignal);
  });
});

// ============================================================================
// Maintenance
// ============================================================================

describe("ClickHouse maintenance", () => {
  test("optimize merges the parts of one table", async () => {
    const { server, session } = await connect();

    const result = await maintenanceRun(session, { operation: "optimize", target: "users" }, callContext());

    expect(result.success).toBe(true);
    expect(result.message).toContain("users");
    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "demo"."users" FINAL');
  });

  test("optimize keeps a qualified target in its own database", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: "default.audit" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "default"."audit" FINAL');
  });

  test("optimize quotes an identifier that carries a quote", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: 'we"ird' }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "demo"."we""ird" FINAL');
  });

  test("a container is the database outright, and the name is not split", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: "audit", container: "default" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "default"."audit" FINAL');
  });

  test("a container is used whole even when it contains a dot", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: "audit", container: "my.db" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "my.db"."audit" FINAL');
  });

  test("a bare target with no container keeps the pinned-database reading", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: "users" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "demo"."users" FINAL');
  });

  test("a bare target on a connection that names no database is read in `default`", async () => {
    const { server, session } = await connect(
      scriptedServer(defaultReply),
      openContext({ connection: { database: undefined } }),
    );

    await maintenanceRun(session, { operation: "optimize", target: "users" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "default"."users" FINAL');
  });

  test("escapeIdentifier doubles a backslash as well as the quote", () => {
    expect(quoteIdentifier("users")).toBe('"users"');
    expect(quoteIdentifier('we"ird')).toBe('"we""ird"');
    // The trailing backslash is the whole point: an escaper that only doubles a backslash with a character after it
    // leaves this one swallowing the closing quote.
    expect(quoteIdentifier("x\\")).toBe('"x\\\\"');
    expect(quoteIdentifier('a\\"b')).toBe('"a\\\\""b"');
  });

  test("a target ending in a backslash keeps its closing quote", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "optimize", target: "bs_one\\" }, callContext());

    expect(server.sqlWith("OPTIMIZE")).toBe('OPTIMIZE TABLE "demo"."bs_one\\\\" FINAL');
  });

  test("a container ending in a backslash cannot swallow the quote that closes it", async () => {
    const { server, session } = await connect();

    await maintenanceRun(
      session,
      { operation: "optimize", target: ".t FINAL SETTINGS optimize_throw_if_noop = 1 --", container: "x\\" },
      callContext(),
    );

    const sent = server.sqlWith("OPTIMIZE");
    expect(sent).toBe('OPTIMIZE TABLE "x\\\\".".t FINAL SETTINGS optimize_throw_if_noop = 1 --" FINAL');
    expect(sent).not.toContain('"x\\".');
  });

  test("analyze reports the part statistics ClickHouse keeps instead of computing new ones", async () => {
    const { server, session } = await connect();

    const result = await maintenanceRun(session, { operation: "analyze", target: "orders" }, callContext());

    expect(result.success).toBe(true);
    expect(result.message).toBe("orders: 2 active parts, 5 rows, 2.55 KB on disk");
    expect(server.sqlWith("partCount")).toContain("database = 'demo' AND table = 'orders'");
  });

  test("analyze with a container reads that database whole, without splitting a dotted name", async () => {
    const { server, session } = await connect();

    const result = await maintenanceRun(
      session,
      { operation: "analyze", target: "a.b", container: "my.db" },
      callContext(),
    );

    expect(result.message).toBe("a.b: 2 active parts, 5 rows, 2.55 KB on disk");
    expect(server.sqlWith("partCount")).toContain("database = 'my.db' AND table = 'a.b'");
  });

  test("analyze reports honestly when the table has no parts at all", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) =>
      sql.includes("partCount") ? jsonReply([{ partCount: "0", rowCount: "0", totalBytes: "0" }]) : defaultReply(sql);

    const result = await maintenanceRun(session, { operation: "analyze", target: "daily_events" }, callContext());

    expect(result.success).toBe(true);
    expect(result.message).toBe("daily_events: no active parts (a view or a non-MergeTree engine keeps none)");
  });

  test("analyze without a target reports the whole pinned database", async () => {
    const { server, session } = await connect();

    const result = await maintenanceRun(session, { operation: "analyze" }, callContext());

    expect(result.success).toBe(true);
    expect(result.message).toBe("demo: 2 active parts, 5 rows, 2.55 KB on disk");
    expect(server.sqlWith("partCount")).toContain("database = 'demo'");
    expect(server.sqlWith("partCount")).not.toContain("table =");
    // The part read is bounded as a monitoring read is.
    expect(server.sent.find((sent) => sent.sql.includes("partCount"))?.options.settings).toEqual({
      max_execution_time: 10,
    });
  });

  test("analyze without a target reports honestly when the database has no parts", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) =>
      sql.includes("partCount") ? jsonReply([{ partCount: "0", rowCount: "0", totalBytes: "0" }]) : defaultReply(sql);

    const result = await maintenanceRun(session, { operation: "analyze" }, callContext());

    expect(result.success).toBe(true);
    expect(result.message).toContain("no active parts");
  });

  test("optimize still requires a target, because OPTIMIZE needs a table", async () => {
    const { session } = await connect();

    const error = await rejection(maintenanceRun(session, { operation: "optimize" }, callContext()));

    expect(error.message).toMatch(/requires a target/);
  });

  test("kill cancels one running query by id", async () => {
    const { server, session } = await connect();

    const result = await maintenanceRun(
      session,
      { operation: "kill", target: "1b39563e-105b-42dd-9a49-7fb7e0618f94" },
      callContext(),
    );

    expect(result.success).toBe(true);
    expect(server.sqlWith("KILL QUERY")).toBe(
      "KILL QUERY WHERE query_id = '1b39563e-105b-42dd-9a49-7fb7e0618f94' SYNC",
    );
  });

  test("kill escapes a target that tries to close the literal", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "kill", target: "a' OR 1 = 1 --" }, callContext());

    expect(server.sqlWith("KILL QUERY")).toBe("KILL QUERY WHERE query_id = 'a'' OR 1 = 1 --' SYNC");
  });

  test("escapes a backslash in a target, not only the quote", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "analyze", target: "back\\slash" }, callContext());

    expect(server.sqlWith("partCount")).toContain("table = 'back\\\\slash'");
  });

  test("escapes a target combining a backslash and a quote", async () => {
    const { server, session } = await connect();

    await maintenanceRun(session, { operation: "kill", target: "a\\' OR 1 = 1" }, callContext());

    expect(server.sqlWith("KILL QUERY")).toBe("KILL QUERY WHERE query_id = 'a\\\\'' OR 1 = 1' SYNC");
  });

  test("an operation without a target is refused", async () => {
    const { session } = await connect();

    const error = await rejection(maintenanceRun(session, { operation: "kill" }, callContext()));

    expect(recordOf(error).kind).toBe("query");
    expect(error.message).toBe('The "kill" operation requires a target');
  });

  test("an operation ClickHouse has no equivalent for is refused", async () => {
    const { session } = await connect();

    const error = await rejection(maintenanceRun(session, { operation: "vacuum", target: "users" }, callContext()));

    expect(error.message).toMatch(/vacuum/);
    expect(recordOf(error).kind).toBe("query");
  });

  test("a denied maintenance statement is mapped like any other failure", async () => {
    const { server, session } = await connect();
    denyEverything(server);

    const error = await rejection(maintenanceRun(session, { operation: "optimize", target: "users" }, callContext()));

    expect(recordOf(error).kind).toBe("authentication");
  });
});

// ============================================================================
// Cancel
// ============================================================================

describe("ClickHouse cancel", () => {
  const KILLED = (killStatus: string) =>
    jsonReply([{ kill_status: killStatus, query_id: "q-1", user: "default", query: "SELECT sleep(3)" }]);

  test("runs the statement under a query id it generates, never the caller's", async () => {
    const { session } = await connect();

    const first = session.running.begin("q-1");
    const second = session.running.begin("q-2");

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(first).not.toBe("q-1");
    expect(second).not.toBe(first);
    expect(session.running.serverQueryId("q-1")).toBe(first);
  });

  test("kills the running statement by that id and says so once the server stopped it", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) => (sql.startsWith("KILL QUERY") ? KILLED("finished") : defaultReply(sql));
    const serverId = session.running.begin("q-1");

    expect(await cancel(session, { runId: "q-1" }, callContext())).toEqual({ cancelled: true });
    // The KILL names the id the statement was sent under, not the caller's.
    expect(server.sqlWith("KILL QUERY")).toBe(`KILL QUERY WHERE query_id = '${serverId}' SYNC`);
  });

  test("answers false when the KILL reached nothing, or could not stop it", async () => {
    for (const reply of [() => writeReply("0"), () => KILLED("cant_cancel")]) {
      const { server, session } = await connect();
      server.replyFor = (sql) => (sql.startsWith("KILL QUERY") ? reply() : defaultReply(sql));
      session.running.begin("q-1");

      expect(await cancel(session, { runId: "q-1" }, callContext())).toEqual({ cancelled: false });
    }
  });

  test("answers false when the KILL itself fails", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) => (sql.startsWith("KILL QUERY") ? DENIED() : defaultReply(sql));
    session.running.begin("q-1");

    expect(await cancel(session, { runId: "q-1" }, callContext())).toEqual({ cancelled: false });
    expect(server.statements().at(-1)).toStartWith("KILL QUERY");
  });

  test("sends nothing for an id it is not running, including one that has finished", async () => {
    const { server, session } = await connect();
    session.running.begin("q-done");
    session.running.end("q-done");
    const before = server.sent.length;

    expect(await cancel(session, { runId: "q-done" }, callContext())).toEqual({ cancelled: false });
    expect(await cancel(session, { runId: `q-${randomUUID()}` }, callContext())).toEqual({ cancelled: false });
    expect(server.sent.length).toBe(before);
  });
});

// ============================================================================
// The object calls
// ============================================================================

describe("ClickHouse object calls", () => {
  test("the tree answers each action from the object reads, under the manifest's object model", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) => {
      if (sql.includes("containerName")) return jsonReply([{ containerName: DATABASE, isSessionDefault: 1 }]);
      if (sql.includes("FROM system.dictionaries")) return jsonReply([]);
      if (sql.includes("objectCount")) return jsonReply([{ objectKind: "table", objectCount: "2" }]);
      if (sql.includes("AS objectRows"))
        return jsonReply([{ objectName: "orders", objectRows: "5", objectBytes: "2613" }]);
      return defaultReply(sql);
    };

    expect(await tree(session, { action: "containers" }, callContext())).toEqual({
      containers: [{ path: [DATABASE], name: DATABASE, level: 0, isSessionDefault: true }],
    });
    expect(await tree(session, { action: "count", container: [DATABASE] }, callContext())).toEqual({
      counts: {
        table: { count: 2 },
        view: { count: 0 },
        materialized_view: { count: 0 },
        dictionary: { count: 0 },
        function: { count: 0 },
      },
    });
    expect(await tree(session, { action: "list", container: [DATABASE], kind: "view" }, callContext())).toEqual({
      objects: [{ path: [DATABASE, "orders"], name: "orders", kind: "view", rowCount: 5, sizeBytes: 2613 }],
    });
    // A function is server-global and has no columns: both detail reads answer it with no round trip.
    const sent = server.sent.length;
    expect(await tree(session, { action: "describe", path: [DATABASE, "f"], kind: "function" }, callContext())).toEqual(
      {
        detail: { path: [DATABASE, "f"], columns: [], indexes: [], foreignKeys: [] },
      },
    );
    expect(
      await tree(session, { action: "describeMany", container: [DATABASE], kind: "function", limit: 5 }, callContext()),
    ).toEqual({ details: [] });
    expect(server.sent.length).toBe(sent);
  });

  test("a tree read the server refuses is thrown as its kind, and a refusal of the package's own as a query error", async () => {
    const { server, session } = await connect();
    server.replyFor = () => DENIED();

    expect(recordOf(await rejection(tree(session, { action: "containers" }, callContext()))).kind).toBe(
      "authentication",
    );
    const refusal = await rejection(
      tree(session, { action: "list", container: [DATABASE], kind: "sequence" }, callContext()),
    );
    expect(recordOf(refusal).kind).toBe("query");
    expect(refusal.message).toBe('ClickHouse declares no object kind "sequence"');
  });

  test("the source answers one object's definition, and a read the server cannot answer is thrown as its kind", async () => {
    const { server, session } = await connect();
    server.replyFor = (sql) =>
      sql.includes("AS objectSource")
        ? jsonReply([{ objectSource: "CREATE TABLE demo.orders (`id` UInt64)" }])
        : defaultReply(sql);

    expect(await source(session, { path: [DATABASE, "orders"], kind: "table" }, callContext())).toEqual({
      path: [DATABASE, "orders"],
      kind: "table",
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: "CREATE TABLE demo.orders (`id` UInt64)",
          language: "sql",
          form: "complete",
          origin: "regenerated",
        },
      ],
    });

    server.replyFor = () => exceptionReply(159, "TIMEOUT_EXCEEDED", "Timeout exceeded: elapsed 30 s", 500);
    expect(
      recordOf(await rejection(source(session, { path: [DATABASE, "orders"], kind: "table" }, callContext()))).kind,
    ).toBe("timeout");
  });
});
