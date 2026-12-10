/**
 * Firebird's bound edit for the inline edit (`firebirdBoundEdit`), the function its manifest names at
 * `sqlWriting.inlineEdit.boundEdit`, called as Studio's server calls it: handed the text an edit writes, its column's
 * declared type or null, and a binder that binds a value and answers its placeholder (`?`, the manifest's
 * `placeholder`).
 *
 * node-firebird stores a value bound to a TIMESTAMP WITH TIME ZONE parameter as the wall time of the machine the driver
 * runs on labelled UTC (the issue's defect 2), so an edit of such a column, and of a TIME WITH TIME ZONE one, is written
 * as a CAST of the text's literal, which the server reads the zone from, and binds nothing; every other edit binds its
 * text unchanged.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { firebirdBoundEdit } from "../../src/sql-writing";

const [engine] = manifestJson.engines;

/** A binder that records each value it is handed and answers `?`, as Studio's binder does for this engine. */
function binder(): { readonly bind: (value: string) => string; readonly bound: string[] } {
  const bound: string[] = [];
  return { bind: (value) => (bound.push(value), "?"), bound };
}

describe("firebirdBoundEdit", () => {
  test("an edit of a TIMESTAMP WITH TIME ZONE cell is written as a CAST of its literal and binds nothing", () => {
    for (const [declared, text, expected] of [
      [
        "TIMESTAMP WITH TIME ZONE",
        "2026-12-05 13:14:15.123 Europe/Istanbul",
        "CAST('2026-12-05 13:14:15.123 Europe/Istanbul' AS TIMESTAMP WITH TIME ZONE)",
      ],
      // The type is matched in any case and spacing and written in Firebird's own spelling.
      [
        "timestamp  with time zone",
        "2026-12-05 10:14:15 UTC",
        "CAST('2026-12-05 10:14:15 UTC' AS TIMESTAMP WITH TIME ZONE)",
      ],
      ["TIME WITH TIME ZONE", "13:14:15 +03:00", "CAST('13:14:15 +03:00' AS TIME WITH TIME ZONE)"],
      // A quote in the text is doubled, so the text stays one literal.
      ["TIMESTAMP WITH TIME ZONE", "x' || 'y", "CAST('x'' || ''y' AS TIMESTAMP WITH TIME ZONE)"],
    ] as const) {
      const { bind, bound } = binder();
      const answer = firebirdBoundEdit(text, declared, bind);
      expect(answer).toBe(expected);
      expect(bound).toEqual([]);
      expect(checkFunctionAnswer("/sqlWriting/inlineEdit/boundEdit", answer, [text, declared, bind])).toEqual({
        kind: "read",
        answer,
      });
    }
  });

  test("an edit of any other column binds its text unchanged", () => {
    for (const declared of ["TIMESTAMP", "TIME", "DATE", "VARCHAR", "NUMERIC", null]) {
      const { bind, bound } = binder();
      expect(firebirdBoundEdit("2026-12-05 13:14:15", declared, bind)).toBeNull();
      expect(bound).toEqual([]);
    }
  });

  test("the manifest names it at the bound edit slot and the function table serves it under that name", () => {
    expect(engine.sqlWriting.inlineEdit.boundEdit).toBe("firebirdBoundEdit");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/inlineEdit/boundEdit",
      name: "firebirdBoundEdit",
    });
    expect(record.functions?.firebird?.firebirdBoundEdit).toBe(firebirdBoundEdit);
  });
});
