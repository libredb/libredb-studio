/**
 * DuckDB's typed literal for the SQL INSERT export (`duckdbLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (duckdbLiteral in src/lib/db/providers/sql/duckdb/typed-literals.ts at 1689df5c3) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/duckdb.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio, here the manifest's composite literal forms for a LIST, MAP or STRUCT.
 *
 * The declared types an export's CREATE TABLE carries here hold an array suffix (`INTEGER[3]`), a nested map
 * (`MAP(INTEGER, VARCHAR[])`) and a double-quoted field name inside `STRUCT("a" ...)`, which is why Studio writes a
 * declared type as the engine spelled it rather than re-spelling it.
 *
 * On 2026-09-19 DuckDB 1.5.5 handed `DECIMAL(20,4)` through `getRowObjectsJson()` as the exact text
 * "1234567890123456.7891".
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { duckdbLiteral } from "../../src/sql-writing";

const [engine] = manifestJson.engines;
const writing = engine.sqlWriting;
const escape = (sql as unknown as Record<string, (text: string) => string>)[writing.escapeLiteral];
const binary = (sql as unknown as Record<string, (bytes: Uint8Array) => string>)[writing.export.binaryLiteral];
const nonFinite: Record<string, string> = writing.export.nonFinite;

/** Studio's generic writer for a scalar, as the export writes one under this manifest's literals. */
function scalar(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "bigint" || typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isFinite(value)) return String(value);
    return nonFinite[Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity"];
  }
  if (value instanceof Date) return escape(value.toISOString());
  if (value instanceof Uint8Array) return binary(value);
  return escape(typeof value === "object" ? JSON.stringify(value) : String(value));
}

/** A cell's declared type, the cell, and what the legacy writer wrote: a literal, a skipped row's words, or null. */
type Case = readonly [declared: string | undefined, value: unknown, expected: string | { unwritable: string } | null];

const CASES: readonly Case[] = [
  ["interval", { days: 1, weeks: 2 }, { unwritable: "an INTERVAL that is not months, days and microseconds" }],
  ["interval", { days: "1" }, { unwritable: "an INTERVAL that is not months, days and microseconds" }],
  ["interval[]", [{ weeks: 1 }, 1.5], null],
  ["INTERVAL", { months: 0, days: 0, micros: 5 }, "INTERVAL '0 months 0 days 5 microseconds'"],
  ["INTERVAL", { months: 1, days: 2 }, { unwritable: "an INTERVAL that is not months, days and microseconds" }],
  [
    "INTERVAL",
    { months: 1.5, days: 0, micros: "0" },
    { unwritable: "an INTERVAL that is not months, days and microseconds" },
  ],
  [
    "INTERVAL",
    { months: 1, days: 0, micros: "1.5" },
    { unwritable: "an INTERVAL that is not months, days and microseconds" },
  ],
  [
    "INTERVAL",
    { months: 1, days: 0, micros: "x" },
    { unwritable: "an INTERVAL that is not months, days and microseconds" },
  ],
  ["STRUCT(a INTEGER)", { b: 1 }, null],
  ["STRUCT(INTEGER)", { a: 1 }, null],
  ["INTEGER[]", { a: 1 }, null],
  ["MAP(VARCHAR, INTEGER)", { k: 1 }, null],
  ["MAP(VARCHAR, INTEGER)", [1], null],
  ["Map(String, Array(Int32))", { a: "x" }, null],
  ["Map(String, Tuple(Int32, DateTime64(3, 'Europe/Istanbul')))", { k: [1, "2024-01-01 00:00:00.000"] }, null],
];

describe("DuckDB's typed literal", () => {
  test("the SQL INSERT export writes DuckDB's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = duckdbLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("duckdbLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "duckdbLiteral",
    });
    expect(record.functions?.duckdb?.duckdbLiteral).toBe(duckdbLiteral);
  });
});
