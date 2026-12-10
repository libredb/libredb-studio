import { describe, expect, test } from "bun:test";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import type { DetailedObject } from "@/lib/db/detailed-object";

function table(columns: string[], indexColumns: string[], unique = false): DetailedObject {
  return {
    name: "items",
    kind: "table",
    path: ["items"],
    columns: columns.map((name) => ({ name, type: "INTEGER", nullable: true, isPrimary: false })),
    indexes: [{ name: "idx_items", columns: indexColumns, unique }],
    foreignKeys: [],
  };
}

describe("schema comparison through index migration", () => {
  for (const dialect of ["postgres"] as const) {
  }

  test("a composite index's column order is a schema change and the index is recreated in the target order", () => {
    const diff = diffSchemas([table(["a", "b"], ["a", "b"])], [table(["a", "b"], ["b", "a"])]);
    expect(diff.hasChanges).toBe(true);
    expect(diff.tables[0].indexes[0].action).toBe("modified");
    expect(generateMigrationSQL(diff, "postgres")).toContain('CREATE INDEX "idx_items" ON "items" ("b", "a");');
  });

  test("commas in column names cannot hide a changed index", () => {
    const diff = diffSchemas(
      [table(["a,b", "c", "a", "b,c"], ["a,b", "c"])],
      [table(["a,b", "c", "a", "b,c"], ["a", "b,c"])],
    );
    expect(diff.hasChanges).toBe(true);
    expect(generateMigrationSQL(diff, "postgres")).toContain('CREATE INDEX "idx_items" ON "items" ("a", "b,c");');
  });

  // No legacy dialect declines index DDL since Snowflake, the last, moved into its provider package (backlog PP392).
});
