/**
 * The engine's own text of a result's JSON documents in the browser (src/lib/results/json-texts.ts): kept by the
 * document itself once the result arrives, and read by whatever writes the document out.
 */
import { describe, expect, test } from "bun:test";
import { appendResultPage } from "@/lib/results/append-page";
import { engineText, exactJson, keepJsonTexts } from "@/lib/results/json-texts";
import type { JsonCellText, QueryResult } from "@/exports/types";

const TEXT = '{"n": 9007199254740993, "p": 0.10000000000000001}';

/** A result as Studio's server answers it over HTTP: one `doc` column of `documents`, with `jsonTexts` beside it. */
function answered(documents: readonly unknown[], jsonTexts?: readonly JsonCellText[]): QueryResult {
  const rows = documents.map((doc, id) => ({ id, doc }));
  const sent = { rows, fields: ["id", "doc"], rowCount: rows.length, executionTime: 1, jsonTexts };
  return JSON.parse(JSON.stringify(sent)) as QueryResult;
}

/** The document of `text`, received with its text. */
function received(text: string): object {
  const { rows } = keepJsonTexts(answered([JSON.parse(text)], [{ row: 0, column: 1, text }]));
  return rows[0]?.doc as object;
}

describe("the texts of a result's JSON documents", () => {
  test("a result arrives without its texts, its rows untouched, and each document it named has its own", () => {
    const result = answered([{ n: "9007199254740993", p: 0.1 }, { n: 1 }], [{ row: 0, column: 1, text: TEXT }]);
    const rest = { ...result };
    delete rest.jsonTexts;
    Object.freeze(result.rows[0]);
    const kept = keepJsonTexts(result);
    expect(kept).toEqual(rest);
    expect("jsonTexts" in kept).toBe(false);
    expect(kept.rows).toBe(result.rows);

    const [first, second] = kept.rows.map(({ doc }) => doc);
    expect(engineText(first)).toBe(TEXT);
    expect(exactJson(first)).toBe('{"n":9007199254740993,"p":0.10000000000000001}');
    expect(engineText(second)).toBeUndefined();
    expect(exactJson(second)).toBeUndefined();
  });

  test("a result that lists no text is answered as it is", () => {
    const result = answered([{ n: 1 }]);
    expect(keepJsonTexts(result)).toEqual(result);
  });

  test("a text goes with its document into another row, another order and another page, and no equal document has it", () => {
    const entry = [{ row: 0, column: 1, text: TEXT }];
    const first = keepJsonTexts(answered([{ n: "9007199254740993" }], entry));
    const page = keepJsonTexts(answered([{ n: "9007199254740993" }, { n: 2 }], entry));
    const { rows } = appendResultPage(first, page);
    const texts = [...rows].reverse().map((row) => engineText({ ...row }.doc));
    expect(texts).toEqual([undefined, TEXT, TEXT]);
    expect(engineText({ n: "9007199254740993" })).toBeUndefined();
  });

  test("an entry that names no document keeps nothing: a row or a column that is not there, null, and any other value", () => {
    const places = [
      { row: 0, column: 0, text: TEXT },
      { row: 0, column: 1, text: TEXT },
      { row: 1, column: 1, text: TEXT },
      { row: 7, column: 1, text: TEXT },
      { row: 0, column: 7, text: TEXT },
    ];
    const { rows } = keepJsonTexts(answered([null, "a masked cell"], places));
    expect(rows).toEqual([
      { id: 0, doc: null },
      { id: 1, doc: "a masked cell" },
    ]);
    for (const value of [null, undefined, "a masked cell", 0, true]) {
      expect(engineText(value)).toBeUndefined();
      expect(exactJson(value)).toBeUndefined();
    }
  });

  test("a document of a column named as a member every object has keeps its text", () => {
    for (const field of ["__proto__", "constructor"]) {
      const sent = `{"rows": [{"${field}": {"n": "9007199254740993"}}], "fields": ["${field}"]}`;
      const result = { ...(JSON.parse(sent) as QueryResult), jsonTexts: [{ row: 0, column: 0, text: TEXT }] };
      expect(engineText(Object.values(keepJsonTexts(result).rows[0] as object)[0])).toBe(TEXT);
    }
  });
});

