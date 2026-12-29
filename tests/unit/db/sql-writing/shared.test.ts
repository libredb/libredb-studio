import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import {
  asBytes as exportSharedAsBytes,
  binaryBinaryHex,
  binaryHexToRaw,
  binaryPgBytea,
  binaryStandardHex,
  binaryUnhex,
  binaryZeroX,
  jsonText as exportSharedJsonText,
  splitArguments,
} from "@/lib/db/sql-writing/export-shared";
import {
  BARE_TYPE_FAMILY,
  EXACT_DECIMAL_TYPE_NAMES,
  EXACT_NUMERIC_TYPE,
  FLOAT_TYPE,
  FLOAT64_TYPE_NAMES,
  firstWord,
  INSTANT_TYPE_NAMES,
  identifierBacktickDoubled,
  identifierBracket,
  identifierDoubleQuoted,
  literalDoubleAndBackslash,
  literalStandard,
  literalUnicode,
  NO_BARE_SPELLING,
  NO_TYPE_WRAPPER,
  NOTHING_STANDS_ALONE,
  NULL_NON_FINITE,
  placeholderAtP,
  STANDARD_DDL_TYPES,
  STANDARD_TYPE_VOCABULARY,
  unquoteDoubleAndBackslash,
  unquoteStandard,
  unquoteUnicode,
  unwrappedType,
} from "@/lib/db/sql-writing/shared";
import type { ExportSpec } from "@/lib/db/sql-writing/types";
import { asBytes } from "@/lib/export/binary";
import { jsonText } from "@/lib/export/json";
import { buildResultExport } from "@/lib/export/result-export";
import { quoteIdentifier } from "@/lib/sql/identifier";
import { quoteLiteral, unquoteLiteral } from "@/lib/sql/values";
import { IDENTIFIER_NAMES, LITERAL_VALUES, RAW_LITERALS } from "./fixtures";
import { generatorEngine } from "../../../helpers/generator-engine";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { withSqlWritingFacts } from "../../../helpers/package-catalog";

/**
 * Each shared building block answers what today's public function answers for one engine
 * of that form, over the golden fixture values, so an engine module that imports one by
 * name inherits today's output and nothing else.
 */
// The standard form is the no-connection writer's: LibreDB's legacy row, its other subject, left with its move into its
// provider package (#3182), whose manifest names the shared function (backlog PP398).
const LITERALS: ReadonlyArray<
  readonly [string | undefined, (text: string) => string, (literal: string) => string | undefined]
> = [[undefined, literalStandard, unquoteStandard]];

// literalDoubleAndBackslash and unquoteDoubleAndBackslash have no bundled engine since MySQL's move to its provider
// package, which states them as data; the provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql) hold their answers.

// literalBackslash, unquoteBackslash and binaryTextBackslash have no bundled engine since Couchbase's and BigQuery's
// moves to their provider packages, which state them as data; the provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql)
// hold their answers.

// identifierBacktickBackslash has no bundled engine since BigQuery's move to its provider package, which states it as
// data; the provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql) hold its answers.
// Double quoting is the no-connection writer's, as the standard form above (#3182).
const IDENTIFIERS: ReadonlyArray<readonly [string | undefined, (name: string) => string]> = [
  [undefined, identifierDoubleQuoted],
];

// identifierBacktickDoubled has no bundled engine since MySQL's move to its provider package, which states it as data;
// the provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql) hold its answers.

// placeholderColon has no bundled engine since Oracle's move to its provider package, which states it as data; the
// provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql) hold its answers.
// placeholderDollar has no bundled engine since PostgreSQL's move to its provider package (#3177), and placeholderQuestion
// none since DuckDB's, each stating it as data; the provider SDK's own tests (libredb-studio-plugins/sdk/tests/sql) hold their
// answers, and no legacy engine is left to bind a positional placeholder (backlog PP398).

