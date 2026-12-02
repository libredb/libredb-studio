/**
 * A package engine's tokenizer stated as data (`editor.language.tokenizerData`) draws its tabs through the real
 * Monaco editor: served in its catalog entry, registered under its Monaco id by `declaredTokenizerLanguages` and
 * `registerEditorLanguages`, run by the SDK's tokenizer entry, and compared token by token with a legacy grammar over a
 * corpus (tests/helpers/monaco-oracle.ts).
 *
 * Redis's grammar as data is tests/fixtures/redis/editor-grammar.json, written from `registerRedisLanguage`'s Monarch
 * grammar: the data Redis's switch states. The corpus is built here from the Redis generators, the statements of
 * tests/unit/editor/redis-language.test.ts, the command names of the committed Redis and Valkey captures and the
 * grammar's own word lists, so no token is written by hand.
 *
 * Monaco runs in this file's own process (tests/run-tests.ts); every line it tokenizes is short, and the matcher's step
 * budget bounds each line, so nothing here needs a bounded child.
 */
// oxlint-disable no-await-in-loop -- the theme case colorizes under one theme at a time, on purpose: the theme is global.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type * as Monaco from "monaco-editor";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import type { ColumnSchema } from "@/lib/db/types";
import { declaredTokenizerLanguages, registerEditorLanguages } from "@/lib/db/editor-language";
import { REDIS_GENERATORS } from "@/lib/db/providers/keyvalue/redis-generators";
import { registerRedisLanguage } from "@/lib/db/providers/keyvalue/redis-editor-syntax";
import { defineStudioThemes } from "@/lib/editor/monaco-theme";
import { COLUMN_SETS, PATHS, SCOPES } from "../../fixtures/query-generators/generator-corpus";
import { lineTokens, loadMonacoEditor, recordingMonaco, tokenDifferences } from "../../helpers/monaco-oracle";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

const FIXTURES = path.join(import.meta.dir, "../../fixtures/redis");
const GRAMMAR: EditorTokenizer = JSON.parse(readFileSync(path.join(FIXTURES, "editor-grammar.json"), "utf8"));
const CAPTURES = ["8.10.2", "valkey-9.1.2"].map((capture) =>
  path.join(FIXTURES, capture, "agent-boundary/command-info.json"),
);
const ACCENT = "border-hue-teal/40";

/** The Redis language's Monaco id, which `registerRedisLanguage` registers. */
const LEGACY_ID = "redis";

