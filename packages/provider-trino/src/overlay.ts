/**
 * Trino's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`TRINO_FUNCTIONS`) beside the
 * plan functions (./plan), which Studio calls from its own copy of the table to compose agent mode's catalog reads.
 *
 * Trino reads its catalog with a SELECT on `information_schema.columns`, which resolves against the connection's pinned
 * catalog (a connection that pins none is answered the server's own refusal) and which the server filters to the tables
 * the access control lets the user see. The `information_schema` schema itself is left out of the read. Trino declares
 * no key and no index on any connector, so the relation read is the projection the other engines answer, with no rows,
 * and the index and statistics kinds are refused: the row counts Trino has come from `SHOW STATS`, which is not a
 * SELECT. The provider sends only a SELECT to the server, so no estimating plan (`EXPLAIN`) is composed, and a table
 * profile, the statistics reading and the grounding capture have no composition measured here: the manifest states
 * each as null. Studio hands each composer the literal writer the engine's SQL writing names
 * (`sqlWriting.escapeLiteral`, `literalStandard`).
 */
import {
  type AgentCatalogComposer,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import { planStatement, renderPlan } from "./plan";
import { trinoLiteral } from "./sql-writing";

/** The schema Trino keeps for its own catalog views, excluded from the column read. */
const TRINO_SCHEMA_EXCLUSION = "table_schema <> 'information_schema'";

/** The selector's schema and table as conditions on `information_schema`'s own columns. */
function narrowing(selector: AgentCatalogSelector, quoteLiteral: (value: string) => string): string {
  return (
    equalsClause("table_schema", selector.schema, "schema", quoteLiteral) +
    equalsClause("table_name", selector.table, "table", quoteLiteral)
  );
}

/** The column inventory, one row per column, in each table's own column order. */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position " +
  `FROM information_schema.columns WHERE ${TRINO_SCHEMA_EXCLUSION}${narrowing(selector, quoteLiteral)} ` +
  "ORDER BY table_schema, table_name, ordinal_position";

/**
 * The foreign-key inventory, which on Trino is always empty: no connector declares a key (`objects.declaresForeignKeys`
 * false in the manifest). The read is still the projection the other engines answer, with no rows, so a run that asks
 * is told there are none rather than refused.
 */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema, table_name, column_name, " +
  "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
  `FROM information_schema.columns WHERE 1 = 0${narrowing(selector, quoteLiteral)}`;

/** A kind the catalog has nothing to answer: refused, naming what it lacks. */
function refusing(lacks: string): AgentCatalogComposer {
  return () => {
    throw new AgentComposedSqlError(
      `Trino keeps no ${lacks}, so there is no such inventory to read`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  };
}

/** The index inventory, refused: no connector keeps an index object Trino can read. */
export const catalogIndexes: AgentCatalogComposer = refusing("index object on any connector");

/** The statistics inventory, refused: Trino's row counts come from `SHOW STATS`, which is not a SELECT. */
export const catalogStatistics: AgentCatalogComposer = refusing(
  "row count a SELECT can read, only the SHOW STATS answer, which is not read here",
);

/**
 * The record's function table: the four names the manifest's overlay states, its export's typed literal
 * (./sql-writing) and the plan functions its `editor.plan` names (./plan), for the one engine it declares.
 */
export const TRINO_FUNCTIONS = {
  trino: {
    trinoLiteral,
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    planStatement,
    renderPlan,
  },
};
