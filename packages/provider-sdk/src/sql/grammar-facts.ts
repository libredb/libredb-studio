/**
 * The grammar compiler: from the grammar facts a manifest or one of Studio's engine declarations states
 * (`GrammarFacts`, one member per member of `SqlGrammar`), the `SqlGrammar` Studio's SQL readers read a statement's
 * structure with. Studio composes every engine's grammar row with it (src/lib/db/sql-grammar/index.ts), and a provider
 * package compiles its own manifest's facts with the same function, so both read one statement under one grammar.
 *
 * The compiler reads no row keyed by an engine: everything it knows is the reading each fact's absence has.
 */
import type { GrammarFacts } from "../manifest/manifest-types.generated";
import { canonicalJsonText } from "./canonical-json";
import type { SqlGrammar } from "./grammar";

/**
 * The reading each grammar fact a declaration must state has where `SqlGrammar` may leave it out: a declaration
 * states the fact at this reading, and the compiler leaves it out, as the readers default it. The three facts whose
 * absence is a reading no value of their type gives are null here. The script's `terminatedStatements` is left out
 * where it is empty, beside these. The four confirmation form lists, the executing keywords and the completion
 * words, which a declaration leaves out where it adds none, compile left out as stated at these readings; the module imports nothing outside its
 * directory, so it keeps its own readings, and a test holds each equal to the manifest's table of absent readings.
 */
/** The completion words of a grammar that adds none: both lists empty. */
const NO_COMPLETION_WORDS: NonNullable<SqlGrammar["completionWords"]> = Object.freeze({
  keywords: Object.freeze([]),
  functions: Object.freeze([]),
});

const ABSENT_READINGS: Readonly<Record<string, unknown>> = Object.freeze({
  tripleQuotedStrings: false,
  backtickBackslashEscapes: false,
  dollarTags: true,
  doubleQuoteBackslashEscapes: null,
  singleQuoteBackslashEscapes: null,
  rawStrings: false,
  hintsAreCode: false,
  lineCommentBackslashContinues: false,
  lineCommentEndsAtCarriageReturn: false,
  nonNumericRowBounds: Object.freeze([]),
  confirmForms: Object.freeze([]),
  confirmCodeForms: Object.freeze([]),
  confirmFormsWhen: Object.freeze([]),
  confirmExemptForms: Object.freeze([]),
  executingKeywords: Object.freeze([]),
  formatterLanguage: "postgresql",
  completionWords: NO_COMPLETION_WORDS,
  confirmConfigKeys: null,
  explainExecutesWithAnalyze: false,
});

/**
 * Whether `value`, the fact `fact` as a declaration states it, is the reading its absence has. Both are data the JSON
 * of a declaration holds, so their canonical text is compared (./canonical-json.ts): a record whatever its member
 * order, since Studio's browser catalog is that text parsed back with every record's members sorted, and a list in its
 * order.
 */
function atAbsentReading(fact: string, value: unknown): boolean {
  return (
    Object.hasOwn(ABSENT_READINGS, fact) &&
    canonicalJsonText(value, "grammar fact") === canonicalJsonText(ABSENT_READINGS[fact], "grammar fact")
  );
}

/**
 * `value`, a fact as a declaration states it, as a value the grammar may hold: a list or a record copied into a fresh
 * frozen one, through every list and record it holds, and anything else as it is. So a composed grammar shares nothing
 * writable with the facts it was read from, and a function Studio hands the grammar to can write into no list the
 * confirmation gate reads. A fact is JSON data a manifest states, so it holds no cycle; a `RegExp` is no fact (the
 * trailing limit clauses are compiled by `clausesOf`), and is left as it is, since a frozen one cannot move its
 * `lastIndex`.
 */
function frozenFact<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map((item: unknown) => frozenFact(item))) as T;
  if (typeof value === "object" && value !== null && !(value instanceof RegExp)) {
    return Object.freeze(
      Object.fromEntries(Object.entries(value).map(([key, item]: [string, unknown]) => [key, frozenFact(item)])),
    ) as T;
  }
  return value;
}

/** A declared script as the grammar reads it: its `terminatedStatements` left out where it is empty, frozen. */
function scriptOf(script: GrammarFacts["script"]): SqlGrammar["script"] {
  const { blocks, separatorLine, unit, terminatedStatements } = script;
  return frozenFact({
    blocks,
    separatorLine,
    unit,
    ...(terminatedStatements.length === 0 ? {} : { terminatedStatements }),
  });
}

/** The declared trailing limit clauses, each compiled from its source and flags, in a frozen list. */
function clausesOf(clauses: GrammarFacts["trailingLimitClauses"]): SqlGrammar["trailingLimitClauses"] {
  return Object.freeze(clauses.map(({ source, flags }) => new RegExp(source, flags)));
}

/**
 * Completion words a declaration states, with the list it leaves out at its absent reading, so a reader of the
 * compiled words reads both lists.
 */
function completionWordsOf(words: NonNullable<GrammarFacts["completionWords"]>): SqlGrammar["completionWords"] {
  return frozenFact({
    keywords: words.keywords ?? NO_COMPLETION_WORDS.keywords,
    functions: words.functions ?? NO_COMPLETION_WORDS.functions,
  });
}

/**
 * The grammar `facts` declare, in their member order: each fact at the reading its absence has left out, the script
 * and the clauses read by `scriptOf` and `clausesOf`, completion words with both lists (`completionWordsOf`), and every
 * other fact as declared; a fact the declaration leaves out is left out. The grammar is frozen through every list and
 * record it holds, each a fresh copy (`frozenFact`), so it shares nothing writable with `facts`. The facts are `GrammarFacts`, one
 * member per member of `SqlGrammar`, so the record built here is a `SqlGrammar`.
 *
 * @throws {SyntaxError} From the `RegExp` constructor, for a trailing limit clause whose source and flags do not
 * compile; the manifest validator refuses such a clause before a package's facts reach here.
 */
export function grammarFromFacts(facts: GrammarFacts): SqlGrammar {
  const grammar: Record<string, unknown> = {};
  for (const [fact, value] of Object.entries(facts)) {
    if (fact === "script") grammar.script = scriptOf(facts.script);
    else if (fact === "trailingLimitClauses") grammar.trailingLimitClauses = clausesOf(facts.trailingLimitClauses);
    else if (fact === "completionWords" && facts.completionWords !== undefined) {
      const words = completionWordsOf(facts.completionWords);
      if (!atAbsentReading(fact, words)) grammar.completionWords = words;
    } else if (!atAbsentReading(fact, value)) grammar[fact] = frozenFact(value);
  }
  return Object.freeze(grammar) as unknown as SqlGrammar;
}