describe("a document written from its text", () => {
  test("is spaced as JSON.stringify spaces it, its numbers as the engine wrote them and everything else as parsed", () => {
    // The same document with a letter as the engine may escape it, and as it is.
    for (const letter of ["\\u0130", "İ"]) {
      const text = `{ "b" : [ 9007199254740993 , -0 , 1e400, 19.90 ], "a":{}, "c": [ ],
        "s": "${letter}  \\"1.50\\" : \\n \\\\", "t": true,\t"z": null, "__proto__": {"n": 1} }`;
      const document = received(text);
      const spaced =
        '{"b":[9007199254740993,-0,1e400,19.90],"a":{},"c":[],"s":"İ  \\"1.50\\" : \\n \\\\","t":true,"z":null,"__proto__":{"n":1}}';
      expect(exactJson(document)).toBe(spaced);
      expect(exactJson(document, 2)?.split("\n").slice(0, 8)).toEqual([
        "{",
        '  "b": [',
        "    9007199254740993,",
        "    -0,",
        "    1e400,",
        "    19.90",
        "  ],",
        '  "a": {},',
      ]);
    }
  });

  test("reads exactly as JSON.stringify writes it where the parse changed no number", () => {
    for (const value of [
      [],
      {},
      [1, 0.1, -2.5e-7, 1e21],
      { a: [{ b: " </script>" }, null], "": { "1": 2, x: false } },
      { " a : b ": ["\\", '\\"', "a \t b\r\n", "\u0001 c", "\ud800 , ", "http://x /\\/"] },
    ]) {
      for (const text of [JSON.stringify(value), JSON.stringify(value, null, 2)]) {
        const document = received(text);
        expect(exactJson(document)).toBe(JSON.stringify(value));
        expect(exactJson(document, 2)).toBe(JSON.stringify(value, null, 2));
      }
    }
  });

  test("writes a character the engine escaped as JSON.stringify writes it, a slash as well as any other", () => {
    expect(exactJson(received('{"u": "a\\/b", "n": 9007199254740993}'))).toBe('{"u":"a/b","n":9007199254740993}');
    expect(exactJson(received('{"u": "\\u0041", "n": 9007199254740993}'))).toBe('{"u":"A","n":9007199254740993}');
  });

  test("is written for a file of many documents without a parse of each", () => {
    const document = received(TEXT);
    const { parse } = JSON;
    JSON.parse = () => {
      throw new Error("a parse of a document that needs none");
    };
    try {
      expect(exactJson(document)).toBe('{"n":9007199254740993,"p":0.10000000000000001}');
    } finally {
      JSON.parse = parse;
    }
  });

  test("is the engine's own text, spread over lines, in a browser whose JSON keeps no source text", () => {
    const document = received(TEXT);
    const json = JSON as { rawJSON?: unknown };
    const { rawJSON } = json;
    json.rawJSON = undefined;
    try {
      expect(exactJson(document)).toBe('{"n":9007199254740993,"p":0.10000000000000001}');
      expect(exactJson(document, 2)).toBe(TEXT);
    } finally {
      json.rawJSON = rawJSON;
    }
    expect(exactJson(document, 2)).not.toBe(TEXT);
  });

  test("is the text as it came where it is no JSON, so a package's defect is shown and stops no cell from drawing", () => {
    for (const text of ["{n: 1", '{"n": "\\u12"']) {
      const { rows } = keepJsonTexts(answered([{ n: 1 }], [{ row: 0, column: 1, text }]));
      expect(exactJson(rows[0]?.doc)?.replace(/ /g, "")).toBe(text.replace(/ /g, ""));
      expect(exactJson(rows[0]?.doc, 2)).toBe(text);
    }
  });
});
