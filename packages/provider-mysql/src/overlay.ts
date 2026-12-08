/**
 * MySQL's agent overlay functions: the six names its manifest states under `agent.overlay.dialect`, served in the
 * record's function table (`MYSQL_FUNCTIONS`), which Studio calls from its own copy of the table to compose agent
 * mode's catalog reads and its table profile's shape tests, on MySQL and MariaDB alike. Ported from Studio's legacy
 * overlay (src/lib/agent/languages/sql/engines/mysql.ts at a3e79b594) with its statements unchanged.
 *
 * Every other overlay member is data in the manifest:
 * - The estimating plan is the statement prefix `EXPLAIN FORMAT=JSON`. Both engines accept it with no privilege beyond
 *   SELECT (measured as the least-privilege account on 26.7.0 and 13.0.2), and the JSON shapes differ (`query_plan` on
 *   MySQL, `query_block` on MariaDB) without either refusing the prefix. `EXPLAIN ANALYZE` is deliberately not
 *   composed: it EXECUTES.
 * - The profile's incomparable type pattern matches NOTHING (`\b\B`), measured, not assumed: on MySQL 26.7.0 and
 *   MariaDB 13.0.2, as the least-privilege account, one `count(DISTINCT ...)` per column of a probe table holding
 *   `json`, `blob`, `geometry`, `bigint` past 2^53, `varchar` and `text` counted every one (the two engines compare by
 *   the value's own form). Neither engine refuses a DISTINCT the way PostgreSQL refuses `json`, so listing any type
 *   would cost a column its distinct count for nothing. `\b\B` cannot match ANY text, by construction: no position is
 *   both a word boundary and not one. The engines DO refuse `ORDER BY` and comparison on some of these types, a
 *   different operation than the COUNT this test guards, and nothing composed orders by a column value.
 * - The statistics reading and the catalog capture are unsupported, as the legacy overlay stated them, so no
 *   statistics builder is served.
 *
 * Studio hands each catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalDoubleAndBackslash`), which doubles the quote and escapes the backslash.
 */
