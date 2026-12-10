/**
 * Couchbase's tree click and Generate Query, the two request functions its manifest names at
 * `sqlStatements.requestFunctions`, called as Studio's host calls them (`dialectRequestArguments`) and held to the
 * request form at their slots. Each text is the one Studio's legacy forms wrote (`COUCHBASE_GENERATOR_TABLE` and
 * `COUCHBASE_GENERATOR_SELECT` in src/lib/db/providers/document/couchbase/generators.ts at 99045ca7a), composed over
 * the path quoted as Studio's backtick-always quoting quoted it.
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
import { COUCHBASE_FUNCTIONS } from "../../src/overlay";
import { couchbaseSelect, couchbaseTable } from "../../src/requests";

const [engine] = manifestJson.engines;
const TABLE: DialectRequestFunction = couchbaseTable;
const SELECT: DialectRequestFunction = couchbaseSelect;

/** The text `write` answers for `path` and `columns`, held to the request form at `slot`. */
function written(
  write: DialectRequestFunction,
  slot: "/sqlStatements/requestFunctions/table" | "/sqlStatements/requestFunctions/select",
  path: readonly string[],
  columns: readonly DialectRequestColumn[] = [],
): string {
  const text = write(...dialectRequestArguments(path, columns));
  expect(checkFunctionAnswer(slot, text, [path, columns])).toEqual({ kind: "read", answer: text });
  if (text === null) throw new Error(`${slot} answered null`);
  return text;
}

describe("Couchbase's request functions", () => {
  test("the manifest names the two functions at the SQL request slots, and the table serves them", () => {
    expect(engine?.sqlStatements?.requestFunctions).toEqual({ table: "couchbaseTable", select: "couchbaseSelect" });
    expect(readFunctionSlots(engine).names).toEqual(
      expect.arrayContaining([
        { slot: "/sqlStatements/requestFunctions/table", name: "couchbaseTable" },
        { slot: "/sqlStatements/requestFunctions/select", name: "couchbaseSelect" },
      ]),
    );
    expect(COUCHBASE_FUNCTIONS.couchbase.couchbaseTable).toBe(couchbaseTable);
    expect(COUCHBASE_FUNCTIONS.couchbase.couchbaseSelect).toBe(couchbaseSelect);
  });

  test("a tree click and Generate Query read the document key as __id and each field through the alias d", () => {
    const path = ["travel-sample", "inventory", "airline"];
    expect(written(TABLE, "/sqlStatements/requestFunctions/table", path)).toBe(
      "SELECT META(d).id AS __id, d.* FROM `travel-sample`.`inventory`.`airline` AS d;",
    );
    const columns: DialectRequestColumn[] = [
      { name: "__id", type: "string" },
      { name: "name", type: "string" },
      { name: "call`sign", type: "string" },
    ];
    expect(written(SELECT, "/sqlStatements/requestFunctions/select", path, columns)).toBe(
      [
        "SELECT",
        "  META(d).id AS __id,",
        "  d.`name`,",
        "  d.`call``sign`",
        "FROM `travel-sample`.`inventory`.`airline` AS d",
        "WHERE 1=1",
        "LIMIT 100;",
      ].join("\n"),
    );
    // With no fields beside the key, the whole document is read through the alias.
    expect(written(SELECT, "/sqlStatements/requestFunctions/select", path, [{ name: "__id", type: "string" }])).toBe(
      "SELECT\n  META(d).id AS __id,\n  d.*\nFROM `travel-sample`.`inventory`.`airline` AS d\nWHERE 1=1\nLIMIT 100;",
    );
  });

  test("every segment is backtick-quoted, a backtick doubled, and a path with no segments is refused", () => {
    expect(written(TABLE, "/sqlStatements/requestFunctions/table", ["b`1", "s", "c"])).toBe(
      "SELECT META(d).id AS __id, d.* FROM `b``1`.`s`.`c` AS d;",
    );
    expect(() => couchbaseTable([])).toThrow("Cannot generate a query: the object address has no segments.");
  });
});
