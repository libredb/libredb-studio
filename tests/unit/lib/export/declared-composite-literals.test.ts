/**
 * A provider package's engine states how the SQL INSERT export writes its array, map and row cells as manifest data
 * (`sqlWriting.export.compositeLiterals`), and Studio's export writes them from the engine's served entry.
 *
 * Three planted engines state the three measured spellings: containers declared by a call name, written `[...]`,
 * `map(...)` and `tuple(...)`, as ClickHouse writes them; a list declared by a `[]` suffix, a map of separated pairs and
 * a struct of named fields, as DuckDB writes them; and keyword containers, `ARRAY[...]`, a map of two arrays and a
 * positional `ROW(...)`, as Trino writes them. Each engine also states that engine's literal quoting, binary literal,
 * non-finite literals and type vocabulary, and each expected text is the text that engine's own writer gives for the
 * same cell, measured before the members existed. Every cell goes through `buildResultExport` on the planted engine's
 * served entry, so the member is proved to travel admission, the server catalog, the catalog JSON and `sqlWritingOf`.
 * An engine whose package also names a typed literal of its own beside the forms is written by Studio's server
 * (`writeEngineSql`), the typed literal asked first for a cell and for each element, then the forms, then the generic
 * writer.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { buildResultExport } from "@/lib/export/result-export";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import type { EditableEngine } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

type Json = Record<string, unknown>;

/** The SQL writing of `engine` changed by `facts` at its top level and `exported` under its export. */
function stating(engine: EditableEngine, facts: Json, exported: Json): void {
  const writing = engine.sqlWriting as Json & { export: Json & { typeVocabulary: Json } };
  Object.assign(writing, facts);
  Object.assign(writing.export, exported);
}

/** The float pattern every planted engine reads, with `bfloat16` added for the engine whose server reports one. */
const FLOAT_TYPE = { source: "^(double( precision)?|real|float\\d*|bfloat16|binary_(double|float))$", flags: "i" };

/** The wrapper ClickHouse's declared types are spelled in, which the call-form engine states as ClickHouse does. */
const CALL_WRAPPER = { source: "^\\s*(?:Nullable|LowCardinality)\\((.*)\\)\\s*$", flags: "" };

/** Containers by call name, a map of interleaved arguments and a positional tuple. */
const CALL_FORMS = {
  array: { declared: "call", name: "Array", open: "[", close: "]" },
  map: { spelled: "interleaved", name: "Map", cell: "record", open: "map(", close: ")" },
  row: { spelled: "positional", name: "Tuple", open: "tuple(", close: ")" },
  numberType: { source: "^(U?Int\\d+|Float\\d+|BFloat16|Decimal\\d*(\\(.*\\))?)$", flags: "" },
};

/** A list by suffix, a map of separated pairs from a list of entries and a struct of named fields. */
const SUFFIX_FORMS = {
  array: { declared: "suffix", open: "[", close: "]" },
  map: { spelled: "pairs", name: "MAP", cell: "entries", separator: ": ", open: "MAP {", close: "}" },
  row: { spelled: "named", name: "STRUCT", separator: ": ", open: "{", close: "}" },
  numberType: {
    source:
      "^(tinyint|smallint|integer|bigint|hugeint|utinyint|usmallint|uinteger|ubigint|uhugeint|float|double|decimal(\\(.*\\))?)$",
    flags: "i",
  },
};

/** Keyword containers: an array, a map of two arrays and a positional row. */
const KEYWORD_FORMS = {
  array: { declared: "call", name: "array", open: "ARRAY[", close: "]" },
  map: { spelled: "arrays", name: "map", cell: "record", open: "MAP(", close: ")" },
  row: { spelled: "positional", name: "row", open: "ROW(", close: ")" },
  numberType: { source: "^(tinyint|smallint|integer|int|bigint|double)$", flags: "i" },
};

