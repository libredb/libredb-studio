/**
 * The grammar compiler, `grammarFromFacts`: from a manifest's declared grammar facts, the `SqlGrammar` Studio's SQL
 * readers read, each fact at the reading its absence has left out, the script's empty terminated statements left out,
 * and each trailing limit clause compiled once. Studio composes every engine's grammar row with it, and a provider
 * package compiles its own manifest's facts with the same function. The facts here are planted, so no engine is named.
 */
import { describe, expect, test } from "bun:test";
import { ABSENT_READINGS } from "@libredb/provider-sdk/absent-readings";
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
  executingKeywords: [],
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
  executingKeywords: ["ANALYZE"],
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

  test("facts that leave the four confirm lists, the executing keywords and the completion words out compile to the grammar that states them empty, and completion words that state one list compile with the other empty", () => {
    const {
      confirmForms: _forms,
      confirmCodeForms: _codeForms,
      confirmFormsWhen: _formsWhen,
      confirmExemptForms: _exemptForms,
      executingKeywords: _executing,
      completionWords: _words,
      ...leftOut
    } = AT_ABSENT_READINGS;

    expect(grammarFromFacts(leftOut as GrammarFacts)).toEqual(grammarFromFacts(AT_ABSENT_READINGS));
    // One list stated: the other is compiled at its absent reading, so a reader of the compiled words reads both lists.
    expect(grammarFromFacts({ ...DECLARED, completionWords: { keywords: ["FINAL"] } }).completionWords).toEqual({
      keywords: ["FINAL"],
      functions: [],
    });
    expect(grammarFromFacts({ ...DECLARED, completionWords: { functions: ["NOW"] } }).completionWords).toEqual({
      keywords: [],
      functions: ["NOW"],
    });
  });

  test("a composed grammar is frozen through every list and record it holds, and shares none with its facts", () => {
    const facts: GrammarFacts = structuredClone({ ...DECLARED, confirmConfigKeys: ["search_path"] });
    const grammar = grammarFromFacts(facts);

    // Every list and record below the grammar's first level, walked to its leaves: each is frozen and none is a value
    // of the facts, so a function handed the grammar can write into nothing the confirmation gate reads.
    const factValues = new Set<unknown>();
    const collect = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      factValues.add(value);
      for (const item of Object.values(value)) collect(item);
    };
    collect(facts);
    const unfrozen: string[] = [];
    const shared: string[] = [];
    const walk = (value: unknown, path: string): void => {
      if (typeof value !== "object" || value === null || value instanceof RegExp) return;
      if (!Object.isFrozen(value)) unfrozen.push(path);
      if (factValues.has(value)) shared.push(path);
      for (const [key, item] of Object.entries(value)) walk(item, `${path}/${key}`);
    };
    walk(grammar, "");
    expect({ unfrozen, shared }).toEqual({ unfrozen: [], shared: [] });

    // A write into a list the gate reads fails, and the facts' own lists stay writable as the manifest holds them.
    const forms = grammar.confirmForms as unknown as string[][];
    const words = grammar.completionWords as unknown as { keywords: string[] };
    expect(() => forms.push(["DROP"])).toThrow(TypeError);
    expect(() => (forms[0] as string[]).push("ALL")).toThrow(TypeError);
    expect(() => words.keywords.push("ANY")).toThrow(TypeError);
    expect(grammar.confirmForms).toEqual([["ALTER", "SESSION"]]);
    ((facts.confirmForms as unknown as string[][])[0] as string[]).push("SET");
    expect(grammar.confirmForms).toEqual([["ALTER", "SESSION"]]);
  });

  test("each grammar list of the absent-readings table has the compiler's own absent reading", () => {
    // The table's reading of each member is the one the compiler leaves out: facts stating it compile as facts that
    // leave the member out (#3253).
    const lists = [
      "confirmForms",
      "confirmCodeForms",
      "confirmFormsWhen",
      "confirmExemptForms",
      "executingKeywords",
    ] as const;
    for (const list of lists) {
      const reading = ABSENT_READINGS[`engines[].sqlText.grammar.${list}`];
      const { [list]: _stated, ...leftOut } = DECLARED;
      expect([list, grammarFromFacts({ ...DECLARED, [list]: reading })]).toEqual([
        list,
        grammarFromFacts(leftOut as GrammarFacts),
      ]);
    }
    const words = {
      keywords: ABSENT_READINGS["engines[].sqlText.grammar.completionWords.keywords"],
      functions: ABSENT_READINGS["engines[].sqlText.grammar.completionWords.functions"],
    };
    const { completionWords: _words, ...noWords } = DECLARED;
    expect(ABSENT_READINGS["engines[].sqlText.grammar.completionWords"]).toBeNull();
    expect(grammarFromFacts({ ...DECLARED, completionWords: words })).toEqual(
      grammarFromFacts(noWords as GrammarFacts),
    );
  });
});
