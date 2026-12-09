/**
 * DuckDB's agent catalog reads and estimating plan, run against a real embedded DuckDB: ported by title from the DuckDB
 * arms of Studio's tests/unit/lib/agent/composed-sql.test.ts at 1689df5c3, where they ran the legacy overlay's
 * composers through `composeCatalogRead` and `composeEstimatingExplain`. Here each composer of this package's overlay
 * is called with the literal writer Studio hands it (`literalStandard`, the one this engine's SQL writing names), and
 * the estimating plan is the manifest's prefix before the statement, as Studio composes it. tests/unit/overlay.test.ts
 * holds the composed text byte for byte to the legacy golden file; this file holds what the engine answers for it.
 * Studio's agent statement guard, which the core arms also read the text through, is Studio's and is held there.
 *
 * Gate 4 pin: DuckDB v1.5.5 via @duckdb/node-api. The fixture carries the two shapes that broke the other engines'
 * catalog reads - a COMPOSITE foreign key (B8's cross-product) and a constraint-backed index carrying no DDL text
 * (B25) - so a regression in either shows up as wrong rows rather than as a passing string test.
 *
 * The fixture is an in-memory database, since no case reads a file. One CI run on 2026-12-08 spent past bun's 5 s
 * hook default in this setup when it built a file database, on an Ubuntu runner, while 12 passing runs read from CI
 * logs took the whole file in 0.3 to 3.2 s; why that run was slow is not known. The disk writes are the one part of the
 * setup no case needs: measured on 2026-12-09 over 20 runs each, with another test file running beside them, the
 * setup's statements took 22 to 28 ms on a file and 5 to 7 ms in memory. The rest of the setup, loading the driver's
 * native addon, cannot be made smaller here, so the hook states 30 s: far above that slow run and the 46 to 61 ms
 * measured beside another file, and still a failure for a setup that never ends.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentCatalogKind, AgentCatalogSelector } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "../../src/overlay";
import { NPM_DRIVER } from "../helpers/served";

const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

/** The catalog read of `selector`'s kind, columns where it names none, as Studio composes it. */
function compose(selector: AgentCatalogSelector & { readonly kind?: AgentCatalogKind }): string {
  return COMPOSERS[selector.kind ?? "columns"](selector, literalStandard);
}

/** The estimating plan of `sql`: the manifest's prefix before the trimmed statement, as Studio composes it. */
function estimate(sql: string): string {
  return `${manifest.engines[0].agent.overlay.dialect.planEstimate.prefix} ${sql.trim()}`;
}

let connection: { runAndReadAll: (sql: string) => Promise<{ getRowObjectsJson: () => unknown[] }> };
let closeAll: () => void;

/** Runs a composed statement on the fixture and hands back its rows as plain JSON. */
async function rows(sql: string): Promise<Record<string, unknown>[]> {
  const result = await connection.runAndReadAll(sql);
  return result.getRowObjectsJson() as Record<string, unknown>[];
}

beforeAll(async () => {
  const { DuckDBInstance } = await NPM_DRIVER();
  const instance = await DuckDBInstance.create(":memory:");
  const open = await instance.connect();
  connection = open;
  closeAll = () => {
    open.disconnectSync();
    instance.closeSync();
  };

  await open.run("CREATE SCHEMA sales");
  // A composite primary key on the parent, so the composite foreign key below has
  // something to reference: DuckDB requires the referenced columns to carry one.
  await open.run("CREATE TABLE pair_parent(a INTEGER, b INTEGER, PRIMARY KEY (a, b))");
  await open.run(
    "CREATE TABLE child(x INTEGER, y INTEGER, note VARCHAR, FOREIGN KEY (x, y) REFERENCES pair_parent(a, b))",
  );
  await open.run("CREATE TABLE sales.orders(id INTEGER PRIMARY KEY, sku VARCHAR UNIQUE)");
  await open.run("CREATE INDEX idx_child_note ON child(note)");
  await open.run("INSERT INTO pair_parent VALUES (1, 2)");
  await open.run("INSERT INTO child VALUES (1, 2, 'n')");
}, 30_000);

afterAll(() => {
  closeAll?.();
});

