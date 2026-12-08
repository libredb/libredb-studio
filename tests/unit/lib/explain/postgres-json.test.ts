import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { postgresJsonStrategy } from "@/lib/explain/postgres-json";
import { COSTED_PLANS_FILE, readCostedPlans } from "../../../helpers/costed-plans";
import { WRITING_GOLDENS, writeGoldenFile } from "../../../helpers/plan-goldens";
import {
  grammarDeclaring,
  SELECT_BEHIND_A_FLAT_COMMENT,
  WRITE_BEHIND_A_NESTED_COMMENT,
  withBlockComment,
} from "../../../helpers/strategy-grammar";

/** The statement grammar of the engines that declare the format, the grammar the route and the browser hand the strategy. */
const HANDED_GRAMMAR = grammarDeclaring("postgres-json");

describe("postgresJsonStrategy", () => {
  test("format id", () => {
    expect(postgresJsonStrategy.format).toBe("postgres-json");
  });

  test("buildSql wraps SELECT with ANALYZE JSON explain", () => {
    expect(postgresJsonStrategy.buildSql("SELECT * FROM users", "analyze", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users",
    );
  });

  test("buildSql is case-insensitive and whitespace-tolerant", () => {
    expect(postgresJsonStrategy.buildSql("  select 1", "analyze", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)   select 1",
    );
  });

  /**
   * The estimate is the background plan request the editor sends beside EVERY run of a
   * SELECT, so it must plan without executing. It used to build the ANALYZE form too,
   * which ran the user's statement a second time: measured on PostgreSQL 18.6, one RUN
   * of `SELECT nextval('my_seq')` left `last_value` at 2, and on Citus and TimescaleDB
   * `create_distributed_table` / `create_hypertable` did their work in the hidden
   * request before the user's own call failed with "already distributed" (#1311).
   */
  test("buildSql estimate mode plans without ANALYZE, so nothing executes", () => {
    expect(postgresJsonStrategy.buildSql("SELECT nextval('s')", "estimate", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (FORMAT JSON) SELECT nextval('s')",
    );
  });

  test("buildSql returns null for non-SELECT", () => {
    expect(postgresJsonStrategy.buildSql("UPDATE users SET a = 1", "analyze", HANDED_GRAMMAR)).toBeNull();
    expect(postgresJsonStrategy.buildSql("EXPLAIN SELECT 1", "analyze", HANDED_GRAMMAR)).toBeNull();
  });

  test("buildSql explains a read-only CTE and a commented SELECT", () => {
    const cte = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    expect(postgresJsonStrategy.buildSql(cte, "analyze", HANDED_GRAMMAR)).toBe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cte}`,
    );
    expect(postgresJsonStrategy.buildSql("-- note\nSELECT 1", "analyze", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) -- note\nSELECT 1",
    );
  });

  /**
   * The reason this strategy screens more than the shared classification does.
   *
   * `EXPLAIN (ANALYZE, ...)` RUNS the statement, and a data-modifying CTE is a write
   * wearing a `WITH`. Live-verified on PostgreSQL 18: explaining
   * `WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t`
   * left the row really inserted - 0 rows before, 1 row after. Declining costs an
   * Explain button; accepting performs a write the user only asked to see.
   */
  test.each<[string, string]>([
    ["an INSERT CTE", "WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t"],
    ["an UPDATE CTE", "WITH t AS (UPDATE probe SET id = 1 RETURNING id) SELECT * FROM t"],
    ["a DELETE CTE", "WITH t AS (DELETE FROM probe RETURNING id) SELECT * FROM t"],
  ])("buildSql refuses %s, because ANALYZE would execute it", (_label, sql) => {
    expect(postgresJsonStrategy.buildSql(sql, "analyze", HANDED_GRAMMAR)).toBeNull();
    expect(postgresJsonStrategy.buildSql(sql, "estimate", HANDED_GRAMMAR)).toBeNull();
  });

  /**
   * The nested-comment shape, and the reason this strategy has to read the statement
   * under PostgreSQL's own grammar rather than the shared default (#300).
   *
   * Block comments NEST here, so `/* a /* b *\/ SELECT 1 *\/ DELETE FROM users` is a
   * comment followed by a DELETE - while a flat reading sees the comment end at the
   * inner `*\/` and reports `SELECT` as the leading keyword. This path skips the
   * confirmation gate entirely (an explain run is not a dangerous-query check), and
   * `ANALYZE` executes what it explains, so the flat reading really did delete the
   * rows: live-verified on PostgreSQL 18, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`
   * over that statement against a 3-row table left 0 rows behind. Refusing to build
   * is the only honest answer - the statement is a DELETE, and this strategy explains
   * reads.
   */
  test.each<[string, string]>([
    ["a DELETE", "/* a /* b */ SELECT 1 */ DELETE FROM users"],
    ["an UPDATE", "/* a /* b */ SELECT 1 */ UPDATE users SET x = 1"],
    ["a TRUNCATE", "/* a /* b */ SELECT 1 */ TRUNCATE users"],
  ])("buildSql refuses %s that a nested comment made look like a SELECT", (_label, sql) => {
    expect(postgresJsonStrategy.buildSql(sql, "analyze", HANDED_GRAMMAR)).toBeNull();
    expect(postgresJsonStrategy.buildSql(sql, "estimate", HANDED_GRAMMAR)).toBeNull();
  });

  test("buildSql still explains a read behind a nested comment", () => {
    const sql = "/* a /* b */ x */ SELECT 1";

    expect(postgresJsonStrategy.buildSql(sql, "analyze", HANDED_GRAMMAR)).toBe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
    );
  });

  test("buildSql refuses a statement whose nested comment never closes", () => {
    // Undeterminable text: the comment never returns to depth zero, so there is no
    // leading keyword to classify and nothing to wrap.
    expect(postgresJsonStrategy.buildSql("/* a /* b */ SELECT 1", "analyze", HANDED_GRAMMAR)).toBeNull();
  });

  // The over-reach, pinned at the STRATEGY boundary rather than only on the helper.
  // The screen is textual, so a keyword inside a string literal counts and this
  // harmless read-only CTE loses its Explain button. That is the direction this has to
  // err in - the other one performs a write the user only asked to see - and it is the
  // documented behaviour, so it belongs in a test rather than in prose alone.
  test("buildSql refuses a read-only CTE that merely mentions a writing keyword", () => {
    expect(
      postgresJsonStrategy.buildSql("WITH t AS (SELECT 'insert' AS x) SELECT * FROM t", "analyze", HANDED_GRAMMAR),
    ).toBeNull();
  });

  // And the limit of that over-reach: the word boundary is what keeps it from swallowing
  // every CTE that touches an `updated_at` column, which would be most of them.
  test("buildSql still explains a CTE over a column whose name merely contains a keyword", () => {
    const cte = "WITH t AS (SELECT updated_at FROM u) SELECT * FROM t";
    expect(postgresJsonStrategy.buildSql(cte, "estimate", HANDED_GRAMMAR)).toBe(`EXPLAIN (FORMAT JSON) ${cte}`);
    expect(postgresJsonStrategy.buildSql(cte, "analyze", HANDED_GRAMMAR)).toBe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cte}`,
    );
  });

  // The screen is scoped to the WITH form on purpose. A statement leading with SELECT
  // cannot carry a data-modifying CTE (PostgreSQL allows one only at the top level), so
  // screening those too would only strip the button off queries that mention a keyword.
  test("buildSql still explains a SELECT that merely mentions a writing keyword", () => {
    expect(postgresJsonStrategy.buildSql("SELECT 'insert' AS word", "analyze", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 'insert' AS word",
    );
    expect(postgresJsonStrategy.buildSql("SELECT updated_at FROM t", "analyze", HANDED_GRAMMAR)).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT updated_at FROM t",
    );
  });

  test("extractPlan prefers the QUERY PLAN column", () => {
    const plan = [{ Plan: { "Node Type": "Seq Scan" } }];
    expect(postgresJsonStrategy.extractPlan({ rows: [{ "QUERY PLAN": plan }] })).toEqual(plan);
  });

  test("extractPlan falls back to raw rows", () => {
    const rows = [{ id: 1 }];
    expect(postgresJsonStrategy.extractPlan({ rows })).toEqual(rows);
    expect(postgresJsonStrategy.extractPlan({})).toBeUndefined();
  });
});

describe("postgresJsonStrategy grammar", () => {
  test.each(["estimate", "analyze"] as const)(
    "reads the statement under the grammar it is handed, not under one its module resolves (%s)",
    (mode) => {
      const nesting = withBlockComment(HANDED_GRAMMAR, "nesting");
      const flat = withBlockComment(HANDED_GRAMMAR, "flat");
      expect(postgresJsonStrategy.buildSql(WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toBeNull();
      expect(postgresJsonStrategy.buildSql(SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toBe(
        `${mode === "estimate" ? "EXPLAIN (FORMAT JSON) " : "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "}${SELECT_BEHIND_A_FLAT_COMMENT}`,
      );
    },
  );
});

/** The view's test, whose `costedPlan("<name>")` calls name every case the committed file must hold. */
const VIEW_TEST = path.resolve(import.meta.dir, "..", "..", "..", "components", "VisualExplain.test.tsx");

describe("the costed view's committed plans", () => {
  test("every committed costed view plan is what the costed format's reader draws from its rows, and the file holds no other case", () => {
    const held = readCostedPlans();
    const answered = JSON.parse(
      JSON.stringify({
        cases: held.cases.map(({ name, rows }) => ({ name, rows, plan: postgresJsonStrategy.toPlan([...rows]) })),
      }),
    ) as typeof held;
    if (WRITING_GOLDENS) writeGoldenFile(COSTED_PLANS_FILE, answered);
    const compared = WRITING_GOLDENS ? answered : held;
    expect(Object.keys(compared)).toEqual(["cases"]);
    for (const costedCase of compared.cases) expect(Object.keys(costedCase)).toEqual(["name", "rows", "plan"]);
    expect(compared).toEqual(answered);

    const names = compared.cases.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    const asked = [...readFileSync(VIEW_TEST, "utf8").matchAll(/costedPlan\("([^"]+)"\)/g)].map(([, name]) => name);
    expect([...new Set(asked)].sort()).toEqual([...names].sort());
  });
});
