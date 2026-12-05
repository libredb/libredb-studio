/**
 * The statement reading the session's row bound is decided by, under SQL Server's grammar: the cases of Studio's
 * limiter tests that read a statement as SQL Server reads it (tests/unit/db/query-limiter.test.ts at 99045ca7a, its
 * `mssql` rows), moved with the copy of `analyzeUnderGrammar` and `assertRowBounds`.
 */
import { describe, expect, test } from "bun:test";
import {
  analyzeUnderGrammar,
  assertRowBounds,
  DEFAULT_QUERY_LIMIT,
  isRowBound,
  MAX_UNLIMITED_ROWS,
} from "../../src/limiter";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";

const analyze = (sql: string) => analyzeUnderGrammar(sql, MSSQL_TEST_GRAMMAR);

describe("analyzeUnderGrammar under SQL Server's grammar", () => {
  test("detects SELECT TOP N, an annotated one included, as the statement's own bound", () => {
    expect(analyze("SELECT TOP 10 * FROM users")).toMatchObject({ type: "SELECT", hasLimit: true, existingLimit: 10 });
    expect(analyze("/* top ten */ SELECT TOP 10 * FROM users")).toMatchObject({ hasLimit: true, existingLimit: 10 });
    expect(analyze("SELECT * FROM users")).toMatchObject({ type: "SELECT", hasLimit: false, hasOffset: false });
  });

  test.each<[string, string, number, number | undefined]>([
    [
      "OFFSET M ROWS FETCH NEXT N ROWS ONLY",
      "SELECT * FROM users ORDER BY id OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY",
      10,
      20,
    ],
    ["FETCH FIRST ROW ONLY", "SELECT * FROM users FETCH FIRST ROW ONLY", 1, undefined],
    [
      "mixed case and irregular spacing",
      "SELECT * FROM users ORDER BY id   offset\t 10  rows\n  fetch   next   5   rows   only",
      5,
      10,
    ],
    [
      "a bound with a terminator and a trailing comment",
      "SELECT * FROM #t ORDER BY id OFFSET 0 ROWS FETCH NEXT 3 ROWS ONLY; -- page",
      3,
      0,
    ],
  ])("detects %s as the outer statement's bound (#1930)", (_label, sql, limit, offset) => {
    const info = analyze(sql);
    expect(info.hasLimit).toBe(true);
    expect(info.existingLimit).toBe(limit);
    expect(info.hasOffset).toBe(offset !== undefined);
    expect(info.existingOffset).toBe(offset);
  });

  test.each<[string, string]>([
    [
      "a bound inside a subquery",
      "SELECT * FROM (SELECT * FROM users ORDER BY id OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY) sub",
    ],
    ["a bound inside a string literal", "SELECT * FROM users WHERE note = 'OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY'"],
    ["a bound inside a line comment", "SELECT * FROM users -- FETCH FIRST ROW ONLY"],
    ["a bound inside a nested block comment", "SELECT * FROM users /* a /* FETCH FIRST ROW ONLY */ b */"],
    ["a bound inside a bracketed name", "SELECT * FROM [FETCH FIRST ROW ONLY]"],
    ["TOP written after a leading comment in a literal", "SELECT note FROM t WHERE note = 'SELECT TOP 5'"],
  ])("does not count %s as the outer statement's bound", (_label, sql) => {
    const info = analyze(sql);
    expect(info.hasLimit).toBe(false);
    expect(info.existingLimit).toBeUndefined();
    expect(info.hasOffset).toBe(false);
  });

  test("types a statement by the keyword it operates, a CTE's write and MERGE included", () => {
    expect(analyze("WITH s AS (SELECT 1 AS n) SELECT n FROM s")).toMatchObject({ type: "SELECT", hasCTE: true });
    expect(analyze("WITH s AS (SELECT 1 AS n) INSERT INTO t SELECT n FROM s")).toMatchObject({
      type: "INSERT",
      hasCTE: true,
    });
    expect(analyze("MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE;").type).toBe("OTHER");
    expect(analyze("UPDATE t SET a = 1").type).toBe("UPDATE");
    expect(analyze("DELETE FROM t").type).toBe("DELETE");
    expect(analyze("INSERT INTO t VALUES (1)").type).toBe("INSERT");
    expect(analyze("DROP TABLE #tmp").type).toBe("DDL");
    expect(analyze("EXEC sp_who").type).toBe("OTHER");
  });

  test("reads unions and subqueries from code words, never from a literal, a comment or a bracketed name", () => {
    expect(analyze("SELECT a FROM t UNION ALL SELECT a FROM u")).toMatchObject({ isUnion: true, hasSubquery: true });
    expect(analyze("SELECT [UNION] FROM t WHERE note = 'SELECT 1' -- UNION")).toMatchObject({
      isUnion: false,
      hasSubquery: false,
    });
  });

  test("a T-SQL temp table and a bracketed name carrying comment markers are read as names", () => {
    expect(analyze("SELECT * FROM #tmp")).toMatchObject({ type: "SELECT", hasLimit: false });
    expect(analyze("SELECT [a--b], [it's] FROM t")).toMatchObject({ type: "SELECT", hasLimit: false });
  });
});

describe("the row bounds", () => {
  test("the defaults are Studio's", () => {
    expect(DEFAULT_QUERY_LIMIT).toBe(500);
    expect(MAX_UNLIMITED_ROWS).toBe(100000);
  });

  test("a row bound is a non-negative safe integer", () => {
    expect(isRowBound(0)).toBe(true);
    expect(isRowBound(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(isRowBound(-1)).toBe(false);
    expect(isRowBound(1.5)).toBe(false);
    expect(isRowBound(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(isRowBound("10")).toBe(false);
  });

  test("assertRowBounds refuses a limit or an offset that is no row bound, as the query kind", () => {
    expect(() => assertRowBounds(10, 0)).not.toThrow();
    expect(() => assertRowBounds(-1, 0)).toThrow("The row limit must be a non-negative integer");
    expect(() => assertRowBounds(10, 0.5)).toThrow("The row offset must be a non-negative integer");
    const refusal = (() => {
      try {
        assertRowBounds(Number.NaN, 0);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect((refusal as { kind?: string } | undefined)?.kind).toBe("query");
  });
});
