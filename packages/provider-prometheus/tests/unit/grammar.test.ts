/**
 * PromQL's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by the SDK's tokenizer
 * and compared code unit by code unit with what the real Monaco editor drew in the legacy Monarch grammar
 * (registerPromqlLanguage in Studio's editor-syntax.ts at 7bb89f0f0), before the grammar was stated as data.
 *
 * The legacy drawing is frozen, since that grammar is Studio's code and leaves with the legacy provider:
 * tests/fixtures/editor-grammars/promql-legacy-tokens.json holds, per text of corpus.json and per line, the runs the
 * editor drew. Both were written once at 7bb89f0f0 by the move's ledger tool through `monaco.editor.tokenize`: the
 * corpus is 475 distinct texts, the expressions of every Prometheus and VictoriaMetrics capture's request and of the
 * reserved-words document, the legacy PromQL generators over Studio's generator corpus, and 26 edge texts (each rule,
 * case folding, a raw string across lines inside braces and at the root, a comment in a range, a U+2028 in a comment,
 * unterminated brackets). The data was translated from the legacy grammar by the same tool: `braces` is a main state
 * entered and left by `switchTo`, since the SDK's stack holds two states and the legacy braces pushed a raw string;
 * `[^\r\n]` is written `[^\x0a\x0d]`; and Monarch's `delimiter`, which the SDK's token vocabulary lacks, is drawn
 * `plain`.
 *
 * So every difference over the corpus is of one class, listed in tests/fixtures/editor-grammars/promql-differences.json
 * with its reason and its run count rather than run by run. No class can touch what runs or what asks: the grammar only
 * colours the editor's text. How Studio registers the tokenizer under its editor id, and the bracket pairs and themes
 * it gives the language, are Studio's to hold.
 *
 * The token titles below are the legacy editor test's (Studio's tests/unit/editor/promql-language.test.ts at 7bb89f0f0),
 * each with its legacy table of tokens kept: a table's `delimiter` and its unclaimed text (the legacy model's empty
 * token) read `plain`, as the data draws them, and the blanks between its tokens read `plain` too.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { fixtureDocument } from "../helpers/fixtures";
import {
  differenceClassRefusals,
  exhaustedLines,
  type GrammarDifferences,
  grammarLineTokens,
  legacyLineTokens,
  type RecordedLine,
  tokenDifferences,
} from "../helpers/grammar-differences";

const FIXTURES = path.join(import.meta.dir, "../fixtures/editor-grammars");
const GRAMMAR = manifestJson.engines[0]?.editor.language.tokenizerData as EditorTokenizer;
const CORPUS = JSON.parse(readFileSync(path.join(FIXTURES, "corpus.json"), "utf8")) as readonly string[];
const LEGACY = JSON.parse(
  readFileSync(path.join(FIXTURES, "promql-legacy-tokens.json"), "utf8"),
) as readonly (readonly RecordedLine[])[];
const DIFFERENCES = JSON.parse(
  readFileSync(path.join(FIXTURES, "promql-differences.json"), "utf8"),
) as GrammarDifferences;

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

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

/** The words of the data's list `name`. */
function wordList(name: string): readonly string[] {
  const list = GRAMMAR.wordLists?.find((candidate) => candidate.name === name);
  if (list === undefined) throw new Error(`The tokenizer states no word list ${name}.`);
  return list.words;
}

/** The rules of the data's state `name`. */
function stateRules(name: string): EditorTokenizer["states"][number]["rules"] {
  const state = GRAMMAR.states.find((candidate) => candidate.name === name);
  if (state === undefined) throw new Error(`The tokenizer states no state ${name}.`);
  return state.rules;
}

/** The legacy drawing of corpus text `index`. */
function legacyOf(text: string, index: number): string[][] {
  return legacyLineTokens(LEGACY[index] as readonly RecordedLine[], text);
}

/** Every difference between the legacy drawing and the data's over the corpus. */
function corpusDifferences() {
  return tokenDifferences(CORPUS, legacyOf, (text) => grammarLineTokens(GRAMMAR, text));
}

type Token = readonly [token: string, text: string];

/** Each line of `lines`, read on from the line before, as one token name per code unit through the data. */
function drawn(lines: readonly string[]): string[][] {
  return grammarLineTokens(GRAMMAR, lines.join("\n"));
}

