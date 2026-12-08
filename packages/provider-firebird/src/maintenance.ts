/**
 * Firebird's maintenance: the two operations the manifest lists, each run through a `CatalogReader` (./objects), so a
 * test drives every arm without a driver. Each statement the reader sends runs in a transaction of its own, committed
 * once it answered.
 *
 * `analyze` recomputes the selectivity of each active index of one table, which the optimizer reads to choose its
 * plans, one `SET STATISTICS INDEX` statement per index, in the order of their names. Firebird has no statement that
 * does so for a whole table, and an inactive index has no selectivity to set. The table is looked up first among the
 * user's tables, so a name no table holds, a view and a system table are refused by name before anything is sent.
 *
 * `kill` ends one attachment by deleting its row from `MON$ATTACHMENTS`: Firebird cancels the statement it runs,
 * rolls back its open transactions and closes it. The target is the attachment's id, as the active sessions panel
 * answers it (./monitoring). The attachment is looked up first, so one the user cannot see (a user who holds neither
 * the database's ownership nor `MON_ANY_ATTACHMENT` sees only their own), one of the engine's own workers, and the
 * attachment the lookup itself runs on are each refused by name; the delete states the last two again, so it never
 * reaches them whichever attachment of the pool it runs on.
 *
 * Firebird has no container level, so a request naming a container is refused, never read as the database.
 */
import type { MaintenanceRunAnswer, MaintenanceRunRequest } from "@libredb/provider-sdk/calls";
import { identifierDoubleQuoted } from "@libredb/provider-sdk/sql";
import { catalogName } from "./catalog";
import { ConfigError, QueryError } from "./errors";
import type { CatalogReader } from "./objects";

/** The most bytes a BLOB of a maintenance read holds: none of its statements reads one. */
const MAINTENANCE_BYTE_LIMIT = 4096;

/**
 * The user's table the one bound value names, one row per active index of it by name, and one row with no index
 * where it has none; no row where the user holds no table of that name.
 */
export const TABLE_INDEXES_STATEMENT =
  "SELECT r.RDB$RELATION_NAME AS TABLE_NAME, i.RDB$INDEX_NAME AS INDEX_NAME FROM RDB$RELATIONS r " +
  "LEFT JOIN RDB$INDICES i ON i.RDB$RELATION_NAME = r.RDB$RELATION_NAME AND COALESCE(i.RDB$INDEX_INACTIVE, 0) = 0 " +
  "WHERE r.RDB$RELATION_NAME = ? AND r.RDB$VIEW_BLR IS NULL AND COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 " +
  "ORDER BY i.RDB$INDEX_NAME";

/** The statement that recomputes the selectivity of the index `name`, its name always quoted. */
export function setStatisticsStatement(name: string): string {
  return `SET STATISTICS INDEX ${identifierDoubleQuoted(name)}`;
}

/** The attachment the one bound id names, as the user sees it: whether it is an engine's worker or the reader's own. */
export const ATTACHMENT_STATEMENT =
  "SELECT COALESCE(a.MON$SYSTEM_FLAG, 0) AS SYSTEM_FLAG, IIF(a.MON$ATTACHMENT_ID = CURRENT_CONNECTION, 1, 0) AS OWN " +
  "FROM MON$ATTACHMENTS a WHERE a.MON$ATTACHMENT_ID = ?";

/** The end of the attachment the one bound id names, never an engine's worker or the attachment the delete runs on. */
export const END_ATTACHMENT_STATEMENT =
  "DELETE FROM MON$ATTACHMENTS WHERE MON$ATTACHMENT_ID = ? AND MON$ATTACHMENT_ID <> CURRENT_CONNECTION " +
  "AND COALESCE(MON$SYSTEM_FLAG, 0) = 0";

/** An attachment id as the active sessions panel answers it: the digits of a positive integer. */
const ATTACHMENT_ID = /^[1-9]\d*$/;

/**
 * Refuses a request that names a container.
 *
 * @throws {ConfigError} Naming the container.
 */
function refuseContainer(request: MaintenanceRunRequest): void {
  if (request.container !== undefined && request.container !== "") {
    throw new ConfigError(
      `Firebird has no container level, so maintenance names none; received "${request.container}".`,
    );
  }
}

async function analyze(read: CatalogReader, table: string | undefined): Promise<string> {
  if (table === undefined || table === "") throw new ConfigError("Set Index Statistics needs the table it runs on.");
  const rows = await read(TABLE_INDEXES_STATEMENT, [table], MAINTENANCE_BYTE_LIMIT);
  if (rows.length === 0) throw new QueryError(`Firebird holds no table of the user's named ${table}.`);
  const indexes = rows.flatMap((row) => (row.INDEX_NAME === null ? [] : [catalogName(row.INDEX_NAME)]));
  if (indexes.length === 0) return `${table} has no index, so no statistics were set.`;
  for (const index of indexes) {
    // oxlint-disable-next-line no-await-in-loop -- one index at a time: each statement is one change, committed alone.
    await read(setStatisticsStatement(index), [], MAINTENANCE_BYTE_LIMIT);
  }
  return `Set the statistics of ${indexes.length} ${indexes.length === 1 ? "index" : "indexes"} of ${table}.`;
}

async function kill(read: CatalogReader, target: string | undefined): Promise<string> {
  if (target === undefined || !ATTACHMENT_ID.test(target)) {
    throw new ConfigError(`An attachment is ended by its id, a positive integer; received "${target ?? ""}".`);
  }
  const [row] = await read(ATTACHMENT_STATEMENT, [target], MAINTENANCE_BYTE_LIMIT);
  if (row === undefined) throw new QueryError(`Firebird shows this user no attachment ${target}.`);
  if (row.SYSTEM_FLAG !== 0)
    throw new QueryError(`Attachment ${target} is one of Firebird's own workers, which is not ended.`);
  if (row.OWN !== 0) throw new QueryError(`Attachment ${target} is the one this read runs on, which is not ended.`);
  await read(END_ATTACHMENT_STATEMENT, [target], MAINTENANCE_BYTE_LIMIT);
  return `Ended attachment ${target}; Firebird rolls back its open transactions.`;
}

/**
 * Runs the operation `request` names through `read`, answering how long it ran and what it did.
 *
 * @throws {ConfigError} For a request naming a container, or a target in no form the operation takes, before anything
 *   is read.
 * @throws {QueryError} For an operation Firebird does not list, before anything is read, and for a target the check
 *   refuses, before anything is changed.
 */
export async function runMaintenance(
  read: CatalogReader,
  request: MaintenanceRunRequest,
): Promise<MaintenanceRunAnswer> {
  const started = performance.now();
  refuseContainer(request);
  let message: string;
  switch (request.operation) {
    case "analyze":
      message = await analyze(read, request.target);
      break;
    case "kill":
      message = await kill(read, request.target);
      break;
    default:
      throw new QueryError(`Firebird lists no maintenance operation ${request.operation}.`);
  }
  return { success: true, executionTime: Math.round(performance.now() - started), message };
}
