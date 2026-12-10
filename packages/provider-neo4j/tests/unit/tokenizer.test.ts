/**
 * Cypher's editor tokenizer stated as data: the neo4j engine's `editor.language.tokenizerData`, read by the SDK's
 * tokenizer and compared code unit by code unit with the package's lexer (`tokenizeCypherLine`), drawn as Studio's
 * legacy tokens provider drew it, through its `tokenType` (tests/helpers/legacy-tokens.ts). The lexer is the package's
 * own, so the legacy drawing needs no frozen capture.
 *
 * The data reads Cypher as the lexer does, and its main states are what the completion reads (completions.test.ts):
 * `code`, `node` and `rel`, the text inside the last parenthesis or bracket opened, `label` and `reltype`, a name a
 * colon or a bar begins there, `dot`, a property a dot begins, and `call` and `show`, a procedure name or a form after
 * CALL or SHOW. Four nested states read what goes on across a line end: a single-quoted string, a double-quoted
 * string, a backtick name or parameter, and a block comment, each popping back to the main state it was opened in.
 *
 * Every difference over the corpus is of a class below, counted rather than listed run by run (the neo4j/editorGrammar
 * answer change row). No class touches what runs: the read policy and the agent reader read the text through the
 * lexer, and the tokenizer only colours the editor's text.
 *
 * The corpus is every text of the Cypher corpus (tests/fixtures/cypher-corpus.ts), the texts of Studio's legacy Cypher
 * language test (tests/unit/editor/cypher-language.test.ts at 99045ca7a, which this file replaces), and the edge texts
 * below, one or more for each rule of the data and each class. The titles of that test are kept over the data, each
 * restated where the data draws otherwise; how Studio registers the language under its id and configures its comments
 * and brackets is Studio's to hold.
 */
import { describe, expect, test } from "bun:test";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
  tokenizerStatesEqual,
  traceEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { CYPHER_KEYWORDS, type CypherToken } from "../../src/lexer";