describe("SQL writing shared building blocks", () => {
  for (const [engine, escape, unescape] of LITERALS) {
    test(`${escape.name} and ${unescape.name} answer as ${engine ?? "no connection"} does today`, () => {
      for (const value of LITERAL_VALUES) {
        const quoted = quoteLiteral(value, engine);
        expect(escape(value)).toBe(quoted);
        expect(unescape(escape(value))).toBe(unquoteLiteral(quoted, engine));
      }
      for (const raw of RAW_LITERALS) {
        expect(unescape(raw)).toBe(unquoteLiteral(raw, engine));
      }
    });
  }

  for (const [engine, quote] of IDENTIFIERS) {
    test(`${quote.name} answers as ${engine ?? "no connection"} does today`, () => {
      for (const name of IDENTIFIER_NAMES) {
        expect(quote(name)).toBe(quoteIdentifier(name, engine));
      }
    });
  }

  // The forms no engine Studio bundles writes since SQL Server moved into its provider package, which states them by
  // these names: each held to the text SQL Server's writers answered.
  test("literalUnicode and unquoteUnicode write and read an N-prefixed literal, the quote doubled", () => {
    expect(literalUnicode("Müşteri")).toBe("N'Müşteri'");
    expect(literalUnicode("O'Brien")).toBe("N'O''Brien'");
    expect(literalUnicode("a\\b")).toBe("N'a\\b'");
    expect(unquoteUnicode("N'it''s'")).toBe("it's");
    expect(unquoteUnicode("'abc'")).toBe("abc");
    for (const value of LITERAL_VALUES) expect(unquoteUnicode(literalUnicode(value))).toBe(value);
  });

  test("identifierBracket brackets a name and doubles its close bracket", () => {
    expect(identifierBracket("name")).toBe("[name]");
    expect(identifierBracket("a]b")).toBe("[a]]b]");
    expect(identifierBracket("x = 1; DELETE FROM users; --")).toBe("[x = 1; DELETE FROM users; --]");
  });

  test("placeholderAtP names each position @p", () => {
    expect(placeholderAtP(1)).toBe("@p1");
    expect(placeholderAtP(2)).toBe("@p2");
  });

  test("the inline edit type-name sets hold today's words", () => {
    expect([...INSTANT_TYPE_NAMES].sort()).toEqual([
      "date",
      "date32",
      "datetime",
      "datetime2",
      "datetime64",
      "datetimeoffset",
      "smalldatetime",
      "timestamp",
      "timestamptz",
    ]);
    expect([...FLOAT64_TYPE_NAMES].sort()).toEqual(["binary_double", "double", "float64", "float8"]);
    expect([...EXACT_DECIMAL_TYPE_NAMES].sort()).toEqual([
      "dec",
      "decimal",
      "money",
      "number",
      "numeric",
      "smallmoney",
    ]);
  });

  test("unwrappedType lowers the type and takes off each wrapper the engine declares, and no other", () => {
    const declared = /^\s*(?:Opt|Enc)\((.*)\)\s*$/;
    expect(unwrappedType(" Opt(Stamp64(6, 'UTC')) ", declared)).toBe("stamp64(6, 'utc')");
    expect(unwrappedType("Enc(Opt(Text))", declared)).toBe("text");
    expect(unwrappedType("Nullable(String)", declared)).toBe("nullable(string)");
    expect(unwrappedType(" Opt(Text) ", NO_TYPE_WRAPPER)).toBe("opt(text)");
  });

  test("firstWord reads the first word with its parameters off", () => {
    expect(firstWord("datetime64(6, 'utc')")).toBe("datetime64");
    expect(firstWord("timestamp(3) with time zone")).toBe("timestamp");
    expect(firstWord("character varying")).toBe("character");
  });
});

/**
 * One engine of each binary literal form, a bundled engine by its id or, for `binaryUnhex` and `binaryZeroX`, which no
 * bundled engine states, a planted SQL package engine stating it, each with the label its title prints and the literal it writes for `BYTES` and for no bytes.
 */
const BYTES = new Uint8Array([0x01, 0x02, 0xde, 0xad, 0xbe, 0xef]);
const NO_BYTES = new Uint8Array([]);

/** The bundled engine `dialect` as the page's catalog serves it, labelled as its title prints it. */
const bundled = (dialect: string): readonly [string, () => ClientEngine] => [
  `${dialect} writes today`,
  () => generatorEngine(dialect),
];

/** A planted SQL package engine stating `binaryLiteral` as its binary literal. */
const stating = (binaryLiteral: string): readonly [string, () => ClientEngine] => [
  "a package engine stating it writes",
  () =>
    plantedSqlEngine({
      edit: (engine) => {
        withSqlWritingFacts(engine).export.binaryLiteral = binaryLiteral;
      },
    }).engine,
];

const BINARY_FORMS: ReadonlyArray<
  readonly [readonly [string, () => ClientEngine], (bytes: Uint8Array) => string, string, string]
