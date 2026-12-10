/**
 * BigQuery's monitoring panels and health. BigQuery is serverless; nothing here maps to a server's counters: each
 * panel reads its region's INFORMATION_SCHEMA view (JOBS_BY_PROJECT or TABLE_STORAGE) in the job location the open
 * chose, and a session with no location reads nothing.
 *
 * One `BigQueryMonitoring` per session holds the session's cache of those reads; the close drops it. The manifest
 * offers six panels (overview, performance, slow queries, active sessions, tables, storage); the indexes panel is not
 * offered, and a request for it is refused by name.
 *
 * A copy of the legacy provider's monitoring (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a), its reads, its
 * caches and its mapping unchanged.
 */
import type {
  ActiveSessionDetails,
  DatabaseOverview,
  HealthInfo,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  PerformanceMetrics,
  SlowQueryStats,
  StorageStats,
  TableStats,
} from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import { QueryError } from "./errors";
import { bigQueryIdentifier, CATALOG_TIMEOUT_MS, deadline } from "./objects";
import type { BigQueryTransport } from "./transport";

const MONITORING_MAX_ENTRIES = 50;
const MONITORING_TTL_MS = 60_000;
/** Storage moves slowly and a project-wide TABLE_STORAGE read can bill a GB or more in a project with many datasets. */
const STORAGE_TTL_MS = 15 * 60_000;
const MONITORING_MAX_ROWS = 1_000;

/** A GoogleSQL string literal: backslash escapes, quote never doubled. */
function bqString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** The health answer: BigQuery reports no server size, cache ratio or sessions of its own. */
export const BIGQUERY_HEALTH: HealthInfo = Object.freeze({
  databaseSize: "N/A",
  cacheHitRatio: "N/A",
  slowQueries: Object.freeze([]),
  activeSessions: Object.freeze([]),
});

/** The panels of one session, over its transport, its project and its job location. */
export class BigQueryMonitoring {
  private readonly cache = new Map<
    string,
    { at: number; ttl: number; rows: Promise<Record<string, unknown>[] | null> }
  >();

  constructor(
    private readonly transport: BigQueryTransport,
    private readonly project: string,
    private readonly location: string | undefined,
  ) {}

  /** Drops every cached read: the session closed. */
  clear(): void {
    this.cache.clear();
  }

