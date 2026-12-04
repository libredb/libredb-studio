/**
 * InfluxDB 3's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`functions.ts`), which Studio
 * calls from its own copy of the table to compose agent mode's catalog reads. The estimating plan's prefix
 * (`EXPLAIN`) is data in the manifest; the profile composition, the statistics reading and the grounding capture have
 * no composition measured on this engine, and the manifest states each as null. Ported from Studio's legacy overlay
 * (Studio's src/lib/agent/languages/sql/engines/influxdb3.ts at 177f9e83a) with its statements unchanged.
 *
 * The statements are DataFusion's, as InfluxDB 3.12.0 Core runs them on `/api/v3/query_sql`, and each was run there
 * with the read policy and the agent path's `system` schema fence in front: the catalog reads off
 * `information_schema`, whose `iox` schema holds the session database's tables. The engine keeps no foreign key, no
 * index and no row estimate a read outside the `system` schema can reach, so those three kinds answer no rows. Studio
 * hands each composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`).
 */
import { type AgentCatalogComposer, type AgentCatalogSelector, equalsClause } from "@libredb/provider-sdk/agent";

/** The schema the session database's tables live in; `system` and `information_schema` are the engine's own. */
const INFLUXDB3_TABLE_SCHEMA = "table_schema = 'iox'";

/** The selector's narrowing, the same on every kind. */
function narrowing(selector: AgentCatalogSelector, quoteLiteral: (value: string) => string): string {
  return (
    equalsClause("table_schema", selector.schema, "schema", quoteLiteral) +
    equalsClause("table_name", selector.table, "table", quoteLiteral)
  );
}

/**
 * The column inventory, one row per column in each table's own order. DataFusion numbers columns from 0, so the
 * position is moved to the 1-based count the other engines answer. `is_nullable` is `YES` or `NO`; the `time` column
 * is the one that is never null.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position + 1 AS ordinal_position " +
  `FROM information_schema.columns WHERE ${INFLUXDB3_TABLE_SCHEMA}${narrowing(selector, quoteLiteral)}` +
  " ORDER BY table_schema, table_name, ordinal_position";

/** The foreign-key inventory, always empty: the engine has no constraint of any kind. Told, not refused. */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, column_name, " +
  "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
  `FROM information_schema.columns WHERE false AND ${INFLUXDB3_TABLE_SCHEMA}${narrowing(selector, quoteLiteral)}` +
  " ORDER BY table_schema, table_name";

/** The index inventory, always empty: a table is sorted by its tags and time, and has no index object to name. */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, '' AS index_name, false AS is_unique, false AS is_primary " +
  `FROM information_schema.tables WHERE false AND ${INFLUXDB3_TABLE_SCHEMA}${narrowing(selector, quoteLiteral)}` +
  " ORDER BY table_schema, table_name";

/** The statistics inventory, always empty: no row estimate is kept outside the `system` schema the agent may not read. */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, 0 AS estimated_rows " +
  `FROM information_schema.tables WHERE false AND ${INFLUXDB3_TABLE_SCHEMA}${narrowing(selector, quoteLiteral)}` +
  " ORDER BY table_schema, table_name";
