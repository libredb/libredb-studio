/**
 * Where an Oracle statement's own text ends, under Oracle's grammar: the Oracle cases of Studio's reader tests
 * (tests/unit/sql/statement-end.test.ts at 06446c4c0), moved with the copy of the reader, beside the readings Oracle's
 * own literal forms ask of it.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SQL_GRAMMAR, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { readStatementEnd } from "../../src/statement-end";
import { ORACLE_TEST_GRAMMAR } from "../helpers/grammar";

/** `[statement, trailing]`: the split this reader exists to produce, both halves pinned. */
function split(sql: string, grammar?: SqlGrammar): [string, string] {
  const { end } = readStatementEnd(sql, grammar);
  return [sql.slice(0, end), sql.slice(end)];
}

describe("readStatementEnd under Oracle's grammar", () => {
  test("an Oracle identifier carrying a hash is the statement's own text, and the cut is allowed", () => {
    const sql = "SELECT * FROM EMP WHERE ID# = 1";
    expect(readStatementEnd(sql, ORACLE_TEST_GRAMMAR)).toEqual({ end: sql.length, rewritable: true });
  });

  test("the trivia Oracle does have is still split off", () => {
    expect(split("SELECT * FROM EMP -- daily", ORACLE_TEST_GRAMMAR)).toEqual(["SELECT * FROM EMP", " -- daily"]);
    expect(split("SELECT * FROM t FETCH NEXT 10 ROWS ONLY;", ORACLE_TEST_GRAMMAR)).toEqual([
      "SELECT * FROM t FETCH NEXT 10 ROWS ONLY",
      ";",
    ]);
    expect(split("SELECT 1 FROM dual /* note */ ;", ORACLE_TEST_GRAMMAR)).toEqual([
      "SELECT 1 FROM dual",
      " /* note */ ;",
    ]);
  });

  test.each([
    ["a q-quoted literal holding an apostrophe and a comment marker", "SELECT q'[it's a -- note )]' AS s FROM dual"],
    ["a q-quoted literal that ends the statement", "SELECT q'{it's}'"],
    ["a double-quoted name carrying a semicolon", 'SELECT "a;b" FROM t'],
  ])("keeps %s inside the statement and allows the cut", (_label, sql) => {
    expect(readStatementEnd(sql, ORACLE_TEST_GRAMMAR)).toEqual({ end: sql.length, rewritable: true });
  });

  test("a span that never closes refuses the cut at the terminator strip", () => {
    expect(readStatementEnd("SELECT 'open;  ", ORACLE_TEST_GRAMMAR)).toEqual({ end: 12, rewritable: false });
  });

  test("with no grammar named, a hash identifier is kept and the cut refused", () => {
    expect(readStatementEnd("SELECT * FROM EMP WHERE ID# = 1", DEFAULT_SQL_GRAMMAR).rewritable).toBe(false);
  });
});
