/**
 * kubectl's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by the SDK's
 * tokenizer and compared code unit by code unit with the package's own lexer (`tokenizeKubectlLine`), drawn as Studio's
 * editor drew it before the grammar was stated as data (tests/helpers/lexer-tokens.ts).
 *
 * Every difference over the corpus is a row of tests/fixtures/editor-grammars/kubectl-differences.json, under a class
 * that says what the lexer draws, what the grammar draws, why, and what the first tokenizer contract lacks to remove
 * it. No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through
 * the lexer (`kubectlWords`), and the grammar only colours the editor's text.
 *
 * The corpus is tests/helpers/grammar-corpus.ts: the statements of the legacy suites' kubectl tests, the legacy
 * generators' texts, the language's examples, the lexer test's lines and edge texts, every value-taking global flag
 * among them in each form it is written in. The tokenizer and its difference list were written by the lane's tools from
 * a hand-reviewed source, Oxia's stated grammar re-read for kubectl's lexer, never typed.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { KUBECTL_STATEMENT_EXAMPLES } from "../../src/language";
import { KUBECTL_VALUE_GLOBAL_FLAGS } from "../../src/lexer";
import { GRAMMAR_CORPUS } from "../helpers/grammar-corpus";
import {
  differenceListRefusals,
  type GrammarDifferences,
  listedRows,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/lexer-tokens";
import { READER_CORPUS } from "../helpers/reader-corpus";

const FIXTURES = path.join(import.meta.dir, "../fixtures/editor-grammars");
const DIFFERENCES = JSON.parse(
  readFileSync(path.join(FIXTURES, "kubectl-differences.json"), "utf8"),
) as GrammarDifferences;

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** The manifest's tokenizer, which every title reads. */
function grammar(): EditorTokenizer {
  const [engine] = manifestJson.engines;
  if (engine === undefined) throw new Error("The manifest states no engine.");
  const stated = (engine.editor.language as { tokenizerData?: EditorTokenizer }).tokenizerData;
  if (stated === undefined) throw new Error("The manifest states no editor.language.tokenizerData.");
  return stated;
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

describe("kubectl's tokenizer stated as data", () => {
  test("kubectl's tokenizer draws its corpus as the package's lexer does, but for the listed differences, each with its reason", () => {
    expect(GRAMMAR_CORPUS).toHaveLength(514);
    expect(new Set(GRAMMAR_CORPUS).size).toBe(GRAMMAR_CORPUS.length);
    // The legacy suites' statements, the language's examples and every value-taking global flag are drawn here.
    for (const text of [...READER_CORPUS.seeds, ...KUBECTL_STATEMENT_EXAMPLES])
      expect({ text, inCorpus: GRAMMAR_CORPUS.includes(text) }).toEqual({ text, inCorpus: true });
    for (const flag of KUBECTL_VALUE_GLOBAL_FLAGS) {
      const text = `kubectl ${flag} value get pods`;
      expect({ text, inCorpus: GRAMMAR_CORPUS.includes(text) }).toEqual({ text, inCorpus: true });
    }
    expect(tokenDifferences(GRAMMAR_CORPUS, lexerLineTokens, (text) => grammarLineTokens(grammar(), text))).toEqual(
      listedRows(DIFFERENCES),
    );
  });

  test("every class of the difference list is named, explained and used", () => {
    expect(differenceListRefusals(DIFFERENCES, TOKEN_NAMES)).toEqual([]);
    expect(DIFFERENCES.classes.map((entry) => entry.id)).toEqual([
      "dollar-blank",
      "quoted-flag-before-command",
      "after-double-dash",
      "lone-dash-command",
      "refused-later-in-word",
      "in-word-continuation",
    ]);
  });

  test("the corpus draws every token the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(grammar(), GRAMMAR_CORPUS)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states, and the lexer draws the same set.
    const drawn = new Set(GRAMMAR_CORPUS.flatMap((text) => grammarLineTokens(grammar(), text).flat()));
    expect([...drawn].sort()).toEqual(statedTokens(grammar()));
    const lexed = new Set(GRAMMAR_CORPUS.flatMap((text) => lexerLineTokens(text).flat()));
    expect([...lexed].sort()).toEqual(statedTokens(grammar()));
  });

  test("a value-taking global flag's value is never drawn the command, whatever its spelling", () => {
    // `--as` is a prefix of `--as-group`, and `--user` of `--username`: each spelling is read as a whole word, so the
    // value of the longer one is passed over too, and a longer word that is no value flag takes no value.
    for (const flag of KUBECTL_VALUE_GLOBAL_FLAGS) {
      const text = `kubectl ${flag} value get pods`;
      const [tokens] = grammarLineTokens(grammar(), text);
      const at = (word: string) => tokens?.[text.indexOf(` ${word} `) + 1];
      expect({ flag, value: at("value"), command: at("get") }).toEqual({
        flag,
        value: "identifier",
        command: "keyword",
      });
    }
    const [longer] = grammarLineTokens(grammar(), "kubectl --as-groupx get pods");
    expect(longer?.[20]).toBe("keyword");
  });
});
