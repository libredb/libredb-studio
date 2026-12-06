/**
 * Studio's SQL grammar composition (docs/providers/CONTRACT.md, clause M-78): an engine's row from the SQL text its
 * declaration authors and Studio's grammar function table, `SQL_GRAMMAR_FUNCTIONS`, which binds each name a declaration
 * gives. A row holds no redaction: the query event log reads the engine record's grant of it, composed by
 * src/lib/db/sql-grammar/statement-redaction.ts with the same table.
 *
 * This file holds the composition itself: the absent readings left out, each clause compiled once, every level frozen,
 * and each name bound at its own slot or refused by name.
 */
import { describe, expect, test } from "bun:test";
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import { committedPackageEngineDeclaration } from "../../../helpers/committed-package-catalog";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { byCodeUnit, composeSqlGrammar, SQL_GRAMMAR_FUNCTIONS } from "@/lib/db/sql-grammar";

/**
 * LibreDB's SQL text as its provider package's committed manifest declares it, and its row composed by Studio's composer:
 * the subject of the cases below. Its generated row stood here before LibreDB, the last bundled engine, moved into its
 * provider package (#3182).
 */
const LIBREDB_TEXT = committedPackageEngineDeclaration("provider-libredb", "libredb")
  .sqlText as unknown as SqlTextEntry;
const LIBREDB_GRAMMAR = composeSqlGrammar("libredb", LIBREDB_TEXT, SQL_GRAMMAR_FUNCTIONS);

/** The facts every grammar states, which the composition never leaves out. */
const REQUIRED_FACTS = [
  "hash",
  "bracket",
  "blockComment",
  "alternateQuoting",
  "doubleSlashComment",
  "backslashAlwaysEscapes",
  "script",
  "trailingLimitClauses",
];

/**
 * LibreDB's entry with its grammar replaced by `grammar` over LibreDB's own. LibreDB rather than PostgreSQL, which
 * moved into its provider package (#3177): no other engine Studio bundles is free to stand in.
 */
function libredbWith(grammar: Partial<GrammarFacts>): SqlTextEntry {
  const libredb = LIBREDB_TEXT;
  return { ...libredb, grammar: { ...libredb.grammar, ...grammar } };
}

/** A trailing limit clause no bundled engine declares, planted on LibreDB's entry for the compile cases. */
const PLANTED_CLAUSE = { source: "\\s+WITH\\s+ACME\\s+HINT\\s*$", flags: "i" } as const;

/** Whether `value` is frozen with every object under it, a RegExp left as it is. */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null || value instanceof RegExp) return true;
  if (value instanceof Set) return Object.isFrozen(value);
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

