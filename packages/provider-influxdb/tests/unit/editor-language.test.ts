/**
 * InfluxQL's editor language as the manifest states it: the influxdb engine's `editor.language`, its tokenizer read by
 * the SDK's tokenizer, which Studio registers under `monacoId` through Monaco's tokens provider. The token titles are
 * Studio's legacy InfluxQL language test's (tests/unit/editor/influxql-language.test.ts at the parent of the move),
 * each with its legacy table kept and read through the A1 answer change: the data draws a regex as `string`, where the
 * legacy provider drew Monaco's `regexp`, and punctuation and a semicolon `plain`, where it drew `delimiter`
 * (grammar.test.ts counts both classes over the corpus).
 *
 * How Studio registers the tokenizer once under its id, with no Monarch grammar, and that the installed Monaco ships no
 * language of that id, are Studio's to hold (stage 3 host rows); the legacy tokens provider's state class has no
 * counterpart in the data, whose line state is the SDK's.
 */
import { describe, expect, test } from "bun:test";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INITIAL_INFLUXQL_LINE_STATE, lexInfluxql } from "../../src/lexer";
import { grammarLineTokens, LEGACY_TOKEN_TYPES, lexerLineTokens } from "../helpers/lexer-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const stated = engine.editor.language.tokenizerData;
if (stated === undefined) throw new Error("The influxdb engine states no editor.language.tokenizerData.");
const GRAMMAR: EditorTokenizer = stated;
const COMPILED = compileTokenizer(GRAMMAR);

/** A legacy token type as the data draws it (A1). */
const A1 = (type: string): string => (type === "regexp" ? "string" : type === "delimiter" ? "plain" : type);

/** The name of a state of the data. */
const stateName = (index: number | null): string | null =>
  index === null ? null : (GRAMMAR.states[index]?.name as string);

/** One line read through the data from `state`. */
function line(text: string, state: TokenizerLineState = INITIAL_TOKENIZER_STATE) {
  return tokenizeEditorLine(COMPILED, text, state);
}

/** Texts whose every construct closes, so the editor's line-by-line reading and the whole-text reading agree. */
const MULTI_LINE_TEXTS: readonly string[] = [
  'SELECT mean("temp") FROM "home".."home"\nWHERE time > now() - 1h\nGROUP BY time(1m) fill(none)',
  "SELECT /* a comment\nacross ; DROP DATABASE x\nlines */ * FROM m",
  "SELECT * FROM m WHERE host =~\n/web.*/ AND x = 1",
  "SELECT a\n/ 2 FROM m",
  'SHOW MEASUREMENTS ON "db" WITH MEASUREMENT = /re/ -- trailing\nSHOW DATABASES',
  "SELECT * FROM m WHERE a = 'it\\'s' AND b::field / 2 > 1.5; SELECT $x FROM m",
];

/** The token of each code unit of each line, as `lexInfluxql` reads the whole text and the legacy provider drew it. */
function wholeTextTokens(text: string): string[][] {
  const units = Array.from({ length: text.length }, () => "plain");
  for (const token of lexInfluxql(text)) {
    for (let offset = token.start; offset < token.end; offset++) units[offset] = LEGACY_TOKEN_TYPES[token.kind];
  }
  let at = 0;
  return text.split("\n").map((part) => {
    const names = units.slice(at, at + part.length);
    at += part.length + 1;
    return names;
  });
}

