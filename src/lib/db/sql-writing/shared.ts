/**
 * The literal, identifier and placeholder forms more than one engine spells alike, and the
 * inline edit and export type name sets and type readers more than one engine reads.
 *
 * The forms are the SDK's shared SQL writing functions (`@libredb/provider-sdk/sql`),
 * re-exported here by name. Studio's SQL writing function table (./index.ts,
 * `SQL_WRITING_FUNCTIONS`) binds each by its export name, its vocabulary name in the SDK's
 * `SHARED_SQL_WRITING_FUNCTIONS`, for every engine whose declaration names it, and an
 * engine's own SQL writing function imports the one it reads, so a change to one shows in the
 * golden output of every engine bound to it, and nowhere else. This module is a leaf: it takes
 * values from the SDK's SQL entry alone, which imports nothing of Studio, and types beside
 * them, so any engine's own SQL writing module can import it first in a fresh process.
 */
import type { NonFiniteWord } from "@/lib/non-finite";
import type { ExportTypeVocabulary, InferredKind } from "./types";

export {
  identifierBacktickBackslash,
  identifierBacktickDoubled,
  identifierBracket,
  identifierDoubleQuoted,
  literalBackslash,
  literalDoubleAndBackslash,
  literalStandard,
  literalUnicode,
  placeholderAtP,
  placeholderColon,
  placeholderDollar,
  placeholderQuestion,
  unquoteBackslash,
  unquoteDoubleAndBackslash,
  unquoteStandard,
  unquoteUnicode,
} from "@libredb/provider-sdk/sql";

// The inline edit type-name sets: the words that make a key column's declared type an
// instant, a 64-bit float or an exact decimal, matched on the type's own first word. An
// engine whose declaration states the same words reads them. "This hook" in their docblocks is the
// inline edit hook, `src/hooks/use-inline-editing.ts`, whose path every measurement ran on.

/**
 * The declared types whose value is an INSTANT, matched on the type's own first word.
 *
 * Every driver here spells the type the way its engine's catalog does, so the set is the
 * union of those spellings and nothing else: `timestamp without time zone` and `timestamp
 * with time zone` (`pg`), `datetime`/`timestamp`/`date` (mysql2), `DATE` and `TIMESTAMP
 * WITH TIME ZONE` (oracledb, uppercase), `datetime2`/`smalldatetime`/`datetimeoffset`
 * (mssql), `DateTime64(6, 'UTC')` and `Date32` (ClickHouse), `timestamp(3) with time zone`
 * (Trino).
 *
 * The SQLite and libsql spellings — `DATE`, `DATETIME`, `TIMESTAMP` — are in this set too,
 * and are read only on the dialects where they mean an instant. SQLite's declaration and
 * libSQL's package manifest state no instant type names, for the same reason their `float64TypeNames`
 * is `"all"`.
 *
 * The FIRST WORD of the type and not a substring of it, which is the whole reason this is
 * a set rather than a `.includes("date")`: PostgreSQL's `daterange`, `tsrange` and
 * `tstzrange` are ranges rendered as text, `'[2024-01-01,2024-02-01)'`, whose text is
 * exactly their identity — a substring test would refuse three perfectly good keys to
 * catch one bad one.
 *
 * `time` and `time with time zone` are deliberately ABSENT. `pg` and `mysql2` both hand a
 * time-of-day back as the string the engine prints (`'10:00:00'`), which is its own
 * identity and matches when sent back, so refusing one would take away a key that works.
 * A date or a timestamp is the opposite: `pg` hands back a JavaScript `Date` for `timestamp
 * with time zone`, and that is the value this whole check exists for. `pg`'s `date` and
 * `timestamp without time zone` arrive as the engine's own text since the provider's per-pool
 * parsers, and so do mysql2's `date`, `datetime` and `timestamp` since the MySQL pool's
 * `dateStrings` (#1388). They are still refused here: the refusal reads the declaration,
 * which is conservative for those rather than wrong.
 */
export const INSTANT_TYPE_NAMES: ReadonlySet<string> = new Set([
  "date",
  "date32",
  "datetime",
  "datetime2",
  "datetime64",
  "datetimeoffset",
  "smalldatetime",
  "timestamp",
  "timestamptz",
]);