describe("Studio's SQL grammar, composed from the declarations", () => {
  test("a composed row holds its declaration's SQL text and no redaction", () => {
    expect(Object.keys(LIBREDB_GRAMMAR)).toEqual(["grammar", "readsSqlText", "updateTarget", "completion"]);
    expect(LIBREDB_GRAMMAR.readsSqlText).toBe(LIBREDB_TEXT.readsSqlText);
    expect([...LIBREDB_GRAMMAR.updateTarget.extraQueryOpeners]).toEqual([
      ...LIBREDB_TEXT.updateTarget.extraQueryOpeners,
    ]);
    expect([...LIBREDB_GRAMMAR.updateTarget.extraSetOperators]).toEqual([
      ...LIBREDB_TEXT.updateTarget.extraSetOperators,
    ]);
    expect(LIBREDB_GRAMMAR.updateTarget.dashCommentNeedsSeparator).toBe(
      LIBREDB_TEXT.updateTarget.dashCommentNeedsSeparator,
    );
  });

  test("a grammar fact at the reading its absence has is left out, and every other fact is the declaration's", () => {
    const absent = composeSqlGrammar(
      "libredb",
      libredbWith({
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
        completionWords: { keywords: [], functions: [] },
        confirmConfigKeys: null,
        explainExecutesWithAnalyze: false,
      }),
      SQL_GRAMMAR_FUNCTIONS,
    );
    expect(Object.keys(absent.grammar)).toEqual(REQUIRED_FACTS);
    expect(absent.grammar.script).toEqual({ blocks: "none", separatorLine: null, unit: "statement" });
    expect(absent.grammar.trailingLimitClauses).toEqual([]);

    const stated: Partial<GrammarFacts> = {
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
      nonNumericRowBounds: ["ALL"],
      confirmForms: [["REPLACE", "INTO"]],
      confirmCodeForms: [{ prefix: "SYS" }],
      confirmFormsWhen: [{ form: ["ALTER", "TABLE"], when: "DROP" }],
      confirmExemptForms: [["DELETE", "FROM"]],
      formatterLanguage: "plsql",
      completionWords: { keywords: ["QUALIFY"], functions: [] },
      confirmConfigKeys: [],
      explainExecutesWithAnalyze: true,
    };
    const composed = composeSqlGrammar("libredb", libredbWith(stated), SQL_GRAMMAR_FUNCTIONS);
    const facts = Object.fromEntries(
      Object.entries(composed.grammar).filter(([fact]) => fact !== "trailingLimitClauses"),
    );
    expect<unknown>(facts).toEqual({
      hash: "comment-unless-operator",
      bracket: "quoted-identifier",
      blockComment: "flat",
      alternateQuoting: false,
      doubleSlashComment: false,
      backslashAlwaysEscapes: false,
      ...stated,
    });
    // The facts in the declaration's member order: a declaration stating them in another order composes in that order.
    const reordered = Object.fromEntries(Object.entries(LIBREDB_TEXT.grammar).reverse()) as GrammarFacts;
    const libredb = composeSqlGrammar("libredb", { ...LIBREDB_TEXT, grammar: reordered }, SQL_GRAMMAR_FUNCTIONS);
    expect(Object.keys(libredb.grammar)).toEqual([...Object.keys(LIBREDB_GRAMMAR.grammar)].reverse());
  });

  test("a fact at the reading its absence has is left out whatever order its members are stated in", () => {
    // The browser's catalog is its canonical text parsed back, so every record in it arrives with its members sorted.
    const sorted = JSON.parse(canonicalJsonText(LIBREDB_TEXT, "SQL text")) as SqlTextEntry;
    const composed = composeSqlGrammar("libredb", sorted, SQL_GRAMMAR_FUNCTIONS);
    expect(composed.grammar).toEqual(LIBREDB_GRAMMAR.grammar);
    expect(Object.hasOwn(composed.grammar, "completionWords")).toBe(
      Object.hasOwn(LIBREDB_GRAMMAR.grammar, "completionWords"),
    );
    // A record at its absent reading in another member order is left out, and one that states words is kept.
    const reversed = composeSqlGrammar(
      "libredb",
      libredbWith({ completionWords: { functions: [], keywords: [] } as GrammarFacts["completionWords"] }),
      SQL_GRAMMAR_FUNCTIONS,
    );
    expect(Object.hasOwn(reversed.grammar, "completionWords")).toBe(false);
    const words = composeSqlGrammar(
      "libredb",
      libredbWith({ completionWords: { functions: ["NOW"], keywords: [] } as GrammarFacts["completionWords"] }),
      SQL_GRAMMAR_FUNCTIONS,
    );
    expect(words.grammar.completionWords).toEqual({ functions: ["NOW"], keywords: [] });
  });

  test("each trailing limit clause is compiled once, when its row is composed", () => {
    const entry = libredbWith({ trailingLimitClauses: [PLANTED_CLAUSE] });
    const row = composeSqlGrammar("libredb", entry, SQL_GRAMMAR_FUNCTIONS);
    const clauses = row.grammar.trailingLimitClauses;
    expect(clauses.map((clause) => ({ source: clause.source, flags: clause.flags }))).toEqual([PLANTED_CLAUSE]);
    expect(clauses.every((clause) => clause instanceof RegExp)).toBe(true);
    // The same objects on every read, so the limiter's cache of anchored patterns compiles each once.
    expect(row.grammar.trailingLimitClauses[0]).toBe(clauses[0]);
    // The registry's resolution of a type to its composed row read the same objects until LibreDB, the last bundled
    // engine, moved into its provider package (#3182): a package record holds its own composed grammar (backlog PP398).
    // A composition compiles its own.
    const again = composeSqlGrammar("libredb", entry, SQL_GRAMMAR_FUNCTIONS);
    expect(again.grammar.trailingLimitClauses[0]).not.toBe(clauses[0]);
    expect(again.grammar.trailingLimitClauses[0]).toEqual(clauses[0]);
  });

  test("the rows, their grammars and their lists are frozen", () => {
    expect(frozenThrough(LIBREDB_GRAMMAR)).toBe(true);
    expect(Object.isFrozen(LIBREDB_GRAMMAR.grammar.trailingLimitClauses)).toBe(true);
    // A clause is a RegExp, left unfrozen: its lastIndex is the engine's to write.
    const planted = composeSqlGrammar(
      "libredb",
      libredbWith({ trailingLimitClauses: [PLANTED_CLAUSE] }),
      SQL_GRAMMAR_FUNCTIONS,
    );
    expect(Object.isFrozen(planted.grammar.trailingLimitClauses)).toBe(true);
    expect(Object.isFrozen(planted.grammar.trailingLimitClauses[0])).toBe(false);
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const libredb = LIBREDB_TEXT;
    expect(() =>
      composeSqlGrammar(
        "libredb",
        { ...libredb, completion: { ...libredb.completion, formatSegment: "formatSegment" } },
        SQL_GRAMMAR_FUNCTIONS,
      ),
    ).toThrow('libredb names the function "formatSegment", which Studio holds no function for.');
    expect(() =>
      composeSqlGrammar(
        "libredb",
        { ...libredb, completion: { formatSegment: "readQuotedQualifier", readQuotedQualifier: null } },
        SQL_GRAMMAR_FUNCTIONS,
      ),
    ).toThrow('libredb names the function "readQuotedQualifier", which Studio holds no function for.');
  });

  test("Studio's grammar function table binds no function at any slot", () => {
    expect(Object.keys(SQL_GRAMMAR_FUNCTIONS)).toEqual([
      "redactionReaders",
      "segmentFormatters",
      "quotedQualifierReaders",
    ]);
    // PostgreSQL's completion quoting was the table's last binding: it left with PostgreSQL for its provider package
    // (#3177), which names none, so the table binds no function now and every slot is empty.
    const bound = Object.values(SQL_GRAMMAR_FUNCTIONS).flatMap((slot) =>
      Object.entries(slot as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>).flatMap(
        ([id, functions]) => Object.entries(functions ?? {}).map(([name]) => ({ id, name })),
      ),
    );
    expect(bound).toEqual([]);
    expect(frozenThrough(SQL_GRAMMAR_FUNCTIONS)).toBe(true);
  });
});

describe("byCodeUnit", () => {
  test("byCodeUnit orders by UTF-16 code unit, not by locale, and holds equal names equal", () => {
    expect(byCodeUnit("Z", "a")).toBe(-1);
    expect(byCodeUnit("a", "Z")).toBe(1);
    expect(byCodeUnit("mysql", "mysql")).toBe(0);
  });
});
