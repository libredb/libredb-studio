/**
 * Apache Cassandra's typed literal for the SQL INSERT export (`cassandraLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (cassandraLiteral in src/lib/db/providers/sql/cassandra/typed-literals.ts at a3e79b594) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/cassandra.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 *
 * A declared CQL type such as `map<text, int>` reaches an export's CREATE TABLE as the engine spelled it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { cassandraCreateTableKeyClause, cassandraFrozenDeclaration, cassandraLiteral } from "../../src/sql-writing";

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
  ["integer[]", [1], "'[1]'"],
  ["interval", { days: 1, weeks: 2 }, '{"days": 1, "weeks": 2}'],
  ["interval", { days: "1" }, "{\"days\": '1'}"],
  ["point", { x: 1, y: "2" }, '{"x": 1, "y": \'2\'}'],
  ["circle", { x: 1, y: 2 }, '{"x": 1, "y": 2}'],
  ["box", { x: 1, y: 2 }, '{"x": 1, "y": 2}'],
  ["interval", "1 day", "'1 day'"],
  ["interval[]", [{ weeks: 1 }, 1.5], "'[{\"weeks\":1},1.5]'"],
  ["jsonb[]", ["hello", 1, null], "'[\"hello\",1,null]'"],
  ["  INTEGER[] ", [1], "'[1]'"],
  ["bigint", "x", "'x'"],
  ["varbinary", "not base64!", "'not base64!'"],
  ["boolean", true, "true"],
  ["json", { a: 1 }, '{"a": 1}'],
  ["double", "NaN", "NaN"],
  ["double", -Infinity, "-Infinity"],
  ["real", "Infinity", "'Infinity'"],
  ["array(double)", ["NaN", 1.5], "'[\"NaN\",1.5]'"],
  ["varchar", "NaN", "'NaN'"],
  [
    "row(integer, timestamp(3) with time zone)",
    [1, "2024-01-01 00:00:00.000 UTC"],
    "'[1,\"2024-01-01 00:00:00.000 UTC\"]'",
  ],
  ["row(double precision)", [1.5], "'[1.5]'"],
  ["row(integer, varchar)", [1, "x"], "'[1,\"x\"]'"],
  ['row("a b" integer, c varchar)', [1, "x"], "'[1,\"x\"]'"],
  ["row(a integer, b varchar)", [1], "'[1]'"],
  ["row(a integer)", {}, "{}"],
  ["array(integer)", "x", "'x'"],
  ["map(varchar, integer)", [], "'[]'"],
  ["INTEGER[]", "1", "'1'"],
  ["BLOB", { type: "Buffer", data: [1] }, "0x01"],
  ["JSON", { a: 1 }, '{"a": 1}'],
  ["DECIMAL(9,2)[]", ["1", 2.5, "x"], '\'["1",2.5,"x"]\''],
  ["INTERVAL", { months: 0, days: 0, micros: 5 }, '{"months": 0, "days": 0, "micros": 5}'],
  ["INTERVAL", { months: 1, days: 2 }, '{"months": 1, "days": 2}'],
  ["INTERVAL", { months: 1.5, days: 0, micros: "0" }, '{"months": 1.5, "days": 0, "micros": \'0\'}'],
  ["INTERVAL", { months: 1, days: 0, micros: "1.5" }, '{"months": 1, "days": 0, "micros": \'1.5\'}'],
  ["INTERVAL", { months: 1, days: 0, micros: "x" }, '{"months": 1, "days": 0, "micros": \'x\'}'],
  ["STRUCT(a INTEGER)", { a: 1 }, '{"a": 1}'],
  ['STRUCT("a""b" INTEGER)', { 'a"b': 1 }, '{"a""b": 1}'],
  ["STRUCT(a INTEGER)", { b: 1 }, '{"b": 1}'],
  ["STRUCT(INTEGER)", { a: 1 }, '{"a": 1}'],
  ["INTEGER[]", { a: 1 }, '{"a": 1}'],
  ["MAP(VARCHAR, INTEGER)", { k: 1 }, '{"k": 1}'],
  ["MAP(VARCHAR, INTEGER)", [1], "'[1]'"],
  ["list<int>", [1, null], "[1, null]"],
  ["frozen<vector<float, 2>>", [1.5, 2], "[1.5, 2]"],
  ["uuid", "x", "'x'"],
  ["duration", "1 day", "'1 day'"],
  ["text", "x", "'x'"],
  ["float", Infinity, "Infinity"],
  ["list<double>", ["-Infinity", 1.5], "[-Infinity, 1.5]"],
  ["text", "NaN", "'NaN'"],
  ["duration", "0s", "0s"],
  ["list<int>", "x", { unwritable: "a list that is not a list" }],
  ["map<int, int>", [1], { unwritable: "a map that is not an object" }],
  ["tuple<int>", {}, { unwritable: "a tuple that does not have its declared length" }],
  ["bit", false, "false"],
  ["bit", 1, "1"],
  ["datetime", "2026-10-04 12:34:56.123", "'2026-10-04 12:34:56.123'"],
  ["smalldatetime", "2026-10-04 12:35:00", "'2026-10-04 12:35:00'"],
  [" SmallDateTime ", "2026-10-04 12:35:00", "'2026-10-04 12:35:00'"],
  ["datetime2", "2026-10-04 12:34:56.123", "'2026-10-04 12:34:56.123'"],
  ["datetime", "2026-10-04T12:34:56.123Z", "'2026-10-04T12:34:56.123Z'"],
  ["datetime", "2026-10-04 12:34:56.1234567", "'2026-10-04 12:34:56.1234567'"],
  ["smalldatetime", "2026-10-04 12:34", "'2026-10-04 12:34'"],
  ["datetime", "x 2026-10-04 12:34:56", "'x 2026-10-04 12:34:56'"],
  ["datetime", new Date("1970-01-01T00:00:00.000Z"), "{}"],
  ["Array(String)", "x", "'x'"],
  ["Array(UInt8)", { type: "Buffer", data: [1] }, "0x01"],
  ["Nullable(Array(LowCardinality(String)))", ["a"], "'[\"a\"]'"],
  ["Array(Array(Int32))", ["x"], "'[\"x\"]'"],
  ["Map(String, Array(Int32))", { a: "x" }, "{\"a\": 'x'}"],
  ["Array(Map(String, Int32))", ["x"], "'[\"x\"]'"],
  ["Array(Tuple(Int32, Int32))", [[1, 2, 3]], "'[[1,2,3]]'"],
  ["Array(Tuple(a Int32, b Int32))", [{ a: 1 }], "'[{\"a\":1}]'"],
  ["Array(Tuple(Int32))", [{ a: 1 }], "'[{\"a\":1}]'"],
  [
    "Map(String, Tuple(Int32, DateTime64(3, 'Europe/Istanbul')))",
    { k: [1, "2024-01-01 00:00:00.000"] },
    '{"k": \'[1,"2024-01-01 00:00:00.000"]\'}',
  ],
  ["Array(Enum8('a,b' = 1))", ["a"], "'[\"a\"]'"],
  ["Array(Float64)", ["NaN", "Infinity", "-Infinity", "1.5"], '\'["NaN","Infinity","-Infinity","1.5"]\''],
  ["Array(String)", ["NaN"], "'[\"NaN\"]'"],
  ["Array(Float32)", ["constructor"], "'[\"constructor\"]'"],
  ["Float64", "Infinity", "'Infinity'"],
  ["Nullable(Float32)", "-Infinity", "'-Infinity'"],
  ["LowCardinality(Nullable(Float64))", "NaN", "'NaN'"],
  ["BFloat16", -Infinity, "NULL"],
  ["Float64", 1.5, "1.5"],
  ["String", "Infinity", "'Infinity'"],
  ["Float64", "inf", "'inf'"],
  ["Array(Decimal(9, 2))", ["1.5", "x"], '\'["1.5","x"]\''],
  ["Array(String)", ["1"], "'[\"1\"]'"],
  ["Binary", "616263", "'616263'"],
  ["Nullable(Binary)", "00FF10", "'00FF10'"],
  ["Binary", "", "''"],
  ["Binary", "abc", "'abc'"],
  ["Binary", "x'; DROP", "'x''; DROP'"],
  ["Binary", new Uint8Array([1, 2]), "0x0102"],
  ["Variant", '{"a":1,"b":[1,2,"x"]}', '\'{"a":1,"b":[1,2,"x"]}\''],
  ["Nullable(Variant)", '"it\'s"', "'\"it''s\"'"],
  ["Variant", { k: [1, null] }, "{\"k\": '[1,null]'}"],
  ["Bitmap", "<bitmap binary>", "'<bitmap binary>'"],
  ["Map(String, Int32)", '{"k1":1}', "'{\"k1\":1}'"],
  ["Tuple(Int32, String)", '(1,"a")', "'(1,\"a\")'"],
  ["Nullable(Array(Int32 NULL))", "[1,NULL]", "'[1,NULL]'"],
  ["Interval", "1 day 2:03:00", "'1 day 2:03:00'"],
  ["Map(String, Int32)", "x", "'x'"],
  ["Mystery\nSELECT 2 AS injected;\r\n--\f \u0000end", "x", "'x'"],
  ["Geeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "x", "'x'"],
  ["Geeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "x", "'x'"],
  ["Bitmap", "x", "'x'"],
  ["Int64", "-9223372036854775808", "'-9223372036854775808'"],
  ["Nullable(UInt64)", "18446744073709551615", "'18446744073709551615'"],
  ["Nullable(Decimal(10, 2))", "12345678.90", "'12345678.90'"],
  ["Float64", "1e+308", "'1e+308'"],
  ["Int32", 7, "7"],
  ["Int32", "seven", "'seven'"],
  ["Float32", "NaN", "'NaN'"],
  ["Nullable(Float64)", "-Infinity", "'-Infinity'"],
  ["Boolean", "1", "'1'"],
  ["Nullable(Boolean)", "0", "'0'"],
  ["Boolean", true, "true"],
  ["Boolean", "yes", "'yes'"],
  ["String", "2026-10-07 12:34:56.789012", "'2026-10-07 12:34:56.789012'"],
  ["Nullable(String)", "2026-10-07 12:34:56.789012", "'2026-10-07 12:34:56.789012'"],
  ["Date", "2026-10-07 12:34:56.789012", "'2026-10-07 12:34:56.789012'"],
  ["Timestamp", "2026-10-07 12:34:56.789012", "'2026-10-07 12:34:56.789012'"],
  ["Nullable(Timestamp_Tz)", "2026-10-07 12:34:56.789012", "'2026-10-07 12:34:56.789012'"],
  ["VARIANT", '{"a":1}', "'{\"a\":1}'"],
  ["OBJECT", { k: [1, null] }, "{\"k\": '[1,null]'}"],
  ["array", "[1,2]", "'[1,2]'"],
  ["MAP", '{"a":1}', "'{\"a\":1}'"],
  ["VECTOR(FLOAT, 2)", "[1,2]", "'[1,2]'"],
  ["ARRAY(NUMBER(38,0))", "[1,2]", "'[1,2]'"],
  ["VARIANT", '"it\'s\\"', "'\"it''s\\\"'"],
  ["VECTOR", "[1.500000,2.000000,-3.000000]", "'[1.500000,2.000000,-3.000000]'"],
  ["VECTOR", "[1,-2]", "'[1,-2]'"],
  ["vector", "[1, 2e3]", "'[1, 2e3]'"],
  ["VECTOR", "[1,NaN]", "'[1,NaN]'"],
  ["VECTOR", [4, 5, 6], "'[4,5,6]'"],
  ["VECTOR", "[]", "'[]'"],
  ["VECTOR", '["a"]', "'[\"a\"]'"],
  ["VECTOR", "[1,,2]", "'[1,,2]'"],
  ["VECTOR", "1,2", "'1,2'"],
  ["ARRAY(INT)'; DROP TABLE t; --", "[1]", "'[1]'"],
  ["DATE", "0001-01-01", "'0001-01-01'"],
  ["TIME(0)", "13:45:30", "'13:45:30'"],
  ["TIME(1)", "13:45:30.5", "'13:45:30.5'"],
  ["TIMESTAMP_NTZ(0)", "2026-10-12 01:02:03", "'2026-10-12 01:02:03'"],
  ["TIMESTAMP_LTZ(6)", "2026-10-12 01:02:03.123456+00:00", "'2026-10-12 01:02:03.123456+00:00'"],
  ["TIMESTAMP_TZ(0)", "2026-10-12 01:02:03-05:30", "'2026-10-12 01:02:03-05:30'"],
  ["DATE", "10000-01-01", "'10000-01-01'"],
  ["TIMESTAMP_NTZ(1)", "252026-03-04 05:06:07.5", "'252026-03-04 05:06:07.5'"],
  ["TIMESTAMP_LTZ(0)", "10000-01-01 01:02:03+00:00", "'10000-01-01 01:02:03+00:00'"],
  ["TIMESTAMP_TZ(0)", "10000-01-01 01:02:03-07:00", "'10000-01-01 01:02:03-07:00'"],
  ["DATE", "0000-02-29", "'0000-02-29'"],
  ["DATE", "-0002-06-01", "'-0002-06-01'"],
  ["DATE", "-0400-02-29", "'-0400-02-29'"],
  ["DATE", "-10000-12-31", "'-10000-12-31'"],
  ["TIMESTAMP_NTZ(9)", "-0002-06-01 12:34:56.876543211", "'-0002-06-01 12:34:56.876543211'"],
  ["TIMESTAMP_TZ(0)", "-0401-03-01 23:59:59-07:00", "'-0401-03-01 23:59:59-07:00'"],
  ["TIMESTAMP_LTZ(3)", "-0002-06-01 12:34:56.123+00:00", "'-0002-06-01 12:34:56.123+00:00'"],
  ["DATE", "12/10/2026", "'12/10/2026'"],
  ["TIMESTAMP_NTZ(3)", new Date("1970-01-01T00:00:00.000Z"), "{}"],
  ["TIMESTAMP_TZ(0)", "2026-10-12 01:02:03", "'2026-10-12 01:02:03'"],
  ["DATE", "999-01-01", "'999-01-01'"],
  ["DATE", "--0002-06-01", "'--0002-06-01'"],
  ["DECFLOAT", "1.23e40", "'1.23e40'"],
  ["DECFLOAT", "-4.2e-5432", "'-4.2e-5432'"],
  ["DECFLOAT", "1e16384", "'1e16384'"],
  ["DECFLOAT", "0.1", "'0.1'"],
  ["DECFLOAT", "x", "'x'"],
  ["NUMBER(10,2)", "12.50", "'12.50'"],
  ["NUMBER(38,0)", "123456789012345678901234567890", "'123456789012345678901234567890'"],
  ["DECFLOAT", "-1.5e-300", "'-1.5e-300'"],
  ["NUMBER(10,2)", "x", "'x'"],
  ["NUMBER(38,0)", 7, "7"],
  ["FLOAT", 1.5, "1.5"],
  ["VARCHAR(10)", "a", "'a'"],
  ["BOOLEAN", true, "true"],
  ["BINARY", new Uint8Array([1]), "0x01"],
  ["GEOGRAPHY", "POINT(1 2)", "'POINT(1 2)'"],
  ["date", "2026-10-12", "'2026-10-12'"],
  ["date", "0001-01-01", "'0001-01-01'"],
  ["timestamp", "2026-10-12 13:45:30.123456+00:00", "'2026-10-12 13:45:30.123456+00:00'"],
  ["timestamp_ntz", "2026-10-12 13:45:30", "'2026-10-12 13:45:30'"],
  ["time(6)", "13:45:30.5", "'13:45:30.5'"],
  ["date", "12/10/2026", "'12/10/2026'"],
  ["timestamp", "2026-10-12 13:45:30", "'2026-10-12 13:45:30'"],
  ["timestamp_ntz", "x'; DROP TABLE t; --", "'x''; DROP TABLE t; --'"],
  ["decimal(10,2)", "12345678.91", "'12345678.91'"],
  ["decimal(3,2)", "-0.50", "'-0.50'"],
  ["decimal(1,-10)", "10000000000", "'10000000000'"],
  ["bigint", "9007199254740993", "9007199254740993"],
  ["bigint", 42, "42"],
  ["double", 1.5, "1.5"],
  ["decimal(10,2)", "1e3", "'1e3'"],
  ["bigint", "12 345", "'12 345'"],
  ["interval", "x", "'x'"],
  ["interval year to month", "x", "'x'"],
  ["geometry(4326)", "POINT (1 2)", "'POINT (1 2)'"],
  ["map<int,string>", { "1": "a" }, "{1: 'a'}"],
  ["interval year to month", "INTERVAL '3-7' YEAR TO MONTH", "'INTERVAL ''3-7'' YEAR TO MONTH'"],
  [
    "interval day to second",
    "INTERVAL '-1 02:03:04.567891' DAY TO SECOND",
    "'INTERVAL ''-1 02:03:04.567891'' DAY TO SECOND'",
  ],
  ["interval hour", "INTERVAL '26' HOUR", "'INTERVAL ''26'' HOUR'"],
  ["interval day", "INTERVAL '1' DAY; DROP", "'INTERVAL ''1'' DAY; DROP'"],
  ["interval", "3 months 2 days 1 microseconds", "'3 months 2 days 1 microseconds'"],
  ["variant", '{"a":"it\'s"}', "'{\"a\":\"it''s\"}'"],
  ["array<int>", [1, null, 3], "'[1,null,3]'"],
  ["map<string,string>", { k: "v\\" }, "{'k': 'v\\'}"],
  ["struct<`it's`:int>", { "it's": 1 }, '{"it\'s": 1}'],
  ["array<bigint>", [1, "9007199254740993"], "'[1,\"9007199254740993\"]'"],
  ["array<binary>", ["\\x0102"], "'[\"\\\\x0102\"]'"],
  ["map<string,binary>", { k: "\\x01" }, "{'k': '\\x01'}"],
  ["struct<b:binary,n:int>", { b: "\\x01", n: 1 }, '{"b": \'\\x01\', "n": 1}'],
  ["array<variant>", ['{"a":1}'], '\'["{\\"a\\":1}"]\''],
  ["ARRAY<ARRAY<STRUCT<v: VARIANT>>>", [[{ v: "1" }]], '\'[[{"v":"1"}]]\''],
  ["struct<g:geometry(4326)>", { g: "SRID=4326;POINT (1 2)" }, "{\"g\": 'SRID=4326;POINT (1 2)'}"],
  ["array<geography(4326)>", ["SRID=4326;POINT (1 2)"], "'[\"SRID=4326;POINT (1 2)\"]'"],
  ["struct<variant:int,binary:string>", { variant: 1, binary: "x" }, '{"variant": 1, "binary": \'x\'}'],
  ["struct<`a:binary`:int>", { "a:binary": 1 }, '{"a:binary": 1}'],
  ["struct<m:map<array<int>,int>>", { m: [[[1], 2]] }, "{\"m\": '[[[1],2]]'}"],
  ["map<string collate UTF8_LCASE,int>", { k: 1 }, "{'k': 1}"],
  ["struct<map:map<string,int>>", { map: { k: 1 } }, '{"map": \'{"k":1}\'}'],
  ["struct<a:char(5)>", { a: "x" }, "{\"a\": 'x'}"],
  ["array<varchar(5)>", ["x"], "'[\"x\"]'"],
  ["map<array<int>,string>", [[[1], "v"]], { unwritable: "a map that is not an object" }],
  ["geometry(4326)", "SRID=4326;POINT (1 2)", "'SRID=4326;POINT (1 2)'"],
  ["geography(4326)", "SRID=4326;POINT (1 2)", "'SRID=4326;POINT (1 2)'"],
  ["variant", 1, "1"],
  ["string", "x", "'x'"],
  ["char(5)", "ab   ", "'ab   '"],
  ["binary", new Uint8Array([1, 2]), "0x0102"],
  ["double precision", "NaN", "'NaN'"],
  ["double precision", "Infinity", "'Infinity'"],
  ["double precision", "-Infinity", "'-Infinity'"],
  ["REAL", "NaN", "'NaN'"],
  ["REAL", "Infinity", "'Infinity'"],
  ["REAL", "-Infinity", "'-Infinity'"],
  ["float8", "NaN", "'NaN'"],
  ["float8", "Infinity", "'Infinity'"],
  ["float8", "-Infinity", "'-Infinity'"],
  ["BINARY_DOUBLE", "NaN", "'NaN'"],
  ["BINARY_DOUBLE", "Infinity", "'Infinity'"],
  ["BINARY_DOUBLE", "-Infinity", "'-Infinity'"],
  ["Nullable(Float64)", "NaN", "'NaN'"],
  ["Nullable(Float64)", "Infinity", "'Infinity'"],
  ["text", "Infinity", "'Infinity'"],
  ["text", "-Infinity", "'-Infinity'"],
  ["DATE", new Date("2026-08-24T07:11:12.345Z"), "{}"],
  ["TIMESTAMP(6)", new Date("2026-08-24T07:11:12.345Z"), "{}"],
  ["TIMESTAMP(6) WITH TIME ZONE", new Date("2026-08-24T07:11:12.345Z"), "{}"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", new Date("2026-08-24T07:11:12.345Z"), "{}"],
  ["VARCHAR2(20)", new Date("2026-08-24T07:11:12.345Z"), "{}"],
  ["DATE", new Date("-000044-03-15T12:00:00.000Z"), "{}"],
  ["TIMESTAMP(6)", new Date("-000044-03-15T12:00:00.000Z"), "{}"],
  ["TIMESTAMP(6) WITH TIME ZONE", new Date("-000044-03-15T12:00:00.000Z"), "{}"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", new Date("-000044-03-15T12:00:00.000Z"), "{}"],
  ["VARCHAR2(20)", new Date("-000044-03-15T12:00:00.000Z"), "{}"],
  ["DATE", "2026-08-24 10:11:12", "'2026-08-24 10:11:12'"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12", "'2026-08-24 10:11:12'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24 10:11:12", "'2026-08-24 10:11:12'"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "2026-08-24 10:11:12", "'2026-08-24 10:11:12'"],
  ["VARCHAR2(20)", "2026-08-24 10:11:12", "'2026-08-24 10:11:12'"],
  ["DATE", "2026-08-24 10:11:12.5", "'2026-08-24 10:11:12.5'"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12.5", "'2026-08-24 10:11:12.5'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24 10:11:12.5", "'2026-08-24 10:11:12.5'"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "2026-08-24 10:11:12.5", "'2026-08-24 10:11:12.5'"],
  ["VARCHAR2(20)", "2026-08-24 10:11:12.5", "'2026-08-24 10:11:12.5'"],
  ["DATE", "-0044-03-15 12:00:00", "'-0044-03-15 12:00:00'"],
  ["TIMESTAMP(6)", "-0044-03-15 12:00:00", "'-0044-03-15 12:00:00'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "-0044-03-15 12:00:00", "'-0044-03-15 12:00:00'"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "-0044-03-15 12:00:00", "'-0044-03-15 12:00:00'"],
  ["VARCHAR2(20)", "-0044-03-15 12:00:00", "'-0044-03-15 12:00:00'"],
  ["DATE", "2026-08-24T07:11:12.345Z", "'2026-08-24T07:11:12.345Z'"],
  ["TIMESTAMP(6)", "2026-08-24T07:11:12.345Z", "'2026-08-24T07:11:12.345Z'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "2026-08-24T07:11:12.345Z", "'2026-08-24T07:11:12.345Z'"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "2026-08-24T07:11:12.345Z", "'2026-08-24T07:11:12.345Z'"],
  ["VARCHAR2(20)", "2026-08-24T07:11:12.345Z", "'2026-08-24T07:11:12.345Z'"],
  ["DATE", "not a date", "'not a date'"],
  ["TIMESTAMP(6)", "not a date", "'not a date'"],
  ["TIMESTAMP(6) WITH TIME ZONE", "not a date", "'not a date'"],
  ["TIMESTAMP WITH LOCAL TIME ZONE", "not a date", "'not a date'"],
  ["VARCHAR2(20)", "not a date", "'not a date'"],
];

describe("Apache Cassandra's typed literal", () => {
  test("the SQL INSERT export writes Apache Cassandra's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = cassandraLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("cassandraLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "cassandraLiteral",
    });
    expect(record.functions?.cassandra?.cassandraLiteral).toBe(cassandraLiteral);
  });

  test("the CREATE TABLE freezes a collection nested in a collection as the legacy writer did", () => {
    // The golden's ddl lines (cqlFrozenNested in src/lib/db/providers/sql/cassandra/typed-literals.ts at a3e79b594, the
    // legacy declaration's rewriteDeclared): a type the freeze leaves alone answers null, for Studio's completion.
    for (const [declared, expected] of [
      ["list<list<int>>", "list<frozen<list<int>>>"],
      ["map<text, list<int>>", "map<text, frozen<list<int>>>"],
      ["set<frozen<list<int>>>", null],
      ["list<int>", null],
      ["text", null],
      ["BIT", null],
    ] as const) {
      const answer = cassandraFrozenDeclaration(declared, undefined);
      expect([declared, answer]).toEqual([declared, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/declareFromSample", answer, [declared, undefined])).toEqual({
        kind: "read",
        answer,
      });
    }
    expect(writing.export.declareFromSample).toBe("cassandraFrozenDeclaration");
    expect(record.functions?.cassandra?.cassandraFrozenDeclaration).toBe(cassandraFrozenDeclaration);
  });

  test("the CREATE TABLE export keys its first column as the legacy writer did, named at the key clause slot", () => {
    // CASSANDRA_CREATE_TABLE_KEY_CLAUSE in src/lib/db/providers/sql/cassandra/sql-writing.ts at a3e79b594: CQL refuses a
    // CREATE TABLE with no PRIMARY KEY, so the first column is the placeholder key the manifest's note names.
    for (const [quoted, expected] of [
      [['"id"', '"name"'], 'PRIMARY KEY ("id")'],
      [['"odd name"'], 'PRIMARY KEY ("odd name")'],
    ] as const) {
      const answer = cassandraCreateTableKeyClause(quoted);
      expect(answer).toBe(expected);
      expect(checkFunctionAnswer("/sqlWriting/export/createTableKey/clause", answer, [quoted])).toEqual({
        kind: "read",
        answer,
      });
    }
    expect(writing.export.createTableKey?.clause).toBe("cassandraCreateTableKeyClause");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/createTableKey/clause",
      name: "cassandraCreateTableKeyClause",
    });
    expect(record.functions?.cassandra?.cassandraCreateTableKeyClause).toBe(cassandraCreateTableKeyClause);
  });
});
