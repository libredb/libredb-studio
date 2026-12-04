/**
 * etcd's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by the SDK's tokenizer
 * and compared code unit by code unit with the package's own lexer (`tokenizeLine`), drawn as Studio's editor drew it
 * before the grammar was stated as data (tests/helpers/lexer-tokens.ts).
 *
 * Every difference over the corpus is a row of tests/fixtures/editor-grammars/etcd-differences.json, under a class that
 * says what the lexer draws, what the grammar draws, why, and what the first tokenizer contract lacks to remove it.
 * No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through
 * the lexer (`tokenizeLine`, `lexLogicalLine`), and the grammar only colours the editor's text.
 *
 * The corpus, tests/fixtures/editor-grammars/corpus.json, is the 213 texts of Studio's own comparison of this grammar
 * through the editor at b81f9b324 (its tests/unit/editor/etcd-declared-grammar.test.ts), written once by a tool from
 * that file and the files it read: the texts of the shared grammar corpus (tests/fixtures/etcd/grammar-corpus.ts here),
 * the legacy etcd generators' texts over Studio's generator corpus, the statements of its etcd language test and of
 * the lexer test's line tokenizing cases, and edge texts, at least one for each class and each construct the grammar
 * holds, each kept at its first occurrence. The grammar and its difference list are byte copies of Studio's
 * tests/fixtures/editor-grammars/etcd.json and etcd-differences.json at the same commit. How Studio registers the
 * grammar under its editor id, with the language's configuration and its themes' rules, is Studio's to hold.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { GRAMMAR_CORPUS } from "../fixtures/etcd/grammar-corpus";
import {
  differenceListRefusals,
  type GrammarDifferences,
  listedRows,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/lexer-tokens";

const FIXTURES = path.join(import.meta.dir, "../fixtures/editor-grammars");
const GRAMMAR = manifestJson.engines[0]?.editor.language.tokenizerData as EditorTokenizer | undefined;
const DIFFERENCES = JSON.parse(
  readFileSync(path.join(FIXTURES, "etcd-differences.json"), "utf8"),
) as GrammarDifferences;
const CORPUS = JSON.parse(readFileSync(path.join(FIXTURES, "corpus.json"), "utf8")) as readonly string[];

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** The manifest's tokenizer, which every title reads. */
function grammar(): EditorTokenizer {
  if (GRAMMAR === undefined) throw new Error("The manifest states no editor.language.tokenizerData.");
  return GRAMMAR;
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

describe("etcd's tokenizer stated as data", () => {
  test("etcd's tokenizer draws its corpus as the package's lexer does, but for the listed differences, each with its reason", () => {
    expect(CORPUS).toHaveLength(213);
    expect(new Set(CORPUS).size).toBe(CORPUS.length);
    // The shared grammar corpus the lexer and the parser are held to is drawn here too.
    for (const { text } of GRAMMAR_CORPUS)
      expect({ text, inCorpus: CORPUS.includes(text) }).toEqual({ text, inCorpus: true });
    expect(tokenDifferences(CORPUS, lexerLineTokens, (text) => grammarLineTokens(grammar(), text))).toEqual(
      listedRows(DIFFERENCES),
    );
  });

  test("every class of the difference list is named, explained and used", () => {
    expect(differenceListRefusals(DIFFERENCES, TOKEN_NAMES)).toEqual([]);
    expect(DIFFERENCES.classes.map((entry) => entry.id)).toEqual([
      "prompt-blank",
      "quoted-txn-blank",
      "in-word-continuation",
      "after-failure-list",
      "after-leading-words",
      "malformed-compare",
      "txn-across-lines",
      "lone-backslash-line",
    ]);
  });

  test("the corpus draws every token the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(grammar(), CORPUS)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states, and the lexer draws the same set.
    const drawn = new Set(CORPUS.flatMap((text) => grammarLineTokens(grammar(), text).flat()));
    expect([...drawn].sort()).toEqual(statedTokens(grammar()));
    const lexed = new Set(CORPUS.flatMap((text) => lexerLineTokens(text).flat()));
    expect([...lexed].sort()).toEqual(statedTokens(grammar()));
  });
});
