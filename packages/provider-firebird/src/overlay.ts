/**
 * Firebird's agent overlay functions: the four catalog composers of `agent.overlay.dialect.catalogRead.compose`, which
 * Studio calls from its own copy of the record's function table (./functions) to compose agent mode's catalog reads.
 * The manifest names them, and the table serves them, together with the grant of agent execution: an engine states a
 * statement language, and an overlay with it, exactly where Studio's grant gives it agent execution, so until then the
 * functions are this module's alone. Studio hands each composer the literal writer the engine's SQL writing names
 * (`sqlWriting.escapeLiteral`, `literalStandard`), which writes a `'...'` literal with its quote doubled, and sends the
 * statement it answers as a read-only execute.
 *
 * Each statement reads the `RDB$` system tables, which every user may read, and leaves the engine's own relations out
 * by `RDB$SYSTEM_FLAG`, read through `COALESCE(..., 0)` as ./catalog reads it. Every name is a CHAR padded with spaces,
 * so each is answered with its trailing spaces dropped, and a table the selector names is a literal compared with the
 * catalog's own column, which a CHAR comparison pads: an unquoted Firebird name is stored in upper case, so the
 * selector names it as the catalog spells it. Each answered column is named by an unquoted alias, which reads the same
 * under dialect 1, where a double quote opens a string. Firebird has no schema, so a selector naming one is refused.
 *
 * Firebird records no row count of a table (`RDB$INDICES.RDB$STATISTICS` is an index's selectivity), so the
 * statistics inventory lists each table with no estimate, as an engine answers a table it never measured. The
 * estimating plan, the profile composition, the statistics reading and the grounding capture are not stated: the
 * driver's public interface cannot ask a plan, and the others have no composition measured on this engine.
 */
import {
  AgentComposedSqlError,
  type AgentCatalogComposer,
  type AgentCatalogSelector,
  assertSelector,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import { typeNameExpression } from "./catalog";

/** A user's relation, read on the `RDB$RELATIONS` row aliased `alias`. */
function userRelation(alias: string): string {
  return `COALESCE(${alias}.RDB$SYSTEM_FLAG, 0) = 0`;
}

/** `column`, a padded catalog name, with its trailing spaces dropped. */
function name(column: string): string {
  return `TRIM(TRAILING FROM ${column})`;
}

/**
 * The narrowing of `selector` on the relation name `column`: the table as a literal, or nothing.
 *
 * @throws {AgentComposedSqlError} `SELECTOR_UNSUPPORTED_BY_DIALECT` for a selector naming a schema, and as
 *   `assertSelector` refuses a schema or a table name.
 */
function narrowing(selector: AgentCatalogSelector, quoteLiteral: (value: string) => string, column: string): string {
  if (selector.schema !== undefined) {
    const schema = assertSelector(selector.schema, "schema");
    throw new AgentComposedSqlError(
      `Firebird has no schema, so the catalog read cannot select the schema "${schema}"; name the table alone.`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  return equalsClause(column, selector.table, "table", quoteLiteral);
}

/**
 * The column inventory, one row per column of each user table and view, in its own column order: the type as
 * Firebird spells it (./catalog's `typeNameExpression`), `IS_NULLABLE` Y or N from the column's or its domain's NOT
 * NULL, and the position counted from one.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) =>
  `SELECT ${name("rf.RDB$RELATION_NAME")} AS TABLE_NAME, ${name("rf.RDB$FIELD_NAME")} AS COLUMN_NAME, ` +
  `${typeNameExpression("f")} AS DATA_TYPE, ` +
  "CASE WHEN COALESCE(rf.RDB$NULL_FLAG, 0) = 1 OR COALESCE(f.RDB$NULL_FLAG, 0) = 1 THEN 'N' ELSE 'Y' END AS IS_NULLABLE, " +
  "rf.RDB$FIELD_POSITION + 1 AS ORDINAL_POSITION " +
  "FROM RDB$RELATION_FIELDS rf JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = rf.RDB$RELATION_NAME " +
  `JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE WHERE ${userRelation("r")}` +
  narrowing(selector, quoteLiteral, "rf.RDB$RELATION_NAME") +
  " ORDER BY rf.RDB$RELATION_NAME, rf.RDB$FIELD_POSITION";

/** The foreign-key inventory: each referencing column beside the column it references, by position in the key. */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  `SELECT ${name("fk.RDB$RELATION_NAME")} AS TABLE_NAME, ${name("s.RDB$FIELD_NAME")} AS COLUMN_NAME, ` +
  `${name("uq.RDB$RELATION_NAME")} AS REFERENCED_TABLE, ${name("us.RDB$FIELD_NAME")} AS REFERENCED_COLUMN ` +
  "FROM RDB$RELATION_CONSTRAINTS fk JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = fk.RDB$RELATION_NAME " +
  "JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = fk.RDB$INDEX_NAME " +
  "JOIN RDB$REF_CONSTRAINTS ref ON ref.RDB$CONSTRAINT_NAME = fk.RDB$CONSTRAINT_NAME " +
  "JOIN RDB$RELATION_CONSTRAINTS uq ON uq.RDB$CONSTRAINT_NAME = ref.RDB$CONST_NAME_UQ " +
  "JOIN RDB$INDEX_SEGMENTS us ON us.RDB$INDEX_NAME = uq.RDB$INDEX_NAME AND us.RDB$FIELD_POSITION = s.RDB$FIELD_POSITION " +
  `WHERE fk.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY' AND ${userRelation("r")}` +
  narrowing(selector, quoteLiteral, "fk.RDB$RELATION_NAME") +
  " ORDER BY fk.RDB$RELATION_NAME, fk.RDB$CONSTRAINT_NAME, s.RDB$FIELD_POSITION";

/**
 * The index inventory, one row per key column in key order, an expression index with one row and no column.
 * `IS_UNIQUE` reads the index's unique flag, and `IS_PRIMARY` whether a primary key constraint holds the index.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) =>
  `SELECT ${name("i.RDB$RELATION_NAME")} AS TABLE_NAME, ${name("i.RDB$INDEX_NAME")} AS INDEX_NAME, ` +
  "CASE WHEN COALESCE(i.RDB$UNIQUE_FLAG, 0) = 1 THEN 'YES' ELSE 'NO' END AS IS_UNIQUE, " +
  "CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS pk WHERE pk.RDB$INDEX_NAME = i.RDB$INDEX_NAME " +
  "AND pk.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY') THEN 'YES' ELSE 'NO' END AS IS_PRIMARY, " +
  `${name("s.RDB$FIELD_NAME")} AS COLUMN_NAME ` +
  "FROM RDB$INDICES i JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = i.RDB$RELATION_NAME " +
  "LEFT JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = i.RDB$INDEX_NAME " +
  `WHERE ${userRelation("r")}` +
  narrowing(selector, quoteLiteral, "i.RDB$RELATION_NAME") +
  " ORDER BY i.RDB$RELATION_NAME, i.RDB$INDEX_NAME, s.RDB$FIELD_POSITION";

/** The statistics inventory: each user table, with no row estimate, since Firebird records none. Nothing is scanned. */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) =>
  `SELECT ${name("r.RDB$RELATION_NAME")} AS TABLE_NAME, CAST(NULL AS BIGINT) AS ESTIMATED_ROWS ` +
  `FROM RDB$RELATIONS r WHERE r.RDB$VIEW_BLR IS NULL AND ${userRelation("r")}` +
  narrowing(selector, quoteLiteral, "r.RDB$RELATION_NAME") +
  " ORDER BY r.RDB$RELATION_NAME";
