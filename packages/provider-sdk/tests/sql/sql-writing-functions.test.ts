/**
 * Studio's shared SQL writing functions (docs/providers/CONTRACT.md, clause S-16): the SDK exports one function under
 * each name its vocabulary lists, and `binaryText`, the byte text the binary forms cut their hex from. Each case is
 * labelled by the function's vocabulary name; the expected text is what Studio's SQL writing writes today.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as sql from "@libredb/provider-sdk/sql";
import {
  binaryBinaryHex,
  binaryHexToRaw,
  binaryPgBytea,
  binaryStandardHex,
  binaryText,
  binaryTextBackslash,
  binaryUnhex,
  binaryZeroX,
  identifierBacktickBackslash,
  identifierBacktickDoubled,
  identifierBracket,
  identifierDoubleQuoted,
  literalBackslash,
  literalDoubleAndBackslash,
  literalStandard,
  literalUnicode,
  placeholderAtP,
  placeholderColon,
  placeholderDollar,
  placeholderQuestion,
  SHARED_SQL_WRITING_FUNCTIONS,
  unquoteBackslash,
  unquoteDoubleAndBackslash,
  unquoteStandard,
  unquoteUnicode,
} from "@libredb/provider-sdk/sql";

/** Every name the vocabulary lists, across its slots. */
const VOCABULARY = (Object.values(SHARED_SQL_WRITING_FUNCTIONS) as readonly (readonly string[])[]).flat();

/** Texts whose quotes and backslashes each literal form has to escape, an empty one and a non-ASCII one among them. */
const TEXTS = ["", "plain", "it's", "a\\b", "ends with \\", "\\'", "''", "line\nbreak", "çağı \u{1F600}"];

