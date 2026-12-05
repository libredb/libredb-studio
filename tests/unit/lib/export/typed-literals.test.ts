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
