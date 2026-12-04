/**
 * InfluxQL's editor tokenizer stated as data: the influxdb engine's `editor.language.tokenizerData`, read by the SDK's
 * tokenizer and compared code unit by code unit with the package's lexer (`tokenizeInfluxqlLine`), drawn as Studio's
 * legacy tokens provider drew it, through its `TOKEN_TYPES` map (tests/helpers/lexer-tokens.ts). The lexer is the
 * package's own, so the legacy drawing needs no frozen capture: etcd's method (its grammar test, M6).
 *
 * The data reads InfluxQL as the lexer does. Its main states are the lexer's `previous` classes, which decide whether a
 * `/` divides or opens a regex: `start` (a text's start, after a `;` and after an operand, where a `/` divides alike)
 * and `other` (where it opens a regex), and three more for a FROM list, which the completion reads: `source` (after
 * FROM or a list comma), `sourceName` (after a name or a regex in the list) and `sourceDot` (after a dot in it).
 * Each of the five has a rest-of-line state a line comment switches to (`lineRest`, `otherRest`, `sourceRest`,
 * `sourceNameRest`, `sourceDotRest`), which draws the comment, a control character in it invalid as the lexer cuts it
 * out, and gives the class back on the next line; `lineRest` also ends a line inside a string or a regex never closed
 * on it, whose opening rule draws it to the line's end, and the next line starts in `start`, the class the lexer leaves
 * after an invalid token. No completion position lists a rest-of-line state, so nothing is offered in a line comment.
 * Two nested states: `block`, a block comment, which pops back to the class it was opened in, and `quoteOpen`, a
 * double-quoted name never closed on its line, which the completion reads as the name being typed.
 *
 * Every difference over the corpus is of a class below, counted rather than listed run by run (m13-10 Q7, the A1 answer
 * change rows). No class touches what runs or what asks: the read policy, the confirmation reader and the agent reader
 * read the text through the lexer, and the tokenizer only colours the editor's text.
 *
 * The corpus is every seed of InfluxQL's reader corpus (tests/fixtures/reader-seeds.json: every statement a capture
 * sent and every string of the policy, agent-statement and lexer tests), the texts of Studio's legacy InfluxQL language
 * test, and the edge texts below, one or more for each rule of the data and each class.
 */
