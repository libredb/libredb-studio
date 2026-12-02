/**
 * The phase 0 verdict on a Milvus console text (vector-family spec 3.4, 3.9, E10, E25, E34, VF2, VF9): the shared
 * grammar plus every phase 0 rule except the version gates, the two functions the package's console call runs first,
 * so a text it refuses is never sent. Studio's legacy guard.ts answered the browser's verdict with these two functions
 * (`milvusRefusal`, its body below as `phase0Refusal`); the package holds no guard module, because under the console
 * data the browser's verdict is the grammar alone, and the package's call refuses the rest before anything reaches the
 * server. The confirmation gate's class reading is the language data's.
 */
import { describe, expect, test } from "bun:test";
import { RequestRefusal } from "@libredb/provider-sdk/console";
import { milvusPhase0, parseMilvusRequest } from "../../src/request";

/** Phase 0 knows no connection, and no phase 0 rule depends on the database. */
const ANY_DATABASE = { database: "default" };

/** The sentence phase 0 refuses `text` with, or undefined where it sends it; anything that is no refusal is thrown. */
function phase0Refusal(text: string): string | undefined {
  try {
    milvusPhase0(parseMilvusRequest(text), ANY_DATABASE);
    return undefined;
  } catch (error) {
    if (!(error instanceof RequestRefusal)) throw error;
    return error.message;
  }
}

/** The server's verdict on the same text, through request.ts. */
function serverVerdict(text: string): { phase: number; message: string } | undefined {
  try {
    milvusPhase0(parseMilvusRequest(text), { database: "default" });
    return undefined;
  } catch (error) {
    if (!(error instanceof RequestRefusal)) throw error;
    return { phase: error.phase, message: error.message };
  }
}

const SEARCH = (extra: string) =>
  `POST entities/search\n{"collectionName": "docs_int64", "annsField": "vec", "data": [[0.1, 0.2]]${extra}}`;
const HYBRID = (rerank: string, sub = "") =>
  `POST entities/hybrid_search\n{"collectionName": "docs_varchar", "search": [{"annsField": "f16", "data": [[0.1, 0.2]]${sub}}], "rerank": ${rerank}}`;

describe("phase 0's verdict", () => {
  test("accepts a valid text", () => {
    expect(phase0Refusal('POST /v2/vectordb/collections/list\n{"dbName": "default"}')).toBeUndefined();
  });

  test("refuses a write with the server's own sentence", () => {
    expect(phase0Refusal('POST /v2/vectordb/entities/insert\n{"collectionName": "c", "data": []}')).toBe(
      serverVerdict('POST /v2/vectordb/entities/insert\n{"collectionName": "c", "data": []}')?.message,
    );
  });

  test("a text refused only by a version gate passes phase 0: only the open session holds the version (3.9)", () => {
    expect(
      phase0Refusal('POST entities/query\n{"collectionName": "c", "orderByFields": ["seq:desc"]}'),
    ).toBeUndefined();
  });
});

describe("one verdict for each text, at phase 0 (E25)", () => {
  test.each([
    ['POST entities/query\n{"collectionName": "c", "collectionName": "d"}', "a duplicate key, refused by the grammar"],
    [
      'POST entities/query\n{"collectionName": "c", "exprParams": {"__proto__": 1}}',
      "__proto__, refused by the grammar",
    ],
    ['POST entities/query\n{"collectionName": "c", "exprParams": {"constructor": 1}}', "constructor in exprParams"],
    ['POST entities/query\n{"collectionName": "c", "exprParams": {"prototype": 1}}', "prototype in exprParams"],
    [SEARCH(', "data": [{"constructor": 0.5}]').replace('"data": [[0.1, 0.2]], ', ""), "constructor in a sparse map"],
    [SEARCH(', "data": [{"prototype": 0.5}]').replace('"data": [[0.1, 0.2]], ', ""), "prototype in a sparse map"],
    ['POST entities/query\n{"collectionName": "c", "limit": 0}', "an explicit limit 0"],
    ["POST https://milvus.example/v2/vectordb/collections/list", "an absolute URL on the request line"],
  ])("%s (%s)", (text) => {
    const server = serverVerdict(text);
    expect(server?.phase).toBe(0);
    expect(phase0Refusal(text)).toBe(server?.message);
  });
});

describe("the E34 corpus: every input that can name a service is refused in phase 0 (VF2, VF9)", () => {
  test.each([
    [
      SEARCH(
        ', "functionScore": {"functions": [{"name": "rerank", "type": "Rerank", "params": {"provider": "cohere"}}]}',
      ),
      "a model ranker in functionScore on search",
    ],
    [
      HYBRID('{"strategy": "rrf"}').replace('"rerank"', '"functionScore": {"functions": []}, "rerank"'),
      "functionScore on hybrid search",
    ],
    [
      SEARCH(', "functionChains": [{"params": {"endpoint": "http://example.invalid"}}]'),
      "functionChains with an endpoint",
    ],
    [SEARCH(', "searchAggregation": {"fields": ["label"]}'), "searchAggregation"],
    [SEARCH(', "searchParams": {"params": {"endpoint": "http://example.invalid"}}'), "an endpoint in searchParams"],
    [SEARCH(', "searchParams": {"params": {"x": {"url": "http://example.invalid"}}}'), "a nested url in searchParams"],
    [HYBRID('{"strategy": "rrf", "params": {"url": "http://example.invalid"}}'), "a url in rerank.params"],
    [HYBRID('{"strategy": "rrf", "params": {"k": 60, "provider": "x"}}'), "a provider in rerank.params"],
    [HYBRID('{"strategy": "rrf"}', ', "params": {"api_key": "x"}'), "an api_key in a sub-request's params"],
    [SEARCH(', "searchParams": {"credential": "label"}'), "a credential label in searchParams"],
  ])("%s (%s)", (text) => {
    expect(serverVerdict(text)?.phase).toBe(0);
    expect(phase0Refusal(text)).toBe(serverVerdict(text)?.message);
  });
});
