/**
 * What run_read_query tells a caller about a statement on a SQLite connection: the paging it names, the statements its
 * refusal names, and the offset rule's answers. SQLite 3.53.4, measured on 2026-10-27, runs a bare `VALUES` and
 * `EXPLAIN` and refuses `TABLE`, so its refusal names only what it runs. The rules over every engine are
 * tests/unit/mcp/read-query-limits.test.ts.
 */
import { describe, expect, test } from "bun:test";
import {
  fenceRefusalText,
  inSqlPaging,
  moreRowsThanPageableHint,
  offsetRefusalText,
} from "@/lib/mcp/tools/read-query-limits";

const OWN_LIMIT =
  "This query has its own LIMIT or TOP, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: LIMIT n OFFSET m.";

describe("run_read_query on SQLite", () => {
  test("names paging in SQL with LIMIT and OFFSET", () => {
    expect(inSqlPaging("sqlite")).toBe("Page it in SQL: LIMIT n OFFSET m.");
    expect(moreRowsThanPageableHint("sqlite")).toBe(
      "More rows exist than this result holds, and this query cannot be paged with offset. Page it in SQL: LIMIT n OFFSET m.",
    );
  });

  test("a refusal names the statements SQLite runs", () => {
    expect(fenceRefusalText("NON_READ_STATEMENT", "sqlite")).toBe(
      "The statement was refused before it reached the database (NON_READ_STATEMENT). On this engine run_read_query runs one read-only statement: a SELECT (a WITH is fine), VALUES, or EXPLAIN.",
    );
  });

  test("a SQLite refusal no longer offers TABLE", () => {
    expect(fenceRefusalText("NON_READ_STATEMENT", "sqlite")).not.toContain("TABLE");
  });

  test.each([
    ["SELECT id FROM numbers LIMIT 10", OWN_LIMIT],
    ["SELECT id FROM numbers", "This query cannot be paged with offset. Page it in SQL: LIMIT n OFFSET m."],
    ["VALUES (1), (2), (3)", "This statement's result cannot be paged. Call again without offset."],
  ] as const)("answers %p with the case that applies", (sql, expected) => {
    expect(offsetRefusalText(sql, "sqlite")).toBe(expected);
  });
});
