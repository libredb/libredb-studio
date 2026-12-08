/**
 * Firebird's catalog reads: the statements the object surface (./objects) sends to the `RDB$` system tables, and how a
 * row of them reads as the contract's column. Every statement is plain text with positional binds, so the same text
 * reaches the server whichever object it reads, and each column it answers is named by an upper-case alias, which is
 * the name the row's record is keyed by.
 *
 * WHAT IS LEFT OUT. A system object is left out by its `RDB$SYSTEM_FLAG`, which is 0 for an object a user created and
 * 1 or more for one the engine owns (the monitoring and system tables, a CHECK constraint's triggers, an identity
 * column's generator); an old database may hold NULL there for a user's object, so the flag is read through
 * `COALESCE(..., 0)`. A procedure or a function of a package is left out by its `RDB$PACKAGE_NAME`: a package is not
 * a kind the manifest states. The columns read here exist from Firebird 3 on.
 *
 * NAMES. The catalog holds every name as a CHAR, padded with spaces to the column's width, so a name is read with its
 * trailing spaces dropped (`catalogName`), which Firebird ignores in a name too; a leading space of a quoted name is
 * kept.
 *
 * A RELATION'S DETAIL is four statements over one target set, a common table expression each statement opens with:
 * the target's names, the columns, the indexes with their key columns, and the foreign keys with the key they
 * reference. The target set is one relation by its name (`one`), every relation of the kind (`all`), or the first ones
 * of the kind by name, `ROWS ?` binding the caller's bound plus one so a read that reached the bound is told from one
 * that did not (`bounded`). A column's stored default is cast to text in the statement, so no BLOB is read for it; a
 * default longer than the cast's 8191 characters is refused by the server, never cut.
 *
 * A DEFINITION is the text the author wrote, which Firebird keeps in a text BLOB: a view's query, a routine's body and
 * a trigger's body, each from the word after the statement's head, so it is never a whole CREATE statement. It is read
 * through `SUBSTRING` at most `SOURCE_CHARACTER_LIMIT` characters long, with its whole length beside it, so a longer
 * one says where it was cut.
 */
import { type ColumnSchema, SOURCE_CHARACTER_LIMIT } from "@libredb/provider-sdk/calls";
import { unquoteStandard } from "@libredb/provider-sdk/sql";
import { QueryError } from "./errors";

/** A user's object, read on the table aliased `alias`. */
function userObject(alias: string): string {
  return `COALESCE(${alias}.RDB$SYSTEM_FLAG, 0) = 0`;
}

/** The relation kinds and the filter that tells each apart in `RDB$RELATIONS`: a view has the BLR of its query. */
const RELATION_FILTERS: Readonly<Record<string, string>> = {
  table: "r.RDB$VIEW_BLR IS NULL",
  view: "r.RDB$VIEW_BLR IS NOT NULL",
};

/** Each kind's rows: what a listing selects beside nothing else, and the table and filter it reads them from. */
const KIND_ROWS: Readonly<Record<string, { readonly select: string; readonly from: string }>> = {
  table: {
    select: "r.RDB$RELATION_NAME AS NAME",
    from: `RDB$RELATIONS r WHERE ${RELATION_FILTERS.table} AND ${userObject("r")}`,
  },
  view: {
    select: "r.RDB$RELATION_NAME AS NAME",
    from: `RDB$RELATIONS r WHERE ${RELATION_FILTERS.view} AND ${userObject("r")}`,
  },
  procedure: {
    select: "p.RDB$PROCEDURE_NAME AS NAME",
    from: `RDB$PROCEDURES p WHERE p.RDB$PACKAGE_NAME IS NULL AND ${userObject("p")}`,
  },
  function: {
    select: "f.RDB$FUNCTION_NAME AS NAME",
    from: `RDB$FUNCTIONS f WHERE f.RDB$PACKAGE_NAME IS NULL AND ${userObject("f")}`,
  },
  // A trigger's relation, NULL for a database or DDL trigger, which fires on none.
  trigger: {
    select: "t.RDB$TRIGGER_NAME AS NAME, t.RDB$RELATION_NAME AS PARENT",
    from: `RDB$TRIGGERS t WHERE ${userObject("t")}`,
  },
  sequence: { select: "g.RDB$GENERATOR_NAME AS NAME", from: `RDB$GENERATORS g WHERE ${userObject("g")}` },
};

