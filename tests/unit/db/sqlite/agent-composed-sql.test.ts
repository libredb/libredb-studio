/**
 * SQLite's agent compositions: the catalog reads, the statistics availability probe and the estimating plan its overlay
 * composes, three of them run on a live in-process engine. Each case was a case of the shared composer tests
 * (tests/unit/lib/agent/composed-sql.test.ts) that used SQLite as one of its dialects; they moved here by title, so
 * SQLite's switch moves this file into its package, or names each title in its case table, and edits no shared test.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  composeCatalogRead,
  composeEstimatingExplain,
  composeStatisticsAvailabilityProbe,
} from "@/lib/agent/composed-sql";
import { AgentComposedSqlError } from "@/lib/agent/composed-sql-primitives";
import { agentReadSqlInput, inspectAgentStatement } from "@/lib/db/operations/statement-guard";

const guardAccepts = (sql: string) => inspectAgentStatement(sql) === null;

describe("composeCatalogRead on SQLite", () => {
  test("reads sqlite_master, because the pragma table-valued functions are refused by the guard", () => {
    const sql = composeCatalogRead("sqlite", {});

    expect(sql).toContain("sqlite_master");
    expect(sql.toLowerCase()).not.toContain("pragma");
  });

  test("is accepted by the bounded-read guard", () => {
    expect(inspectAgentStatement(composeCatalogRead("sqlite", {}))).toBeNull();
  });

  test("is accepted by the descriptor's own input schema", () => {
    expect(agentReadSqlInput.safeParse({ sql: composeCatalogRead("sqlite", {}) }).success).toBe(true);
    expect(agentReadSqlInput.safeParse({ sql: composeCatalogRead("sqlite", { table: "orders" }) }).success).toBe(true);
  });

  test("returns tables and views, and hides SQLite's own internal objects", () => {
    const sql = composeCatalogRead("sqlite", {});

    expect(sql).toContain("'table'");
    expect(sql).toContain("'view'");
    expect(sql).toContain("sqlite@_%");
  });

  test("narrows on a table selector", () => {
    expect(composeCatalogRead("sqlite", { table: "orders" })).toContain("name = 'orders'");
  });

  test("narrows every kind on a table selector, the indexes on the table they index", () => {
    // Exact text as composed at 9a11f1252, the base of #1821 PR 2: the golden composes no SQLite read with a table.
    const objects =
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite@_%' " +
      "ESCAPE '@' AND name = 'orders' ORDER BY type, name";
    const selector = { schema: "MAIN", table: "orders" } as const;
    expect(composeCatalogRead("sqlite", selector)).toBe(objects);
    expect(composeCatalogRead("sqlite", { ...selector, kind: "relations" })).toBe(objects);
    expect(composeCatalogRead("sqlite", { ...selector, kind: "indexes" })).toBe(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE " +
        "'sqlite@_%' ESCAPE '@' AND tbl_name = 'orders' ORDER BY tbl_name, name",
    );
    expect(composeCatalogRead("sqlite", { ...selector, kind: "statistics" })).toBe(
      "SELECT m.name AS table_name, s.idx AS index_name, s.stat AS stat FROM sqlite_master m LEFT JOIN sqlite_stat1 " +
        "s ON s.tbl = m.name WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite@_%' ESCAPE '@' AND m.name = 'orders' " +
        "ORDER BY m.name, s.idx",
    );
  });

  test("accepts SQLite's only schema name and refuses any other", () => {
    expect(guardAccepts(composeCatalogRead("sqlite", { schema: "main" }))).toBe(true);

    expect(() => composeCatalogRead("sqlite", { schema: "sales" })).toThrow(AgentComposedSqlError);
  });

  test("the refusal names the selector rather than a message a caller has to parse", () => {
    try {
      composeCatalogRead("sqlite", { schema: "sales" });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(AgentComposedSqlError);
      expect((error as AgentComposedSqlError).reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
  });

  /**
   * Run against a REAL engine, because the internal-object filter is the one part
   * of this composition that a textual assertion cannot pin. `expect(sql).toContain
   * ("sqlite@_%")` passes whether or not the `ESCAPE '@'` clause is present, and
   * without it `@` is an ordinary character, the LIKE pattern matches nothing, and
   * every internal object re-enters the inventory. SQLite's provider documentation
   * states the filter as fact, so it is asserted against the engine that decides it.
   *
   * `AUTOINCREMENT` is what makes the fixture load-bearing: it is the documented
   * way to make SQLite create `sqlite_sequence` itself, so the internal object is
   * the engine's own rather than one this test planted.
   */
  test("the internal-object filter really excludes them, on a live engine", () => {
    const database = new Database(":memory:");
    try {
      database.run("CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, total REAL)");
      database.run("INSERT INTO orders (total) VALUES (1.0)");
      database.run("CREATE VIEW recent_orders AS SELECT id FROM orders");

      // The engine created it, not this test: otherwise the filter would be
      // asserted against a fixture rather than against SQLite's own behaviour.
      const everything = database.prepare("SELECT name FROM sqlite_master").all() as { name: string }[];
      expect(everything.map((row) => row.name)).toContain("sqlite_sequence");

      const rows = database.prepare(composeCatalogRead("sqlite", {})).all() as { name: string }[];

      expect(rows.map((row) => row.name).sort()).toEqual(["orders", "recent_orders"]);
    } finally {
      database.close();
    }
  });
});