import { CYPHER_CORPUS } from "../fixtures/cypher-corpus";
import {
  type DifferenceClass,
  type DifferenceRow,
  differenceClassRefusals,
  type LineStart,
  lineStarts,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/legacy-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const stated = engine?.editor.language.tokenizerData;
if (stated === undefined) throw new Error("The neo4j engine states no editor.language.tokenizerData.");
const GRAMMAR: EditorTokenizer = stated;
const COMPILED = compileTokenizer(GRAMMAR);

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** The texts of Studio's legacy Cypher language test. */
const LEGACY_LANGUAGE_TEXTS: readonly string[] = [
  "MATCH (n:`L`)-[r]->(m) WHERE n.x = 'a' AND m.y > 1.5 RETURN $p, count // c",
  "match (n) return n",
  "RETURN 'open\nstill' AS s",
  "MATCH (n:`x\n\ny`) RETURN n",
];

/** One text or more for each rule of the data and each class, every character past ASCII written as an escape. */
const EDGE_TEXTS: readonly string[] = [
  // numbers, a radix prefix in either case among them
  "RETURN 0x1F, 0X1F, 0o17, 0O17, 1e5, 1E5, .5, 1.5e-3, 007, 1_000, 0xg",
  // CALL and SHOW, and words that only begin with them
  "RETURN call\u00e9, show\u00e9, call_x, CALLx, caller",
  "CALL db.labels() YIELD label RETURN label",
  "SHOW INDEXES YIELD name",
  // letters, spaces and marks past ASCII
  "RETURN \u00e9t\u00e9 + \u015eehir, x\u00a0y, a\u2028b, \ud83d\ude00, \u2026, \u00b5",
  // backtick names, a doubled backtick among them, and across lines
  "RETURN `a``b`, `a```, ``, `x``\n``y`",
  "RETURN `open\nmore``\nend` AS x",
  // strings: escapes, a trailing backslash, and across lines
  "RETURN 'ends in a backslash\\\nnext' AS s",
  "RETURN \"double \\\" quote\", 'it\\'s'",
  'RETURN "open\nmore" AS x',
  // parameters, a backticked one across lines
  "RETURN $`param\nname`, $1, $, $`x`",
  // comments
  "/* block\n spanning */ RETURN 1 /* x * y */",
  "RETURN 1 // line comment\nRETURN 2",
  "RETURN /* open",
  // patterns, maps, operators and the two-character marks
  "MATCH (a)<-[:R|S*1..3]-(b) WHERE a.x <> b.y AND a.x =~ 'x.*' RETURN a{.name}",
  "RETURN 1 @ 2 ? 3 ! 4 ^ 5 % 6",
  "SET n.x += 1",
  // line endings and blanks
  "MATCH (n)\r\nRETURN n\rLIMIT 1",
  "",
  "\n\n",
];

const CORPUS: readonly string[] = [
  ...new Set([...CYPHER_CORPUS.map((entry) => entry.text), ...LEGACY_LANGUAGE_TEXTS, ...EDGE_TEXTS]),
];

/** The lexer token of `start`'s line that covers `offset`. */
function tokenAt(start: LineStart, offset: number): CypherToken | undefined {
  return start.tokens.find((token) => token.start <= offset && offset < token.end);
}

/** A class with the rule that says whether a run is its own. */
interface Classified extends DifferenceClass {
  readonly owns: (row: DifferenceRow, starts: readonly LineStart[]) => boolean;
}

const runText = (row: DifferenceRow, starts: readonly LineStart[]) =>
  (starts[row.line] as LineStart).line.slice(row.offset, row.offset + row.length);

const CLASSES: readonly Classified[] = [
  {
    id: "delimiter-plain",
    legacy: "delimiter",
    declared: "plain",
    why: "The legacy provider drew a bracket, a comma, a dot, a colon and a semicolon as Monaco's delimiter token, which the SDK's closed token vocabulary does not hold, so the data draws them plain. Studio's themes state no delimiter rule, so the legacy editor drew them in the base theme's delimiter colour, the foreground in the light theme.",
    removedBy: "token vocabulary",
    runs: 259,
    owns: (row, starts) =>
      row.legacy === "delimiter" && row.declared === "plain" && /^[()[\]{},.:;]+$/.test(runText(row, starts)),
  },
  {
    id: "quoted-identifier",
    legacy: "identifier.quoted",
    declared: "identifier",
    why: "The legacy provider drew a backtick name as Monaco's identifier.quoted token, which the SDK's closed token vocabulary does not hold, so the data draws it as an identifier. Studio's themes colour the two alike.",
    removedBy: "token vocabulary",
    runs: 29,
    owns: (row) => row.legacy === "identifier.quoted" && row.declared === "identifier",
  },
  {
    id: "parameter-identifier",
    legacy: "variable",
    declared: "identifier",
    why: "The legacy provider drew a parameter as Monaco's variable token, which the SDK's closed token vocabulary does not hold, so the data draws it as an identifier. The read policy refuses every parameter.",
    removedBy: "token vocabulary",
    runs: 9,
    owns: (row) => row.legacy === "variable" && row.declared === "identifier",
  },
  {
    id: "upper-case-radix",
    legacy: "identifier",
    declared: "number",
    why: "The lexer reads a hex or octal prefix in lower case only, so 0X1F is the number 0 and the name X1F; the data reads its patterns without regard to case, as its keywords are read, so it draws the whole as a number. Neo4j refuses the upper-case prefix.",
    removedBy: "case per rule",
    runs: 2,
    owns: (row, starts) => {
      const start = starts[row.line] as LineStart;
      const before = start.line.slice(0, row.offset);
      return (
        row.legacy === "identifier" &&
        row.declared === "number" &&
        /0$/.test(before) &&
        /^[XO]/.test(runText(row, starts))
      );
    },
  },
  {
    id: "keyword-before-non-ascii",
    legacy: "identifier",
    declared: "keyword",
    why: "CALL and SHOW are read with an ASCII word boundary after them, so a word that runs on past them in a letter outside ASCII draws their four letters as the keyword; the lexer reads the whole word as one name.",
    removedBy: "unicode classes",
    runs: 2,
    owns: (row, starts) => {
      const token = tokenAt(starts[row.line] as LineStart, row.offset);
      return (
        row.legacy === "identifier" &&
        row.declared === "keyword" &&
        /^(call|show)$/i.test(runText(row, starts)) &&
        token?.kind === "word" &&
        /[^\x00-\x7f]/.test(token.text)
      );
    },
  },
  {
    id: "non-ascii-mark",
    legacy: "operator",
    declared: "identifier",
    why: "The data reads every character outside ASCII that is not white space as a letter, since its patterns cannot tell a letter outside ASCII from a mark; the lexer reads a mark, an emoji or a symbol outside ASCII as a character no token begins with, drawn as an operator. The read policy refuses the text.",
    removedBy: "unicode classes",
    runs: 2,
    owns: (row, starts) =>
      row.legacy === "operator" && row.declared === "identifier" && /^[^\x00-\x7f]+$/.test(runText(row, starts)),
  },
];

/** Every difference over the corpus, each with the first class that owns it, or none. */
const CLASSIFIED: readonly { row: DifferenceRow; owner: string | undefined }[] = CORPUS.flatMap((text) => {
  const starts = lineStarts(GRAMMAR, text);
  return tokenDifferences([text], lexerLineTokens, (one) => grammarLineTokens(GRAMMAR, one)).map((row) => ({
    row,
    owner: CLASSES.find((entry) => entry.owns(row, starts))?.id,
  }));
});

/** Every token name a rule of `tokenizer` states. */
function statedTokens(tokenizer: EditorTokenizer): string[] {
  const tokens = new Set<string>();
  for (const state of tokenizer.states) {
    for (const rule of state.rules) {
      tokens.add(rule.token);
      for (const word of rule.words ?? []) tokens.add(word.token);
    }
  }
  return [...tokens].sort();
}

/** The data's token of each piece of one line read from `state`, whitespace dropped, with the state it ends in. */
function drawn(line: string, state: TokenizerLineState = INITIAL_TOKENIZER_STATE) {
  const read = tokenizeEditorLine(COMPILED, line, state);
  return {
    tokens: read.tokens.filter((token, index) => {
      const end = read.tokens[index + 1]?.start ?? line.length;
      return token.token !== "plain" || line.slice(token.start, end).trim() !== "";
    }),
    state: read.state,
  };
}

/** The name of a tokenizer state by its index, or null. */
const stateName = (index: number | null) => (index === null ? null : (GRAMMAR.states[index]?.name as string));

describe("Cypher's tokenizer stated as data", () => {
  test("Cypher's tokenizer draws its corpus as the package's lexer does, but for the listed classes", () => {
    const unowned = CLASSIFIED.filter(({ owner }) => owner === undefined);
    expect(unowned.map(({ row }) => row)).toEqual([]);
  });

  test("every class is named, explained and counted, and the corpus holds a run of each", () => {
    expect(differenceClassRefusals(CLASSES, TOKEN_NAMES)).toEqual([]);
    const counted = CLASSES.map(({ id }) => ({ id, runs: CLASSIFIED.filter(({ owner }) => owner === id).length }));
    expect(counted).toEqual(CLASSES.map(({ id, runs }) => ({ id, runs })));
    // The three token vocabulary classes: a delimiter drawn plain, a quoted name and a parameter drawn as identifiers.
    for (const name of ["delimiter", "identifier.quoted", "variable"]) expect(TOKEN_NAMES).not.toContain(name);
  });

  test("the corpus draws every token, word list and state the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    const tokens = new Set<string>();
    const states = new Set<string>();
    for (const text of CORPUS) {
      let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
      for (const line of text.split(/\r\n|\r|\n/)) {
        const read = traceEditorLine(COMPILED, line, state);
        for (const match of read.matches) {
          tokens.add(match.token);
          for (const { main, nested } of [match.before, match.after]) {
            states.add(stateName(main) as string);
            if (nested !== null) states.add(stateName(nested) as string);
          }
        }
        state = read.state;
      }
    }
    expect([...tokens].sort()).toEqual(statedTokens(GRAMMAR));
    expect([...states].sort()).toEqual(GRAMMAR.states.map((state) => state.name).sort());
  });

  test("the keyword list is the lexer's keyword table, read case-blind as the lexer uppercases a word", () => {
    expect(GRAMMAR.ignoreCase).toBe(true);
    expect(GRAMMAR.wordLists).toEqual([{ name: "keywords", words: [...CYPHER_KEYWORDS].sort() }]);
    expect(grammarLineTokens(GRAMMAR, "match Return wHeRe x")).toEqual(lexerLineTokens("match Return wHeRe x"));
  });
});

