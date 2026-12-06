/**
 * A package engine's tokenizer stated as data (`editor.language.tokenizerData`) draws its tabs through the real
 * Monaco editor: served in its catalog entry, registered under its Monaco id by `declaredTokenizerLanguages` and
 * `registerEditorLanguages`, and drawn by Monaco exactly as the SDK's tokenizer entry (`tokenizeEditorLine`) reads the
 * same data line by line, the oracle (tests/helpers/monaco-oracle.ts reads Monaco's tokens).
 *
 * The tokenizer is planted: it states every member a tokenizer may state (word lists read by a rule's `words`, a nested
 * state entered by `push` and left by `pop`, a main state entered by `switchTo` whose `lineEnd` names the state the next
 * line starts in, a rule tried only at the start of a line, `ignoreCase`, the line comment and the closing pairs), over a
 * planted corpus that reaches each of them. An engine's own grammar is held against its legacy grammar by its package's
 * tests, never here.
 *
 * Monaco runs in this file's own process (tests/run-tests.ts); every line it tokenizes is short, and the matcher's step
 * budget bounds each line, so nothing here needs a bounded child.
 */
// oxlint-disable no-await-in-loop -- the theme case colorizes under one theme at a time, on purpose: the theme is global.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type * as Monaco from "monaco-editor";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import { declaredTokenizerLanguages, registerEditorLanguages } from "@/lib/db/editor-language";
import { defineStudioThemes } from "@/lib/editor/monaco-theme";
import { lineTokens, loadMonacoEditor, recordingMonaco, tokenDifferences } from "../../helpers/monaco-oracle";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

const ACCENT = "border-hue-teal/40";

