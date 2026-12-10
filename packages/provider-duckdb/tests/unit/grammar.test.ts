/**
 * DuckDB's SQL grammar as the package compiles it from its manifest (`DUCKDB_GRAMMAR`, ./src/grammar.ts), ported by
 * title from Studio's legacy grammar tests (tests/unit/sql/duckdb-grammar.test.ts and DuckDB's rows of
 * tests/unit/sql/grammar.test.ts at 1689df5c3), which read the same facts through Studio's resolved row
 * (`resolveSqlGrammar("duckdb")`). Each reading was probed against the engine on v1.5.5, not read off another
 * dialect's row.
 */
import { describe, expect, test } from "bun:test";
import {
  compileConfirmForms,
  DEFAULT_SQL_GRAMMAR,
  formOperates,
  readOperativeKeyword,
} from "@libredb/provider-sdk/sql";
import { DUCKDB_GRAMMAR as grammar } from "../../src/grammar";

/** Whether a confirm form of the grammar operates the statement `text`, read at its operative keyword. */
function confirmFormOperates(text: string): boolean {
  const operative = readOperativeKeyword(text, grammar);
  if (operative === null) return false;
  return formOperates(compileConfirmForms(grammar).operating, operative.keyword, text, operative.end, grammar);
}

describe("the DuckDB grammar", () => {
  test("declares INSERT OR REPLACE and CREATE OR REPLACE TABLE as confirmation forms", () => {
    // INSERT OR REPLACE overwrites the row a new one collides with (DuckDB reference, "INSERT Statement"); OR IGNORE
    // and ON CONFLICT DO NOTHING skip it, and ON CONFLICT ... DO UPDATE SET asks through the shared UPDATE ... SET
    // reading. CREATE OR REPLACE TABLE drops the table and its rows before creating it anew, in its TEMP and TEMPORARY
    // spellings too (probed 2026-12-08 on v1.5.5 in memory: no row of the earlier table was left).
    expect(grammar.confirmForms).toEqual([
      ["INSERT", "OR", "REPLACE"],
      ["CREATE", "OR", "REPLACE", "TABLE"],
      ["CREATE", "OR", "REPLACE", "TEMP", "TABLE"],
      ["CREATE", "OR", "REPLACE", "TEMPORARY", "TABLE"],
    ]);
    expect(grammar.confirmCodeForms).toBeUndefined();
  });

  test("CREATE OR REPLACE TABLE operates a statement as a confirm form, with a column list and with AS SELECT, in its TEMP and TEMPORARY spellings, and behind comments", () => {
    const texts = [
      "CREATE OR REPLACE TABLE t (id INTEGER)",
      "CREATE OR REPLACE TABLE t AS SELECT 1 AS id",
      "create or replace table t (id integer)",
      "CREATE OR REPLACE TEMP TABLE s (id INTEGER)",
      "CREATE OR REPLACE TEMP TABLE s AS SELECT 1 AS id",
      "CREATE OR REPLACE TEMPORARY TABLE s (id INTEGER)",
      "CREATE OR REPLACE TEMPORARY TABLE s AS SELECT 9 AS id",
      "-- c\nCREATE -- c\nOR -- c\nREPLACE -- c\nTABLE t (id INTEGER)",
      "/* a /* b */ c */ CREATE /* c */ OR /* a /* b */ c */ REPLACE /* c */ TEMP /* c */ TABLE s AS SELECT 1",
    ];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, true]));
  });

  test("CREATE TABLE and CREATE OR REPLACE VIEW state no form", () => {
    const texts = [
      "CREATE TABLE t (id INTEGER)",
      "CREATE TEMP TABLE s AS SELECT 1 AS id",
      "CREATE TABLE IF NOT EXISTS t (id INTEGER)",
      "CREATE OR REPLACE VIEW v AS SELECT 1 AS id",
      "CREATE OR REPLACE TEMP VIEW v AS SELECT 1 AS id",
    ];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, false]));
  });

  test("reads `#` as code", () => {
    // Probed 2026-08-27: `SELECT 1 # x` is `Parser Error: syntax error at or near "#"`, so the rest of the line is not
    // hidden.
    expect(grammar.hash).toBe("code");
  });

  test("does not read `q'…'` as a literal", () => {
    // `SELECT q'[x]' AS a` is `Catalog Error: Type with name q does not exist!`: the `q` was read as a type name, so the
    // form is not in the grammar.
    expect(grammar.alternateQuoting).toBe(false);
  });

  test("reads `[…]` as subscript", () => {
    // `SELECT [1,2][1]` answers 1: a LIST literal followed by a 1-based index. The identifier reading would take an
    // everyday list literal for a name and lose the statement's bound.
    expect(grammar.bracket).toBe("subscript");
  });

  test("closes a block comment the nesting way", () => {
    // `/* a /* b */ still */ SELECT 1` runs, so the inner `*/` did not close the run.
    expect(grammar.blockComment).toBe("nesting");
  });

  test("does not read `//` as a line comment", () => {
    // `SELECT 1 AS a // note` is `Parser Error: syntax error at or near "//"`, so the characters are refused where they
    // stand rather than hiding the rest of the line.
    expect(grammar.doubleSlashComment).toBe(false);
  });

  test("keeps the default script: every code `;` ends a statement", () => {
    expect(grammar.script).toEqual(DEFAULT_SQL_GRAMMAR.script);
  });
});
