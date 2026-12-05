/**
 * The Firestore statement's editor tokenizer stated as data: the manifest's `editor.language.tokenizerData`, read by
 * the SDK's tokenizer. The titles of Studio's legacy language test (tests/unit/editor/firestore-language.test.ts at
 * e2f35740b, over the Monarch grammar FIRESTORE_MONARCH of editor-syntax.ts) are ported here, each with its legacy
 * table of tokens kept and read as the data draws it: Monarch's `delimiter`, which the SDK's closed token vocabulary
 * lacks, and the legacy model's unclaimed text (its empty token and the blanks between tokens) read `plain`; `type`,
 * which the vocabulary lacks too, reads `identifier`; `string.escape` reads `string`; and adjacent equal tokens merge,
 * as the SDK merges them.
 *
 * The data reads the chain as the completion needs it, within the SDK's twelve states: `start`, before the chain's
 * `db`; for each state of the chain (the root, a collection, a query, a vector or aggregation query, a document) a
 * `dot` state after its `.`, where a method name moves the chain on, and an `at` state where it stands after that name
 * and its call; `args`, a call's arguments, pushed by `(` and popped by the first `)`; and `block`, a block comment.
 * Three classes of drawing differ from the legacy grammar, each an S8 parity row; none touches what runs or what asks,
 * since the console's lexer and parser read the text and the tokenizer only colours it:
 * - `delimiter-plain` and `type-identifier`: the two Monarch tokens the vocabulary lacks, drawn as above;
 * - `template-after-placeholder`: a string is one match on its line, so after a `${` in a template string, which the
 *   console refuses, the rest of the template is read as code, and a template never runs onto the next line;
 * - `nested-args`: a call's arguments are one nested state, so a block comment inside them ends with its line.
 */
import { describe, expect, test } from "bun:test";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");
const stated = engine.editor.language.tokenizerData;
if (stated === undefined) throw new Error("The firestore engine states no editor.language.tokenizerData.");
const GRAMMAR: EditorTokenizer = stated;
const TOKENIZER = compileTokenizer(GRAMMAR);

/** The legacy grammar's word lists (FIRESTORE_MONARCH at e2f35740b), as its test read them. */
const LEGACY_KEYWORDS = ["db", "await", "new", "true", "false", "null", "NaN", "Infinity"];
const LEGACY_METHODS = [
  "collection",
  "collectionGroup",
  "doc",
  "listCollections",
  "getAll",
  "listDocuments",
  "where",
  "orderBy",
  "limit",
  "offset",
  "startAt",
  "startAfter",
  "endAt",
  "endBefore",
  "select",
  "findNearest",
  "count",
  "aggregate",
  "explain",
  "get",
  "fromDate",
  "fromMillis",
  "vector",
  "documentId",
  "and",
  "or",
  "sum",
  "average",
];

/** Each line of `lines` as the data draws it: `token:text` per merged token, from the text's first state. */
function tokenize(lines: readonly string[]): string[][] {
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return lines.map((line) => {
    const read = tokenizeEditorLine(TOKENIZER, line, state);
    expect(read.exhausted).toBe(false);
    state = read.state;
    return read.tokens.map(
      (token, index) => `${token.token}:${line.slice(token.start, read.tokens[index + 1]?.start ?? line.length)}`,
    );
  });
}

/** The legacy token names as the data draws them. */
const AS_DECLARED: Readonly<Record<string, string>> = {
  delimiter: "plain",
  type: "identifier",
  "string.escape": "string",
};

/**
 * A legacy table of one line read as the data draws it: each `token:text` found in order along the line, the text
 * between two of them drawn plain, the names mapped by `AS_DECLARED`, and adjacent equal tokens merged.
 */
function asDeclared(line: string, table: readonly string[]): string[] {
  const runs: [string, string][] = [];
  const push = (token: string, text: string) => {
    if (text === "") return;
    const last = runs.at(-1);
    if (last !== undefined && last[0] === token) last[1] += text;
    else runs.push([token, text]);
  };
  let at = 0;
  for (const entry of table) {
    const colon = entry.indexOf(":");
    const token = entry.slice(0, colon);
    const text = entry.slice(colon + 1);
    const found = line.indexOf(text, at);
    if (found < 0) throw new Error(`the legacy table's ${JSON.stringify(entry)} is not in the line`);
    push("plain", line.slice(at, found));
    push(AS_DECLARED[token] ?? token, text);
    at = found + text.length;
  }
  push("plain", line.slice(at));
  return runs.map(([token, text]) => `${token}:${text}`);
}