/**
 * The declared types that ARE a 64-bit IEEE float, matched on the type's own first word.
 *
 * A JavaScript number is a 64-bit IEEE float, and `String()` of one is the shortest decimal
 * that parses back to the same double — so a value read out of a column of this width is
 * the value the row holds, and the decimal sent back is read by the engine as that same
 * value. MEASURED 2026-09-18: PostgreSQL 16.15 `double precision` and MySQL 8.4.11 `DOUBLE`
 * both answered one row for every one of 0.30000000000000004, 1.5, 0.1, 1e-7 and 1e21 sent
 * back through this hook's own bound-parameter path.
 *
 * The spellings are the engines' own, which is what `QueryResult.columnTypes` carries:
 * `double precision` (`pg`, first word `double`), `double` (mysql2, mssql's `float` is NOT
 * here — see below), `Float64` (ClickHouse), `BINARY_DOUBLE` (oracledb, uppercase),
 * `double` (Trino, DuckDB).
 *
 * TWO WORDS ARE DELIBERATELY ABSENT, because one word means two widths across engines and
 * a key that is refused is only inconvenient while a key that is waved through is wrong:
 *
 * - `float`. MySQL's `FLOAT` is 32 bits; T-SQL's `float` is 64. MEASURED on MySQL 8.4.11,
 *   `zz40_f(k FLOAT)` holding 0.1: mysql2's text protocol hands over the double 0.1, and
 *   `WHERE k IN (0.1)` matched NOTHING — the row holds the 32-bit 0.100000001490116…, and
 *   0.1 is a different number to it. So `float` falls through to that hook's digit rule.
 * - `real`. PostgreSQL's and Trino's are 32 bits; SQLite's is 64. (PostgreSQL happens to
 *   match a `real` key anyway — it infers the parameter's type from the column and re-reads
 *   the decimal at 32-bit precision — but that is `pg`'s doing, not the value's.)
 *
 * Which is why the two words are absent from THIS set and not from the rule: on an engine
 * that has no 32-bit float at all they mean 64 bits and nothing else, and that is what
 * SQLite's declaration and libSQL's package manifest state with `float64TypeNames: "all"`, for those engines only.
 */
export const FLOAT64_TYPE_NAMES: ReadonlySet<string> = new Set(["double", "float8", "float64", "binary_double"]);

/**
 * The declared types that are an EXACT DECIMAL, matched on the type's own first word.
 *
 * A column of one of these holds a decimal of up to 38 digits, and the two drivers that
 * reach this hook with one hand it over as a JavaScript number — a 64-bit IEEE float, which
 * carries 15 to 17 significant decimal digits. So the number in front of the user is a
 * RENDERING of the row's value, the same way a `Date` string is a rendering of an instant,
 * and the decimal it prints can be the key of a DIFFERENT row.
 *
 * MEASURED 2026-09-19 through this hook's own path, on Oracle AI Database 26ai Free
 * 23.26.3.0.0 and SQL Server 2022 CU27 (16.0.4295.3):
 *  - Oracle `zz969_frac(id NUMBER(20,4) PRIMARY KEY)` holding 1234567890123456.7891 and
 *    1234567890123456.8: oracledb hands BOTH rows over as 1234567890123456.8. With only
 *    the first row edited, the check asked the engine, Oracle answered ONE group holding
 *    ONE row, `UPDATE ... WHERE "ID" = :2` went out against `the-neighbour` — the row
 *    nobody edited — and the apply reported "Changes Applied".
 *  - Oracle `NUMBER` with no precision holding .10000000000000000001 and .1: both arrive as
 *    the ONE-digit 0.1, and the UPDATE lands on the row holding .1. So the wrong-row write
 *    happens at one printed digit as readily as at seventeen, which is why no count of
 *    digits can separate these from a value that is its own, and the declaration decides.
 *  - SQL Server `zz969_num(id decimal(20,4) PRIMARY KEY, cash money)` over the same pair:
 *    both rows arrive as 1234567890123456.8, and `922337203685477.5807` in the `money`
 *    column arrives as 922337203685477.6. tedious computes every `decimal`/`numeric` as
 *    `value / 10^scale` and every `money` as an int64 over 10000 (`readNumeric`,
 *    `readMoney`), so the rounding is the driver's arithmetic, not one column's width.
 *    Sent back, that one key UPDATEd BOTH rows: `float` outranks `decimal` in T-SQL, so the
 *    column is widened to meet the parameter `mssql` infers for a fractional number, and
 *    both rows are equal to it. Driven through this hook the count check SAW those two
 *    groups and refused, so SQL Server was not writing a wrong row — it was writing the
 *    right one wherever a rounding happened to be unique, and this rule costs it those
 *    writes. They go anyway: which of the two cases is in front of the user cannot be read
 *    off the value, the safety rests on a type `mssql` infers rather than on anything the
 *    engine promises, and the closed side is the safe side here as in the two sets above.
 *
 * The words are the engines' own, which is what `QueryResult.columnTypes` carries. Oracle
 * spells all of `NUMBER`, `DECIMAL`, `NUMERIC`, `DEC` and `FLOAT` as `NUMBER` in
 * `dbTypeName` — measured on the five declarations in one table — so the one word covers
 * that engine. T-SQL reports `decimal`, `numeric`, `money` and `smallmoney` as themselves.
 *
 * A driver that hands the same column back as a STRING is untouched by this: the string is
 * its own digits and takes the string path in that hook. MEASURED the same day — PostgreSQL 16.15
 * `numeric(20,4)` over `pg`, MySQL 8.4.11 `DECIMAL(20,4)` over mysql2's text AND binary
 * protocols, and DuckDB 1.5.5 `DECIMAL(20,4)` through the `getRowObjectsJson()` the
 * provider reads — all four hand "1234567890123456.7891" over as text, exact to the digit.
 *
 * AND THE COST IS REAL, so it is written down rather than implied: a fractional key that
 * happens to be exactly what the row holds is refused with the rest. MEASURED on the same
 * Oracle, `zz969_ten(id NUMBER(20,4))` holding 123456.7891 and 123456.7892 — two values a
 * double carries exactly — used to be asked about and written to its own row, and now is
 * not. It is refused because nothing in front of the editor tells it apart from the case
 * above: the same column, the same driver, the same shape of decimal, and the difference
 * lives only in digits that never left the engine. A key the editor cannot tell apart from
 * a wrong-row write is the one that hook has always closed, and its whole-number rule
 * refuses a `bigint` past 2^53 for exactly the same reason.
 */
