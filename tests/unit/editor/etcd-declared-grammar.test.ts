/**
 * etcd's editor grammar stated as data, tests/fixtures/editor-grammars/etcd.json, the data etcd's switch states as its
 * `editor.language.tokenizerData`: admitted on a planted package engine, registered under its Monaco id through
 * `declaredTokenizerLanguages` and `registerEditorLanguages`, and compared token by token through the real Monaco
 * editor (tests/helpers/monaco-oracle.ts) with the lexer-driven language `registerEtcdLanguage` registers.
 *
 * Every difference over the corpus is a row of tests/fixtures/editor-grammars/etcd-differences.json, under a class that
 * says what the lexer draws, what the grammar draws, why, and what the first tokenizer contract lacks to remove it.
 * No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through
 * the lexer (`tokenizeLine`, `lexLogicalLine`), which stays the package's own code on the server at the switch, and
 * the grammar only colours the editor's text.
 *
 * The corpus is the shared grammar corpus (tests/fixtures/etcd/grammar-corpus.ts), the etcd generators' texts over the
 * generator corpus, the statements of tests/unit/editor/etcd-language.test.ts and of the line tokenizing cases of
 * tests/unit/db/etcd/lexer.test.ts, and edge texts, at least one for each class and each construct the grammar holds.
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
import { registerEtcdLanguage } from "@/lib/db/providers/keyvalue/etcd/editor-syntax";
import { ETCD_GENERATORS } from "@/lib/db/providers/keyvalue/etcd/generators";
import { defineStudioThemes } from "@/lib/editor/monaco-theme";
import { GRAMMAR_CORPUS } from "../../fixtures/etcd/grammar-corpus";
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

const FIXTURES = path.join(import.meta.dir, "../../fixtures/editor-grammars");
const GRAMMAR: EditorTokenizer = JSON.parse(readFileSync(path.join(FIXTURES, "etcd.json"), "utf8"));
const DIFFERENCES: GrammarDifferences = readGrammarDifferences(path.join(FIXTURES, "etcd-differences.json"));
const ACCENT = "border-hue-teal/40";

/** The etcd language's Monaco id, which `registerEtcdLanguage` registers. */
const LEGACY_ID = "etcd";

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** Every line break `monaco.editor.tokenize` splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * The statements of tests/unit/editor/etcd-language.test.ts, copied as data (a test file is not importable); a line
 * that file reads in a txn's compares is written after a txn line.
 */
const LANGUAGE_TEST_STATEMENTS = ["get /a --prefix 'b c' # note", 'txn\nmod("k") > "0"', "put k a;b", "put k 'open"];

/**
 * The statements of tests/unit/db/etcd/lexer.test.ts's describe blocks "the section and the role of every line
 * (spec 3.3)" and "tokenizeLine (spec 3.3)", copied as data; a case that reads a line from the state another line
 * leaves is written as the lines that leave it.
 */
const LEXER_TEST_STATEMENTS = [
  "\n# c\n  \nget a",
  "get a\n\n  # c\n x",
  "put k 'a\nb'\nget",
  "'ge\nt' k",
  "ge\\\nt k",
  "\\\nget a",
  'txn\n# c\nmod("k") > "0"\n\nput a b\n  \t\u00a0\nget a\n\n# end\nput x y',
  "  get a\n\t\n  # c\n",
  'txn\n  mod("k") > "0"\n\u00a0\n put x',
  'txn \\\n--command-timeout=5s\nmod("k") > "0"',
  "ETCDCTL_API=3 etcdctl --command-timeout 5s txn\n\n",
  "etcdctl\nx",
  "get /a --prefix # note",
  "put k 'a b'\"c\"d $H;",
  'put k "a$x"',
  "put k --a\\\nb",
  "get \\",
  "put k 'ab\ncd' e",
  'put k "a',
  'put k "a\\',
  'put k "a\nb"',
  'put k "a\\\nb"',
  "get ab\\",
  "etc\\\ndctl txn",
  "ETCDCTL_API='x/etcd",
  "ETCDCTL_API='x/etcdc",
  "'A'=\\",
  "--command-timeout '5",
  `put /app/cfg '\na\nb\n${"x".repeat(80)} line 3\n  {"key": 1},\n'`,
  "FOO='\nline 0\nline 1",
  "A0=0 \\\nA1=1 \\\nA2=2 \\",
  "txn",
  "get a",
  "# c",
  'txn\n mod("k") > "0" x\n\nget k --prefix "v" \'w\'\n  # note\nput "a\n \n\n\n put x',
  "get a\n\t# c\n  put b c\n",
];

