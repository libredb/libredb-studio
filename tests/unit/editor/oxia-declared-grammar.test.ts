/**
 * Oxia's editor grammar stated as data, tests/fixtures/editor-grammars/oxia.json, the data Oxia's switch states as its
 * `editor.language.tokenizerData`: admitted on a planted package engine, registered under its Monaco id through
 * `declaredTokenizerLanguages` and `registerEditorLanguages`, and compared token by token through the real Monaco
 * editor (tests/helpers/monaco-oracle.ts) with the lexer-driven language `registerOxiaLanguage` registers.
 *
 * Every difference over the corpus is a row of tests/fixtures/editor-grammars/oxia-differences.json, under a class that
 * says what the lexer draws, what the grammar draws, why, and what the first tokenizer contract lacks to remove it.
 * No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through
 * the lexer (`oxiaWords`, `tokenizeOxiaLine`), which stays the package's own code on the server at the switch, and the
 * grammar only colours the editor's text.
 *
 * The corpus is the Oxia generators' texts over the generator corpus, the commands of the Oxia captures
 * (`OXIA_RUN_COMMANDS`), the statements of tests/unit/editor/oxia-language.test.ts and of the tokenizing cases of
 * tests/unit/db/oxia/lexer.test.ts, and edge texts, at least one for each class and each construct the grammar holds.
 *
 * Monaco runs in this file's own process (tests/run-tests.ts); every line it tokenizes is short, and the matcher's step
 * budget bounds each line, so nothing here needs a bounded child.
 */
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
import { declaredTokenizerLanguages, registerEditorLanguages } from "@/lib/db/editor-language";
import { registerOxiaLanguage } from "@/lib/db/providers/keyvalue/oxia/editor-syntax";
import { OXIA_GENERATORS } from "@/lib/db/providers/keyvalue/oxia/generators";
import { defineStudioThemes } from "@/lib/editor/monaco-theme";
import { COLUMN_SETS, PATHS, SCOPES } from "../../fixtures/query-generators/generator-corpus";
import {
  differenceListRefusals,
  differenceRows,
  type GrammarDifferences,
  listedRows,
  readGrammarDifferences,
} from "../../helpers/grammar-differences";
import {
  lineTokens,
  loadMonacoEditor,
  type MonacoRecording,
  recordingMonaco,
  tokenDifferences,
} from "../../helpers/monaco-oracle";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";
import { OXIA_RUN_COMMANDS } from "../../live/oxia-live-support";

const FIXTURES = path.join(import.meta.dir, "../../fixtures/editor-grammars");
const GRAMMAR: EditorTokenizer = JSON.parse(readFileSync(path.join(FIXTURES, "oxia.json"), "utf8"));
const DIFFERENCES: GrammarDifferences = readGrammarDifferences(path.join(FIXTURES, "oxia-differences.json"));
const ACCENT = "border-hue-teal/40";

/** The Oxia language's Monaco id, which `registerOxiaLanguage` registers. */
const LEGACY_ID = "oxia";

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** Every line break `monaco.editor.tokenize` splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/** The statements of tests/unit/editor/oxia-language.test.ts, copied as data (a test file is not importable). */
const LANGUAGE_TEST_STATEMENTS = ["$ oxia client get -t floor 'a b' $x # note", "get 'a\nb'"];

/**
 * The statements of tests/unit/db/oxia/lexer.test.ts's describe blocks "tokenizeOxiaLine: the role of each token" and
 * "the two readings agree on one-line command lines", copied as data; a case that reads a line from the state another
 * line leaves is written as the two lines.
 */
const LEXER_TEST_STATEMENTS = [
  "get /a",
  "oxia client get /a -v",
  "$ oxia client list --prefix /a/",
  "oxia client -a h:6648 get /a",
  "oxia client --namespace=ns get /a",
  "get 'a b' # read it",
  "'oxia' get",
  "get $HOME",
  "get a; list",
  "# only a comment",
  "-t floor get k",
  "'get' /a",
  "ox'ia' get",
  "get /a\n# done\noxia client get /b",
  "oxia client \\\nget /a",
  "oxi\\",
  "oxia client get 'a",
  "oxia client get /a",
  "$ oxia client list --prefix /a/ --limit 50",
  "% oxia get -t floor /a",
  "oxia client -a host:6648 -n ns get /a",
  "oxia client --request-timeout 5s get /a",
  "oxia client --namespace=ns range-scan a b",
  "'oxia' client get /a",
  "oxia 'client' get /a",
  "oxia client 'get' /a",
  "-v get /a",
  "oxia client put k v",
  "oxia admin list",
  "get my-key -v     # include the version metadata",
];

