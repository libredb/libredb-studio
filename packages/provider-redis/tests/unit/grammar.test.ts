/**
 * Redis's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by the SDK's tokenizer
 * and compared run by run with the tokens the legacy Monarch grammar (`registerRedisLanguage`) drew through the real
 * Monaco editor, over a corpus.
 *
 * The tokenizer data is a byte copy of Studio's tests/fixtures/redis/editor-grammar.json at ee6a8a52f, the grammar
 * Studio's own test (tests/unit/editor/package-tokenizer.test.ts) compared with the legacy grammar through the editor.
 * The corpus, tests/fixtures/editor-grammar/corpus.json, is that test's corpus at the same commit, its first occurrence
 * of each text in its order: the legacy Redis generators' texts over Studio's generator corpus and each key type, the
 * statements of the legacy language test, each command name of the 8.10.2 and Valkey 9.1.2 captures, each word of the
 * grammar's two lists in three cases, and edge texts. tests/fixtures/editor-grammar/legacy-tokens.json holds, per text
 * and line, the runs the legacy grammar drew through Monaco (`lineTokens` of Studio's tests/helpers/monaco-oracle.ts,
 * Monarch's `source` and the empty scope read as `plain`). Both were written once by a tool run at that commit. How
 * Studio registers the grammar under its editor id, with the language's configuration and its themes' rules, is
 * Studio's to hold.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { exhaustedLines, grammarLineRuns, type LineRuns } from "../helpers/grammar-tokens";

const FIXTURES = path.join(import.meta.dir, "../fixtures");
const GRAMMAR = manifestJson.engines[0]?.editor.language.tokenizerData as EditorTokenizer;
const CORPUS = JSON.parse(readFileSync(path.join(FIXTURES, "editor-grammar/corpus.json"), "utf8")) as readonly string[];
const LEGACY = JSON.parse(
  readFileSync(path.join(FIXTURES, "editor-grammar/legacy-tokens.json"), "utf8"),
) as readonly LineRuns[][];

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

describe("Redis's tokenizer stated as data", () => {
  test("Redis's tokenizer data draws the legacy grammar's tokens over the corpus", () => {
    // 477 distinct texts, each with the legacy grammar's runs.
    expect(CORPUS).toHaveLength(477);
    expect(new Set(CORPUS).size).toBe(CORPUS.length);
    expect(LEGACY).toHaveLength(CORPUS.length);
    const differing = CORPUS.flatMap((text, index) => {
      const declared = grammarLineRuns(GRAMMAR, text);
      return JSON.stringify(declared) === JSON.stringify(LEGACY[index])
        ? []
        : [{ text, declared, legacy: LEGACY[index] }];
    });
    expect(differing).toEqual([]);
  });

  test("no corpus line exhausts the step budget, and the corpus draws every token the grammar states", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    // Not vacuous: the corpus draws every token the grammar states and `plain`, the token of text no rule matches, and
    // the legacy grammar drew the same set, each a name a declared tokenizer may draw.
    const expected = [...statedTokens(GRAMMAR), "plain"].sort();
    const drawn = new Set(
      CORPUS.flatMap((text) => grammarLineRuns(GRAMMAR, text).flatMap((line) => line.map(([, token]) => token))),
    );
    expect([...drawn].sort()).toEqual(expected);
    const legacy = new Set(LEGACY.flatMap((lines) => lines.flatMap((line) => line.map(([, token]) => token))));
    expect([...legacy].sort()).toEqual(["comment", "function", "identifier", "keyword", "number", "plain", "string"]);
    expect([...legacy].sort()).toEqual(expected);
    for (const token of legacy) expect(TOKEN_NAMES).toContain(token);
  });

  test("the word lists are the legacy grammar's, in its order", () => {
    // The tokenizer data is the byte copy of Studio's grammar fixture, which Studio's test held to the legacy grammar's
    // `keywords` and `modifiers`, in their order.
    const fixture = readFileSync(path.join(FIXTURES, "editor-grammar.json"), "utf8");
    expect(GRAMMAR).toEqual(JSON.parse(fixture));
    expect(GRAMMAR.wordLists?.map(({ name }) => name)).toEqual(["keywords", "modifiers"]);
    // The corpus holds each word of the legacy lists in three cases, written from the legacy grammar in its order, so
    // the lists' words read off the corpus in that order are the lists' own.
    const words = (GRAMMAR.wordLists ?? []).flatMap(({ words: listed }) => listed);
    const wordTexts = words.map((word) =>
      [word.toUpperCase(), word.toLowerCase(), `${word[0]}${word.slice(1).toLowerCase()}`].join(" "),
    );
    const positions = wordTexts.map((text) => CORPUS.indexOf(text));
    expect(positions.filter((position) => position === -1)).toEqual([]);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});
