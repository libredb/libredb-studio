/**
 * Oracle's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`ORACLE_FUNCTIONS`), which Studio
 * calls from its own copy of the table to compose agent mode's catalog reads. Ported from Studio's legacy overlay
 * (src/lib/agent/languages/sql/engines/oracle.ts at 06446c4c0) with its statements unchanged.
 *
 * The catalog is read from the `ALL_*` dictionary views, which Oracle filters to the objects the user may see, so the
 * read-only agent user reads them with no grant beyond its SELECT on the tables themselves. The schemas Oracle
 * maintains (`ALL_USERS.ORACLE_MAINTAINED`) are left out of every read. Each view is named `SYS.<view>`, so an object
 * or synonym of the same name in the user's own schema, or a PUBLIC synonym, cannot stand in for it. Each name a
 * selector carries is a string literal compared exactly, as the dictionary spells it: an unquoted Oracle name is stored
 * in upper case.
 *
 * Every other overlay member is data in the manifest, each `null`: the estimating plan stays unsupported, since
 * `EXPLAIN PLAN` writes its rows into `PLAN_TABLE`, a write the read-only user is refused; the profile composition, the
 * statistics reading and the grounding capture have no composition measured on this engine, and stay unsupported too.
 *
 * Studio hands each composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), which writes a `'...'` literal with its quote doubled.
 */
import { type AgentCatalogComposer, type AgentCatalogSelector, equalsClause } from "@libredb/provider-sdk/agent";
import { oracleAddColumn, oracleColumnDef, oracleModifyColumn } from "./migration-ddl";
import { oracleBoundEdit, oracleLiteral } from "./sql-writing";

/** The owners Oracle maintains, excluded from every catalog read below. */
function oracleSchemaExclusion(column: string): string {
  return `${column} NOT IN (SELECT u.USERNAME FROM SYS.ALL_USERS u WHERE u.ORACLE_MAINTAINED = 'Y')`;
}

/** The selector's narrowing on a schema column and a table column, the same on every kind. */
function narrowing(
  selector: AgentCatalogSelector,
  quoteLiteral: (value: string) => string,
  schemaColumn: string,
  tableColumn: string,
): string {
  return (
    equalsClause(schemaColumn, selector.schema, "schema", quoteLiteral) +
    equalsClause(tableColumn, selector.table, "table", quoteLiteral)
  );
}

/**
 * The column inventory, one row per column, in each table's own column order, views included. `data_type` is the
 * dictionary's type name, and `is_nullable` its Y or N.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  'SELECT c.OWNER AS "table_schema", c.TABLE_NAME AS "table_name", c.COLUMN_NAME AS "column_name", ' +
  'c.DATA_TYPE AS "data_type", c.NULLABLE AS "is_nullable", c.COLUMN_ID AS "ordinal_position" ' +
  `FROM SYS.ALL_TAB_COLUMNS c WHERE ${oracleSchemaExclusion("c.OWNER")}` +
  narrowing(selector, quoteLiteral, "c.OWNER", "c.TABLE_NAME") +
  " ORDER BY c.OWNER, c.TABLE_NAME, c.COLUMN_ID";

/** The foreign-key inventory: each referencing column beside the column it references, by position in the key. */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  'SELECT c.OWNER AS "table_schema", c.TABLE_NAME AS "table_name", cc.COLUMN_NAME AS "column_name", ' +
  'r.OWNER AS "referenced_schema", r.TABLE_NAME AS "referenced_table", rc.COLUMN_NAME AS "referenced_column" ' +
  "FROM SYS.ALL_CONSTRAINTS c " +
  "JOIN SYS.ALL_CONS_COLUMNS cc ON cc.OWNER = c.OWNER AND cc.CONSTRAINT_NAME = c.CONSTRAINT_NAME " +
  "JOIN SYS.ALL_CONSTRAINTS r ON r.OWNER = c.R_OWNER AND r.CONSTRAINT_NAME = c.R_CONSTRAINT_NAME " +
  "JOIN SYS.ALL_CONS_COLUMNS rc ON rc.OWNER = r.OWNER AND rc.CONSTRAINT_NAME = r.CONSTRAINT_NAME " +
  "AND rc.POSITION = cc.POSITION " +
  `WHERE c.CONSTRAINT_TYPE = 'R' AND ${oracleSchemaExclusion("c.OWNER")}` +
  narrowing(selector, quoteLiteral, "c.OWNER", "c.TABLE_NAME") +
  " ORDER BY c.OWNER, c.TABLE_NAME, c.CONSTRAINT_NAME, cc.POSITION";

/**
 * The index inventory, one row per indexed column in key order. `is_primary` reads the primary-key constraint the
 * index enforces; a function-based index names the hidden column Oracle made for its expression.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) =>
  'SELECT i.TABLE_OWNER AS "table_schema", i.TABLE_NAME AS "table_name", i.INDEX_NAME AS "index_name", ' +
  "CASE WHEN i.UNIQUENESS = 'UNIQUE' THEN 'YES' ELSE 'NO' END AS \"is_unique\", " +
  "CASE WHEN EXISTS (SELECT 1 FROM SYS.ALL_CONSTRAINTS k WHERE k.CONSTRAINT_TYPE = 'P' AND k.OWNER = i.TABLE_OWNER " +
  "AND k.TABLE_NAME = i.TABLE_NAME AND k.INDEX_NAME = i.INDEX_NAME) THEN 'YES' ELSE 'NO' END AS \"is_primary\", " +
  'ic.COLUMN_NAME AS "column_name" ' +
  "FROM SYS.ALL_INDEXES i JOIN SYS.ALL_IND_COLUMNS ic ON ic.INDEX_OWNER = i.OWNER AND ic.INDEX_NAME = i.INDEX_NAME " +
  `WHERE ${oracleSchemaExclusion("i.TABLE_OWNER")}` +
  narrowing(selector, quoteLiteral, "i.TABLE_OWNER", "i.TABLE_NAME") +
  " ORDER BY i.TABLE_OWNER, i.TABLE_NAME, i.INDEX_NAME, ic.COLUMN_POSITION";

/**
 * The statistics inventory: one row per table with the row count its last statistics gathering recorded, NULL for a
 * table never analysed. Nothing here scans a table.
 */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) =>
  'SELECT t.OWNER AS "table_schema", t.TABLE_NAME AS "table_name", t.NUM_ROWS AS "estimated_rows" ' +
  `FROM SYS.ALL_TABLES t WHERE ${oracleSchemaExclusion("t.OWNER")}` +
  narrowing(selector, quoteLiteral, "t.OWNER", "t.TABLE_NAME") +
  " ORDER BY t.OWNER, t.TABLE_NAME";

/**
 * The record's function table: oracle's four overlay functions, its export's typed literal and inline edit's bound edit
 * (./sql-writing), and its migration's column definition, added column and column change (./migration-ddl), under the
 * names its manifest states.
 */
export const ORACLE_FUNCTIONS = {
  oracle: {
    oracleLiteral,
    oracleBoundEdit,
    oracleColumnDef,
    oracleAddColumn,
    oracleModifyColumn,
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
  },
};
