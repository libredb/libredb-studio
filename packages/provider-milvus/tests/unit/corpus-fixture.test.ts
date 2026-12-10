/**
 * Milvus's committed request corpus (tests/fixtures/vector/corpus/milvus-requests.json, written by
 * tests/live/vector-corpus.ts from tests/live/vector-corpus-derive.ts; vector-family spec 3.4): the nine requests,
 * each a POST to a Milvus route.
 *
 * Moved from Studio's tests/unit/db/milvus/corpus-fixture.test.ts with its describe path, title and assertions kept.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MILVUS_REQUESTS } from "../live/vector-corpus-derive";

const ROOT = path.resolve(import.meta.dir, "../..");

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
