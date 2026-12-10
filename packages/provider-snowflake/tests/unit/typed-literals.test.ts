/**
 * Snowflake's typed literal for the SQL INSERT export (`snowflakeLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (snowflakeLiteral in src/lib/db/providers/sql/snowflake/typed-literals.ts at fd6431523) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/snowflake.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { snowflakeDeclareFromSample, snowflakeLiteral } from "../../src/sql-writing";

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
  const buffer = value as { type?: unknown; data?: unknown };
  if (typeof value === "object" && buffer.type === "Buffer" && Array.isArray(buffer.data)) {
    return binary(Uint8Array.from(buffer.data as number[]));
  }
  return escape(typeof value === "object" ? JSON.stringify(value) : String(value));
}

/** A cell's declared type, the cell, and what the legacy writer wrote: a literal, a skipped row's words, or null. */
type Case = readonly [declared: string | undefined, value: unknown, expected: string | { unwritable: string } | null];

const CASES: readonly Case[] = [
  ["array(double)", ["NaN", 1.5], "PARSE_JSON('[\"NaN\",1.5]')::array(double)"],
  ["array(integer)", "x", "PARSE_JSON('x')::array(integer)"],
  ["map(varchar, integer)", [], "PARSE_JSON('[]')::map(varchar, integer)"],
  ["MAP(VARCHAR, INTEGER)", { k: 1 }, "PARSE_JSON('{\"k\":1}')::MAP(VARCHAR, INTEGER)"],
  ["MAP(VARCHAR, INTEGER)", [1], "PARSE_JSON('[1]')::MAP(VARCHAR, INTEGER)"],
  ["Array(String)", "x", "PARSE_JSON('x')::Array(String)"],
  ["Array(Array(Int32))", ["x"], "PARSE_JSON('[\"x\"]')::Array(Array(Int32))"],
  ["Map(String, Array(Int32))", { a: "x" }, 'PARSE_JSON(\'{"a":"x"}\')::Map(String, Array(Int32))'],
  ["Array(Map(String, Int32))", ["x"], "PARSE_JSON('[\"x\"]')::Array(Map(String, Int32))"],
  ["Array(Tuple(Int32, Int32))", [[1, 2, 3]], "PARSE_JSON('[[1,2,3]]')::Array(Tuple(Int32, Int32))"],
  ["Array(Tuple(a Int32, b Int32))", [{ a: 1 }], "PARSE_JSON('[{\"a\":1}]')::Array(Tuple(a Int32, b Int32))"],
  ["Array(Tuple(Int32))", [{ a: 1 }], "PARSE_JSON('[{\"a\":1}]')::Array(Tuple(Int32))"],
  [
    "Map(String, Tuple(Int32, DateTime64(3, 'Europe/Istanbul')))",
    { k: [1, "2024-01-01 00:00:00.000"] },
    { unwritable: "a MAP whose declared type is not a type" },
  ],
  ["Array(Enum8('a,b' = 1))", ["a"], { unwritable: "a ARRAY whose declared type is not a type" }],
  [
    "Array(Float64)",
    ["NaN", "Infinity", "-Infinity", "1.5"],
    'PARSE_JSON(\'["NaN","Infinity","-Infinity","1.5"]\')::Array(Float64)',
  ],
  ["Array(String)", ["NaN"], "PARSE_JSON('[\"NaN\"]')::Array(String)"],
  ["Array(Float32)", ["constructor"], "PARSE_JSON('[\"constructor\"]')::Array(Float32)"],
  ["Array(Decimal(9, 2))", ["1.5", "x"], 'PARSE_JSON(\'["1.5","x"]\')::Array(Decimal(9, 2))'],
  ["Array(String)", ["1"], "PARSE_JSON('[\"1\"]')::Array(String)"],
  ["Variant", '{"a":1,"b":[1,2,"x"]}', 'PARSE_JSON(\'{"a":1,"b":[1,2,"x"]}\')'],
  ["Variant", { k: [1, null] }, "PARSE_JSON('{\"k\":[1,null]}')"],
  ["Map(String, Int32)", '{"k1":1}', "PARSE_JSON('{\"k1\":1}')::Map(String, Int32)"],
  ["Map(String, Int32)", "x", "PARSE_JSON('x')::Map(String, Int32)"],
  ["Date", "2026-10-07 12:34:56.789012", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["VARIANT", '{"a":1}', "PARSE_JSON('{\"a\":1}')"],
  ["OBJECT", { k: [1, null] }, "PARSE_JSON('{\"k\":[1,null]}')"],
  ["array", "[1,2]", "PARSE_JSON('[1,2]')"],
  ["MAP", '{"a":1}', "PARSE_JSON('{\"a\":1}')"],
  ["VECTOR(FLOAT, 2)", "[1,2]", "PARSE_JSON('[1,2]')::VECTOR(FLOAT, 2)"],
  ["ARRAY(NUMBER(38,0))", "[1,2]", "PARSE_JSON('[1,2]')::ARRAY(NUMBER(38,0))"],
  ["VARIANT", '"it\'s\\"', "PARSE_JSON('\"it''s\\\\\"')"],
  ["VECTOR", "[1.500000,2.000000,-3.000000]", "PARSE_JSON('[1.500000,2.000000,-3.000000]')::VECTOR(FLOAT, 3)"],
  ["VECTOR", "[1,-2]", "PARSE_JSON('[1,-2]')::VECTOR(INT, 2)"],
  ["vector", "[1, 2e3]", "PARSE_JSON('[1, 2e3]')::VECTOR(FLOAT, 2)"],
  ["VECTOR", "[1,NaN]", "PARSE_JSON('[1,NaN]')::VECTOR(FLOAT, 2)"],
  ["VECTOR", [4, 5, 6], "PARSE_JSON('[4,5,6]')::VECTOR(INT, 3)"],
  ["VECTOR", "[]", { unwritable: "a VECTOR whose value is not an array of numbers" }],
  ["VECTOR", '["a"]', { unwritable: "a VECTOR whose value is not an array of numbers" }],
  ["VECTOR", "[1,,2]", { unwritable: "a VECTOR whose value is not an array of numbers" }],
  ["VECTOR", "1,2", { unwritable: "a VECTOR whose value is not an array of numbers" }],
  ["ARRAY(INT)'; DROP TABLE t; --", "[1]", { unwritable: "a ARRAY whose declared type is not a type" }],
  ["DATE", "0001-01-01", "TO_DATE('0001-01-01', 'YYYY-MM-DD')"],
  ["TIME(0)", "13:45:30", "TO_TIME('13:45:30', 'HH24:MI:SS')"],
  ["TIME(1)", "13:45:30.5", "TO_TIME('13:45:30.5', 'HH24:MI:SS.FF1')"],
  ["TIMESTAMP_NTZ(0)", "2026-10-12 01:02:03", "TO_TIMESTAMP_NTZ('2026-10-12 01:02:03', 'YYYY-MM-DD HH24:MI:SS')"],
  [
    "TIMESTAMP_LTZ(6)",
    "2026-10-12 01:02:03.123456+00:00",
    "TO_TIMESTAMP_LTZ('2026-10-12 01:02:03.123456+00:00', 'YYYY-MM-DD HH24:MI:SS.FF6TZH:TZM')",
  ],
  [
    "TIMESTAMP_TZ(0)",
    "2026-10-12 01:02:03-05:30",
    "TO_TIMESTAMP_TZ('2026-10-12 01:02:03-05:30', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
  ],
  ["DATE", "10000-01-01", "TO_DATE('10000-01-01', 'YYYY-MM-DD')"],
  [
    "TIMESTAMP_NTZ(1)",
    "252026-03-04 05:06:07.5",
    "TO_TIMESTAMP_NTZ('252026-03-04 05:06:07.5', 'YYYY-MM-DD HH24:MI:SS.FF1')",
  ],
  [
    "TIMESTAMP_LTZ(0)",
    "10000-01-01 01:02:03+00:00",
    "TO_TIMESTAMP_LTZ('10000-01-01 01:02:03+00:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
  ],
  [
    "TIMESTAMP_TZ(0)",
    "10000-01-01 01:02:03-07:00",
    "TO_TIMESTAMP_TZ('10000-01-01 01:02:03-07:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
  ],
  ["DATE", "0000-02-29", "TO_DATE('0000-02-29', 'YYYY-MM-DD')"],
  ["DATE", "-0002-06-01", "DATEADD(DAY, -146097, TO_DATE('0398-06-01', 'YYYY-MM-DD'))"],
  ["DATE", "-0400-02-29", "DATEADD(DAY, -146097, TO_DATE('0000-02-29', 'YYYY-MM-DD'))"],
  ["DATE", "-10000-12-31", "DATEADD(DAY, -3652425, TO_DATE('0000-12-31', 'YYYY-MM-DD'))"],
  [
    "TIMESTAMP_NTZ(9)",
    "-0002-06-01 12:34:56.876543211",
    "DATEADD(DAY, -146097, TO_TIMESTAMP_NTZ('0398-06-01 12:34:56.876543211', 'YYYY-MM-DD HH24:MI:SS.FF9'))",
  ],
  [
    "TIMESTAMP_TZ(0)",
    "-0401-03-01 23:59:59-07:00",
    "DATEADD(DAY, -292194, TO_TIMESTAMP_TZ('0399-03-01 23:59:59-07:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM'))",
  ],
  [
    "TIMESTAMP_LTZ(3)",
    "-0002-06-01 12:34:56.123+00:00",
    "DATEADD(DAY, -146097, TO_TIMESTAMP_TZ('0398-06-01 12:34:56.123+00:00', 'YYYY-MM-DD HH24:MI:SS.FF3TZH:TZM'))::TIMESTAMP_LTZ",
  ],
  ["DATE", "12/10/2026", { unwritable: "a DATE that is not in the form Studio reads" }],
  [
    "TIMESTAMP_NTZ(3)",
    new Date("1970-01-01T00:00:00.000Z"),
    { unwritable: "a TIMESTAMP_NTZ that is not in the form Studio reads" },
  ],
  ["TIMESTAMP_TZ(0)", "2026-10-12 01:02:03", { unwritable: "a TIMESTAMP_TZ that is not in the form Studio reads" }],
  ["DATE", "999-01-01", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "--0002-06-01", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DECFLOAT", "1.23e40", "'1.23e40'::DECFLOAT"],
  ["DECFLOAT", "-4.2e-5432", "'-4.2e-5432'::DECFLOAT"],
  ["DECFLOAT", "1e16384", "'1e16384'::DECFLOAT"],
  ["DECFLOAT", "0.1", "'0.1'::DECFLOAT"],
  ["DECFLOAT", "x", "'x'"],
  ["NUMBER(10,2)", "12.50", "12.50"],
  ["NUMBER(38,0)", "123456789012345678901234567890", "123456789012345678901234567890"],
  ["DECFLOAT", "-1.5e-300", "'-1.5e-300'::DECFLOAT"],
  ["NUMBER(10,2)", "x", "'x'"],
  ["date", "2026-10-12", "TO_DATE('2026-10-12', 'YYYY-MM-DD')"],
  ["date", "0001-01-01", "TO_DATE('0001-01-01', 'YYYY-MM-DD')"],
  ["timestamp_ntz", "2026-10-12 13:45:30", "TO_TIMESTAMP_NTZ('2026-10-12 13:45:30', 'YYYY-MM-DD HH24:MI:SS')"],
  ["time(6)", "13:45:30.5", "TO_TIME('13:45:30.5', 'HH24:MI:SS.FF1')"],
  ["date", "12/10/2026", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["timestamp_ntz", "x'; DROP TABLE t; --", { unwritable: "a TIMESTAMP_NTZ that is not in the form Studio reads" }],
  ["variant", '{"a":"it\'s"}', "PARSE_JSON('{\"a\":\"it''s\"}')"],
  ["variant", 1, "PARSE_JSON('1')"],
  ["DATE", new Date("2026-08-24T07:11:12.345Z"), { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", new Date("-000044-03-15T12:00:00.000Z"), { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "2026-08-24 10:11:12", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "2026-08-24 10:11:12.5", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "-0044-03-15 12:00:00", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "2026-08-24T07:11:12.345Z", { unwritable: "a DATE that is not in the form Studio reads" }],
  ["DATE", "not a date", { unwritable: "a DATE that is not in the form Studio reads" }],
];

describe("Snowflake's typed literal", () => {
  test("the SQL INSERT export writes Snowflake's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = snowflakeLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("snowflakeLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "snowflakeLiteral",
    });
    expect(record.functions?.snowflake?.snowflakeLiteral).toBe(snowflakeLiteral);
  });

  test("a VECTOR column is declared from its first value as the legacy writer did", () => {
    // The golden's ddlSample lines (SNOWFLAKE_DECLARE_FROM_SAMPLE in src/lib/db/providers/sql/snowflake/sql-writing.ts at
    // fd6431523): Studio hands the first value that is not null, undefined where no row holds one.
    for (const [declared, sample, expected] of [
      ["VECTOR", [1.5, 2], "VECTOR(FLOAT, 2)"],
      ["VECTOR", "[1,2,3]", "VECTOR(INT, 3)"],
      ["VECTOR", undefined, "ARRAY"],
      ["VECTOR", { bad: 1 }, "ARRAY"],
      [" vector ", "[1,-2]", "VECTOR(INT, 2)"],
      ["ARRAY", "[1,2]", null],
      ["NUMBER(38,0)", 7, null],
    ] as const) {
      const answer = snowflakeDeclareFromSample(declared, sample);
      expect([declared, sample, answer]).toEqual([declared, sample, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/declareFromSample", answer, [declared, sample])).toEqual({
        kind: "read",
        answer,
      });
    }
    expect(writing.export.declareFromSample).toBe("snowflakeDeclareFromSample");
    expect(record.functions?.snowflake?.snowflakeDeclareFromSample).toBe(snowflakeDeclareFromSample);
  });
});
