/**
 * Firebird's monitoring panels: the ones its monitoring tables (`MON$DATABASE`, `MON$IO_STATS`, `MON$ATTACHMENTS`,
 * `MON$STATEMENTS`) answer in the SDK's shapes, each read by one statement through a `CatalogReader` (./objects), so a
 * test drives every arm without a driver.
 *
 * WHAT IS READ. The overview: the engine's version, the database's size (its allocated pages times the page size, the
 * size of its file), and how many tables and indexes of the user's it holds. The performance panel: the cache hit ratio,
 * the share of the database's page fetches the page cache answered without a read from disk, counted since the
 * database was opened. The active sessions panel: each attachment, with its user, its client process and address, its
 * state, and the statement it runs where it runs one, the oldest active one where it runs several.
 *
 * WHAT IS LEFT OUT. Firebird publishes no server start, so the overview's uptime is "N/A", and no connection ceiling,
 * so its `maxConnections` is 0, the shape's word for none published. A user who holds neither the database's ownership
 * nor the `MON_ANY_ATTACHMENT` privilege sees only their own attachments in `MON$ATTACHMENTS`, so the overview states
 * no count of open connections, which would then be a floor read as a total, and the active sessions panel lists the
 * attachments the user can see. The slow queries panel needs a statement history, which Firebird keeps only in a trace
 * session; the table and index panels need a size and a scan count per object, which the monitoring tables do not
 * hold; the storage panel would repeat the overview's one file. Each of those four is not offered, and a request for one
 * is refused by name.
 *
 * Each duration is measured on the server, from the statement's start, or the attachment's where it runs none, to the
 * server's own clock, so the client's clock never enters it. A figure the server answered in no whole number's form is
 * raised, naming its column, never read as 0.
 */
import type {
  ActiveSessionDetails,
  DatabaseOverview,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  PerformanceMetrics,
} from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import { catalogName, listingStatement } from "./catalog";
import { QueryError } from "./errors";
import type { CatalogReader } from "./objects";

/** What the overview answers where Firebird publishes no figure. */
const NOT_PUBLISHED = "N/A";

/** The most characters of a running statement's text the active sessions panel reads. */
const QUERY_CHARACTERS = 4000;

/** The most bytes a panel's read holds in a BLOB: the statement text's characters of at most four UTF-8 bytes each. */
const PANEL_BYTE_LIMIT = QUERY_CHARACTERS * 4;

/** The version, the file's size, and the user's tables and indexes, in one row of `MON$DATABASE`. */
export const OVERVIEW_STATEMENT =
  "SELECT rdb$get_context('SYSTEM', 'ENGINE_VERSION') AS VERSION, d.MON$PAGES * d.MON$PAGE_SIZE AS SIZE_BYTES, " +
  `(SELECT COUNT(*) FROM (${listingStatement("table")}) l) AS TABLE_COUNT, ` +
  "(SELECT COUNT(*) FROM RDB$INDICES i WHERE COALESCE(i.RDB$SYSTEM_FLAG, 0) = 0) AS INDEX_COUNT FROM MON$DATABASE d";

/** The database's page fetches and the reads from disk among them, from its row of `MON$IO_STATS`. */
export const PERFORMANCE_STATEMENT =
  "SELECT io.MON$PAGE_FETCHES AS PAGE_FETCHES, io.MON$PAGE_READS AS PAGE_READS " +
  "FROM MON$DATABASE d JOIN MON$IO_STATS io ON io.MON$STAT_ID = d.MON$STAT_ID";

/**
 * Each attachment the user can see, by its id, with the oldest statement it runs (`MON$STATE` 1), at most as many as
 * the one bound value. Firebird 4 and later answer `DATEDIFF` in milliseconds as a NUMERIC(18,1), so the duration is
 * cast to a BIGINT in the statement: the server states the whole milliseconds, and the reader keeps refusing any figure
 * that is no whole number.
 */
export const ACTIVE_SESSIONS_STATEMENT =
  "WITH RUNNING AS (SELECT s.MON$ATTACHMENT_ID AS ATTACHMENT_ID, MIN(s.MON$STATEMENT_ID) AS STATEMENT_ID " +
  "FROM MON$STATEMENTS s WHERE s.MON$STATE = 1 GROUP BY s.MON$ATTACHMENT_ID) " +
  "SELECT a.MON$ATTACHMENT_ID AS ID, a.MON$USER AS USER_NAME, a.MON$ATTACHMENT_NAME AS DATABASE_NAME, " +
  "a.MON$REMOTE_PROCESS AS PROCESS, a.MON$REMOTE_ADDRESS AS ADDRESS, a.MON$STATE AS STATE, " +
  "COALESCE(a.MON$SYSTEM_FLAG, 0) AS SYSTEM_FLAG, IIF(a.MON$ATTACHMENT_ID = CURRENT_CONNECTION, 1, 0) AS OWN, " +
  `SUBSTRING(s.MON$SQL_TEXT FROM 1 FOR ${QUERY_CHARACTERS}) AS QUERY, s.MON$TIMESTAMP AS QUERY_START, ` +
  "CAST(DATEDIFF(MILLISECOND FROM COALESCE(s.MON$TIMESTAMP, a.MON$TIMESTAMP) TO CURRENT_TIMESTAMP) AS BIGINT) AS DURATION_MS " +
  "FROM MON$ATTACHMENTS a LEFT JOIN RUNNING r ON r.ATTACHMENT_ID = a.MON$ATTACHMENT_ID " +
  "LEFT JOIN MON$STATEMENTS s ON s.MON$STATEMENT_ID = r.STATEMENT_ID ORDER BY a.MON$ATTACHMENT_ID ROWS ?";

