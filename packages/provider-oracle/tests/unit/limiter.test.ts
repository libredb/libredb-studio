/**
 * The statement reading the session's row bound is decided by, under Oracle's grammar: the cases of Studio's limiter
 * tests that read a statement as Oracle reads it (tests/unit/db/query-limiter.test.ts at 06446c4c0: its Oracle
 * FETCH FIRST, OFFSET ... FETCH and ROWNUM rows, the q-quote rows and the hash identifier row), moved with the copy of
 * `analyzeUnderGrammar` and `assertRowBounds`.
 */
import { describe, expect, test } from "bun:test";
import {
  analyzeUnderGrammar,
  assertRowBounds,
  DEFAULT_QUERY_LIMIT,
  isRowBound,
  MAX_UNLIMITED_ROWS,
} from "../../src/limiter";
import { ORACLE_TEST_GRAMMAR } from "../helpers/grammar";

const analyze = (sql: string) => analyzeUnderGrammar(sql, ORACLE_TEST_GRAMMAR);

describe("analyzeUnderGrammar under Oracle's grammar", () => {
  test("detects Oracle FETCH FIRST N ROWS ONLY", () => {
    expect(analyze("SELECT * FROM users FETCH FIRST 25 ROWS ONLY")).toMatchObject({
      type: "SELECT",
      hasLimit: true,
      existingLimit: 25,
      hasOffset: false,
    });
  });

  test("detects Oracle FETCH NEXT N ROWS ONLY with preceding OFFSET", () => {
    expect(analyze("SELECT * FROM users OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY")).toMatchObject({
      hasLimit: true,
      existingLimit: 20,
      hasOffset: true,
      existingOffset: 10,
    });
  });

  test.each<[string, string, number, number | undefined]>([
    ["FETCH FIRST ROW ONLY (omitted count = 1)", "SELECT * FROM users FETCH FIRST ROW ONLY", 1, undefined],
    ["FETCH NEXT ROW ONLY (omitted count = 1)", "SELECT * FROM users FETCH NEXT ROW ONLY", 1, undefined],
    ["lowercase fetch first row only", "select * from users fetch first row only", 1, undefined],
    [
      "mixed case and irregular spacing on OFFSET/FETCH WITH TIES",
      "SELECT * FROM users ORDER BY id   offset\t 10  rows\n  fetch   next   5   rows   with   ties",
      5,
      10,
    ],
  ])("detects %s (#1930)", (_label, sql, limit, offset) => {
    const info = analyze(sql);
    expect(info.hasLimit).toBe(true);
    expect(info.existingLimit).toBe(limit);
    expect(info.hasOffset).toBe(offset !== undefined);
    expect(info.existingOffset).toBe(offset);
  });

  test.each<[string, string]>([
    [
      "FETCH FIRST ROW ONLY inside a subquery with alias",
      "SELECT * FROM (SELECT * FROM users FETCH FIRST ROW ONLY) sub",
    ],
    [
      "OFFSET M ROWS FETCH NEXT N ROWS ONLY inside a subquery",
      "SELECT * FROM (SELECT * FROM users OFFSET 10 ROWS FETCH NEXT 20 ROWS ONLY) sub",
    ],
    ["FETCH FIRST ROW ONLY inside a string literal", "SELECT * FROM users WHERE note = 'FETCH FIRST ROW ONLY'"],
    ["FETCH FIRST ROW ONLY inside a line comment", "SELECT * FROM users -- FETCH FIRST ROW ONLY"],
    ["FETCH FIRST ROW ONLY inside a block comment", "SELECT * FROM users /* FETCH FIRST ROW ONLY */"],
  ])("does not count %s as the outer statement's bound (#1930)", (_label, sql) => {
    const info = analyze(sql);
    expect(info.hasLimit).toBe(false);
    expect(info.existingLimit).toBeUndefined();
    expect(info.hasOffset).toBe(false);
    expect(info.existingOffset).toBeUndefined();
  });

  describe("the Oracle ROWNUM bound", () => {
    test.each<[string, string]>([
      ["written plainly", "SELECT * FROM t WHERE ROWNUM <= 10"],
      ["with no spaces", "SELECT * FROM t WHERE ROWNUM<10"],
      ["with a comment between the name and its comparison", "SELECT * FROM t WHERE ROWNUM /* n */ <= 10"],
      ["after a mention of the same words in a literal", "SELECT * FROM t WHERE n = 'ROWNUM <= 1' AND ROWNUM <= 10"],
      ["after a leading annotation", "-- annotated\nSELECT * FROM t WHERE ROWNUM <= 10"],
      ["after a non-bound mention of ROWNUM", "SELECT ROWNUM AS rn FROM t WHERE ROWNUM <= 10"],
    ])("a real bound %s is detected", (_label, sql) => {
      expect(analyze(sql).hasLimit).toBe(true);
    });

    test.each<[string, string]>([
      ["a leading line comment", "-- switch to ROWNUM <= 10 on oracle\nSELECT * FROM huge_table"],
      ["a leading block comment", "/* ROWNUM <= 5 */ SELECT * FROM huge_table"],
      ["a mid-statement line comment", "SELECT *\n-- try ROWNUM <= 10 here\nFROM huge_table WHERE active = 1"],
      ["a mid-statement block comment", "SELECT * FROM huge_table /* ROWNUM <= 10 */ WHERE active = 1"],
      ["a trailing line comment", "SELECT * FROM t -- ROWNUM <= 10"],
      ["a string literal", "SELECT * FROM huge_table WHERE note = 'ROWNUM <= 10'"],
      ["a quoted identifier", 'SELECT "ROWNUM <= 10" FROM huge_table'],
      ["an alternative-quoted literal", "SELECT q'[ROWNUM <= 10]' FROM huge_table"],
    ])("a mention in %s does not mark the statement bounded", (_label, sql) => {
      expect(analyze(sql).hasLimit).toBe(false);
    });

    test("a bare ROWNUM with no comparison is not a bound", () => {
      expect(analyze("SELECT ROWNUM, id FROM t").hasLimit).toBe(false);
      expect(analyze("SELECT * FROM t WHERE ROWNUM = 1").hasLimit).toBe(false);
      expect(analyze("SELECT * FROM t WHERE ROWNUM <= x").hasLimit).toBe(false);
      expect(analyze("SELECT * FROM t ORDER BY ROWNUM").hasLimit).toBe(false);
    });
  });

  test("an Oracle identifier carrying a hash is the statement's own text", () => {
    expect(analyze("SELECT * FROM EMP WHERE ID# = 1")).toMatchObject({ type: "SELECT", hasLimit: false });
  });

  test("a q-quoted literal holding an apostrophe and a comment marker is read as a literal", () => {
    expect(analyze("WITH t AS (SELECT q'{it's}' AS s FROM dual) SELECT * FROM t")).toMatchObject({
      type: "SELECT",
      hasCTE: true,
      hasLimit: false,
    });
    expect(analyze("SELECT q'[it's a -- note )]' AS s FROM dual FETCH FIRST 5 ROWS ONLY")).toMatchObject({
      hasLimit: true,
      existingLimit: 5,
    });
  });

  test("types a statement by the keyword it operates, a CTE's write, MERGE and a PL/SQL block included", () => {
    expect(analyze("WITH s AS (SELECT 1 AS n FROM dual) SELECT n FROM s")).toMatchObject({
      type: "SELECT",
      hasCTE: true,
    });
    expect(analyze("MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET t.a = s.a").type).toBe("OTHER");
    expect(analyze("UPDATE t SET a = 1").type).toBe("UPDATE");
    expect(analyze("DELETE FROM t").type).toBe("DELETE");
    expect(analyze("INSERT INTO t VALUES (1)").type).toBe("INSERT");
    expect(analyze("DROP TABLE t").type).toBe("DDL");
    expect(analyze("BEGIN NULL; END;").type).toBe("OTHER");
  });

  test("reads unions from code words, never from a literal or a comment", () => {
    expect(analyze("SELECT a FROM t UNION ALL SELECT a FROM u")).toMatchObject({ isUnion: true, hasSubquery: true });
    expect(analyze("SELECT a FROM t WHERE note = 'SELECT 1' -- UNION")).toMatchObject({
      isUnion: false,
      hasSubquery: false,
    });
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