describe("the catalog read of columns", () => {
  test("reads duckdb_columns() rather than information_schema, and answers on a live engine", async () => {
    const sql = compose({});

    expect(sql).toContain("duckdb_columns()");
    expect(sql).not.toContain("information_schema");

    const inventory = await rows(sql);
    expect(inventory.length).toBeGreaterThan(0);
    for (const projected of [
      "table_schema",
      "table_name",
      "column_name",
      "data_type",
      "is_nullable",
      "ordinal_position",
    ]) {
      expect(Object.keys(inventory[0] as object), projected).toContain(projected);
    }
  });

  /**
   * The trap this bounding exists for: `duckdb_schemas().internal` is TRUE for `main`
   * even in a user database, so `NOT internal` alone would drop the default schema.
   * `database_name = current_database()` is what excludes the `system` and `temp`
   * catalogs instead, and the assertion is the ROWS rather than the clause - a reader
   * cannot tell from the SQL text whether the bound actually holds.
   */
  test("lists both user schemas and no engine catalog", async () => {
    const schemas = new Set((await rows(compose({}))).map((row) => row.table_schema));

    expect(schemas.has("main")).toBe(true);
    expect(schemas.has("sales")).toBe(true);
    expect(schemas.has("information_schema")).toBe(false);
    expect(schemas.has("pg_catalog")).toBe(false);
  });

  test("narrows on a schema selector, and the narrowing is what the engine returns", async () => {
    const sql = compose({ schema: "sales" });

    expect(sql).toContain("schema_name = 'sales'");
    const schemas = new Set((await rows(sql)).map((row) => row.table_schema));
    expect([...schemas]).toEqual(["sales"]);
  });

  test("narrows on a table selector", async () => {
    const sql = compose({ table: "child" });

    expect(sql).toContain("table_name = 'child'");
    const names = new Set((await rows(sql)).map((row) => row.table_name));
    expect([...names]).toEqual(["child"]);
  });

  test("orders the rows, so two identical inventories serialise identically", () => {
    expect(compose({})).toContain("ORDER BY");
  });
});

describe("the catalog read of relations", () => {
  /**
   * B8's defect, on this engine's own catalog. `duckdb_constraints()` publishes both
   * sides as LISTS and DuckDB has no `WITH ORDINALITY`, so unnesting the two
   * independently would produce the cross-product: four rows for a two-column key,
   * two of them pairing columns that were never declared together. One shared ordinal
   * from `generate_series` is what pairs them, and the row count is the proof.
   */
  test("a composite foreign key is two edges and not four", async () => {
    const sql = compose({ kind: "relations" });

    const edges = await rows(sql);

    expect(edges).toHaveLength(2);
    expect(edges.map((edge) => [edge.column_name, edge.referenced_column])).toEqual([
      ["x", "a"],
      ["y", "b"],
    ]);
    for (const edge of edges) {
      expect(edge.table_name).toBe("child");
      expect(edge.referenced_table).toBe("pair_parent");
      expect(edge.referenced_schema).toBe("main");
    }
  });

  test("carries the same six projected names as the PostgreSQL read, so one reader folds both", async () => {
    const edge = (await rows(compose({ kind: "relations" })))[0] as object;

    expect(Object.keys(edge).sort()).toEqual(
      [
        "column_name",
        "referenced_column",
        "referenced_schema",
        "referenced_table",
        "table_name",
        "table_schema",
      ].sort(),
    );
  });

  test("narrows on a table selector", async () => {
    const edges = await rows(compose({ kind: "relations", table: "pair_parent" }));

    // pair_parent is the REFERENCED side, never the referencing one, so narrowing by
    // it is empty rather than the parent's own edges - the same reading the other
    // engines give, and the reason the selector names the referencing table.
    expect(edges).toEqual([]);
  });
});

