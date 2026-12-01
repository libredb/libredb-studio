/**
 * The monitoring panels SQLite offers, the overview, tables, indexes and storage, each read by ./introspect.ts, and the
 * three it declares not offered, which the host never asks for: performance (SQLite's cache counters live behind the C
 * API and node:sqlite surfaces none), slow queries (SQLite keeps no statement statistics) and sessions (the provider
 * holds one handle and there is no server to list clients of).
 */
import type { MonitoringPanelAnswer, MonitoringPanelRequest } from "@libredb/provider-sdk/calls";
import { SQLiteQueryError } from "./errors";
import {
  readIndexStats,
  readOverview,
  readStorageStats,
  readTableStats,
  type SQLiteReadingSession,
} from "./introspect";

/** One panel's answer; a panel the manifest does not offer is refused by name. */
export async function readPanel(
  session: SQLiteReadingSession,
  request: MonitoringPanelRequest,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await readOverview(session.handle) };
    case "tables":
      return { tables: await readTableStats(session.handle) };
    case "indexes":
      return { indexes: await readIndexStats(session.handle) };
    case "storage":
      return { storage: await readStorageStats(session) };
    default:
      throw new SQLiteQueryError(`SQLite offers no ${request.panel} panel`);
  }
}
