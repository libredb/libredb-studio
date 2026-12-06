/**
 * The health read and the monitoring panels on one session (Neo4j provider spec 7): the legacy `Neo4jProvider`'s
 * monitoring at 99045ca7a, answered as the record's `health` and `monitoring.panel` calls. `monitoring-reads.ts` runs
 * each read and `monitoring.ts` shapes it.
 *
 * The panels the manifest offers are the overview, the active sessions, the tables (one row per label with its node
 * count) and the indexes; Studio refuses every other panel before the call, since Bolt reports no slow query, store
 * size or performance figure. A label no Cypher name can spell is left out of the tables panel, which has no field to
 * say so (the legacy provider logged it).
 */
import type { HealthInfo, MonitoringPanelAnswer, MonitoringPanelRequest } from "@libredb/provider-sdk/calls";
import { QueryError } from "./kinds";
import { toHealthInfo } from "./monitoring";
import { readActiveSessions, readIndexStats, readOverview, readPing, readTableStats } from "./monitoring-reads";
import { mapped, type Neo4jSession } from "./session";

/** Health after the server is verified and `CALL db.ping()` answers on the connection's database. */
export async function readNeo4jHealth(session: Neo4jSession): Promise<HealthInfo> {
  await mapped(() => session.client.verify());
  await mapped(() => readPing(session.client, session.database));
  return toHealthInfo();
}

/** One panel the manifest offers, read on the session's client, a transport failure through the error table. */
export async function readNeo4jPanel(
  session: Neo4jSession,
  request: MonitoringPanelRequest,
): Promise<MonitoringPanelAnswer> {
  const { client, database } = session;
  switch (request.panel) {
    case "overview":
      return { overview: await mapped(() => readOverview(client, database, session.server)) };
    case "activeSessions":
      return { activeSessions: await mapped(() => readActiveSessions(client, database, request.limit)) };
    case "tables":
      return { tables: await mapped(() => readTableStats(client, database, () => undefined)) };
    case "indexes":
      return { indexes: await mapped(() => readIndexStats(client, database)) };
    case "performance":
    case "slowQueries":
    case "storage":
      // Not offered by the manifest, so Studio sends none; one that arrives is the caller's defect.
      throw new QueryError(`Neo4j offers no ${request.panel} panel`);
  }
}
