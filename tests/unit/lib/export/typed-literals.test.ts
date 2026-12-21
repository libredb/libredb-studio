import { describe, test, expect } from "bun:test";
import { SqlWrittenOnServerError, sqlWritingOf } from "@/lib/db/sql-writing";
import { typedLiteral as typedLiteralOf } from "@/lib/export/typed-literals";
import { committedPackageEngine } from "../../../helpers/committed-package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { withSqlWritingFacts } from "../../../helpers/package-catalog";

// Each case reads the export row of a planted SQL package engine's served entry, or of a provider package's.

// The generic writer stands in for `result-export.ts`'s own, so every fallback is visible
// as `<...>` and cannot be mistaken for a typed literal.
const scalar = (value: unknown) => `<${typeof value === "string" ? value : JSON.stringify(value)}>`;

describe("typedLiteral: when nothing is typed", () => {
  test("reads a declared type that is not a string as no declaration", () => {
    // A planted engine stating array, map and row call forms: its writer is reached under a declared type, so the two
    // values that are not a string answer undefined because they are no declaration.
    const composite = plantedSqlEngine({
      edit: (engine) => {
        withSqlWritingFacts(engine).export.compositeLiterals = {
          array: { declared: "call", name: "Array", open: "[", close: "]" },
          map: { spelled: "interleaved", name: "Map", cell: "record", open: "map(", close: ")" },
          row: { spelled: "positional", name: "Tuple", open: "tuple(", close: ")" },
          numberType: { source: "^(U?Int\\d+|Float\\d+)$", flags: "" },
        };
      },
    }).engine;
    const exported = sqlWritingOf(composite)?.export;
    if (exported === undefined) throw new Error("the planted engine states no SQL writing");
    expect(typedLiteralOf([1], "Array(Int32)", exported, scalar)).toBe("[1]");
    expect(typedLiteralOf([1], { t: "Array(Int32)" }, exported, scalar)).toBeUndefined();
    expect(typedLiteralOf([1], 42, exported, scalar)).toBeUndefined();
  });
});

/**
 * DuckDB's export row as the browser composes it from its provider package's catalog entry (@libredb/provider-duckdb):
 * its package names a typed literal of its own beside its composite literal forms, which only Studio's server calls,
 * so the browser's row refuses every cell rather than writing one, and the SQL forms of a DuckDB export are written by
 * Studio's server (tests/api/db/sql-writing.test.ts holds that path, libredb-studio-plugins/providers/duckdb/tests/unit holds the
 * package's writer).
 */
describe("typedLiteral: duckdb", () => {
  test("the browser's row refuses a cell, since Studio's server writes DuckDB's SQL export", () => {
    const exported = sqlWritingOf(committedPackageEngine("provider-duckdb", "duckdb").engine)?.export;
    if (exported === undefined) throw new Error("DuckDB's package states no SQL writing");
    for (const [value, declared] of [
      [["1"], "INTEGER[]"],
      [{ months: 0, days: 0, micros: 5 }, "INTERVAL"],
      ["x", "VARCHAR"],
    ] as const) {
      expect(() => typedLiteralOf(value, declared, exported, scalar)).toThrow(SqlWrittenOnServerError);
    }
  });
});