describe("composeCatalogRead on SQLite: the relation and index inventories (#329 T8)", () => {
  test("SQLite's relations live in the table DDL, so the relation read IS the object read", () => {
    expect(composeCatalogRead("sqlite", { kind: "relations" })).toBe(composeCatalogRead("sqlite", { kind: "columns" }));
  });

  test("SQLite reads index DDL from sqlite_master, skipping the implicit indexes that carry none", () => {
    const sql = composeCatalogRead("sqlite", { kind: "indexes" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("'index'");
    expect(sql).toContain("sql IS NOT NULL");
  });

  /**
   * On a live engine, because an implicit index is the case a textual assertion
   * cannot pin: SQLite creates one for every UNIQUE constraint, gives it a NULL
   * `sql`, and a composition that returned it would put an index into the
   * inventory that no parser can describe.
   */
  test("the SQLite index read returns declared indexes and no implicit one, on a live engine", () => {
    const database = new Database(":memory:");
    try {
      database.run("CREATE TABLE orders (id INTEGER PRIMARY KEY, code TEXT UNIQUE, total REAL)");
      database.run("CREATE INDEX orders_total_idx ON orders (total)");

      const implicit = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index'").all() as {
        name: string;
        sql: string | null;
      }[];
      // The engine made one for the UNIQUE column, not this test.
      expect(implicit.some((row) => row.sql === null)).toBe(true);

      const rows = database.prepare(composeCatalogRead("sqlite", { kind: "indexes" })).all() as { name: string }[];

      expect(rows.map((row) => row.name)).toEqual(["orders_total_idx"]);
    } finally {
      database.close();
    }
  });

  test("SQLite refuses a schema selector that is not its only schema, on every kind", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      expect(() => composeCatalogRead("sqlite", { kind, schema: "sales" }), kind).toThrow(AgentComposedSqlError);
      expect(guardAccepts(composeCatalogRead("sqlite", { kind, schema: "MAIN" })), kind).toBe(true);
    }
  });
});

