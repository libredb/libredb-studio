/**
 * SQLite's health and monitoring readings: the overview, the table and index panels, the storage panel and the health
 * answer, each read through the session's handle, ported from the legacy provider with its measurements.
 *
 * - The database's size is `page_count * page_size`, for a file and for `:memory:` alike, never the file on disk: in WAL
 *   journal mode a write lands in the `-wal` and reaches the main file only at a checkpoint, so the main file alone
 *   undercounted (measured on SQLite 3.53.0: a 4 KB main file beside a 104 KB `-wal`), and main plus `-wal` overcounts.
 *   A size that could not be read is absent ("N/A"), never 0, which claims an empty database.
 * - Per-table bytes come from `dbstat`, a compile-time option (SQLITE_ENABLE_DBSTAT_VTAB) whose presence is a property
 *   of the build behind the driver; a build without it answers no byte figure at all rather than an estimate.
 * - SQLite's cache hit and miss counters live behind the C API (`sqlite3_db_status()`), and node:sqlite surfaces none,
 *   so no ratio is answered.
 */
import type { DatabaseOverview, HealthInfo, IndexStats, StorageStats, TableStats } from "@libredb/provider-sdk/calls";
import { identifierDoubleQuoted } from "@libredb/provider-sdk/sql";
import { formatBytes } from "@libredb/provider-sdk/values";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseSqliteIndexDdl } from "./ddl";
import type { SQLiteHandle } from "./handle";

/** The health answer's cache hit ratio where none is measured: Studio's own word for that absence, copied. */
const CACHE_HIT_RATIO_UNAVAILABLE = "N/A";

// Hoisted to module scope on purpose: bun's coverage reports the interior lines of a multi-line template literal in a
// function body as 0-hit in any process that does not call the function.
const DB_SIZE_SQL = `
          SELECT (page_count * page_size) as size
          FROM pragma_page_count(), pragma_page_size()
        `;

const TABLE_COUNT_SQL = `
      SELECT COUNT(*) as count FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    `;

const INDEX_COUNT_SQL = `
      SELECT COUNT(*) as count FROM sqlite_master
      WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
    `;

const STATS_TABLES_SQL = `
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `;

// Per-object page bytes, the only per-table size SQLite publishes; it scans the whole database file, which is
// acceptable on the monitoring tab and why nothing else calls it.
const DBSTAT_SIZES_SQL = `
      SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name
    `;

// Every index and its table, NOT filtered by name: an implicit `sqlite_autoindex_*` occupies real pages and belongs in
// its table's index bytes, though it is not listed on its own.
const DBSTAT_INDEX_OWNERS_SQL = `
      SELECT name, tbl_name FROM sqlite_master WHERE type = 'index'
    `;

const STATS_INDEXES_SQL = `
      SELECT name, tbl_name, sql FROM sqlite_master
      WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
      ORDER BY tbl_name, name
    `;

/** What a reading needs of the session: its handle and the file it opened (`:memory:` for an in-memory database). */
export interface SQLiteReadingSession {
  readonly handle: SQLiteHandle;
  readonly dbPath: string;
}

/** The database's size in bytes, or absent when it genuinely cannot be read. */
async function readDatabaseSizeBytes(handle: SQLiteHandle): Promise<number | undefined> {
  try {
    const result = (await handle.get(DB_SIZE_SQL)) as { size?: unknown } | null;
    // A type check, not `|| 0`: a measured zero is kept, and no row or no `size` is absent.
    return typeof result?.size === "number" ? result.size : undefined;
  } catch {
    return undefined;
  }
}

