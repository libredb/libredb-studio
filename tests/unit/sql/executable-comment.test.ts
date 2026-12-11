/**
 * An executable comment is read as the code it is: a comment to every reader in Studio, and code to the server that
 * runs it. Its two spellings are `/*!` (with or without a version number) and `/*M!`; lowercase `/*m!` is a plain
 * comment on every server.
 */

import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { dashesHaveSeparator, hasExecutableComment, opensExecutableComment } from "@/lib/sql/executable-comment";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { readSqlSpan } from "@/lib/sql/spans";

describe("hasExecutableComment", () => {
  test.each([
    ["SELECT 1 /*! ; DROP TABLE t */"],
    ["SELECT 1 /*!80000 ; DELETE FROM t */"],
    ["SELECT 1 /*M! ; DELETE FROM t */"],
    ["SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */"],
    ["/*! CREATE TABLE x AS */ SELECT 1"],
    ["SELECT 1 /*! never closes"],
    // Dashes with no separator after them are no comment on the servers that run the form.
    ["SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */"],
    ["SELECT 1 --/*! ; DELETE FROM t */"],
    ["SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1"],
    ["SELECT $$ /*! x */ $$"],
    // One declared product's own spelling, with and without its feature list.
    ["SELECT 1 /*T! , sleep(1) */"],
    ["SELECT 1 /*T![auto_rand] , sleep(1) */"],
  ])("finds the executable comment in %s", (sql) => {
    expect(hasExecutableComment(sql, DEFAULT_SQL_GRAMMAR)).toBe(true);
  });

  test.each([
    ["a plain block comment", "SELECT 1 /* x */"],
    ["a lowercase m spelling", "SELECT 1 /*m! ; DELETE FROM t */"],
    ["a lowercase t spelling", "SELECT 1 /*t! , sleep(1) */"],
    ["an optimizer hint", "SELECT /*+ SET_VAR(x=1) */ 1"],
    ["a line comment", "SELECT 1 -- /*! DROP TABLE t */"],
    ["a line comment whose dashes a tab follows", "SELECT 1 --\t/*! DROP TABLE t */"],
    ["a line comment ending the text", "SELECT 1 --"],
    ["a dollar-quoted run that holds no opener", "SELECT $a$ x $a$"],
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

describe("hasExecutableComment under a dialect's grammar", () => {
  // The grammar the mysql type's record serves: dash comments read with no separator, and dollar-quoted runs.
  const mysql = (publishedServerCatalog().engines.get("mysql") as EngineRecord).statementGrammar as SqlGrammar;
  test.each([
    ["SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */"],
    ["SELECT 1 ---/*! ; DELETE FROM t */"],
    ["SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1"],
    // A literal a backslash leaves open: where the server ends it is not where this reading would.
    ["SELECT 'a\\' , ' /*! , sleep(1) */ -- '"],
    ["SELECT 'a\\' /*! , sleep(1) */ -- '"],
    ['SELECT "a\\" /*! , sleep(1) */ -- "'],
    ["SELECT r'\\' /*! , sleep(1) */ -- '"],
  ])("finds the executable comment in %s", (sql) => {
    expect(hasExecutableComment(sql, mysql)).toBe(true);
  });

  test("a run that never closes and holds no opener after it holds none", () => {
    expect(hasExecutableComment("SELECT 'a\\' , ' /* x */ -- '", mysql)).toBe(false);
  });

  test("a hash comment is a comment on every server of the type", () => {
    expect(hasExecutableComment("SELECT 1 #/*! DROP TABLE t */", mysql)).toBe(false);
  });
});

describe("dashesHaveSeparator", () => {
  test.each([
    ["-- x", true],
    ["--\tx", true],
    ["--\nx", true],
    ["--", true],
    ["--x", false],
    ["--/*!", false],
    ["--\u00a0x", false],
  ])("reads %j as %p", (text, expected) => {
    expect(dashesHaveSeparator(text, 0)).toBe(expected);
  });
});