/** The planted engine stating the call forms, with its doubled-and-backslash literal and `unhex` binary literal. */
function callEngine(): ClientEngine {
  return plantedSqlEngine({
    edit: (engine) => {
      stating(
        engine,
        { escapeLiteral: "literalDoubleAndBackslash", unescapeLiteral: "unquoteDoubleAndBackslash" },
        {
          binaryLiteral: "binaryUnhex",
          nonFinite: { NaN: "nan", Infinity: "inf", "-Infinity": "-inf" },
          compositeLiterals: CALL_FORMS,
        },
      );
      const { typeVocabulary } = (engine.sqlWriting as { export: { typeVocabulary: Json } }).export;
      typeVocabulary.floatType = FLOAT_TYPE;
      typeVocabulary.numericWrapper = CALL_WRAPPER;
    },
  }).engine;
}

/** The planted engine stating the suffix forms, its non-finite literals quoted words. */
function suffixEngine(): ClientEngine {
  return plantedSqlEngine({
    edit: (engine) =>
      stating(
        engine,
        {},
        {
          binaryLiteral: "binaryUnhex",
          nonFinite: { NaN: "'NaN'", Infinity: "'Infinity'", "-Infinity": "'-Infinity'" },
          compositeLiterals: SUFFIX_FORMS,
        },
      ),
  }).engine;
}

/** The planted engine stating the keyword forms. */
function keywordEngine(): ClientEngine {
  return plantedSqlEngine({
    edit: (engine) => stating(engine, {}, { compositeLiterals: KEYWORD_FORMS }),
  }).engine;
}

/** The SQL INSERT `engine` writes of one row holding `cell` in a column named `column` declared `declared`. */
function inserted(engine: ClientEngine, column: string, declared: string, cell: unknown): string {
  return buildResultExport("sql-insert", {
    rows: [{ [column]: cell }],
    fields: [column],
    tabName: "t",
    engine,
    columnTypes: { [column]: declared },
  }).content;
}

/** Each `[declared, cell, written]` case through `engine`, each written as the row's one value. */
function expectWritten(engine: ClientEngine, cases: readonly (readonly [string, unknown, string])[]): void {
  for (const [declared, cell, written] of cases) {
    expect([declared, inserted(engine, "a", declared, cell)]).toEqual([
      declared,
      `INSERT INTO t ("a") VALUES (${written});`,
    ]);
  }
}