/**
 * Lines no other source gives: at least one for each class of the difference list and each construct the grammar
 * holds (a lead word that continues, the quoted txn, a txn line that runs on, each leading word), and separators and
 * letters outside ASCII.
 */
const EDGE_TEXTS = [
  "$ etcdctl get /a",
  "a$ b",
  "put k $#",
  "put k $-",
  "get `--prefix`",
  'put k "a"-b',
  "put k a$\\",
  'txn\nmod(k) > "0"',
  'txn\nmod("k")> "0"',
  'txn\nmod("k") > "\\q"',
  'txn\nmod("k")\u200b> "0"',
  'tx\\\nn\nmod("k") > "0"',
  '\'tx\nn\'\nmod("k") > "0"',
  '\'txn\'\nmod("k") > "0"\n\nput k v',
  '"txn"\nmod("k") > "0"\n\nput k v',
  '\'txn\' --command-timeout=5s\nmod("k") > "0"',
  '"txn"\t--command-timeout=5s\nmod("k") > "0"',
  "'txn'x\nget a",
  "etcdctl\\\n\\",
  "txnx\nget a",
  "env-x get a",
  "x/etcdctl2 get a",
  "env ETCDCTL_API=3 /usr/local/bin/etcdctl --command-timeout 5s get /a",
  'txn \\\n--x\nmod("k") > "0"',
  'txn\nversion("k") = "1"\n\nput k v\n\ndel k\n\nget k',
  "get\t/a",
  "get a\rb",
  "put cl\u00e9 \u00e9t\u00e9",
  "",
];

/** The texts the etcd generators write over every path, column set and scope of the generator corpus. */
function generatorTexts(): string[] {
  const texts: string[] = [];
  // The empty path addresses no key, and the generators refuse it by name, so it writes no text.
  for (const segments of PATHS.filter((path) => path.length > 0)) {
    for (const columns of COLUMN_SETS) {
      for (const scope of SCOPES) {
        texts.push(ETCD_GENERATORS.table(segments, columns, scope));
        texts.push(ETCD_GENERATORS.select(segments, columns, scope));
      }
    }
  }
  return texts;
}

/** The corpus, each text once, in the order of its sources. */
const CORPUS = [
  ...new Set([
    ...GRAMMAR_CORPUS.map((entry) => entry.text),
    ...generatorTexts(),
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
  registerEtcdLanguage(recorded.monaco);
  monacoId = generatedId();
  const { catalog, engine } = plantedEditorEngine({ tokenizer: { monacoId, accent: ACCENT, tokenizerData: GRAMMAR } });
  expect(engine.client.editor.language.tokenizerData).toEqual(GRAMMAR);
  registerEditorLanguages(recorded.monaco, declaredTokenizerLanguages(catalog));
}, 60_000);

describe("etcd's grammar stated as data", () => {
  test("etcd's declared grammar registers under its Monaco id with the legacy language's configuration", () => {
    expect(recording.tokensProviders).toEqual([LEGACY_ID, monacoId]);
    expect(recording.monarch).toEqual([]);
    const configurations = new Map(recording.configurations);
    expect(configurations.get(monacoId)).toEqual(configurations.get(LEGACY_ID));
  });

  test("etcd's declared grammar tokenizes its corpus as the lexer-driven language does, but for the listed differences, each with its reason", () => {
    expect(CORPUS.length).toBeGreaterThan(100);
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

  test("etcd's declared grammar draws the legacy language's tokens, each a rule of both Studio themes, invalid the base themes' own, or plain", () => {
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
