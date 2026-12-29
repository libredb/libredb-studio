/**
 * The console grammar's readers (vector-family spec 3.4), core's `consoleTokens` and `readConsoleBody`: every code of
 * ConsoleRefusalCode they raise refused by name at its line and column, the order in which rules are checked, and what
 * an accepted body holds.
 */
import { describe, expect, test } from "bun:test";
import type { ConsoleDialectSpec, RouteSpec } from "@/lib/db/console/dialect";
import { RequestRefusal } from "@/lib/db/console/dialect";
import { QueryError } from "@/lib/db/errors";
import { ConsoleRefusal, type ConsoleRefusalCode, consoleTokens, readConsoleBody } from "@/lib/db/console/parser";
import { isTaggedFloat, isTaggedInt, toJsonText } from "@libredb/provider-sdk/console";
import {
  GET_POST_STAND_IN,
  GET_POST_STAND_IN_ROUTES,
  POST_STAND_IN,
  POST_STAND_IN_ROUTES,
} from "../../../helpers/console-stand-ins";

/** The body core's two readers read from `text`; the route table is not read. */
function bodyOf(spec: ConsoleDialectSpec, _routes: readonly RouteSpec[], text: string) {
  const body = readConsoleBody(spec, consoleTokens(spec, text));
  if (body === null) throw new Error(`expected ${JSON.stringify(text)} to hold a body`);
  return body;
}

function refusalOf(spec: ConsoleDialectSpec, routes: readonly RouteSpec[], text: string): ConsoleRefusal {
  try {
    bodyOf(spec, routes, text);
  } catch (error) {
    if (error instanceof ConsoleRefusal) return error;
    throw error;
  }
  throw new Error(`expected ${JSON.stringify(text)} to be refused`);
}

const M = [POST_STAND_IN, POST_STAND_IN_ROUTES] as const;
const Q = [GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES] as const;

