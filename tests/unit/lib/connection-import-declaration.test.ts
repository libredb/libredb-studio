import { describe, expect, test } from "bun:test";
import { DB_UI_CONFIG, getDBConfig } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";

/**
 * Which shipped entries declare a connection import. A declaration puts a paste box for credentials in the dialog,
 * so the list is written out here, and an entry that gains or loses one changes this test in the same commit.
 */
const DECLARING: readonly DatabaseType[] = ["kubernetes"];

describe("connectionImport", () => {
  test("is declared by exactly the listed entries", () => {
    const declaring = (Object.keys(DB_UI_CONFIG) as DatabaseType[]).filter(
      (type) => getDBConfig(type).connectionImport !== undefined,
    );
    expect(declaring).toEqual([...DECLARING]);
    // A bundled engine's import is read in the browser, by the parser Studio's own table loads.
    for (const type of declaring)
      expect({ type, runs: getDBConfig(type).connectionImport?.runs }).toEqual({ type, runs: "browser" });
  });
});
