/**
 * A dropped column in SQLite's migration, run on a live engine: the manifest names Studio's shared `dropColumnStandard`
 * at `migrationDdl.dropColumn`, whose statement is `ALTER TABLE <table> DROP COLUMN <column>;` as the SDK's
 * `SHARED_MIGRATION_DDL_FUNCTIONS` documents it, so each case runs that text as Studio's server writes it (the package's
 * tests import no Studio module). SQLite takes DROP COLUMN since 3.35.0.
 * Each database is `:memory:` through `node:sqlite`, the one driver the package opens, so no case reads a file and the
 * three platforms reach the same step; on macOS Bun serves `node:sqlite` from Apple's system SQLite, at least 3.35.0 on
 * every supported macOS. A column SQLite cannot drop is refused by SQLite with its own error, never silently.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const [engine] = manifestJson.engines;

/** The statement `dropColumnStandard` writes for `column` of `table`, both quoted as SQLite's quoting quotes them. */
const dropColumn = (column: string, table: string): string => `ALTER TABLE ${table} DROP COLUMN ${column};`;

/** The column names of `table`, in their order, as SQLite reports them. */
function columnsOf(database: DatabaseSync, table: string): string[] {
  return database
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => String(row.name));
}

/** Runs `body` on a fresh in-memory database holding `"orders"`, and closes it whatever `body` does. */
function withOrders(body: (database: DatabaseSync) => void): void {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec('CREATE TABLE "orders" ("id" INTEGER PRIMARY KEY, "old" TEXT, "note" TEXT)');
    body(database);
  } finally {
    database.close();
  }
}

describe("SQLite's migration drops a column", () => {
  test("a removed column is dropped by the shared ALTER TABLE ... DROP COLUMN the manifest names", () => {
    expect(engine.migrationDdl.dropColumn).toBe("dropColumnStandard");
    withOrders((database) => {
      database.exec(dropColumn('"old"', '"orders"'));
      expect(columnsOf(database, '"orders"')).toEqual(["id", "note"]);
    });
  });

  test("an indexed column is dropped once the migration has dropped its index first", () => {
    // The migration writes a dropped index before a removed column (`dropIndexStandard`, then the column's drop).
    withOrders((database) => {
      database.exec('CREATE INDEX "ix_old" ON "orders" ("old")');
      database.exec('DROP INDEX IF EXISTS "ix_old";');
      database.exec(dropColumn('"old"', '"orders"'));
      expect(columnsOf(database, '"orders"')).toEqual(["id", "note"]);
    });
  });

  test("a PRIMARY KEY column is refused by SQLite with its own error, and the table keeps it", () => {
    withOrders((database) => {
      expect(() => database.exec(dropColumn('"id"', '"orders"'))).toThrow("cannot drop PRIMARY KEY column");
      expect(columnsOf(database, '"orders"')).toEqual(["id", "old", "note"]);
    });
  });
});