describe("the catalog read of indexes", () => {
  /**
   * B25's hole, measured here: `duckdb_indexes()` lists ONLY indexes somebody wrote a
   * `CREATE INDEX` for. The ART index a `PRIMARY KEY` or `UNIQUE` constraint builds is
   * used by the planner and appears nowhere in it, so a foreign key covered by a unique
   * constraint would read as unindexed. It also carries the only primary-key
   * information on this engine's agent path, since the column read publishes no
   * `is_primary`.
   */
  test("the union carries constraint-backed indexes duckdb_indexes() does not list", async () => {
    const sql = compose({ kind: "indexes" });

    const inventory = await rows(sql);
    const written = inventory.filter((row) => row.index_name === "idx_child_note");
    const primary = inventory.filter((row) => row.is_primary === true);
    const unique = inventory.filter((row) => row.is_unique === true && row.is_primary === false);

    expect(written).toHaveLength(1);
    expect(written[0]?.is_unique).toBe(false);
    // The composite primary key is two rows, in its declared order.
    expect(primary.map((row) => row.column_name)).toEqual(["a", "b", "id"]);
    expect(unique.map((row) => row.column_name)).toEqual(["sku"]);
  });

  test("a composite index reads in its own column order, not alphabetically", async () => {
    const inventory = await rows(compose({ kind: "indexes", table: "pair_parent" }));

    expect(inventory.map((row) => [row.ordinal_position, row.column_name])).toEqual([
      ["1", "a"],
      ["2", "b"],
    ]);
  });

  test("the narrowing reaches BOTH halves of the union", async () => {
    const sql = compose({ kind: "indexes", schema: "sales" });
    const inventory = await rows(sql);

    // Two arms, one narrowing each: if only the first carried it, main's rows would
    // arrive through the constraint-backed half.
    expect(new Set(inventory.map((row) => row.table_schema))).toEqual(new Set(["sales"]));
    expect(inventory.length).toBeGreaterThan(0);
  });
});

describe("the catalog read of statistics", () => {
  test("reads the estimate the catalog already holds and scans nothing", async () => {
    const sql = compose({ kind: "statistics" });

    expect(sql).toContain("duckdb_tables()");
    expect(sql).toContain("estimated_size AS estimated_rows");
    // A scan is what this composition exists to avoid, and ANALYZE is a write.
    expect(sql.toUpperCase()).not.toContain("COUNT(");
    expect(sql.toUpperCase()).not.toContain("ANALYZE");

    const inventory = await rows(sql);
    expect(inventory.map((row) => `${row.table_schema}.${row.table_name}`)).toEqual([
      "main.child",
      "main.pair_parent",
      "sales.orders",
    ]);
  });

  test("narrows on both selectors together", async () => {
    const inventory = await rows(compose({ kind: "statistics", schema: "sales", table: "orders" }));

    expect(inventory).toHaveLength(1);
    expect(inventory[0]?.table_name).toBe("orders");
  });
});

describe("the estimating plan", () => {
  /**
   * The estimating form is the ONLY one this layer will compose for DuckDB, and the
   * reason is measured rather than stylistic: `EXPLAIN ANALYZE` RUNS the statement on
   * v1.5.5 (a probe table went from 0 rows to 1), and its JSON variant answers
   * `{"result": "error"}` instead of a plan. A later DuckDB fixing that JSON makes the
   * hazard worse, not better.
   */
  test("gets the estimating form, and it describes without running", async () => {
    const sql = estimate("SELECT id FROM sales.orders");

    expect(sql).toBe("EXPLAIN (FORMAT JSON) SELECT id FROM sales.orders");
    expect(sql.toUpperCase()).not.toContain("ANALYZE");

    const plan = await rows(sql);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.explain_key).toBe("physical_plan");
    expect(JSON.parse(String(plan[0]?.explain_value))).toBeArray();
  });
});

describe("the catalog reads' shared contract", () => {
  /**
   * A hostile selector must become a quoted LITERAL rather than statement text, and the engine is the only witness that
   * can settle it: the statement below runs, and the table it names would be gone if the quoting had failed.
   */
  test("a hostile selector is a literal on every kind, and the live engine agrees", async () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = compose({ kind, table: "orders'; DROP TABLE child --" });

      expect(sql, kind).toContain("''");
      // oxlint-disable-next-line no-await-in-loop -- each kind's read runs before the survivor is counted.
      expect(await rows(sql), kind).toEqual([]);
    }

    const survivors = await rows("SELECT table_name FROM duckdb_tables() WHERE table_name = 'child'");
    expect(survivors).toHaveLength(1);
  });
});
