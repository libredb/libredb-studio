/**
 * ClickHouse's read query forms, as run_read_query's refusals name them: ClickHouse's cases moved out of the shared test
 * tests/unit/mcp/read-query-limits.test.ts, each with its title, describe path, inputs and assertions kept (each
 * formatted row as a `test.each` of ClickHouse's rows, so the printed titles are the same), and the constant they read
 * copied. The rules over every engine run_read_query serves stay in that file. ClickHouse's switch removes
 * tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceRefusalText, offsetRefusalText } from "@/lib/mcp/tools/read-query-limits";

const OWN_LIMIT =
  "This query has its own LIMIT or TOP, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: LIMIT n OFFSET m.";

/**
 * The statements ClickHouse takes, among those the fence admits: ClickHouse 26.7.1.1315, measured on 2026-11-01,
 * answers a bare `VALUES` and `TABLE` with a syntax error (code 62) and runs `EXPLAIN`.
 */
describe("the accepted forms each engine's refusal names", () => {
  test.each([["clickhouse", "a SELECT (a WITH is fine), or EXPLAIN without ANALYZE"]] as const)(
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
    ["SELECT id FROM numbers LIMIT 5", "clickhouse", OWN_LIMIT],
    [
      "SELECT id FROM numbers SETTINGS max_threads = 1",
      "clickhouse",
      "This query cannot be paged with offset. Page it in SQL: LIMIT n OFFSET m.",
    ],
  ] as const)("answers %p on %s with the case that applies", (sql, type, expected) => {
    expect(offsetRefusalText(sql, type)).toBe(expected);
  });
});
