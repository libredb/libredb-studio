/**
 * An executable comment is read as the code it is: a comment to every reader in Studio, and code to the server that
 * runs it. Its two spellings are `/*!` (with or without a version number) and `/*M!`; lowercase `/*m!` is a plain
 * comment on every server.
 */

import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { hasExecutableComment, opensExecutableComment } from "@/lib/sql/executable-comment";
import { readSqlSpan } from "@/lib/sql/spans";

describe("hasExecutableComment", () => {
  test.each([
    ["SELECT 1 /*! ; DROP TABLE t */"],
    ["SELECT 1 /*!80000 ; DELETE FROM t */"],
    ["SELECT 1 /*M! ; DELETE FROM t */"],
    ["SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */"],
    ["/*! CREATE TABLE x AS */ SELECT 1"],
    ["SELECT 1 /*! never closes"],
  ])("finds the executable comment in %s", (sql) => {
    expect(hasExecutableComment(sql, DEFAULT_SQL_GRAMMAR)).toBe(true);
  });

  test.each([
    ["a plain block comment", "SELECT 1 /* x */"],
    ["a lowercase m spelling", "SELECT 1 /*m! ; DELETE FROM t */"],
    ["an optimizer hint", "SELECT /*+ SET_VAR(x=1) */ 1"],
    ["a line comment", "SELECT 1 -- /*! DROP TABLE t */"],
    ["a string literal", "SELECT '/*! DROP TABLE t */' AS note"],
    ["a quoted name", 'SELECT "/*! DROP TABLE t */" FROM t'],
    ["no comment at all", "SELECT 1"],
  ])("finds none in %s", (_label, sql) => {
    expect(hasExecutableComment(sql, DEFAULT_SQL_GRAMMAR)).toBe(false);
  });
});

describe("opensExecutableComment", () => {
  test("reads the span it is handed at the index it is handed", () => {
    const sql = "/*M! x */ /*m! y */";
    const first = readSqlSpan(sql, 0, DEFAULT_SQL_GRAMMAR);
    const second = readSqlSpan(sql, 10, DEFAULT_SQL_GRAMMAR);
    expect(first !== null && opensExecutableComment(sql, 0, first)).toBe(true);
    expect(second !== null && opensExecutableComment(sql, 10, second)).toBe(false);
  });
});
