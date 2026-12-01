/**
 * ClickHouse's typed literals: ClickHouse's describe moved out of the shared test
 * tests/unit/lib/export/typed-literals.test.ts whole, each title with its describe path, inputs and assertions kept, and
 * the file's `typedLiteral` wrapper and `scalar` writer copied. The rules over every engine's typed literals stay in that
 * file and in tests/unit/lib/export/declared-composite-literals.test.ts, the composite forms on planted SQL package
 * engines. ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { sqlWritingFor } from "@/lib/db/sql-writing";
import type { ScalarLiteral } from "@/lib/db/sql-writing/types";
import { typedLiteral as typedLiteralOf, UnwritableValue } from "@/lib/export/typed-literals";
import type { DatabaseType } from "@/lib/types";

const typedLiteral = (value: unknown, declared: unknown, dialect: DatabaseType | undefined, scalar: ScalarLiteral) =>
  typedLiteralOf(value, declared, sqlWritingFor(dialect).export, scalar);

// The generic writer stands in for `result-export.ts`'s own, so every fallback is visible
// as `<...>` and cannot be mistaken for a typed literal.
const scalar = (value: unknown) => `<${typeof value === "string" ? value : JSON.stringify(value)}>`;

describe("typedLiteral: clickhouse", () => {
  test("types only a composite column with a declaration", () => {
    expect(typedLiteral([1], undefined, "clickhouse", scalar)).toBeUndefined();
    expect(typedLiteral("x", "Array(String)", "clickhouse", scalar)).toBeUndefined();
    expect(typedLiteral({ type: "Buffer", data: [1] }, "Array(UInt8)", "clickhouse", scalar)).toBeUndefined();
    expect(typedLiteral({ a: 1 }, "JSON", "clickhouse", scalar)).toBeUndefined();
  });

  test("unwraps Nullable and LowCardinality around a container and its elements", () => {
    expect(typedLiteral(["a"], "Nullable(Array(LowCardinality(String)))", "clickhouse", scalar)).toBe("[<a>]");
  });

  test("refuses an element that does not have its container's declared shape", () => {
    // An Array cell that is not an array, and a tuple whose shape does not match its type.
    for (const [value, type] of [
      [["x"], "Array(Array(Int32))"],
      [{ a: "x" }, "Map(String, Array(Int32))"],
      [["x"], "Array(Map(String, Int32))"],
      [[[1, 2, 3]], "Array(Tuple(Int32, Int32))"],
      [[{ a: 1 }], "Array(Tuple(a Int32, b Int32))"],
      [[{ a: 1 }], "Array(Tuple(Int32))"],
    ] as const) {
      expect(() => typedLiteral(value, type, "clickhouse", scalar)).toThrow(UnwritableValue);
    }
  });

  test("splits type arguments at the top level only, quotes and nesting respected", () => {
    expect(
      typedLiteral(
        { k: [1, "2024-01-01 00:00:00.000"] },
        "Map(String, Tuple(Int32, DateTime64(3, 'Europe/Istanbul')))",
        "clickhouse",
        scalar,
      ),
    ).toBe("map(<k>, tuple(<1>, <2024-01-01 00:00:00.000>))");
    expect(typedLiteral(["a"], "Array(Enum8('a,b' = 1))", "clickhouse", scalar)).toBe("[<a>]");
  });

  test("writes a non-finite word under a Float element as ClickHouse's bare spelling", () => {
    expect(typedLiteral(["NaN", "Infinity", "-Infinity", "1.5"], "Array(Float64)", "clickhouse", scalar)).toBe(
      "[nan, inf, -inf, 1.5]",
    );
    expect(typedLiteral(["NaN"], "Array(String)", "clickhouse", scalar)).toBe("[<NaN>]");
    expect(typedLiteral(["constructor"], "Array(Float32)", "clickhouse", scalar)).toBe("[<constructor>]");
  });

  test("writes a scalar Float's non-finite word or number bare, wrappers included (SF-045)", () => {
    expect(typedLiteral("Infinity", "Float64", "clickhouse", scalar)).toBe("inf");
    expect(typedLiteral("-Infinity", "Nullable(Float32)", "clickhouse", scalar)).toBe("-inf");
    expect(typedLiteral("NaN", "LowCardinality(Nullable(Float64))", "clickhouse", scalar)).toBe("nan");
    expect(typedLiteral(Number.NEGATIVE_INFINITY, "BFloat16", "clickhouse", scalar)).toBe("-inf");
    expect(typedLiteral(1.5, "Float64", "clickhouse", scalar)).toBeUndefined();
    expect(typedLiteral("Infinity", "String", "clickhouse", scalar)).toBeUndefined();
    expect(typedLiteral("inf", "Float64", "clickhouse", scalar)).toBeUndefined();
  });

  test("writes a number-shaped string bare only under a numeric element type", () => {
    expect(typedLiteral(["1.5", "x"], "Array(Decimal(9, 2))", "clickhouse", scalar)).toBe("[1.5, <x>]");
    expect(typedLiteral(["1"], "Array(String)", "clickhouse", scalar)).toBe("[<1>]");
  });
});
