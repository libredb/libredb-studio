/**
 * The monitoring panels libSQL offers, the overview, tables, indexes and storage, each read by `introspect.ts`, and the
 * three it declares not offered (performance, slow queries and sessions), which the host never asks for.
 *
 * Why those three are not offered, each a fact about the engine rather than a reading that failed:
 * - performance: SQLite's hit and miss counters live behind the C API (`sqlite3_db_status()`), and no statement reaches
 *   them, so nothing over Hrana can either;
 * - slow queries: libSQL keeps no statement statistics, no `SLOWLOG`, no `pg_stat_statements` and no equivalent to
 *   enable;
 * - sessions: Hrana is stateless over HTTP, and no route publishes the server's connected clients.
 */
import type { MonitoringPanelAnswer, MonitoringPanelRequest } from "@libredb/provider-sdk/calls";
import { LibSQLQueryError } from "./errors";
import { readIndexStats, readOverview, readStorageStats, readTableStats } from "./introspect";
import type { LibSQLTransport } from "./transport";

/** One panel's answer, read on `transport` under `signal`; a panel the manifest does not offer is refused by name. */
export async function readPanel(
  transport: LibSQLTransport,
  request: MonitoringPanelRequest,
  signal: AbortSignal,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await readOverview(transport, signal) };
    case "tables":
      return { tables: await readTableStats(transport, signal) };
    case "indexes":
      return { indexes: await readIndexStats(transport, signal) };
    case "storage":
      return { storage: await readStorageStats(transport, signal) };
    default:
      throw new LibSQLQueryError(`libSQL offers no ${request.panel} panel`);
  }
}
