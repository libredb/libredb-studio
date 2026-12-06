/**
 * Oracle's bound edit for the inline edit (`oracleBoundEdit`), the function its manifest names at `sqlWriting.inlineEdit.boundEdit`,
 * called as Studio's server calls it: handed the text an edit writes, its column's declared type or null, and a binder
 * that binds a value and answers its placeholder (:1 here, the manifest's `placeholder`). Each case is an edit of the
 * legacy golden (the edit lines of tests/unit/db/sql-writing/golden/oracle.txt at the legacy writer's commit) and what
 * the legacy writer (ORACLE_BOUND_EDIT in src/lib/db/providers/sql/oracle-sql-writing.ts at 06446c4c0) bound for it: the SET right-hand side and the values bound, or null where it bound the text unchanged.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { oracleBoundEdit } from "../../src/sql-writing";

const [engine] = manifestJson.engines;

/** A column's declared type, the edited text, the right-hand side the legacy writer wrote or null, and its binds. */
type Case = readonly [declared: string | null, text: string, expected: string | null, binds: readonly string[]];

const CASES: readonly Case[] = [
  ["DATE", "2026-10-04 12:34:56", "TO_DATE(:1, 'YYYY-MM-DD HH24:MI:SS')", ["2026-10-04 12:34:56"]],
  ["DATE", "2026-10-04 12:34:56.5", null, []],
  ["DATE", "-0044-03-15 12:00:00", "TO_DATE(:1, 'SYYYY-MM-DD HH24:MI:SS')", ["-0044-03-15 12:00:00"]],
  ["date", "2026-10-04 12:34:56", "TO_DATE(:1, 'YYYY-MM-DD HH24:MI:SS')", ["2026-10-04 12:34:56"]],
  ["TIMESTAMP", "2026-10-04 12:34:56", "TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS')", ["2026-10-04 12:34:56"]],
  [
    "TIMESTAMP(6)",
    "2026-10-04 12:34:56.123456",
    "TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS.FF')",
    ["2026-10-04 12:34:56.123456"],
  ],
  ["TIMESTAMP", "2026-10-04T09:34:56.123Z", null, []],
  [
    "TIMESTAMP(6) WITH TIME ZONE",
    "2026-10-04T09:34:56.123Z",
    "FROM_TZ(TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
    ["2026-10-04 09:34:56.123"],
  ],
  [
    "TIMESTAMP WITH LOCAL TIME ZONE",
    "2026-10-04T09:34:56.123Z",
    "FROM_TZ(TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
    ["2026-10-04 09:34:56.123"],
  ],
  ["TIMESTAMP WITH TIME ZONE", "2026-02-30T00:00:00.000Z", null, []],
  ["VARCHAR2(30)", "2026-10-04 12:34:56", null, []],
  ["datetime", "2026-10-04 12:34:57.123", null, []],
  ["DATETIME", "2026-10-04 12:34:57", null, []],
  ["smalldatetime", "2026-10-04 12:34:00", null, []],
  ["Nullable(datetime)", "2026-10-04 12:34:57", null, []],
  ["datetime2", "2026-10-04 12:34:57.123", null, []],
  ["datetime", "2026-10-04 12:34:57.1234", null, []],
  ["datetime", "2026-10-04", null, []],
  ["timestamp with time zone", "2026-10-04 12:34:56+00", null, []],
  [null, "2026-10-04 12:34:56", null, []],
  ["text", "it's \\ x", null, []],
];

describe("Oracle's bound edit", () => {
  test("an inline edit of a DATE, TIMESTAMP or zoned TIMESTAMP cell binds through TO_DATE, TO_TIMESTAMP or FROM_TZ", () => {
    for (const [declared, text, expected, expectedBinds] of CASES) {
      const binds: string[] = [];
      const bind = (value: string): string => {
        binds.push(value);
        return `:${binds.length}`;
      };
      const answer = oracleBoundEdit(text, declared, bind);
      expect([declared, text, answer, binds]).toEqual([declared, text, expected, [...expectedBinds]]);
      expect(checkFunctionAnswer("/sqlWriting/inlineEdit/boundEdit", answer, [text, declared, bind])).toEqual({
        kind: "read",
        answer,
      });
    }
  });

  test("the manifest names it at the bound edit slot and the function table serves it under that name", () => {
    expect(engine.sqlWriting.inlineEdit.boundEdit).toBe("oracleBoundEdit");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/inlineEdit/boundEdit",
      name: "oracleBoundEdit",
    });
    expect(record.functions?.oracle?.oracleBoundEdit).toBe(oracleBoundEdit);
  });
});
