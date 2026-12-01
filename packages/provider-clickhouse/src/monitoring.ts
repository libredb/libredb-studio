/**
 * ClickHouse's seven monitoring panels and its health, each read out of the `system.*` tables through the transport
 * seam. Every source degrades to an empty or zeroed panel on the two codes that mean the surface does not exist for
 * this user or this deployment, and never on another.
 *
 * `ACCESS_DENIED` and `UNKNOWN_TABLE` are those two codes, and both are ordinary: the system tables need their own
 * grants, and `query_log` is switched off on plenty of servers. Every OTHER failure propagates, because an empty panel
 * in place of a real error hides it forever.
 *
 * The statements are hoisted to module scope and joined from single lines. The overview is five separate reads on
 * purpose. Measured with a restricted user: `system.tables` is pre-filtered to what the user may see and answers 200,
 * `uptime()` and `version()` need no grant at all, while `system.metrics`, `system.parts` and
 * `system.data_skipping_indices` each answer 500 / code 497 without their own grant. Combining them into one statement
 * would throw away the panels a restricted user CAN see.
 */
import type {
  ActiveSession,
  ActiveSessionDetails,
  DatabaseOverview,
  HealthInfo,
  IndexStats,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  PerformanceMetrics,
  SlowQuery,
  SlowQueryStats,
  StorageStats,
  TableStats,
} from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import { CLICKHOUSE_SYSTEM_DATABASES } from "./introspect";
import { literal } from "./objects";
import { type ClickHouseRow, type ClickHouseTransport, ClickHouseTransportError } from "./transport";

const UNKNOWN_VERSION = "unknown";

const MILLISECONDS_PER_SECOND = 1000;

/** Server-side deadline for a monitoring read, in `max_execution_time`'s unit. */
const MONITORING_TIMEOUT_SECONDS = 10;

/**
 * The same deadline as a client-side one. A monitoring panel that hangs on a stalled socket is worse than an empty
 * one, and `max_execution_time` cannot bound a connection that never gets as far as executing anything.
 */
const MONITORING_TIMEOUT_MS = MONITORING_TIMEOUT_SECONDS * MILLISECONDS_PER_SECOND;

/**
 * Every row of `system.processes` is a statement the server is executing right now. ClickHouse has no idle session to
 * distinguish, so `state` and `activity` are both this constant rather than a column.
 */
const RUNNING_STATE = "active";

const UNKNOWN_USER = "unknown";

/** How many slow queries and sessions a health answer names. */
const HEALTH_SLOW_QUERY_LIMIT = 5;
const HEALTH_SESSION_LIMIT = 10;

/**
 * What an unavailable cache hit ratio is called on screen: Studio's word for a ratio a provider cannot read, copied
 * here as a package imports nothing of Studio.
 */
const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

const OVERVIEW_IDENTITY_SQL = "SELECT version() AS version, toUInt64(uptime()) AS uptimeSeconds";

const OVERVIEW_CONNECTIONS_SQL = [
  "SELECT",
  "(SELECT sum(value) FROM system.metrics",
  " WHERE metric IN ('TCPConnection', 'HTTPConnection', 'MySQLConnection', 'PostgreSQLConnection')) AS connections,",
  "(SELECT toUInt64(value) FROM system.server_settings WHERE name = 'max_connections') AS maxConnections",
].join(" ");

const OVERVIEW_SIZE_SQL = [
  "SELECT sum(bytes_on_disk) AS databaseSizeBytes",
  "FROM system.parts",
  "WHERE active AND database = currentDatabase()",
].join(" ");

const OVERVIEW_TABLE_COUNT_SQL = "SELECT count() AS tableCount FROM system.tables WHERE database = currentDatabase()";

const OVERVIEW_INDEX_COUNT_SQL = [
  "SELECT count() AS indexCount",
  "FROM system.data_skipping_indices",
  "WHERE database = currentDatabase()",
].join(" ");

