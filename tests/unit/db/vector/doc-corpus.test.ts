/**
 * The console grammar's documentation corpus (tests/fixtures/vector/corpus/, derived by
 * tests/live/vector-corpus-derive.ts; vector-family spec 3.4): the derivation's rules over small inputs. Each
 * engine's committed corpus is held by its own tests, tests/unit/db/<engine>/corpus-fixture.test.ts.
 */
import { describe, expect, test } from "bun:test";
import {
  deriveBlock,
  fillPlaceholders,
  flatName,
  httpBlock,
  neutraliseComments,
  PLACEHOLDER_FILL,
} from "../../../live/vector-corpus-derive";

describe("the derivation", () => {
  test("names a snippet by its path, flattened, and keeps a name that is already flat", () => {
    expect(flatName("query-points/simple-dense/http.md")).toBe("query-points__simple-dense.http.md");
    expect(flatName("query-points/hybrid-rrf/_server/http.md")).toBe("query-points__hybrid-rrf___server.http.md");
    expect(flatName("query-points__simple-dense.http.md")).toBe("query-points__simple-dense.http.md");
    expect(() => flatName("query-points/simple-dense/python.md")).toThrow(
      "query-points/simple-dense/python.md is not an http.md snippet",
    );
  });

  test("takes the http block of a snippet, or nothing when it holds none", () => {
    expect(httpBlock("text\n```http\nGET /collections\n```\nmore")).toBe("GET /collections\n");
    expect(httpBlock("```python\nclient.get_collections()\n```")).toBeNull();
  });

  test("fills every placeholder the corpus fills, each everywhere it stands", () => {
    expect(
      fillPlaceholders(
        'POST /collections/{collection_name}/points/{point_id}\n{"using": "{vector_name}", "c": "{collection_name}"}',
      ),
    ).toBe('POST /collections/docs/points/42\n{"using": "text", "c": "docs"}');
    expect(PLACEHOLDER_FILL.map(([placeholder]) => placeholder)).toEqual([
      "{collection_name}",
      "<your-collection>",
      "{vector_name}",
      "{point_id}",
      "{snapshot_name}",
    ]);
  });

  test("replaces the prose of a comment before the request line and of a body comment, keeping the markers", () => {
    expect(
      neutraliseComments('# find the closest points\n// and filter them\nPOST /x\n{\n  "a": 1 // <--- Dense vector\n}'),
    ).toBe('# note\n// note\nPOST /x\n{\n  "a": 1 // note\n}');
  });

  test("leaves // inside a string, an escaped quote and the request line alone", () => {
    const text = 'POST /x // not a body\n{"url": "http://h//p", "q": "say \\"//\\" here"}';
    expect(neutraliseComments(text)).toBe(text);
  });

  test("a # line after the body, the comment of a second request, is neutralised too", () => {
    expect(neutraliseComments("PUT /x\n{}\n\n# Search in the collection\nPOST /y")).toBe(
      "PUT /x\n{}\n\n# note\nPOST /y",
    );
  });

  test("a comment after a string on the same line is still found", () => {
    expect(neutraliseComments('GET /x\n{"a": "b"} // trailing words')).toBe('GET /x\n{"a": "b"} // note');
  });

  test("deriveBlock fills, then neutralises", () => {
    expect(
      deriveBlock(
        '```http\nPOST /collections/{collection_name}/points/query\n{\n  "query": [0.2] // <--- Dense vector\n}\n```',
      ),
    ).toBe('POST /collections/docs/points/query\n{\n  "query": [0.2] // note\n}\n');
  });
});