describe("a package engine's declared composite literals", () => {
  test("a package engine's declared composite form writes an array, a map and a tuple as the engine reads them back, nested and empty", () => {
    expectWritten(callEngine(), [
      ["Array(Int32)", [1, 2, 3], "[1, 2, 3]"],
      ["Array(String)", ["x", "o'k"], "['x', 'o''k']"],
      ["Array(Array(Int32))", [[1], []], "[[1], []]"],
      ["Array(Int32)", [], "[]"],
      ["Nullable(Array(Int32))", [1, null], "[1, NULL]"],
      ["Map(String, Int32)", { k: 1, "o'k": 2 }, "map('k', 1, 'o''k', 2)"],
      ["Map(UInt64, String)", { "1": "a" }, "map(1, 'a')"],
      ["Map(String, Int32)", {}, "map()"],
      ["Map(String, Array(Int32))", { k: [1, 2] }, "map('k', [1, 2])"],
      ["Tuple(Int32, String)", [7, "x"], "tuple(7, 'x')"],
      ["Tuple(a Int32, b String)", { b: "x", a: 7 }, "tuple(7, 'x')"],
      ["Tuple(a Int32, b String)", [7, "x"], "tuple(7, 'x')"],
      ["Tuple(Int32, Array(String))", [0, []], "tuple(0, [])"],
    ]);
  });

  test("a suffix-declared list, a map of pairs and a struct of named fields are written as their engine reads them back", () => {
    expectWritten(suffixEngine(), [
      ["INTEGER[]", [1, 2, 3], "[1, 2, 3]"],
      ["BIGINT[]", ["9223372036854775807"], "[9223372036854775807]"],
      ["VARCHAR[]", ["x", "o'k"], "['x', 'o''k']"],
      ["INTEGER[][]", [[1], []], "[[1], []]"],
      ["INTEGER[3]", [1, 2, 3], "[1, 2, 3]"],
      [
        "MAP(VARCHAR, INTEGER)",
        [
          { key: "k", value: 1 },
          { key: "o'k", value: 2 },
        ],
        "MAP {'k': 1, 'o''k': 2}",
      ],
      ["MAP(INTEGER, VARCHAR)", [{ key: 1, value: "a" }], "MAP {1: 'a'}"],
      ["MAP(VARCHAR, INTEGER)", [], "MAP {}"],
      ["STRUCT(a INTEGER, b VARCHAR)", { b: "x", a: 7 }, "{'a': 7, 'b': 'x'}"],
      ['STRUCT("a b" INTEGER, c VARCHAR[])', { "a b": 7, c: ["p"] }, "{'a b': 7, 'c': ['p']}"],
      ["STRUCT(a INTEGER)[]", [{ a: 1 }], "[{'a': 1}]"],
    ]);
  });

  test("a keyword array, a map of two arrays and a positional row are written as their engine reads them back", () => {
    expectWritten(keywordEngine(), [
      ["array(integer)", [1, 2, 3], "ARRAY[1, 2, 3]"],
      ["array(bigint)", ["9223372036854775807"], "ARRAY[9223372036854775807]"],
      ["array(varchar)", ["x", "o'k"], "ARRAY['x', 'o''k']"],
      ["array(array(integer))", [[1], []], "ARRAY[ARRAY[1], ARRAY[]]"],
      ["map(varchar, integer)", { k: 1, "o'k": 2 }, "MAP(ARRAY['k', 'o''k'], ARRAY[1, 2])"],
      ["map(integer, varchar)", { "1": "a" }, "MAP(ARRAY[1], ARRAY['a'])"],
      ["map(varchar, integer)", {}, "MAP()"],
      ["row(a integer, b varchar)", [7, "x"], "ROW(7, 'x')"],
      ["row(integer, varchar)", [7, "x"], "ROW(7, 'x')"],
    ]);
  });

  test("a numeric text and a non-finite inside a container are written by the element's declared type under the engine's wrapper", () => {
    expectWritten(callEngine(), [
      ["Array(UInt64)", ["18446744073709551615", "1"], "[18446744073709551615, 1]"],
      ["Array(Nullable(Float64))", ["NaN", "Infinity", "-Infinity", 1.5, null], "[nan, inf, -inf, 1.5, NULL]"],
      ["Array(BFloat16)", ["NaN"], "[nan]"],
      ["Array(Decimal(10, 2))", ["1.50"], "[1.50]"],
      ["Array(LowCardinality(String))", ["1.50"], "['1.50']"],
    ]);
    // The engine's own non-finite literal, a quoted word here, is what a float element is written as.
    expectWritten(suffixEngine(), [["DOUBLE[]", ["NaN", 1.5], "['NaN', 1.5]"]]);
  });

  test("a container whose cell does not have its declared shape is refused by name and its row skipped", () => {
    const skipped = (engine: ClientEngine, kind: string) =>
      `-- Row 1 skipped: column "a" holds ${kind} that does not have its declared shape, which ${engine.id} has no literal for.`;
    const call = callEngine();
    const suffix = suffixEngine();
    const keyword = keywordEngine();
    for (const [engine, declared, cell, kind] of [
      [call, "Tuple(Int32, String)", [7], "a row"],
      [call, "Array(Int32)", { x: 1 }, "an array"],
      [call, "Array(Array(Int32))", [5], "an array"],
      [call, "Map(String, Int32)", [1], "a map"],
      [suffix, "STRUCT(a INTEGER, b VARCHAR)", { a: 7 }, "a row"],
      [suffix, "STRUCT(a INTEGER, b VARCHAR)", [7, "x"], "a row"],
      [suffix, "INTEGER[]", { x: 1 }, "an array"],
      [suffix, "MAP(VARCHAR, INTEGER)", { k: 1 }, "a map"],
      [suffix, "MAP(VARCHAR, INTEGER)", [{ key: "k" }], "a map"],
      [keyword, "row(a integer, b varchar)", [7], "a row"],
    ] as const) {
      expect([declared, inserted(engine, "a", declared, cell)]).toEqual([declared, skipped(engine, kind)]);
    }
  });

  test("a binary or text cell in a container column, and the cells of an engine stating no composite form, are written by the generic writer", () => {
    expectWritten(callEngine(), [
      ["Array(UInt8)", { type: "Buffer", data: [1, 2] }, "unhex('0102')"],
      ["Array(String)", "[1]", "'[1]'"],
    ]);
    const plain = plantedSqlEngine().engine;
    expectWritten(plain, [
      ["Array(Int32)", [1, 2], "'[1,2]'"],
      ["Map(String, Int32)", { k: 1 }, `'{"k":1}'`],
      ["Tuple(Int32, String)", [7, "x"], `'[7,"x"]'`],
    ]);
  });

  test("a non-finite in a float column under the engine's wrapper is written as the engine's non-finite literal", () => {
    expectWritten(callEngine(), [
      ["Nullable(Float64)", "NaN", "nan"],
      ["BFloat16", "-Infinity", "-inf"],
      ["Float64", "Infinity", "inf"],
      ["Nullable(String)", "NaN", "'NaN'"],
    ]);
  });

  test("a typed literal a package names beside the forms is asked first for a cell and for each element, then the forms, then the generic writer", () => {
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    const seen: (string | null)[] = [];
    // A Trino-like keyword literal for a double and a timestamp, and a refusal of a text in an array column; null for
    // every other cell, which the forms or the generic writer then write.
    const typed = (value: unknown, declared: string | null): string | { unwritable: string } | null => {
      seen.push(declared);
      const type = declared?.trim().toLowerCase();
      if (type === "double" && (value === "NaN" || value === "Infinity")) return `DOUBLE '${value}'`;
      if (type?.startsWith("timestamp") && typeof value === "string") return `TIMESTAMP '${value}'`;
      if (type?.startsWith("array(") && typeof value === "string") return { unwritable: "an array that is not a list" };
      return null;
    };
    const planted = plantedSqlEngine({
      functions: { [own]: typed },
      edit: (engine) => stating(engine, {}, { compositeLiterals: KEYWORD_FORMS, typedLiteral: own }),
    });
    const written = (declared: string, cell: unknown): string => {
      const answer = writeEngineSql(planted.record, {
        form: "export",
        format: "sql-insert",
        fields: ["a"],
        rows: [{ a: cell }],
        firstRow: 0,
        tabName: "t",
        columnTypes: { a: declared },
      });
      if (!("text" in answer)) throw new Error("Studio's server answered an export with no text.");
      return answer.text;
    };
    for (const [declared, cell, value] of [
      ["double", "NaN", "DOUBLE 'NaN'"],
      ["array(double)", ["NaN", 1.5], "ARRAY[DOUBLE 'NaN', 1.5]"],
      ["row(integer, timestamp(3))", [1, "2024-01-01 00:00:00.000"], "ROW(1, TIMESTAMP '2024-01-01 00:00:00.000')"],
      ["map(varchar, double)", { k: "Infinity" }, "MAP(ARRAY['k'], ARRAY[DOUBLE 'Infinity'])"],
      ["array(integer)", [1, 2], "ARRAY[1, 2]"],
      ["varchar", "x", "'x'"],
    ] as const) {
      expect([declared, written(declared, cell)]).toEqual([declared, `INSERT INTO t ("a") VALUES (${value});`]);
    }
    expect(written("array(integer)", "x")).toBe(
      `-- Row 1 skipped: column "a" holds an array that is not a list, which ${planted.record.id} has no literal for.`,
    );
    // The cell first, then each element under its own declared type, a container element included.
    seen.length = 0;
    written("array(array(double))", [["NaN"]]);
    expect(seen).toEqual(["array(array(double))", "array(double)", "double"]);
    expect(written("array(array(integer))", ["x"])).toBe(
      `-- Row 1 skipped: column "a" holds an array that is not a list, which ${planted.record.id} has no literal for.`,
    );
  });
});
