/**
 * The console entry's grammar, `@libredb/provider-sdk/console`: a text read against a route table, a line drawn as
 * tokens, a refused route's sentence and a tagged body's readers, each refusing as the entry's own plain classes.
 */
import { describe, expect, test } from "bun:test";
import {
  ConsoleRefusal,
  type ConsoleDialectSpec,
  consoleTokens,
  INITIAL_CONSOLE_STATE,
  parseConsole,
  RequestRefusal,
  type RouteSpec,
  readConsoleBody,
  refusedRouteSentenceFor,
  taggedNumber,
  taggedReaders,
  tokenizeLine,
  utf8ByteLength,
} from "@libredb/provider-sdk/console";

const DIALECT: ConsoleDialectSpec = {
  id: "plantedconsole",
  methods: ["GET", "POST"],
  pathPrefix: "/api/",
  shortForm: true,
  commentMarkers: ["#"],
  bodyComments: true,
  maxTextBytes: 4096,
  maxDepth: 4,
  maxNodes: 64,
  maxNumericLeaves: 64,
  maxScalarLeaves: 64,
};

const ROUTES: readonly RouteSpec<"items" | "search">[] = [
  {
    method: "GET",
    template: "items/{name}",
    op: "items",
    class: "read",
    params: { name: "name" },
    query: { limit: { kind: "positive-int" } },
    body: "none",
  },
  {
    method: "POST",
    template: "items/{name}/search",
    op: "search",
    class: "read",
    params: { name: "name" },
    query: {},
    body: "required",
  },
];

/** The refusal `read` throws, or a failure naming what it answered instead. */
function refusalOf(read: () => unknown): ConsoleRefusal {
  try {
    read();
  } catch (error) {
    if (error instanceof ConsoleRefusal) return error;
    throw error;
  }
  throw new Error("the text was read, not refused");
}

describe("the console grammar", () => {
  test("the grammar reads a request against a route table and refuses by reason as the entry's own ConsoleRefusal, a plain Error", () => {
    const listed = parseConsole(DIALECT, ROUTES, "# list one\nGET /api/items/a%20b?limit=5");
    expect([listed.route.op, listed.params, listed.query, Object.keys(listed.body)]).toEqual([
      "items",
      { name: "a b" },
      { limit: "5" },
      [],
    ]);
    const searched = parseConsole(DIALECT, ROUTES, 'POST items/docs/search\n{"k": 3, "x": null}');
    expect([searched.route.op, searched.params.name, searched.body.k, searched.body.x]).toEqual([
      "search",
      "docs",
      taggedNumber("3"),
      null,
    ]);

    const refusal = refusalOf(() => parseConsole(DIALECT, ROUTES, "\nGET /api/nowhere"));
    expect({
      reason: refusal.reason,
      sentence: refusal.sentence,
      line: refusal.line,
      column: refusal.column,
      message: refusal.message,
      name: refusal.name,
      phase: refusal.phase,
      key: refusal.key,
    }).toEqual({
      reason: "unknown-route",
      sentence: "GET /api/nowhere is not a route this console runs.",
      line: 2,
      column: 5,
      message: "GET /api/nowhere is not a route this console runs. (line 2, column 5)",
      name: "ConsoleRefusal",
      phase: 0,
      key: null,
    });
    expect([refusal instanceof RequestRefusal, refusal instanceof Error]).toEqual([true, true]);
    expect(["code", "provider", "kind"].filter((member) => member in refusal)).toEqual([]);
  });

  test("each grammar rule refuses by its own reason, in the grammar's order", () => {
    const reasons = [
      "",
      "PUT items/a",
      "OPTIONS items/a",
      "GET items/a?limit=0",
      "GET items/a\n{}",
      "POST items/a/search",
      'POST items/a/search\n{"a": 1,}',
      'POST items/a/search\n{"a": 1, "a": 2}',
      'POST items/a/search\n{"a": 1}\nOPTIONS items/a',
      'POST items/a/search\n{"a": [[[[1]]]]}',
    ].map((text) => refusalOf(() => parseConsole(DIALECT, ROUTES, text)).reason);
    expect(reasons).toEqual([
      "empty",
      "unknown-method",
      "unknown-method",
      "query-value",
      "body-not-allowed",
      "body-required",
      "trailing-comma",
      "duplicate-key",
      "second-request",
      "too-deep",
    ]);
  });

  test("the text's tokens and its body are read apart, and an empty body reads as none", () => {
    const text = consoleTokens(DIALECT, 'POST items/a/search  {"b": [1, 2]}');
    expect(text.request).toEqual({
      line: 0,
      method: "POST",
      methodColumn: 0,
      target: "items/a/search",
      targetColumn: 5,
      bodyColumn: 19,
    });
    expect(Object.keys(readConsoleBody(DIALECT, text) ?? {})).toEqual(["b"]);
    expect(readConsoleBody(DIALECT, consoleTokens(DIALECT, "GET items/a"))).toBeNull();
  });

  test("a line is drawn as tokens, a keyword, a number and a body comment among them", () => {
    const line = 'POST /api/items/{name}/search {"a": null, "b": -2.5e3} // why';
    const read = tokenizeLine(DIALECT, line, INITIAL_CONSOLE_STATE);
    expect(
      read.tokens
        .filter((token) => token.kind !== "whitespace")
        .map((token) => `${token.kind}:${line.slice(token.start, token.end)}`),
    ).toEqual([
      "method:POST",
      "path:/api/items/",
      "path-param:{name}",
      "path:/search",
      "punctuation:{",
      'key:"a"',
      "punctuation::",
      "keyword:null",
      "punctuation:,",
      'key:"b"',
      "punctuation::",
      "number:-2.5e3",
      "punctuation:}",
      "comment:// why",
    ]);
    expect(read.state).toEqual({ section: "after-body", inString: false, depth: 0 });
  });

  test("a refused route reads the row that names it, the methods the console sends, or that it runs no such route", () => {
    const table = {
      pathPrefix: "/api/",
      methods: ["GET", "POST"],
      rows: [{ what: "an item write", patterns: ["items/*/write"], methods: ["POST"] }],
      runs: "This console runs item reads.",
    };
    expect([
      refusedRouteSentenceFor(table, "POST", "items/a/write"),
      refusedRouteSentenceFor(table, "DELETE", "items/a"),
      refusedRouteSentenceFor(table, "GET", "elsewhere"),
    ]).toEqual([
      "POST /api/items/a/write is an item write, which this console does not run. This console runs item reads.",
      "DELETE /api/items/a is not a request this console runs: it sends GET and POST only. This console runs item reads.",
      "GET /api/elsewhere is not a route this console runs. This console runs item reads.",
    ]);
  });

  test("the body's readers raise through the caller's refusal function, and a text's bytes count a lone surrogate as three", () => {
    class Planted extends Error {
      constructor(
        message: string,
        readonly where: string,
      ) {
        super(message);
      }
    }
    const readers = taggedReaders((message, where) => {
      throw new Planted(message, where);
    });
    const body = parseConsole(DIALECT, ROUTES, 'POST items/a/search\n{"k": "three"}').body;
    let raised: unknown;
    try {
      readers.integerAt(body.k, "k", 1, 10);
    } catch (error) {
      raised = error;
    }
    expect(raised instanceof Planted ? [raised.message, raised.where] : raised).toEqual([
      "k must be an integer, found a string.",
      "k",
    ]);
    expect([utf8ByteLength("aé€"), utf8ByteLength("😀"), utf8ByteLength("\ud83d")]).toEqual([6, 4, 3]);
  });
});