/**
 * The mark cache is ClickHouse's nearest equivalent of a buffer cache, and `system.events` counts its hits and misses
 * since start-up. `Query` is a lifetime counter too, so dividing it by the uptime read alongside it gives an average
 * rather than an instantaneous rate - which is the honest reading of a counter that is never sampled twice.
 */
const PERFORMANCE_EVENTS_SQL = [
  "SELECT",
  "sumIf(value, event = 'MarkCacheHits') AS cacheHits,",
  "sumIf(value, event = 'MarkCacheMisses') AS cacheMisses,",
  "sumIf(value, event = 'Query') AS queryCount,",
  "toUInt64(uptime()) AS uptimeSeconds",
  "FROM system.events",
].join(" ");

/** Float64 here, so these two arrive as JSON numbers where a UInt64 arrives quoted. */
const PERFORMANCE_MEMORY_SQL = [
  "SELECT",
  "sumIf(value, metric = 'MemoryResident') AS memoryBytes,",
  "sumIf(value, metric = 'OSMemoryTotal') AS memoryTotalBytes",
  "FROM system.asynchronous_metrics",
].join(" ");

/**
 * Grouped by `normalized_query_hash` so one entry is one statement SHAPE with its call count and its min/max, the way
 * `pg_stat_statements` reports it - ungrouped, the panel would be a list of individual executions of the same
 * statement. `query_log` is flushed asynchronously, so a statement that just ran may be absent for a few seconds.
 */
const SLOW_QUERY_SQL = [
  "SELECT toString(normalized_query_hash) AS queryId, any(query) AS query, count() AS calls,",
  "sum(query_duration_ms) AS totalMs, avg(query_duration_ms) AS avgMs,",
  "min(query_duration_ms) AS minMs, max(query_duration_ms) AS maxMs, sum(result_rows) AS resultRows",
  "FROM system.query_log",
  "WHERE type = 'QueryFinish' AND current_database = currentDatabase()",
  "GROUP BY normalized_query_hash",
  "ORDER BY totalMs DESC",
].join(" ");

/**
 * The read excludes itself: this statement is in `system.processes` while it runs, and reporting it as a session
 * would make the panel describe the act of looking.
 */
const ACTIVE_SESSION_SQL = [
  "SELECT query_id AS queryId, user AS user, current_database AS database,",
  "toString(address) AS clientAddr, elapsed AS elapsedSeconds, query AS query",
  "FROM system.processes",
  "WHERE query NOT LIKE '%system.processes%'",
  "ORDER BY elapsed DESC",
].join(" ");

/**
 * Only ACTIVE parts count: an inactive part is a merge input the server has not finished dropping yet, so including it
 * would double-count both rows and bytes.
 */
const TABLE_STATS_SELECT_SQL = [
  "SELECT database, table, sum(rows) AS rowCount, sum(data_compressed_bytes) AS dataBytes,",
  "sum(marks_bytes + primary_key_bytes_in_memory) AS indexBytes, sum(bytes_on_disk) AS totalBytes",
  "FROM system.parts",
  "WHERE active AND",
].join(" ");

const TABLE_STATS_GROUP_SQL = "GROUP BY database, table ORDER BY totalBytes DESC";

const INDEX_STATS_SELECT_SQL = [
  "SELECT database, table, name AS indexName, type AS indexType, expr,",
  "data_compressed_bytes AS indexSizeBytes",
  "FROM system.data_skipping_indices",
  "WHERE",
].join(" ");

const INDEX_STATS_ORDER_SQL = "ORDER BY database, table, indexName";

const STORAGE_SQL = [
  "SELECT name, path, total_space AS totalBytes, free_space AS freeBytes",
  "FROM system.disks",
  "ORDER BY name",
].join(" ");

/** Names are compile-time constants, so inlining them as literals is safe. */
const NON_SYSTEM_DATABASE = `database NOT IN (${CLICKHOUSE_SYSTEM_DATABASES.map((name) => `'${name}'`).join(", ")})`;

