import { describe, expect, test } from "bun:test";
import { DB_UI_CONFIG, getDBConfig } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";

/**
 * Which shipped entries declare a connection import. A declaration puts a paste box for credentials in the dialog,
 * so the list is written out here, and an entry that gains or loses one changes this test in the same commit. An
 * import is a provider package's, read on the server by its importer, so no shipped entry of Studio's own declares one.
 */
const DECLARING: readonly DatabaseType[] = [];

describe("connectionImport", () => {
  test("is declared by exactly the listed entries", () => {
    const declaring = (Object.keys(DB_UI_CONFIG) as DatabaseType[]).filter(
      (type) => getDBConfig(type).connectionImport !== undefined,
    );
    expect(declaring).toEqual([...DECLARING]);
  });
});