describe("composeCatalogRead on SQLite: the statistics inventory", () => {
  test("SQLite reads sqlite_stat1, joined from sqlite_master so unanalysed tables stay listed", () => {
    const sql = composeCatalogRead("sqlite", { kind: "statistics" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("sqlite_master");
    expect(sql).toContain("LEFT JOIN sqlite_stat1");
    expect(sql.toUpperCase()).not.toContain("COUNT(");
  });

  test("SQLite narrows on a table selector and hides its own internal objects", () => {
    const sql = composeCatalogRead("sqlite", { kind: "statistics", table: "orders" });

    expect(sql).toContain("m.name = 'orders'");
    expect(sql).toContain("sqlite@_%");
    expect(guardAccepts(sql)).toBe(true);
  });
});

/**
 * `sqlite_stat1` does not exist until an explicit `ANALYZE` has run, and SQLite
 * resolves table names at PREPARE time, so a statement mentioning it cannot
 * degrade gracefully on a database that has never been analysed. The probe is how
 * that case is answered without failing the run; these tests pin it to the engine
 * rather than to the intention.
 */
describe("composeStatisticsAvailabilityProbe on SQLite", () => {
  test("SQLite gets a sqlite_master probe the guard admits", () => {
    const sql = composeStatisticsAvailabilityProbe("sqlite");

    expect(sql).not.toBeNull();
    expect(sql).toContain("sqlite_master");
    expect(sql).toContain("'sqlite_stat1'");
    expect(agentReadSqlInput.safeParse({ sql }).success).toBe(true);
  });

  /**
   * On a live engine, because the whole design of the SQLite side rests on two
   * facts a textual assertion cannot establish: that the statistics read really
   * does fail on a database nobody has analysed (so the probe is load-bearing, not
   * decoration), and that after `ANALYZE` a table SQLite wrote no statistics for is
   * still returned with a NULL stat instead of vanishing.
   */
  test("the probe answers before ANALYZE, and the read fails without it, on a live engine", () => {
    const database = new Database(":memory:");
    try {
      database.run("CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL)");
      database.run("CREATE INDEX orders_total_idx ON orders (total)");
      // No index, so SQLite writes no sqlite_stat1 row for it even after ANALYZE.
      database.run("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
      database.run("INSERT INTO orders (total) VALUES (1.0), (2.0), (3.0)");

      const probe = composeStatisticsAvailabilityProbe("sqlite") as string;
      expect(database.prepare(probe).all()).toEqual([]);
      // The reason the probe exists: the read is unpreparable, not empty.
      expect(() => database.prepare(composeCatalogRead("sqlite", { kind: "statistics" }))).toThrow(
        "no such table: sqlite_stat1",
      );

      database.run("ANALYZE");

      expect(database.prepare(probe).all()).toEqual([{ name: "sqlite_stat1" }]);
      const rows = database.prepare(composeCatalogRead("sqlite", { kind: "statistics" })).all() as {
        table_name: string;
        index_name: string | null;
        stat: string | null;
      }[];

      // `notes` is present WITHOUT statistics, which is the distinction the reader
      // needs; `orders` carries SQLite's own estimate, whose first field is the row
      // count the engine believes.
      expect(rows).toEqual([
        { table_name: "notes", index_name: null, stat: null },
        { table_name: "orders", index_name: "orders_total_idx", stat: "3 1" },
      ]);
    } finally {
      database.close();
    }
  });
});

describe("composeCatalogRead on SQLite: a hostile selector becomes a literal, never statement text", () => {
  test("the SQLite side quotes the same way", () => {
    const sql = composeCatalogRead("sqlite", { table: "orders'; DROP TABLE users --" });

    expect(inspectAgentStatement(sql)).toBeNull();
    expect(sql).toContain("''");
  });
});

describe("composeEstimatingExplain on SQLite", () => {
  test("SQLite gets EXPLAIN QUERY PLAN, which describes without running", () => {
    expect(composeEstimatingExplain("sqlite", "SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
  });

  test("a statement the model already prefixed with SQLite's estimating EXPLAIN is not double-prefixed", () => {
    expect(composeEstimatingExplain("sqlite", "EXPLAIN QUERY PLAN SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
    expect(composeEstimatingExplain("sqlite", "EXPLAIN SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
  });
});
