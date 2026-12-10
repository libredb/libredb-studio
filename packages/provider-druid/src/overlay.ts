/**
 * Apache Druid's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`DRUID_FUNCTIONS`) beside the two
 * plan functions (./plan), which Studio calls from its own copy of the table to compose agent mode's catalog reads.
 *
 * Druid reads its catalog with a SELECT on INFORMATION_SCHEMA, which the server filters to the datasources the user
 * may read, so a user holding READ on one datasource reads that datasource's columns and no other's (measured on
 * 37.0.0, this package's `tests/fixtures/druid/37.0.0/agent-boundary/` capture 06). The `sys` schema,
 * INFORMATION_SCHEMA itself and the `lookup` and `view` schemas, which an agent statement may not read, are left out of
 * the read; only the datasources (`druid`) stay in. Druid has no foreign key, so the relation
 * read is the projection the other engines answer, with no rows. It keeps no index object, since every dimension is
 * indexed inside its segments, and no row count in its catalog, so those two kinds are refused. The agent's statements
 * are only a SELECT, so no estimating plan (`EXPLAIN PLAN FOR`) is composed; the provider's own EXPLAIN before each
 * statement is a check the agent never sees. A table profile, the statistics reading and the grounding capture have no
 * composition measured here, and the manifest states each as null.
 *
 * Studio hands each composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), which doubles the quote.
 */
import {
  type AgentCatalogComposer,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import { planStatement, renderPlan } from "./plan";

/**
 * The schemas Druid keeps for itself, and the lookup and view schemas, excluded from the column read: an agent
 * statement may not read them (`druidAgentStatementRefusal`), so the read offers no table the agent cannot read.
 */
const DRUID_SCHEMA_EXCLUSION = "TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA', 'lookup', 'view')";

/** The selector's schema and table as conditions on INFORMATION_SCHEMA's own columns. */
function narrowing(selector: AgentCatalogSelector, quoteLiteral: (value: string) => string): string {
  return (
    equalsClause("TABLE_SCHEMA", selector.schema, "schema", quoteLiteral) +
    equalsClause("TABLE_NAME", selector.table, "table", quoteLiteral)
  );
}

/** The column inventory, one row per column, in each table's own column order. */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
  "DATA_TYPE AS data_type, IS_NULLABLE AS is_nullable, ORDINAL_POSITION AS ordinal_position " +
  `FROM INFORMATION_SCHEMA.COLUMNS WHERE ${DRUID_SCHEMA_EXCLUSION}${narrowing(selector, quoteLiteral)} ` +
  "ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION";

/**
 * The foreign-key inventory, which on Druid is always empty: a datasource cannot reference another
 * (`objects.declaresForeignKeys` false in the manifest). The read is still the projection the other engines answer,
 * with no rows, so a run that asks is told there are none rather than refused.
 */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
  "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
  `FROM INFORMATION_SCHEMA.COLUMNS WHERE 1 = 0${narrowing(selector, quoteLiteral)}`;

/** A kind the catalog has nothing to answer: refused, naming what it lacks. */
function refusing(lacks: string): AgentCatalogComposer {
  return () => {
    throw new AgentComposedSqlError(
      `Druid keeps no ${lacks}, so there is no such inventory to read`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  };
}

/** The index inventory, refused: every dimension is indexed inside its segments, so there is no index object. */
export const catalogIndexes: AgentCatalogComposer = refusing(
  "index object, since every dimension is indexed inside its segments",
);

/** The statistics inventory, refused: the catalog keeps no row count, only the segment list does. */
export const catalogStatistics: AgentCatalogComposer = refusing(
  "row count in its catalog, only in the segment list, which is not read here",
);

/**
 * The record's function table, for the one engine it declares: the four names the manifest's overlay states, and the
 * two plan functions its `editor.plan` names (`plan.ts`).
 */
export const DRUID_FUNCTIONS = {
  druid: {
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    planStatement,
    renderPlan,
  },
};