describe("the legacy language test's titles, over the data", () => {
  test("the language is stated under the graph-cypher id with the line comment marker and the bracket and quote pairs", () => {
    // Restated: the legacy provider registered itself and its language configuration with Monaco; the data states the
    // id, the line comment marker the comment command writes and the pairs the editor closes. The legacy configuration's
    // block comment and bracket pairs, and its quotes not closed in a string or a comment, are Studio's to hold.
    expect(engine?.editor.language.monacoId).toBe("graph-cypher");
    expect(GRAMMAR.lineComment).toBe("//");
    expect(GRAMMAR.autoClosingPairs?.map((pair) => pair.open)).toEqual(["(", "[", "{", "'", '"', "`"]);
    expect(GRAMMAR.autoClosingPairs?.map((pair) => pair.close)).toEqual([")", "]", "}", "'", '"', "`"]);
  });

  test("the id is not Monaco's own cypher id", () => {
    // Monaco's basic contribution registers a `cypher` language of its own at load time, and a tokenizer stated as
    // data is drawn only under an id the editor does not take.
    expect(engine?.editor.language.monacoId).not.toBe("cypher");
    expect(engine?.editor.language.queryLanguage).toBe("cypher");
  });

  test("each token kind is drawn in its token type", () => {
    // Restated: a delimiter is drawn plain, a backtick name and a parameter as identifiers (the three vocabulary
    // classes above); the starts are the lexer's.
    const line = "MATCH (n:`L`)-[r]->(m) WHERE n.x = 'a' AND m.y > 1.5 RETURN $p, count // c";
    expect(drawn(line).tokens.map((token) => token.token)).toEqual([
      "keyword",
      "plain",
      "identifier",
      "plain",
      "identifier",
      "plain",
      "operator",
      "plain",
      "identifier",
      "plain",
      "operator",
      "plain",
      "identifier",
      "plain",
      "keyword",
      "identifier",
      "plain",
      "identifier",
      "operator",
      "string",
      "keyword",
      "identifier",
      "plain",
      "identifier",
      "operator",
      "number",
      "keyword",
      "identifier",
      "plain",
      "keyword",
      "comment",
    ]);
  });

  test("a keyword is matched without regard to case, as the lexer uppercases a word's value", () => {
    expect(drawn("match (n) return n").tokens[0]).toEqual({ start: 0, token: "keyword" });
  });

  test("a construct left open carries its state to the next line, and the next line resumes it", () => {
    const first = drawn("RETURN 'open");
    expect(stateName(first.state.nested)).toBe("single");
    const second = drawn("still' AS s", first.state);
    expect(second.tokens[0]).toEqual({ start: 0, token: "string" });
    expect(stateName(second.state.nested)).toBeNull();
    expect(tokenizerStatesEqual(second.state, INITIAL_TOKENIZER_STATE)).toBe(true);
  });

  test("constructs spanning lines, an empty line inside them included, are drawn as the lexer reads them", () => {
    const text = CYPHER_CORPUS.find(
      (entry) => entry.name === "a comment and a string each spanning lines, an empty line inside them",
    )?.text;
    if (text === undefined) throw new Error("no such corpus case");
    const lines = text.split("\n");
    const grammar = grammarLineTokens(GRAMMAR, text);
    // The control: the multi-line comment's middle line is a comment, not the keyword it holds.
    const line = lines.findIndex((each) => each.includes("CREATE"));
    const at = (lines[line] as string).indexOf("CREATE");
    expect(grammar[line]?.[at]).toBe("comment");
  });

  test("a backticked label spanning lines is drawn as the lexer reads it", () => {
    // Not a corpus case: quote.test.ts round-trips every corpus name through `quoteCypherName`, which refuses a name
    // holding a newline.
    const text = "MATCH (n:`x\n\ny`) RETURN n";
    expect(grammarLineTokens(GRAMMAR, text)[2]?.slice(0, 2)).toEqual(["identifier", "identifier"]);
  });

  test("a backticked parameter spanning lines keeps the lexer's boundaries; its later lines are drawn as a backtick name", () => {
    // Both readers carry an open backticked parameter as a backtick name; the data draws both as identifiers.
    const text = "RETURN $`param\nname`, 1";
    expect(grammarLineTokens(GRAMMAR, text)).toEqual([
      [...Array(7).fill("keyword").slice(0, 6), "plain", ...Array(7).fill("identifier")],
      [...Array(5).fill("identifier"), "plain", "plain", "number"],
    ]);
  });

  test("the data's states are compared by the SDK, which tells a nested state from another and from none", () => {
    // Restated: the legacy provider compared its own state class; the SDK compares the data's states.
    const single = drawn("RETURN 'open").state;
    const double = drawn('RETURN "open').state;
    const backtick = drawn("RETURN `open").state;
    expect(tokenizerStatesEqual(single, drawn("RETURN 'other").state)).toBe(true);
    expect(tokenizerStatesEqual(single, double)).toBe(false);
    expect(tokenizerStatesEqual(single, backtick)).toBe(false);
    expect(tokenizerStatesEqual(single, INITIAL_TOKENIZER_STATE)).toBe(false);
  });
});
