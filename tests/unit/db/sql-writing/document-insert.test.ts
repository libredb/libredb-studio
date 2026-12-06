import { describe, expect, test } from "bun:test";
import { SQL_WRITING, sqlWritingFor } from "@/lib/db/sql-writing";
import { legacyRows } from "../../../helpers/legacy-rows";

/**
 * The document insert of the SQL writing contract: the request an engine whose console text is a JSON request takes
 * to insert generated documents, which the test data generator writes in place of an INSERT. It is declared on the
 * engine's own row, so the generator names no engine's request grammar.
 */
describe("insertDocuments", () => {
  test("is declared by no legacy row: MongoDB's, the one, left with its move into its provider package", () => {
    const declaring = Object.entries(legacyRows(SQL_WRITING))
      .filter(([, spec]) => spec.insertDocuments !== undefined)
      .map(([id]) => id);
    expect(declaring).toEqual([]);
  });

  test("is not declared by the no-connection spec", () => {
    expect(sqlWritingFor(undefined).insertDocuments).toBeUndefined();
  });
});