/** A Monaco id of the monacoLanguageId form, generated at run time, so it is no id Monaco or Studio holds. */
function generatedId(): string {
  return `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

/** Every line break `monaco.editor.tokenize` splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/** The key types the Redis generators read from a `type` column, each a column set of its own. */
const KEY_TYPES = ["string", "hash", "list", "set", "zset", "stream", "ReJSON-RL"];

/**
 * The statements of tests/unit/editor/redis-language.test.ts, copied as data (a test file is not importable): the
 * comment, number, key pattern, quote and continuation cases that file holds the legacy grammar to.
 */
const LANGUAGE_TEST_STATEMENTS = [
  "# Redis commands for key prefix",
  "    # indented",
  "#",
  'SET note "line1 #tag"',
  "GET user:1 # trailing",
  "SET tag #value",
  "0 50 -1 1.5",
  "user:* session:abc:data cache.v2 a/b my-key",
  "* :*",
  '"line1 #tag" "esc \\" still inside" \'a #b\'',
  '"it\'s"',
  'SET note "line1\n#tag"\n# real comment',
  'SET note "line1 #tag"\n# header',
  "#\"'0 9 a Z _ * : { } [ ] ( ) \t . \\",
];

/** Lines no other source gives: a CR inside a key, separators and a tab, letters outside ASCII, numbers and patterns. */
const EDGE_TEXTS = [
  "GET a\rb",
  "SET k\u2028v",
  "SET\tkey\tvalue",
  "SET cl\u00e9 \u00e9t\u00e9 \u00df",
  "SET open 'quote\n# still inside'\n# a comment",
  "1x -1 1.5 1.2.3 -x a-1",
  ":* * *: user:* cache.v2 a/b my-key",
  "{ [ ] } ( ) , ; =",
  "",
];

/** The corpus the Redis generators write: every path, column set and scope of the generator corpus, and each key type. */
function generatorTexts(): string[] {
  const columnSets: (readonly ColumnSchema[])[] = [
    ...COLUMN_SETS,
    ...KEY_TYPES.map((type) => [{ name: "type", type, nullable: true, isPrimary: false }]),
  ];
  const texts: string[] = [];
  // The empty path addresses no key, and the generators refuse it by name, so it writes no text.
  for (const segments of PATHS.filter((path) => path.length > 0)) {
    for (const columns of columnSets) {
      for (const scope of SCOPES) texts.push(REDIS_GENERATORS.table(segments, columns, scope));
      texts.push(REDIS_GENERATORS.select(segments, columns, undefined));
    }
  }
  return texts;
}

/** Each command name of the committed captures, upper and lower case, with arguments. */
function captureTexts(): string[] {
  return CAPTURES.flatMap((file) => {
    const { commands } = JSON.parse(readFileSync(file, "utf8")) as { commands: Record<string, unknown> };
    return Object.keys(commands).flatMap((name) => [
      `${name.toUpperCase()} user:1 0 -1 "value"`,
      `${name.toLowerCase()} key MATCH x:* COUNT 50`,
    ]);
  });
}

/** Each word of `grammar`'s lists in upper, lower and capitalised case. */
function wordTexts(grammar: Monaco.languages.IMonarchLanguage): string[] {
  const words = [...(grammar.keywords as string[]), ...(grammar.modifiers as string[])];
  return words.map((word) =>
    [word.toUpperCase(), word.toLowerCase(), `${word[0]}${word.slice(1).toLowerCase()}`].join(" "),
  );
}

/** The lines of `texts` whose step budget the SDK's tokenizer runs out of, each text read from its first line on. */
function exhaustedLines(tokenizer: EditorTokenizer, texts: readonly string[]): string[] {
  const compiled = compileTokenizer(tokenizer);
  return texts.flatMap((text) => {
    let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
    return text.split(LINE_BREAK).flatMap((line) => {
      const read = tokenizeEditorLine(compiled, line, state);
      state = read.state;
      return read.exhausted ? [line] : [];
    });
  });
}

let monaco: typeof Monaco;

beforeAll(async () => {
  monaco = await loadMonacoEditor();
}, 60_000);

describe("Redis's grammar stated as data", () => {
  test("a package engine's declared tokenizer registers under its Monaco id and tokenizes Redis's corpus as the legacy grammar does", () => {
    expect(monaco.languages.getLanguages().map(({ id }) => id)).not.toContain(LEGACY_ID);
    const recorded = recordingMonaco(monaco);
    registerRedisLanguage(recorded.monaco);
    const [[legacyId, legacyGrammar]] = recorded.recording.monarch as [[string, Monaco.languages.IMonarchLanguage]];
    expect(legacyId).toBe(LEGACY_ID);
    // The fixture's word lists are the legacy grammar's, in its order.
    expect(GRAMMAR.wordLists).toEqual([
      { name: "keywords", words: legacyGrammar.keywords },
      { name: "modifiers", words: legacyGrammar.modifiers },
    ]);

    const monacoId = generatedId();
    const { catalog, engine } = plantedEditorEngine({
      tokenizer: { monacoId, accent: ACCENT, tokenizerData: GRAMMAR },
    });
    expect(engine.client.editor.language.tokenizerData).toEqual(GRAMMAR);
    registerEditorLanguages(recorded.monaco, declaredTokenizerLanguages(catalog));
    expect(recorded.recording.tokensProviders).toEqual([monacoId]);
    expect(recorded.recording.monarch.map(([id]) => id)).toEqual([LEGACY_ID]);
    const configurations = new Map(recorded.recording.configurations);
    expect(configurations.get(monacoId)).toEqual(configurations.get(LEGACY_ID));

    const corpus = [
      ...generatorTexts(),
      ...LANGUAGE_TEST_STATEMENTS,
      ...captureTexts(),
      ...wordTexts(legacyGrammar),
      ...EDGE_TEXTS,
    ];
    expect(corpus.length).toBeGreaterThan(100);
    expect(tokenDifferences(monaco, corpus, LEGACY_ID, monacoId)).toEqual([]);
    expect(exhaustedLines(GRAMMAR, corpus)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states.
    const drawn = new Set(corpus.flatMap((text) => lineTokens(monaco, text, monacoId).flat()));
    expect([...drawn].sort()).toEqual(["comment", "function", "identifier", "keyword", "number", "plain", "string"]);
  });

  test("the corpus comparison names every difference by line, offset and both tokens", () => {
    // The grammar with one keyword moved to the other list: exactly the runs the legacy grammar draws as that keyword
    // differ, each drawn as a function instead.
    const [keywords, modifiers] = GRAMMAR.wordLists as [
      EditorTokenizer["wordLists"][number],
      EditorTokenizer["wordLists"][number],
    ];
    const moved = "SCAN";
    const control: EditorTokenizer = {
      ...GRAMMAR,
      wordLists: [
        { name: keywords.name, words: keywords.words.filter((word) => word !== moved) },
        { name: modifiers.name, words: [...modifiers.words, moved] },
      ],
    };
    const monacoId = generatedId();
    const { catalog } = plantedEditorEngine({ tokenizer: { monacoId, accent: ACCENT, tokenizerData: control } });
    registerEditorLanguages(monaco, declaredTokenizerLanguages(catalog));
    registerRedisLanguage(monaco);
    const texts = ["SCAN 0 MATCH user:* COUNT 50", "GET k\n  scan 0 scanner", "# SCAN in a comment", "TYPE k"];

    const expected = texts.flatMap((text, textIndex) =>
      text.split(LINE_BREAK).flatMap((line, lineIndex) =>
        [...line.matchAll(/[a-zA-Z_][\w:.*/-]*/g)]
          .filter((match) => match[0].toUpperCase() === moved && !line.trimStart().startsWith("#"))
          .map((match) => ({
            text: textIndex,
            line: lineIndex,
            offset: match.index,
            length: moved.length,
            legacy: "keyword",
            declared: "function",
          })),
      ),
    );
    expect(expected.map(({ text, line, offset }) => [text, line, offset])).toEqual([
      [0, 0, 0],
      [1, 1, 2],
    ]);
    expect(tokenDifferences(monaco, texts, LEGACY_ID, monacoId)).toEqual(expected);
  });
});

describe("the theme", () => {
  test("every token a declared tokenizer may draw is a rule of both Studio themes, invalid the base themes' own, and plain the editor's foreground", async () => {
    const schema = JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } };
    const names = schema.$defs.editorTokenName.enum;
    const recorded = recordingMonaco(monaco);
    defineStudioThemes(recorded.monaco);
    const { themes } = recorded.recording;
    expect(themes.length).toBe(2);
    for (const [, theme] of themes) {
      const ruled = theme.rules.map((rule) => rule.token);
      expect([...new Set([...ruled, "invalid", "plain"])].sort()).toEqual([...names].sort());
    }

    // A language whose one token per line is the line's text, so each name is drawn alone.
    const probeId = generatedId();
    const undeclared = `x${randomUUID().replaceAll("-", "")}`;
    const state: Monaco.languages.IState = { clone: () => state, equals: (other) => other === state };
    monaco.languages.register({ id: probeId });
    monaco.languages.setTokensProvider(probeId, {
      getInitialState: () => state,
      tokenize: (line) => ({ tokens: [{ startIndex: 0, scopes: line === "plain" ? "" : line }], endState: state }),
    });
    const classOf = async (name: string): Promise<string> => {
      const html = await monaco.editor.colorize(name, probeId, {});
      const drawn = /class="(mtk[^"]*)"/.exec(html)?.[1];
      if (drawn === undefined) throw new Error(`no token class drawn for ${name}: ${html}`);
      return drawn;
    };
    for (const [themeName] of themes) {
      // One theme at a time: the theme is the editor's global state, so each colorize must finish under its own.
      monaco.editor.setTheme(themeName);
      const foreground = await classOf(undeclared);
      expect([themeName, await classOf("plain")]).toEqual([themeName, foreground]);
      expect([themeName, await classOf("invalid")]).not.toEqual([themeName, foreground]);
    }
  });
});
