import { describe, expect, test } from "bun:test";
import type { StoredObject } from "@/lib/db/detailed-object";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import type { SchemaDiff, TableDiff } from "@/lib/schema-diff/types";
import type { ColumnSchema, ForeignKeySchema } from "@/lib/types";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";

// ============================================================================
// New tables are created in the order their foreign keys need, and a foreign key names the table it references by
// that table's path
// ============================================================================

const column = (name: string, extra: Partial<ColumnSchema> = {}): ColumnSchema => ({
  name,
  type: "int",
  nullable: true,
  isPrimary: false,
  ...extra,
});

const table = (path: string[], columns: ColumnSchema[], foreignKeys: ForeignKeySchema[] = []): StoredObject => ({
  name: path[path.length - 1],
  path,
  kind: "table",
  columns,
  indexes: [],
  foreignKeys,
});

const fk = (columnName: string, referencedTable: string, referencedPath?: string[]): ForeignKeySchema => ({
  columnName,
  referencedTable,
  referencedColumn: "id",
  ...(referencedPath === undefined ? {} : { referencedPath }),
});

/** The tables a migration creates, in the order it creates them. */
const created = (sql: string): string[] => [...sql.matchAll(/^CREATE TABLE (\S+)/gm)].map((match) => match[1]);

/** The foreign keys a migration adds after every new table exists. */
function deferredKeys(sql: string): string[] {
  const at = sql.indexOf("-- Foreign keys between new tables");
  if (at < 0) return [];
  return [...sql.slice(at).matchAll(/ADD CONSTRAINT "(fk_[^"]+)"/g)].map((match) => match[1]);
}

/** Where `needle` first appears in `sql`, failing when it does not. */
function at(sql: string, needle: string): number {
  const index = sql.indexOf(needle);
  if (index < 0) throw new Error(`not in the migration: ${needle}\n${sql}`);
  return index;
}

/** The migration Studio's server writes of `diff` for `record`, an engine whose package writes migration statements. */
function serverMigration(diff: SchemaDiff, record: EngineRecord | undefined): string {
  if (record === undefined) throw new Error("the committed packages serve no such engine");
  const answer = writeEngineSql(record, { form: "migration", diff });
  if (!("text" in answer)) throw new Error("Studio's server answered a migration with no text.");
  return answer.text;
}