/** A Monaco id of the monacoLanguageId form, generated at run time, so it is no id Monaco or Studio holds. */
function generatedId(): string {
  return `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

/** Every line break `monaco.editor.tokenize` splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * A planted tokenizer stating every member: `root` reads a comment only at the start of a line, pushes `quoted` at a
 * double quote, reads numbers, draws a word as `keyword` or `function` where one of its two lists holds it (case
 * ignored) and as `identifier` otherwise, refuses `;` and `=` as `invalid`, and switches to `block` at `{`; `quoted` pops
 * at its closing quote; `block` switches back at `}`, and a line that ends inside it starts the next line in `root`.
 */
const PLANTED: EditorTokenizer = {
  ignoreCase: true,
  wordLists: [
    { name: "verbs", words: ["fetch", "store", "drop"] },
    { name: "flags", words: ["limit", "after"] },
  ],
  states: [
    {
      name: "root",
      rules: [
        { pattern: "^\\s*#.*$", token: "comment" },
        { pattern: '"', token: "string", push: "quoted" },
        { pattern: "-?\\b\\d+(\\.\\d+)?\\b", token: "number" },
        {
          pattern: "[a-zA-Z_][\\w:.*/-]*",
          token: "identifier",
          words: [
            { list: "verbs", token: "keyword" },
            { list: "flags", token: "function" },
          ],
        },
        { pattern: "[;=]", token: "invalid" },
        { pattern: "\\{", token: "operator", switchTo: "block" },
      ],
    },
    {
      name: "quoted",
      rules: [
        { pattern: '[^"\\\\]+', token: "string" },
        { pattern: "\\\\.", token: "string" },
        { pattern: '"', token: "string", pop: true },
      ],
    },
    {
      name: "block",
      lineEnd: "root",
      rules: [
        { pattern: "\\}", token: "operator", switchTo: "root" },
        { pattern: "[^}]+", token: "comment" },
      ],
    },
  ],
  lineComment: "#",
  autoClosingPairs: [
    { open: '"', close: '"' },
    { open: "{", close: "}" },
  ],
};

/** The planted corpus: each member of {@link PLANTED} reached, alone and across lines. */
const CORPUS = [
  "FETCH user:1 LIMIT 10",
  "fetch a after 1.5 Store",
  'store k "v \\" w" -3',
  "drop x; y = 2",
  "# a comment",
  "  # an indented comment",
  "fetch # not a comment here",
  "{ inside the block } fetch",
  "{ a block the line ends in\nfetch after the block, read from root",
  '"a quote left open\ncontinues" fetch',
  "unknown words 1x 1.2.3 -x a-1",
  "\tcl\u00e9 \u00e9t\u00e9 store",
  "",
];

/** `text` read by the SDK's tokenizer: per line, one token name per UTF-16 code unit, each line from the last's state. */
function sdkTokens(tokenizer: EditorTokenizer, text: string): string[][] {
  const compiled = compileTokenizer(tokenizer);
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeEditorLine(compiled, line, state);
    expect({ line, exhausted: read.exhausted }).toEqual({ line, exhausted: false });
    state = read.state;
    return [...line].flatMap((_, at) => {
      const token = read.tokens.findLast(({ start }) => start <= at)?.token;
      if (token === undefined) throw new Error(`no token at ${at} of ${JSON.stringify(line)}`);
      return [token];
    });
  });
}

let monaco: typeof Monaco;

beforeAll(async () => {
  monaco = await loadMonacoEditor();
}, 60_000);

describe("a tokenizer stated as data", () => {
  test("a package engine's declared tokenizer registers under its Monaco id and Monaco draws every line as the SDK's tokenizer reads it", () => {
    const monacoId = generatedId();
    const recorded = recordingMonaco(monaco);
    const { catalog, engine } = plantedEditorEngine({
      tokenizer: { monacoId, accent: ACCENT, tokenizerData: PLANTED },
    });
    expect(engine.client.editor.language.tokenizerData).toEqual(PLANTED);
    registerEditorLanguages(recorded.monaco, declaredTokenizerLanguages(catalog));
    expect(recorded.recording.tokensProviders).toEqual([monacoId]);
    expect(recorded.recording.monarch).toEqual([]);
    const configurations = new Map(recorded.recording.configurations);
    expect(configurations.get(monacoId)).toMatchObject({
      comments: { lineComment: "#" },
      autoClosingPairs: [
        { open: '"', close: '"' },
        { open: "{", close: "}" },
      ],
    });

    for (const text of CORPUS) {
      expect({ text, tokens: lineTokens(monaco, text, monacoId) }).toEqual({ text, tokens: sdkTokens(PLANTED, text) });
    }
    // Not vacuous: the corpus draws every token the planted tokenizer states.
    const drawn = new Set(CORPUS.flatMap((text) => lineTokens(monaco, text, monacoId).flat()));
    expect([...drawn].sort()).toEqual([
      "comment",
      "function",
      "identifier",
      "invalid",
      "keyword",
      "number",
      "operator",
      "plain",
      "string",
    ]);
  });

  test("the corpus comparison names every difference by line, offset and both tokens", () => {
    // The tokenizer with one word moved to the other list, registered beside the planted one: exactly the runs the
    // planted tokenizer draws as that word differ, each drawn as a function instead of a keyword.
    const [verbs, flags] = PLANTED.wordLists as [
      EditorTokenizer["wordLists"][number],
      EditorTokenizer["wordLists"][number],
    ];
    const moved = "fetch";
    const control: EditorTokenizer = {
      ...PLANTED,
      wordLists: [
        { name: verbs.name, words: verbs.words.filter((word) => word !== moved) },
        { name: flags.name, words: [...flags.words, moved] },
      ],
    };
    const plantedId = generatedId();
    const controlId = generatedId();
    for (const [monacoId, tokenizerData] of [
      [plantedId, PLANTED],
      [controlId, control],
    ] as const) {
      const { catalog } = plantedEditorEngine({ tokenizer: { monacoId, accent: ACCENT, tokenizerData } });
      registerEditorLanguages(monaco, declaredTokenizerLanguages(catalog));
    }
    const texts = ["FETCH user:1 LIMIT 10", "store k\n  fetch 0 fetcher", "# fetch in a comment", "drop k"];

    const expected = texts.flatMap((text, textIndex) =>
      text.split(LINE_BREAK).flatMap((line, lineIndex) =>
        [...line.matchAll(/[a-zA-Z_][\w:.*/-]*/g)]
          .filter((match) => match[0].toLowerCase() === moved && !line.trimStart().startsWith("#"))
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
    expect(tokenDifferences(monaco, texts, plantedId, controlId)).toEqual(expected);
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
