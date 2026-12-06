/**
 * The migration DDL registry is total over the bundled ids, `BundledEngineId`, each row its declaration's migration DDL
 * composed with Studio's migration DDL function table (docs/providers/CONTRACT.md, clause M-80). No reader reads a row
 * by type: the schema diff reads an engine's row from its catalog entry (tests/unit/db/migration-ddl/from-entry.test.ts).
 */
import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import { composeMigrationDdl, MIGRATION_DDL, MIGRATION_DDL_FUNCTIONS } from "@/lib/db/migration-ddl";
import { DEFAULT_CONNECTION_TYPE } from "@/lib/db/default-connection-type";
import { NO_CONNECTION_MIGRATION_DDL } from "@/lib/db/migration-ddl/no-connection";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { legacyRows } from "../../../helpers/legacy-rows";

/** The shipped engines whose declaration or manifest refuses table DDL, read from the committed JSON. */
const REFUSING = shippedEngines().filter(({ declaration }) => declaration.migrationDdl?.tableDdl === "refused");

const ids = Object.keys(MIGRATION_DDL) as BundledEngineId[];

describe("migration DDL registry census", () => {
  test("one row per shipped type id", () => {
    expect([...ids].sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
    expect(Object.keys(BUNDLED_MIGRATION_DDL).sort()).toEqual([...ids].sort());
  });

  for (const id of SHIPPED_DATABASE_TYPES) {
    test(`${id}: the row is its declaration's migration DDL composed with Studio's migration DDL function table`, () => {
      expect(legacyRows(MIGRATION_DDL)[id]).toEqual(
        composeMigrationDdl(id, legacyRows(BUNDLED_MIGRATION_DDL)[id], MIGRATION_DDL_FUNCTIONS),
      );
    });
  }

  test("every row is its own object, distinct from the no-connection spec", () => {
    const rows = ids.map((id) => legacyRows(MIGRATION_DDL)[id]);
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).not.toContain(NO_CONNECTION_MIGRATION_DDL);
  });

  test("the registry is frozen", () => {
    expect(Object.isFrozen(MIGRATION_DDL)).toBe(true);
  });

  test("the refused ids are the legacy engines whose declaration refuses table DDL", () => {
    // Vacuity over every shipped engine: some refuse table DDL, and not every one.
    expect(REFUSING.length).toBeGreaterThan(0);
    expect(REFUSING.length).toBeLessThan(shippedEngines().length);
    expect<readonly string[]>(ids.filter((id) => legacyRows(MIGRATION_DDL)[id].tableDdl === "refused").sort()).toEqual(
      REFUSING.filter(({ layout }) => layout === "legacy")
        .map(({ id }) => id)
        .sort(),
    );
  });

  test("the no-connection dialect is the word SchemaDiff passed, the default connection type", () => {
    expect(DEFAULT_CONNECTION_TYPE).toBe("postgres");
  });
});