/**
 * A legacy table of tokens as the data draws it, one token name per code unit of each line: each token's text is found
 * at its place after the blanks before it, Monarch's `delimiter` and the legacy model's empty token read `plain`, and
 * the blanks read `plain`.
 *
 * @throws {Error} Where a token's text is not at its place in the line, so the table is not the line's.
 */
function asDrawn(lines: readonly string[], table: readonly (readonly Token[])[]): string[][] {
  return lines.map((line, index) => {
    const names: string[] = [];
    for (const [token, text] of table[index] ?? []) {
      while (names.length < line.length && !line.startsWith(text, names.length)) {
        if (line[names.length]?.trim() !== "") {
          throw new Error(`${JSON.stringify(text)} is not next in line ${index}: ${JSON.stringify(line)}`);
        }
        names.push("plain");
      }
      const name = token === "delimiter" || token === "" ? "plain" : token;
      for (let unit = 0; unit < text.length; unit++) names.push(name);
    }
    while (names.length < line.length) names.push("plain");
    return names;
  });
}

describe("PromQL's tokenizer stated as data", () => {
  test("PromQL's tokenizer draws its corpus as the legacy Monarch grammar did, but for the listed class", () => {
    expect(CORPUS).toHaveLength(475);
    expect(new Set(CORPUS).size).toBe(CORPUS.length);
    expect(LEGACY).toHaveLength(CORPUS.length);
    const listed = new Set(DIFFERENCES.classes.map((entry) => `${entry.legacy}->${entry.declared}`));
    const unlisted = corpusDifferences().filter((row) => !listed.has(`${row.legacy}->${row.declared}`));
    expect(unlisted).toEqual([]);
  });

  test("every listed difference is a delimiter drawn plain, and the class is named, explained and used", () => {
    expect(differenceClassRefusals(DIFFERENCES, TOKEN_NAMES)).toEqual([]);
    expect(
      DIFFERENCES.classes.map(({ id, legacy, declared, characters, removedBy }) => ({
        id,
        legacy,
        declared,
        characters,
        removedBy,
      })),
    ).toEqual([
      {
        id: "delimiter-plain",
        legacy: "delimiter",
        declared: "plain",
        characters: "(),:[]{}",
        removedBy: "token vocabulary",
      },
    ]);
    // The data's vocabulary has no delimiter, which is why the class exists.
    expect(TOKEN_NAMES).not.toContain("delimiter");
    const [delimiter] = DIFFERENCES.classes;
    const rows = corpusDifferences();
    // The class is counted, not listed: each run is a delimiter drawn plain, on the class's characters only, and the
    // runs are as many as the class states.
    expect(rows.filter((row) => row.legacy !== "delimiter" || row.declared !== "plain")).toEqual([]);
    const characters = new Set(delimiter?.characters);
    const outside = rows.filter((row) => {
      const line = row.text.split(/\r\n|\r|\n/)[row.line] ?? "";
      return [...line.slice(row.offset, row.offset + row.length)].some((unit) => !characters.has(unit));
    });
    expect(outside).toEqual([]);
    expect(rows).toHaveLength(delimiter?.runs ?? -1);
    expect(rows).toHaveLength(1085);
  });

  test("the corpus draws every token, word list and state the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    const tokens = new Set<string>();
    const words = new Set<string>();
    const states = new Set<number>();
    const compiled = compileTokenizer(GRAMMAR);
    for (const text of CORPUS) {
      let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
      states.add(state.main);
      for (const line of text.split(/\r\n|\r|\n/)) {
        const read = tokenizeEditorLine(compiled, line, state);
        read.tokens.forEach((token, at) => {
          tokens.add(token.token);
          const end = read.tokens[at + 1]?.start ?? line.length;
          for (const word of line.slice(token.start, end).split(/[^\w:]+/)) words.add(word.toLowerCase());
        });
        state = read.state;
        states.add(state.main);
        if (state.nested !== null) states.add(state.nested);
      }
    }
    expect([...tokens].sort()).toEqual(statedTokens(GRAMMAR));
    for (const list of GRAMMAR.wordLists ?? []) {
      expect({ list: list.name, drawn: list.words.some((word) => words.has(word)) }).toEqual({
        list: list.name,
        drawn: true,
      });
    }
    // A state is counted where a line ends in it, which a corpus text left open across lines does for each one.
    expect([...states].sort()).toEqual(GRAMMAR.states.map((_state, index) => index));
  });

  test("a raw string opened inside braces runs across lines and returns to the braces", () => {
    const braces = stateRules("braces");
    // The braces are a main state the root switches to and the closing brace switches back from, so a raw string
    // opened inside them is the one nested state, and its closing backtick pops back to the braces.
    expect(stateRules("root").find((rule) => rule.pattern === "\\{")).toMatchObject({ switchTo: "braces" });
    expect(braces.find((rule) => rule.pattern === "\\}")).toMatchObject({ switchTo: "root" });
    expect(braces.find((rule) => rule.pattern === "`")).toMatchObject({ push: "rawString" });
    expect(stateRules("rawString").find((rule) => rule.pattern === "`")).toMatchObject({ pop: true });
    expect(drawn(["up{job=`one", 'two`, a="b"}', "x"])).toEqual(
      asDrawn(
        ["up{job=`one", 'two`, a="b"}', "x"],
        [
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["string", "`one"],
          ],
          [
            ["string", "two`"],
            ["delimiter", ","],
            ["identifier", "a"],
            ["operator", "="],
            ["string", '"b"'],
            ["delimiter", "}"],
          ],
          [["identifier", "x"]],
        ],
      ),
    );
  });

  test("the configuration makes # the line comment and pairs every bracket and quote PromQL has", () => {
    // The bracket pairs the editor matches are Studio's configuration of the language; the data states the comment
    // and the pairs the editor closes.
    expect(GRAMMAR.lineComment).toBe("#");
    expect(GRAMMAR.autoClosingPairs).toEqual([
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: "`", close: "`" },
    ]);
  });

  describe("tokenizer rules", () => {
    test("the lexer reads its words in any case, so the language does too", () => {
      expect(GRAMMAR.ignoreCase).toBe(true);
    });

    test("the word lists hold the aggregations, modifiers and functions #1085 names, and fill stays out", () => {
      const aggregators = wordList("aggregators");
      const keywords = wordList("keywords");
      const functions = wordList("functions");
      for (const word of [
        "sum",
        "avg",
        "min",
        "max",
        "count",
        "group",
        "topk",
        "bottomk",
        "quantile",
        "count_values",
      ]) {
        expect(aggregators).toContain(word);
      }
      for (const word of ["by", "without", "on", "ignoring", "group_left", "group_right", "bool", "offset"]) {
        expect(keywords).toContain(word);
      }
      for (const word of ["and", "or", "unless"]) expect(keywords).toContain(word);
      for (const word of ["rate", "irate", "increase", "histogram_quantile", "label_replace", "absent", "vector"]) {
        expect(functions).toContain(word);
      }
      // `@ start()` and `@ end()` are calls, so the two preprocessors are functions here.
      expect(functions).toContain("start");
      expect(functions).toContain("end");
      expect(wordList("numberWords")).toEqual(["inf", "nan"]);
      // `fill`, `fill_left` and `fill_right` are keywords to the lexer only when a `(` follows,
      // which a word list cannot say, so they stay identifiers. The control is the list above.
      for (const word of ["fill", "fill_left", "fill_right"]) expect(keywords).not.toContain(word);
    });

    // The lists are the lexer's and the parser's own words at v3.13.3, read from the two files as
    // captured at that tag (#1085 S4), so a list that drifts from the engine fails here rather than
    // miscolouring in silence.
    test("every word list is pinned to the v3.13.3 lexer and parser, with two stated exceptions", () => {
      const lexer = fixtureDocument<LexerWords>("lexer-words");
      const { functions } = fixtureDocument<PromqlFunctions>("promql-functions");
      const sorted = (words: readonly string[]): string[] => [...words].sort();
      const FILL = ["fill", "fill_left", "fill_right"];
      const keywords = lexerSection(lexer, "Keywords");

      expect(sorted(wordList("aggregators"))).toEqual(sorted(lexerSection(lexer, "Aggregators")));
      // The set operators and `atan2` are the map's Operators, and the modifiers its Keywords.
      expect(sorted(wordList("keywords"))).toEqual(
        sorted([...lexerSection(lexer, "Operators"), ...keywords].filter((word) => !FILL.includes(word))),
      );
      // The first exception, asserted rather than assumed: the three fill words ARE lexer keywords,
      // left out of the list for the reason the test above gives.
      for (const word of FILL) expect(keywords).toContain(word);
      // Compared as sets, because the list is in code-unit order and the `Functions` map is not.
      expect(sorted(wordList("functions"))).toEqual(sorted(functions));
      // The second exception: the lexer keys the preprocessors too, and here they read as functions.
      for (const word of lexerSection(lexer, "Preprocessors")) expect(wordList("functions")).toContain(word);
      expect(wordList("numberWords")).toEqual(lexer.numberWords.map((word) => word.toLowerCase()));
    });

    test("no word is in two lists, so the cases map cannot depend on its own key order", () => {
      const owner = new Map<string, string>();
      for (const list of GRAMMAR.wordLists ?? []) {
        expect(list.words.length, list.name).toBeGreaterThan(0);
        for (const word of list.words) {
          expect(owner.get(word), `${word} is in ${owner.get(word)} and ${list.name}`).toBeUndefined();
          owner.set(word, list.name);
        }
      }
      expect([...new Set(owner.values())].sort()).toEqual(["aggregators", "functions", "keywords", "numberWords"]);
    });

    test("there are exactly four states, and a # comment lives in every one but the raw string", () => {
      expect(GRAMMAR.states.map((state) => state.name).sort()).toEqual(["braces", "range", "rawString", "root"]);
      const comments = Object.fromEntries(
        GRAMMAR.states.map((state) => [state.name, state.rules.filter((rule) => rule.token === "comment").length]),
      );
      // The lexer's own rule: `lexStatements` and `lexInsideBraces` start a comment at `#`, and so
      // does the inside of `[]` once its first duration is read, because `lexNumberOrDuration`
      // hands back to `lexStatements` there (v3.13.3 parses `x[5m # c` over a line break and `]`).
      // A raw string never does.
      expect(comments).toEqual({ root: 1, braces: 1, range: 1, rawString: 0 });
    });

    // Every rule of a state opens on text no other rule of that state can open on, so the rule
    // order is documentation rather than precedence. A probe matched by two rules would make the
    // order load-bearing in a way nothing on screen announces, and a probe matched by none would
    // be a construct this tokenizer silently gave up on. Each pattern is read as a JavaScript
    // regular expression anchored at the probe's start, which the SDK's pattern subset is part of.
    test("every probe is claimed by exactly one rule of its state", () => {
      const PROBES: Readonly<Record<string, readonly string[]>> = {
        root: [
          "# c",
          '"s"',
          "'s'",
          "`",
          "{",
          "[",
          "5m",
          "0x1F",
          ".5",
          "12",
          "sum",
          "rate",
          "up",
          ":job",
          "==",
          "!=",
          "=~",
          "<",
          "+",
          "@",
          "(",
          ")",
          ",",
        ],
        braces: ["# c", '"s"', "'s'", "`", "job", "=", "!=", "=~", "!~", ",", "}"],
        range: ["# c", "5m", "12", ":", "step", "+", "(", ")", ",", "]"],
        rawString: ["abc", "`"],
      };
      for (const [state, probes] of Object.entries(PROBES)) {
        for (const probe of probes) {
          const claimed = stateRules(state).filter((rule) => {
            const hit = new RegExp(`^(?:${rule.pattern})`, GRAMMAR.ignoreCase === true ? "i" : "").exec(probe);
            return hit !== null && hit[0].length > 0;
          });
          expect(claimed.length, `${state}: ${JSON.stringify(probe)}`).toBe(1);
        }
      }
    });

    test("an aggregation with its modifier, a function, a selector and a range", () => {
      const lines = ['sum by (job) (rate(http_requests_total{job="api"}[5m]))'];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["keyword", "sum"],
            ["keyword", "by"],
            ["delimiter", "("],
            ["identifier", "job"],
            ["delimiter", ")"],
            ["delimiter", "("],
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "http_requests_total"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["string", '"api"'],
            ["delimiter", "}"],
            ["delimiter", "["],
            ["number", "5m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
            ["delimiter", ")"],
          ],
        ]),
      );
    });

    test("keywords and aggregators in upper case keep their class", () => {
      const lines = ["SUM BY (job) (up OFFSET 5m)"];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["keyword", "SUM"],
            ["keyword", "BY"],
            ["delimiter", "("],
            ["identifier", "job"],
            ["delimiter", ")"],
            ["delimiter", "("],
            ["identifier", "up"],
            ["keyword", "OFFSET"],
            ["number", "5m"],
            ["delimiter", ")"],
          ],
        ]),
      );
    });

    test("inside braces a keyword is a label name, as the lexer reads it there", () => {
      // The control is the test above, where `by` and `offset` outside braces are keywords.
      const lines = ['up{by="x", offset!~"y"}'];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "by"],
            ["operator", "="],
            ["string", '"x"'],
            ["delimiter", ","],
            ["identifier", "offset"],
            ["operator", "!~"],
            ["string", '"y"'],
            ["delimiter", "}"],
          ],
        ]),
      );
    });

    test("a duration is one number token, chained units included, and a subquery's colon is drawn plain", () => {
      const lines = ["rate(x[1h30m])", "x[500ms]", "rate(x[5m])[1h:1m]", "x offset 1d", "x[2w]", "x[1y]"];
      // Each line on its own, as the legacy table read them.
      expect(lines.map((line) => drawn([line])[0])).toEqual(
        asDrawn(lines, [
          [
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "1h30m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
          ],
          [
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "500ms"],
            ["delimiter", "]"],
          ],
          [
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "5m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
            ["delimiter", "["],
            ["number", "1h"],
            ["delimiter", ":"],
            ["number", "1m"],
            ["delimiter", "]"],
          ],
          [
            ["identifier", "x"],
            ["keyword", "offset"],
            ["number", "1d"],
          ],
          [
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "2w"],
            ["delimiter", "]"],
          ],
          [
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "1y"],
            ["delimiter", "]"],
          ],
        ]),
      );
    });

    test("hex, decimal, exponent and separated numbers are one token each, and Inf and NaN are numbers", () => {
      const lines = ["0x1F + .5 * 1e3 - 1_000 / 1.5", "vector(NaN) > -Inf"];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["number", "0x1F"],
            ["operator", "+"],
            ["number", ".5"],
            ["operator", "*"],
            ["number", "1e3"],
            ["operator", "-"],
            ["number", "1_000"],
            ["operator", "/"],
            ["number", "1.5"],
          ],
          [
            ["function", "vector"],
            ["delimiter", "("],
            ["number", "NaN"],
            ["delimiter", ")"],
            ["operator", ">"],
            ["operator", "-"],
            ["number", "Inf"],
          ],
        ]),
      );
    });

    test("@ takes start(), end() or a timestamp", () => {
      const lines = ["up @ start()", "up @ end()", "http_requests_total @ 1609746000 offset 5m"];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["identifier", "up"],
            ["keyword", "@"],
            ["function", "start"],
            ["delimiter", "("],
            ["delimiter", ")"],
          ],
          [
            ["identifier", "up"],
            ["keyword", "@"],
            ["function", "end"],
            ["delimiter", "("],
            ["delimiter", ")"],
          ],
          [
            ["identifier", "http_requests_total"],
            ["keyword", "@"],
            ["number", "1609746000"],
            ["keyword", "offset"],
            ["number", "5m"],
          ],
        ]),
      );
    });

    test("all three string forms are strings, and only a backtick string runs across lines", () => {
      const one = ['label_replace(up, "dst", \'$1\', `src`, "(.*)")'];
      expect(drawn(one)).toEqual(
        asDrawn(one, [
          [
            ["function", "label_replace"],
            ["delimiter", "("],
            ["identifier", "up"],
            ["delimiter", ","],
            ["string", '"dst"'],
            ["delimiter", ","],
            ["string", "'$1'"],
            ["delimiter", ","],
            ["string", "`"],
            ["string", "src"],
            ["string", "`"],
            ["delimiter", ","],
            ["string", '"(.*)"'],
            ["delimiter", ")"],
          ],
        ]),
      );
      // The lexer's raw string ends only at its closing backtick, so the state outlives the line,
      // and the braces the string sat in are still open after it.
      const two = ["up{job=`one", "two`}"];
      expect(drawn(two)).toEqual(
        asDrawn(two, [
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["string", "`"],
            ["string", "one"],
          ],
          [
            ["string", "two"],
            ["string", "`"],
            ["delimiter", "}"],
          ],
        ]),
      );
    });

    test("a double-quoted string never runs past its line, because the engine refuses one that does", () => {
      // The unclosed quote is left to the default token, and nothing on either line is a string.
      const lines = ['up{job="one', 'two"}'];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["", '"'],
            ["identifier", "one"],
          ],
          [
            ["identifier", "two"],
            ["", '"'],
            ["delimiter", "}"],
          ],
        ]),
      );
    });

    test("a # comment runs past a U+2028 to the line's end, because the lexer ends a comment at \\r or \\n alone", () => {
      // Built from its code, because a typed escape lands as the character itself.
      const lineSeparator = String.fromCharCode(0x2028);
      const lines = [`up # a${lineSeparator}b`];
      // Read alone, since the editor's model splits a text at \r and \n only, as the data's line does.
      expect(grammarLineTokens(GRAMMAR, lines[0] as string)).toEqual(
        asDrawn(lines, [
          [
            ["identifier", "up"],
            ["comment", `# a${lineSeparator}b`],
          ],
        ]),
      );
    });

    test("a # comment runs to the end of the line after an expression and inside braces, but not inside a string", () => {
      const lines = ["rate(x[5m]) # per second", 'up{job="a#b"}'];
      expect(lines.map((line) => drawn([line])[0])).toEqual(
        asDrawn(lines, [
          [
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "5m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
            ["comment", "# per second"],
          ],
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["string", '"a#b"'],
            ["delimiter", "}"],
          ],
        ]),
      );
      // A comment inside braces ends at the line, and the braces stay open for the next line.
      const open = ['up{job="api", # the job', 'instance="x"}'];
      expect(drawn(open)).toEqual(
        asDrawn(open, [
          [
            ["identifier", "up"],
            ["delimiter", "{"],
            ["identifier", "job"],
            ["operator", "="],
            ["string", '"api"'],
            ["delimiter", ","],
            ["comment", "# the job"],
          ],
          [
            ["identifier", "instance"],
            ["operator", "="],
            ["string", '"x"'],
            ["delimiter", "}"],
          ],
        ]),
      );
    });

    test("inside a range or subquery bracket, a # comment after the duration runs to the end of the line", () => {
      // The engine reads one there, and the bracket stays open for the next line. The control is
      // the comment test above: the same rule, in the state a `[` opens.
      const lines = ["rate(x[5m # five minutes", "])", "max_over_time(x[1h: # the window", "1m])"];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "5m"],
            ["comment", "# five minutes"],
          ],
          [
            ["delimiter", "]"],
            ["delimiter", ")"],
          ],
          [
            ["function", "max_over_time"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "1h"],
            ["delimiter", ":"],
            ["comment", "# the window"],
          ],
          [
            ["number", "1m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
          ],
        ]),
      );
    });

    test("inside a subquery bracket, step() is a function", () => {
      const lines = ["rate(x[5m])[1h:step()]"];
      expect(drawn(lines)).toEqual(
        asDrawn(lines, [
          [
            ["function", "rate"],
            ["delimiter", "("],
            ["identifier", "x"],
            ["delimiter", "["],
            ["number", "5m"],
            ["delimiter", "]"],
            ["delimiter", ")"],
            ["delimiter", "["],
            ["number", "1h"],
            ["delimiter", ":"],
            ["function", "step"],
            ["delimiter", "("],
            ["delimiter", ")"],
            ["delimiter", "]"],
          ],
        ]),
      );
    });
  });
});

/**
 * `lexer-words`: the `key` map of `promql/parser/lex.go` at v3.13.3, grouped by the comments that
 * head its sections, and the words its `init()` keys as numbers. The part of the document the pin
 * reads.
 */
interface LexerWords {
  readonly sections: readonly { readonly heading: string; readonly words: readonly string[] }[];
  readonly numberWords: readonly string[];
}

/** `promql-functions`: the keys of the `Functions` map of `promql/parser/functions.go` at v3.13.3. */
interface PromqlFunctions {
  readonly functions: readonly string[];
}

/** The words of one section of the lexer's `key` map, by its heading; a missing heading is refused by name. */
function lexerSection(lexer: LexerWords, heading: string): readonly string[] {
  const section = lexer.sections.find((candidate) => candidate.heading === heading);
  if (section === undefined) {
    const headings = lexer.sections.map((candidate) => candidate.heading).join(", ");
    throw new Error(`lexer-words has no "${heading}" section; its sections are ${headings}`);
  }
  return section.words;
}
