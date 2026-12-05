import { describe, test, expect } from "bun:test";
import { sqlWritingFor, sqlWritingOf } from "@/lib/db/sql-writing";
import type { ScalarLiteral } from "@/lib/db/sql-writing/types";
import { typedLiteral as typedLiteralOf, UnwritableValue } from "@/lib/export/typed-literals";
import type { DatabaseType } from "@/lib/types";
import { committedPackageEngine } from "../../../helpers/committed-package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

// Each case names a bundled engine, or none, whose export row the function reads; the one case that needs an engine
// stating composite literals reads a planted SQL package engine's served entry instead.
const typedLiteral = (value: unknown, declared: unknown, dialect: DatabaseType | undefined, scalar: ScalarLiteral) =>
  typedLiteralOf(value, declared, sqlWritingFor(dialect).export, scalar);

// The generic writer stands in for `result-export.ts`'s own, so every fallback is visible
// as `<...>` and cannot be mistaken for a typed literal.
const scalar = (value: unknown) => `<${typeof value === "string" ? value : JSON.stringify(value)}>`;

describe("typedLiteral: when nothing is typed", () => {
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

/**
 * DuckDB's export row as its provider package's catalog entry serves it (packages/provider-duckdb): its composite
 * literals stated as data. An INTERVAL cell, which DuckDB's legacy typed literal writer wrote from its three parts, has
 * no composite form, so the export's generic writer writes it now: the parity ledger's open gap
 * duckdb/exportTypedLiterals.
 */
describe("typedLiteral: duckdb", () => {
  const duckdb = (() => {
    const exported = sqlWritingOf(committedPackageEngine("provider-duckdb", "duckdb").engine)?.export;
    if (exported === undefined) throw new Error("DuckDB's package states no SQL writing");
    return exported;
  })();
  const duckdbLiteral = (value: unknown, declared: unknown) => typedLiteralOf(value, declared, duckdb, scalar);

  test("types only a composite cell with a declaration", () => {
    expect(duckdbLiteral([1], undefined)).toBeUndefined();
    expect(duckdbLiteral("1", "INTEGER[]")).toBeUndefined();
    expect(duckdbLiteral({ type: "Buffer", data: [1] }, "BLOB")).toBeUndefined();
    expect(duckdbLiteral({ a: 1 }, "JSON")).toBeUndefined();
    expect(duckdbLiteral({ months: 0, days: 0, micros: 5 }, "INTERVAL")).toBeUndefined();
  });

  test("writes a number-shaped element bare", () => {
    expect(duckdbLiteral(["1", 2.5, "x"], "DECIMAL(9,2)[]")).toBe("[1, 2.5, <x>]");
  });

  test("reads an unquoted STRUCT field, and refuses a composite of the wrong shape", () => {
    // A field name is a string the export's own writer writes (the `<...>` here), as
    // tests/unit/lib/export/result-export.test.ts shows it quoted.
    expect(duckdbLiteral({ a: 1 }, "STRUCT(a INTEGER)")).toBe("{<a>: 1}");
    expect(duckdbLiteral({ 'a"b': 1 }, 'STRUCT("a""b" INTEGER)')).toBe(`{<a"b>: 1}`);
    expect(() => duckdbLiteral({ b: 1 }, "STRUCT(a INTEGER)")).toThrow(UnwritableValue);
    expect(() => duckdbLiteral({ a: 1 }, "STRUCT(INTEGER)")).toThrow(UnwritableValue);
    expect(() => duckdbLiteral({ a: 1 }, "INTEGER[]")).toThrow(UnwritableValue);
    expect(() => duckdbLiteral({ k: 1 }, "MAP(VARCHAR, INTEGER)")).toThrow(UnwritableValue);
    expect(() => duckdbLiteral([1], "MAP(VARCHAR, INTEGER)")).toThrow(UnwritableValue);
  });
});