/** An attachment's `MON$STATE`, by its value: the only two Firebird defines. */
const ATTACHMENT_STATES: ReadonlyMap<number, "idle" | "active"> = new Map([
  [0, "idle"],
  [1, "active"],
]);

/**
 * `value`, a whole number the server answered as a number or, for a BIGINT, as its digits.
 *
 * @throws {QueryError} Naming `column`, for any other value.
 */
function wholeNumber(value: unknown, column: string): number {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) {
    throw new QueryError(`Firebird answered ${column} as ${String(value)}, which is no whole number.`);
  }
  return number;
}

/**
 * `value`, a text the server answered, or null where it answered none.
 *
 * @throws {QueryError} Naming `column`, for any other value.
 */
function textOf(value: unknown, column: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    throw new QueryError(`Firebird answered ${column} as ${String(value)}, which is no text.`);
  return value;
}

/**
 * The one row `statement` answers.
 *
 * @throws {QueryError} Naming the panel, where it answers none.
 */
async function oneRow(
  read: CatalogReader,
  statement: string,
  panel: string,
): Promise<Readonly<Record<string, unknown>>> {
  const [row] = await read(statement, [], PANEL_BYTE_LIMIT);
  if (row === undefined) throw new QueryError(`Firebird answered no row for the ${panel} panel.`);
  return row;
}

async function overview(read: CatalogReader): Promise<DatabaseOverview> {
  const row = await oneRow(read, OVERVIEW_STATEMENT, "overview");
  const version = textOf(row.VERSION, "VERSION");
  if (version === null) throw new QueryError("Firebird answered no engine version for its system context.");
  const sizeBytes = wholeNumber(row.SIZE_BYTES, "SIZE_BYTES");
  return {
    version,
    uptime: NOT_PUBLISHED,
    maxConnections: 0,
    databaseSize: formatBytes(sizeBytes),
    databaseSizeBytes: sizeBytes,
    tableCount: wholeNumber(row.TABLE_COUNT, "TABLE_COUNT"),
    indexCount: wholeNumber(row.INDEX_COUNT, "INDEX_COUNT"),
  };
}

async function performance(read: CatalogReader): Promise<PerformanceMetrics> {
  const row = await oneRow(read, PERFORMANCE_STATEMENT, "performance");
  const fetches = wholeNumber(row.PAGE_FETCHES, "PAGE_FETCHES");
  const reads = wholeNumber(row.PAGE_READS, "PAGE_READS");
  // No fetch yet measures no ratio: the figure is left out rather than drawn as 0 or 100.
  if (fetches === 0) return {};
  return { cacheHitRatio: Math.round(((fetches - reads) / fetches) * 10_000) / 100 };
}

/** A duration of `ms` milliseconds as display text: `1.2s` under a minute, `1m 5s` and `2h 0m 5s` above it. */
function elapsed(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 100) / 10}s`;
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = `${minutes}m ${seconds % 60}s`;
  return hours > 0 ? `${hours}h ${rest}` : rest;
}

/** One attachment's row as the panel's session. */
function sessionOf(row: Readonly<Record<string, unknown>>): ActiveSessionDetails {
  const pid = textOf(row.ID, "ID") ?? "";
  if (!/^\d+$/.test(pid))
    throw new QueryError(`Firebird answered the attachment id ${String(row.ID)}, which is no id.`);
  const stateValue = row.STATE;
  const state = typeof stateValue === "number" ? ATTACHMENT_STATES.get(stateValue) : undefined;
  if (state === undefined) {
    throw new QueryError(
      `Firebird answered the attachment state ${String(stateValue)}, which Firebird defines none of.`,
    );
  }
  const queryStart = row.QUERY_START;
  if (queryStart !== null && queryStart !== undefined && !(queryStart instanceof Date)) {
    throw new QueryError(`Firebird answered QUERY_START as ${String(queryStart)}, which is no time.`);
  }
  const applicationName = textOf(row.PROCESS, "PROCESS");
  const clientAddr = textOf(row.ADDRESS, "ADDRESS");
  const durationMs = wholeNumber(row.DURATION_MS, "DURATION_MS");
  return {
    pid,
    user: catalogName(row.USER_NAME),
    database: textOf(row.DATABASE_NAME, "DATABASE_NAME") ?? "",
    ...(applicationName === null ? {} : { applicationName }),
    ...(clientAddr === null ? {} : { clientAddr }),
    state,
    activity: state,
    query: textOf(row.QUERY, "QUERY") ?? "",
    ...(queryStart instanceof Date ? { queryStart } : {}),
    duration: elapsed(durationMs),
    durationMs,
    // The engine's own workers cannot be ended, and ending the panel's own attachment would end the read itself.
    terminable: wholeNumber(row.SYSTEM_FLAG, "SYSTEM_FLAG") === 0 && wholeNumber(row.OWN, "OWN") === 0,
  };
}

async function activeSessions(read: CatalogReader, limit: number): Promise<ActiveSessionDetails[]> {
  const rows = await read(ACTIVE_SESSIONS_STATEMENT, [limit], PANEL_BYTE_LIMIT);
  return rows.map(sessionOf);
}

/**
 * The panel `request` names, read through `read`.
 *
 * @throws {QueryError} For a panel the monitoring tables do not answer, before anything is read, and for a row in no
 *   form the panel reads.
 */
export async function readPanel(read: CatalogReader, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await overview(read) };
    case "performance":
      return { performance: await performance(read) };
    case "activeSessions":
      return { activeSessions: await activeSessions(read, request.limit) };
    case "slowQueries":
    case "tables":
    case "indexes":
    case "storage":
      throw new QueryError(`Firebird's monitoring tables answer no ${request.panel} panel.`);
  }
}
