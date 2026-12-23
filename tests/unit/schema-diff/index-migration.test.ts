import { describe, expect, test } from "bun:test";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { IndexSchema } from "@/lib/types";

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

/** A table whose indexes the reading states, some of them as a constraint's own. */
function products(name: string, indexes: IndexSchema[], key: readonly string[] = ["id"]): DetailedObject {
  return {
    name,
    kind: "table",
    path: [name],
    columns: ["id", "sku", "email"].map((column) => ({
      name: column,
      type: "TEXT",
      nullable: !key.includes(column),
      isPrimary: key.includes(column),
    })),
    indexes,
    foreignKeys: [],
  };
}

// The engine builds the index of a constraint itself and refuses CREATE INDEX and DROP INDEX on it: measured on SQLite,
// "object name reserved for internal use" and "index associated with UNIQUE or PRIMARY KEY constraint cannot be dropped".
describe("an index a constraint owns", () => {
  const skuKey: IndexSchema = { name: "sqlite_autoindex_p_2", columns: ["sku"], unique: true, constraint: "unique" };
  const idKey: IndexSchema = { name: "sqlite_autoindex_p_1", columns: ["id"], unique: true, constraint: "primary-key" };
  const created = { name: "by_email", columns: ["email"], unique: true };

  /** The lines of the migration from `source` to `target` that name an index or a constraint. */
  const lines = (source: DetailedObject[], target: DetailedObject[]) =>
    generateMigrationSQL(diffSchemas(source, target), "sqlite")
      .split("\n")
      .filter((line) => /index|constraint|primary key on/i.test(line));

  test("a new table says its unique constraint is not written, writes the index a user created, and leaves the key to its own line", () => {
    expect(lines([], [products("p", [idKey, skuKey, created])])).toEqual([
      '-- The unique constraint on (sku) of p is not written: the engine keeps its index "sqlite_autoindex_p_2" itself, with no index statement for it. Add the constraint by hand.',
      'CREATE UNIQUE INDEX "by_email" ON "p" ("email");',
    ]);
  });

  test("a key's index listed on both sides is no change where only one reading states its owner", () => {
    const unowned: IndexSchema = { name: idKey.name, columns: ["id"], unique: true };
    const [before, after] = [products("p", [unowned]), products("p", [idKey])];
    expect(diffSchemas([before], [after]).hasChanges).toBe(false);
    expect(diffSchemas([after], [before]).hasChanges).toBe(false);
  });

  test("one key is one key, whatever order the readings list its columns in", () => {
    const key = ["id", "sku"];
    const table = products("p", [], key);
    const turned = { ...products("p", [{ ...idKey, columns: key }], key), columns: [...table.columns].reverse() };
    expect(diffSchemas([table], [turned]).hasChanges).toBe(false);
  });

  test("an engine that declines a new table's key says so once, whatever index the key had", () => {
    const written = generateMigrationSQL(diffSchemas([], [products("p", [idKey])]), "trino");
    expect(written.split("\n").filter((line) => /primary key/i.test(line))).toEqual([
      "-- Trino: Cannot declare a primary key. Trino SQL has no primary-key constraint.",
    ]);
  });

  test("a constraint added to or removed from a table is named in place of an index statement", () => {
    const [bare, keyed] = [products("p", [idKey]), products("p", [idKey, skuKey])];
    expect(lines([bare], [keyed])).toEqual([
      '-- The unique constraint on (sku) of p is not written: the engine keeps its index "sqlite_autoindex_p_2" itself, with no index statement for it. Add the constraint by hand.',
    ]);
    expect(lines([keyed], [bare])).toEqual([
      '-- The unique constraint on (sku) of p is not removed: the engine keeps its index "sqlite_autoindex_p_2" itself, with no index statement for it. Remove the constraint by hand.',
    ]);
  });

  test("a primary key is named only where the tables' keys differ, since an engine can keep a key with no index", () => {
    // SQLite builds no index for an INTEGER PRIMARY KEY, and its package listed none for any key before 0.2.0.
    const [unindexed, indexed] = [products("p", []), products("p", [idKey])];
    expect(diffSchemas([unindexed], [indexed]).hasChanges).toBe(false);
    expect(diffSchemas([indexed], [unindexed]).hasChanges).toBe(false);

    const wide: IndexSchema = { ...idKey, columns: ["id", "sku"] };
    expect(lines([unindexed], [products("p", [wide], ["id", "sku"])])).toEqual([
      '-- The primary key on (id, sku) of p is not written: the engine keeps its index "sqlite_autoindex_p_1" itself, with no index statement for it. Add the constraint by hand.',
    ]);
    expect(lines([products("p", [wide], ["id", "sku"])], [unindexed])).toEqual([
      '-- The primary key on (id, sku) of p is not removed: the engine keeps its index "sqlite_autoindex_p_1" itself, with no index statement for it. Remove the constraint by hand.',
    ]);
    // The same columns in another order are another key, which only the two indexes tell, whatever each is called.
    const turned: IndexSchema = { ...idKey, name: "sqlite_autoindex_p_2", columns: ["sku", "id"] };
    expect(
      lines([products("p", [wide], ["id", "sku"])], [products("p", [turned], ["id", "sku"])]).map((line) =>
        line.slice(0, line.indexOf(":")),
      ),
    ).toEqual([
      "-- The primary key on (id, sku) of p is not removed",
      "-- The primary key on (sku, id) of p is not written",
    ]);
  });

  test("one constraint read under two index names is no change, since the engine names the index", () => {
    const renamed: IndexSchema = { ...skuKey, name: "sqlite_autoindex_p_9" };
    expect(diffSchemas([products("p", [skuKey, created])], [products("p", [created, renamed])]).hasChanges).toBe(false);
  });

  test("a constraint whose columns changed is named on both sides", () => {
    const wider = { ...skuKey, columns: ["sku", "email"] };
    expect(lines([products("p", [skuKey])], [products("p", [wider])])).toEqual([
      '-- The unique constraint on (sku) of p is not removed: the engine keeps its index "sqlite_autoindex_p_2" itself, with no index statement for it. Remove the constraint by hand.',
      '-- The unique constraint on (sku, email) of p is not written: the engine keeps its index "sqlite_autoindex_p_2" itself, with no index statement for it. Add the constraint by hand.',
    ]);
  });

  test("an index that became a constraint's own is dropped by its statement, and the constraint is named", () => {
    const own = { name: "p_sku_key", columns: ["sku"], unique: true };
    expect(
      lines([products("p", [own])], [products("p", [{ ...own, columns: ["email"], constraint: "unique" }])]),
    ).toEqual([
      'DROP INDEX IF EXISTS "p_sku_key";',
      '-- The unique constraint on (email) of p is not written: the engine keeps its index "p_sku_key" itself, with no index statement for it. Add the constraint by hand.',
    ]);
    // A reading that listed the index before it stated the owner holds the same index without it, which is no change.
    expect(diffSchemas([products("p", [own])], [products("p", [{ ...own, constraint: "unique" }])]).hasChanges).toBe(
      false,
    );
  });

  test("a foreign key's index gets no line, since the key itself is compared and written", () => {
    const fk: IndexSchema = { name: "fk_index", columns: ["sku"], unique: false, constraint: "foreign-key" };
    expect(lines([products("p", [])], [products("p", [fk])])).toEqual([]);
    expect(lines([products("p", [fk])], [products("p", [])])).toEqual([]);
  });

  test("a line break in a name cannot end the comment", () => {
    const hostile: IndexSchema = { ...skuKey, name: "x\nDROP TABLE p;", columns: ["a\nb"] };
    const [line, ...rest] = lines([products("p", [])], [products("p", [hostile])]);
    expect(rest).toEqual([]);
    expect(line).toContain('on (a b) of p is not written: the engine keeps its index "x DROP TABLE p;" itself');
  });
});