> = [
  [stating("binaryPgBytea"), binaryPgBytea, "'\\x0102deadbeef'::bytea", "'\\x'::bytea"],
  [stating("binaryZeroX"), binaryZeroX, "0x0102deadbeef", "0x"],
  [stating("binaryBinaryHex"), binaryBinaryHex, "BX'0102deadbeef'", "BX''"],
  [stating("binaryHexToRaw"), binaryHexToRaw, "HEXTORAW('0102deadbeef')", "HEXTORAW('')"],
  [stating("binaryUnhex"), binaryUnhex, "unhex('0102deadbeef')", "unhex('')"],
  [stating("binaryStandardHex"), binaryStandardHex, "X'0102deadbeef'", "X''"],
];

/** The literal today's INSERT export writes for a one-cell binary row on `engine`. */
function exportedBinary(engine: ClientEngine, bytes: Uint8Array): string | undefined {
  const { content } = buildResultExport("sql-insert", {
    rows: [{ b: bytes }],
    fields: ["b"],
    tabName: "t",
    engine,
  });
  return /VALUES \((.*)\);$/.exec(content)?.[1];
}

describe("SQL export shared building blocks", () => {
  for (const [[label, engineOf], write, full, empty] of BINARY_FORMS) {
    test(`${write.name} writes what ${label}`, () => {
      const engine = engineOf();
      expect(write(BYTES)).toBe(full);
      expect(write(NO_BYTES)).toBe(empty);
      expect(write(BYTES)).toBe(exportedBinary(engine, BYTES) as string);
      expect(write(NO_BYTES)).toBe(exportedBinary(engine, NO_BYTES) as string);
    });
  }

  test("the default tables hold today's values", () => {
    expect(STANDARD_DDL_TYPES).toEqual({
      text: "TEXT",
      integer: "BIGINT",
      numeric: "DOUBLE PRECISION",
      boolean: "BOOLEAN",
      timestamp: "TIMESTAMP",
      binary: "BLOB",
    });
    expect(NULL_NON_FINITE).toEqual({ NaN: "NULL", Infinity: "NULL", "-Infinity": "NULL" });
    expect(NOTHING_STANDS_ALONE).toEqual([]);
    expect(NO_BARE_SPELLING).toEqual({});
  });

  test("the standard type vocabulary is the four shared patterns", () => {
    expect(STANDARD_TYPE_VOCABULARY.bareTypeFamily).toBe(BARE_TYPE_FAMILY);
    expect(STANDARD_TYPE_VOCABULARY.floatType).toBe(FLOAT_TYPE);
    expect(STANDARD_TYPE_VOCABULARY.exactNumericType).toBe(EXACT_NUMERIC_TYPE);
    expect(STANDARD_TYPE_VOCABULARY.numericWrapper).toBe(NO_TYPE_WRAPPER);
  });

  test("the type vocabulary patterns read today's spellings", () => {
    expect(FLOAT_TYPE.test("binary_double")).toBe(true);
    expect(EXACT_NUMERIC_TYPE.test("decfloat")).toBe(true);
    expect(NO_TYPE_WRAPPER.exec("Nullable(Float64)")).toBeNull();
    expect(NO_TYPE_WRAPPER.exec("")).toBeNull();
  });

  test("the shared patterns fill an export spec's type vocabulary", () => {
    const vocabulary: ExportSpec["typeVocabulary"] = {
      bareTypeFamily: BARE_TYPE_FAMILY,
      floatType: FLOAT_TYPE,
      exactNumericType: EXACT_NUMERIC_TYPE,
      numericWrapper: NO_TYPE_WRAPPER,
    };
    expect(Object.keys(vocabulary.bareTypeFamily)).toHaveLength(42);
    expect(vocabulary.bareTypeFamily.varchar2).toBe("text");
    expect(vocabulary.bareTypeFamily.bytea).toBe("binary");
    expect(vocabulary.bareTypeFamily.money).toBe("numeric");
    expect(vocabulary.bareTypeFamily.datetimeoffset).toBe("timestamp");
    expect(vocabulary.bareTypeFamily.year).toBe("integer");
    expect(Object.hasOwn(vocabulary.bareTypeFamily, "bit")).toBe(false);
  });

  test("splitArguments splits at top-level commas only", () => {
    expect(splitArguments("'a,b' = 1, map<int, set<text>>, \"x,y\" INTEGER")).toEqual([
      "'a,b' = 1",
      "map<int, set<text>>",
      '"x,y" INTEGER',
    ]);
  });

  test("the export modules re-export the leaf's helpers rather than copies", () => {
    expect(jsonText).toBe(exportSharedJsonText);
    expect(asBytes).toBe(exportSharedAsBytes);
  });
});
