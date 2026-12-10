/**
 * Whether a T-SQL statement's own result is ordered, under SQL Server's grammar: the SQL Server case of Studio's
 * reader tests (tests/unit/sql/result-order.test.ts at 99045ca7a), moved with the copy of the reader, beside the
 * readings the session's page relies on.
 */
import { describe, expect, test } from "bun:test";
import { hasResultOrder } from "../../src/result-order";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";

describe("hasResultOrder under SQL Server's grammar", () => {
  test("reads a T-SQL bracketed identifier as an identifier", () => {
    expect(hasResultOrder("SELECT * FROM [ORDER BY id]", MSSQL_TEST_GRAMMAR)).toBe(false);
  });

  test("an outer ORDER BY orders the result, with trivia between its words", () => {
    expect(hasResultOrder("SELECT * FROM t ORDER BY id", MSSQL_TEST_GRAMMAR)).toBe(true);
    expect(hasResultOrder("SELECT * FROM t ORDER /* by */ BY id", MSSQL_TEST_GRAMMAR)).toBe(true);
  });

  test.each([
    ["a literal", "SELECT * FROM t WHERE note = 'ORDER BY id'"],
    ["a comment", "SELECT * FROM t -- ORDER BY id"],
    ["an inner sort", "SELECT * FROM (SELECT TOP 5 id FROM t ORDER BY id) s"],
    ["a window's sort", "SELECT row_number() OVER (ORDER BY a) FROM t"],
    ["an unbalanced close before an inner sort", "SELECT * FROM t) x (SELECT id FROM u ORDER BY id"],
    ["ORDER and BY split by code", "SELECT * FROM t ORDER (x) BY id"],
  ])("does not read %s as the result's order", (_label, sql) => {
    expect(hasResultOrder(sql, MSSQL_TEST_GRAMMAR)).toBe(false);
  });

  test("with no grammar named, reads under the compatibility default", () => {
    expect(hasResultOrder("SELECT * FROM t ORDER BY 1")).toBe(true);
  });
});