describe("generateMigrationSQL: new tables follow their foreign keys", () => {
  // Written in the reading's order, a table and its foreign key came before the table the key references existed,
  // and the script stopped at that statement.
  test("a referenced table is created before the table whose foreign key names it", () => {
    const orders = table(["app", "orders"], [column("id"), column("customer_id")], [fk("customer_id", "customers")]);
    const customers = table(["app", "customers"], [column("id")]);
    const anchor = table(["app", "anchor"], [column("id")]);

    const sql = generateMigrationSQL(diffSchemas([anchor], [anchor, orders, customers]), "postgres");

    const created = at(sql, 'CREATE TABLE "app"."customers"');
    expect(created).toBeLessThan(at(sql, 'CREATE TABLE "app"."orders"'));
    expect(created).toBeLessThan(at(sql, 'REFERENCES "app"."customers"("id")'));
  });

  test("a chain is created from its end, and an unrelated table keeps its place", () => {
    const a = table(["app", "a"], [column("b_id")], [fk("b_id", "b")]);
    const b = table(["app", "b"], [column("c_id")], [fk("c_id", "c")]);
    const c = table(["app", "c"], [column("id")]);
    const z = table(["app", "z"], [column("id")]);

    const sql = generateMigrationSQL(diffSchemas([], [z, a, b, c]), "postgres");

    const order = ["z", "c", "b", "a"].map((name) => at(sql, `CREATE TABLE "${name}"`));
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  // `a` references `b`, and `c` and `d` reference nothing. Once `b` is created, `a` is the first table in the reading's
  // order that can be, so it comes before `c` and `d`, which were ready from the start.
  test("a table is created as soon as the table it references is, ahead of later tables that were ready before it", () => {
    const a = table(["app", "a"], [column("b_id")], [fk("b_id", "b")]);
    const b = table(["app", "b"], [column("id")]);
    const c = table(["app", "c"], [column("id")]);
    const d = table(["app", "d"], [column("id")]);

    const sql = generateMigrationSQL(diffSchemas([], [a, b, c, d]), "postgres");

    expect(created(sql)).toEqual(['"b"', '"a"', '"c"', '"d"']);
    expect(deferredKeys(sql)).toEqual([]);
  });

  test("a foreign key to itself or to a table that already exists does not move a table", () => {
    const tree = table(["app", "tree"], [column("id"), column("parent_id")], [fk("parent_id", "tree")]);
    const users = table(["app", "users"], [column("id")]);
    const posts = table(["app", "posts"], [column("user_id")], [fk("user_id", "users")]);

    const sql = generateMigrationSQL(diffSchemas([users], [users, posts, tree]), "postgres");

    expect(at(sql, 'CREATE TABLE "app"."posts"')).toBeLessThan(at(sql, 'CREATE TABLE "app"."tree"'));
    // The self-reference stays with its own table.
    expect(at(sql, 'REFERENCES "app"."tree"("id")')).toBeLessThan(at(sql, "COMMIT;"));
    expect(sql).not.toContain("-- Foreign keys between new tables");
  });

  test("a cycle creates every table first and adds the foreign key that closes it afterwards", () => {
    const a = table(["app", "a"], [column("id"), column("b_id")], [fk("b_id", "b")]);
    const b = table(["app", "b"], [column("id"), column("a_id")], [fk("a_id", "a")]);

    const sql = generateMigrationSQL(diffSchemas([], [a, b]), "postgres");

    const lastCreate = Math.max(at(sql, 'CREATE TABLE "a"'), at(sql, 'CREATE TABLE "b"'));
    const section = at(sql, "-- Foreign keys between new tables that reference each other");
    expect(section).toBeGreaterThan(lastCreate);
    // The key into a table already created stays with its table; the one into a table not yet created waits.
    expect(at(sql, 'ALTER TABLE "b" ADD CONSTRAINT "fk_b_a_id"')).toBeLessThan(section);
    expect(at(sql, 'ALTER TABLE "a" ADD CONSTRAINT "fk_a_b_id"')).toBeGreaterThan(section);
    expect(section).toBeLessThan(at(sql, "COMMIT;"));
  });

  // `d` references `a`, and `a` and `b` reference each other. Broken at the first table in the reading's order, the
  // cycle was "broken" at `d`, which is not on it: `d` was created first and its key deferred under a heading that
  // says the tables reference each other.
  test("a cycle is created before a table that only references it, which keeps its key", () => {
    const d = table(["app", "d"], [column("a_id")], [fk("a_id", "a")]);
    const a = table(["app", "a"], [column("id"), column("b_id")], [fk("b_id", "b")]);
    const b = table(["app", "b"], [column("id"), column("a_id")], [fk("a_id", "a")]);

    const sql = generateMigrationSQL(diffSchemas([], [d, a, b]), "postgres");

    expect(created(sql)).toEqual(['"a"', '"b"', '"d"']);
    // Only the key that closes the cycle waits; `d`'s key is written with `d`, after both tables exist.
    expect(deferredKeys(sql)).toEqual(["fk_a_b_id"]);
  });

  // `x` and `y` reference each other, `a` and `b` reference each other, and `x` references `a`. Breaking the first
  // cycle in the reading's order created `x` before `a` existed, and `x`'s key to `a`, which closes no cycle, waited.
  test("two cycles are each broken inside themselves, and a key from one to the other never waits", () => {
    const a = table(["app", "a"], [column("b_id")], [fk("b_id", "b")]);
    const b = table(["app", "b"], [column("a_id")], [fk("a_id", "a")]);
    const x = table(["app", "x"], [column("y_id"), column("a_id")], [fk("y_id", "y"), fk("a_id", "a")]);
    const y = table(["app", "y"], [column("x_id")], [fk("x_id", "x")]);

    const sql = generateMigrationSQL(diffSchemas([], [x, y, a, b]), "postgres");

    expect(created(sql)).toEqual(['"a"', '"b"', '"x"', '"y"']);
    expect(deferredKeys(sql)).toEqual(["fk_a_b_id", "fk_x_y_id"]);
  });

  // The shape the first break got wrong: `a` and `b` reference each other, `c` and `d` reference each other, and `a`
  // references `d`. Broken at `a`, the first table on a cycle, `a` was created before `d` and its key to `d` waited.
  test("a cycle that references another cycle is created after it", () => {
    const a = table(["a"], [column("id"), column("b_id"), column("d_id")], [fk("b_id", "b"), fk("d_id", "d")]);
    const b = table(["b"], [column("id"), column("a_id")], [fk("a_id", "a")]);
    const c = table(["c"], [column("id"), column("d_id")], [fk("d_id", "d")]);
    const d = table(["d"], [column("id"), column("c_id")], [fk("c_id", "c")]);

    const sql = generateMigrationSQL(diffSchemas([], [a, b, c, d]), "postgres");

    expect(created(sql)).toEqual(['"c"', '"d"', '"a"', '"b"']);
    expect(deferredKeys(sql)).toEqual(["fk_c_d_id", "fk_a_b_id"]);

    // An engine that keeps its keys inside CREATE TABLE names only the keys that close a cycle.
    const inside = generateMigrationSQL(diffSchemas([], [a, b, c, d]), "duckdb");
    expect([...inside.matchAll(/^-- The foreign key on "(\w+)"/gm)].map((match) => match[1])).toEqual(["d_id", "b_id"]);
  });

  // The ordering walks a chain of references from its first table; walked recursively, a chain of 50,000 tables
  // overflowed the stack. Run in a child with a timeout, so an ordering that does not finish fails in seconds.
  test("a chain of 50,000 new tables is ordered from its end", () => {
    const child = Bun.spawnSync({
      cmd: [process.execPath, "tests/unit/schema-diff/fixtures/long-chain-migration.ts", "50000"],
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });

    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual({ created: 50_000, first: "t49999", last: "t0" });
  }, 70_000);

  test("an engine that declares its foreign keys inside CREATE TABLE is ordered too, and a cycle keeps them inside", () => {
    const a = table(["a"], [column("b_id")], [fk("b_id", "b")]);
    const b = table(["b"], [column("id")]);

    const ordered = generateMigrationSQL(diffSchemas([], [a, b]), "sqlite");
    expect(at(ordered, 'CREATE TABLE "b"')).toBeLessThan(at(ordered, 'CREATE TABLE "a"'));

    const cyclic = generateMigrationSQL(
      diffSchemas([], [a, table(["b"], [column("id"), column("a_id")], [fk("a_id", "a")])]),
      "sqlite",
    );
    // A key written inside CREATE TABLE cannot wait for a later statement, so it stays where the engine declares it.
    expect(cyclic).toContain('FOREIGN KEY ("b_id") REFERENCES "b"("id")');
    expect(cyclic).toContain('FOREIGN KEY ("a_id") REFERENCES "a"("id")');
    expect(cyclic).not.toContain("-- Foreign keys between new tables");
  });

  // Such a key references a table the script creates later. An engine that resolves a reference when a row is written
  // takes the script; one that resolves it when the table is created refuses that CREATE TABLE. The script cannot
  // tell which it is written for, so it says what it wrote.
  test("a key kept inside CREATE TABLE that references a table created later is named in a comment before it", () => {
    const a = table(["a"], [column("id"), column("b_id")], [fk("b_id", "b")]);
    const b = table(["b"], [column("id"), column("a_id")], [fk("a_id", "a")]);

    const cyclic = generateMigrationSQL(diffSchemas([], [a, b]), "duckdb");

    const note =
      '-- The foreign key on "b_id" references "b", which this script creates after "a": the tables are on one cycle of foreign keys and this engine declares a foreign key only inside CREATE TABLE. An engine that resolves a reference when its table is created refuses the next statement.';
    expect(at(cyclic, note)).toBeLessThan(at(cyclic, 'CREATE TABLE "a"'));
    expect(cyclic.split(note)).toHaveLength(2);
    // The key that points back at a table already created needs no such line, and neither does an ordered script.
    expect(cyclic).not.toContain('-- The foreign key on "a_id"');
    const ordered = generateMigrationSQL(diffSchemas([], [a, table(["b"], [column("id")])]), "duckdb");
    expect(ordered).not.toContain("-- The foreign key on");
  });

  test("a diff without paths matches a reference to a new table by its name", () => {
    const diff: SchemaDiff = {
      hasChanges: true,
      summary: { added: 2, removed: 0, modified: 0 },
      tables: [
        {
          action: "added",
          tableName: "orders",
          columns: [{ action: "added", columnName: "customer_id", targetType: "int", changes: [] }],
          indexes: [],
          foreignKeys: [
            {
              action: "added",
              columnName: "customer_id",
              targetReferencedTable: "customers",
              targetReferencedColumn: "id",
              changes: [],
            },
          ],
        },
        {
          action: "added",
          tableName: "customers",
          columns: [{ action: "added", columnName: "id", targetType: "int", changes: [] }],
          indexes: [],
          foreignKeys: [],
        } satisfies TableDiff,
      ],
    };

    const sql = generateMigrationSQL(diff, "postgres");

    expect(at(sql, 'CREATE TABLE "customers"')).toBeLessThan(at(sql, 'CREATE TABLE "orders"'));
    expect(sql).toContain('REFERENCES "customers"("id")');
  });
});

describe("generateMigrationSQL: a foreign key names the table it references by its path", () => {
  // A provider spells a referenced table as one string in its own dialect (`sales.customers`). Quoted whole it was
  // `"sales.customers"`, one name that is no table.
  test("a reference into another schema is written segment by segment", () => {
    const anchor = table(["app", "anchor"], [column("id")]);
    const customers = table(["sales", "customers"], [column("id")]);
    const orders = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "sales.customers")]);

    const diff = diffSchemas([anchor, customers], [anchor, customers, orders]);
    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["sales", "customers"]);

    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('REFERENCES "sales"."customers"("id")');
    expect(sql).not.toContain('"sales.customers"');
  });

  test("an unqualified reference resolves in the referencing table's own schema", () => {
    const here = table(["app", "customers"], [column("id")]);
    const there = table(["sales", "customers"], [column("id")]);
    const orders = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "customers")]);

    const diff = diffSchemas([here, there], [here, there, orders]);

    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["app", "customers"]);
    expect(generateMigrationSQL(diff, "postgres")).toContain('REFERENCES "app"."customers"("id")');
  });

  // The collision a bare spelling cannot carry: `app.orders` references `public.customers` while `app.customers`
  // exists. An engine's package spells such a reference qualified (PostgreSQL's does, from any schema but `public`),
  // and the qualified spelling names its table whatever the referencing table's own schema holds.
  test("a qualified reference names its table though the referencing table's own schema holds one of that name", () => {
    const here = table(["app", "customers"], [column("id")]);
    const there = table(["public", "customers"], [column("id")]);
    const orders = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "public.customers")]);

    const diff = diffSchemas([here, there], [here, there, orders]);

    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["public", "customers"]);
    expect(generateMigrationSQL(diff, "postgres")).toContain('REFERENCES "public"."customers"("id")');
  });

  test("a foreign key added to an existing table is placed the same way", () => {
    const customers = table(["sales", "customers"], [column("id")]);
    const before = table(["app", "orders"], [column("customer_id")]);
    const after = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "sales.customers")]);

    const sql = generateMigrationSQL(diffSchemas([customers, before], [customers, after]), "postgres");

    expect(sql).toContain(
      'ALTER TABLE "app"."orders" ADD CONSTRAINT "fk_orders_customer_id" FOREIGN KEY ("customer_id") REFERENCES "sales"."customers"("id");',
    );
  });

  // PostgreSQL's listings leave out an extension's tables, so PostGIS's `public.spatial_ref_sys` is in no reading.
  // Quoted whole, the spelling was `"public.spatial_ref_sys"`, one name that is no table.
  test("a reference the target reading does not hold is written by the path the package gave", () => {
    const anchor = table(["app", "anchor"], [column("id")]);
    const places = table(
      ["app", "places"],
      [column("srid")],
      [fk("srid", "public.spatial_ref_sys", ["public", "spatial_ref_sys"])],
    );

    const diff = diffSchemas([anchor], [anchor, places]);

    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["public", "spatial_ref_sys"]);
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('REFERENCES "public"."spatial_ref_sys"("id")');
    expect(sql).not.toContain('"public.spatial_ref_sys"');
  });

  // Under the compared roots, an absent table is placed the way an added one is: under the source's root.
  test("an absent reference under the target's root is placed under the source's root", () => {
    const anchor = table(["prod", "anchor"], [column("id")]);
    const target = table(["staging", "anchor"], [column("id")]);
    const orders = table(["staging", "orders"], [column("id")], [fk("id", "staging.ghost", ["staging", "ghost"])]);

    const diff = diffSchemas([anchor], [target, orders]);

    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["prod", "ghost"]);
  });

  // The package's path names the table, whatever a bare spelling would resolve to in the referencing table's schema.
  test("a reference that carries a path is placed by it, not by its spelling", () => {
    const here = table(["app", "customers"], [column("id")]);
    const there = table(["public", "customers"], [column("id")]);
    const orders = table(
      ["app", "orders"],
      [column("customer_id")],
      [fk("customer_id", "customers", ["public", "customers"])],
    );

    const diff = diffSchemas([here, there], [here, there, orders]);

    expect(diff.tables[0].foreignKeys[0].targetReferencedPath).toEqual(["public", "customers"]);
    expect(generateMigrationSQL(diff, "postgres")).toContain('REFERENCES "public"."customers"("id")');
  });

  test("a reference with no path that the target reading does not hold, or holds twice, is written as the reading spelled it", () => {
    const orders = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "elsewhere.customers")]);
    const absent = diffSchemas([], [orders]);
    expect(absent.tables[0].foreignKeys[0].targetReferencedPath).toBeUndefined();
    expect(generateMigrationSQL(absent, "postgres")).toContain('REFERENCES "elsewhere.customers"("id")');

    const one = table(["one", "customers"], [column("id")]);
    const two = table(["two", "customers"], [column("id")]);
    const tied = table(["app", "orders"], [column("customer_id")], [fk("customer_id", "customers")]);
    const ambiguous = diffSchemas([one, two], [one, two, tied]);
    expect(ambiguous.tables[0].foreignKeys[0].targetReferencedPath).toBeUndefined();
  });

  test("a reading without paths places no reference", () => {
    const diff = diffSchemas(
      [],
      [
        { name: "customers", columns: [column("id")], indexes: [], foreignKeys: [] },
        {
          name: "orders",
          columns: [column("customer_id")],
          indexes: [],
          foreignKeys: [fk("customer_id", "customers")],
        },
      ],
    );

    expect(diff.tables.flatMap((entry) => entry.foreignKeys).map((key) => key.targetReferencedPath)).toEqual([
      undefined,
    ]);
  });

  // A table addressed by three segments still takes `schema.table` in its REFERENCES: the containers the two tables
  // share are left out, down to the innermost one, which is always kept.
  test("the containers both tables share are left out of the reference, but for the innermost", async () => {
    const mssql = (await servingCommittedPackagesWithFunctions("provider-mssql")).engines.get("mssql");
    const anchor = table(["shop", "dbo", "anchor"], [column("id")]);
    const ext = table(["shop", "s2", "ext"], [column("id")]);
    const orders = table(["shop", "s1", "orders"], [column("id"), column("ext_id")], [fk("ext_id", "s2.ext")]);
    const same = table(["shop", "s1", "lines"], [column("order_id")], [fk("order_id", "orders")]);

    const sql = serverMigration(diffSchemas([anchor], [anchor, orders, same, ext]), mssql);

    const created = at(sql, "CREATE TABLE [shop].[s2].[ext]");
    expect(created).toBeLessThan(at(sql, "CREATE TABLE [shop].[s1].[orders]"));
    expect(created).toBeLessThan(at(sql, "REFERENCES [s2].[ext]([id])"));
    expect(at(sql, "CREATE TABLE [shop].[s1].[orders]")).toBeLessThan(at(sql, "CREATE TABLE [shop].[s1].[lines]"));
    expect(sql).toContain("REFERENCES [s1].[orders]([id])");
  });
});
