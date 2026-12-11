/**
 * The executable comment reading looks at each character of the text a bounded number of times, so its cost grows
 * with the text and no faster. It runs on the server for the agent guard, the MCP fence and the confirmation verdict.
 *
 * The span reader is wrapped to count the characters each call reads, so the bound is checked by count rather than
 * by time. Its own module mock is process-wide, which is why this is a file of its own.
 */

import { describe, expect, mock, test } from "bun:test";
import * as sdkSql from "@libredb/provider-sdk/sql";
import type { SqlSpan, SqlSpanGrammar } from "@/lib/sql/spans";

let charactersRead = 0;
const realReadSqlSpan = sdkSql.readSqlSpan;

mock.module("@/lib/sql/spans", () => ({
  ...sdkSql,
  readSqlSpan(sql: string, index: number, grammar?: SqlSpanGrammar): SqlSpan | null {
    const span = realReadSqlSpan(sql, index, grammar);
    charactersRead += (span?.end ?? index + 1) - index;
    return span;
  },
}));

const { hasExecutableComment } = await import("@/lib/sql/executable-comment");

/** Characters the reading reads for `sql`, and its answer. */
function cost(sql: string): { read: number; found: boolean } {
  charactersRead = 0;
  const found = hasExecutableComment(sql, sdkSql.DEFAULT_SQL_GRAMMAR);
  return { read: charactersRead, found };
}

/** A line of dashes with no separator after them and no line feed: `--x--x--x…`. */
function dashLine(count: number): string {
  return `SELECT 1 ${"--x".repeat(count)}`;
}

/** Tagged dollar runs that all open first and all close at the end: `$t0$ $t1$ … x … $t1$ $t0$`. */
function nestedDollarRuns(count: number): string {
  const tags = Array.from({ length: count }, (_, index) => `$t${index}$`);
  return `SELECT ${tags.join(" ")} x ${tags.reverse().join(" ")}`;
}

describe("hasExecutableComment's cost", () => {
  test.each([
    ["a line of dashes with no separator", dashLine],
    ["tagged dollar runs that close at the end", nestedDollarRuns],
  ])("reads %s a bounded number of times per character, at N and 4N", (_label, build) => {
    for (const count of [5_000, 20_000]) {
      const sql = build(count);
      const { read, found } = cost(sql);
      expect(found).toBe(false);
      expect({ length: sql.length, read: read <= 4 * sql.length }).toEqual({ length: sql.length, read: true });
    }
  });

  test("still finds an opener at the end of either text", () => {
    expect(cost(`${dashLine(1_000)}/*! x */`).found).toBe(true);
    expect(cost(`${nestedDollarRuns(1_000)} /*! x */`).found).toBe(true);
  });
});