/**
 * The listing of `kind`: each object's name as `NAME`, and a trigger's relation as `PARENT`.
 *
 * @throws {QueryError} For a kind the package lists no objects of.
 */
export function listingStatement(kind: string): string {
  if (!Object.hasOwn(KIND_ROWS, kind)) throw new QueryError(`Firebird has no listing of the kind "${kind}".`);
  const rows = KIND_ROWS[kind] as { readonly select: string; readonly from: string };
  return `SELECT ${rows.select} FROM ${rows.from}`;
}

/** Every kind's count, one row per kind: its id as `KIND` and its count as `N`. */
export const COUNTS_STATEMENT = Object.entries(KIND_ROWS)
  .map(([kind, rows]) => `SELECT '${kind}' AS KIND, COUNT(*) AS N FROM ${rows.from}`)
  .join(" UNION ALL ");

/** Which relations a detail read covers: one by its name, every one of the kind, or the first ones by name. */
export type DetailScope = "one" | "all" | "bounded";

/** The four statements of one detail read, each binding the same values: the name, nothing, or the bound plus one. */
export interface DetailStatements {
  readonly target: string;
  readonly columns: string;
  readonly indexes: string;
  readonly foreignKeys: string;
}

/** The target set's common table expression, `TARGET`, its one column `NAME`. */
function targetSet(kind: string, scope: DetailScope): string {
  const filter = RELATION_FILTERS[kind];
  if (filter === undefined) throw new QueryError(`Firebird has no relation of the kind "${kind}".`);
  const named = scope === "one" ? " AND r.RDB$RELATION_NAME = ?" : "";
  const bounded = scope === "bounded" ? " ORDER BY r.RDB$RELATION_NAME ROWS ?" : "";
  return `WITH TARGET AS (SELECT r.RDB$RELATION_NAME AS NAME FROM RDB$RELATIONS r WHERE ${filter} AND ${userObject("r")}${named}${bounded})`;
}

/**
 * The four statements that read the relations of `kind` `scope` names.
 *
 * @throws {QueryError} For a kind that is no relation.
 */