  /**
   * One region INFORMATION_SCHEMA read for the monitoring panels, cached (STORAGE_TTL_MS for TABLE_STORAGE, else
   * MONITORING_TTL_MS) since the panel polls every 30 s and each read bills at least 10 MB. A refused read (no
   * bigquery.jobs.listAll, no location) is null.
   */
  private read(view: string, select: (from: string) => string): Promise<Record<string, unknown>[] | null> {
    if (!this.location) return Promise.resolve(null);
    const from = `${bigQueryIdentifier(this.project)}.${bigQueryIdentifier(`region-${this.location.toLowerCase()}`)}.INFORMATION_SCHEMA.${view}`;
    const sql = select(from);
    const hit = this.cache.get(sql);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.rows;
    const rows = this.transport
      .query(sql, {
        jobTimeoutMs: CATALOG_TIMEOUT_MS,
        maxRows: MONITORING_MAX_ROWS,
        location: this.location,
        signal: deadline(CATALOG_TIMEOUT_MS),
      })
      .then((result) => result.rows)
      .catch(() => {
        // Not cached, so the next poll retries.
        if (this.cache.get(sql)?.rows === rows) this.cache.delete(sql);
        return null;
      });
    const now = Date.now();
    for (const [key, entry] of this.cache) if (now - entry.at >= entry.ttl) this.cache.delete(key);
    // Map order is insertion order, so the first key is the oldest.
    while (this.cache.size >= MONITORING_MAX_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(sql, {
      at: now,
      ttl: view === "TABLE_STORAGE" ? STORAGE_TTL_MS : MONITORING_TTL_MS,
      rows,
    });
    return rows;
  }

  /** Tables and logical bytes per dataset: one read serves the overview and the storage panel. */
  private storageBySchema(): Promise<Record<string, unknown>[] | null> {
    return this.read(
      "TABLE_STORAGE",
      (from) =>
        "SELECT table_schema, COUNT(*) AS tables, SUM(total_logical_bytes) AS bytes " +
        `FROM ${from} WHERE project_id = ${bqString(this.project)} AND NOT deleted ` +
        "GROUP BY table_schema ORDER BY bytes DESC",
    );
  }

  async overview(): Promise<DatabaseOverview> {
    const rows = await this.storageBySchema();
    const read = rows !== null;
    const bytes = (rows ?? []).reduce((sum, row) => sum + Number(row.bytes ?? 0), 0);
    return {
      version: `BigQuery${this.location ? ` (${this.location})` : ""}`,
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: read ? formatBytes(bytes) : "N/A",
      ...(read ? { databaseSizeBytes: bytes } : {}),
      tableCount: (rows ?? []).reduce((sum, row) => sum + Number(row.tables ?? 0), 0),
      indexCount: 0,
    };
  }

  /** Over the last hour of query jobs: share answered from cache, and jobs per second. */
  async performance(): Promise<PerformanceMetrics> {
    const [jobs] =
      (await this.read(
        "JOBS_BY_PROJECT",
        (from) =>
          `SELECT COUNT(*) AS total, COUNTIF(cache_hit) AS cached FROM ${from} ` +
          "WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 HOUR) AND job_type = 'QUERY'",
      )) ?? [];
    const total = Number(jobs?.total ?? 0);
    if (!jobs || total === 0) return {};
    return {
      cacheHitRatio: Math.round((Number(jobs.cached) / total) * 1000) / 10,
      queriesPerSecond: Math.round((total / 3600) * 100) / 100,
    };
  }

  /** The last day's query texts by total run time. `rows` is 0: JOBS records bytes and slots, not result rows. */
  async slowQueries(requested: number): Promise<SlowQueryStats[]> {
    const limit = Math.min(Math.max(Math.trunc(requested), 1), 200);
    const rows = await this.read(
      "JOBS_BY_PROJECT",
      (from) =>
        "SELECT query, COUNT(*) AS calls, " +
        "SUM(TIMESTAMP_DIFF(end_time, start_time, MILLISECOND)) AS total_ms, " +
        "MIN(TIMESTAMP_DIFF(end_time, start_time, MILLISECOND)) AS min_ms, " +
        "MAX(TIMESTAMP_DIFF(end_time, start_time, MILLISECOND)) AS max_ms " +
        `FROM ${from} WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 DAY) ` +
        "AND job_type = 'QUERY' AND state = 'DONE' AND statement_type != 'SCRIPT' " +
        `GROUP BY query ORDER BY total_ms DESC LIMIT ${limit}`,
    );
    return (rows ?? []).map((row) => {
      const calls = Number(row.calls);
      const totalTime = Number(row.total_ms ?? 0);
      return {
        query: String(row.query),
        calls,
        totalTime,
        avgTime: calls > 0 ? Math.round(totalTime / calls) : 0,
        minTime: Number(row.min_ms ?? 0),
        maxTime: Number(row.max_ms ?? 0),
        rows: 0,
      };
    });
  }

  /** Jobs still pending or running. */
  async activeSessions(requested: number): Promise<ActiveSessionDetails[]> {
    const limit = Math.min(Math.max(Math.trunc(requested), 1), 500);
    const rows = await this.read(
      "JOBS_BY_PROJECT",
      (from) =>
        "SELECT job_id, user_email, state, query, creation_time, start_time, " +
        "TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), COALESCE(start_time, creation_time), MILLISECOND) AS ms " +
        `FROM ${from} WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 DAY) AND state != 'DONE' ` +
        `ORDER BY creation_time LIMIT ${limit}`,
    );
    return (rows ?? []).map((row) => {
      const durationMs = Number(row.ms ?? 0);
      return {
        pid: String(row.job_id),
        user: String(row.user_email ?? ""),
        database: this.project,
        state: String(row.state).toLowerCase(),
        query: String(row.query ?? ""),
        ...(row.start_time ? { queryStart: new Date(String(row.start_time)) } : {}),
        duration: `${Math.round(durationMs / 1000)}s`,
        durationMs,
      };
    });
  }

  /** Rows and logical bytes per table, largest first. */
  async tables(schema: string | undefined): Promise<TableStats[]> {
    const rows = await this.read(
      "TABLE_STORAGE",
      (from) =>
        "SELECT table_schema, table_name, total_rows, total_logical_bytes " +
        `FROM ${from} WHERE project_id = ${bqString(this.project)} AND NOT deleted` +
        (schema ? ` AND table_schema = ${bqString(schema)}` : "") +
        " ORDER BY total_logical_bytes DESC LIMIT 500",
    );
    return (rows ?? []).map((row) => {
      const bytes = Number(row.total_logical_bytes ?? 0);
      return {
        schemaName: String(row.table_schema),
        tableName: String(row.table_name),
        rowCount: Number(row.total_rows ?? 0),
        totalSize: formatBytes(bytes),
        totalSizeBytes: bytes,
      };
    });
  }

  /** Logical bytes per dataset. */
  async storage(): Promise<StorageStats[]> {
    const rows = await this.storageBySchema();
    return (rows ?? []).map((row) => {
      const bytes = Number(row.bytes ?? 0);
      return {
        name: String(row.table_schema),
        ...(this.location ? { location: this.location } : {}),
        size: formatBytes(bytes),
        sizeBytes: bytes,
      };
    });
  }

  /** One panel, as `monitoring.panel` answers it; the indexes panel, which the manifest does not offer, refused. */
  async panel(request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
    switch (request.panel) {
      case "overview":
        return { overview: await this.overview() };
      case "performance":
        return { performance: await this.performance() };
      case "slowQueries":
        return { slowQueries: await this.slowQueries(request.limit) };
      case "activeSessions":
        return { activeSessions: await this.activeSessions(request.limit) };
      case "tables":
        return { tables: await this.tables(request.schema) };
      case "storage":
        return { storage: await this.storage() };
      case "indexes":
        throw new QueryError(`BigQuery has no monitoring panel "${request.panel}"`);
    }
  }
}