/** The health answer: the size, the integrity check's verdict and the journal mode, and the one session. */
export async function readHealth({ handle, dbPath }: SQLiteReadingSession, pid: number): Promise<HealthInfo> {
  const sizeBytes = await readDatabaseSizeBytes(handle);
  let isHealthy: boolean;
  try {
    const integrity = (await handle.get("PRAGMA integrity_check")) as { integrity_check?: unknown } | null;
    isHealthy = integrity?.integrity_check === "ok";
  } catch {
    isHealthy = false;
  }
  let journalMode = "unknown";
  try {
    const journal = (await handle.get("PRAGMA journal_mode")) as { journal_mode?: unknown } | null;
    if (typeof journal?.journal_mode === "string" && journal.journal_mode !== "") journalMode = journal.journal_mode;
  } catch {
    // The journal mode is a label on the health card; a read that failed leaves it "unknown".
  }
  return {
    activeConnections: 1,
    databaseSize: sizeBytes === undefined ? "N/A" : formatBytes(sizeBytes),
    cacheHitRatio: CACHE_HIT_RATIO_UNAVAILABLE,
    slowQueries: [
      { query: `Integrity: ${isHealthy ? "OK" : "FAILED"}`, calls: 0, avgTime: "N/A" },
      { query: `Journal Mode: ${journalMode}`, calls: 0, avgTime: "N/A" },
    ],
    activeSessions: [
      { pid, user: "sqlite", database: path.basename(dbPath), state: "active", query: "", duration: "N/A" },
    ],
  };
}

/** A count a statement answered, or 0 where it answered none. */
function countOf(row: unknown): number {
  const count = (row as { count?: unknown } | null)?.count;
  return typeof count === "number" ? count : 0;
}

/** The overview panel. */
export async function readOverview(handle: SQLiteHandle): Promise<DatabaseOverview> {
  const versionRow = (await handle.get("SELECT sqlite_version() as version")) as { version?: unknown } | null;
  const version = `SQLite ${typeof versionRow?.version === "string" ? versionRow.version : "Unknown"}`;
  const sizeBytes = await readDatabaseSizeBytes(handle);
  return {
    version,
    uptime: "N/A",
    activeConnections: 1,
    maxConnections: 1,
    databaseSize: sizeBytes === undefined ? "N/A" : formatBytes(sizeBytes),
    ...(sizeBytes === undefined ? {} : { databaseSizeBytes: sizeBytes }),
    tableCount: countOf(await handle.get(TABLE_COUNT_SQL)),
    indexCount: countOf(await handle.get(INDEX_COUNT_SQL)),
  };
}

/** One table's measured page bytes, split between its own b-tree and its indexes. */
export interface SQLiteTableSizeBytes {
  tableSizeBytes: number;
  indexSizeBytes: number;
}

/** Turn the two `dbstat` reads into per-table sizes: an index's pages land on its table. */
function buildDbstatSizes(
  pages: readonly { name: string; bytes: unknown }[],
  owners: readonly { name: string; tbl_name: string }[],
): Map<string, SQLiteTableSizeBytes> {
  const bytesByObject = new Map(pages.map((page) => [page.name, Number(page.bytes) || 0]));
  const indexNames = new Set(owners.map((owner) => owner.name));
  const sizes = new Map<string, SQLiteTableSizeBytes>();
  const entryFor = (tableName: string): SQLiteTableSizeBytes => {
    const existing = sizes.get(tableName);
    if (existing) return existing;
    const created = { tableSizeBytes: 0, indexSizeBytes: 0 };
    sizes.set(tableName, created);
    return created;
  };
  for (const owner of owners) entryFor(owner.tbl_name).indexSizeBytes += bytesByObject.get(owner.name) ?? 0;
  for (const [name, bytes] of bytesByObject) {
    if (!indexNames.has(name)) entryFor(name).tableSizeBytes += bytes;
  }
  return sizes;
}

/** Per-table page bytes from `dbstat`, or null when this build has no such table. */
async function readDbstatSizes(handle: SQLiteHandle): Promise<Map<string, SQLiteTableSizeBytes> | null> {
  let pages: { name: string; bytes: unknown }[];
  try {
    pages = (await handle.all(DBSTAT_SIZES_SQL)) as { name: string; bytes: unknown }[];
  } catch {
    return null;
  }
  const owners = (await handle.all(DBSTAT_INDEX_OWNERS_SQL)) as { name: string; tbl_name: string }[];
  return buildDbstatSizes(pages, owners);
}

/**
 * One table's stats row. Where the build publishes no page bytes the byte fields are OMITTED rather than zeroed, and
 * the required total carries the "N/A" / 0 placeholder, which the Storage tab keys off the absent `tableSizeBytes`.
 */