describe("the shared SQL writing functions", () => {
  test("the entry exports a function under every name the vocabulary lists, and no other function but the hash reader, the binary text, the declared column types collector, the span and word readers, the grammar compiler and its canonical JSON text, the statement splitter, the leading and operative keyword readers and the executed statement reader, the query prefix reader with its write screen, and the confirmation forms reader", () => {
    expect(VOCABULARY.length).toBe(23);
    const functions = Object.entries(sql)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect(functions).toEqual(
      [
        ...VOCABULARY,
        "binaryText",
        "canonicalJsonText",
        "declaredColumnTypes",
        "findCodeWord",
        "grammarFromFacts",
        "hasCodeCharacter",
        "hasLoneCarriageReturnInLineComment",
        "hasUnterminatedSpan",
        "hashRunIsAmbiguous",
        "indexCodeWords",
        "readSqlSpan",
        "readSqlWord",
        "spanGrammarOf",
        "ParenthesisedRuns",
        "countCodeStatements",
        "cteListRuns",
        "isMultiStatement",
        "readCteBodyWrite",
        "readExecutedStatement",
        "readLeadingKeyword",
        "readOperativeKeyword",
        "readOperativeKeywordAt",
        "splitCursorTargets",
        "splitExecutionUnits",
        "splitStatements",
        "unitIsModuleBody",
        "classifySelectPrefix",
        "hasDataModifyingStatement",
        "compileConfirmForms",
        "formInCode",
        "formOperates",
        "hasConfirmCodeForm",
      ].sort(),
    );
  });

  test("each literal writer writes its form, and its reader reads every written literal back to the text", () => {
    expect(literalStandard("it's a\\b")).toBe("'it''s a\\b'");
    expect(literalUnicode("it's a\\b")).toBe("N'it''s a\\b'");
    expect(literalDoubleAndBackslash("it's a\\b")).toBe("'it''s a\\\\b'");
    expect(literalBackslash("it's a\\b")).toBe("'it\\'s a\\\\b'");

    const pairs = [
      { name: "literalStandard", write: literalStandard, read: unquoteStandard },
      { name: "literalUnicode", write: literalUnicode, read: unquoteUnicode },
      { name: "literalDoubleAndBackslash", write: literalDoubleAndBackslash, read: unquoteDoubleAndBackslash },
      { name: "literalBackslash", write: literalBackslash, read: unquoteBackslash },
    ];
    for (const { name, write, read } of pairs) {
      for (const text of TEXTS) expect({ name, text, read: read(write(text)) }).toEqual({ name, text, read: text });
    }
  });

  test("a text that is not exactly one literal of its form reads as undefined", () => {
    const readers = { unquoteStandard, unquoteUnicode, unquoteDoubleAndBackslash, unquoteBackslash };
    for (const [name, read] of Object.entries(readers)) {
      for (const text of ["", "'", "plain", "'a' = 'b'", "'a'b", "'unclosed", "'ends with \\"]) {
        expect({ name, text, read: read(text) }).toEqual({ name, text, read: undefined });
      }
    }
    // The prefix is part of the one form that reads it, and a doubled quote is a quote only where the form doubles.
    expect(unquoteStandard("N'a'")).toBeUndefined();
    expect(unquoteUnicode("N'a'")).toBe("a");
    expect(unquoteBackslash("'a''b'")).toBeUndefined();
    expect(unquoteDoubleAndBackslash("'a\\nb'")).toBe("a\nb");
    expect(unquoteStandard("'a\\nb'")).toBe("a\\nb");
  });

  test("each identifier form escapes its own closing quote, so a name cannot end the quoted span", () => {
    expect(identifierDoubleQuoted('a"b\\c')).toBe('"a""b\\c"');
    expect(identifierBacktickDoubled("a`b\\c")).toBe("`a``b\\c`");
    expect(identifierBacktickBackslash("a`b\\c")).toBe("`a\\`b\\\\c`");
    expect(identifierBracket("a]b[c")).toBe("[a]]b[c]");
    expect(identifierDoubleQuoted("")).toBe('""');
  });

  test("each placeholder form writes the position its driver binds", () => {
    expect([1, 2, 10].map(placeholderDollar)).toEqual(["$1", "$2", "$10"]);
    expect([1, 2, 10].map(() => placeholderQuestion())).toEqual(["?", "?", "?"]);
    expect([1, 2, 10].map(placeholderColon)).toEqual([":1", ":2", ":10"]);
    expect([1, 2, 10].map(placeholderAtP)).toEqual(["@p1", "@p2", "@p10"]);
  });

  test("each binary literal form writes the bytes and the empty value, in the hex binaryText writes", () => {
    const bytes = Uint8Array.from([0x00, 0x01, 0x0a, 0xff]);
    const empty = new Uint8Array();
    expect(binaryText(bytes)).toBe("\\x00010aff");
    expect(binaryText(empty)).toBe("\\x");
    const forms = [
      { name: "binaryStandardHex", write: binaryStandardHex, full: "X'00010aff'", none: "X''" },
      { name: "binaryZeroX", write: binaryZeroX, full: "0x00010aff", none: "0x" },
      { name: "binaryBinaryHex", write: binaryBinaryHex, full: "BX'00010aff'", none: "BX''" },
      { name: "binaryPgBytea", write: binaryPgBytea, full: "'\\x00010aff'::bytea", none: "'\\x'::bytea" },
      { name: "binaryHexToRaw", write: binaryHexToRaw, full: "HEXTORAW('00010aff')", none: "HEXTORAW('')" },
      { name: "binaryUnhex", write: binaryUnhex, full: "unhex('00010aff')", none: "unhex('')" },
      { name: "binaryTextBackslash", write: binaryTextBackslash, full: "'\\\\x00010aff'", none: "'\\\\x'" },
    ];
    expect(forms.map(({ name }) => name).sort()).toEqual([...SHARED_SQL_WRITING_FUNCTIONS.binaryLiteral].sort());
    for (const { name, write, full, none } of forms) {
      expect({ name, full: write(bytes), none: write(empty) }).toEqual({ name, full, none });
    }
  });

  test("the package root exports each shared SQL writing function", () => {
    for (const name of [...VOCABULARY, "binaryText"]) {
      const same = (packageRoot as Record<string, unknown>)[name] === (sql as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
  });
});
