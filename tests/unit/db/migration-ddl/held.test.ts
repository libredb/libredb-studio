/**
 * Studio holds a migration DDL row for every engine it ships and composes none for a provider package's engine
 * (docs/providers/CONTRACT.md, C-106), so the schema diff refuses such an engine's migration by name
 * (`MIGRATION_DDL_NOT_HELD_REFUSAL`) rather than read a row by type.
 */
import { describe, expect, test } from "bun:test";
import { MIGRATION_DDL, MIGRATION_DDL_NOT_HELD_REFUSAL, migrationDdlHeld } from "@/lib/db/migration-ddl";

describe("migrationDdlHeld", () => {
  test("Studio holds a migration DDL row for every engine it ships, and none for a package engine's id or a prototype key", () => {
    const ids = Object.keys(MIGRATION_DDL);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(migrationDdlHeld(id)).toBe(true);
    for (const id of ["acmeheldddl", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(migrationDdlHeld(id)).toBe(false);
    }
    // One SQL comment line, so the copyable view holds inert text.
    expect(MIGRATION_DDL_NOT_HELD_REFUSAL.startsWith("-- ")).toBe(true);
    expect(MIGRATION_DDL_NOT_HELD_REFUSAL.includes("\n")).toBe(false);
  });
});