describe("InfluxQL's editor language", () => {
  test("the id is the one an influxql tab renders in", () => {
    expect(engine.editor.language.monacoId).toBe("influxql");
    expect(engine.editor.language.queryLanguage).toBe("influxql");
    expect(engine.editor.dialect?.name).toBe("influxql");
    // A language is a console exactly where it states console data (#3252).
    expect(Object.hasOwn(engine.editor.language, "consoleData")).toBe(false);
  });

  test("the tokenizer states the legacy configuration's line comment and closing pairs, less what the SDK has no member for", () => {
    // The legacy configuration also stated the block comment pair, the bracket pair and, on the quote pairs, notIn
    // string and comment: the tokenizer states a line comment only and its pairs have no notIn (A1), and the bracket
    // pair is Studio's.
    expect(GRAMMAR.lineComment).toBe("--");
    expect(GRAMMAR.autoClosingPairs).toEqual([
      { open: "(", close: ")" },
      { open: "'", close: "'" },
      { open: '"', close: '"' },
    ]);
  });

  test("the provider starts from the lexer's initial line state", () => {
    // The data's first state is the lexer's `start` class, outside any comment, where a `/` divides.
    expect(INITIAL_INFLUXQL_LINE_STATE).toEqual({ inBlockComment: false, previous: "start" });
    expect(stateName(INITIAL_TOKENIZER_STATE.main)).toBe("start");
    expect(INITIAL_TOKENIZER_STATE.nested).toBeNull();
    expect(line("/ 2").tokens[0]).toEqual({ start: 0, token: "operator" });
  });
});

describe("InfluxQL's tokens", () => {
  test("each token kind is drawn in its token type, at the lexer's boundaries", () => {
    const text =
      "select \"t\", temp FROM db..m WHERE host =~ /web/ AND v > 1.5 AND time > now() - 1h AND x = 'a' AND y = $p; -- c";
    // The legacy table: each lexer token's type, the blanks left out.
    const legacy = [
      "keyword",
      "identifier",
      "delimiter",
      "identifier",
      "keyword",
      "identifier",
      "delimiter",
      "delimiter",
      "identifier",
      "keyword",
      "identifier",
      "operator",
      "regexp",
      "keyword",
      "identifier",
      "operator",
      "number",
      "keyword",
      "identifier",
      "operator",
      "identifier",
      "delimiter",
      "delimiter",
      "operator",
      "number",
      "keyword",
      "identifier",
      "operator",
      "string",
      "keyword",
      "identifier",
      "operator",
      "invalid",
      "delimiter",
      "comment",
    ];
    const drawn = grammarLineTokens(GRAMMAR, text)[0] as string[];
    const tokens = lexInfluxql(text).filter((token) => token.kind !== "whitespace");
    expect(tokens.map((token) => drawn[token.start])).toEqual(legacy.map(A1));
    // Every code unit, not only each token's first, is drawn as the lexer reads it.
    expect(drawn).toEqual((lexerLineTokens(text)[0] as string[]).map(A1));
  });

  test("a character the lexer refuses is drawn invalid", () => {
    expect(line("SELECT # FROM m").tokens.find((token) => token.start === 7)?.token).toBe("invalid");
  });

  test("a block comment across lines carries its state, and the next line resumes inside it", () => {
    const first = line("SELECT /* open");
    expect(stateName(first.state.nested)).toBe("block");
    const second = line("DROP DATABASE x */ * FROM m", first.state);
    expect(second.tokens[0]).toEqual({ start: 0, token: "comment" });
    // The comment runs to its close, so the words it holds are never drawn as keywords.
    expect(second.tokens[1]?.start).toBe("DROP DATABASE x */".length);
    expect(second.state.nested).toBeNull();
  });

  test("a regex after an operator on an earlier line keeps its state; after an operand a slash divides", () => {
    const operator = line("SELECT * FROM m WHERE host =~");
    expect(stateName(operator.state.main)).toBe("other");
    expect(line("/web.*/", operator.state).tokens[0]).toEqual({ start: 0, token: "string" });

    const operand = line("SELECT a");
    expect(stateName(operand.state.main)).toBe("start");
    expect(line("/ 2 FROM m", operand.state).tokens[0]).toEqual({ start: 0, token: "operator" });
  });

  test("texts across lines are drawn as the lexer reads the whole text: one tokenisation", () => {
    for (const text of MULTI_LINE_TEXTS) {
      const legacy = wholeTextTokens(text).map((names) => names.map(A1));
      expect({ text, drawn: grammarLineTokens(GRAMMAR, text) }).toEqual({ text, drawn: legacy });
    }
    // The control: the comment's middle line is a comment, not the statement it holds.
    const hidden = MULTI_LINE_TEXTS[1] as string;
    expect(new Set(grammarLineTokens(GRAMMAR, hidden)[1])).toEqual(new Set(["comment"]));
  });
});