export function buildTableStats(tableName: string, rowCount: number, size: SQLiteTableSizeBytes | null): TableStats {
  if (!size) return { schemaName: "main", tableName, rowCount, totalSize: "N/A", totalSizeBytes: 0 };
  const totalSizeBytes = size.tableSizeBytes + size.indexSizeBytes;
  return {
    schemaName: "main",
    tableName,
    rowCount,
    tableSize: formatBytes(size.tableSizeBytes),
    tableSizeBytes: size.tableSizeBytes,
    indexSize: formatBytes(size.indexSizeBytes),
    indexSizeBytes: size.indexSizeBytes,
    totalSize: formatBytes(totalSizeBytes),
    totalSizeBytes,
  };
}

/** The tables panel: each table's row count and, where `dbstat` answers, its bytes; one `dbstat` scan per call. */
export async function readTableStats(handle: SQLiteHandle): Promise<TableStats[]> {
  const tables = (await handle.all(STATS_TABLES_SQL)) as { name: string }[];
  const sizes = await readDbstatSizes(handle);
  const stats: TableStats[] = [];
  for (const { name } of tables) {
    const rowCount = countOf(await handle.get(`SELECT COUNT(*) as count FROM ${identifierDoubleQuoted(name)}`));
    stats.push(buildTableStats(name, rowCount, sizes?.get(name) ?? null));
  }
  return stats;
}

/** The indexes panel: each user index's columns and uniqueness; SQLite publishes no per-index size or scan count. */
export async function readIndexStats(handle: SQLiteHandle): Promise<IndexStats[]> {
  const indexes = (await handle.all(STATS_INDEXES_SQL)) as { name: string; tbl_name: string; sql: string | null }[];
  const stats: IndexStats[] = [];
  for (const { name: indexName, tbl_name: tableName, sql } of indexes) {
    const columns = (await handle.all(`PRAGMA index_info(${identifierDoubleQuoted(indexName)})`)) as {
      seqno: number;
      name: string | null;
    }[];
    const list = (await handle.all(`PRAGMA index_list(${identifierDoubleQuoted(tableName)})`)) as {
      name: string;
      unique: number;
    }[];
    stats.push({
      schemaName: "main",
      tableName,
      indexName,
      columns: keyColumns(columns, sql),
      isUnique: list.find((entry) => entry.name === indexName)?.unique === 1,
      isPrimary: false,
      indexSize: "N/A",
      scans: 0,
    });
  }
  return stats;
}

/**
 * An index's keys as text. `PRAGMA index_info` publishes a NULL name for a key that is an expression or the rowid; such
 * a key is answered as the stored `CREATE INDEX` writes it at the same position, so `total * 2` is listed rather than
 * dropped or sent as a null the contract refuses. A key the stored text does not spell is left out, as the object
 * tree's index columns leave it.
 */
function keyColumns(columns: readonly { seqno: number; name: string | null }[], sql: string | null): string[] {
  const written = sql === null ? null : parseSqliteIndexDdl(sql);
  return columns.flatMap((column) => {
    if (column.name !== null) return [column.name];
    const term = written?.columns[column.seqno];
    return term === undefined ? [] : [term];
  });
}

/** A file's size, or absent where it is not there. */
function fileSize(filePath: string): number | undefined {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return undefined;
  }
}

/** The storage panel: the main database, and its `-wal` and `-shm` files where they exist. */
export async function readStorageStats({ handle, dbPath }: SQLiteReadingSession): Promise<StorageStats[]> {
  const memory = dbPath === ":memory:";
  const mainSizeBytes = memory ? await readDatabaseSizeBytes(handle) : fileSize(dbPath);
  const stats: StorageStats[] = [
    {
      name: "Main Database",
      location: memory ? ":memory:" : path.basename(dbPath),
      size: mainSizeBytes === undefined ? "N/A" : formatBytes(mainSizeBytes),
      sizeBytes: mainSizeBytes ?? 0,
    },
  ];
  if (memory) return stats;
  const walBytes = fileSize(`${dbPath}-wal`);
  if (walBytes !== undefined) {
    stats.push({
      name: "WAL",
      location: path.basename(`${dbPath}-wal`),
      size: formatBytes(walBytes),
      sizeBytes: walBytes,
      walSize: formatBytes(walBytes),
      walSizeBytes: walBytes,
    });
  }
  const shmBytes = fileSize(`${dbPath}-shm`);
  if (shmBytes !== undefined) {
    stats.push({
      name: "Shared Memory",
      location: path.basename(`${dbPath}-shm`),
      size: formatBytes(shmBytes),
      sizeBytes: shmBytes,
    });
  }
  return stats;
}
