/**
 * InfluxDB 3's run_read_query texts: its line of describe "the texts" > "are the design's words", its row of describe
 * "the accepted forms each engine's refusal names" > "%s: %s" with the docblock sentence that measured it, and its four
 * rows of describe "the offset rule" > "answers %p on %s with the case that applies", split out of the shared test
 * tests/unit/mcp/read-query-limits.test.ts under the same describe paths and titles, each table row as a one-row or
 * four-row table so the printed titles are exact, with inputs, assertions and the `OWN_LIMIT` sentence kept. The rules
 * over every served engine stay in that file on its other rows. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceRefusalText, inSqlPaging, offsetRefusalText } from "@/lib/mcp/tools/read-query-limits";

const OWN_LIMIT =
  "This query has its own LIMIT or TOP, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: LIMIT n OFFSET m.";

describe("the texts", () => {
  test("are the design's words", () => {
    expect(inSqlPaging("influxdb3")).toBe("Page it in SQL: LIMIT n OFFSET m.");
  });
});

/**
 * InfluxDB 3 Core 3.12.0, measured on 2026-11-01 through the agent read-only path, runs a bare `VALUES` and `EXPLAIN`
 * (`VERBOSE` too), answers `TABLE` with a parser error, and runs `EXPLAIN ANALYZE`, which the fence refuses.
 */
describe("the accepted forms each engine's refusal names", () => {
  test.each([["influxdb3", "a SELECT (a WITH is fine), VALUES, or EXPLAIN without ANALYZE"]] as const)(
    "%s: %s",
    (type, statements) => {
      expect(fenceRefusalText("NON_READ_STATEMENT", type)).toBe(
        `The statement was refused before it reached the database (NON_READ_STATEMENT). On this engine run_read_query runs one read-only statement: ${statements}.`,
      );
    },
  );
});

describe("the offset rule", () => {
  test.each([
    ["SELECT room FROM home ORDER BY time LIMIT 2 OFFSET 1", "influxdb3", OWN_LIMIT],
    ["SELECT room FROM home", "influxdb3", "This query cannot be paged with offset. Page it in SQL: LIMIT n OFFSET m."],
    ["VALUES (1), (2), (3)", "influxdb3", "This statement's result cannot be paged. Call again without offset."],
    [
      "EXPLAIN SELECT count(*) FROM home",
      "influxdb3",
      "This statement's result cannot be paged. Call again without offset.",
    ],
  ] as const)("answers %p on %s with the case that applies", (sql, type, expected) => {
    expect(offsetRefusalText(sql, type)).toBe(expected);
  });
});