export function detailStatements(kind: string, scope: DetailScope): DetailStatements {
  const target = targetSet(kind, scope);
  return {
    target: `${target} SELECT t.NAME AS OBJECT_NAME FROM TARGET t ORDER BY t.NAME`,
    columns:
      `${target} SELECT t.NAME AS OBJECT_NAME, rf.RDB$FIELD_NAME AS COLUMN_NAME, f.RDB$FIELD_TYPE AS FIELD_TYPE, ` +
      "f.RDB$FIELD_SUB_TYPE AS FIELD_SUB_TYPE, f.RDB$FIELD_PRECISION AS FIELD_PRECISION, " +
      "f.RDB$FIELD_SCALE AS FIELD_SCALE, f.RDB$CHARACTER_LENGTH AS CHARACTER_LENGTH, " +
      "CASE WHEN COALESCE(rf.RDB$NULL_FLAG, 0) = 1 OR COALESCE(f.RDB$NULL_FLAG, 0) = 1 THEN 1 ELSE 0 END AS NOT_NULL, " +
      "CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS rc " +
      "JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = rc.RDB$INDEX_NAME " +
      "WHERE rc.RDB$RELATION_NAME = t.NAME AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY' " +
      "AND s.RDB$FIELD_NAME = rf.RDB$FIELD_NAME) THEN 1 ELSE 0 END AS IS_PRIMARY, " +
      "CAST(COALESCE(rf.RDB$DEFAULT_SOURCE, f.RDB$DEFAULT_SOURCE) AS VARCHAR(8191) CHARACTER SET UTF8) AS DEFAULT_SOURCE " +
      "FROM TARGET t JOIN RDB$RELATION_FIELDS rf ON rf.RDB$RELATION_NAME = t.NAME " +
      "JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE ORDER BY t.NAME, rf.RDB$FIELD_POSITION",
    indexes:
      `${target} SELECT t.NAME AS OBJECT_NAME, i.RDB$INDEX_NAME AS INDEX_NAME, i.RDB$UNIQUE_FLAG AS UNIQUE_FLAG, ` +
      "s.RDB$FIELD_NAME AS COLUMN_NAME FROM TARGET t JOIN RDB$INDICES i ON i.RDB$RELATION_NAME = t.NAME " +
      "LEFT JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = i.RDB$INDEX_NAME " +
      "ORDER BY t.NAME, i.RDB$INDEX_NAME, s.RDB$FIELD_POSITION",
    foreignKeys:
      `${target} SELECT t.NAME AS OBJECT_NAME, s.RDB$FIELD_NAME AS COLUMN_NAME, ` +
      "uq.RDB$RELATION_NAME AS REFERENCED_TABLE, us.RDB$FIELD_NAME AS REFERENCED_COLUMN FROM TARGET t " +
      "JOIN RDB$RELATION_CONSTRAINTS fk ON fk.RDB$RELATION_NAME = t.NAME AND fk.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY' " +
      "JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = fk.RDB$INDEX_NAME " +
      "JOIN RDB$REF_CONSTRAINTS ref ON ref.RDB$CONSTRAINT_NAME = fk.RDB$CONSTRAINT_NAME " +
      "JOIN RDB$RELATION_CONSTRAINTS uq ON uq.RDB$CONSTRAINT_NAME = ref.RDB$CONST_NAME_UQ " +
      "JOIN RDB$INDEX_SEGMENTS us ON us.RDB$INDEX_NAME = uq.RDB$INDEX_NAME AND us.RDB$FIELD_POSITION = s.RDB$FIELD_POSITION " +
      "ORDER BY t.NAME, fk.RDB$CONSTRAINT_NAME, s.RDB$FIELD_POSITION",
  };
}

/** `column`'s definition, its whole length in characters as `TEXT_LENGTH` and its first characters as `TEXT`. */
function definitionOf(column: string): string {
  return `CHAR_LENGTH(${column}) AS TEXT_LENGTH, SUBSTRING(${column} FROM 1 FOR ${SOURCE_CHARACTER_LIMIT}) AS TEXT`;
}

/**
 * The definition of each kind with a stored source, bound to the object's name: beside the text, a routine's and a
 * trigger's external engine (`ENGINE_NAME`), a function's legacy flag (`LEGACY_FLAG`, a UDF declared from a library)
 * and a trigger's relation (`PARENT`).
 */
const SOURCES: Readonly<Record<string, string>> = {
  view: `SELECT ${definitionOf("r.RDB$VIEW_SOURCE")} FROM RDB$RELATIONS r WHERE r.RDB$RELATION_NAME = ? AND ${RELATION_FILTERS.view} AND ${userObject("r")}`,
  procedure: `SELECT ${definitionOf("p.RDB$PROCEDURE_SOURCE")}, p.RDB$ENGINE_NAME AS ENGINE_NAME FROM RDB$PROCEDURES p WHERE p.RDB$PROCEDURE_NAME = ? AND p.RDB$PACKAGE_NAME IS NULL AND ${userObject("p")}`,
  function: `SELECT ${definitionOf("f.RDB$FUNCTION_SOURCE")}, f.RDB$ENGINE_NAME AS ENGINE_NAME, f.RDB$LEGACY_FLAG AS LEGACY_FLAG FROM RDB$FUNCTIONS f WHERE f.RDB$FUNCTION_NAME = ? AND f.RDB$PACKAGE_NAME IS NULL AND ${userObject("f")}`,
  trigger: `SELECT ${definitionOf("t.RDB$TRIGGER_SOURCE")}, t.RDB$ENGINE_NAME AS ENGINE_NAME, t.RDB$RELATION_NAME AS PARENT FROM RDB$TRIGGERS t WHERE t.RDB$TRIGGER_NAME = ? AND ${userObject("t")}`,
};