import {
  type AgentCatalogComposer,
  type AgentCatalogSelector,
  type AgentDigitRunShapeTest,
  type AgentEmailShapeTest,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import { discoveredConnection } from "./discovery";
import { pasteReader } from "./paste";
import { planStatement, renderPlan } from "./plan";
import { mysqlDropForeignKey, mysqlDropIndex } from "./migration-ddl";

/**
 * `LIKE` for the email shape (B26, `PROFILE_SHAPES`). LIKE is spelled the same way on MySQL and MariaDB, `_` meaning
 * "any character" included, measured on both engines as the least-privilege account.
 */
export const emailShapeTest: AgentEmailShapeTest = (quoted, likePattern) => `${quoted} LIKE '${likePattern}'`;

/**
 * `REGEXP` for the digit run (B26, `PROFILE_SHAPES`). Both engines of this family take the SQL:1999 REGEXP operator
 * with a POSIX-ish pattern, measured on MySQL 26.7.0 and MariaDB 13.0.2 as the least-privilege account: the nine-digit
 * run counted 1, the eight-digit one 0.
 */
export const digitRunShapeTest: AgentDigitRunShapeTest = (quoted, runLength) =>
  `${quoted} REGEXP '[0-9]{${runLength},}'`;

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
 * The schemas MySQL and MariaDB reserve, excluded from every catalog read below.
 *
 * Four names, both engines: `information_schema` and `performance_schema` exist on
 * both, `mysql` is the grant catalogue on both, and `sys` exists on MySQL and is
 * harmlessly absent on MariaDB. Every other schema a server of this family owns is
 * one an operator chose the name of (`probe` in the fixtures, `reporting` in them
 * too), and a name list would have had to be right about all of them.
 *
 * A function of the column it filters, because the column inventory joins two views
 * that both carry `table_schema`, and an unqualified name there is refused with 1052
 * on both engines.
 *
 * Every arm below also ALIASES the columns it reads to lower case: MySQL answers an
 * unaliased `information_schema` column in upper case (`TABLE_SCHEMA`), MariaDB in
 * lower case, and the alias is what makes the two hand back the same keys.
 */
function mysqlSchemaExclusion(column: string): string {
  return `${column} NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')`;
}

/**
 * The column inventory, ONE ROW PER OBJECT, symmetric with the PostgreSQL and SQL
 * Server arms (B52).
 *
 * The per-object column list is built by `GROUP_CONCAT` over `JSON_OBJECT`, not by
 * `JSON_ARRAYAGG`, because the two engines disagree about ORDER: MariaDB accepts
 * `JSON_ARRAYAGG(… ORDER BY …)` (measured, 13.0.2: the list arrived in ordinal
 * order) and MySQL answers 1064 for the same text (measured, 26.7.0), while
 * `GROUP_CONCAT(… ORDER BY …)` is the one aggregate-with-order BOTH spell. The
 * brackets are concatenated rather than cast, because MariaDB answers 1064 for
 * `CAST(… AS JSON)` (measured) - the text is a JSON array either way, and the
 * consumer parses the cell.
 *
 * `GROUP_CONCAT` has a length ceiling (`group_concat_max_len`), 1024 by default on
 * MySQL and 1048576 on MariaDB, measured, and a ceiling hit is a SILENT truncation.
 * The read-only path raises it to 4 MB for the session (the session's
 * `queryReadOnly`), which a column list of realistic size does not approach, and the
 * connection is closed when the call ends, so the raised ceiling never outlives it.
 *
 * `relkind` is `information_schema.tables.table_type` - `BASE TABLE` and `VIEW`,
 * this family's own words for what an entry is, the role `pg_class.relkind` plays
 * on PostgreSQL and `o.type` on SQL Server. It is joined rather than read from the
 * columns view alone because that view does not carry it.
 *
 * Measured on MySQL 26.7.0 and MariaDB 12.3.2 (2026-10-13) as the least-privilege
 * account `libredb_agent` through `queryReadOnly`: every table of the `app` fixture,
 * one row per object, columns in ordinal position order. The first spelling of this
 * statement left the schema filter unqualified and both engines refused it with 1052,
 * which no text-pinned unit test could see; `tests/live/mysql-agent-profile.ts` runs
 * every kind against both engines.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT c.table_schema AS table_schema, c.table_name AS table_name, t.table_type AS relkind, " +
  "CONCAT('[', GROUP_CONCAT(JSON_OBJECT('name', c.column_name, 'type', c.data_type, " +
  "'nullable', c.is_nullable) ORDER BY c.ordinal_position SEPARATOR ','), ']') AS columns " +
  "FROM information_schema.columns c " +
  "JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name " +
  `WHERE ${mysqlSchemaExclusion("c.table_schema")}` +
  narrowing(selector, quoteLiteral, "c.table_schema", "c.table_name") +
  " GROUP BY c.table_schema, c.table_name, t.table_type ORDER BY c.table_schema, c.table_name";

/**
 * The foreign-key inventory, one row per KEY COLUMN PAIR.
 *
 * `information_schema.key_column_usage`, which carries one row per column of each
 * constraint with its own ordinal and the referenced pair on the same row, so a
 * composite key pairs position with position by construction - the same reason the
 * PostgreSQL arm reads `pg_constraint` rather than the constraint views. Measured on
 * both engines as `libredb_agent`: the `app` fixture's two foreign keys, two rows.
 */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT kcu.table_schema AS table_schema, kcu.table_name AS table_name, kcu.column_name AS column_name, " +
  "kcu.referenced_table_schema AS referenced_table_schema, kcu.referenced_table_name AS referenced_table_name, " +
  "kcu.referenced_column_name AS referenced_column_name " +
  "FROM information_schema.key_column_usage kcu " +
  "WHERE kcu.referenced_table_name IS NOT NULL " +
  `AND ${mysqlSchemaExclusion("kcu.table_schema")}` +
  narrowing(selector, quoteLiteral, "kcu.table_schema", "kcu.table_name") +
  " ORDER BY kcu.table_schema, kcu.table_name, kcu.constraint_name, kcu.ordinal_position";

/**
 * The index inventory, one row per indexed KEY POSITION.
 *
 * `information_schema.statistics` is one row per column position of each index:
 * `seq_in_index` is the position, `non_unique` inverted is `is_unique`, and the
 * PRIMARY KEY of this family is an index NAMED `PRIMARY` - which is how `is_primary`
 * is answered, the engine's own convention rather than a flag it does not publish.
 * `sub_part` rows (an index on a prefix of a long column) still name the column, and
 * prefix length is not something this inventory has ever carried.
 *
 * Measured on both engines as `libredb_agent`: `PRIMARY` unique and primary, the
 * constraint-backed `orders_customer_fk` neither, in position order.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema AS table_schema, table_name AS table_name, index_name AS index_name, " +
  "NOT non_unique AS is_unique, index_name = 'PRIMARY' AS is_primary, column_name AS column_name " +
  "FROM information_schema.statistics " +
  `WHERE ${mysqlSchemaExclusion("table_schema")}` +
  narrowing(selector, quoteLiteral, "table_schema", "table_name") +
  " ORDER BY table_schema, table_name, index_name, seq_in_index";

/**
 * The statistics inventory: one row per table, carrying the engine's own row
 * estimate.
 *
 * `information_schema.tables.table_rows` is the estimate MySQL and MariaDB both
 * keep for the optimizer - an ESTIMATE, exact for MyISAM and approximate for InnoDB,
 * which is precisely what the other engines' arms answer too (`pg_class.reltuples`,
 * `sys.partitions.rows`). It carries the TABLE half and says nothing about columns,
 * the same shape the SQL Server, SQLite and DuckDB arms produce and the reason
 * `AgentTableEstimate.columns` is allowed to be empty.
 *
 * Nothing here scans: it is a catalog read like every other statistics composition,
 * which is what lets a plan run be pointed at production. Measured on both engines
 * as `libredb_agent`.
 */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) =>
  "SELECT table_schema AS table_schema, table_name AS table_name, table_rows AS estimated_rows " +
  "FROM information_schema.tables " +
  `WHERE table_type = 'BASE TABLE' AND ${mysqlSchemaExclusion("table_schema")}` +
  narrowing(selector, quoteLiteral, "table_schema", "table_name") +
  " ORDER BY table_schema, table_name";

/**
 * The record's function table: mysql's six overlay functions, its migration's index and foreign key drops
 * (./migration-ddl), its paste reader (`paste.ts`), its container discovery function (`discovery.ts`) and its two plan
 * functions (./plan), under the names its manifest states.
 */
export const MYSQL_FUNCTIONS = {
  mysql: {
    mysqlDropIndex,
    mysqlDropForeignKey,
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    emailShapeTest,
    digitRunShapeTest,
    pasteReader,
    discoveredConnection,
    planStatement,
    renderPlan,
  },
};
