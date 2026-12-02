/**
 * Milvus's committed request corpus (tests/fixtures/vector/corpus/milvus-requests.json, written by
 * tests/live/vector-corpus.ts from tests/live/vector-corpus-derive.ts; vector-family spec 3.4): the nine requests,
 * each a POST to a Milvus route.
 *
 * Milvus's case moved out of the shared documentation corpus test with its describe path, title and assertions kept;
 * that test held only the documentation corpus's derivation, which moved into a provider package with its corpus, so
 * it is gone. Milvus's switch removes tests/unit/db/milvus/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MILVUS_REQUESTS } from "../../../live/vector-corpus-derive";

const ROOT = path.resolve(import.meta.dir, "../../../..");

describe("the committed corpus", () => {
  const milvus = JSON.parse(
    readFileSync(path.join(ROOT, "tests/fixtures/vector/corpus/milvus-requests.json"), "utf8"),
  ) as {
    readonly requests: readonly { readonly name: string; readonly text: string }[];
  };

  test("holds the nine Milvus requests, each a POST to a Milvus route", () => {
    expect(milvus.requests).toEqual([...MILVUS_REQUESTS]);
    expect(milvus.requests).toHaveLength(9);
    for (const request of milvus.requests)
      expect(request.text).toMatch(/^(# [^\n]*\n)?POST (\/v2\/vectordb\/)?[a-z_]+\/[a-z_]+\n/);
  });
});
