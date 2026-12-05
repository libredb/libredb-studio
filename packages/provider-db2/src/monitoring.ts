/**
 * Db2's monitoring panels, deliberately neutral in this version (#786).
 *
 * Three readings are taken, all from places a plain user may read: the server's version, how
 * many tables and indexes the catalog holds, and the list of user tables with their catalog row
 * counts. Everything else answers its type's "not measured" shape: no session, statement or
 * storage reading is taken, so none is reported, and the labels tell the Queries and Sessions
 * tabs to say so rather than to suggest a server setting.
 *
 * `serverInfo()` is never used for the version: db2-node 1.0.24 answers it with the server class
 * `QDB2/LINUXX8664` and the release code `SQL12010` (1.0.22 answered the instance name, K13),
 * neither of which is the `DB2 v12.1.0.0` a reader expects.
 */

import type { DatabaseOverview, HealthInfo, TableStats } from "@libredb/provider-sdk/calls";

/**
 * What an unavailable cache hit ratio is called on screen: a copy of Studio's constant
 * (`CACHE_HIT_RATIO_UNAVAILABLE` in src/lib/monitoring-cache-ratio.ts at 367669a4c), which the package holds since it
 * imports nothing from Studio.
 */
const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

/** Runs one catalog statement and answers its rows. */
export type Db2RowReader = (sql: string) => Promise<Record<string, unknown>[]>;

/** Answers `DB2 v12.1.0.0` (measured). */
export const VERSION_SQL = `SELECT SERVICE_LEVEL FROM SYSIBMADM.ENV_INST_INFO`;

export const OBJECT_COUNTS_SQL = `SELECT (SELECT COUNT(*) FROM SYSCAT.TABLES WHERE TYPE = 'T') AS TABLE_COUNT,
       (SELECT COUNT(*) FROM SYSCAT.INDEXES) AS INDEX_COUNT
FROM SYSIBM.SYSDUMMY1`;

/** The version the server reports, or `Unknown` when the read is refused or answers nothing. */
async function readVersion(read: Db2RowReader): Promise<string> {
  try {
    const level = (await read(VERSION_SQL))[0]?.SERVICE_LEVEL;
    return typeof level === "string" && level !== "" ? level : "Unknown";
  } catch {
    // SYSIBMADM views can be revoked from PUBLIC; the version is then not known, and is not invented.
    return "Unknown";
  }
}

/**
 * The two catalog counts. A refused read leaves both at 0, which is the shape `DatabaseOverview`
 * requires and Oracle's precedent for the same refusal; a 0 the catalog answered is a real 0.
 */
async function readObjectCounts(read: Db2RowReader): Promise<{ tableCount: number; indexCount: number }> {
  try {
    const row = (await read(OBJECT_COUNTS_SQL))[0];
    return { tableCount: Number(row?.TABLE_COUNT ?? 0), indexCount: Number(row?.INDEX_COUNT ?? 0) };
  } catch {
    return { tableCount: 0, indexCount: 0 };
  }
}

export async function readOverview(read: Db2RowReader): Promise<DatabaseOverview> {
  const version = await readVersion(read);
  const counts = await readObjectCounts(read);
  return { version, uptime: "N/A", maxConnections: 0, databaseSize: "N/A", ...counts };
}

/** Nothing measured: no connection count, no size, no cache ratio, no list. */
export function neutralHealth(): HealthInfo {
  return { databaseSize: "N/A", cacheHitRatio: CACHE_HIT_RATIO_UNAVAILABLE, slowQueries: [], activeSessions: [] };
}

/**
 * Every user table and materialized query table, with its catalog row count.
 *
 * The list is what the per-table maintenance controls hang on: Run Statistics and Reorganize
 * Table are run from a row of the admin Operations list and the monitoring Tables panel, and an
 * empty list left both unreachable from the object tree's deep link. The types are the two
 * `MAINTAINED_TABLE_TYPES` in `maintenance.ts`, and the schemas are the ones `CONTAINERS_SQL`
 * lists. Names are read as HEX, like every catalog name (`catalog.ts` says why).
 */
export const TABLE_STATS_SQL = `SELECT HEX(RTRIM(TABSCHEMA)) AS SCHEMA_HEX, HEX(TABNAME) AS NAME_HEX, CARD
FROM SYSCAT.TABLES
WHERE TYPE IN ('T', 'S') AND TABSCHEMA NOT LIKE 'SYS%' AND TABSCHEMA NOT IN ('NULLID', 'SQLJ')
ORDER BY TABSCHEMA, TABNAME`;

/**
 * One decoded `TABLE_STATS_SQL` row. `CARD` is -1 until RUNSTATS has run on the table and reads
 * as 0 then, the way Oracle's provider reads a NULL `NUM_ROWS`, because `rowCount` is required.
 * The catalog holds no size this provider reads, so the size is "N/A" with 0 bytes, the SQLite
 * shape for a size that is not published.
 */
export function tableStatsRow(row: Record<string, unknown>): TableStats {
  const card = Number(row.CARD);
  return {
    schemaName: String(row.SCHEMA),
    tableName: String(row.NAME),
    rowCount: card >= 0 ? card : 0,
    totalSize: "N/A",
    totalSizeBytes: 0,
  };
}