describe("every refusal code, by name, at its line and column", () => {
  test.each([
    [
      M,
      "  \n\t",
      "empty",
      "The console text is empty: write a request line, a method and a route, and its JSON body. (line 1, column 1)",
    ],
    [
      M,
      `POST entities/search\n{"a": "${"x".repeat(1_048_576)}"}`,
      "too-large",
      "The text is 1048606 bytes, above the console's bound of 1048576 bytes. (line 1, column 1)",
    ],
    [
      M,
      `POST entities/search\n{"a": ${"[".repeat(32)}`,
      "too-deep",
      "The body nests objects and arrays deeper than the console's bound of 32. (line 2, column 38)",
    ],
    [
      M,
      `POST entities/search\n{"a": [${"{},".repeat(4_095)}{}]}`,
      "too-many-nodes",
      "The body holds more than 4096 objects, arrays and values, the console's bound. (line 2, column 12290)",
    ],
    [
      M,
      `POST entities/search\n{"a": [${"0,".repeat(262_144)}0]}`,
      "too-many-numbers",
      "The body holds more than 262144 numbers in its lists of numbers, the console's bound. (line 2, column 524296)",
    ],
    [
      M,
      `POST entities/search\n{"a": [${'"a",'.repeat(32_768)}"a"]}`,
      "too-many-scalars",
      "The body holds more than 32768 strings in its lists of strings, the console's bound. (line 2, column 131080)",
    ],
    [
      M,
      "# one\n# two",
      "no-request",
      "The text holds only comments: write a request line after them. (line 2, column 1)",
    ],
    [
      M,
      "POST entities/search\n{}\nPOST entities/search\n{}",
      "second-request",
      "The text holds a second request line: run one request at a time. (line 3, column 1)",
    ],
    [
      Q,
      "GET collections\nGET collections",
      "second-request",
      "The text holds a second request line: run one request at a time. (line 2, column 1)",
    ],
    [
      M,
      "POST entities/search\n# note\n{}",
      "comment-position",
      "A # comment is accepted only before the request line. (line 2, column 1)",
    ],
    [
      Q,
      'POST collections/docs/points/query\n{"a": 1 # note\n}',
      "comment-position",
      "A # comment is accepted only before the request line. (line 2, column 9)",
    ],
    [
      Q,
      "GET collections # note",
      "comment-position",
      "A # comment is accepted only before the request line. (line 1, column 17)",
    ],
    [
      M,
      'POST entities/search\n{"a": 1 // note\n}',
      "body-comment",
      "A // comment is not accepted after this console's request line. (line 2, column 9)",
    ],
    [
      M,
      "POST entities/search\nAuthorization: Bearer x\n{}",
      "header-line",
      "A header line is not accepted: the connection supplies every header. (line 2, column 1)",
    ],
    [
      M,
      'POST entities/search\n{"a": 1',
      "malformed-json",
      "The body ends before its closing bracket. (line 2, column 8)",
    ],
    [
      M,
      'POST entities/search\n["a"]',
      "malformed-json",
      "Expected the body, one JSON object starting with {, found [. (line 2, column 1)",
    ],
    [M, 'POST entities/search\n{"a" 1}', "malformed-json", "Expected :, found 1. (line 2, column 6)"],
    [
      M,
      "POST entities/search\n{a: 1}",
      "malformed-json",
      "Expected a key in double quotes, found a. (line 2, column 2)",
    ],
    [M, 'POST entities/search\n{"a": 1 "b": 2}', "malformed-json", 'Expected , or }, found "b". (line 2, column 9)'],
    [M, 'POST entities/search\n{"a": [1 2]}', "malformed-json", "Expected , or ], found 2. (line 2, column 10)"],
    [
      M,
      'POST entities/search\n{"a": "\\x"}',
      "malformed-json",
      'The string "\\x" holds an escape or a character JSON does not allow. (line 2, column 7)',
    ],
    [M, 'POST entities/search\n{"a": NaN}', "malformed-json", "Expected a value, found NaN. (line 2, column 7)"],
    [
      M,
      "POST entities/search\n{} trailing",
      "malformed-json",
      "Expected nothing after the body, found trailing. (line 2, column 4)",
    ],
    [
      M,
      "POST entities/search HTTP/1.1\n{}",
      "malformed-json",
      "Expected the body, one JSON object starting with {, found HTTP/1.1. (line 1, column 22)",
    ],
    [
      M,
      'POST entities/search\n{"a": "http://x}',
      "unterminated-string",
      "A string is not closed before the end of its line. (line 2, column 7)",
    ],
    [
      M,
      'POST entities/search\n{"a": ...}',
      "ellipsis",
      "Replace ... with the values it stands for: the console runs the text as written. (line 2, column 7)",
    ],
    [
      M,
      'POST entities/search\n{"a": [1, …]}',
      "ellipsis",
      "Replace ... with the values it stands for: the console runs the text as written. (line 2, column 11)",
    ],
    [
      M,
      'POST entities/search\n{"a": 1,}',
      "trailing-comma",
      "Remove the comma before the closing bracket: JSON allows no trailing comma. (line 2, column 8)",
    ],
    [
      M,
      'POST entities/search\n{"a": [1,]}',
      "trailing-comma",
      "Remove the comma before the closing bracket: JSON allows no trailing comma. (line 2, column 9)",
    ],
    [
      M,
      'POST entities/search\n{"a": {"b": 1, "b": 2}}',
      "duplicate-key",
      'The key "b" is given twice in one object. (line 2, column 16)',
    ],
    [
      M,
      'POST entities/search\n{"a": {"__proto__": {}}}',
      "prototype-key",
      "The key __proto__ is not accepted. (line 2, column 8)",
    ],
  ] as const)("case %#", ([spec, routes], text, code, message) => {
    const refusal = refusalOf(spec, routes, text);
    expect({ code: refusal.reason, message: refusal.message }).toEqual({ code: code as ConsoleRefusalCode, message });
  });

  test("a duplicate key and a prototype key name the key", () => {
    expect(refusalOf(...M, 'POST entities/search\n{"a": 1, "a": 2}').key).toBe("a");
    expect(refusalOf(...M, 'POST entities/search\n{"__proto__": 1}').key).toBe("__proto__");
  });

  test("the grammar's code is `reason`, and `code` stays the API error code every database error carries", () => {
    const refusal = refusalOf(...M, "POST entities/search\n{,}");
    expect(refusal.reason).toBe("malformed-json");
    expect(refusal.code).toBe(new QueryError("x").code);
    expect(refusal.code).not.toBe(refusal.reason as string);
  });

  test("every refusal is a phase 0 RequestRefusal with the line and column it names", () => {
    const refusal = refusalOf(...M, "POST entities/search\n{,}");
    expect(refusal).toBeInstanceOf(RequestRefusal);
    expect({
      name: refusal.name,
      phase: refusal.phase,
      line: refusal.line,
      column: refusal.column,
      key: refusal.key,
    }).toEqual({
      name: "ConsoleRefusal",
      phase: 0,
      line: 2,
      column: 2,
      key: null,
    });
  });
});

describe("a refusal shows what it found", () => {
  test("a character that draws nothing, or draws as a space, is written as its code point", () => {
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{\n\u00A0\u00A0"limit": 3\n}').message).toBe(
      "Expected a key in double quotes, found <U+00A0><U+00A0>. (line 3, column 1)",
    );
    expect(refusalOf(...Q, "POST collections/docs/points/query\n{}\u00A0").message).toBe(
      "Expected nothing after the body, found <U+00A0>. (line 2, column 3)",
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": \u200B1}').message).toBe(
      "Expected a value, found <U+200B>1. (line 2, column 7)",
    );
  });
});

