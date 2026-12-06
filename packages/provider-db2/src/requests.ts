/**
 * Db2's tree click and Generate Query: the two request functions its manifest names at `sqlStatements.requestFunctions`,
 * which Studio calls on its server with the table's path and its columns as `{ name, type }` records. The tree click is
 * ported from Studio's preview projection for Db2 (`DB2_PREVIEW_PROJECTION`, src/lib/db/providers/sql/db2/values.ts at
 * 704cd08d5, written by `projectedPreview` in src/lib/query-generators.ts at that commit), and Generate Query from the
 * shared SELECT Studio wrote for Db2's statement facts at that commit (`generateSelectQuery`), both over the path quoted
 * as Studio's double quoting quoted it. Neither reads the scope: a SELECT is a read whatever the connection's mode.
 *
 * Every column is read as itself except a CLOB, DBCLOB and BLOB, which are left out. Measured on 12.1.0.0 and 11.5.9.0
 * through db2-node 1.0.25, `SELECT *` over `APP.ALLTYPES` answered all 25 columns and three rows exactly as each column
 * read alone, LOB and XML included (K4, fixed), so reading them is no longer the problem. Writing them is: a preview is
 * the grid's inline editor, and a value bound to such a column declared 32768 bytes or longer is lost with no error
 * (K24), so the preview leaves them out rather than offer an edit that is reported saved and dropped. XML is written
 * correctly, and is read.
 */
import type { DialectRequestColumn } from "@libredb/provider-sdk/calls";

/** The declared types a preview leaves out, matched against the type the catalog renders. */
const LEFT_OUT_TYPE = /^(CLOB|DBCLOB|BLOB)\(/;

/** Why a left-out column is not read, written after the list of them in the preview's comment. */
export const DB2_PREVIEW_OMITTED_NOTE =
  "db2-node writes nothing, and reports no error, for an inline edit of a CLOB, DBCLOB or BLOB column, so this " +
  "preview does not offer one; select such a column in a query of your own to read it (docs/providers/db2.md, K24).";

/** The comment above a preview whose column list was not loaded, so nothing could be projected. */
export const DB2_PREVIEW_UNPROJECTED_NOTE =
  "The column list is not loaded, so this reads every column; the grid does not edit a CLOB, DBCLOB or BLOB column " +
  "inline (docs/providers/db2.md, K24).";

/**
 * A name as Studio's double quoting wrote it (`identifierQuoting: "double"`): bare where it reads back bare in lower
 * case, else double-quoted with a double quote doubled.
 */
function quoteName(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/**
 * The table `path` names, each segment quoted and joined by dots. Studio refuses an empty address before it calls a
 * request function, so an empty path here is a defect of the caller, refused in Studio's words.
 */
function tableName(path: readonly string[]): string {
  if (path.length === 0) throw new Error("Cannot generate a query: the object address has no segments.");
  return path.map(quoteName).join(".");
}

/**
 * The tree click (run): the columns but the CLOB, DBCLOB and BLOB ones, under a comment naming each one left out and
 * why; the comment alone where every column is left out; and every column under a note where the column list was not
 * loaded. A left-out name enters the comment quoted as JSON, so a line break in it cannot end the comment, and a line
 * break in its type is written as a space.
 */
export function db2Table(path: readonly string[], columns: readonly DialectRequestColumn[]): string {
  const table = tableName(path);
  if (columns.length === 0) return `-- ${DB2_PREVIEW_UNPROJECTED_NOTE}\nSELECT * FROM ${table};`;
  const read: string[] = [];
  const omitted: string[] = [];
  for (const column of columns) {
    if (LEFT_OUT_TYPE.test(column.type)) {
      omitted.push(`${JSON.stringify(column.name)} ${column.type.replace(/[\r\n]/g, " ")}`);
    } else {
      read.push(quoteName(column.name));
    }
  }
  const statement = `SELECT ${read.join(", ")} FROM ${table};`;
  if (omitted.length === 0) return statement;
  const comment = `-- Not read by this preview: ${omitted.join(", ")}. ${DB2_PREVIEW_OMITTED_NOTE}`;
  return read.length === 0 ? comment : `${comment}\n${statement}`;
}

/**
 * Generate Query (written, not run): every column, each on its own line, or `*` where the column list was not loaded,
 * under `WHERE 1=1` and `LIMIT 100`, as Studio's shared form wrote it for Db2's facts (a constant predicate, a LIMIT row
 * bound, a terminating `;`). Unlike the tree click it reads the LOB columns too, as Studio's form did: the statement is
 * the user's to run, and the grid offers no inline edit of those columns.
 */
export function db2Select(path: readonly string[], columns: readonly DialectRequestColumn[]): string {
  const table = tableName(path);
  const listed = columns.map((column) => `  ${quoteName(column.name)}`).join(",\n") || "  *";
  return `SELECT\n${listed}\nFROM ${table}\nWHERE 1=1\nLIMIT 100;`;
}
