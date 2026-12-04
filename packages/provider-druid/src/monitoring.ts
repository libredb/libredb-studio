/**
 * The monitoring panels Druid offers, the overview, the active sessions, the tables and the storage, each read by
 * `introspect.ts`, and the three it declares not offered (performance, slow queries and indexes), which the host never
 * asks for.
 *
 * Why those three are not offered, each a fact about the engine rather than a reading that failed:
 * - performance: Druid's cache, query and ingestion metrics reach a metrics emitter (statsd, Kafka, an HTTP endpoint,
 *   the log) and none of them reaches a SQL-readable table, so every figure would be a number the editor made up;
 * - slow queries: Druid keeps no query log, no `sys` table, no endpoint and no file holding finished queries;
 * - indexes: every dimension is indexed inside its segment, and those indexes have no name, no size and no usage
 *   counter of their own, so no index object exists to describe.
 *
 * The health answer is `getHealth` in `introspect.ts`, composed from the overview and the sessions.
 */
import { CallRefusalError, type MonitoringPanelAnswer, type MonitoringPanelRequest } from "@libredb/provider-sdk/calls";
import { type DruidReader, getActiveSessions, getOverview, getStorageStats, getTableStats } from "./introspect";

/** One panel's answer, read on the reader's transport under its signal; a panel the manifest does not offer is refused. */
export async function readPanel(reader: DruidReader, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await getOverview(reader) };
    case "activeSessions":
      return { activeSessions: await getActiveSessions(reader, { limit: request.limit }) };
    case "tables":
      return { tables: await getTableStats(reader, request.schema === undefined ? {} : { schema: request.schema }) };
    case "storage":
      return { storage: await getStorageStats(reader) };
    default:
      // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
      // another one is a caller that skipped that check, refused as they refuse it, with the SDK's call refusal of the
      // panel rule; it is no provider error kind.
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
}
