/**
 * Prometheus's row of the confirmation gate's named operations: its case moved out of the shared test
 * tests/unit/db/destructive-commands.test.ts, under its describe path "a code row's named operations (rowNamesAsked)",
 * the table whole so each printed title is the one it had, with its inputs, assertions and comment kept, and the
 * file-local `rowAsks` copied. The rule over every engine, that a row naming no operation asks about nothing whatever the
 * text, stays in that file on the stand-in row ("names nothing on a row that names no operation, whatever the text")
 * and on Neo4j's row. Prometheus's switch ports or removes tests/unit/db/prometheus/ and names each title here in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import type { DatabaseType } from "@/lib/types";
import { typeStatementLanguageRow } from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

describe("a code row's named operations (rowNamesAsked)", () => {
  test.each<[string, string]>([
    ["a metric named like a SQL write", "update"],
    ["the same name uppercased", "DELETE"],
    ["a selector with a matcher", 'drop{job="x"}'],
    ["a range function", "rate(http_requests_total[5m])"],
    ["a selector behind a comment", "# nightly\nalter"],
    ["SQL, which the server refuses to parse", "DROP TABLE users"],
    ["an expression that never closes", "sum(("],
    ["nothing at all", ""],
  ])("names nothing for %s, because PromQL text can only be evaluated", (_label, query) => {
    // Not "unreadable, so ask": whatever the text, the one request it becomes is an
    // evaluation on the query endpoint, which cannot write (#1085, section 2). Text the
    // server cannot parse is refused there, with nothing changed.
    expect(rowAsks(query, "prometheus")).toBe(false);
  });
});