/**
 * A counter the server reported, or 0 when it reported nothing usable.
 *
 * Both encodings are real and both appear in the same panel: every request asks for 64-bit quoting so nothing rounds
 * through `JSON.parse`, which turns every `UInt64` into a decimal STRING, while `system.asynchronous_metrics` is
 * `Float64` and stays an unquoted number. A null - what a scalar subquery over no rows produces - is neither.
 */
export function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  const parsed = Number(value);
  return typeof value === "string" && value !== "" && Number.isFinite(parsed) ? parsed : 0;
}

function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A percentage, or 0 when there is nothing to divide by. Zero rather than a flattering 100: a denied or absent source
 * must not look like a healthy one.
 */
function percentOf(part: number, whole: number): number {
  return whole > 0 ? round2((part / whole) * 100) : 0;
}

/**
 * A duration as the panels show it: milliseconds under a second, then seconds, minutes and hours to two places. A copy
 * of Studio's own formatter, which a package imports nothing of Studio to reach.
 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(2)}m`;
  return `${(ms / 3600000).toFixed(2)}h`;
}

/**
 * One decimal place for a measured ratio, `CACHE_HIT_RATIO_UNAVAILABLE` when there is nothing to report: a copy of
 * Studio's own formatter. A measured `0` formats as "0.0": it is a number the engine actually produced.
 */
function formatCacheHitRatio(ratio: number | undefined): string {
  return ratio === undefined ? CACHE_HIT_RATIO_UNAVAILABLE : ratio.toFixed(1);
}

/** The settings and the signal every monitoring read is sent with: the server's deadline and the client's. */
export function monitoringOptions(signal: AbortSignal) {
  return {
    settings: { max_execution_time: MONITORING_TIMEOUT_SECONDS },
    signal: AbortSignal.any([signal, AbortSignal.timeout(MONITORING_TIMEOUT_MS)]),
  };
}

/** What one monitoring read needs: the session's transport and the call's signal. */
export interface ClickHouseMonitoringReader {
  readonly transport: ClickHouseTransport;
  readonly signal: AbortSignal;
}

/**
 * One monitoring read: its rows, or none where the surface does not exist for this user or this deployment (the two
 * codes of the module docblock). Every other failure propagates.
 */
async function monitoringRows(reader: ClickHouseMonitoringReader, sql: string): Promise<ClickHouseRow[]> {
  try {
    const result = await reader.transport.query(sql, monitoringOptions(reader.signal));
    return result.rows;
  } catch (error) {
    if (error instanceof ClickHouseTransportError && error.isMonitoringUnavailable()) return [];
    throw error;
  }
}

async function monitoringRow(reader: ClickHouseMonitoringReader, sql: string): Promise<ClickHouseRow | null> {
  const rows = await monitoringRows(reader, sql);
  return rows[0] ?? null;
}

/** One database when the caller named one, every user database otherwise. */
function databaseFilter(schema: string | undefined): string {
  return schema === undefined ? NON_SYSTEM_DATABASE : `database = ${literal(schema)}`;
}

async function readOverview(reader: ClickHouseMonitoringReader): Promise<DatabaseOverview> {
  const [identity, connections, size, tables, indexes] = await Promise.all([
    monitoringRow(reader, OVERVIEW_IDENTITY_SQL),
    monitoringRow(reader, OVERVIEW_CONNECTIONS_SQL),
    monitoringRow(reader, OVERVIEW_SIZE_SQL),
    monitoringRow(reader, OVERVIEW_TABLE_COUNT_SQL),
    monitoringRow(reader, OVERVIEW_INDEX_COUNT_SQL),
  ]);

  const uptimeMs = asNumber(identity?.uptimeSeconds) * MILLISECONDS_PER_SECOND;
  const sizeBytes = asNumber(size?.databaseSizeBytes);

  return {
    version: asText(identity?.version, UNKNOWN_VERSION),
    uptime: formatDuration(uptimeMs),
    // Left out when the identity read failed: a start time derived from a zero uptime would claim the server booted
    // this instant.
    ...(identity === null ? {} : { startTime: new Date(Date.now() - uptimeMs) }),
    activeConnections: asNumber(connections?.connections),
    maxConnections: asNumber(connections?.maxConnections),
    databaseSize: formatBytes(sizeBytes),
    databaseSizeBytes: sizeBytes,
    tableCount: asNumber(tables?.tableCount),
    indexCount: asNumber(indexes?.indexCount),
  };
}