import { describe, expect, test } from "bun:test";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  traceEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUXQL_KEYWORDS, type InfluxqlToken } from "../../src/lexer";
import seeds from "../fixtures/reader-seeds.json" with { type: "json" };
import {
  type DifferenceClass,
  type DifferenceRow,
  differenceClassRefusals,
  type LineStart,
  lineStarts,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/lexer-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const stated = engine.editor.language.tokenizerData;
if (stated === undefined) throw new Error("The influxdb engine states no editor.language.tokenizerData.");
const GRAMMAR: EditorTokenizer = stated;

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** The texts of Studio's legacy InfluxQL language test (tests/unit/editor/influxql-language.test.ts). */
export const LEGACY_LANGUAGE_TEXTS: readonly string[] = [
  "select \"t\", temp FROM db..m WHERE host =~ /web/ AND v > 1.5 AND time > now() - 1h AND x = 'a' AND y = $p; -- c",
  "SELECT # FROM m",
  "SELECT /* open\nDROP DATABASE x */ * FROM m",
  "SELECT * FROM m WHERE host =~\n/web.*/",
  "SELECT a\n/ 2 FROM m",
  'SELECT mean("temp") FROM "home".."home"\nWHERE time > now() - 1h\nGROUP BY time(1m) fill(none)',
  "SELECT /* a comment\nacross ; DROP DATABASE x\nlines */ * FROM m",
  "SELECT * FROM m WHERE host =~\n/web.*/ AND x = 1",
  'SHOW MEASUREMENTS ON "db" WITH MEASUREMENT = /re/ -- trailing\nSHOW DATABASES',
  "SELECT * FROM m WHERE a = 'it\\'s' AND b::field / 2 > 1.5; SELECT $x FROM m",
];

/** One text or more for each rule of the data and each class, every character past ASCII written as an escape. */
const EDGE_TEXTS: readonly string[] = [
  // a slash: division after an operand, a regex where the lexer's class is other
  'SELECT a / 2, "b"/2, 3/4, (a)/2, */2 FROM m',
  "SELECT /re/ FROM m GROUP BY /re/",
  "SELECT * FROM m WHERE /re/ = a AND /x/ = b OR /y/ = c",
  "; / 2",
  // the FROM list: names, dots, regexes, commas, and leaving it
  'SELECT * FROM "db"."rp"./re/, a.b.c, /x/, "d"..e, f',
  "SELECT * FROM (SELECT * FROM m) WHERE a / 2 > 1",
  "SELECT * FROM m WHERE a = 1 GROUP BY b, c ORDER BY time DESC LIMIT 5, 6",
  "SELECT * FROM a / 2, b",
  "SELECT * FROM a.5, a 'x', a \"y\", a $p, a 1, a; SELECT 1",
  "SELECT * FROM a, b FROM c",
  "SELECT * FROM /* c */ m, -- d\n n",
  'SELECT * FROM\n"db"\n..\nm',
  "SELECT * FROM a::b, a=c, a*b, a)b",
  // a keyword the data names no regex place for: the lexer opens a regex, the data divides
  "SHOW MEASUREMENTS ON /other/",
  "SELECT x:: field /a/ FROM m",
  "SELECT * FROM m LIMIT /1/",
  // a cast type is an operand
  "SELECT x::field / 2, y::tag / 3 FROM m",
  // strings and quoted names: valid, faulty and never closed
  "SELECT 'it\\'s', '\\q', 'a\\\\', 'n\\n' FROM m",
  'SELECT "a\\"b", "bad\\q", "c\\\\" FROM m',
  'SELECT word"quoted part", $p, $q"x", $r"bad\\q", _x"y" FROM m',
  "SELECT '\u0001' FROM \"\u0007\"",
  "SELECT 'open\nFROM m",
  "SELECT * FROM m WHERE a =~ /open\nAND b = 1",
  'SELECT "open\nFROM m',
  'SELECT "open\\"\nFROM "m',
  'SELECT x"open\nFROM m',
  'SELECT $x"open\nFROM m',
  "SELECT 'ends in a backslash\\",
  // block comments: across lines, holding control characters, at a regex place
  "SELECT /* a\nb */ 1",
  "SELECT /* \u0001 */ 1, /* x * y */ 2",
  "SELECT a =~ /* c */ /re/",
  "SELECT /* never closed",
  "SELECT /* a\n\u0001\n*/ / 2",
  // line comments
  "SELECT 1 -- a \u0001 b",
  "-- only\nSELECT 1 --\n/ 2",
  // numbers and durations
  "SELECT 1, 1.5, .5, 1., 10s, 1h30m, 5abc, 1e5, 007 FROM m",
  // operators
  "SELECT a=~b, a!~b, a!=b, a<>b, a<=b, a>=b, a+b-c%d&e|f^g, a:b, a!b FROM m WHERE a::integer = 1",
  // characters the lexer refuses
  "SELECT { } [ ] ? @ # ` \\ ~ ! FROM m",
  "SELECT \u00b5, \ud83d\ude00, \u00a0, \u2028, \u0007, \u000b, \u007f FROM m",
  // keywords in any case, and words that only begin with one
  "select * from m where true or false and x",
  "SeLeCt * FrOm m WhErE a = 1",
  "SELECT selected, from_x, wherever, by2, and_ FROM m",
  // regex escapes: only \/ is one
  "SELECT * FROM /a\\/b/, /a\\\\/, /a\\\\\\/b/, /\\d+/",
  "SELECT * FROM /a\u0001b/",
  // line endings and blanks
  "SELECT *\r\nFROM m\r\nWHERE a = 1\rAND b = 2",
  "SELECT\t*\tFROM\tm",
  "",
  "\n\n",
];

const CORPUS: readonly string[] = [
  ...new Set([...seeds.captures, ...seeds.policyTests, ...LEGACY_LANGUAGE_TEXTS, ...EDGE_TEXTS]),
];

/** The keywords after which the data reads a `/` as opening a regex, as the lexer does after every keyword. */
const REGEX_KEYWORDS: ReadonlySet<string> = new Set(["FROM", "SELECT", "WHERE", "AND", "OR", "BY"]);

/** The lexer token of `start`'s line that covers `offset`. */
function tokenAt(start: LineStart, offset: number): InfluxqlToken | undefined {
  return start.tokens.find((token) => token.start <= offset && offset < token.end);
}

/** The significant lexer token before `offset` of line `line`, looking back across lines. */
function significantBefore(starts: readonly LineStart[], line: number, offset: number): InfluxqlToken | undefined {
  const insignificant = new Set(["whitespace", "line-comment", "block-comment"]);
  for (let index = line; index >= 0; index--) {
    const tokens = (starts[index] as LineStart).tokens.filter(
      (token) => !insignificant.has(token.kind) && (index < line || token.end <= offset),
    );
    if (tokens.length > 0) return tokens.at(-1);
  }
  return undefined;
}

/** A class with the rule that says whether a run is its own. */
interface Classified extends DifferenceClass {
  readonly owns: (row: DifferenceRow, starts: readonly LineStart[]) => boolean;
}

const CLASSES: readonly Classified[] = [
  {
    id: "delimiter-plain",
    legacy: "delimiter",
    declared: "plain",
    why: "The legacy provider drew punctuation and a semicolon as Monaco's delimiter token, which the SDK's closed token vocabulary does not hold, so the data draws them plain. Studio's themes state no delimiter rule, so the legacy editor drew them in the base theme's delimiter colour, the foreground in the light theme.",
    removedBy: "token vocabulary",
    runs: 679,
    owns: (row, starts) => {
      const text = (starts[row.line] as LineStart).line.slice(row.offset, row.offset + row.length);
      return row.legacy === "delimiter" && row.declared === "plain" && /^[(),.;]+$/.test(text);
    },
  },
  {
    id: "regexp-string",
    legacy: "regexp",
    declared: "string",
    why: "The legacy provider drew a regex as Monaco's regexp token, which the SDK's closed token vocabulary does not hold, so the data draws a regex as a string, the nearest literal token.",
    removedBy: "token vocabulary",
    runs: 78,
    owns: (row, starts) => {
      const token = tokenAt(starts[row.line] as LineStart, row.offset);
      return (
        row.legacy === "regexp" &&
        row.declared === "string" &&
        token?.kind === "regex" &&
        token.start === row.offset &&
        token.end === row.offset + row.length
      );
    },
  },
  {
    id: "keyword-slash",
    legacy: "regexp",
    declared: "any",
    why: "The lexer opens a regex at a `/` after any keyword but a cast type; the data opens one only after FROM, SELECT, WHERE, AND, OR and BY, the keywords a regex can follow in a statement the server reads, since a rule for every keyword would pass a state's 24 rules, and divides elsewhere. Every text of the class fails on the server, which reads no regex there.",
    removedBy: "rules per state",
    runs: 18,
    owns: (row, starts) => {
      const start = starts[row.line] as LineStart;
      const regex = tokenAt(start, row.offset);
      if (regex === undefined || start.line[regex.start] !== "/" || !["regex", "invalid"].includes(regex.kind)) {
        return false;
      }
      const before = significantBefore(starts, row.line, regex.start);
      return before?.kind === "keyword" && !REGEX_KEYWORDS.has(before.value as string);
    },
  },
  {
    id: "open-quote-lines",
    legacy: "any",
    declared: "any",
    why: "A double-quoted name never closed on its line is the lexer's invalid token to the line's end, and the next line is read afresh; the data reads the open name in a nested state, which the completion reads as the name being typed, and which goes on over the next lines until a closing quote, since no nested state can end with its line. A text holding one is refused before it is sent.",
    removedBy: "pop at a line's end",
    runs: 11,
    owns: (row, starts) => (starts[row.line] as LineStart).grammar.nested === "quoteOpen",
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

describe("InfluxQL's tokenizer stated as data", () => {
  test("InfluxQL's tokenizer draws its corpus as the package's lexer does, but for the listed classes", () => {
    const unowned = CLASSIFIED.filter(({ owner }) => owner === undefined);
    expect(unowned.map(({ row }) => row)).toEqual([]);
  });

  test("every class is named, explained and counted, and the corpus holds a run of each", () => {
    expect(differenceClassRefusals(CLASSES, TOKEN_NAMES)).toEqual([]);
    const counted = CLASSES.map(({ id }) => ({ id, runs: CLASSIFIED.filter(({ owner }) => owner === id).length }));
    expect(counted).toEqual(CLASSES.map(({ id, runs }) => ({ id, runs })));
    // The two token vocabulary classes are A1's: a regex drawn as a string, punctuation drawn plain.
    expect(TOKEN_NAMES).not.toContain("regexp");
    expect(TOKEN_NAMES).not.toContain("delimiter");
  });

  test("the corpus draws every token, word list and state the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    const tokens = new Set<string>();
    const states = new Set<string>();
    const compiled = compileTokenizer(GRAMMAR);
    for (const text of CORPUS) {
      let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
      for (const line of text.split(/\r\n|\r|\n/)) {
        const read = traceEditorLine(compiled, line, state);
        for (const match of read.matches) {
          tokens.add(match.token);
          for (const { main, nested } of [match.before, match.after]) {
            states.add(GRAMMAR.states[main]?.name as string);
            if (nested !== null) states.add(GRAMMAR.states[nested]?.name as string);
          }
        }
        state = read.state;
      }
    }
    expect([...tokens].sort()).toEqual(statedTokens(GRAMMAR));
    expect([...states].sort()).toEqual(GRAMMAR.states.map((state) => state.name).sort());
  });

  test("the keyword list is the lexer's keyword table, read case-blind as the lexer folds a word", () => {
    expect(GRAMMAR.ignoreCase).toBe(true);
    expect(GRAMMAR.wordLists).toEqual([{ name: "keywords", words: [...INFLUXQL_KEYWORDS].sort() }]);
    expect(grammarLineTokens(GRAMMAR, "select From wHeRe x")).toEqual(lexerLineTokens("select From wHeRe x"));
  });
});