export const EXACT_DECIMAL_TYPE_NAMES: ReadonlySet<string> = new Set([
  "number",
  "numeric",
  "decimal",
  "dec",
  "money",
  "smallmoney",
]);

/**
 * One declared type in lower case with its engine's wrappers off.
 *
 * An engine that spells a nullable or encoded column by WRAPPING the real type states the
 * wrapper as its export type vocabulary's `numericWrapper`, whose one capturing group is the
 * wrapped type; each wrapper it matches comes off before anything else is read, and a type it
 * does not match is read as it stands.
 */
export function unwrappedType(declaredType: string, wrapper: RegExp): string {
  let name = declaredType.trim();
  for (let match = wrapper.exec(name); match !== null; match = wrapper.exec(name)) {
    // Each turn takes a strictly shorter wrapped type, so this cannot spin on a pattern that
    // matches a type without shortening it.
    const inner = match[1]?.trim();
    if (inner === undefined || inner.length >= name.length) break;
    name = inner;
  }
  return name.toLowerCase();
}

/**
 * The first word of an unwrapped declared type, its parameters off: `DateTime64(6, 'UTC')`
 * is `datetime64`, Trino's `timestamp(3) with time zone` is `timestamp`, and `character
 * varying` is `character`, which is in no set here.
 */
export function firstWord(name: string): string {
  return name.split("(")[0].trim().split(/\s+/)[0];
}

// The result export's building blocks: the tables the no-connection row reads, whose words
// an engine with nothing special to say declares the same, and the patterns a declared type
// is read with.

/**
 * How each dialect spells the inferred kinds.
 *
 * The generic set is not portable, and the statement is meant to be run against the
 * engine it was read from: Oracle has no `TEXT` and no `BOOLEAN` before 23c, SQL
 * Server has no `BOOLEAN` at all, and a bare `NUMERIC` on MySQL is `DECIMAL(10,0)` —
 * which silently truncates every decimal it was chosen for. Only the dialects that
 * disagree with the standard spelling appear here; the rest fall through to it,
 * including SQLite, whose column types are advisory affinities anyway.
 */
export const STANDARD_DDL_TYPES: Readonly<Record<InferredKind, string>> = {
  text: "TEXT",
  integer: "BIGINT",
  numeric: "DOUBLE PRECISION",
  boolean: "BOOLEAN",
  timestamp: "TIMESTAMP",
  // `BLOB` is the standard spelling and MySQL, SQLite, Oracle and Cassandra all take
  // it verbatim, so the four that would otherwise need a row here do not get one.
  binary: "BLOB",
};

/** No bare name is written through verbatim: every one is re-spelled from its family. */
export const NOTHING_STANDS_ALONE: readonly string[] = [];

/** No bare name is narrowed below the value the driver hands back, so none is re-spelled. */
export const NO_BARE_SPELLING: Readonly<Record<string, string>> = {};

/** NaN and the infinities written as NULL, by every dialect that cannot store them or was not replayed. */
export const NULL_NON_FINITE: Readonly<Record<NonFiniteWord, string>> = {
  NaN: "NULL",
  Infinity: "NULL",
  "-Infinity": "NULL",
};