async function readPerformance(reader: ClickHouseMonitoringReader): Promise<PerformanceMetrics> {
  const [events, memory] = await Promise.all([
    monitoringRow(reader, PERFORMANCE_EVENTS_SQL),
    monitoringRow(reader, PERFORMANCE_MEMORY_SQL),
  ]);

  const cacheHits = asNumber(events?.cacheHits);
  const lookups = cacheHits + asNumber(events?.cacheMisses);
  const uptimeSeconds = asNumber(events?.uptimeSeconds);

  return {
    cacheHitRatio: percentOf(cacheHits, lookups),
    queriesPerSecond: uptimeSeconds > 0 ? round2(asNumber(events?.queryCount) / uptimeSeconds) : 0,
    // The server's resident memory against the machine's, which is the closest ClickHouse gets to a buffer pool: its
    // caches are many and separately configured, and the mark cache alone is near-empty on a healthy server.
    bufferPoolUsage: percentOf(asNumber(memory?.memoryBytes), asNumber(memory?.memoryTotalBytes)),
  };
}

async function readSlowQueries(reader: ClickHouseMonitoringReader, limit: number): Promise<SlowQueryStats[]> {
  const rows = await monitoringRows(reader, `${SLOW_QUERY_SQL} LIMIT ${limit}`);

  return rows.map((row) => ({
    queryId: asText(row.queryId),
    query: asText(row.query),
    calls: asNumber(row.calls),
    totalTime: asNumber(row.totalMs),
    avgTime: round2(asNumber(row.avgMs)),
    minTime: asNumber(row.minMs),
    maxTime: asNumber(row.maxMs),
    rows: asNumber(row.resultRows),
  }));
}

async function readActiveSessions(reader: ClickHouseMonitoringReader, limit: number): Promise<ActiveSessionDetails[]> {
  const rows = await monitoringRows(reader, `${ACTIVE_SESSION_SQL} LIMIT ${limit}`);

  return rows.map((row) => {
    const durationMs = Math.round(asNumber(row.elapsedSeconds) * MILLISECONDS_PER_SECOND);
    return {
      pid: asText(row.queryId),
      user: asText(row.user, UNKNOWN_USER),
      database: asText(row.database),
      clientAddr: asText(row.clientAddr),
      state: RUNNING_STATE,
      activity: RUNNING_STATE,
      query: asText(row.query),
      duration: formatDuration(durationMs),
      durationMs,
    };
  });
}

async function readTableStats(reader: ClickHouseMonitoringReader, schema: string | undefined): Promise<TableStats[]> {
  const rows = await monitoringRows(
    reader,
    `${TABLE_STATS_SELECT_SQL} ${databaseFilter(schema)} ${TABLE_STATS_GROUP_SQL}`,
  );

  return rows.map((row) => {
    const tableSizeBytes = asNumber(row.dataBytes);
    const indexSizeBytes = asNumber(row.indexBytes);
    const totalSizeBytes = asNumber(row.totalBytes);

    return {
      schemaName: asText(row.database),
      tableName: asText(row.table),
      rowCount: asNumber(row.rowCount),
      tableSize: formatBytes(tableSizeBytes),
      tableSizeBytes,
      indexSize: formatBytes(indexSizeBytes),
      indexSizeBytes,
      totalSize: formatBytes(totalSizeBytes),
      totalSizeBytes,
    };
  });
}

