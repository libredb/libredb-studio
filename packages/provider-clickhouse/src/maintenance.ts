/**
 * The three maintenance operations ClickHouse has, and an honest refusal for the rest: `optimize` merges one table's
 * parts, `analyze` reports the part statistics ClickHouse keeps instead of computing new ones, and `kill` stops one
 * running query by its id.
 *
 * Every name this module writes into a statement is quoted here, by ClickHouse's own rule (`quoteIdentifier`), never
 * by the double-quote form Studio's SQL writing serves for the engine: on ClickHouse a backslash inside a quoted
 * identifier is an escape, so a quote that only doubles the quote character leaves a name ending in a backslash able
 * to swallow its closing quote. A value reaches a statement only as a string literal (`literal`).
 */
import type { MaintenanceRunAnswer, MaintenanceRunRequest } from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import { ClickHouseQueryError } from "./errors";
import { asNumber, monitoringOptions } from "./monitoring";
import { literal } from "./objects";
import type { ClickHouseQueryOptions, ClickHouseQueryResult } from "./transport";

/** Runs one statement and answers it, or throws the provider's own mapping of the failure. */
export type MaintenanceExecute = (sql: string, options?: ClickHouseQueryOptions) => Promise<ClickHouseQueryResult>;

/** Part statistics of one table, which is what `analyze` reports. */
const PART_SUMMARY_SELECT_SQL = [
  "SELECT count() AS partCount, sum(rows) AS rowCount, sum(bytes_on_disk) AS totalBytes",
  "FROM system.parts",
  "WHERE active AND",
].join(" ");

/**
 * A double-quoted identifier, with the BACKSLASH escaped before the quote.
 *
 * On this engine a backslash inside a quoted identifier is processed as an ESCAPE - measured: a table created as
 * `"x\\"` stores `hex(name) = 785C`, exactly one trailing backslash, and a name ending in one therefore SWALLOWS its own
 * closing quote while the parser keeps reading into whatever the name was followed by. Over a maintenance target that
 * is statement injection rather than a quoting inconvenience: a container of `x\\` written with a quote that only
 * doubles the quote character turns the target that follows into more statement text.
 *
 * The ORDER is the one `literal()` in `objects.ts` uses, and it is forced: doubling the quote first would leave the
 * backslash that precedes the original quote looking like an escape of the quote's own doubled pair.
 */
export function quoteIdentifier(identifier: string): string {
  const escaped = identifier.replace(/\\/g, "\\\\").replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * `database.table` when the target names one, otherwise the pinned database. The same limitation as every engine that
 * reads a dotted target: a dot inside a name cannot be told apart from the separator.
 */
function splitTarget(target: string, pinnedDatabase: string): [database: string, table: string] {
  const separator = target.indexOf(".");
  if (separator === -1) return [pinnedDatabase, target];
  return [target.slice(0, separator), target.slice(separator + 1)];
}

/**
 * The quoted `database.table` of a target. A caller-supplied container removes the dot ambiguity `splitTarget`
 * documents: `database.table` cannot be told apart from a name that contains a dot, while a container is already the
 * database on its own.
 */
function qualify(target: string, container: string | undefined, pinnedDatabase: string): string {
  if (container) return `${quoteIdentifier(container)}.${quoteIdentifier(target)}`;
  const [database, table] = splitTarget(target, pinnedDatabase);
  return `${quoteIdentifier(database)}.${quoteIdentifier(table)}`;
}

function requireTarget(operation: string, target: string | undefined): string {
  if (!target) throw new ClickHouseQueryError(`The "${operation}" operation requires a target`);
  return target;
}

/**
 * FINAL merges the table down to one part per partition and applies pending mutations, which is the operation a
 * ClickHouse user reaches for where another engine would vacuum.
 */
async function optimizeTable(
  execute: MaintenanceExecute,
  target: string,
  container: string | undefined,
  pinnedDatabase: string,
): Promise<{ success: boolean; message: string }> {
  await execute(`OPTIMIZE TABLE ${qualify(target, container, pinnedDatabase)} FINAL`);
  return { success: true, message: `Optimized ${target}` };
}

/**
 * ClickHouse has no ANALYZE, and it needs none: a MergeTree's statistics ARE its parts, and they are current by
 * construction. So the honest equivalent of the operation is to report them rather than to pretend something was
 * recomputed.
 */
async function describeParts(
  execute: MaintenanceExecute,
  target: string | undefined,
  container: string | undefined,
  pinnedDatabase: string,
  signal: AbortSignal,
): Promise<{ success: boolean; message: string }> {
  // Without a target the scope is the whole pinned database, which is what the global Analyze button asks for. A
  // container states the database outright, so the name is not split to recover one; without a container the old
  // reading stands.
  const [database, table] = container
    ? [container, target]
    : target
      ? splitTarget(target, pinnedDatabase)
      : [pinnedDatabase, undefined];
  const scope = target ?? database;
  const where = table
    ? `database = ${literal(database)} AND table = ${literal(table)}`
    : `database = ${literal(database)}`;
  const result = await execute(`${PART_SUMMARY_SELECT_SQL} ${where}`, monitoringOptions(signal));
  const row = result.rows[0];
  const parts = asNumber(row?.partCount);

  if (parts === 0) {
    return { success: true, message: `${scope}: no active parts (a view or a non-MergeTree engine keeps none)` };
  }

  const rowCount = asNumber(row?.rowCount);
  const onDisk = formatBytes(asNumber(row?.totalBytes));
  return { success: true, message: `${scope}: ${parts} active parts, ${rowCount} rows, ${onDisk} on disk` };
}

/** SYNC so the result is reported after the query has actually stopped rather than after the kill was queued. */
async function cancelQueryById(
  execute: MaintenanceExecute,
  target: string,
): Promise<{ success: boolean; message: string }> {
  await execute(`KILL QUERY WHERE query_id = ${literal(target)} SYNC`);
  return { success: true, message: `Cancelled query ${target}` };
}

/**
 * Runs `request` and answers what the engine said, timed from the first statement to the last. `pinnedDatabase` is
 * the database a target that names none lives in, and `signal` the call's.
 */
export async function runMaintenance(
  execute: MaintenanceExecute,
  request: MaintenanceRunRequest,
  pinnedDatabase: string,
  signal: AbortSignal,
): Promise<MaintenanceRunAnswer> {
  const started = performance.now();
  const outcome = await dispatch(execute, request, pinnedDatabase, signal);
  return { ...outcome, executionTime: Math.round(performance.now() - started) };
}

function dispatch(
  execute: MaintenanceExecute,
  { operation, target, container }: MaintenanceRunRequest,
  pinnedDatabase: string,
  signal: AbortSignal,
): Promise<{ success: boolean; message: string }> {
  switch (operation) {
    case "optimize":
      return optimizeTable(execute, requireTarget(operation, target), container, pinnedDatabase);
    // No target is legitimate here, unlike optimize: the global Table Statistics control sends none, and a
    // database's parts are as well defined as a table's.
    case "analyze":
      return describeParts(execute, target, container, pinnedDatabase, signal);
    case "kill":
      return cancelQueryById(execute, requireTarget(operation, target));
  }
  // Reached only for the operations ClickHouse has no equivalent for: the manifest does not list them, so the host
  // refuses one before the call, and this covers a defect of the host alone.
  throw new ClickHouseQueryError(
    `Unsupported maintenance operation for ClickHouse: ${operation}. Supported: optimize, analyze, kill`,
  );
}
