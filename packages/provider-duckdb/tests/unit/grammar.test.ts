/**
 * DuckDB's SQL grammar as the package compiles it from its manifest (`DUCKDB_GRAMMAR`, ./src/grammar.ts), ported by
 * title from Studio's legacy grammar tests (tests/unit/sql/duckdb-grammar.test.ts and DuckDB's rows of
 * tests/unit/sql/grammar.test.ts at 1689df5c3), which read the same facts through Studio's resolved row
 * (`resolveSqlGrammar("duckdb")`). Each reading was probed against the engine on v1.5.5, not read off another
 * dialect's row.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { DUCKDB_GRAMMAR as grammar } from "../../src/grammar";

describe("the DuckDB grammar", () => {
  test("declares INSERT OR REPLACE as a confirmation form", () => {
    // INSERT OR REPLACE overwrites the row a new one collides with (DuckDB reference, "INSERT Statement"); OR IGNORE
    // and ON CONFLICT DO NOTHING skip it, and ON CONFLICT ... DO UPDATE SET asks through the shared UPDATE ... SET
    // reading.
    expect(grammar.confirmForms).toEqual([["INSERT", "OR", "REPLACE"]]);
    expect(grammar.confirmCodeForms).toBeUndefined();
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