describe("the declared tokenizer", () => {
  test("compiles under the SDK, with the comment marker the legacy language configuration stated", () => {
    expect(GRAMMAR.states.length).toBeLessThanOrEqual(12);
    expect(GRAMMAR.lineComment).toBe("//");
    expect(GRAMMAR.autoClosingPairs).toEqual([
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: "`", close: "`" },
    ]);
    expect(GRAMMAR.wordLists).toEqual([
      { name: "keywords", words: LEGACY_KEYWORDS },
      { name: "methods", words: LEGACY_METHODS },
    ]);
  });

  test("no text of the language's samples exhausts a line's budget", () => {
    for (const sample of legacy.admission.samples) tokenize(sample.statement.split("\n"));
  });
});

describe("the firestore Monarch grammar", () => {
  test("colours a chain by the console lexer's token kinds", () => {
    const line = 'db.collection("users").where("age", ">=", 18).limit(10); // newest first';
    expect(tokenize([line])).toEqual([
      asDeclared(line, [
        "keyword:db",
        "delimiter:.",
        "function:collection",
        "delimiter:(",
        'string:"',
        "string:users",
        'string:"',
        "delimiter:)",
        "delimiter:.",
        "function:where",
        "delimiter:(",
        'string:"',
        "string:age",
        'string:"',
        "delimiter:,",
        'string:"',
        "string:>=",
        'string:"',
        "delimiter:,",
        "number:18",
        "delimiter:)",
        "delimiter:.",
        "function:limit",
        "delimiter:(",
        "number:10",
        "delimiter:)",
        "delimiter:;",
        "comment:// newest first",
      ]),
    ]);
  });

  test("names the namespace and the value constructors as types, and a signed number as one number", () => {
    // type-identifier: a type name is drawn as an identifier.
    const line = "new admin.firestore.Timestamp(1, -2)";
    expect(tokenize([line])).toEqual([
      asDeclared(line, [
        "keyword:new",
        "type:admin",
        "delimiter:.",
        "type:firestore",
        "delimiter:.",
        "type:Timestamp",
        "delimiter:(",
        "number:1",
        "delimiter:,",
        "number:-2",
        "delimiter:)",
      ]),
    ]);
  });

  test("marks a `${` inside a template string, which the console refuses", () => {
    // template-after-placeholder: the legacy grammar drew `b}` and the closing backtick as the template's string; the
    // data reads the text after `${` as code, so the closing backtick opens a template to the line's end.
    const line = "db.collection(`a${b}`)";
    expect(
      asDeclared(line, [
        "keyword:db",
        "delimiter:.",
        "function:collection",
        "delimiter:(",
        "string:`",
        "string:a",
        "invalid:${",
        "string:b}",
        "string:`",
        "delimiter:)",
      ]),
    ).toEqual([
      "keyword:db",
      "plain:.",
      "function:collection",
      "plain:(",
      "string:`a",
      "invalid:${",
      "string:b}`",
      "plain:)",
    ]);
    expect(tokenize([line])).toEqual([
      [
        "keyword:db",
        "plain:.",
        "function:collection",
        "plain:(",
        "string:`a",
        "invalid:${",
        "identifier:b",
        "plain:}",
        "string:`)",
      ],
    ]);
  });

  test("keeps a block comment open across the line break, and marks a character the grammar has no token for", () => {
    const lines = ["/* first", "second */ db", 'db.collection("a") = 1'];
    const tables = [
      ["comment:/*", "comment: first"],
      ["comment:second ", "comment:*/", "keyword:db"],
      [
        "keyword:db",
        "delimiter:.",
        "function:collection",
        "delimiter:(",
        'string:"',
        "string:a",
        'string:"',
        "delimiter:)",
        "invalid:=",
        "number:1",
      ],
    ];
    expect(tokenize(lines)).toEqual(lines.map((line, index) => asDeclared(line, tables[index] as string[])));
  });

  test("colours every method the completion chain offers as a method", () => {
    const completion = engine.editor.language.completionData;
    const offered = new Set(
      (completion?.wordLists ?? []).filter((list) => list.name.endsWith("Methods")).flatMap((list) => list.words),
    );
    expect(offered.size).toBeGreaterThan(10);
    for (const method of offered) expect(LEGACY_METHODS).toContain(method);
  });

  test("a block comment inside a call's arguments ends with its line", () => {
    // nested-args: the arguments are the one nested state, so a block comment there cannot open one of its own.
    expect(tokenize(['db.collection("a").where(/* a', "b */ 1)"])).toEqual([
      [
        "keyword:db",
        "plain:.",
        "function:collection",
        "plain:(",
        'string:"a"',
        "plain:).",
        "function:where",
        "plain:(",
        "comment:/* a",
      ],
      ["identifier:b", "plain: ", "invalid:*/", "plain: ", "number:1", "plain:)"],
    ]);
  });
});
