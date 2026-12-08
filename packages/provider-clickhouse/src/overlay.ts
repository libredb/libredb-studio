/**
 * ClickHouse's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`CLICKHOUSE_FUNCTIONS`) beside
 * the two plan functions (./plan), which Studio calls from its own copy of the table to compose agent mode's catalog
 * reads. The estimating plan's prefix is data in the manifest; the profile composition, the statistics reading and the
 * grounding capture have no composition measured on this engine, and the manifest states each as null.
 *
 * The catalog is read from `system.columns` and `system.tables`, which ClickHouse filters to what the user may see,
 * so the least-privilege agent user reads them with no grant of its own; `system.data_skipping_indices`, the one
 * catalog table the index read could add, answers that user 497 without a grant on it (all measured on 26.7.1.1315
 * as the least-privilege user under `readonly = 1`). Studio hands each composer the literal writer the engine's SQL
 * writing names (`sqlWriting.escapeLiteral`, `literalDoubleAndBackslash`), which doubles a backslash as well as the
 * quote.
 *
 * Readings Studio's statement readers and export were shaped by, moved here from their comments: on 2026-11-01
 * ClickHouse 26.7.1.1315 refused a bare `VALUES` and `TABLE` and ran `EXPLAIN`, which the manifest's read query forms
 * follow; `SELECT * EXCEPT (id) FROM t` is a column exclusion over one table; `LIMIT 0, 50` is a page of one table; on
 * 2026-10-03 or 04 a `Map` cell replayed as `'{"k":1}'` answered `Cannot parse quoted string`; a declared type can
 * carry a single-quoted argument (`DateTime64(3, 'Europe/Istanbul')`, `Enum8('a' = 1)`); a missing monitoring table
 * answers "Unknown table expression identifier 'system.parts'"; a column default is the bare expression for kind
 * `DEFAULT`; and on 25.8 a table really named `.inner_id.fake` broke a preview that read its dots as qualifiers. On
 * 2026-08-25 ClickHouse 26.7.1 read `//` as a line comment, so `SELECT ... // note; DROP ...` is one statement here,
 * which is why the manifest states `doubleSlashComment`; a `#` opens a comment, block comments nest, and `[...]` is an
 * array that nests, so `m['a]b']` is a subscript whose key carries a close bracket, and `WITH m['a]'] AS v SELECT v`
 * keeps its bound (#295). A `WITH` list element may be an expression with its alias, `<expr> AS <alias>`, besides the
 * standard `name AS (body)`, and recognising only the standard shape is how such a statement stopped being limited
 * (#291). The byte container is `String`, so a binary value is written `unhex('...')`.
 *
 * A bound written where the grammar does not take it answers an "Expected one of: ... LIMIT, OFFSET" list or `Syntax
 * error: failed at position 38 (501): 501.`; an instant is spelled `DateTime64(6, 'UTC')` or `Date32`.
 */
import { type AgentCatalogComposer, equalsClause } from "@libredb/provider-sdk/agent";
import { planStatement, renderPlan } from "./plan";

/** The schemas ClickHouse keeps for itself, excluded from every catalog read below. */
const CLICKHOUSE_SCHEMA_EXCLUSION = "database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')";

/**
 * The column inventory, one row per column, in each table's own column order. `data_type` is the type verbatim, its
 * `Nullable` and `LowCardinality` wrappers included, and `is_nullable` reads the wrapper, since ClickHouse has no
 * separate nullability flag.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT database AS table_schema, table AS table_name, name AS column_name, type AS data_type, " +
  "type LIKE 'Nullable(%' OR type LIKE 'LowCardinality(Nullable(%' AS is_nullable, position AS ordinal_position " +
  `FROM system.columns WHERE ${CLICKHOUSE_SCHEMA_EXCLUSION}` +
  equalsClause("database", selector.schema, "schema", quoteLiteral) +
  equalsClause("table", selector.table, "table", quoteLiteral) +
  " ORDER BY database, table, position";

/**
 * The foreign-key inventory, which on ClickHouse is always empty: the engine parses REFERENCES in a column definition
 * and keeps nothing of it (`objects.declaresForeignKeys` false in the manifest). The read is still the projection the
 * other engines answer, with no rows, so a run that asks is told there are none rather than refused.
 */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT database AS table_schema, table AS table_name, name AS column_name, " +
  "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
  `FROM system.columns WHERE 0 AND ${CLICKHOUSE_SCHEMA_EXCLUSION}` +
  equalsClause("database", selector.schema, "schema", quoteLiteral) +
  equalsClause("table", selector.table, "table", quoteLiteral) +
  " ORDER BY database, table";

/**
 * The key inventory: each table's primary key and, where it differs, its sorting key, as the expressions
 * `system.tables` holds. A ClickHouse primary key is a sparse index over the sorting order, not a uniqueness
 * constraint, so neither is unique. The expression is kept whole rather than split into columns, because a key may be
 * any expression (`toDate(ts), id`) and a split at its commas would cut a function's arguments apart.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) => {
  const narrowing =
    equalsClause("database", selector.schema, "schema", quoteLiteral) +
    equalsClause("name", selector.table, "table", quoteLiteral);
  const primary =
    "SELECT database AS table_schema, name AS table_name, 'PRIMARY KEY' AS index_name, false AS is_unique, " +
    "true AS is_primary, primary_key AS key_expression " +
    `FROM system.tables WHERE primary_key != '' AND ${CLICKHOUSE_SCHEMA_EXCLUSION}${narrowing}`;
  const sorting =
    "SELECT database AS table_schema, name AS table_name, 'ORDER BY' AS index_name, false AS is_unique, " +
    "false AS is_primary, sorting_key AS key_expression " +
    `FROM system.tables WHERE sorting_key != '' AND sorting_key != primary_key AND ${CLICKHOUSE_SCHEMA_EXCLUSION}${narrowing}`;
  return `${primary} UNION ALL ${sorting} ORDER BY 1, 2, 3`;
};

/**
 * The statistics inventory: one row per table with the row count `system.tables` keeps, which a MergeTree table
 * maintains from its parts and a view or a table of another engine leaves NULL. Nothing here scans a table.
 */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT database AS table_schema, name AS table_name, total_rows AS estimated_rows " +
  `FROM system.tables WHERE ${CLICKHOUSE_SCHEMA_EXCLUSION}` +
  equalsClause("database", selector.schema, "schema", quoteLiteral) +
  equalsClause("name", selector.table, "table", quoteLiteral) +
  " ORDER BY database, name";

/**
 * The record's function table: the four names the manifest's overlay states and the two plan functions its
 * `editor.plan` names (./plan), for the one engine it declares.
 */
export const CLICKHOUSE_FUNCTIONS = {
  clickhouse: {
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    planStatement,
    renderPlan,
  },
};
