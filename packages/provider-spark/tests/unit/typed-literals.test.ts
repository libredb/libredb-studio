/**
 * Apache Spark's typed literal for the SQL INSERT export (`sparkLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (sparkLiteral in src/lib/db/providers/sql/spark/typed-literals.ts at fd6431523) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/spark.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { SPARK_FUNCTIONS } from "../../src/functions";

const [engine] = manifestJson.engines;
const { sparkLiteral } = SPARK_FUNCTIONS.spark;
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
  ["interval", { days: 1, weeks: 2 }, { unwritable: "a calendar interval (no Spark table column stores one)" }],
  ["interval", { days: "1" }, { unwritable: "a calendar interval (no Spark table column stores one)" }],
  ["interval", "1 day", { unwritable: "a calendar interval (no Spark table column stores one)" }],
  ["bigint", "x", { unwritable: "a bigint value that is not digit text" }],
  [
    "INTERVAL",
    { months: 0, days: 0, micros: 5 },
    { unwritable: "a calendar interval (no Spark table column stores one)" },
  ],
  ["INTERVAL", { months: 1, days: 2 }, { unwritable: "a calendar interval (no Spark table column stores one)" }],
  [
    "INTERVAL",
    { months: 1.5, days: 0, micros: "0" },
    { unwritable: "a calendar interval (no Spark table column stores one)" },
  ],
  [
    "INTERVAL",
    { months: 1, days: 0, micros: "1.5" },
    { unwritable: "a calendar interval (no Spark table column stores one)" },
  ],
  [
    "INTERVAL",
    { months: 1, days: 0, micros: "x" },
    { unwritable: "a calendar interval (no Spark table column stores one)" },
  ],
  [
    "map<int, int>",
    [1],
    { unwritable: "a map<int, int> value with a map whose keys are not strings (FROM_JSON reads none)" },
  ],
  ["Variant", '{"a":1,"b":[1,2,"x"]}', 'PARSE_JSON(\'{"a":1,"b":[1,2,"x"]}\')'],
  ["Variant", { k: [1, null] }, { unwritable: "a VARIANT value that is not JSON text" }],
  ["Interval", "1 day 2:03:00", { unwritable: "a calendar interval (no Spark table column stores one)" }],
  [
    "Date",
    "2026-10-07 12:34:56.789012",
    { unwritable: "a date value that is not in the form Studio reads from Spark" },
  ],
  [
    "Timestamp",
    "2026-10-07 12:34:56.789012",
    { unwritable: "a timestamp value that is not in the form Studio reads from Spark" },
  ],
  ["VARIANT", '{"a":1}', "PARSE_JSON('{\"a\":1}')"],
  ["VARIANT", '"it\'s\\"', "PARSE_JSON('\"it\\'s\\\\\"')"],
  ["DATE", "0001-01-01", "DATE '0001-01-01'"],
  ["TIME(0)", "13:45:30", "TIME '13:45:30'"],
  ["TIME(1)", "13:45:30.5", "TIME '13:45:30.5'"],
  ["DATE", "10000-01-01", "DATE '10000-01-01'"],
  ["DATE", "0000-02-29", "DATE '0000-02-29'"],
  ["DATE", "-0002-06-01", "DATE '-0002-06-01'"],
  ["DATE", "-0400-02-29", "DATE '-0400-02-29'"],
  ["DATE", "-10000-12-31", "DATE '-10000-12-31'"],
  ["DATE", "12/10/2026", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "999-01-01", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "--0002-06-01", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  [
    "GEOGRAPHY",
    "POINT(1 2)",
    { unwritable: "a geography value (Studio does not write one back to Spark in this version)" },
  ],
  ["date", "2026-10-12", "DATE '2026-10-12'"],
  ["date", "0001-01-01", "DATE '0001-01-01'"],
  ["timestamp", "2026-10-12 13:45:30.123456+00:00", "TIMESTAMP_LTZ '2026-10-12 13:45:30.123456+00:00'"],
  ["timestamp_ntz", "2026-10-12 13:45:30", "TIMESTAMP_NTZ '2026-10-12 13:45:30'"],
  ["time(6)", "13:45:30.5", "TIME '13:45:30.5'"],
  ["date", "12/10/2026", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  [
    "timestamp",
    "2026-10-12 13:45:30",
    { unwritable: "a timestamp value that is not in the form Studio reads from Spark" },
  ],
  [
    "timestamp_ntz",
    "x'; DROP TABLE t; --",
    { unwritable: "a timestamp_ntz value that is not in the form Studio reads from Spark" },
  ],
  ["decimal(10,2)", "12345678.91", "12345678.91"],
  ["decimal(3,2)", "-0.50", "-0.50"],
  ["decimal(1,-10)", "10000000000", "10000000000"],
  ["bigint", "9007199254740993", "9007199254740993"],
  ["decimal(10,2)", "1e3", { unwritable: "a decimal(10,2) value that is not digit text" }],
  ["bigint", "12 345", { unwritable: "a bigint value that is not digit text" }],
  ["interval", "x", { unwritable: "a calendar interval (no Spark table column stores one)" }],
  [
    "interval year to month",
    "x",
    { unwritable: "an interval year to month value that is not an ANSI interval literal" },
  ],
  [
    "geometry(4326)",
    "POINT (1 2)",
    { unwritable: "a geometry(4326) value (Studio does not write one back to Spark in this version)" },
  ],
  [
    "map<int,string>",
    { "1": "a" },
    { unwritable: "a map<int,string> value with a map whose keys are not strings (FROM_JSON reads none)" },
  ],
  ["interval year to month", "INTERVAL '3-7' YEAR TO MONTH", "INTERVAL '3-7' YEAR TO MONTH"],
  [
    "interval day to second",
    "INTERVAL '-1 02:03:04.567891' DAY TO SECOND",
    "INTERVAL '-1 02:03:04.567891' DAY TO SECOND",
  ],
  ["interval hour", "INTERVAL '26' HOUR", "INTERVAL '26' HOUR"],
  [
    "interval day",
    "INTERVAL '1' DAY; DROP",
    { unwritable: "an interval day value that is not an ANSI interval literal" },
  ],
  [
    "interval",
    "3 months 2 days 1 microseconds",
    { unwritable: "a calendar interval (no Spark table column stores one)" },
  ],
  ["variant", '{"a":"it\'s"}', 'PARSE_JSON(\'{"a":"it\\\'s"}\')'],
  ["array<int>", [1, null, 3], "FROM_JSON('[1,null,3]', 'array<int>', MAP('mode', 'FAILFAST'))"],
  [
    "map<string,string>",
    { k: "v\\" },
    "FROM_JSON('{\"k\":\"v\\\\\\\\\"}', 'map<string,string>', MAP('mode', 'FAILFAST'))",
  ],
  ["struct<`it's`:int>", { "it's": 1 }, "FROM_JSON('{\"it\\'s\":1}', 'struct<`it\\'s`:int>', MAP('mode', 'FAILFAST'))"],
  [
    "array<bigint>",
    [1, "9007199254740993"],
    "FROM_JSON('[1,\"9007199254740993\"]', 'array<bigint>', MAP('mode', 'FAILFAST'))",
  ],
  [
    "array<binary>",
    ["\\x0102"],
    { unwritable: "an array<binary> value with binary inside (FROM_JSON reads it only as base64)" },
  ],
  [
    "map<string,binary>",
    { k: "\\x01" },
    { unwritable: "a map<string,binary> value with binary inside (FROM_JSON reads it only as base64)" },
  ],
  [
    "struct<b:binary,n:int>",
    { b: "\\x01", n: 1 },
    { unwritable: "a struct<b:binary,n:int> value with binary inside (FROM_JSON reads it only as base64)" },
  ],
  [
    "array<variant>",
    ['{"a":1}'],
    { unwritable: "an array<variant> value with a VARIANT inside (FROM_JSON would store it as a string)" },
  ],
  [
    "ARRAY<ARRAY<STRUCT<v: VARIANT>>>",
    [[{ v: "1" }]],
    {
      unwritable:
        "an array<array<struct<v: variant>>> value with a VARIANT inside (FROM_JSON would store it as a string)",
    },
  ],
  [
    "struct<g:geometry(4326)>",
    { g: "SRID=4326;POINT (1 2)" },
    { unwritable: "a struct<g:geometry(4326)> value with a geospatial value inside (FROM_JSON reads none)" },
  ],
  [
    "array<geography(4326)>",
    ["SRID=4326;POINT (1 2)"],
    { unwritable: "an array<geography(4326)> value with a geospatial value inside (FROM_JSON reads none)" },
  ],
  [
    "struct<variant:int,binary:string>",
    { variant: 1, binary: "x" },
    "FROM_JSON('{\"variant\":1,\"binary\":\"x\"}', 'struct<variant:int,binary:string>', MAP('mode', 'FAILFAST'))",
  ],
  [
    "struct<`a:binary`:int>",
    { "a:binary": 1 },
    "FROM_JSON('{\"a:binary\":1}', 'struct<`a:binary`:int>', MAP('mode', 'FAILFAST'))",
  ],
  [
    "struct<m:map<array<int>,int>>",
    { m: [[[1], 2]] },
    {
      unwritable: "a struct<m:map<array<int>,int>> value with a map whose keys are not strings (FROM_JSON reads none)",
    },
  ],
  [
    "map<string collate UTF8_LCASE,int>",
    { k: 1 },
    "FROM_JSON('{\"k\":1}', 'map<string collate UTF8_LCASE,int>', MAP('mode', 'FAILFAST'))",
  ],
  [
    "struct<map:map<string,int>>",
    { map: { k: 1 } },
    "FROM_JSON('{\"map\":{\"k\":1}}', 'struct<map:map<string,int>>', MAP('mode', 'FAILFAST'))",
  ],
  [
    "struct<a:char(5)>",
    { a: "x" },
    { unwritable: "a struct<a:char(5)> value with a CHAR or VARCHAR inside (a FROM_JSON schema takes neither)" },
  ],
  [
    "array<varchar(5)>",
    ["x"],
    { unwritable: "an array<varchar(5)> value with a CHAR or VARCHAR inside (a FROM_JSON schema takes neither)" },
  ],
  [
    "map<array<int>,string>",
    [[[1], "v"]],
    { unwritable: "a map<array<int>,string> value with a map whose keys are not strings (FROM_JSON reads none)" },
  ],
  [
    "geometry(4326)",
    "SRID=4326;POINT (1 2)",
    { unwritable: "a geometry(4326) value (Studio does not write one back to Spark in this version)" },
  ],
  [
    "geography(4326)",
    "SRID=4326;POINT (1 2)",
    { unwritable: "a geography(4326) value (Studio does not write one back to Spark in this version)" },
  ],
  ["variant", 1, { unwritable: "a VARIANT value that is not JSON text" }],
  [
    "DATE",
    new Date("2026-08-24T07:11:12.345Z"),
    { unwritable: "a date value that is not in the form Studio reads from Spark" },
  ],
  [
    "DATE",
    new Date("-000044-03-15T12:00:00.000Z"),
    { unwritable: "a date value that is not in the form Studio reads from Spark" },
  ],
  ["DATE", "2026-08-24 10:11:12", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "2026-08-24 10:11:12.5", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "-0044-03-15 12:00:00", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "2026-08-24T07:11:12.345Z", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
  ["DATE", "not a date", { unwritable: "a date value that is not in the form Studio reads from Spark" }],
];

describe("Apache Spark's typed literal", () => {
  test("the SQL INSERT export writes Apache Spark's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = sparkLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("sparkLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "sparkLiteral",
    });
    expect(record.functions?.spark?.sparkLiteral).toBe(sparkLiteral);
  });
});