describe("the order of the rules", () => {
  test("the text bound comes before the lexer, so an oversize text is never tokenised", () => {
    expect(refusalOf(...M, `${"[".repeat(1_048_577)}`).reason).toBe("too-large");
  });

  test("the body bounds come before the request line", () => {
    expect(refusalOf(...M, `GET nowhere\n{"a": ${"[".repeat(40)}`).reason).toBe("too-deep");
  });

  test("a body's grammar comes before whether the route takes a body", () => {
    expect(refusalOf(...Q, "GET collections\n{,}").reason).toBe("malformed-json");
  });
});

describe("what the bounds charge, and where the read stops", () => {
  test("an array that closes empty is a node, so empty arrays meet the node bound as empty objects do", () => {
    const inList = refusalOf(...M, `POST entities/search {"a":[${Array(4_097).fill("[]").join(",")}]}`);
    expect(inList.reason).toBe("too-many-nodes");
    const members = Array.from({ length: 4_097 }, (_, index) => `"k${index}":[]`).join(",");
    expect(refusalOf(...M, `POST entities/search {${members}}`).reason).toBe("too-many-nodes");
    expect(toJsonText(bodyOf(...M, 'POST entities/search {"a":[[],[]],"b":[]}'))).toBe('{"a":[[],[]],"b":[]}');
  });

  test("the read stops at the first token the body's grammar cannot take, so the rest of the text is never tokenised", () => {
    const kept = (text: string) => consoleTokens(GET_POST_STAND_IN, text).tokens.flat().length;
    const head = 'POST collections/docs/points/query {"a": [';
    const wellFormed = kept(head);
    for (const flood of [":", ",", '"k":', "x ", "}", "# ", "1 "]) {
      const text = head + flood.repeat(100_000);
      expect({ flood, kept: kept(text) - wellFormed <= 3 }).toEqual({ flood, kept: true });
    }
    expect(kept(`POST collections ${"x ".repeat(100_000)}`)).toBeLessThanOrEqual(5);
    expect(kept(`POST collections {}${" x".repeat(100_000)}`)).toBeLessThanOrEqual(8);
    expect(kept(`POST collections\n{"a": 1,\n,${"\n:".repeat(100_000)}`)).toBeLessThanOrEqual(12);
  });

  test("a blank line and a line of whitespace keep no token, so a text of them costs its lines alone", () => {
    const read = consoleTokens(GET_POST_STAND_IN, `POST collections {\n\n \t\r\n${" \n".repeat(1_000)}}`);
    expect(read.tokens.length).toBe(1_004);
    expect(read.tokens.flat().length).toBe(4);
    expect(new Set(read.tokens.slice(1, 1_003)).size).toBe(1);
    expect(toJsonText(readConsoleBody(GET_POST_STAND_IN, read) ?? "none")).toBe("{}");
  });

  test("whitespace is never kept, and comments only for a reader that asks, so neither grows what a request holds", () => {
    const text = '// a\nPOST collections/docs/points/query // b\n{ "a" : 1 // c\n// d\n}\n// e';
    const kinds = (comments?: boolean) =>
      consoleTokens(GET_POST_STAND_IN, text, comments).tokens.map((line) => line.map((token) => token.kind).join(" "));
    expect(kinds()).toEqual(["", "method path", "punctuation key punctuation number", "", "punctuation", ""]);
    expect(kinds(true)).toEqual([
      "comment",
      "method path comment",
      "punctuation key punctuation number comment",
      "comment",
      "punctuation",
      "comment",
    ]);
    const flood = consoleTokens(GET_POST_STAND_IN, `POST collections {${"\n//".repeat(100_000)}\n}`);
    expect(flood.tokens.flat().length).toBe(4);
    expect(toJsonText(bodyOf(...Q, `POST collections/docs/points/scroll {${"\n// note".repeat(10_000)}\n}`))).toBe(
      "{}",
    );
  });

  test("a text read short is refused with the sentence the whole text would get", () => {
    const head = 'POST collections/docs/points/query\n{"a": [';
    expect(refusalOf(...Q, `${head}${":".repeat(1_000)}`).message).toBe(
      "Expected a value, found :. (line 2, column 8)",
    );
    expect(refusalOf(...Q, `${head}1 2`).message).toBe("Expected , or ], found 2. (line 2, column 10)");
    expect(refusalOf(...Q, `${head}1,]}`).reason).toBe("trailing-comma");
    expect(refusalOf(...Q, `${head}1}`).message).toBe("Expected , or ], found }. (line 2, column 9)");
    expect(refusalOf(...Q, `${head}"k": 1]}`).message).toBe('Expected a value, found "k". (line 2, column 8)');
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a" 1}').message).toBe(
      "Expected :, found 1. (line 2, column 6)",
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": 1 "b": 2}').message).toBe(
      'Expected , or }, found "b". (line 2, column 9)',
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": 1,}').reason).toBe("trailing-comma");
    expect(refusalOf(...Q, "POST collections/docs/points/query\n{1: 2}").message).toBe(
      "Expected a key in double quotes, found 1. (line 2, column 2)",
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": 1, 2}').message).toBe(
      "Expected a key in double quotes, found 2. (line 2, column 10)",
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": ]}').message).toBe(
      "Expected a value, found ]. (line 2, column 7)",
    );
    expect(refusalOf(...Q, 'POST collections/docs/points/query\n{"a": 1}\n{"b": 2}').message).toBe(
      'Expected nothing after the body, found {"b": 2}. (line 3, column 1)',
    );
    expect(refusalOf(...Q, "POST collections/docs/points/query\n[1]").message).toBe(
      "Expected the body, one JSON object starting with {, found [. (line 2, column 1)",
    );
  });

  test("a grammar error before a bound is named as the grammar error, the first thing wrong with the text", () => {
    expect(refusalOf(...M, `POST entities/search\n{"a": [:${"[".repeat(40)}`).reason).toBe("malformed-json");
  });
});

