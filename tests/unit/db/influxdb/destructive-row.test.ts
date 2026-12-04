/**
 * InfluxDB's row of the destructive-command vocabulary: describe "the influxdb row", with its docblock, moved out of
 * the shared test tests/unit/db/destructive-commands.test.ts with its titles, inputs, assertions and comments kept, and
 * the file-local `rowAsks` it reads copied. The rules over every row stay in that file on its other rows and its
 * planted ones. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import { INFLUXQL_MAX_TEXT_BYTES, INFLUXQL_POLICY_SENTENCES, influxqlRefusal } from "@/lib/languages/influxql/policy";
import { readsSqlText } from "@/lib/sql/grammar";
import type { DatabaseType } from "@/lib/types";
import {
  consoleTextByteLimit,
  statementRefusal,
  typeStatementLanguageRow,
  vocabularySendsToModel,
} from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

/**
 * InfluxDB's row (SPEC 5.7, I17): the browser-safe InfluxQL policy decides, an allowed statement only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what the policy refuses,
 * past the dialect's own byte bound. `influxdb3` has no row: its text is SQL, and the SQL half of the gate reads it.
 */
describe("the influxdb row", () => {
  const READ = "SELECT mean(temp) FROM home WHERE time > now() - 1h GROUP BY time(5m)";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    expect(row?.read(READ)).toEqual([]);
    expect(rowAsks(READ, "influxdb")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis, because a statement carries tag values and filters", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("influxdb")).toBe(false);
  });

  test("refuses with the policy's verdict, by reference, and declares the 65,536-byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.refuse).toBe(influxqlRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.maxTextBytes).toBe(INFLUXQL_MAX_TEXT_BYTES);
    expect(consoleTextByteLimit("influxdb")).toBe(65_536);
  });

  test("refuses DROP DATABASE before the run with the policy's sentence", () => {
    const refusal = statementRefusal("DROP DATABASE x", "influxdb");
    expect(refusal).toBe(influxqlRefusal("DROP DATABASE x"));
    expect(refusal).toBe(INFLUXQL_POLICY_SENTENCES.notARead("DROP"));
  });

  test.each([
    ["a regex holding an escaped slash", "SELECT * FROM x WHERE a =~ /a\\/b/"],
    ["a string holding a backslash-escaped quote", "SELECT 'it\\'s' FROM x"],
  ])("sends %s with no operation and no prompt, where a SQL span reader would misread it", (_label, text) => {
    expect(statementRefusal(text, "influxdb")).toBeUndefined();
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.read(text)).toEqual([]);
    expect(rowAsks(text, "influxdb")).toBe(false);
  });

  test("refuses a text one byte past the bound before the policy reads it", () => {
    const over = `${READ} -- ${"x".repeat(INFLUXQL_MAX_TEXT_BYTES)}`.slice(0, INFLUXQL_MAX_TEXT_BYTES + 1);
    expect(new TextEncoder().encode(over).length).toBe(65_537);
    expect(statementRefusal(over, "influxdb")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
  });

  test("influxdb3 has no row: its text is SQL, so the SQL half of the gate reads it", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb3).toBeUndefined();
    expect(readsSqlText("influxdb3")).toBe(true);
    expect(statementRefusal("DROP TABLE home", "influxdb3")).toBeUndefined();
  });
});
