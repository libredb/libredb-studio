import { describe, test, expect } from "bun:test";
import { cqlFrozenNested } from "@/lib/db/providers/sql/cassandra/typed-literals";
import { sqlWritingFor, sqlWritingOf } from "@/lib/db/sql-writing";
import type { ScalarLiteral } from "@/lib/db/sql-writing/types";
import { typedLiteral as typedLiteralOf, UnwritableValue } from "@/lib/export/typed-literals";
import type { DatabaseType } from "@/lib/types";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

// Each case names a bundled engine, or none, whose export row the function reads; the one case that needs an engine
// stating composite literals reads a planted SQL package engine's served entry instead.
const typedLiteral = (value: unknown, declared: unknown, dialect: DatabaseType | undefined, scalar: ScalarLiteral) =>
  typedLiteralOf(value, declared, sqlWritingFor(dialect).export, scalar);

// The generic writer stands in for `result-export.ts`'s own, so every fallback is visible
// as `<...>` and cannot be mistaken for a typed literal.
const scalar = (value: unknown) => `<${typeof value === "string" ? value : JSON.stringify(value)}>`;

describe("typedLiteral: when nothing is typed", () => {
  test("answers undefined for a NULL cell, an unknown dialect and a dialect with no typed form", () => {
    expect(typedLiteral(null, "integer[]", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral(undefined, "integer[]", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral([1], "integer[]", undefined, scalar)).toBeUndefined();
    expect(typedLiteral([1], "integer[]", "mysql", scalar)).toBeUndefined();
  });

  test("reads a declared type that is not a string as no declaration", () => {
    expect(typedLiteral([1], 42, "postgres", scalar)).toBeUndefined();
    // A planted engine stating array, map and row call forms: its writer is reached under a declared type, so the two
    // values that are not a string answer undefined because they are no declaration.
    const composite = plantedSqlEngine({
      edit: (engine) => {
        (engine.sqlWriting as { export: Record<string, unknown> }).export.compositeLiterals = {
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

describe("typedLiteral: postgres", () => {
  test("falls back for an object that is not an interval, a point or a circle", () => {
    expect(typedLiteral({ days: 1, weeks: 2 }, "interval", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral({ days: "1" }, "interval", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral({ x: 1, y: "2" }, "point", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral({ x: 1, y: 2 }, "circle", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral({ x: 1, y: 2 }, "box", "postgres", scalar)).toBeUndefined();
    expect(typedLiteral("1 day", "interval", "postgres", scalar)).toBeUndefined();
  });

  test("writes an element it has no text form for as JSON", () => {
    expect(typedLiteral([{ weeks: 1 }, 1.5], "interval[]", "postgres", scalar)).toBe(`'{"{\\"weeks\\":1}","1.5"}'`);
  });

  test("writes every json or jsonb element as JSON, a string included", () => {
    // `pg` JSON.parses each element, so the document "hello" arrives as the string hello.
    expect(typedLiteral(["hello", 1, null], "jsonb[]", "postgres", scalar)).toBe(`'{"\\"hello\\"","1",NULL}'`);
  });

  test("reads the declared type whatever its case and spacing", () => {
    expect(typedLiteral([1], "  INTEGER[] ", "postgres", scalar)).toBe(`'{"1"}'`);
  });
});

describe("typedLiteral: duckdb", () => {
  test("types only a composite or interval cell with a declaration", () => {
    expect(typedLiteral([1], undefined, "duckdb", scalar)).toBeUndefined();
    expect(typedLiteral("1", "INTEGER[]", "duckdb", scalar)).toBeUndefined();
    expect(typedLiteral({ type: "Buffer", data: [1] }, "BLOB", "duckdb", scalar)).toBeUndefined();
    expect(typedLiteral({ a: 1 }, "JSON", "duckdb", scalar)).toBe('<{"a":1}>');
  });

  test("writes a number-shaped element bare and an interval only from its three parts", () => {
    expect(typedLiteral(["1", 2.5, "x"], "DECIMAL(9,2)[]", "duckdb", scalar)).toBe("[1, 2.5, <x>]");
    expect(typedLiteral({ months: 0, days: 0, micros: 5 }, "INTERVAL", "duckdb", scalar)).toBe(
      "INTERVAL '0 months 0 days 5 microseconds'",
    );
    for (const value of [
      { months: 1, days: 2 },
      { months: 1.5, days: 0, micros: "0" },
      { months: 1, days: 0, micros: "1.5" },
      { months: 1, days: 0, micros: "x" },
    ]) {
      expect(() => typedLiteral(value, "INTERVAL", "duckdb", scalar)).toThrow(UnwritableValue);
    }
  });

  test("reads an unquoted STRUCT field, and refuses a composite of the wrong shape", () => {
    expect(typedLiteral({ a: 1 }, "STRUCT(a INTEGER)", "duckdb", scalar)).toBe("{'a': 1}");
    expect(typedLiteral({ 'a"b': 1 }, 'STRUCT("a""b" INTEGER)', "duckdb", scalar)).toBe(`{'a"b': 1}`);
    expect(() => typedLiteral({ b: 1 }, "STRUCT(a INTEGER)", "duckdb", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral({ a: 1 }, "STRUCT(INTEGER)", "duckdb", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral({ a: 1 }, "INTEGER[]", "duckdb", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral({ k: 1 }, "MAP(VARCHAR, INTEGER)", "duckdb", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral([1], "MAP(VARCHAR, INTEGER)", "duckdb", scalar)).toThrow(UnwritableValue);
  });
});

describe("typedLiteral: cassandra", () => {
  test("types nothing without a declaration, and writes an absent element as null", () => {
    expect(typedLiteral([1], undefined, "cassandra", scalar)).toBeUndefined();
    expect(typedLiteral([1, null], "list<int>", "cassandra", scalar)).toBe("[1, null]");
    expect(typedLiteral([1.5, 2], "frozen<vector<float, 2>>", "cassandra", scalar)).toBe("[1.5, 2]");
  });

  test("hands a value its type has no bare form for to the generic writer", () => {
    expect(typedLiteral("x", "bigint", "cassandra", scalar)).toBe("<x>");
    expect(typedLiteral("x", "uuid", "cassandra", scalar)).toBe("<x>");
    expect(typedLiteral("1 day", "duration", "cassandra", scalar)).toBe("<1 day>");
    expect(typedLiteral("x", "text", "cassandra", scalar)).toBe("<x>");
  });

  test("writes a float or double NaN and infinity as CQL's bare words, nested ones included", () => {
    expect(typedLiteral("NaN", "double", "cassandra", scalar)).toBe("NaN");
    expect(typedLiteral(Infinity, "float", "cassandra", scalar)).toBe("Infinity");
    expect(typedLiteral(["-Infinity", 1.5], "list<double>", "cassandra", scalar)).toBe("[-Infinity, 1.5]");
    expect(typedLiteral("NaN", "text", "cassandra", scalar)).toBe("<NaN>");
  });

  test("writes the zero duration the provider spells", () => {
    expect(typedLiteral("0s", "duration", "cassandra", scalar)).toBe("0s");
  });

  test("refuses a collection or tuple of the wrong shape", () => {
    expect(() => typedLiteral("x", "list<int>", "cassandra", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral([1], "map<int, int>", "cassandra", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral({}, "tuple<int>", "cassandra", scalar)).toThrow(UnwritableValue);
  });

  test("freezes only what is nested in a collection", () => {
    expect(cqlFrozenNested("list<int>")).toBe("list<int>");
    expect(cqlFrozenNested("address")).toBe("address");
    expect(cqlFrozenNested("frozen<list<list<int>>>")).toBe("frozen<list<list<int>>>");
    expect(cqlFrozenNested("map<text, tuple<int, list<int>>>")).toBe(
      "map<text, frozen<tuple<int, frozen<list<int>>>>>",
    );
    expect(cqlFrozenNested("vector<float, 3>")).toBe("vector<float, 3>");
  });
});

// Databend's cells arrive as display text (design section 4): a Binary is upper-case hex, a Boolean `1` or `0`, a
// Variant JSON text, and every number a string. The forms below are the ones M08b inserted on the pinned image; any
// other declared type is refused until the D14 every-type replay proves its form (X01).
describe("typedLiteral: databend", () => {
  test("writes a declared Binary cell's hex text through unhex, never as six quoted characters", () => {
    expect(typedLiteral("616263", "Binary", "databend", scalar)).toBe("unhex('616263')");
    expect(typedLiteral("00FF10", "Nullable(Binary)", "databend", scalar)).toBe("unhex('00FF10')");
    expect(typedLiteral("", "Binary", "databend", scalar)).toBe("unhex('')");
    // Text that is not whole bytes of hex cannot be the cell a Binary column holds.
    expect(() => typedLiteral("abc", "Binary", "databend", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("x'; DROP", "Binary", "databend", scalar)).toThrow(UnwritableValue);
    // Bytes from a host are left to the generic writer, whose `binaryLiteral` for databend is `binaryUnhex` too.
    expect(typedLiteral(new Uint8Array([1, 2]), "Binary", "databend", scalar)).toBeUndefined();
  });

  test("writes a Variant through parse_json, with Databend's own literal escaping", () => {
    expect(typedLiteral('{"a":1,"b":[1,2,"x"]}', "Variant", "databend", scalar)).toBe(
      `parse_json('{"a":1,"b":[1,2,"x"]}')`,
    );
    expect(typedLiteral('"it\'s"', "Nullable(Variant)", "databend", scalar)).toBe(`parse_json('"it''s"')`);
    expect(typedLiteral({ k: [1, null] }, "Variant", "databend", scalar)).toBe(`parse_json('{"k":[1,null]}')`);
  });

  test("throws for a Bitmap, a Map, a Tuple and every other type no replay has proven", () => {
    expect(() => typedLiteral("<bitmap binary>", "Bitmap", "databend", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral('{"k1":1}', "Map(String, Int32)", "databend", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral('(1,"a")', "Tuple(Int32, String)", "databend", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("[1,NULL]", "Nullable(Array(Int32 NULL))", "databend", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("1 day 2:03:00", "Interval", "databend", scalar)).toThrow("a value of type Interval");
    expect(() => typedLiteral("x", "Map(String, Int32)", "databend", scalar)).toThrow("a value of type Map");
  });

  // The type is the server's own text and reaches the writer verbatim, and the refusal is written into a `--` comment
  // of the exported file, so the name it carries is printable ASCII and bounded.
  test("names a type it has no literal for in printable text, cut at 64 characters", () => {
    const refusal = (declared: string) => {
      try {
        typedLiteral("x", declared, "databend", scalar);
      } catch (error) {
        if (error instanceof UnwritableValue) return error.message;
      }
      return "not refused";
    };

    expect(refusal("Mystery\nSELECT 2 AS injected;\r\n--\f\u2028\u0085\0end")).toBe(
      "a value of type Mystery?SELECT 2 AS injected;??--????end",
    );
    expect(refusal(`G${"e".repeat(63)}`)).toBe(`a value of type G${"e".repeat(63)}`);
    expect(refusal(`G${"e".repeat(64)}`)).toBe(`a value of type G${"e".repeat(63)}...`);
    expect(refusal("Bitmap")).toBe("a value of type Bitmap");
  });

  test("writes a number bare, the unsafe 64-bit integers and the exponents included", () => {
    expect(typedLiteral("-9223372036854775808", "Int64", "databend", scalar)).toBe("-9223372036854775808");
    expect(typedLiteral("18446744073709551615", "Nullable(UInt64)", "databend", scalar)).toBe("18446744073709551615");
    expect(typedLiteral("12345678.90", "Nullable(Decimal(10, 2))", "databend", scalar)).toBe("12345678.90");
    expect(typedLiteral("1e+308", "Float64", "databend", scalar)).toBe("1e+308");
    expect(typedLiteral(7, "Int32", "databend", scalar)).toBe("7");
    // Text that is not a number goes to the generic writer, which the INSERT then refuses by name.
    expect(typedLiteral("seven", "Int32", "databend", scalar)).toBe("<seven>");
  });

  test("hands a float's non-finite word to the generic writer as the number it is", () => {
    expect(typedLiteral("NaN", "Float32", "databend", scalar)).toBe("<null>");
    expect(typedLiteral("-Infinity", "Nullable(Float64)", "databend", scalar)).toBe("<null>");
    const numbers: unknown[] = [];
    typedLiteral("Infinity", "Float64", "databend", (value) => {
      numbers.push(value);
      return "";
    });
    expect(numbers).toEqual([Infinity]);
  });

  test("writes a Boolean's 1 and 0 as true and false", () => {
    expect(typedLiteral("1", "Boolean", "databend", scalar)).toBe("true");
    expect(typedLiteral("0", "Nullable(Boolean)", "databend", scalar)).toBe("false");
    expect(typedLiteral(true, "Boolean", "databend", scalar)).toBe("true");
    expect(typedLiteral("yes", "Boolean", "databend", scalar)).toBe("<yes>");
  });

  test("leaves the quoted types to the generic writer, and an undeclared cell too", () => {
    for (const declared of ["String", "Nullable(String)", "Date", "Timestamp", "Nullable(Timestamp_Tz)"]) {
      expect(typedLiteral("2026-10-07 12:34:56.789012", declared, "databend", scalar)).toBe(
        "<2026-10-07 12:34:56.789012>",
      );
    }
    expect(typedLiteral("616263", undefined, "databend", scalar)).toBeUndefined();
  });
});

describe("typedLiteral: snowflake (provisional until a replay on an account)", () => {
  test("a semi-structured cell is PARSE_JSON of its text, and a structured or VECTOR type is cast to its declaration", () => {
    expect(typedLiteral('{"a":1}', "VARIANT", "snowflake", scalar)).toBe(`PARSE_JSON('{"a":1}')`);
    expect(typedLiteral({ k: [1, null] }, "OBJECT", "snowflake", scalar)).toBe(`PARSE_JSON('{"k":[1,null]}')`);
    expect(typedLiteral("[1,2]", "array", "snowflake", scalar)).toBe("PARSE_JSON('[1,2]')");
    expect(typedLiteral('{"a":1}', "MAP", "snowflake", scalar)).toBe(`PARSE_JSON('{"a":1}')`);
    expect(typedLiteral("[1,2]", "VECTOR(FLOAT, 2)", "snowflake", scalar)).toBe(
      "PARSE_JSON('[1,2]')::VECTOR(FLOAT, 2)",
    );
    expect(typedLiteral("[1,2]", "ARRAY(NUMBER(38,0))", "snowflake", scalar)).toBe(
      "PARSE_JSON('[1,2]')::ARRAY(NUMBER(38,0))",
    );
    expect(typedLiteral('"it\'s\\"', "VARIANT", "snowflake", scalar)).toBe("PARSE_JSON('\"it''s\\\\\"')");
  });

  test("a VECTOR without its dimension is cast to the element type and length its value spells", () => {
    // The trial's result metadata carries no dimension, and printed a FLOAT vector with six fraction digits.
    expect(typedLiteral("[1.500000,2.000000,-3.000000]", "VECTOR", "snowflake", scalar)).toBe(
      "PARSE_JSON('[1.500000,2.000000,-3.000000]')::VECTOR(FLOAT, 3)",
    );
    expect(typedLiteral("[1,-2]", "VECTOR", "snowflake", scalar)).toBe("PARSE_JSON('[1,-2]')::VECTOR(INT, 2)");
    expect(typedLiteral("[1, 2e3]", "vector", "snowflake", scalar)).toBe("PARSE_JSON('[1, 2e3]')::VECTOR(FLOAT, 2)");
    expect(typedLiteral("[1,NaN]", "VECTOR", "snowflake", scalar)).toBe("PARSE_JSON('[1,NaN]')::VECTOR(FLOAT, 2)");
    expect(typedLiteral([4, 5, 6], "VECTOR", "snowflake", scalar)).toBe("PARSE_JSON('[4,5,6]')::VECTOR(INT, 3)");
  });

  test("a VECTOR value that is not an array of numbers, or a cast that is not a type, skips the row", () => {
    expect(() => typedLiteral("[]", "VECTOR", "snowflake", scalar)).toThrow(
      "a VECTOR whose value is not an array of numbers",
    );
    expect(() => typedLiteral('["a"]', "VECTOR", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("[1,,2]", "VECTOR", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("1,2", "VECTOR", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("[1]", "ARRAY(INT)'; DROP TABLE t; --", "snowflake", scalar)).toThrow(UnwritableValue);
  });

  test("dates, times and timestamps go through TO_* with a mask matching the text's fraction digits", () => {
    expect(typedLiteral("0001-01-01", "DATE", "snowflake", scalar)).toBe("TO_DATE('0001-01-01', 'YYYY-MM-DD')");
    expect(typedLiteral("13:45:30", "TIME(0)", "snowflake", scalar)).toBe("TO_TIME('13:45:30', 'HH24:MI:SS')");
    expect(typedLiteral("13:45:30.5", "TIME(1)", "snowflake", scalar)).toBe("TO_TIME('13:45:30.5', 'HH24:MI:SS.FF1')");
    expect(typedLiteral("2026-10-12 01:02:03", "TIMESTAMP_NTZ(0)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_NTZ('2026-10-12 01:02:03', 'YYYY-MM-DD HH24:MI:SS')",
    );
    expect(typedLiteral("2026-10-12 01:02:03.123456+00:00", "TIMESTAMP_LTZ(6)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_LTZ('2026-10-12 01:02:03.123456+00:00', 'YYYY-MM-DD HH24:MI:SS.FF6TZH:TZM')",
    );
    expect(typedLiteral("2026-10-12 01:02:03-05:30", "TIMESTAMP_TZ(0)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_TZ('2026-10-12 01:02:03-05:30', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
    );
  });

  // SF-008: replayed on the trial on 2026-10-14, each form below read back the day count or instant Snowflake sent.
  test("a year past 9999 goes through the same mask, which reads every digit of the year", () => {
    expect(typedLiteral("10000-01-01", "DATE", "snowflake", scalar)).toBe("TO_DATE('10000-01-01', 'YYYY-MM-DD')");
    expect(typedLiteral("252026-03-04 05:06:07.5", "TIMESTAMP_NTZ(1)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_NTZ('252026-03-04 05:06:07.5', 'YYYY-MM-DD HH24:MI:SS.FF1')",
    );
    expect(typedLiteral("10000-01-01 01:02:03+00:00", "TIMESTAMP_LTZ(0)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_LTZ('10000-01-01 01:02:03+00:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
    );
    expect(typedLiteral("10000-01-01 01:02:03-07:00", "TIMESTAMP_TZ(0)", "snowflake", scalar)).toBe(
      "TO_TIMESTAMP_TZ('10000-01-01 01:02:03-07:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM')",
    );
  });

  test("a year before 1 is written whole 400-year eras later and moved back by their exact day count", () => {
    expect(typedLiteral("0000-02-29", "DATE", "snowflake", scalar)).toBe("TO_DATE('0000-02-29', 'YYYY-MM-DD')");
    expect(typedLiteral("-0002-06-01", "DATE", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -146097, TO_DATE('0398-06-01', 'YYYY-MM-DD'))",
    );
    expect(typedLiteral("-0400-02-29", "DATE", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -146097, TO_DATE('0000-02-29', 'YYYY-MM-DD'))",
    );
    expect(typedLiteral("-10000-12-31", "DATE", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -3652425, TO_DATE('0000-12-31', 'YYYY-MM-DD'))",
    );
    expect(typedLiteral("-0002-06-01 12:34:56.876543211", "TIMESTAMP_NTZ(9)", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -146097, TO_TIMESTAMP_NTZ('0398-06-01 12:34:56.876543211', 'YYYY-MM-DD HH24:MI:SS.FF9'))",
    );
    expect(typedLiteral("-0401-03-01 23:59:59-07:00", "TIMESTAMP_TZ(0)", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -292194, TO_TIMESTAMP_TZ('0399-03-01 23:59:59-07:00', 'YYYY-MM-DD HH24:MI:SSTZH:TZM'))",
    );
    // An LTZ cell is a UTC instant, so it is moved as a TIMESTAMP_TZ at +00:00, where no session zone applies.
    expect(typedLiteral("-0002-06-01 12:34:56.123+00:00", "TIMESTAMP_LTZ(3)", "snowflake", scalar)).toBe(
      "DATEADD(DAY, -146097, TO_TIMESTAMP_TZ('0398-06-01 12:34:56.123+00:00', 'YYYY-MM-DD HH24:MI:SS.FF3TZH:TZM'))" +
        "::TIMESTAMP_LTZ",
    );
  });

  test("a temporal cell not in the decoder's form, or not text, is refused", () => {
    expect(() => typedLiteral("12/10/2026", "DATE", "snowflake", scalar)).toThrow(
      "a DATE that is not in the form Studio reads",
    );
    expect(() => typedLiteral(new Date(0), "TIMESTAMP_NTZ(3)", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("2026-10-12 01:02:03", "TIMESTAMP_TZ(0)", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("999-01-01", "DATE", "snowflake", scalar)).toThrow(UnwritableValue);
    expect(() => typedLiteral("--0002-06-01", "DATE", "snowflake", scalar)).toThrow(UnwritableValue);
  });

  test("a DECFLOAT text is a quoted literal cast to DECFLOAT, never a bare number (SF-003)", () => {
    expect(typedLiteral("1.23e40", "DECFLOAT", "snowflake", scalar)).toBe("'1.23e40'::DECFLOAT");
    expect(typedLiteral("-4.2e-5432", "DECFLOAT", "snowflake", scalar)).toBe("'-4.2e-5432'::DECFLOAT");
    expect(typedLiteral("1e16384", "DECFLOAT", "snowflake", scalar)).toBe("'1e16384'::DECFLOAT");
    expect(typedLiteral("0.1", "DECFLOAT", "snowflake", scalar)).toBe("'0.1'::DECFLOAT");
    expect(typedLiteral("x", "DECFLOAT", "snowflake", scalar)).toBe("<x>");
  });

  test("a NUMBER text is written bare; anything else falls to the generic writer", () => {
    expect(typedLiteral("12.50", "NUMBER(10,2)", "snowflake", scalar)).toBe("12.50");
    expect(typedLiteral("123456789012345678901234567890", "NUMBER(38,0)", "snowflake", scalar)).toBe(
      "123456789012345678901234567890",
    );
    expect(typedLiteral("-1.5e-300", "DECFLOAT", "snowflake", scalar)).toBe("'-1.5e-300'::DECFLOAT");
    expect(typedLiteral("x", "NUMBER(10,2)", "snowflake", scalar)).toBe("<x>");
    expect(typedLiteral(7, "NUMBER(38,0)", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral(1.5, "FLOAT", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral("a", "VARCHAR(10)", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral(true, "BOOLEAN", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral(new Uint8Array([1]), "BINARY", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral("POINT(1 2)", "GEOGRAPHY", "snowflake", scalar)).toBeUndefined();
    expect(typedLiteral("x", undefined, "snowflake", scalar)).toBeUndefined();
  });
});
