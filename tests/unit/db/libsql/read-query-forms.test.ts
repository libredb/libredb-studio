/**
 * What run_read_query tells a caller about a statement on a libSQL connection: the paging it names, the statements its
 * refusal names, and the offset rule's answers. libSQL (sqld 0.24.33), measured on 2026-11-01 with a read-only token,
 * runs a bare `VALUES` and `EXPLAIN` (`EXPLAIN QUERY PLAN` too) and answers `TABLE` and `EXPLAIN ANALYZE` with a syntax
 * error, as SQLite does. The rules over every engine are tests/unit/mcp/read-query-limits.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { fenceRefusalText, inSqlPaging, offsetRefusalText } from "@/lib/mcp/tools/read-query-limits";

const OWN_LIMIT =
  "This query has its own LIMIT or TOP, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: LIMIT n OFFSET m.";

describe("run_read_query on libSQL", () => {
  test("names paging in SQL with LIMIT and OFFSET", () => {
    expect(inSqlPaging("libsql")).toBe("Page it in SQL: LIMIT n OFFSET m.");
  });

  test("a refusal names the statements libSQL runs", () => {
    expect(fenceRefusalText("NON_READ_STATEMENT", "libsql")).toBe(
      "The statement was refused before it reached the database (NON_READ_STATEMENT). On this engine run_read_query runs one read-only statement: a SELECT (a WITH is fine), VALUES, or EXPLAIN.",
    );
  });

  test.each([
    ["SELECT id FROM numbers ORDER BY id LIMIT 2 OFFSET 1", OWN_LIMIT],
    ["SELECT id FROM numbers", "This query cannot be paged with offset. Page it in SQL: LIMIT n OFFSET m."],
    ["VALUES (1), (2), (3)", "This statement's result cannot be paged. Call again without offset."],
    [
      "EXPLAIN QUERY PLAN SELECT id FROM numbers",
      "This statement's result cannot be paged. Call again without offset.",
    ],
  ] as const)("answers %p with the case that applies", (sql, expected) => {
    expect(offsetRefusalText(sql, "libsql")).toBe(expected);
  });
});
