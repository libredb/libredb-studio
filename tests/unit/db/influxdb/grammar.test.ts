/**
 * InfluxDB 3's SQL grammar: describe "influxdb3", with its docblock, moved out of the shared test
 * tests/unit/sql/grammar.test.ts whole, with its titles, inputs, assertions and comments kept. The rules over every
 * engine's grammar stay in that file on its other engines' describes. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { resolveSqlGrammar } from "@/lib/sql/grammar";

/**
 * Apache DataFusion as InfluxDB 3.12.0 Core parses it, every fact probed through
 * `POST /api/v3/query_sql` with `{"db":"home","q":<text>,"format":"jsonl"}`, the body the provider
 * sends, and re-run 2026-10-04. Each statement below answered as quoted.
 */
describe("influxdb3", () => {
  const grammar = resolveSqlGrammar("influxdb3");

  test("`#` is code: the rest of the line is not hidden", () => {
    // `SELECT 1 AS x # c` is HTTP 400, `ParserError("Expected: end of statement, found: # at Line: 1,
    // Column: 15")`.
    expect(grammar.hash).toBe("code");
  });

  test("`[…]` is a subscript and an array literal, never a name quote", () => {
    // `SELECT [1,2][1] AS x` answers `{"x":1}`; `SELECT [[1,2],[3,4]][2][1] AS x` answers `{"x":3}`,
    // so the run nests; `SELECT ['a]b'][1] AS x` answers `{"x":"a]b"}`, so a literal inside it is a
    // literal; `SELECT [room] FROM home` answers an array column named `make_array(home.room)`, so
    // the brackets were read through to an expression.
    expect(grammar.bracket).toBe("subscript");
  });

  test("block comments nest", () => {
    // `SELECT 1 /* a /* b */ c */ AS x` answers `{"x":1}`: the inner `*/` did not close the run.
    expect(grammar.blockComment).toBe("nesting");
  });

  test("`q'…'` is not in the grammar", () => {
    // `SELECT q'[x]' AS x` is HTTP 400, `ParserError("Expected: end of statement, found: AS at Line: 1,
    // Column: 15")`.
    expect(grammar.alternateQuoting).toBe(false);
  });

  test("`//` is not a comment", () => {
    // `SELECT 1 AS x // c` is HTTP 400, `ParserError("Expected: end of statement, found: // at Line: 1,
    // Column: 15")`.
    expect(grammar.doubleSlashComment).toBe(false);
  });
});
