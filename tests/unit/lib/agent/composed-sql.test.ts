import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  composeCatalogRead,
  composeEstimatingExplain,
  composeStatisticsAvailabilityProbe,
} from "@/lib/agent/composed-sql";
import { AgentComposedSqlError, MAX_CATALOG_SELECTOR_LENGTH } from "@/lib/agent/composed-sql-primitives";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import { withoutExtensionOwnershipTest } from "@/lib/agent/languages/sql/engines/postgres";
import { agentReadSqlInput, inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import { druidAgentStatementRefusal } from "@/lib/db/providers/sql/druid/agent-boundary";
import { trinoAgentStatementRefusal } from "@/lib/db/providers/sql/trino/agent-boundary";
import { AGENT_REQUIREMENT_ENGINES } from "@/lib/agent/agent-manifest";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quoteLiteral } from "@/lib/sql/values";
import type { AgentRunWorkflowType } from "@/lib/agent/types";
import { legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import { AGENT_WORKFLOW_VARIANTS, workflowAvailability } from "../../../helpers/bundled-agent-registry";

const statementLanguage = legacyStatementLanguageTable();

/**
 * The SQL the SERVER composes (#329 T6, planning decision P1).
 *
 * The model never supplies a catalog statement or an EXPLAIN prefix: it supplies
 * a structured selector, and this module writes the SQL per dialect. Two families
 * of assertion carry that:
 *
 *  1. every composed statement satisfies the M1 input guard, because a composed
 *     statement the guard refuses is a tool that can never run; and
 *  2. a hostile selector becomes a quoted literal rather than statement text.
 */

const guardAccepts = (sql: string) => inspectAgentStatement(sql) === null;

describe("composeCatalogRead — PostgreSQL", () => {
  test("reads information_schema.columns and excludes the system schemas", () => {
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("information_schema.columns");
    expect(sql).toContain("'pg_catalog'");
    expect(sql).toContain("'information_schema'");
  });

  test("projects the column inventory a snapshot needs", () => {
    const sql = composeCatalogRead("postgres", {});

    for (const column of ["table_schema", "table_name", "column_name", "data_type", "is_nullable"]) {
      expect(sql).toContain(column);
    }
  });

  test("is accepted by the bounded-read guard", () => {
    expect(inspectAgentStatement(composeCatalogRead("postgres", {}))).toBeNull();
  });

  test("is accepted by the descriptor's own input schema, selector or not", () => {
    for (const selector of [{}, { schema: "public" }, { schema: "public", table: "orders" }]) {
      const parsed = agentReadSqlInput.safeParse({ sql: composeCatalogRead("postgres", selector) });
      expect(parsed.success, `selector ${JSON.stringify(selector)}`).toBe(true);
    }
  });

  test("narrows on a schema selector", () => {
    const sql = composeCatalogRead("postgres", { schema: "sales" });

    expect(sql).toContain("table_schema = 'sales'");
  });

  test("narrows on a table selector", () => {
    const sql = composeCatalogRead("postgres", { table: "orders" });

    expect(sql).toContain("table_name = 'orders'");
  });

  test("orders the rows, so two identical inventories serialise identically", () => {
    expect(composeCatalogRead("postgres", {})).toContain("ORDER BY");
  });

  test("aggregates the columns per table, one row per object (B52)", () => {
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("json_agg");
    expect(sql).toContain("json_build_object");
    expect(sql).toContain("GROUP BY table_schema, table_name");
    expect(sql).toContain("ORDER BY ordinal_position");
    // The projection is per table: the column names sit only inside the aggregated
    // object, never as top-level select items.
    expect(sql).not.toContain("column_name, data_type, is_nullable");
  });

  test("excludes the engine's own schemas the provider's browser already excludes (B76)", () => {
    const sql = composeCatalogRead("postgres", {});

    // The full engine-builtin list, not just pg_catalog/information_schema: a
    // TimescaleDB chunk schema and Cloudberry's gp_toolkit are grounding noise too.
    for (const schema of [
      "pg_toast",
      "mz_catalog",
      "mz_unsafe",
      "mz_catalog_unstable",
      "rw_catalog",
      "crdb_internal",
      "pg_extension",
      "_timescaledb_internal",
      "gp_toolkit",
      "pg_ext_aux",
    ]) {
      expect(sql, schema).toContain(`'${schema}'`);
    }
  });

  test("excludes schemas an extension created, by ownership and not by name (B76)", () => {
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("pg_depend");
    expect(sql).toContain("'pg_namespace'::regclass");
    expect(sql).toContain("deptype = 'e'");
  });

  test("excludes relations an extension created, so AlloyDB's public extension views drop out (B76)", () => {
    const sql = composeCatalogRead("postgres", {});

    // The sharp case: no schema filter reaches an object installed into `public`.
    expect(sql).toContain("(table_schema, table_name) NOT IN");
    expect(sql).toContain("'pg_class'::regclass");
    expect(sql).toContain("deptype = 'e'");
  });

  test("does not use a blanket table_type filter, so a user's own views survive (B76)", () => {
    const sql = composeCatalogRead("postgres", {});

    // A table_type filter would also drop the user's views. The ownership test
    // drops only what an extension created.
    expect(sql).not.toContain("table_type");
  });

  test("every PostgreSQL kind carries the relation ownership test (B76)", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("postgres", { kind });

      // The relation test is the only thing in any composed statement that names
      // `pg_class` ownership, so its presence is what pins the test to the kind.
      expect(sql, kind).toContain("'pg_class'::regclass");
      expect(sql, kind).toContain("deptype = 'e'");
      expect(guardAccepts(sql), kind).toBe(true);
    }
  });

  test("the extension ownership tests strip down to the fixed schema list (fallback for unprobed engines)", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("postgres", { kind });
      const stripped = withoutExtensionOwnershipTest(sql);

      // The ownership joins are gone, the fixed list remains, and the stripped
      // statement is still one the bounded-read guard admits. `pg_extension` stays
      // as a schema name in the fixed list (CockroachDB); the JOIN against it is
      // what must disappear.
      expect(stripped, kind).not.toContain("pg_depend");
      expect(stripped, kind).not.toContain("regclass");
      expect(stripped, kind).not.toContain("JOIN pg_extension");
      expect(stripped, kind).toContain("'pg_catalog'");
      expect(guardAccepts(stripped), kind).toBe(true);
    }
  });

  test("stripping a statement without the ownership tests is a no-op", () => {
    expect(withoutExtensionOwnershipTest("SELECT 1")).toBe("SELECT 1");
  });
});

