/**
 * Oxia's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by the SDK's tokenizer
 * and compared code unit by code unit with the package's own lexer (`tokenizeOxiaLine`), drawn as Studio's editor drew
 * it before the grammar was stated as data (tests/helpers/lexer-tokens.ts).
 *
 * Every difference over the corpus is a row of tests/fixtures/editor-grammars/oxia-differences.json, under a class that
 * says what the lexer draws, what the grammar draws, why, and what the first tokenizer contract lacks to remove it.
 * No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through
 * the lexer (`oxiaWords`, `tokenizeOxiaLine`), and the grammar only colours the editor's text.
 *
 * The corpus, tests/fixtures/editor-grammars/corpus.json, is the 116 texts of Studio's own comparison of this grammar
 * through the editor at 806261bb6 (its tests/unit/editor/oxia-declared-grammar.test.ts), written once by a tool from
 * that file: the legacy Oxia generators' texts over Studio's generator corpus, the commands of the Oxia captures, the
 * statements of its Oxia language and lexer tests, and edge texts, at least one for each class and each construct the
 * grammar holds. The two difference files are byte copies of Studio's at the same commit. How Studio registers the
 * grammar under its editor id, with the language's configuration and its themes' rules, is Studio's to hold.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  differenceListRefusals,
  type GrammarDifferences,
  listedRows,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/lexer-tokens";
import { OXIA_RUN_COMMANDS } from "../helpers/runs";

const FIXTURES = path.join(import.meta.dir, "../fixtures/editor-grammars");
const GRAMMAR = manifestJson.engines[0]?.editor.language.tokenizerData as EditorTokenizer;
const DIFFERENCES = JSON.parse(
  readFileSync(path.join(FIXTURES, "oxia-differences.json"), "utf8"),
) as GrammarDifferences;
const CORPUS = JSON.parse(readFileSync(path.join(FIXTURES, "corpus.json"), "utf8")) as readonly string[];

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

describe("Oxia's tokenizer stated as data", () => {
  test("Oxia's tokenizer draws its corpus as the package's lexer does, but for the listed differences, each with its reason", () => {
    expect(CORPUS).toHaveLength(116);
    expect(new Set(CORPUS).size).toBe(CORPUS.length);
    expect(tokenDifferences(CORPUS, lexerLineTokens, (text) => grammarLineTokens(GRAMMAR, text))).toEqual(
      listedRows(DIFFERENCES),
    );
  });

  test("every class of the difference list is named, explained and used", () => {
    expect(differenceListRefusals(DIFFERENCES, TOKEN_NAMES)).toEqual([]);
    expect(DIFFERENCES.classes.map((entry) => entry.id)).toEqual([
      "prompt-blank",
      "verb-dollar-before-blank",
      "verb-left-open",
      "verb-after-eighth-word",
      "in-word-continuation",
    ]);
  });

  test("every console command of the package's run table is in the corpus", () => {
    const commands = Object.values(OXIA_RUN_COMMANDS);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands)
      expect({ command, inCorpus: CORPUS.includes(command) }).toEqual({ command, inCorpus: true });
  });

  test("the corpus draws every token the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states, and the lexer draws the same set.
    const drawn = new Set(CORPUS.flatMap((text) => grammarLineTokens(GRAMMAR, text).flat()));
    expect([...drawn].sort()).toEqual(statedTokens(GRAMMAR));
    const lexed = new Set(CORPUS.flatMap((text) => lexerLineTokens(text).flat()));
    expect([...lexed].sort()).toEqual(statedTokens(GRAMMAR));
  });
});