/**
 * The family a BARE declared type belongs to, for the names that cannot stand alone.
 *
 * The four biggest providers declare a bare base name — `varchar`, `decimal`,
 * `VARCHAR2`, `nvarchar`, `varbinary` — because a length or a precision cannot be
 * recovered from the wire, and `src/lib/db/providers/sql/column-types.ts` says why it
 * must not be guessed at: a MySQL `varchar(40)` reports `columnLength` 160 under
 * utf8mb4 and 120 under utf8mb3, `mssql` reports 65535 as its sentinel for
 * `varchar(MAX)`, and Oracle reports precision 0 for `COUNT(*)` and scale -127 for
 * `1/3`. So the length is genuinely gone, and a bare name carries exactly as much
 * information as one of the inferred kinds above — which is what this maps it to, so
 * that the dialect tables spell it the same way they spell an inferred column.
 *
 * Measured by replaying the generated `CREATE TABLE` into the engine it was read from:
 *
 *   mysql:  ERROR 1064 … near ',\n  `body` text,'   (the bare `varchar` before it)
 *   oracle: ORA-00906: missing left parenthesis      (the bare VARCHAR2)
 *   mssql:  parses, then INFORMATION_SCHEMA.COLUMNS reports nvarchar length 1,
 *           varchar length 1, varbinary length 1, decimal precision 18 scale 0
 *
 * The silent narrowing is the worst of the three: the file replays and the data is
 * truncated. Two more of the same class were measured and are covered here — `CREATE
 * TABLE t (c decimal)` is `decimal(10,0)` on MySQL and `NUMBER(*,0)` on Oracle, both
 * of which round every decimal the column existed for, and `character` is
 * `character(1)` even on Postgres.
 *
 * Only the four families whose parameters the wire drops are listed. `bit` is measured
 * to narrow to `bit(1)` on Postgres and MySQL and is deliberately NOT here: `pg` hands
 * a bit string back as `"1010"` and `mysql2` hands it back as a Buffer, so the two
 * drivers need different families for the same name, and completing it to one of them
 * would break the INSERT this same export writes for the other.
 */
export const BARE_TYPE_FAMILY: Readonly<Record<string, InferredKind>> = {
  "character varying": "text",
  varchar: "text",
  varchar2: "text",
  nvarchar: "text",
  nvarchar2: "text",
  character: "text",
  char: "text",
  nchar: "text",
  text: "text",
  ntext: "text",
  tinytext: "text",
  mediumtext: "text",
  longtext: "text",
  clob: "text",
  nclob: "text",
  enum: "text",
  set: "text",
  uniqueidentifier: "text",
  rowid: "text",
  binary: "binary",
  varbinary: "binary",
  raw: "binary",
  blob: "binary",
  tinyblob: "binary",
  mediumblob: "binary",
  longblob: "binary",
  bytea: "binary",
  image: "binary",
  numeric: "numeric",
  decimal: "numeric",
  number: "numeric",
  binary_double: "numeric",
  binary_float: "numeric",
  money: "numeric",
  timestamp: "timestamp",
  "timestamp without time zone": "timestamp",
  "timestamp with time zone": "timestamp",
  datetime: "timestamp",
  datetime2: "timestamp",
  smalldatetime: "timestamp",
  datetimeoffset: "timestamp",
  year: "integer",
};

/**
 * A declared type that holds a binary float, spelled the way the providers report it:
 * PostgreSQL's `real` / `double precision`, DuckDB's `FLOAT` / `DOUBLE`, SQLite's
 * declared `REAL`, Oracle's `BINARY_DOUBLE` / `BINARY_FLOAT`, and `float4`/`float8`.
 */
export const FLOAT_TYPE = /^(double( precision)?|real|float\d*|binary_(double|float))$/i;

/**
 * The exact numeric types that can hold an infinity, as the providers spell them: PostgreSQL's
 * `numeric` (14 and later), Snowflake's `DECFLOAT`, and the `decimal`/`number` spellings, with or
 * without a precision. Used only by the CSV writer, which lets `-Infinity` through its formula
 * guard in a numeric column (`toCsv`).
 */
export const EXACT_NUMERIC_TYPE = /^(numeric|decimal|number|decfloat)(\s*\(\s*\d+\s*(,\s*-?\d+\s*)?\))?$/i;

/**
 * The wrapper of a writing that names no engine: it matches no declared type, so every type is
 * read as it stands. A wrapper is an engine's fact, stated as its own `numericWrapper`; the empty
 * negative lookahead `(?!)` fails at every position, and the one capturing group is there because
 * a wrapper names the wrapped type by its one group.
 */
export const NO_TYPE_WRAPPER = /(?!)(.*)/;

/** The patterns a writing that names no engine reads a declared type with: the four above, shared by name. */
export const STANDARD_TYPE_VOCABULARY: ExportTypeVocabulary = {
  bareTypeFamily: BARE_TYPE_FAMILY,
  floatType: FLOAT_TYPE,
  exactNumericType: EXACT_NUMERIC_TYPE,
  numericWrapper: NO_TYPE_WRAPPER,
};
