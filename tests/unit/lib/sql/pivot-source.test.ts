/**
 * The statement a pivot's Generate SQL reads FROM (#3748): the one SELECT or WITH statement that produced the rows,
 * without its terminator, so it can stand as a derived table; none where the text holds no such statement or more
 * than one.
 */
import { describe, expect, test } from "bun:test";
import { pivotSourceStatement } from "@/lib/sql/pivot-source";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";

const grammar = NO_CONNECTION_SQL_GRAMMAR.grammar;

describe("pivotSourceStatement", () => {
  test("answers a SELECT without its terminator", () => {
    expect(pivotSourceStatement("SELECT dept, salary FROM employees WHERE salary > 0;", grammar)).toBe(
      "SELECT dept, salary FROM employees WHERE salary > 0",
    );
  });

  test("answers a WITH statement, and keeps a trailing comment the derived table's own line then closes", () => {
    expect(pivotSourceStatement("WITH x AS (SELECT 1 AS a) SELECT a FROM x -- last\n;\n", grammar)).toBe(
      "WITH x AS (SELECT 1 AS a) SELECT a FROM x -- last",
    );
  });

  test("answers the statement when a comment follows its terminator", () => {
    expect(pivotSourceStatement("SELECT a FROM t; -- done", grammar)).toBe("SELECT a FROM t");
    expect(pivotSourceStatement("SELECT a FROM t;\n\n-- another\n", grammar)).toBe("SELECT a FROM t");
  });

  test("answers none for a text of more than one statement", () => {
    expect(pivotSourceStatement("SELECT 1; SELECT 2", grammar)).toBeNull();
  });

  test("answers none for a statement that is not a SELECT or a WITH", () => {
    expect(pivotSourceStatement("SHOW TABLES", grammar)).toBeNull();
  });

  test("answers none for a text that holds no statement", () => {
    expect(pivotSourceStatement("-- nothing here\n", grammar)).toBeNull();
  });
});
