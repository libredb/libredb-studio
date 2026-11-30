/**
 * The migration a schema diff writes for a libSQL connection; the generator's rules over every engine are
 * tests/unit/schema-diff/migration-generator.test.ts.
 */
import { expect, test } from "bun:test";
import { generateMigrationSQL } from "@/lib/schema-diff/migration-generator";
import { makeModifiedTableDiff } from "../../../helpers/schema-diff-fixtures";

test("libSQL declines both directions too, because SQLite declares a key only in CREATE TABLE", () => {
  // Measured over Hrana on sqld 0.24.33: `ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY
  // (c) REFERENCES u(id)` is "near CONSTRAINT ... syntax error", and so is the DROP.
  // The generic branch would emit both, so both are declined here - and the column
  // statements around them are NOT: libSQL accepts ADD COLUMN and DROP COLUMN, which
  // is what makes this narrower than SQLite's own branch.
  const sql = generateMigrationSQL(makeModifiedTableDiff(), "libsql");

  expect(sql).not.toContain("ADD CONSTRAINT");
  expect(sql).not.toContain("DROP CONSTRAINT");
  expect(sql).toContain("-- libSQL: Cannot add a foreign key");
  expect(sql).toContain("-- libSQL: Cannot drop a foreign key");
  expect(sql).toContain("ADD COLUMN");
  expect(sql).toContain("DROP COLUMN");
  // SQLite runs its own transaction and this provider could not continue one it
  // emitted, so the file carries no wrapper.
  expect(sql).not.toContain("BEGIN;");
});
