/**
 * Db2's tree click and Generate Query, the two request functions its manifest names at `sqlStatements.requestFunctions`,
 * called as Studio's host calls them (`dialectRequestArguments`) and held to the request form at their slots. The tree
 * click is the preview Studio's legacy projection wrote (`DB2_PREVIEW_PROJECTION` in
 * src/lib/db/providers/sql/db2/values.ts at 704cd08d5, written by `projectedPreview` in src/lib/query-generators.ts at
 * that commit), and Generate Query the shared SELECT Studio wrote for Db2's statement facts, both over the path quoted
 * as Studio's double quoting quoted it.
 */
import { describe, expect, test } from "bun:test";
import {
  checkFunctionAnswer,
  type DialectRequestColumn,
  type DialectRequestFunction,
  dialectRequestArguments,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { DB2_FUNCTIONS } from "../../src/overlay";
import { DB2_PREVIEW_OMITTED_NOTE, DB2_PREVIEW_UNPROJECTED_NOTE, db2Select, db2Table } from "../../src/requests";

const [engine] = manifestJson.engines;
const TABLE: DialectRequestFunction = db2Table;
const SELECT: DialectRequestFunction = db2Select;

/** The text `write` answers for `path` and `columns`, held to the request form at `slot`. */
function written(
  write: DialectRequestFunction,
  slot: "/sqlStatements/requestFunctions/table" | "/sqlStatements/requestFunctions/select",
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
): string {
  const text = write(...dialectRequestArguments(path, columns));
  expect(checkFunctionAnswer(slot, text, [path, columns])).toEqual({ kind: "read", answer: text });
  if (text === null) throw new Error(`${slot} answered null`);
  return text;
}

/** The tree click's text for `path` and `columns`. */
const click = (path: readonly string[], columns: readonly DialectRequestColumn[]) =>
  written(TABLE, "/sqlStatements/requestFunctions/table", path, columns);

describe("Db2's tree click", () => {
  test("the manifest names the two functions at the SQL request slots, and the table serves them", () => {
    expect(engine?.sqlStatements?.requestFunctions).toEqual({ table: "db2Table", select: "db2Select" });
    const stated = readFunctionSlots(engine).names.filter(({ slot }) => slot.startsWith("/sqlStatements/"));
    expect(stated).toEqual([
      { slot: "/sqlStatements/requestFunctions/table", name: "db2Table" },
      { slot: "/sqlStatements/requestFunctions/select", name: "db2Select" },
    ]);
    expect(DB2_FUNCTIONS.db2.db2Table).toBe(db2Table);
    expect(DB2_FUNCTIONS.db2.db2Select).toBe(db2Select);
  });

  test("Generate Query lists every column under WHERE 1=1 and LIMIT 100, as Studio's shared form wrote it", () => {
    const columns: DialectRequestColumn[] = [
      { name: "ID", type: "INTEGER" },
      { name: "doc", type: "CLOB(1048576)" },
      { name: 'q"t', type: "VARCHAR(10)" },
    ];
    expect(written(SELECT, "/sqlStatements/requestFunctions/select", ["APP", "T"], columns)).toBe(
      'SELECT\n  "ID",\n  doc,\n  "q""t"\nFROM "APP"."T"\nWHERE 1=1\nLIMIT 100;',
    );
    expect(written(SELECT, "/sqlStatements/requestFunctions/select", ["APP", "T"], [])).toBe(
      'SELECT\n  *\nFROM "APP"."T"\nWHERE 1=1\nLIMIT 100;',
    );
  });

  test("a table's preview leaves out the CLOB, DBCLOB and BLOB columns under a note naming each", () => {
    const columns: DialectRequestColumn[] = [
      { name: "ID", type: "INTEGER" },
      { name: "doc", type: "CLOB(1048576)" },
      { name: "NOTE", type: "DBCLOB(4096)" },
      { name: "PIC", type: "BLOB(32768)" },
      { name: "X", type: "XML" },
    ];
    expect(click(["APP", "ALLTYPES"], columns)).toBe(
      `-- Not read by this preview: "doc" CLOB(1048576), "NOTE" DBCLOB(4096), "PIC" BLOB(32768). ${DB2_PREVIEW_OMITTED_NOTE}\n` +
        'SELECT "ID", "X" FROM "APP"."ALLTYPES";',
    );
    // A lower-case name that reads bare stays bare, as Studio's double quoting left it.
    expect(click(["app", "t"], [{ name: "id", type: "INTEGER" }])).toBe("SELECT id FROM app.t;");
    // Every column left out: the note alone, no statement.
    expect(click(["APP", "LOBS"], [{ name: "B", type: "BLOB(1024)" }])).toBe(
      `-- Not read by this preview: "B" BLOB(1024). ${DB2_PREVIEW_OMITTED_NOTE}`,
    );
  });

  test("with no column list loaded the preview reads every column under the unprojected note", () => {
    expect(click(["APP", "T"], [])).toBe(`-- ${DB2_PREVIEW_UNPROJECTED_NOTE}\nSELECT * FROM "APP"."T";`);
  });

  test("the notes are the legacy projection's, a left-out name is quoted as JSON and a line break in a type is a space", () => {
    expect(DB2_PREVIEW_OMITTED_NOTE).toBe(
      "db2-node writes nothing, and reports no error, for an inline edit of a CLOB, DBCLOB or BLOB column, so this " +
        "preview does not offer one; select such a column in a query of your own to read it (docs/providers/db2.md, K24).",
    );
    expect(DB2_PREVIEW_UNPROJECTED_NOTE).toBe(
      "The column list is not loaded, so this reads every column; the grid does not edit a CLOB, DBCLOB or BLOB column " +
        "inline (docs/providers/db2.md, K24).",
    );
    expect(click(["APP", "T"], [{ name: "a\nb", type: "CLOB(1)\r\n" }])).toBe(
      `-- Not read by this preview: "a\\nb" CLOB(1)  . ${DB2_PREVIEW_OMITTED_NOTE}`,
    );
  });
});
