/**
 * The grammar compiler, `grammarFromFacts`: from a manifest's declared grammar facts, the `SqlGrammar` Studio's SQL
 * readers read, each fact at the reading its absence has left out, the script's empty terminated statements left out,
 * and each trailing limit clause compiled once. Studio composes every engine's grammar row with it, and a provider
 * package compiles its own manifest's facts with the same function. The facts here are planted, so no engine is named.
 */
import { describe, expect, test } from "bun:test";
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts } from "@libredb/provider-sdk/sql";

/** Facts stating every fact the grammar may leave out at the reading its absence has, members in schema order. */
const AT_ABSENT_READINGS: GrammarFacts = {
  hash: "code",
  bracket: "subscript",
  blockComment: "nesting",
  alternateQuoting: false,
  doubleSlashComment: false,
  backslashAlwaysEscapes: false,
  tripleQuotedStrings: false,
  backtickBackslashEscapes: false,
  dollarTags: true,
  doubleQuoteBackslashEscapes: null,
  singleQuoteBackslashEscapes: null,
  rawStrings: false,
  hintsAreCode: false,
  lineCommentBackslashContinues: false,
  lineCommentEndsAtCarriageReturn: false,
  script: { blocks: "none", separatorLine: null, unit: "statement", terminatedStatements: [] },
  trailingLimitClauses: [],
  nonNumericRowBounds: [],
  confirmForms: [],
  confirmCodeForms: [],
  confirmFormsWhen: [],
  confirmExemptForms: [],
  formatterLanguage: "postgresql",
  // Another member order than the absent reading's: the comparison is by canonical text.
  completionWords: { functions: [], keywords: [] },
  confirmConfigKeys: null,
  explainExecutesWithAnalyze: false,
};

/** Facts stating every fact at a reading other than its absent one. */
const DECLARED: GrammarFacts = {
  hash: "comment",
  bracket: "quoted-identifier",
  blockComment: "flat",
  alternateQuoting: true,
  doubleSlashComment: true,
  backslashAlwaysEscapes: true,
  tripleQuotedStrings: true,
  backtickBackslashEscapes: true,
  dollarTags: false,
  doubleQuoteBackslashEscapes: false,
  singleQuoteBackslashEscapes: true,
  rawStrings: true,
  hintsAreCode: true,
  lineCommentBackslashContinues: true,
  lineCommentEndsAtCarriageReturn: true,
  script: { blocks: "pl-sql", separatorLine: "/", unit: "batch", terminatedStatements: ["BEGIN"] },
  trailingLimitClauses: [{ source: "\\s+SETTINGS\\s+\\w+\\s*$", flags: "i" }],
  nonNumericRowBounds: ["ALL"],
  confirmForms: [["ALTER", "SESSION"]],
  confirmCodeForms: [{ prefix: "sp_" }],
  confirmFormsWhen: [{ form: ["ALTER", "TABLE"], when: "DROP" }],
  confirmExemptForms: [["DELETE", "FROM", "TEMP"]],
  formatterLanguage: "plsql",
  completionWords: { keywords: ["FINAL"], functions: [] },
  confirmConfigKeys: [],
  explainExecutesWithAnalyze: true,
};

describe("grammarFromFacts", () => {
  test("a grammar compiled from facts states each fact at its declared reading and leaves out each at its absent reading", () => {
    const absent = grammarFromFacts(AT_ABSENT_READINGS);
    expect(Object.keys(absent)).toEqual([
      "hash",
      "bracket",
      "blockComment",
      "alternateQuoting",
      "doubleSlashComment",
      "backslashAlwaysEscapes",
      "script",
      "trailingLimitClauses",
    ]);
    expect(absent).toEqual({
      hash: "code",
      bracket: "subscript",
      blockComment: "nesting",
      alternateQuoting: false,
      doubleSlashComment: false,
      backslashAlwaysEscapes: false,
      script: { blocks: "none", separatorLine: null, unit: "statement" },
      trailingLimitClauses: [],
    });
    expect(Object.isFrozen(absent)).toBe(true);
    expect(Object.isFrozen(absent.script)).toBe(true);

    const declared = grammarFromFacts(DECLARED);
    expect(Object.keys(declared)).toEqual(Object.keys(DECLARED));
    // Every fact but the clauses, which are compiled (the next test), is stated as declared.
    const statedAsDeclared = (record: object): Record<string, unknown> =>
      Object.fromEntries(Object.entries(record).filter(([fact]) => fact !== "trailingLimitClauses"));
    expect(statedAsDeclared(declared)).toEqual(statedAsDeclared(DECLARED));
    expect(declared.trailingLimitClauses).toHaveLength(1);
    expect(Object.isFrozen(declared.script)).toBe(true);
  });

  test("a trailing limit clause is compiled from its source and flags into a frozen list", () => {
    const facts: GrammarFacts = {
      ...AT_ABSENT_READINGS,
      trailingLimitClauses: [
        { source: "\\s+SETTINGS\\s+\\w+\\s*$", flags: "i" },
        { source: "\\s+FORMAT\\s+\\p{L}+\\s*$", flags: "iu" },
      ],
    };

    const clauses = grammarFromFacts(facts).trailingLimitClauses;

    expect(clauses.map((clause) => [clause instanceof RegExp, clause.source, clause.flags])).toEqual([
      [true, "\\s+SETTINGS\\s+\\w+\\s*$", "i"],
      [true, "\\s+FORMAT\\s+\\p{L}+\\s*$", "iu"],
    ]);
    expect(clauses[0]?.test("SELECT 1 settings x")).toBe(true);
    expect(clauses[1]?.test("SELECT 1 FORMAT Ünicode")).toBe(true);
    expect(Object.isFrozen(clauses)).toBe(true);
  });
});