/**
 * The data-skipping indexes, which are the only index OBJECTS ClickHouse has.
 *
 * The sparse primary index is deliberately absent here: it is part of the table rather than a separate object, so it
 * has no name, no size and no statistics of its own to fill this row with. `scans` is zero for the same reason -
 * ClickHouse publishes no per-index usage counter anywhere, and a guessed number is worse than an obvious zero.
 */
async function readIndexStats(reader: ClickHouseMonitoringReader, schema: string | undefined): Promise<IndexStats[]> {
  const rows = await monitoringRows(
    reader,
    `${INDEX_STATS_SELECT_SQL} ${databaseFilter(schema)} ${INDEX_STATS_ORDER_SQL}`,
  );

  return rows.map((row) => {
    const indexSizeBytes = asNumber(row.indexSizeBytes);

    return {
      schemaName: asText(row.database),
      tableName: asText(row.table),
      indexName: asText(row.indexName),
      indexType: asText(row.indexType),
      // One entry, verbatim: a data-skipping index is declared over an EXPRESSION rather than a column list, and
      // splitting `cityHash64(a, b)` on its commas would invent two columns that do not exist.
      columns: [asText(row.expr)],
      // Neither a data-skipping index nor the primary key enforces uniqueness (measured: three identical values were
      // accepted into a table declared PRIMARY KEY (a)), so no index ClickHouse reports is unique.
      isUnique: false,
      isPrimary: false,
      indexSize: formatBytes(indexSizeBytes),
      indexSizeBytes,
      scans: 0,
    };
  });
}

async function readStorage(reader: ClickHouseMonitoringReader): Promise<StorageStats[]> {
  const rows = await monitoringRows(reader, STORAGE_SQL);

  return rows.map((row) => {
    const sizeBytes = asNumber(row.totalBytes);
    return {
      name: asText(row.name),
      location: asText(row.path),
      size: formatBytes(sizeBytes),
      sizeBytes,
      usagePercent: percentOf(sizeBytes - asNumber(row.freeBytes), sizeBytes),
    };
  });
}

/** One panel's answer; the host resolves every limit, so each one it sends is a positive whole number. */
export async function readPanel(
  reader: ClickHouseMonitoringReader,
  request: MonitoringPanelRequest,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await readOverview(reader) };
    case "performance":
      return { performance: await readPerformance(reader) };
    case "slowQueries":
      return { slowQueries: await readSlowQueries(reader, request.limit) };
    case "activeSessions":
      return { activeSessions: await readActiveSessions(reader, request.limit) };
    case "tables":
      return { tables: await readTableStats(reader, request.schema) };
    case "indexes":
      return { indexes: await readIndexStats(reader, request.schema) };
    case "storage":
      return { storage: await readStorage(reader) };
  }
}

/** The health answer: the overview's connections and size, the cache ratio, the slowest queries and the sessions. */
export async function readHealth(reader: ClickHouseMonitoringReader): Promise<HealthInfo> {
  const [overview, performance, slowQueries, sessions] = await Promise.all([
    readOverview(reader),
    readPerformance(reader),
    readSlowQueries(reader, HEALTH_SLOW_QUERY_LIMIT),
    readActiveSessions(reader, HEALTH_SESSION_LIMIT),
  ]);

  const slow: SlowQuery[] = slowQueries.map((entry) => ({
    query: entry.query,
    calls: entry.calls,
    avgTime: `${Math.round(entry.avgTime)}ms`,
  }));

  const active: ActiveSession[] = sessions.map((session) => ({
    pid: session.pid,
    user: session.user,
    database: session.database,
    state: session.state,
    query: session.query,
    duration: session.duration,
  }));

  return {
    activeConnections: overview.activeConnections,
    databaseSize: overview.databaseSize,
    cacheHitRatio: formatCacheHitRatio(performance.cacheHitRatio),
    slowQueries: slow,
    activeSessions: active,
  };
}