/**
 * The definition statement of `kind`.
 *
 * @throws {QueryError} For a kind Firebird keeps no source of.
 */
export function sourceStatement(kind: string): string {
  if (!Object.hasOwn(SOURCES, kind)) throw new QueryError(`Firebird has no stored source of the kind "${kind}".`);
  return SOURCES[kind] as string;
}

/**
 * A name the catalog answered, its padding dropped.
 *
 * @throws {QueryError} For a value that is no text.
 */
export function catalogName(value: unknown): string {
  if (typeof value !== "string")
    throw new QueryError(`Firebird's catalog answered a name that is no text: ${String(value)}.`);
  return value.trimEnd();
}

/** The integer types of `RDB$FIELDS.RDB$FIELD_TYPE`, each with its name and the most digits it holds. */
const INTEGER_FIELDS: ReadonlyMap<number, readonly [string, number]> = new Map([
  [7, ["SMALLINT", 4]],
  [8, ["INTEGER", 9]],
  [16, ["BIGINT", 18]],
  [26, ["INT128", 38]],
]);

/** The text types, each stating its length in characters. */
const TEXT_FIELDS: ReadonlyMap<number, string> = new Map([
  [14, "CHAR"],
  [37, "VARCHAR"],
  [40, "CSTRING"],
]);

/** Every other type, as Firebird spells it. */
const PLAIN_FIELDS: ReadonlyMap<number, string> = new Map([
  [10, "FLOAT"],
  [11, "DOUBLE PRECISION"],
  [27, "DOUBLE PRECISION"],
  [12, "DATE"],
  [13, "TIME"],
  [35, "TIMESTAMP"],
  [28, "TIME WITH TIME ZONE"],
  [29, "TIMESTAMP WITH TIME ZONE"],
  [23, "BOOLEAN"],
  [24, "DECFLOAT(16)"],
  [25, "DECFLOAT(34)"],
]);

/** The BLOB type, and its sub-types that have a name. */
const BLOB_FIELD = 261;
const BLOB_SUB_TYPES: ReadonlyMap<number, string> = new Map([
  [0, "BLOB"],
  [1, "BLOB SUB_TYPE TEXT"],
]);

/**
 * Firebird's spelling of the type a column's `RDB$FIELDS` row declares: an integer type over a NUMERIC or DECIMAL
 * sub-type, or with a scale (a dialect 1 database's NUMERIC), as that type with its precision and scale, the precision
 * the integer type's own where the row states none; a text type with its length in characters; a BLOB by its
 * sub-type.
 *
 * @throws {QueryError} For a type code the package does not know, naming the code.
 */
export function catalogTypeName(row: Readonly<Record<string, unknown>>): string {
  const type = Number(row.FIELD_TYPE);
  const subType = Number(row.FIELD_SUB_TYPE ?? 0);
  const integer = INTEGER_FIELDS.get(type);
  if (integer !== undefined) {
    const scale = -Number(row.FIELD_SCALE ?? 0);
    if (subType !== 1 && subType !== 2 && scale === 0) return integer[0];
    const precision = Number(row.FIELD_PRECISION ?? 0) || integer[1];
    return `${subType === 2 ? "DECIMAL" : "NUMERIC"}(${precision}, ${scale})`;
  }
  const text = TEXT_FIELDS.get(type);
  if (text !== undefined) return `${text}(${Number(row.CHARACTER_LENGTH ?? row.FIELD_LENGTH)})`;
  if (type === BLOB_FIELD) return BLOB_SUB_TYPES.get(subType) ?? `BLOB SUB_TYPE ${subType}`;
  const plain = PLAIN_FIELDS.get(type);
  if (plain === undefined) {
    throw new QueryError(
      `Firebird's catalog declares a column of type code ${type}, which this provider does not read.`,
    );
  }
  return plain;
}

