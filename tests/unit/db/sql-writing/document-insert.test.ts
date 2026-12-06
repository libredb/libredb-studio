import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import { SQL_WRITING, sqlWritingFor } from "@/lib/db/sql-writing";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION, censusConnection } from "../../../helpers/census-connection";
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

  test("is declared by every engine whose console text is JSON and that offers test data generation", async () => {
    // The generator refuses such an engine without the row, so no engine may offer the action and leave it out.
    const missing: DatabaseType[] = [];
    for (const type of Object.keys(CENSUS_CONNECTION) as DatabaseType[]) {
      const capabilities = (await createDatabaseProvider(censusConnection(type))).getCapabilities();
      if (capabilities.queryLanguage !== "json" || capabilities.supportsTestDataGeneration !== true) continue;
      if (sqlWritingFor(type).insertDocuments === undefined) missing.push(type);
    }
    expect(missing).toEqual([]);
  });
});