describe("composeCatalogRead — SQLite", () => {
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
   * every internal object re-enters the inventory. `docs/providers/sqlite.md`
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

      // The engine created it, not this test — otherwise the filter would be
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

describe("composeCatalogRead — the relation and index inventories (#329 T8)", () => {
  /**
   * The foreign-key read leaves `information_schema` for `pg_constraint`, and every
   * assertion below is a property measured on a live PostgreSQL 18 rather than a
   * shape that reads well (#463):
   *
   *  - the three `information_schema` constraint views are restricted to constraints
   *    on tables the role owns or holds a privilege on OTHER than `SELECT`, so the
   *    `SELECT`-only role `docs/AGENT_DEMO.md` prescribes read an EMPTY graph:
   *    measured on the seeded dvdrental as `libredb_agent`, 0 rows where
   *    `pg_constraint WHERE contype = 'f'` holds 18, and 18 rows from this read.
   *    `pg_constraint` asks only for `USAGE` on the schema.
   *  - neither view exposes an ordinal, so a composite key came back as the
   *    cross-product. `unnest(conkey, confkey) WITH ORDINALITY` pairs the two sides
   *    by position, which is the only thing here that can.
   *  - a constraint NAME is unique per table, not per schema, and the referenced
   *    side could not be narrowed by table at all. A `pg_constraint` row carries
   *    `conrelid` and `confrelid` and is never matched by name.
   *
   * Both defects compound, which is what the fixture pins: `kids(x, y) REFERENCES
   * parents(a, b)` plus a SECOND constraint also named `fk_shared` on another table
   * returned NINE rows from the old joins — three of them right, and `second` holding
   * edges to a table its constraint never mentions — where this read returns exactly
   * the three.
   */
  test("PostgreSQL reads foreign keys from pg_constraint, which a SELECT-only role can see", () => {
    const sql = composeCatalogRead("postgres", { kind: "relations" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("pg_constraint");
    expect(sql).toContain("c.contype = 'f'");
    // None of the three privilege-filtered views, on either side of the edge.
    for (const view of ["table_constraints", "key_column_usage", "constraint_column_usage"]) {
      expect(sql).not.toContain(view);
    }
    // The projection `buildPostgresTables` reads is unchanged, which is why the fold
    // needed no edit: the same six names carry the new rows.
    for (const projected of [
      "table_schema",
      "table_name",
      "column_name",
      "referenced_schema",
      "referenced_table",
      "referenced_column",
    ]) {
      expect(sql).toContain(projected);
    }
  });

  test("a composite key is paired by ordinal, so two columns are two edges and not four", () => {
    const sql = composeCatalogRead("postgres", { kind: "relations" });

    // ONE unnest over BOTH arrays: two separate unnests would multiply again.
    expect(sql).toContain("unnest(c.conkey, c.confkey) WITH ORDINALITY");
    expect(sql).toContain("att.attrelid = c.conrelid AND att.attnum = k.attnum");
    expect(sql).toContain("fatt.attrelid = c.confrelid AND fatt.attnum = k.fattnum");
    expect(sql).toContain("ORDER BY rn.nspname, rel.relname, k.ord");
  });

  test("a constraint is identified by oid, so two same-named constraints cannot cross-match", () => {
    const sql = composeCatalogRead("postgres", { kind: "relations" });

    expect(sql).not.toContain("constraint_name");
    expect(sql).toContain("rel.oid = c.conrelid");
    expect(sql).toContain("frel.oid = c.confrelid");
  });

  test("PostgreSQL reads indexes from pg_index, carrying uniqueness and primary-key membership", () => {
    const sql = composeCatalogRead("postgres", { kind: "indexes" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("pg_index");
    for (const projected of ["index_name", "is_unique", "is_primary", "column_name"]) {
      expect(sql).toContain(projected);
    }
  });

  /**
   * The expression case, measured on the same live server (#463).
   *
   * `indkey` stores 0 for an expression, which no `pg_attribute` row matches, so the
   * inner join dropped `CREATE INDEX ix_expr ON t (lower(name))` from the inventory
   * entirely and returned `(status, lower(name))` carrying only `status`. Unnesting
   * `indkey` WITH ORDINALITY gives every key POSITION a row, and
   * `pg_get_indexdef(indexrelid, n, true)` names what sits in that position — which
   * is the shape the SQLite side already produces, where `parseSqliteIndexDdl` keeps
   * an expression's written form in the same column list as the plain names.
   *
   * `att.attname` still wins where there is one, and that is not decoration:
   * `pg_get_indexdef` emits an identifier as PostgreSQL would have to write it, so a
   * mixed-case column comes back as `"userId"` with the quotes in it — measured — and
   * that string matches no name in the column inventory, which is what
   * `markPrimary` and the index's column list are compared against.
   */
  test("an expression index reaches the inventory with its expression, not as a missing index", () => {
    const sql = composeCatalogRead("postgres", { kind: "indexes" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("unnest(ix.indkey) WITH ORDINALITY");
    // LEFT, so an expression's position survives having no attribute row.
    expect(sql).toContain("LEFT JOIN pg_attribute att");
    expect(sql).toContain("COALESCE(att.attname, pg_get_indexdef(ix.indexrelid, k.ord::int, true))");
    expect(sql).toContain("ORDER BY n.nspname, t.relname, i.relname, k.ord");
  });

  test("both PostgreSQL inventories narrow on the same selectors as the column one", () => {
    for (const kind of ["relations", "indexes"] as const) {
      const sql = composeCatalogRead("postgres", { kind, schema: "sales", table: "orders" });

      expect(sql, kind).toContain("'sales'");
      expect(sql, kind).toContain("'orders'");
      expect(guardAccepts(sql), kind).toBe(true);
    }
  });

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

  test("every kind on every served dialect is a statement the guard admits", () => {
    for (const dialect of ["postgres", "sqlite"] as const) {
      for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
        const sql = composeCatalogRead(dialect, { kind });
        expect(agentReadSqlInput.safeParse({ sql }).success, `${dialect}/${kind}`).toBe(true);
      }
    }
  });

  test("an unserved dialect is refused for every kind, never composed on a guess", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      expect(() => composeCatalogRead("spark", { kind }), kind).toThrow(AgentComposedSqlError);
    }
  });

  test("a hostile selector is quoted on the relation and index reads too", () => {
    for (const kind of ["relations", "indexes"] as const) {
      const sql = composeCatalogRead("postgres", { kind, table: "orders'; DROP TABLE users --" });

      expect(inspectAgentStatement(sql), kind).toBeNull();
      expect(sql, kind).toContain("''");
    }
    expect(() => composeCatalogRead("sqlite", { kind: "indexes", table: "a\\" })).toThrow(AgentComposedSqlError);
  });

  test("SQLite refuses a schema selector that is not its only schema, on every kind", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      expect(() => composeCatalogRead("sqlite", { kind, schema: "sales" }), kind).toThrow(AgentComposedSqlError);
      expect(guardAccepts(composeCatalogRead("sqlite", { kind, schema: "MAIN" })), kind).toBe(true);
    }
  });
});

/**
 * The statistics inventory (plan-mode SQL generator, work item 1).
 *
 * Every assertion here is about one of two things: that the composition reads the
 * engine's OWN estimates rather than computing anything (a scan is what makes this
 * mode unsafe to point at production), and that a table the engine holds no
 * estimate for stays IN the inventory as a table without statistics — because the
 * consumer must be able to tell "no statistics" from "zero rows", and an omitted
 * table reads as silence.
 */
describe("composeCatalogRead — the statistics inventory", () => {
  test("PostgreSQL reads the estimates the catalog already holds, and computes nothing", () => {
    const sql = composeCatalogRead("postgres", { kind: "statistics" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("pg_class");
    expect(sql).toContain("reltuples");
    expect(sql).toContain("pg_stats");
    expect(sql).toContain("n_distinct");
    expect(sql).toContain("null_frac");
    // A scan is the thing this composition exists to avoid; COUNT is how it would
    // arrive, and ANALYZE is how the estimates would be refreshed (a write).
    expect(sql.toUpperCase()).not.toContain("COUNT(");
    expect(sql.toUpperCase()).not.toContain("ANALYZE");
  });

  test("PostgreSQL keeps a never-analysed table in the inventory rather than dropping it", () => {
    // The LEFT JOIN is the whole mechanism: pg_stats holds no row for a table that
    // was never ANALYZEd, so an inner join would omit it and the reader could not
    // distinguish "no statistics" from "table not there".
    expect(composeCatalogRead("postgres", { kind: "statistics" })).toContain("LEFT JOIN pg_stats");
  });

  test("PostgreSQL emits n_distinct raw, leaving the negative-ratio conversion to the reader", () => {
    const sql = composeCatalogRead("postgres", { kind: "statistics" });

    // pg_stats.n_distinct is negative when it expresses a ratio of the row count.
    // Converting it here would put a derived number on the wire under the same name
    // as the raw one, and the reader could no longer label the result as derived.
    expect(sql).not.toContain("CASE");
    expect(sql).toContain("s.n_distinct AS n_distinct");
  });

  test("PostgreSQL narrows on the same selectors as every other kind", () => {
    const sql = composeCatalogRead("postgres", { kind: "statistics", schema: "sales", table: "orders" });

    expect(sql).toContain("n.nspname = 'sales'");
    expect(sql).toContain("c.relname = 'orders'");
    expect(guardAccepts(sql)).toBe(true);
  });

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

  test("a hostile selector is quoted here too", () => {
    for (const dialect of ["postgres", "sqlite"] as const) {
      const sql = composeCatalogRead(dialect, { kind: "statistics", table: "orders'; DROP TABLE users --" });

      expect(inspectAgentStatement(sql), dialect).toBeNull();
      expect(sql, dialect).toContain("''");
    }
  });

  test("an unserved dialect is refused with UNSUPPORTED_DIALECT rather than composed on a guess", () => {
    for (const dialect of ["spark", "mongodb", "redis"] as const) {
      try {
        composeCatalogRead(dialect, { kind: "statistics" });
        throw new Error(`expected a refusal for ${dialect}`);
      } catch (error) {
        expect(error, dialect).toBeInstanceOf(AgentComposedSqlError);
        expect((error as AgentComposedSqlError).reasonCode, dialect).toBe("UNSUPPORTED_DIALECT");
      }
    }
  });
});

/**
 * `sqlite_stat1` does not exist until an explicit `ANALYZE` has run, and SQLite
 * resolves table names at PREPARE time — so a statement mentioning it cannot
 * degrade gracefully on a database that has never been analysed. The probe is how
 * that case is answered without failing the run; these tests pin it to the engine
 * rather than to the intention.
 */
describe("composeStatisticsAvailabilityProbe", () => {
  test("SQLite gets a sqlite_master probe the guard admits", () => {
    const sql = composeStatisticsAvailabilityProbe("sqlite");

    expect(sql).not.toBeNull();
    expect(sql).toContain("sqlite_master");
    expect(sql).toContain("'sqlite_stat1'");
    expect(agentReadSqlInput.safeParse({ sql }).success).toBe(true);
  });

  test("PostgreSQL needs none, because absence is already expressed in the read itself", () => {
    expect(composeStatisticsAvailabilityProbe("postgres")).toBeNull();
  });

  test("an unserved dialect is refused rather than answered with null", () => {
    try {
      composeStatisticsAvailabilityProbe("spark");
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(AgentComposedSqlError);
      expect((error as AgentComposedSqlError).reasonCode).toBe("UNSUPPORTED_DIALECT");
    }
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

describe("composeCatalogRead — a hostile selector becomes a literal, never statement text", () => {
  test("a quote in a selector cannot close the literal", () => {
    const sql = composeCatalogRead("postgres", { table: "orders'; DROP TABLE users --" });

    expect(inspectAgentStatement(sql)).toBeNull();
    expect(sql).toContain("''");
  });

  test("the composed statement stays a single bounded read under an injection attempt", () => {
    for (const table of ["a'--", "a''", "a';SELECT 1;--", "a\nb", "a/*b*/c", "a;b"]) {
      const sql = composeCatalogRead("postgres", { table });
      expect(inspectAgentStatement(sql), `table ${JSON.stringify(table)}`).toBeNull();
    }
  });

  test("a backslash in a selector is refused rather than quoted", () => {
    // Quoting alone is not enough for this one character: the dialect-less span
    // reader the guard uses treats a backslash as an escape inside a single-quoted
    // literal, so `'a\'` never closes. Verified below, so the refusal is pinned to
    // the reason it exists rather than to a preference.
    expect(inspectAgentStatement(`SELECT 1 FROM t WHERE n = ${quoteLiteral("a\\", "postgres")}`)).toBe(
      "UNDETERMINABLE_TEXT",
    );

    for (const table of ["a\\", "a\\'; DROP TABLE users --"]) {
      try {
        composeCatalogRead("postgres", { table });
        throw new Error(`expected a refusal for ${JSON.stringify(table)}`);
      } catch (error) {
        expect(error).toBeInstanceOf(AgentComposedSqlError);
        expect((error as AgentComposedSqlError).reasonCode).toBe("INVALID_SELECTOR");
      }
    }
  });

  test("the SQLite side quotes the same way", () => {
    const sql = composeCatalogRead("sqlite", { table: "orders'; DROP TABLE users --" });

    expect(inspectAgentStatement(sql)).toBeNull();
    expect(sql).toContain("''");
  });

  test("refuses a blank selector rather than composing a tautology", () => {
    expect(() => composeCatalogRead("postgres", { table: "   " })).toThrow(AgentComposedSqlError);
    expect(() => composeCatalogRead("postgres", { schema: "" })).toThrow(AgentComposedSqlError);
  });

  test("refuses a selector longer than any engine's identifier limit", () => {
    const tooLong = "t".repeat(MAX_CATALOG_SELECTOR_LENGTH + 1);

    expect(() => composeCatalogRead("postgres", { table: tooLong })).toThrow(AgentComposedSqlError);
    expect(guardAccepts(composeCatalogRead("postgres", { table: "t".repeat(MAX_CATALOG_SELECTOR_LENGTH) }))).toBe(true);
  });

  test("the blank refusal carries the INVALID_SELECTOR code", () => {
    try {
      composeCatalogRead("postgres", { table: " " });
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as AgentComposedSqlError).reasonCode).toBe("INVALID_SELECTOR");
    }
  });
});

describe("composeCatalogRead — dialects this milestone does not serve", () => {
  test("refuses rather than composing SQL it has not verified", () => {
    for (const dialect of ["spark", "mongodb", "redis"] as const) {
      expect(() => composeCatalogRead(dialect, {}), dialect).toThrow(AgentComposedSqlError);
    }
  });

  test("the refusal carries the UNSUPPORTED_DIALECT code", () => {
    try {
      composeCatalogRead("spark", {});
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as AgentComposedSqlError).reasonCode).toBe("UNSUPPORTED_DIALECT");
    }
  });
});

describe("composeEstimatingExplain", () => {
  test("PostgreSQL gets the estimating form, never the executing one", () => {
    const sql = composeEstimatingExplain("postgres", "SELECT id FROM orders").sql;

    expect(sql).toBe("EXPLAIN (FORMAT JSON) SELECT id FROM orders");
    expect(sql.toUpperCase()).not.toContain("ANALYZE");
    expect(sql.toUpperCase()).not.toContain("ANALYSE");
  });

  test("SQLite gets EXPLAIN QUERY PLAN, which describes without running", () => {
    expect(composeEstimatingExplain("sqlite", "SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
  });

  test("both composed forms are accepted by the plan-inspection input contract", () => {
    for (const dialect of ["postgres", "sqlite"] as const) {
      const sql = composeEstimatingExplain(dialect, "SELECT id FROM orders").sql;
      expect(agentReadSqlInput.safeParse({ sql }).success, dialect).toBe(true);
    }
  });

  test("a CTE is explainable on both engines", () => {
    for (const dialect of ["postgres", "sqlite"] as const) {
      const sql = composeEstimatingExplain(dialect, "WITH t AS (SELECT 1 AS n) SELECT n FROM t").sql;
      expect(agentReadSqlInput.safeParse({ sql }).success, dialect).toBe(true);
    }
  });

  test("a write the model smuggled in is refused by the guard rather than explained", () => {
    const sql = composeEstimatingExplain("postgres", "DROP TABLE users").sql;
    const parsed = agentReadSqlInput.safeParse({ sql });

    expect(parsed.success).toBe(false);
    expect(inspectAgentStatement(sql)).toBe("SIDE_EFFECT_KEYWORD");
  });

  test("an ANALYZE the model wrote itself is still refused for the estimating descriptor", () => {
    const sql = composeEstimatingExplain("sqlite", "SELECT id FROM orders; ANALYZE").sql;

    expect(agentReadSqlInput.safeParse({ sql }).success).toBe(false);
  });

  test("refuses a dialect whose estimating EXPLAIN this milestone has not verified", () => {
    expect(() => composeEstimatingExplain("oracle", "SELECT 1")).toThrow(AgentComposedSqlError);
  });

  test("refuses a blank statement rather than composing a bare EXPLAIN", () => {
    expect(() => composeEstimatingExplain("postgres", "   ")).toThrow(AgentComposedSqlError);
  });

  /*
    Measured on 21 calls across 16 optimization runs, 12 of them refused, and at least three
    runs lost outright to it. `qwen3:8b` does it in 9 of its 15 runs on that surface.

    This composer prepends the prefix itself, so `inspect_plan({sql: "EXPLAIN SELECT …"})`
    sent `EXPLAIN QUERY PLAN EXPLAIN SELECT …` and the model was handed one line of SQLite:

        near "EXPLAIN": syntax error

    That is unactionable when the model did not write the outer EXPLAIN, and the shared
    rules then tell it not to retry the same statement. One run tried
    `EXPLAIN QUERY PLAN SELECT …` — the only repair reachable from that message — and got
    the same error. Three runs abandoned the tool and reported nothing.

    The prefix is STRIPPED rather than refused, because the intent is unambiguous: the model
    asked for the plan of a statement and named the operation twice. This layer already
    trims whitespace without asking.
  */
  test("a statement the model already prefixed with the estimating EXPLAIN is not double-prefixed", () => {
    expect(composeEstimatingExplain("sqlite", "EXPLAIN QUERY PLAN SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
    expect(composeEstimatingExplain("sqlite", "EXPLAIN SELECT id FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT id FROM orders",
    );
    expect(composeEstimatingExplain("postgres", "EXPLAIN SELECT id FROM orders").sql).toBe(
      "EXPLAIN (FORMAT JSON) SELECT id FROM orders",
    );
    expect(composeEstimatingExplain("postgres", "EXPLAIN (FORMAT JSON) SELECT id FROM orders").sql).toBe(
      "EXPLAIN (FORMAT JSON) SELECT id FROM orders",
    );
  });

  test("MySQL composes a restated EXPLAIN FORMAT=JSON with the format once, in any case and spacing", () => {
    for (const restated of [
      "EXPLAIN FORMAT=JSON SELECT 1",
      "explain format=json select 1",
      "EXPLAIN  FORMAT = JSON SELECT 1",
      "Explain\nformat=JSON\tSELECT 1",
    ]) {
      expect(composeEstimatingExplain("mysql", restated).sql, restated).toBe(
        `EXPLAIN FORMAT=JSON ${restated.slice(restated.search(/select/i))}`,
      );
    }
    expect(composeEstimatingExplain("mysql", "SELECT 1").sql).toBe("EXPLAIN FORMAT=JSON SELECT 1");
    expect(composeEstimatingExplain("mysql", "EXPLAIN SELECT 1").sql).toBe("EXPLAIN FORMAT=JSON SELECT 1");
  });

  test("MySQL's FORMAT=JSON is not taken for the start of a longer word", () => {
    expect(composeEstimatingExplain("mysql", "EXPLAIN FORMAT=JSONB SELECT 1").sql).toBe(
      "EXPLAIN FORMAT=JSON FORMAT=JSONB SELECT 1",
    );
  });

  /*
    The prefixes the strip removes are the engines' own declared ones (`planEstimate.prefix`), not a list the composer
    keeps: an engine whose prefix joins declares it in its overlay and every engine strips it.
  */
  test("every declared estimating prefix a model restates is stripped on every engine that composes one", () => {
    const composing = SHIPPED_DATABASE_TYPES.filter((type) => engineServerDialect(type).planEstimate !== "unsupported");
    const stripped = composing.flatMap((type) => {
      const estimate = engineServerDialect(type).planEstimate;
      return estimate !== "unsupported" && estimate.kind === "prefix" ? [estimate.prefix] : [];
    });
    expect(new Set(stripped)).toEqual(
      new Set([
        "EXPLAIN (FORMAT JSON)",
        "EXPLAIN FORMAT=JSON",
        "EXPLAIN QUERY PLAN",
        "EXPLAIN json = 1, indexes = 1",
        "EXPLAIN",
      ]),
    );
    for (const type of composing) {
      for (const prefix of stripped) {
        expect(composeEstimatingExplain(type, `${prefix} SELECT 1`), `${type}: ${prefix}`).toEqual(
          composeEstimatingExplain(type, "SELECT 1"),
        );
      }
    }
  });

  test("EXPLAIN ANALYZE is left alone, because it asks to EXECUTE", () => {
    // A different request, and one this run may not make. Stripping it would quietly turn a
    // refused execution into an accepted estimate — the guard that refuses it must still see
    // it. Composing here is what puts the word in front of the policy layer.
    expect(composeEstimatingExplain("postgres", "EXPLAIN ANALYZE SELECT id FROM orders").sql).toContain("ANALYZE");
  });

  /*
    SQL Server has no `EXPLAIN` keyword and no statement prefix that produces an estimating
    plan: its plan is a SESSION MODE (`SET SHOWPLAN_ALL ON`), which must be its own batch
    and has to be turned off again on the same connection. So this dialect composes NO
    prefix and says so in the mode instead, and the provider answers it. The plan that
    comes back is the one the admission step compiled, which is a stronger pairing than a
    separately composed statement.
  */
  test("SQL Server composes no prefix and asks for the plan as a session mode", () => {
    const plan = composeEstimatingExplain("mssql", "SELECT id FROM orders");

    expect(plan).toEqual({ sql: "SELECT id FROM orders", mode: "estimate-plan" });
    expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(true);
  });

  test("the prefix engines ask for execution, because their prefix IS the plan request", () => {
    for (const dialect of ["postgres", "sqlite", "duckdb"] as const) {
      expect(composeEstimatingExplain(dialect, "SELECT id FROM orders").mode, dialect).toBe("execute");
    }
  });

  test("a prefix the model wrote is still stripped on SQL Server, which has no prefix of its own", () => {
    // The strip is about what the MODEL wrote, not about what this layer adds: a model
    // that prefixed `EXPLAIN` on an engine whose grammar has no such word would otherwise
    // send it to the server as part of the statement.
    expect(composeEstimatingExplain("mssql", "EXPLAIN SELECT id FROM orders").sql).toBe("SELECT id FROM orders");
  });

  test("a write the model smuggled in is refused by the guard on SQL Server too", () => {
    const plan = composeEstimatingExplain("mssql", "DROP TABLE users");

    expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(false);
    // A DIFFERENT refusal from the prefix engines', and an earlier one: with no prefix in
    // front of it the statement's own operative keyword is `DROP`, so the guard stops at
    // "this is not a read" instead of reaching the side-effect scan the prefixed form
    // leaves it to. The composition is what decides which of the two fires.
    expect(inspectAgentStatement(plan.sql)).toBe("NON_READ_STATEMENT");
  });

  test("a locking table hint is refused, because no engine-side control refuses it", () => {
    // Measured on SQL Server 2022: `WITH (TABLOCKX, HOLDLOCK)` compiles to ONE root of
    // type SELECT, so the provider's admission admits it, and it then blocks every writer
    // on the table for the life of the agent's transaction. No isolation level refuses it.
    const plan = composeEstimatingExplain("mssql", "SELECT id FROM orders WITH (TABLOCKX, HOLDLOCK)");

    expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(false);
    expect(inspectAgentStatement(plan.sql)).toBe("SIDE_EFFECT_KEYWORD");
  });

  test("a statement that merely mentions explain in a value is untouched", () => {
    expect(composeEstimatingExplain("sqlite", "SELECT 'EXPLAIN' AS word FROM orders").sql).toBe(
      "EXPLAIN QUERY PLAN SELECT 'EXPLAIN' AS word FROM orders",
    );
  });
});

// ============================================================================
// DuckDB (#424 Phase 6)
// ============================================================================

/*
  The DuckDB arms live in this file rather than beside the provider because every
  assertion below RUNS the composed statement against a real embedded DuckDB, and the
  coverage authority for `composed-sql.ts` is this process: a separate test file left
  the string-continuation lines of the four composers reading as uncovered phantoms in
  the merged lcov, because the process that executes them emits no DA record for them
  while every process that merely loads the module does.

  An embedded engine is available in the test process, so a shape assertion alone would
  only prove the composer agrees with itself - and the defect these arms exist to fix
  was exactly that kind of agreement. DuckDB reached `AGENT_EXECUTION_ENGINES` with NO
  entry in `CATALOG_COMPOSERS`, so `POST /api/agent/runs` accepted the
  `query-optimization` and `database-assessment` workflows on it while `inspect_schema`,
  `profile_table` and `inspect_plan` could only ever refuse.

  Gate 4 pin: DuckDB v1.5.5 via @duckdb/node-api 1.5.5-r.4. The fixture carries the two
  shapes that broke the other engines' catalog reads - a COMPOSITE foreign key (B8's
  cross-product) and a constraint-backed index carrying no DDL text (B25) - so a
  regression in either shows up as wrong rows rather than as a passing string test.
*/

let workDir: string;
let connection: { runAndReadAll: (sql: string) => Promise<{ getRowObjectsJson: () => unknown[] }> };
let closeAll: () => void;

/** Runs a composed statement on the fixture and hands back its rows as plain JSON. */
async function rows(sql: string): Promise<Record<string, unknown>[]> {
  const result = await connection.runAndReadAll(sql);
  return result.getRowObjectsJson() as Record<string, unknown>[];
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), "libredb-duckdb-composer-"));
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const instance = await DuckDBInstance.create(join(workDir, "fixture.duckdb"));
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
});

afterAll(() => {
  closeAll?.();
  rmSync(workDir, { recursive: true, force: true });
});

describe("composeCatalogRead — DuckDB columns", () => {
  test("reads duckdb_columns() rather than information_schema, and answers on a live engine", async () => {
    const sql = composeCatalogRead("duckdb", {});

    expect(guardAccepts(sql)).toBe(true);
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
    const schemas = new Set((await rows(composeCatalogRead("duckdb", {}))).map((row) => row.table_schema));

    expect(schemas.has("main")).toBe(true);
    expect(schemas.has("sales")).toBe(true);
    expect(schemas.has("information_schema")).toBe(false);
    expect(schemas.has("pg_catalog")).toBe(false);
  });

  test("narrows on a schema selector, and the narrowing is what the engine returns", async () => {
    const sql = composeCatalogRead("duckdb", { schema: "sales" });

    expect(sql).toContain("schema_name = 'sales'");
    const schemas = new Set((await rows(sql)).map((row) => row.table_schema));
    expect([...schemas]).toEqual(["sales"]);
  });

  test("narrows on a table selector", async () => {
    const sql = composeCatalogRead("duckdb", { table: "child" });

    expect(sql).toContain("table_name = 'child'");
    const names = new Set((await rows(sql)).map((row) => row.table_name));
    expect([...names]).toEqual(["child"]);
  });

  test("orders the rows, so two identical inventories serialise identically", () => {
    expect(composeCatalogRead("duckdb", {})).toContain("ORDER BY");
  });
});

describe("composeCatalogRead — DuckDB relations", () => {
  /**
   * B8's defect, on this engine's own catalog. `duckdb_constraints()` publishes both
   * sides as LISTS and DuckDB has no `WITH ORDINALITY`, so unnesting the two
   * independently would produce the cross-product: four rows for a two-column key,
   * two of them pairing columns that were never declared together. One shared ordinal
   * from `generate_series` is what pairs them, and the row count is the proof.
   */
  test("a composite foreign key is two edges and not four", async () => {
    const sql = composeCatalogRead("duckdb", { kind: "relations" });

    expect(guardAccepts(sql)).toBe(true);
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
    const edge = (await rows(composeCatalogRead("duckdb", { kind: "relations" })))[0] as object;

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
    const edges = await rows(composeCatalogRead("duckdb", { kind: "relations", table: "pair_parent" }));

    // pair_parent is the REFERENCED side, never the referencing one, so narrowing by
    // it is empty rather than the parent's own edges - the same reading the other
    // engines give, and the reason the selector names the referencing table.
    expect(edges).toEqual([]);
  });
});

describe("composeCatalogRead — DuckDB indexes", () => {
  /**
   * B25's hole, measured here: `duckdb_indexes()` lists ONLY indexes somebody wrote a
   * `CREATE INDEX` for. The ART index a `PRIMARY KEY` or `UNIQUE` constraint builds is
   * used by the planner and appears nowhere in it, so a foreign key covered by a unique
   * constraint would read as unindexed. It also carries the only primary-key
   * information on this engine's agent path, since the column read publishes no
   * `is_primary`.
   */
  test("the union carries constraint-backed indexes duckdb_indexes() does not list", async () => {
    const sql = composeCatalogRead("duckdb", { kind: "indexes" });

    expect(guardAccepts(sql)).toBe(true);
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
    const inventory = await rows(composeCatalogRead("duckdb", { kind: "indexes", table: "pair_parent" }));

    expect(inventory.map((row) => [row.ordinal_position, row.column_name])).toEqual([
      ["1", "a"],
      ["2", "b"],
    ]);
  });

  test("the narrowing reaches BOTH halves of the union", async () => {
    const sql = composeCatalogRead("duckdb", { kind: "indexes", schema: "sales" });
    const inventory = await rows(sql);

    // Two arms, one narrowing each: if only the first carried it, main's rows would
    // arrive through the constraint-backed half.
    expect(new Set(inventory.map((row) => row.table_schema))).toEqual(new Set(["sales"]));
    expect(inventory.length).toBeGreaterThan(0);
  });
});

describe("composeCatalogRead — DuckDB statistics", () => {
  test("reads the estimate the catalog already holds and scans nothing", async () => {
    const sql = composeCatalogRead("duckdb", { kind: "statistics" });

    expect(guardAccepts(sql)).toBe(true);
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
    const inventory = await rows(
      composeCatalogRead("duckdb", { kind: "statistics", schema: "sales", table: "orders" }),
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]?.table_name).toBe("orders");
  });
});

describe("DuckDB composed SQL — the contracts every arm shares", () => {
  const KINDS = ["columns", "relations", "indexes", "statistics"] as const;

  test("every kind satisfies the bounded-read guard and the descriptor's input schema", () => {
    for (const kind of KINDS) {
      const sql = composeCatalogRead("duckdb", { kind });
      expect(inspectAgentStatement(sql), kind).toBeNull();
      expect(agentReadSqlInput.safeParse({ sql }).success, kind).toBe(true);
    }
  });

  /**
   * A hostile selector must become a quoted LITERAL rather than statement text, and the
   * engine is the only witness that can settle it: the statement below runs, and the
   * table it names would be gone if the quoting had failed.
   */
  test("a hostile selector is a literal on every kind, and the live engine agrees", async () => {
    for (const kind of KINDS) {
      const sql = composeCatalogRead("duckdb", { kind, table: "orders'; DROP TABLE child --" });

      expect(inspectAgentStatement(sql), kind).toBeNull();
      expect(sql, kind).toContain("''");
      expect(await rows(sql), kind).toEqual([]);
    }

    const survivors = await rows("SELECT table_name FROM duckdb_tables() WHERE table_name = 'child'");
    expect(survivors).toHaveLength(1);
  });
});

describe("composeEstimatingExplain — DuckDB", () => {
  /**
   * The estimating form is the ONLY one this layer will compose for DuckDB, and the
   * reason is measured rather than stylistic: `EXPLAIN ANALYZE` RUNS the statement on
   * v1.5.5 (a probe table went from 0 rows to 1), and its JSON variant answers
   * `{"result": "error"}` instead of a plan. A later DuckDB fixing that JSON makes the
   * hazard worse, not better.
   */
  test("gets the estimating form, and it describes without running", async () => {
    const sql = composeEstimatingExplain("duckdb", "SELECT id FROM sales.orders").sql;

    expect(sql).toBe("EXPLAIN (FORMAT JSON) SELECT id FROM sales.orders");
    expect(sql.toUpperCase()).not.toContain("ANALYZE");
    expect(agentReadSqlInput.safeParse({ sql }).success).toBe(true);

    const plan = await rows(sql);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.explain_key).toBe("physical_plan");
    expect(JSON.parse(String(plan[0]?.explain_value))).toBeArray();
  });

  test("an INSERT the model smuggled in is refused by the guard rather than explained", () => {
    const sql = composeEstimatingExplain("duckdb", "INSERT INTO child VALUES (9, 9, 'x')").sql;

    expect(agentReadSqlInput.safeParse({ sql }).success).toBe(false);
    expect(inspectAgentStatement(sql)).toBe("SIDE_EFFECT_KEYWORD");
  });
});

describe("the composers are reachable, which is the defect that put this file here", () => {
  /**
   * The four DuckDB functions existed and were never registered in `CATALOG_COMPOSERS`,
   * so they were dead code that typecheck, lint and the whole test suite all passed
   * over - only the 100% line-coverage gate saw them. This test fails if the
   * registration is removed again, whatever the functions themselves still say.
   *
   * It walks the shipped engines whose statement language is SQL, read from
   * their legacy register rows, rather than a name, because the defect was never about
   * DuckDB: the docblock of `CATALOG_COMPOSERS`, now each engine overlay's `catalogRead`, asserted that
   * every SQL engine agent mode reads statements on has an entry there, and until this loop existed NOTHING enforced
   * it - a hardcoded `"duckdb"` passes for ever while another SQL variant joins with no
   * composer and `inspect_schema`, `profile_table` and `inspect_plan` can only refuse on
   * it. Every SQL variant requires the composers; an engine whose language is not SQL
   * is executed through its own tools and is not walked here.
   */
  test("every SQL execution engine composes every kind rather than refusing UNSUPPORTED_DIALECT", () => {
    const composers = AGENT_REQUIREMENT_ENGINES["sql-composers"];
    for (const dialect of SHIPPED_DATABASE_TYPES.filter((type) => statementLanguage[type] === "sql")) {
      if (!composers.includes(dialect)) {
        // An engine that declares no estimating plan is held out of every workflow that requires the composers, so no
        // run there needs a plan that could only refuse; its declaration is what refuses here.
        expect(() => composeEstimatingExplain(dialect, "SELECT 1"), dialect).toThrow(AgentComposedSqlError);
        for (const [workflow, variant] of Object.entries(AGENT_WORKFLOW_VARIANTS.sql)) {
          if (!variant.requires.includes("sql-composers")) continue;
          expect(
            workflowAvailability("agent", workflow as AgentRunWorkflowType, legacyAgentEngine(dialect)),
          ).toMatchObject({
            open: false,
            cause: "requirement-unmet",
          });
        }
        continue;
      }
      for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
        expect(() => composeCatalogRead(dialect, { kind }), `${dialect}/${kind}`).not.toThrow(AgentComposedSqlError);
      }
      expect(() => composeEstimatingExplain(dialect, "SELECT 1"), dialect).not.toThrow(AgentComposedSqlError);
    }
  });
});

/**
 * The kind, selected by the statement rather than bought with a fourth read (#789).
 *
 * The fakes the agent suites drive dispatch on statement CONTENT, so a behavioural
 * assertion cannot see a change to the statement itself (ruling 5b): a projection that
 * stopped selecting `relkind` would leave every consumer's rows exactly as the fixture
 * wrote them and every one of those suites green. These pin the text.
 */
describe("composeCatalogRead — the PostgreSQL column read carries what each relation IS", () => {
  test("projects relkind, joined from pg_class by namespace and name", () => {
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("kc.relkind AS relkind");
    expect(sql).toContain("LEFT JOIN pg_catalog.pg_class kc ON kc.relnamespace = kn.oid");
    // Grouped by it as well, or the aggregate below refuses the statement outright.
    expect(sql).toContain("GROUP BY table_schema, table_name, kc.relkind");
  });

  test("both joins are LEFT joins, so an engine without the row loses the KIND and not the table", () => {
    // The driver serves PostgreSQL-wire engines nobody here has run. An inner join would
    // drop a relation whose `pg_class` row is missing out of the whole inventory, and a
    // missing table is the absence #414 measured; a missing relkind is an unknown kind,
    // which this path already knows how to say.
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("LEFT JOIN pg_catalog.pg_namespace kn ON kn.nspname::text = table_schema::text");
    // Nothing in the statement joins a catalog any other way.
    expect(/(?<!LEFT )JOIN pg_catalog\./.test(sql)).toBe(false);
  });

  test("the join comparisons are cast to text, which is the one shape that holds either way", () => {
    // `information_schema` identifiers are a domain over `name` on PostgreSQL 12 and
    // later and over `character varying` before it.
    const sql = composeCatalogRead("postgres", {});

    expect(sql).toContain("kn.nspname::text = table_schema::text");
    expect(sql).toContain("kc.relname::text = table_name::text");
  });

  test("the statement still satisfies the M1 input guard with the join in it", () => {
    expect(guardAccepts(composeCatalogRead("postgres", { kind: "columns" }))).toBe(true);
  });

  test("and the extension-ownership rewrite still strips both tests from it", () => {
    // `withoutExtensionOwnershipTest` anchors on the two subqueries by text. The join
    // sits between the FROM and the WHERE, so it must survive a rewrite that removes
    // them — and both of its own aliases must be left alone.
    const repaired = withoutExtensionOwnershipTest(composeCatalogRead("postgres", {}));

    expect(repaired).not.toContain("pg_depend");
    expect(repaired).toContain("kc.relkind AS relkind");
    expect(repaired).toContain("LEFT JOIN pg_catalog.pg_class kc");
    expect(guardAccepts(repaired)).toBe(true);
  });
});

describe("composeCatalogRead — the agent's exclusion set cannot drift from the provider's (B76)", () => {
  const quotedNames = (block: string | undefined): string[] =>
    block === undefined ? [] : [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

  const readSource = (relativePath: string): string => readFileSync(join(process.cwd(), relativePath), "utf8");

  test("POSTGRES_SYSTEM_SCHEMAS is the same list the provider ships", () => {
    const providerSchemas = quotedNames(
      /const SYSTEM_SCHEMAS = \[([\s\S]*?)\] as const;/.exec(readSource("src/lib/db/providers/sql/postgres.ts"))?.[1],
    );
    const agentSchemas = quotedNames(
      /const POSTGRES_SYSTEM_SCHEMAS = \[([\s\S]*?)\] as const;/.exec(
        readSource("src/lib/agent/languages/sql/engines/postgres.ts"),
      )?.[1],
    );

    // Non-vacuity first: a regex that stops matching silently turns both lists
    // empty and the assertion below into a tautology.
    expect(providerSchemas.length).toBeGreaterThan(0);
    expect(agentSchemas).toEqual(providerSchemas);
  });

  test("the extension-owned schema query is the provider's, verbatim", () => {
    const providerQuery = /const EXTENSION_OWNED_SCHEMAS_SQL =([\s\S]*?);/.exec(
      readSource("src/lib/db/providers/sql/postgres.ts"),
    )?.[1];
    const agentQuery = /const POSTGRES_EXTENSION_OWNED_SCHEMAS_SQL =([\s\S]*?);/.exec(
      readSource("src/lib/agent/languages/sql/engines/postgres.ts"),
    )?.[1];

    const normalize = (query: string | undefined): string => (query ?? "").replace(/\s+/g, " ").trim();

    expect(normalize(providerQuery).length).toBeGreaterThan(0);
    expect(normalize(agentQuery)).toBe(normalize(providerQuery));
  });
});

/**
 * The four T-SQL composers, pinned by their load-bearing predicates.
 *
 * Until these existed the only test that touched the SQL Server arms was the
 * reachability loop above, which asserts that composing does not THROW. Measured
 * rather than argued: replacing all four bodies with `return "SELECT 1"` left the
 * whole suite green, 18,123 passing, so every predicate below could have been deleted
 * without a gate noticing. The agent suites drive fakes that dispatch on statement
 * CONTENT, so a behavioural assertion cannot see a change to the statement itself
 * (ruling 5b) - these pin the text, the way the PostgreSQL, SQLite and DuckDB arms are
 * pinned.
 *
 * No live engine runs here: SQL Server is a container the unit layer does not have.
 * The row counts in the docblocks are what the fixture answered, and each is cited
 * beside the predicate that produces it.
 */
describe("composeCatalogRead — SQL Server columns", () => {
  test("reads sys.objects rather than INFORMATION_SCHEMA, which is permission-filtered", () => {
    const sql = composeCatalogRead("mssql", {});

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id");
    expect(sql).not.toContain("INFORMATION_SCHEMA.");
  });

  test("admits user tables and views only, and drops everything the product shipped", () => {
    const sql = composeCatalogRead("mssql", {});

    // `o.type` is the engine's own word for the kind, and the two admitted here are the
    // two the inventory can address. Without it the read would also carry constraints,
    // procedures and internal tables.
    expect(sql).toContain("WHERE o.type IN ('U', 'V')");
    // `is_ms_shipped` is the engine's OWN answer to "did this come with the product",
    // which is why the schema exclusion below is only two names long.
    expect(sql).toContain("o.is_ms_shipped = 0");
    expect(sql).toContain("s.name NOT IN ('sys', 'INFORMATION_SCHEMA')");
  });

  test("builds the per-object column list with FOR JSON PATH, the engine's own serialiser", () => {
    const sql = composeCatalogRead("mssql", {});

    // One row per OBJECT rather than per column (B52), and the nesting is the engine's
    // to quote: a column named with a quote, a bracket or a newline is escaped by SQL
    // Server rather than by this layer.
    expect(sql).toContain("FOR JSON PATH) AS columns");
    expect(sql).toContain("FROM sys.columns c WHERE c.object_id = o.object_id ORDER BY c.column_id");
    expect(sql).not.toContain("STRING_AGG");
  });

  /**
   * SQL Server ALIAS types are ordinary in a real schema and everywhere in AdventureWorks:
   * measured, `Person.PersonPhone.PhoneNumber` answers `Phone` for `user_type_id` and
   * `nvarchar` for `system_type_id`, and `Person.Person.FirstName` answers `Name` over
   * `nvarchar`. Nothing downstream knows an alias, so the obvious spelling is the wrong
   * one: `table-profile.ts` matches this string against BASE-type spellings to decide which
   * columns get a text shape test and which are excluded from `count(DISTINCT …)`, and with
   * the alias name `profile_table` emitted no shape test for `PhoneNumber` - the one column
   * in that table the PII shapes exist to find.
   */
  test("reports each column's BASE type, because an alias type is invisible to everything that reads it", () => {
    const sql = composeCatalogRead("mssql", {});

    expect(sql).toContain("COALESCE(TYPE_NAME(c.system_type_id), TYPE_NAME(c.user_type_id)) AS [type]");
  });

  /**
   * The base spelling alone is NULL for the system CLR types, which all share
   * `system_type_id` 240: measured, `Person.Address.SpatialLocation` answers NULL for the
   * base and `geography` for the alias, and `Production.Document.DocumentNode` the same
   * with `hierarchyid`. `FOR JSON PATH` omits a NULL property, so such a column would reach
   * the snapshot with NO type, and a column with no type matches none of table-profile's
   * exclusions: `count(DISTINCT [SpatialLocation])` would be composed and the whole table's
   * profile would fail with Msg 8117.
   */
  test("falls back to the type's own name where there is no base type, which is every CLR type", () => {
    const sql = composeCatalogRead("mssql", {});

    expect(sql).toContain("COALESCE(TYPE_NAME(c.system_type_id), TYPE_NAME(c.user_type_id))");
    expect(sql).not.toContain("TYPE_NAME(c.user_type_id) AS [type]");
  });

  test("trims the padded char(2) kind, so 'U ' and 'U' are not two kinds", () => {
    expect(composeCatalogRead("mssql", {})).toContain("RTRIM(o.type) AS relkind");
  });

  test("projects the column inventory a snapshot needs", () => {
    const sql = composeCatalogRead("mssql", {});

    for (const projected of ["table_schema", "table_name", "relkind", "[name]", "[type]", "[nullable]"]) {
      expect(sql, projected).toContain(projected);
    }
  });

  test("orders the rows, so two identical inventories serialise identically", () => {
    expect(composeCatalogRead("mssql", {})).toContain("ORDER BY s.name, o.name");
  });
});

describe("composeCatalogRead — SQL Server relations", () => {
  /**
   * B8's defect on this engine. `INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS` exposes no
   * ordinal, so a composite key's two sides would come back as their cross-product.
   * `sys.foreign_key_columns` carries `constraint_column_id` on the row itself, which is
   * what pairs position 1 with position 1 and nothing else.
   *
   * Measured on AdventureWorks2022: 91 rows.
   */
  test("pairs a composite key by ordinal, from sys.foreign_key_columns", () => {
    const sql = composeCatalogRead("mssql", { kind: "relations" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("FROM sys.foreign_key_columns fkc");
    expect(sql).toContain("pc.column_id = fkc.parent_column_id");
    expect(sql).toContain("rc.column_id = fkc.referenced_column_id");
    expect(sql).toContain("ORDER BY s.name, o.name, fkc.constraint_object_id, fkc.constraint_column_id");
    expect(sql).not.toContain("REFERENTIAL_CONSTRAINTS");
  });

  test("matches each side by object id, so two same-named constraints cannot cross-match", () => {
    const sql = composeCatalogRead("mssql", { kind: "relations" });

    expect(sql).toContain("o.object_id = fkc.parent_object_id");
    expect(sql).toContain("ro.object_id = fkc.referenced_object_id");
    expect(sql).not.toContain("constraint_name");
  });

  test("carries the same six projected names as the PostgreSQL read, so one reader folds both", () => {
    const sql = composeCatalogRead("mssql", { kind: "relations" });

    for (const projected of [
      "table_schema",
      "table_name",
      "column_name",
      "referenced_schema",
      "referenced_table",
      "referenced_column",
    ]) {
      expect(sql, projected).toContain(projected);
    }
  });

  test("excludes the engine's own objects on the referencing side", () => {
    const sql = composeCatalogRead("mssql", { kind: "relations" });

    expect(sql).toContain("WHERE o.is_ms_shipped = 0 AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA')");
  });
});

describe("composeCatalogRead — SQL Server indexes", () => {
  /**
   * Two predicates decide what this inventory MEANS, and neither is cosmetic.
   *
   * `i.type <> 0` drops the heap: `sys.indexes` carries a row of type 0 for a table
   * with no clustered index, and it is not an index at all. `ic.is_included_column = 0`
   * keeps a covering index's INCLUDE columns out of its KEY list, which is the
   * distinction the PostgreSQL arm cannot make on older servers.
   *
   * Measured on AdventureWorks2022 with no selector: 228 rows, one per (index, key
   * column) pair.
   */
  test("drops the heap and keeps INCLUDE columns out of the key list", () => {
    const sql = composeCatalogRead("mssql", { kind: "indexes" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("WHERE i.type <> 0 AND ic.is_included_column = 0");
    expect(sql).toContain("o.is_ms_shipped = 0");
    expect(sql).toContain("s.name NOT IN ('sys', 'INFORMATION_SCHEMA')");
  });

  test("joins index_columns on BOTH the object and the index, and orders by key position", () => {
    const sql = composeCatalogRead("mssql", { kind: "indexes" });

    // On the object alone, every index of a table would take every other index's
    // columns: the pair is what makes a row one index's own key position.
    expect(sql).toContain("ic.object_id = i.object_id AND ic.index_id = i.index_id");
    expect(sql).toContain("c.object_id = ic.object_id AND c.column_id = ic.column_id");
    expect(sql).toContain("ORDER BY s.name, o.name, i.name, ic.key_ordinal");
  });

  test("projects uniqueness and primary-key membership, which is the rest of the inventory", () => {
    const sql = composeCatalogRead("mssql", { kind: "indexes" });

    for (const projected of ["index_name", "is_unique", "is_primary", "column_name"]) {
      expect(sql, projected).toContain(projected);
    }
  });
});

describe("composeCatalogRead — SQL Server statistics", () => {
  /**
   * The estimate the engine already holds, read without scanning anything, which is
   * what lets a plan run be pointed at production.
   *
   * `index_id IN (0, 1)` is the heap or the clustered index, which is what SQL Server
   * itself reports as a table's size; any other `index_id` is a nonclustered index and
   * would count the same rows again. The SUM is because a PARTITIONED table has one
   * such row per partition, so reporting the first would understate it by however many
   * partitions it has.
   *
   * Measured on AdventureWorks2022: 72 rows, one per user table.
   */
  test("sums the heap or clustered partition rows and scans nothing", () => {
    const sql = composeCatalogRead("mssql", { kind: "statistics" });

    expect(guardAccepts(sql)).toBe(true);
    expect(sql).toContain("SUM(p.rows) AS estimated_rows");
    expect(sql).toContain("p.index_id IN (0, 1)");
    expect(sql).toContain("GROUP BY s.name, o.name");
    // A scan is what this composition exists to avoid, and UPDATE STATISTICS is a write.
    expect(sql.toUpperCase()).not.toContain("COUNT(");
    expect(sql.toUpperCase()).not.toContain("UPDATE STATISTICS");
    expect(sql.toUpperCase()).not.toContain("DBCC");
  });

  test("counts tables only, because a view has no partitions to sum", () => {
    const sql = composeCatalogRead("mssql", { kind: "statistics" });

    expect(sql).toContain("WHERE o.type = 'U'");
    expect(sql).toContain("o.is_ms_shipped = 0");
    expect(sql).toContain("s.name NOT IN ('sys', 'INFORMATION_SCHEMA')");
  });

  test("keys its rows the way the inventory addresses a table, so the two join", () => {
    const sql = composeCatalogRead("mssql", { kind: "statistics" });

    expect(sql).toContain("s.name AS table_schema");
    expect(sql).toContain("o.name AS table_name");
  });
});

describe("composeCatalogRead — the SQL Server selector is a Unicode literal", () => {
  /**
   * `sys.schemas.name` and `sys.objects.name` are `sysname`, which is `nvarchar(128)`,
   * and SQL Server parses a BARE literal in the DATABASE's collation code page.
   *
   * Measured on SQL Server 2022 CU26 against AdventureWorks2022, collation
   * `SQL_Latin1_General_CP1_CI_AS` (code page 1252), with schemas `Müşteri` and
   * `Müsteri` both present: `… WHERE s.name = 'Müşteri'` matched `Müsteri.Siparis`,
   * the WRONG object, because `ş` (U+015F) is not in 1252 and the server best-fits it
   * to `s`; `… WHERE s.name = N'Müşteri'` matched `Müşteri.Sipariş`. With no `Müsteri`
   * present the bare form matched NOTHING. Both failures are silent, which is why the
   * prefix is pinned here and in `src/lib/sql/values.ts` rather than left to a reader.
   */
  test("every kind narrows with an N-prefixed literal", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("mssql", { kind, schema: "Müşteri", table: "Sipariş" });

      expect(sql, `${kind} schema`).toContain("AND s.name = N'Müşteri'");
      expect(sql, `${kind} table`).toContain("AND o.name = N'Sipariş'");
      expect(guardAccepts(sql), kind).toBe(true);
    }
  });

  test("a quote in a selector is doubled inside the Unicode literal, and cannot close it", () => {
    const sql = composeCatalogRead("mssql", { table: "orders'; DROP TABLE users --" });

    expect(inspectAgentStatement(sql)).toBeNull();
    expect(sql).toContain("N'orders''; DROP TABLE users --'");
  });

  test("the composed statement stays a single bounded read under an injection attempt", () => {
    for (const table of ["a'--", "a''", "a';SELECT 1;--", "a\nb", "a/*b*/c", "a;b"]) {
      const sql = composeCatalogRead("mssql", { table });
      expect(inspectAgentStatement(sql), `table ${JSON.stringify(table)}`).toBeNull();
    }
  });

  test("an absent selector adds no predicate at all", () => {
    const sql = composeCatalogRead("mssql", {});

    expect(sql).not.toContain("s.name = N'");
    expect(sql).not.toContain("o.name = N'");
  });
});

// ─── the MySQL arm (#1612) ───────────────────────────────────────────────────

/*
  One statement per kind, pinned by text because the statement IS the deliverable:
  every spelling below was measured on MySQL 26.7.0 and MariaDB 13.0.2 as the
  least-privilege account `libredb_agent` (docker/mysql-init and
  docker/mariadb-init 02-agent-principal.sql), which is the only account the
  read-only path ever runs as. The column list is GROUP_CONCAT rather than
  JSON_ARRAYAGG because MySQL answers 1064 for ORDER BY inside that aggregate
  and MariaDB accepts it - GROUP_CONCAT is the one spelling both take.
*/
describe("composeCatalogRead — the MySQL arm (#1612)", () => {
  test("the column inventory is one row per object, columns in ordinal order", () => {
    const sql = composeCatalogRead("mysql", { kind: "columns", schema: "app", table: "orders" });
    expect(sql).toContain("information_schema.columns c");
    expect(sql).toContain("JOIN information_schema.tables t");
    expect(sql).toContain("t.table_type AS relkind");
    expect(sql).toContain(
      "GROUP_CONCAT(JSON_OBJECT('name', c.column_name, 'type', c.data_type, 'nullable', c.is_nullable) ORDER BY c.ordinal_position SEPARATOR ',')",
    );
    expect(sql).toContain("c.table_schema = 'app'");
    expect(sql).toContain("c.table_name = 'orders'");
    // Qualified: `tables t` carries a `table_schema` too, and an unqualified one is
    // refused with 1052 on both engines (measured on 26.7.0 and 12.3.2).
    expect(sql).toContain("c.table_schema NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')");
    expect(sql).not.toMatch(/(?<!\.)\btable_schema NOT IN/);
  });

  test("every kind names its columns in lower case, because MySQL answers information_schema in upper case", () => {
    // Measured: MySQL 26.7.0 returns `TABLE_SCHEMA` for an unaliased
    // information_schema column, MariaDB returns `table_schema`. The alias is what
    // makes the two engines hand back the same keys.
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("mysql", { kind });
      expect(sql, kind).toMatch(/table_schema AS table_schema/);
      expect(sql, kind).toMatch(/table_name AS table_name/);
    }
  });

  test("the foreign keys read pairs position with position, on key_column_usage", () => {
    const sql = composeCatalogRead("mysql", { kind: "relations" });
    expect(sql).toContain("information_schema.key_column_usage kcu");
    expect(sql).toContain("kcu.referenced_table_name IS NOT NULL");
    expect(sql).toContain("kcu.table_name");
    expect(sql).toContain("ORDER BY kcu.table_schema, kcu.table_name, kcu.constraint_name, kcu.ordinal_position");
  });

  test("the index inventory answers is_primary by the PRIMARY name", () => {
    const sql = composeCatalogRead("mysql", { kind: "indexes" });
    expect(sql).toContain("information_schema.statistics");
    expect(sql).toContain("NOT non_unique AS is_unique");
    expect(sql).toContain("index_name = 'PRIMARY' AS is_primary");
    expect(sql).toContain("seq_in_index");
  });

  test("the statistics inventory carries the engine's own estimate, table_rows", () => {
    const sql = composeCatalogRead("mysql", { kind: "statistics" });
    expect(sql).toContain("information_schema.tables");
    expect(sql).toContain("table_rows AS estimated_rows");
    expect(sql).toContain("table_type = 'BASE TABLE'");
  });
});

describe("composeEstimatingExplain — the MySQL arm (#1612)", () => {
  test("the plan is a statement prefix, EXPLAIN FORMAT=JSON, executed under the budget", () => {
    const composed = composeEstimatingExplain("mysql", "SELECT id FROM app.orders");
    expect(composed.sql).toBe("EXPLAIN FORMAT=JSON SELECT id FROM app.orders");
    expect(composed.mode).toBe("execute");
  });
});

/**
 * Oracle's catalog read runs as the agent user, whose own schema, or a PUBLIC synonym, could hold an object named like
 * a dictionary view; an unqualified name resolves to that first. So every view is named SYS.<view>, and each kind is
 * pinned whole here, a selector's literals included.
 */
describe("composeCatalogRead — Oracle", () => {
  const EXCLUDED = (column: string) =>
    `${column} NOT IN (SELECT u.USERNAME FROM SYS.ALL_USERS u WHERE u.ORACLE_MAINTAINED = 'Y')`;

  test("each kind is exactly the statement below, every dictionary view named SYS.<view>", () => {
    const selector = { schema: "APP", table: "ORDERS" };
    expect(composeCatalogRead("oracle", { ...selector, kind: "columns" })).toBe(
      'SELECT c.OWNER AS "table_schema", c.TABLE_NAME AS "table_name", c.COLUMN_NAME AS "column_name", ' +
        'c.DATA_TYPE AS "data_type", c.NULLABLE AS "is_nullable", c.COLUMN_ID AS "ordinal_position" ' +
        `FROM SYS.ALL_TAB_COLUMNS c WHERE ${EXCLUDED("c.OWNER")} AND c.OWNER = 'APP' AND c.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY c.OWNER, c.TABLE_NAME, c.COLUMN_ID",
    );
    expect(composeCatalogRead("oracle", { ...selector, kind: "relations" })).toBe(
      'SELECT c.OWNER AS "table_schema", c.TABLE_NAME AS "table_name", cc.COLUMN_NAME AS "column_name", ' +
        'r.OWNER AS "referenced_schema", r.TABLE_NAME AS "referenced_table", rc.COLUMN_NAME AS "referenced_column" ' +
        "FROM SYS.ALL_CONSTRAINTS c " +
        "JOIN SYS.ALL_CONS_COLUMNS cc ON cc.OWNER = c.OWNER AND cc.CONSTRAINT_NAME = c.CONSTRAINT_NAME " +
        "JOIN SYS.ALL_CONSTRAINTS r ON r.OWNER = c.R_OWNER AND r.CONSTRAINT_NAME = c.R_CONSTRAINT_NAME " +
        "JOIN SYS.ALL_CONS_COLUMNS rc ON rc.OWNER = r.OWNER AND rc.CONSTRAINT_NAME = r.CONSTRAINT_NAME " +
        "AND rc.POSITION = cc.POSITION " +
        `WHERE c.CONSTRAINT_TYPE = 'R' AND ${EXCLUDED("c.OWNER")} AND c.OWNER = 'APP' AND c.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY c.OWNER, c.TABLE_NAME, c.CONSTRAINT_NAME, cc.POSITION",
    );
    expect(composeCatalogRead("oracle", { ...selector, kind: "indexes" })).toBe(
      'SELECT i.TABLE_OWNER AS "table_schema", i.TABLE_NAME AS "table_name", i.INDEX_NAME AS "index_name", ' +
        "CASE WHEN i.UNIQUENESS = 'UNIQUE' THEN 'YES' ELSE 'NO' END AS \"is_unique\", " +
        "CASE WHEN EXISTS (SELECT 1 FROM SYS.ALL_CONSTRAINTS k WHERE k.CONSTRAINT_TYPE = 'P' AND k.OWNER = i.TABLE_OWNER " +
        "AND k.TABLE_NAME = i.TABLE_NAME AND k.INDEX_NAME = i.INDEX_NAME) THEN 'YES' ELSE 'NO' END AS \"is_primary\", " +
        'ic.COLUMN_NAME AS "column_name" ' +
        "FROM SYS.ALL_INDEXES i JOIN SYS.ALL_IND_COLUMNS ic ON ic.INDEX_OWNER = i.OWNER AND ic.INDEX_NAME = i.INDEX_NAME " +
        `WHERE ${EXCLUDED("i.TABLE_OWNER")} AND i.TABLE_OWNER = 'APP' AND i.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY i.TABLE_OWNER, i.TABLE_NAME, i.INDEX_NAME, ic.COLUMN_POSITION",
    );
    expect(composeCatalogRead("oracle", { ...selector, kind: "statistics" })).toBe(
      'SELECT t.OWNER AS "table_schema", t.TABLE_NAME AS "table_name", t.NUM_ROWS AS "estimated_rows" ' +
        `FROM SYS.ALL_TABLES t WHERE ${EXCLUDED("t.OWNER")} AND t.OWNER = 'APP' AND t.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY t.OWNER, t.TABLE_NAME",
    );
  });

  test("no kind names a dictionary view without SYS., and each passes the agent's input guard", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("oracle", { kind });
      expect(guardAccepts(sql), kind).toBe(true);
      expect(
        [...sql.matchAll(/(?<![\w.$#])(?:ALL|USER|DBA)_[A-Z_$#]+/g)].map((m) => m[0]),
        kind,
      ).toEqual([]);
      for (const [, source] of sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_$#][\w$#.]*)/g)) {
        expect(source.startsWith("SYS."), `${kind}: ${source}`).toBe(true);
      }
    }
  });
});

/**
 * Db2's catalog read runs as the agent user too, whose own schema or a public alias could hold an object named like a
 * catalog view; an unqualified name resolves to that first. So every view is named SYSCAT.<view>, the columns are read
 * from SYSIBM.COLUMNS, which keeps no stored value, the schemas the system owns are left out by SYSCAT.SCHEMATA.OWNERTYPE rather than by their names, and each kind is pinned whole here, a
 * selector's literals included.
 */
describe("composeCatalogRead — Db2", () => {
  // A schema created implicitly is owned by SYSIBM, so the system's tables are told apart by their own owner.
  const EXCLUDED = (schema: string, table: string) =>
    `EXISTS (SELECT 1 FROM SYSCAT.TABLES o WHERE o.TABSCHEMA = ${schema} AND o.TABNAME = ${table} AND o.OWNERTYPE <> 'S')`;

  test("each kind is exactly the statement below, every catalog view named by its schema", () => {
    const selector = { schema: "APP", table: "ORDERS" };
    // SYSIBM.COLUMNS, which keeps no stored value: SYSCAT.COLUMNS keeps HIGH2KEY and LOW2KEY, and the agent user's
    // seed revokes it from PUBLIC. Its ISO type names are spelled as SYSCAT spells them.
    expect(composeCatalogRead("db2", { ...selector, kind: "columns" })).toBe(
      'SELECT RTRIM(c.TABLE_SCHEMA) AS "table_schema", c.TABLE_NAME AS "table_name", c.COLUMN_NAME AS "column_name", ' +
        "CASE c.DATA_TYPE WHEN 'CHARACTER VARYING' THEN 'VARCHAR' WHEN 'GRAPHIC VARYING' THEN 'VARGRAPHIC' " +
        "WHEN 'CHARACTER LARGE OBJECT' THEN 'CLOB' WHEN 'DOUBLE-BYTE CHARACTER LARGE OBJECT' THEN 'DBCLOB' " +
        "WHEN 'BINARY LARGE OBJECT' THEN 'BLOB' WHEN 'DOUBLE PRECISION' THEN 'DOUBLE' " +
        "WHEN 'USER-DEFINED' THEN c.UDT_NAME ELSE c.DATA_TYPE END AS \"data_type\", " +
        "CASE c.IS_NULLABLE WHEN 'YES' THEN 'Y' ELSE 'N' END AS \"is_nullable\", " +
        'c.ORDINAL_POSITION AS "ordinal_position" ' +
        `FROM SYSIBM.COLUMNS c WHERE ${EXCLUDED("c.TABLE_SCHEMA", "c.TABLE_NAME")} AND c.TABLE_SCHEMA = 'APP' AND c.TABLE_NAME = 'ORDERS' ` +
        "ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION",
    );
    expect(composeCatalogRead("db2", { ...selector, kind: "relations" })).toBe(
      'SELECT RTRIM(r.TABSCHEMA) AS "table_schema", r.TABNAME AS "table_name", k.COLNAME AS "column_name", ' +
        'RTRIM(r.REFTABSCHEMA) AS "referenced_schema", r.REFTABNAME AS "referenced_table", ' +
        'p.COLNAME AS "referenced_column" ' +
        "FROM SYSCAT.REFERENCES r " +
        "JOIN SYSCAT.KEYCOLUSE k ON k.TABSCHEMA = r.TABSCHEMA AND k.TABNAME = r.TABNAME AND k.CONSTNAME = r.CONSTNAME " +
        "JOIN SYSCAT.KEYCOLUSE p ON p.TABSCHEMA = r.REFTABSCHEMA AND p.TABNAME = r.REFTABNAME " +
        "AND p.CONSTNAME = r.REFKEYNAME AND p.COLSEQ = k.COLSEQ " +
        `WHERE ${EXCLUDED("r.TABSCHEMA", "r.TABNAME")} AND r.TABSCHEMA = 'APP' AND r.TABNAME = 'ORDERS' ` +
        "ORDER BY r.TABSCHEMA, r.TABNAME, r.CONSTNAME, k.COLSEQ",
    );
    expect(composeCatalogRead("db2", { ...selector, kind: "indexes" })).toBe(
      'SELECT RTRIM(i.TABSCHEMA) AS "table_schema", i.TABNAME AS "table_name", i.INDNAME AS "index_name", ' +
        "CASE WHEN i.UNIQUERULE IN ('P', 'U') THEN 'YES' ELSE 'NO' END AS \"is_unique\", " +
        "CASE WHEN i.UNIQUERULE = 'P' THEN 'YES' ELSE 'NO' END AS \"is_primary\", " +
        'u.COLNAME AS "column_name" ' +
        "FROM SYSCAT.INDEXES i JOIN SYSCAT.INDEXCOLUSE u ON u.INDSCHEMA = i.INDSCHEMA AND u.INDNAME = i.INDNAME " +
        `WHERE ${EXCLUDED("i.TABSCHEMA", "i.TABNAME")} AND i.TABSCHEMA = 'APP' AND i.TABNAME = 'ORDERS' ` +
        "ORDER BY i.TABSCHEMA, i.TABNAME, i.INDNAME, u.COLSEQ",
    );
    expect(composeCatalogRead("db2", { ...selector, kind: "statistics" })).toBe(
      'SELECT RTRIM(t.TABSCHEMA) AS "table_schema", t.TABNAME AS "table_name", NULLIF(t.CARD, -1) AS "estimated_rows" ' +
        "FROM SYSCAT.TABLES t WHERE t.TYPE IN ('T', 'S') AND t.OWNERTYPE <> 'S' AND t.TABSCHEMA = 'APP' " +
        "AND t.TABNAME = 'ORDERS' ORDER BY t.TABSCHEMA, t.TABNAME",
    );
  });

  test("no kind names a catalog view without its schema, and each passes the agent's input guard", () => {
    for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
      const sql = composeCatalogRead("db2", { kind });
      expect(guardAccepts(sql), kind).toBe(true);
      for (const [, source] of sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_$#][\w$#.]*)/g)) {
        expect(source.startsWith("SYSCAT.") || source === "SYSIBM.COLUMNS", `${kind}: ${source}`).toBe(true);
      }
      // No kind reads an object that keeps stored values of other tables' columns.
      expect(sql, kind).not.toMatch(/SYSCAT\.COLUMNS|SYSIBM\.SYSCOLUMNS|SYSSTAT\.|HIGH2KEY|LOW2KEY|COLVALUE/);
    }
  });

  test("it composes no estimating plan, since Db2's EXPLAIN writes into the explain tables", () => {
    expect(() => composeEstimatingExplain("db2", "SELECT 1")).toThrow(AgentComposedSqlError);
  });
});

/**
 * Cassandra's catalog is `system_schema`, which every role may read and no user keyspace can shadow, since each table
 * is named with its keyspace. CQL has no `NOT IN` to leave the system keyspaces out of a read of every keyspace, so the
 * column read names one keyspace (measured on 5.0.9, `tests/fixtures/cassandra/5.0.9/agent-boundary/` capture 04), and
 * the kinds CQL has nothing for are refused.
 */
describe("composeCatalogRead — Cassandra", () => {
  test("the column kind is exactly the statement below, for a keyspace and for one of its tables", () => {
    expect(composeCatalogRead("cassandra", { kind: "columns", schema: "probe" })).toBe(
      "SELECT keyspace_name AS table_schema, table_name, column_name, type AS data_type, kind AS column_kind, " +
        "position AS ordinal_position FROM system_schema.columns WHERE keyspace_name = 'probe'",
    );
    expect(composeCatalogRead("cassandra", { kind: "columns", schema: "probe", table: "customers" })).toBe(
      "SELECT keyspace_name AS table_schema, table_name, column_name, type AS data_type, kind AS column_kind, " +
        "position AS ordinal_position FROM system_schema.columns WHERE keyspace_name = 'probe' AND table_name = 'customers'",
    );
    expect(guardAccepts(composeCatalogRead("cassandra", { kind: "columns", schema: "probe" }))).toBe(true);
  });

  test("a name's single quote is doubled, the escape CQL reads inside a literal", () => {
    expect(composeCatalogRead("cassandra", { kind: "columns", schema: "o'k" })).toContain("keyspace_name = 'o''k'");
  });

  test("a read of every keyspace is refused, naming the keyspace as what to give", () => {
    expect(() => composeCatalogRead("cassandra", { kind: "columns" })).toThrow(
      "Cassandra's catalog is read one keyspace at a time, so name the keyspace as the schema",
    );
    expect(() => composeCatalogRead("cassandra", { kind: "columns", table: "customers" })).toThrow(
      AgentComposedSqlError,
    );
  });

  test("the relation, index and statistics kinds are refused, each naming what CQL lacks", () => {
    expect(() => composeCatalogRead("cassandra", { kind: "relations", schema: "probe" })).toThrow(
      "Cassandra keeps no foreign key, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("cassandra", { kind: "indexes", schema: "probe" })).toThrow(
      "Cassandra keeps no index a key read uses apart from the primary key, which the column inventory's column_kind names, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("cassandra", { kind: "statistics", schema: "probe" })).toThrow(
      "Cassandra keeps no row count it can vouch for, so there is no such inventory to read",
    );
  });

  test("it composes no estimating plan, since CQL has no EXPLAIN", () => {
    expect(() => composeEstimatingExplain("cassandra", "SELECT 1")).toThrow(AgentComposedSqlError);
  });
});

/**
 * A Couchbase collection declares no columns, so the column read samples one collection's documents, named by its
 * scope and its own name inside the connection's bucket (measured on 8.0.2 as a user holding only query_select,
 * `tests/fixtures/couchbase/8.0.2/agent-boundary/` capture 07), and the kinds SQL++ has nothing for are refused.
 */
describe("composeCatalogRead — Couchbase", () => {
  test("the column kind is exactly the statement below, for one collection of one scope", () => {
    expect(composeCatalogRead("couchbase", { kind: "columns", schema: "_default", table: "_default" })).toBe(
      "SELECT DISTINCT '_default' AS table_schema, '_default' AS table_name, p.name AS column_name, " +
        "TYPE(p.val) AS data_type FROM (SELECT RAW d FROM `_default`.`_default` AS d LIMIT 100) AS doc " +
        "UNNEST OBJECT_PAIRS(doc) AS p ORDER BY column_name, data_type",
    );
    expect(guardAccepts(composeCatalogRead("couchbase", { kind: "columns", schema: "s1", table: "c1" }))).toBe(true);
  });

  test("a name's quote and backtick are escaped as SQL++ reads them", () => {
    const sql = composeCatalogRead("couchbase", { kind: "columns", schema: "o'k", table: "a`b" });
    expect(sql).toContain("'o\\'k' AS table_schema");
    expect(sql).toContain("FROM `o'k`.`a``b` AS d");
  });

  test("a read without a scope and a collection is refused, naming both as what to give", () => {
    const refusal =
      "Couchbase's collections declare no columns, so the fields are read from one collection's documents at a time: name its scope as the schema and the collection as the table";
    expect(() => composeCatalogRead("couchbase", { kind: "columns" })).toThrow(refusal);
    expect(() => composeCatalogRead("couchbase", { kind: "columns", schema: "_default" })).toThrow(refusal);
    expect(() => composeCatalogRead("couchbase", { kind: "columns", table: "_default" })).toThrow(refusal);
  });

  test("the relation, index and statistics kinds are refused, each naming what SQL++ lacks", () => {
    expect(() => composeCatalogRead("couchbase", { kind: "relations", schema: "_default" })).toThrow(
      "Couchbase keeps no foreign key, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("couchbase", { kind: "indexes", schema: "_default" })).toThrow(
      "Couchbase keeps no index list a user holding only query_select is shown, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("couchbase", { kind: "statistics", schema: "_default" })).toThrow(
      "Couchbase keeps no row count it can vouch for, so there is no such inventory to read",
    );
  });

  test("it composes no estimating plan, since the agent path sends only a SELECT", () => {
    expect(() => composeEstimatingExplain("couchbase", "SELECT 1")).toThrow(AgentComposedSqlError);
  });
});

/**
 * Druid reads its catalog with a SELECT on INFORMATION_SCHEMA, which the server filters to the datasources the user may
 * read (measured on 37.0.0 as a user holding READ on one datasource, `tests/fixtures/druid/37.0.0/agent-boundary/`
 * capture 06), and every statement here is one the agent fence admits. The `sys`, `lookup` and `view` schemas, which
 * the fence refuses a statement to read, are left out of the read, so it offers no table an agent statement cannot read.
 */
describe("composeCatalogRead: Druid", () => {
  const COLUMNS =
    "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
    "DATA_TYPE AS data_type, IS_NULLABLE AS is_nullable, ORDINAL_POSITION AS ordinal_position " +
    "FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA', 'lookup', 'view')";

  test("the column kind is exactly the statement below, narrowed by schema and table", () => {
    expect(composeCatalogRead("druid", { kind: "columns" })).toBe(
      `${COLUMNS} ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
    );
    expect(composeCatalogRead("druid", { kind: "columns", schema: "druid", table: "libredb_o'brien" })).toBe(
      `${COLUMNS} AND TABLE_SCHEMA = 'druid' AND TABLE_NAME = 'libredb_o''brien' ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
    );
    expect(guardAccepts(composeCatalogRead("druid", { kind: "columns", table: "a" }))).toBe(true);
    expect(druidAgentStatementRefusal(composeCatalogRead("druid", { kind: "columns", table: "a;b" }))).toBeNull();
    // A backslash, which ends a plain Druid literal and which the fence's reader cannot place, never reaches it.
    expect(() => composeCatalogRead("druid", { kind: "columns", table: "a\\" })).toThrow(AgentComposedSqlError);
  });

  test("the relation kind is the projection the other engines answer, with no rows, since Druid has no foreign key", () => {
    const sql = composeCatalogRead("druid", { kind: "relations", schema: "druid" });
    expect(sql).toBe(
      "SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, " +
        "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
        "FROM INFORMATION_SCHEMA.COLUMNS WHERE 1 = 0 AND TABLE_SCHEMA = 'druid'",
    );
    expect(druidAgentStatementRefusal(sql)).toBeNull();
  });

  test("the index and statistics kinds are refused, each naming why", () => {
    expect(() => composeCatalogRead("druid", { kind: "indexes", schema: "druid" })).toThrow(
      "Druid keeps no index object, since every dimension is indexed inside its segments, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("druid", { kind: "statistics", schema: "druid" })).toThrow(
      "Druid keeps no row count in its catalog, only in the segment list, which is not read here, so there is no such inventory to read",
    );
  });

  test("it composes no estimating plan, since the agent path sends only a SELECT", () => {
    expect(() => composeEstimatingExplain("druid", "SELECT 1")).toThrow(AgentComposedSqlError);
  });
});

/**
 * Trino reads its catalog with a SELECT on `information_schema.columns` of the connection's pinned catalog, which the
 * server filters to the tables the access control lets the user see, and every statement here is one the agent fence
 * admits.
 */
describe("composeCatalogRead: Trino", () => {
  const COLUMNS =
    "SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position " +
    "FROM information_schema.columns WHERE table_schema <> 'information_schema'";

  test("the column kind is exactly the statement below, narrowed by schema and table", () => {
    expect(composeCatalogRead("trino", { kind: "columns" })).toBe(
      `${COLUMNS} ORDER BY table_schema, table_name, ordinal_position`,
    );
    expect(composeCatalogRead("trino", { kind: "columns", schema: "public", table: "o'brien" })).toBe(
      `${COLUMNS} AND table_schema = 'public' AND table_name = 'o''brien' ORDER BY table_schema, table_name, ordinal_position`,
    );
    expect(guardAccepts(composeCatalogRead("trino", { kind: "columns", table: "a" }))).toBe(true);
    expect(trinoAgentStatementRefusal(composeCatalogRead("trino", { kind: "columns", table: "a;b" }))).toBeNull();
  });

  test("the relation kind is the projection the other engines answer, with no rows, since Trino declares no key", () => {
    const sql = composeCatalogRead("trino", { kind: "relations", schema: "public" });
    expect(sql).toBe(
      "SELECT table_schema, table_name, column_name, " +
        "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
        "FROM information_schema.columns WHERE 1 = 0 AND table_schema = 'public'",
    );
    expect(trinoAgentStatementRefusal(sql)).toBeNull();
  });

  test("the index and statistics kinds are refused, each naming why", () => {
    expect(() => composeCatalogRead("trino", { kind: "indexes", schema: "public" })).toThrow(
      "Trino keeps no index object on any connector, so there is no such inventory to read",
    );
    expect(() => composeCatalogRead("trino", { kind: "statistics", schema: "public" })).toThrow(
      "Trino keeps no row count a SELECT can read, only the SHOW STATS answer, which is not read here, so there is no such inventory to read",
    );
  });

  test("it composes no estimating plan, since the agent path sends only a SELECT", () => {
    expect(() => composeEstimatingExplain("trino", "SELECT 1")).toThrow(AgentComposedSqlError);
  });
});
