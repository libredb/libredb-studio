/**
 * The kit's check that a completion table stated as data answers a legacy completion function item by item over a
 * corpus of cursor positions: the oracle each engine's port runs before its legacy code is deleted. The planted tables
 * and the planted legacy functions are tests/helpers/planted-completions.ts; the legacy functions are written by hand,
 * so the equality is between two implementations and not the interpreter and itself.
 *
 * Object names are generated at run time. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { checkDeclaredCompletions, completionCorpus } from "@libredb/provider-sdk/testing";
import {
  commandCompletion,
  commandTokenizer,
  legacyCommandCompletion,
  legacyStatementCompletion,
  plantedObjects,
  statementCompletion,
  statementTokenizer,
} from "../helpers/planted-completions";

const STATEMENTS = [
  "TAKE x OF a::b, [c]]d]::e WHEN y BOTH",
  "take OUT of [db]::[m]\n  , n %% note\nWHEN 'it''s' /* a\nb */ OF x",
  "TAKE x OF [open::\r\nOF [a]::b,c d",
  "OF\r\rTAKE , x OF a.b :: c",
];

const COMMANDS = [
  "% acme box ls --recursive box://b/ --format json",
  "acme boxctl list-items --order=asc --box b --max 3 --zone z -",
  "acme --zone box boxctl head-item --item 'x y' --box \"q\" --trace",
  "peek box://x --lines 4 --endpoint e $x",
  "acme box \\\nls 'unclosed",
];

describe("the kit's completion equality check", () => {
  const objects = plantedObjects();

  test("the corpus holds every cursor offset of each seed, the end included", () => {
    expect(completionCorpus(["ab", ""])).toEqual([
      { text: "ab", offset: 0 },
      { text: "ab", offset: 1 },
      { text: "ab", offset: 2 },
      { text: "", offset: 0 },
    ]);
  });

  test("a table that answers the legacy items has no finding", () => {
    expect(
      checkDeclaredCompletions({
        completionData: statementCompletion(),
        tokenizerData: statementTokenizer(),
        corpus: completionCorpus(STATEMENTS),
        objects,
        legacy: (text, offset) => legacyStatementCompletion(text, offset, objects),
      }),
    ).toEqual([]);
    expect(
      checkDeclaredCompletions({
        completionData: commandCompletion(),
        tokenizerData: commandTokenizer(),
        corpus: completionCorpus(COMMANDS),
        objects,
        legacy: (text, offset) => legacyCommandCompletion(text, offset, objects),
      }),
    ).toEqual([]);
  });

  test("one differing item is a finding", () => {
    const text = "TAKE x OF a WHEN y";
    const corpus = completionCorpus([text]);
    const legacy = (seed: string, offset: number) => legacyStatementCompletion(seed, offset, objects);
    const check = (change: (table: ReturnType<typeof statementCompletion>) => void, answer = legacy) => {
      const table = statementCompletion();
      change(table);
      return checkDeclaredCompletions({
        completionData: table,
        tokenizerData: statementTokenizer(),
        corpus,
        objects,
        legacy: answer,
      })[0];
    };
    const columns = legacy(text, 0).items.filter((item) => item.kind === "field").length;
    expect(columns).toBe(2);

    // One word removed from the table.
    expect(
      check((table) => {
        ((table.wordLists ?? [])[0] as unknown as { words: string[] }).words.shift();
      }),
    ).toEqual({ text, offset: 0, index: columns, field: "label", declared: "OF", legacy: "BOTH" });
    // One label changed: the source names written plain rather than as inserted.
    const source = text.indexOf("OF") + 3;
    const named = check((table) => {
      ((table.nameLists ?? [])[0] as unknown as { label: string }).label = "plain";
    });
    expect(named).toMatchObject({ text, offset: source, index: 0, field: "label" });
    // One kind changed.
    expect(
      check((table) => {
        ((table.wordLists ?? [])[0] as unknown as { kind: string }).kind = "value";
      }),
    ).toEqual({ text, offset: 0, index: columns, field: "kind", declared: "value", legacy: "keyword" });
    // One start moved by one.
    expect(
      check(
        () => {},
        (seed, offset) => {
          const answer = legacy(seed, offset);
          return answer.items.length === 0 ? answer : { ...answer, start: answer.start + 1 };
        },
      ),
    ).toEqual({ text, offset: 0, index: null, field: "start", declared: 0, legacy: 1 });
  });

  test("a legacy answer with an item more than the table's is a finding at that item", () => {
    const text = "peek ";
    const finding = checkDeclaredCompletions({
      completionData: commandCompletion(),
      tokenizerData: commandTokenizer(),
      corpus: [{ text, offset: text.length }],
      objects,
      legacy: (seed, offset) => {
        const answer = legacyCommandCompletion(seed, offset, objects);
        return {
          ...answer,
          items: [...answer.items, { label: "extra", insertText: "extra", kind: "folder" as const }],
        };
      },
    });
    const count = legacyCommandCompletion(text, text.length, objects).items.length;
    expect(finding).toEqual([
      { text, offset: text.length, index: count, field: "item", declared: undefined, legacy: "extra" },
    ]);
  });
});