describe("an accepted body", () => {
  test("with the prefix and in the short form, a comment before it, and a body on the request line", () => {
    for (const text of [
      '# find\nPOST /v2/vectordb/entities/search\n{"collectionName": "docs", "limit": 5}',
      'POST entities/search {"collectionName": "docs", "limit": 5}',
      '\n\nPOST entities/search\n\n{"collectionName": "docs",\n "limit": 5}\n\n',
    ]) {
      expect(toJsonText(bodyOf(...M, text))).toBe('{"collectionName":"docs","limit":5}');
    }
  });

  test("integers keep their digits whatever their size, floats their text", () => {
    const body = bodyOf(...M, 'POST entities/query\n{"id": 18446744073709551615, "f": 1.50, "e": -1e-7}');
    expect(isTaggedInt(body.id)).toBe(true);
    expect(isTaggedFloat(body.f)).toBe(true);
    expect(toJsonText(body)).toBe('{"id":18446744073709551615,"f":1.50,"e":-1e-7}');
  });

  test("an object is built on no prototype, so no key reaches Object.prototype, and the body is frozen", () => {
    const body = bodyOf(...M, 'POST entities/query\n{"constructor": {"prototype": 1}, "toString": 2}');
    expect(Object.getPrototypeOf(body)).toBeNull();
    expect(Object.getPrototypeOf(body.constructor)).toBeNull();
    expect(Object.isFrozen(body)).toBe(true);
    expect(({} as Record<string, unknown>).prototype).toBeUndefined();
  });

  test("a tag-shaped object is an object", () => {
    const body = bodyOf(...M, 'POST entities/query\n{"limit": {"kind": "int", "digits": "42"}}');
    expect(isTaggedInt(body.limit)).toBe(false);
    expect(toJsonText(body)).toBe('{"limit":{"kind":"int","digits":"42"}}');
  });

  test("a // comment in the body and after it", () => {
    const commented = bodyOf(...Q, '// note\nPOST collections/docs/points/query\n{\n  "limit": 3 // three\n} // done');
    expect(toJsonText(commented)).toBe('{"limit":3}');
  });
});

describe("line endings", () => {
  test("a text with CRLF line endings reads as the same text with LF", () => {
    const crlf = '# find\r\nPOST entities/search\r\n{\r\n  "limit": 5,\r\n  "data": [[0.1]]\r\n}\r\n';
    expect(toJsonText(bodyOf(...M, crlf))).toBe(toJsonText(bodyOf(...M, crlf.replace(/\r/g, ""))));
  });
});

describe("consoleTokens and readConsoleBody", () => {
  test("find the request line and read the body from the end of its target", () => {
    const read = consoleTokens(GET_POST_STAND_IN, '// a\n\n  GET collections {"x": 1}');
    expect(read.request).toEqual({
      line: 2,
      method: "GET",
      methodColumn: 2,
      target: "collections",
      targetColumn: 6,
      bodyColumn: 17,
    });
    expect(toJsonText(readConsoleBody(GET_POST_STAND_IN, read) ?? "none")).toBe('{"x":1}');
    expect(
      readConsoleBody(GET_POST_STAND_IN, consoleTokens(GET_POST_STAND_IN, "GET collections // no body")),
    ).toBeNull();
  });
});