/**
 * Lines no other source gives: at least one for each class of the difference list and each construct the grammar
 * holds (a lead word that continues, a value flag in each spelling, a continued word, a verb ending in `$`, the verb
 * after the eighth word), and separators and letters outside ASCII.
 */
const EDGE_TEXTS = [
  "$ get /a",
  "% oxia client get /a",
  "a$",
  "lead:$",
  "get$ /a",
  "string:'a",
  "it's",
  'b"',
  "-v -v -v -v -v -v -v -v get /a",
  "get '-'x -'a'b",
  "'it'\\''s'",
  "a$b",
  "get a\\\n#c",
  "oxiax get /a",
  "oxia clientx get /a",
  "-abc get /a",
  "--namespace=ns get /a",
  "--namespace ns get /a",
  "--service-address h:6648 get /a",
  "oxia client --auth-token-file /run/f get /a",
  "-n\nget /a",
  "get \\\n-v /a",
  'get "a $ b" "c$" "$`x"',
  "get a b c\n\n# after\nlist",
  "get\t/a",
  "get a\rb",
  "get cl\u00e9 \u00e9t\u00e9",
  "",
];

/** The texts the Oxia generators write over every path, column set and scope of the generator corpus. */
function generatorTexts(): string[] {
  const texts: string[] = [];
  // The empty path addresses no key, and the generators cannot write it, so it writes no text.
  for (const segments of PATHS.filter((path) => path.length > 0)) {
    for (const columns of COLUMN_SETS) {
      for (const scope of SCOPES) {
        texts.push(OXIA_GENERATORS.table(segments, columns, scope));
        texts.push(OXIA_GENERATORS.select(segments, columns, scope));
      }
    }
  }
  return texts;
}

/** The corpus, each text once, in the order of its sources. */
const CORPUS = [
  ...new Set([
    ...generatorTexts(),
    ...Object.values(OXIA_RUN_COMMANDS),
    ...LANGUAGE_TEST_STATEMENTS,
    ...LEXER_TEST_STATEMENTS,
    ...EDGE_TEXTS,
  ]),
];

/** A Monaco id of the monacoLanguageId form, generated at run time, so it is no id Monaco or Studio holds. */
function generatedId(): string {
  return `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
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

let monaco: typeof Monaco;
let recording: MonacoRecording;
let monacoId: string;

beforeAll(async () => {
  monaco = await loadMonacoEditor();
  const recorded = recordingMonaco(monaco);
  recording = recorded.recording;
  registerOxiaLanguage(recorded.monaco);
  monacoId = generatedId();
  const { catalog, engine } = plantedEditorEngine({ tokenizer: { monacoId, accent: ACCENT, tokenizerData: GRAMMAR } });
  expect(engine.client.editor.language.tokenizerData).toEqual(GRAMMAR);
  registerEditorLanguages(recorded.monaco, declaredTokenizerLanguages(catalog));
}, 60_000);

describe("Oxia's grammar stated as data", () => {
  test("Oxia's declared grammar registers under its Monaco id with the legacy language's configuration", () => {
    expect(recording.tokensProviders).toEqual([LEGACY_ID, monacoId]);
    expect(recording.monarch).toEqual([]);
    const configurations = new Map(recording.configurations);
    expect(configurations.get(monacoId)).toEqual(configurations.get(LEGACY_ID));
  });

  test("Oxia's declared grammar tokenizes its corpus as the lexer-driven language does, but for the listed differences, each with its reason", () => {
    expect(CORPUS.length).toBeGreaterThan(50);
    expect(differenceRows(CORPUS, tokenDifferences(monaco, CORPUS, LEGACY_ID, monacoId))).toEqual(
      listedRows(DIFFERENCES),
    );
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states.
    const drawn = new Set(CORPUS.flatMap((text) => lineTokens(monaco, text, monacoId).flat()));
    expect([...drawn].sort()).toEqual(statedTokens(GRAMMAR));
  });

  test("every class of the difference list is named, explained and used", () => {
    expect(differenceListRefusals(DIFFERENCES, TOKEN_NAMES)).toEqual([]);
  });

  test("Oxia's declared grammar draws the legacy language's tokens, each a rule of both Studio themes, invalid the base themes' own, or plain", () => {
    const legacy = new Set(CORPUS.flatMap((text) => lineTokens(monaco, text, LEGACY_ID).flat()));
    expect(statedTokens(GRAMMAR)).toEqual([...legacy].sort());
    const themes = recordingMonaco(monaco);
    defineStudioThemes(themes.monaco);
    expect(themes.recording.themes.length).toBe(2);
    for (const [name, theme] of themes.recording.themes) {
      const ruled = new Set([...theme.rules.map((rule) => rule.token), "invalid", "plain"]);
      expect([name, statedTokens(GRAMMAR).filter((token) => !ruled.has(token))]).toEqual([name, []]);
    }
  });
});
