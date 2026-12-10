/**
 * Where a T-SQL statement's own text ends, under SQL Server's grammar: the SQL Server cases of Studio's reader tests
 * (tests/unit/sql/statement-end.test.ts at 99045ca7a), moved with the copy of the reader.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { readStatementEnd } from "../../src/statement-end";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";

/** `[statement, trailing]`: the split this reader exists to produce, both halves pinned. */
function split(sql: string, grammar?: SqlGrammar): [string, string] {
  const { end } = readStatementEnd(sql, grammar);
  return [sql.slice(0, end), sql.slice(end)];
}

describe("readStatementEnd under SQL Server's grammar", () => {
  test("a T-SQL temp table is the statement's own text, and the cut is allowed", () => {
    expect(readStatementEnd("SELECT * FROM #tmp", MSSQL_TEST_GRAMMAR)).toEqual({ end: 18, rewritable: true });
  });

  test("the trivia T-SQL does have is still split off", () => {
    expect(split("SELECT * FROM #tmp -- daily", MSSQL_TEST_GRAMMAR)).toEqual(["SELECT * FROM #tmp", " -- daily"]);
    expect(split("SELECT * FROM #t FETCH NEXT 10 ROWS ONLY;", MSSQL_TEST_GRAMMAR)).toEqual([
      "SELECT * FROM #t FETCH NEXT 10 ROWS ONLY",
      ";",
    ]);
    expect(split("SELECT 1 /* a /* nested */ comment */ ;", MSSQL_TEST_GRAMMAR)).toEqual([
      "SELECT 1",
      " /* a /* nested */ comment */ ;",
    ]);
  });

  test.each([
    ["a bracket-quoted name", "SELECT [a--b] FROM t"],
    ["a bracket-quoted name that ends the statement", "SELECT [a--b]"],
    ["a bracket-quoted name carrying a semicolon", "SELECT [a;b]"],
  ])("keeps %s inside the statement and allows the cut", (_label, sql) => {
    expect(readStatementEnd(sql, MSSQL_TEST_GRAMMAR)).toEqual({ end: sql.length, rewritable: true });
  });

  test("a span that never closes, or a lone carriage return in a line comment, refuses the cut at the terminator strip", () => {
    expect(readStatementEnd("SELECT 'open;  ", MSSQL_TEST_GRAMMAR)).toEqual({ end: 12, rewritable: false });
    expect(readStatementEnd("SELECT 1 -- a\rFROM t", MSSQL_TEST_GRAMMAR).rewritable).toBe(false);
  });

  test("with no grammar named, a trailing hash run is kept and the cut refused", () => {
    expect(readStatementEnd("SELECT 1 # note", DEFAULT_SQL_GRAMMAR).rewritable).toBe(false);
  });
});
