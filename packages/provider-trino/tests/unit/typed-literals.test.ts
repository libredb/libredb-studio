/**
 * Trino's typed literal for the SQL INSERT export (`trinoLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (trinoValue in src/lib/db/providers/sql/trino/typed-literals.ts at 543ead32f) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/trino.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio, here the manifest's composite literal forms for an array, map or row of the right kind.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { trinoLiteral } from "../../src/sql-writing";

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
  ["bigint", "x", "'x'"],
  ["json", { a: 1 }, "JSON '{\"a\":1}'"],
  ["double", "NaN", "DOUBLE 'NaN'"],
  ["double", -Infinity, "DOUBLE '-Infinity'"],
  ["real", "Infinity", "REAL 'Infinity'"],
  ["array(double)", ["NaN", 1.5], null],
  ["row(integer, timestamp(3) with time zone)", [1, "2024-01-01 00:00:00.000 UTC"], null],
  ["row(a integer, b varchar)", [1], { unwritable: "a row that does not have its declared fields" }],
  ["row(a integer)", {}, { unwritable: "a row that does not have its declared fields" }],
  ["array(integer)", "x", { unwritable: "an array that is not a list" }],
  ["map(varchar, integer)", [], { unwritable: "a map that is not an object" }],
  ["JSON", { a: 1 }, "JSON '{\"a\":1}'"],
  ["MAP(VARCHAR, INTEGER)", [1], { unwritable: "a map that is not an object" }],
  ["uuid", "x", "UUID 'x'"],
  ["Array(String)", "x", { unwritable: "an array that is not a list" }],
  ["Array(UInt8)", { type: "Buffer", data: [1] }, { unwritable: "an array that is not a list" }],
  ["Nullable(Array(LowCardinality(String)))", ["a"], null],
  ["Array(Array(Int32))", ["x"], null],
  ["Map(String, Array(Int32))", { a: "x" }, null],
  ["Array(Map(String, Int32))", ["x"], null],
  ["Array(Float64)", ["NaN", "Infinity", "-Infinity", "1.5"], null],
  ["Float64", "Infinity", null],
  ["Nullable(Float32)", "-Infinity", null],
  ["LowCardinality(Nullable(Float64))", "NaN", null],
  ["Array(Decimal(9, 2))", ["1.5", "x"], null],
  ["Map(String, Int32)", '{"k1":1}', { unwritable: "a map that is not an object" }],
  ["Map(String, Int32)", "x", { unwritable: "a map that is not an object" }],
  ["Float32", "NaN", null],
  ["Nullable(Float64)", "-Infinity", null],
  ["Date", "2026-10-07 12:34:56.789012", "DATE '2026-10-07 12:34:56.789012'"],
  ["Timestamp", "2026-10-07 12:34:56.789012", "TIMESTAMP '2026-10-07 12:34:56.789012'"],
  ["ARRAY(NUMBER(38,0))", "[1,2]", { unwritable: "an array that is not a list" }],
  ["DATE", "0001-01-01", "DATE '0001-01-01'"],
  ["TIME(0)", "13:45:30", "TIME '13:45:30'"],
  ["TIME(1)", "13:45:30.5", "TIME '13:45:30.5'"],
  ["DATE", "10000-01-01", "DATE '10000-01-01'"],
  ["DATE", "0000-02-29", "DATE '0000-02-29'"],
  ["DATE", "-0002-06-01", "DATE '-0002-06-01'"],
  ["DATE", "-0400-02-29", "DATE '-0400-02-29'"],
  ["DATE", "-10000-12-31", "DATE '-10000-12-31'"],
  ["DATE", "12/10/2026", "DATE '12/10/2026'"],
  ["DATE", "999-01-01", "DATE '999-01-01'"],
  ["DATE", "--0002-06-01", "DATE '--0002-06-01'"],
  ["date", "2026-10-12", "DATE '2026-10-12'"],
  ["date", "0001-01-01", "DATE '0001-01-01'"],
  ["timestamp", "2026-10-12 13:45:30.123456+00:00", "TIMESTAMP '2026-10-12 13:45:30.123456+00:00'"],
  ["time(6)", "13:45:30.5", "TIME '13:45:30.5'"],
  ["date", "12/10/2026", "DATE '12/10/2026'"],
  ["timestamp", "2026-10-12 13:45:30", "TIMESTAMP '2026-10-12 13:45:30'"],
  ["decimal(10,2)", "12345678.91", "DECIMAL '12345678.91'"],
  ["decimal(3,2)", "-0.50", "DECIMAL '-0.50'"],
  ["decimal(1,-10)", "10000000000", "DECIMAL '10000000000'"],
  ["bigint", "9007199254740993", "9007199254740993"],
  ["bigint", 42, "42"],
  ["double", 1.5, "1.5"],
  ["decimal(10,2)", "1e3", "DECIMAL '1e3'"],
  ["bigint", "12 345", "'12 345'"],
  ["double precision", "NaN", null],
  ["double precision", "Infinity", null],
  ["double precision", "-Infinity", null],
  ["REAL", "NaN", "REAL 'NaN'"],
  ["REAL", "Infinity", "REAL 'Infinity'"],
  ["REAL", "-Infinity", "REAL '-Infinity'"],
  ["float8", "NaN", null],
  ["float8", "Infinity", null],
  ["float8", "-Infinity", null],
  ["BINARY_DOUBLE", "NaN", null],
  ["BINARY_DOUBLE", "Infinity", null],
  ["BINARY_DOUBLE", "-Infinity", null],
  ["Nullable(Float64)", "NaN", null],
  ["Nullable(Float64)", "Infinity", null],
  ["DATE", new Date("2026-08-24T07:11:12.345Z"), "DATE '\"2026-08-24T07:11:12.345Z\"'"],
  ["TIMESTAMP(6)", new Date("2026-08-24T07:11:12.345Z"), "TIMESTAMP '\"2026-08-24T07:11:12.345Z\"'"],
  ["TIMESTAMP(6) WITH TIME ZONE", new Date("2026-08-24T07:11:12.345Z"), "TIMESTAMP '\"2026-08-24T07:11:12.345Z\"'"],
  ["DATE", new Date("-000044-03-15T12:00:00.000Z"), "DATE '\"-000044-03-15T12:00:00.000Z\"'"],
  ["TIMESTAMP(6)", new Date("-000044-03-15T12:00:00.000Z"), "TIMESTAMP '\"-000044-03-15T12:00:00.000Z\"'"],
  [
    "TIMESTAMP(6) WITH TIME ZONE",
    new Date("-000044-03-15T12:00:00.000Z"),
    "TIMESTAMP '\"-000044-03-15T12:00:00.000Z\"'",
  ],
  ["DATE", "2026-08-24 10:11:12", "DATE '2026-08-24 10:11:12'"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12", "TIMESTAMP '2026-08-24 10:11:12'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24 10:11:12", "TIMESTAMP '2026-08-24 10:11:12'"],
  ["DATE", "2026-08-24 10:11:12.5", "DATE '2026-08-24 10:11:12.5'"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12.5", "TIMESTAMP '2026-08-24 10:11:12.5'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24 10:11:12.5", "TIMESTAMP '2026-08-24 10:11:12.5'"],
  ["DATE", "-0044-03-15 12:00:00", "DATE '-0044-03-15 12:00:00'"],
  ["TIMESTAMP(6)", "-0044-03-15 12:00:00", "TIMESTAMP '-0044-03-15 12:00:00'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "-0044-03-15 12:00:00", "TIMESTAMP '-0044-03-15 12:00:00'"],
  ["DATE", "2026-08-24T07:11:12.345Z", "DATE '2026-08-24T07:11:12.345Z'"],
  ["TIMESTAMP(6)", "2026-08-24T07:11:12.345Z", "TIMESTAMP '2026-08-24T07:11:12.345Z'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24T07:11:12.345Z", "TIMESTAMP '2026-08-24T07:11:12.345Z'"],
  ["DATE", "not a date", "DATE 'not a date'"],
  ["TIMESTAMP(6)", "not a date", "TIMESTAMP 'not a date'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "not a date", "TIMESTAMP 'not a date'"],
];

describe("Trino's typed literal", () => {
  test("the SQL INSERT export writes Trino's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = trinoLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("trinoLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "trinoLiteral",
    });
    expect(record.functions?.trino?.trinoLiteral).toBe(trinoLiteral);
  });
});
