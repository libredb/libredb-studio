/**
 * SQL Server's bound edit for the inline edit (`mssqlBoundEdit`), the function its manifest names at `sqlWriting.inlineEdit.boundEdit`,
 * called as Studio's server calls it: handed the text an edit writes, its column's declared type or null, and a binder
 * that binds a value and answers its placeholder (@p1 here, the manifest's `placeholder`). Each case is an edit of the
 * legacy golden (the edit lines of tests/unit/db/sql-writing/golden/mssql.txt at the legacy writer's commit) and what
 * the legacy writer (MSSQL_BOUND_EDIT in src/lib/db/providers/sql/mssql-sql-writing.ts at 99045ca7a) bound for it: the SET right-hand side and the values bound, or null where it bound the text unchanged.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { mssqlBoundEdit } from "../../src/sql-writing";

const [engine] = manifestJson.engines;

/** A column's declared type, the edited text, the right-hand side the legacy writer wrote or null, and its binds. */
type Case = readonly [declared: string | null, text: string, expected: string | null, binds: readonly string[]];

const CASES: readonly Case[] = [
  ["DATE", "2026-10-04 12:34:56", null, []],
  ["DATE", "2026-10-04 12:34:56.5", null, []],
  ["DATE", "-0044-03-15 12:00:00", null, []],
  ["date", "2026-10-04 12:34:56", null, []],
  ["TIMESTAMP", "2026-10-04 12:34:56", null, []],
  ["TIMESTAMP(6)", "2026-10-04 12:34:56.123456", null, []],
  ["TIMESTAMP", "2026-10-04T09:34:56.123Z", null, []],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-10-04T09:34:56.123Z", null, []],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "2026-10-04T09:34:56.123Z", null, []],
  ["TIMESTAMP WITH TIME ZONE", "2026-02-30T00:00:00.000Z", null, []],
  ["VARCHAR2(30)", "2026-10-04 12:34:56", null, []],
  ["datetime", "2026-10-04 12:34:57.123", "@p1", ["2026-10-04T12:34:57.123"]],
  ["DATETIME", "2026-10-04 12:34:57", "@p1", ["2026-10-04T12:34:57"]],
  ["smalldatetime", "2026-10-04 12:34:00", "@p1", ["2026-10-04T12:34:00"]],
  ["Nullable(datetime)", "2026-10-04 12:34:57", null, []],
  ["datetime2", "2026-10-04 12:34:57.123", null, []],
  ["datetime", "2026-10-04 12:34:57.1234", null, []],
  ["datetime", "2026-10-04", null, []],
  ["timestamp with time zone", "2026-10-04 12:34:56+00", null, []],
  [null, "2026-10-04 12:34:56", null, []],
  ["text", "it's \\ x", null, []],
];

describe("SQL Server's bound edit", () => {
  test("an inline edit of a datetime or smalldatetime cell binds its ISO text with a T", () => {
    for (const [declared, text, expected, expectedBinds] of CASES) {
      const binds: string[] = [];
      const bind = (value: string): string => {
        binds.push(value);
        return `@p${binds.length}`;
      };
      const answer = mssqlBoundEdit(text, declared, bind);
      expect([declared, text, answer, binds]).toEqual([declared, text, expected, [...expectedBinds]]);
      expect(checkFunctionAnswer("/sqlWriting/inlineEdit/boundEdit", answer, [text, declared, bind])).toEqual({
        kind: "read",
        answer,
      });
    }
  });

  test("the manifest names it at the bound edit slot and the function table serves it under that name", () => {
    expect(engine.sqlWriting.inlineEdit.boundEdit).toBe("mssqlBoundEdit");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/inlineEdit/boundEdit",
      name: "mssqlBoundEdit",
    });
    expect(record.functions?.mssql?.mssqlBoundEdit).toBe(mssqlBoundEdit);
  });
});