/**
 * The SQL expression that spells, in the statement itself, the type `catalogTypeName` spells from the `RDB$FIELDS` row
 * aliased `alias`, written from the same tables: for a statement whose answer is read as the server answers it, such
 * as the agent's column inventory (./overlay). A type code the package does not know is spelled by its number.
 */
export function typeNameExpression(alias: string): string {
  const type = `${alias}.RDB$FIELD_TYPE`;
  const subType = `${alias}.RDB$FIELD_SUB_TYPE`;
  const scale = `COALESCE(${alias}.RDB$FIELD_SCALE, 0)`;
  const integerCodes = [...INTEGER_FIELDS.keys()].join(", ");
  const digits = [...INTEGER_FIELDS].map(([code, [, most]]) => `WHEN ${code} THEN ${most}`).join(" ");
  const arms = [
    `WHEN ${type} IN (${integerCodes}) AND (COALESCE(${subType}, 0) IN (1, 2) OR ${scale} <> 0) ` +
      `THEN CASE WHEN ${subType} = 2 THEN 'DECIMAL' ELSE 'NUMERIC' END || '(' || ` +
      `COALESCE(NULLIF(${alias}.RDB$FIELD_PRECISION, 0), CASE ${type} ${digits} END) || ', ' || (-${scale}) || ')'`,
    ...[...INTEGER_FIELDS].map(([code, [name]]) => `WHEN ${type} = ${code} THEN '${name}'`),
    ...[...TEXT_FIELDS].map(
      ([code, name]) =>
        `WHEN ${type} = ${code} THEN '${name}(' || COALESCE(${alias}.RDB$CHARACTER_LENGTH, ${alias}.RDB$FIELD_LENGTH) || ')'`,
    ),
    ...[...PLAIN_FIELDS].map(([code, name]) => `WHEN ${type} = ${code} THEN '${name}'`),
    `WHEN ${type} = ${BLOB_FIELD} THEN CASE ${subType} ` +
      [...BLOB_SUB_TYPES].map(([code, name]) => `WHEN ${code} THEN '${name}'`).join(" ") +
      ` ELSE 'BLOB SUB_TYPE ' || ${subType} END`,
  ];
  return `CASE ${arms.join(" ")} ELSE 'TYPE CODE ' || ${type} END`;
}

/** The head of a stored default: the word DEFAULT, as the author wrote it, and the space after it. */
const DEFAULT_HEAD = /^\s*DEFAULT\s+/i;

/**
 * A column's default, read from its stored `DEFAULT` clause: the expression after the word, and its value, which is the
 * literal's text where the expression is one string literal (the manifest's `unquoteStandard`) and the expression
 * itself otherwise. A column with no stored default has none.
 *
 * @throws {QueryError} For a stored default that does not open with DEFAULT.
 */
function columnDefault(source: unknown): Pick<ColumnSchema, "defaultValue" | "defaultExpression"> {
  if (source === null || source === undefined) return {};
  const text = String(source);
  if (!DEFAULT_HEAD.test(text)) {
    throw new QueryError(`Firebird's catalog answered a column default that does not open with DEFAULT: ${text}`);
  }
  const expression = text.replace(DEFAULT_HEAD, "").trimEnd();
  return { defaultValue: unquoteStandard(expression) ?? expression, defaultExpression: expression };
}

/** One row of a detail read's column statement as the contract's column. */
export function columnOf(row: Readonly<Record<string, unknown>>): ColumnSchema {
  return {
    name: catalogName(row.COLUMN_NAME),
    type: catalogTypeName(row),
    nullable: Number(row.NOT_NULL) !== 1,
    isPrimary: Number(row.IS_PRIMARY) === 1,
    ...columnDefault(row.DEFAULT_SOURCE),
  };
}
