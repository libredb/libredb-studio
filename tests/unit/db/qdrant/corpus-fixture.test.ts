/**
 * Qdrant's committed documentation corpus (tests/fixtures/vector/corpus/qdrant-docs.json, derived by
 * tests/live/vector-corpus-derive.ts; vector-family spec 3.4): the 257 blocks of the pinned commit, each with its
 * source's sha256, no placeholder the corpus fills and every comment reduced to its marker.
 *
 * Qdrant's cases moved out of the shared tests/unit/db/vector/doc-corpus.test.ts with their describe path, titles
 * and assertions kept; the derivation's rules stay there, over small inputs. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names these titles in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PLACEHOLDER_FILL, QDRANT_DOCS_COMMIT } from "../../../live/vector-corpus-derive";

const ROOT = path.resolve(import.meta.dir, "../../../..");

interface QdrantCorpus {
  readonly $generated: { readonly commit: string; readonly fill: readonly (readonly [string, string])[] };
  readonly blocks: readonly { readonly file: string; readonly sourceSha256: string; readonly text: string }[];
}

describe("the committed corpus", () => {
  const qdrant = JSON.parse(
    readFileSync(path.join(ROOT, "tests/fixtures/vector/corpus/qdrant-docs.json"), "utf8"),
  ) as QdrantCorpus;

  test("holds the 257 Qdrant blocks of the pinned commit, one per snippet, each with its source's sha256", () => {
    expect(qdrant.$generated.commit).toBe(QDRANT_DOCS_COMMIT);
    expect(qdrant.$generated.fill).toEqual(PLACEHOLDER_FILL.map(([a, b]) => [a, b]));
    expect(qdrant.blocks).toHaveLength(257);
    expect(new Set(qdrant.blocks.map((block) => block.file)).size).toBe(257);
    for (const block of qdrant.blocks) {
      expect(block.file).toMatch(/\.http\.md$/);
      expect(block.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("no block keeps a placeholder the corpus fills", () => {
    for (const block of qdrant.blocks) {
      for (const [placeholder] of PLACEHOLDER_FILL)
        expect({ file: block.file, holds: block.text.includes(placeholder) }).toEqual({
          file: block.file,
          holds: false,
        });
    }
  });

  test("every comment of every block is reduced to its marker and the word note", () => {
    for (const block of qdrant.blocks) {
      for (const line of block.text.split("\n")) {
        const leading = /^\s*(#|\/\/)(.*)$/.exec(line);
        if (leading !== null)
          expect({ file: block.file, line }).toEqual({
            file: block.file,
            line: line.replace(/(#|\/\/).*$/, "$1 note"),
          });
      }
    }
  });
});
