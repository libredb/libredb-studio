/**
 * The Firestore statement's completion stated as data: the manifest's `editor.language.completionData`, read by the
 * SDK's completion over the language's tokenizer (grammar.test holds the tokenizer). The titles of Studio's legacy
 * completion test (tests/unit/editor/firestore-completions.test.ts at e2f35740b, over firestoreCompletionContext and
 * registerFirestoreCompletionProvider of editor-completions.ts) are ported here through `completionItemsAt`, where the
 * legacy `start` is the answer's `start` and its `state` the methods the chain's state offers (FIRESTORE_CHAIN).
 *
 * What the legacy completion offered and the data offers alike: `db` where a statement starts, and after a `.` on the
 * chain the methods its state takes next, read past strings with escapes, comments and line breaks, replacing only the
 * part of a method name typed so far.
 *
 * Inside the first string argument of `collection`, `collectionGroup` or `doc` the listed collection ids, and inside
 * `where`'s second the ten operators (the table's `arguments`), each written for the quote it goes into; so the quotes
 * are trigger characters too.
 *
 * Three answers differ, the answer change of the firestore/completionOffers parity row: the chain's end (after `get()`,
 * `explain()`, `listCollections()`, `listDocuments()` or `getAll()`) and a method the chain does not take share one
 * state with a vector or aggregation query, so `explain` and `get` are offered there; and where no chain has started
 * (after a line comment, or after a chain that does not start at `db`), `db` is offered.
 */
import { describe, expect, test } from "bun:test";
import {
  type CompletionAnswer,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");
const { tokenizerData, completionData } = engine.editor.language;
if (tokenizerData === undefined || completionData === undefined) {
  throw new Error("The firestore engine states no editor.language.tokenizerData or completionData.");
}
const TOKENIZER: EditorTokenizer = tokenizerData;
const TABLE: EditorCompletion = completionData;
const COMPILED = compileCompletions(TABLE, TOKENIZER);

/** The legacy chain's state machine (FIRESTORE_CHAIN at e2f35740b): each state's methods, in the order offered. */
const QUERY_STEPS = [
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
];
const FIRESTORE_CHAIN: Readonly<Record<string, readonly string[]>> = {
  root: ["collection", "collectionGroup", "doc", "listCollections", "getAll"],
  collection: ["doc", "listDocuments", ...QUERY_STEPS],
  query: QUERY_STEPS,
  vector: ["explain", "get"],
  aggregation: ["explain", "get"],
  document: ["collection", "get", "listCollections"],
  end: [],
};

/** where's operators, in the order the legacy completion offered them (FIRESTORE_OPERATORS at e2f35740b). */
const OPERATORS = ["<", "<=", "==", "!=", ">=", ">", "array-contains", "in", "not-in", "array-contains-any"];

/** The schema the editor holds: two top-level collections and a subcollection, as the tree lists them. */
const SCHEMA: readonly CompletionSchemaObject[] = [
  { name: "users", kind: "collection", path: ["users"] },
  { name: "orders", kind: "collection", path: ["orders"] },
];

/** What the completion answers with the cursor at the end of `before`. */
const at = (before: string, schema: readonly CompletionSchemaObject[] = SCHEMA): CompletionAnswer =>
  completionItemsAt(COMPILED, before, before.length, schema);

const labels = (answer: CompletionAnswer) => answer.items.map((item) => item.label);

describe("the declared completion", () => {
  test("is triggered by a dot and by each quote, and offers db and each chain state's methods as word lists", () => {
    expect(TABLE.triggerCharacters).toEqual([".", '"', "'", "`"]);
    expect((TABLE.nameLists ?? []).map((list) => [list.name, list.objectKinds])).toEqual([
      ["collections", ["collection"]],
    ]);
    const lists = Object.fromEntries((TABLE.wordLists ?? []).map((list) => [list.name, list.words]));
    expect(lists).toEqual({
      db: ["db"],
      rootMethods: FIRESTORE_CHAIN.root,
      collectionMethods: FIRESTORE_CHAIN.collection,
      queryMethods: FIRESTORE_CHAIN.query,
      tailMethods: FIRESTORE_CHAIN.vector,
      documentMethods: FIRESTORE_CHAIN.document,
      operators: OPERATORS,
    });
    expect(FIRESTORE_CHAIN.vector).toEqual(FIRESTORE_CHAIN.aggregation);
  });
});

describe("firestoreCompletionContext", () => {
  test.each([
    ["", 0],
    ["d", 0],
    ["await ", 6],
  ])("offers db at %j", (before, start) => {
    const answer = at(before);
    expect(answer.start).toBe(start);
    expect(answer.items).toEqual([{ label: "db", insertText: "db", kind: "keyword" }]);
  });

  test.each([
    ["db.", 3],
    ["/* x */ db.", 11],
  ])("offers the root's methods at %j", (before, start) => {
    expect(at(before).start).toBe(start);
    expect(labels(at(before))).toEqual([...FIRESTORE_CHAIN.root]);
  });

  test.each([
    ['db.collection("users").', "collection"],
    ['db.collection("users")\n  .', "collection"],
    ['db.collectionGroup("orders").', "query"],
    ['db.collection("users").where("age", ">=", 18).', "query"],
    ['db.collection("u").count().', "aggregation"],
    ['db.collection("docs").findNearest({ limit: 1 }).', "vector"],
    ['db.doc("users/alice").', "document"],
    ['db.collection("users").doc("alice").collection("orders").', "collection"],
  ])("offers the methods of the chain's state after %j", (before, state) => {
    const answer = at(before);
    expect(answer.start).toBe(before.length);
    expect(labels(answer)).toEqual([...(FIRESTORE_CHAIN[state] as readonly string[])]);
  });

  test("a value inside a call's arguments, a nested call and a dot in it among them, leaves the chain's state as it was", () => {
    const before = 'db.collection("users").where("t", ">", Timestamp.fromDate(new Date("2026-01-01"))).';
    expect(labels(at(before))).toEqual([...FIRESTORE_CHAIN.query]);
  });

  test.each([
    ['db.collection("a\\"b").', "collection"],
    ["// a note\ndb.", "root"],
  ])("reads past an escaped quote and a closed line comment at %j", (before, state) => {
    expect(at(before).start).toBe(before.length);
    expect(labels(at(before))).toEqual([...(FIRESTORE_CHAIN[state] as readonly string[])]);
  });

  test("replaces only the typed part of a method name", () => {
    const before = 'db.collection("users").wh';
    expect(at(before).start).toBe(before.length - 2);
    expect(labels(at(before))).toEqual([...FIRESTORE_CHAIN.collection]);
  });

  test.each([
    ['db.collection("users").where("'],
    ['db.collection("users").where("age", "==", '],
    ["/* db."],
    ['db.collection("a") x'],
  ])("offers nothing at %j", (before) => {
    expect(at(before).items).toEqual([]);
  });

  test.each([
    ['db.collection("u").get().', ["explain", "get"]],
    ['db.collection("users").set().', ["explain", "get"]],
    ["admin.firestore().", ["db"]],
  ])("answers a parity row's offer at %j, where legacy offered nothing", (before, offered) => {
    expect(labels(at(before))).toEqual(offered);
  });
});

describe("inside a call's string argument", () => {
  test.each([
    ['db.collection("', 15],
    ["db.collection('us", 15],
    ["db.collectionGroup(`", 20],
    ['db.doc("us', 8],
    ['db.collection("a").doc("b").collection("', 40],
    ['db /* "( */.collection(\n  "', 27],
  ])("offers the listed collection ids at %j", (before, start) => {
    expect(at(before)).toEqual({
      start,
      items: ["users", "orders"].map((id) => ({ label: id, insertText: id, kind: "folder" })),
    });
  });

  test("writes an id so it reads back as that id in the quote it goes into", () => {
    const schema = [{ name: "x", kind: "collection", path: ["a\"b'c`$\\\n"] }];
    const inserted = (before: string) => at(before, schema).items.map((item) => item.insertText);
    expect(inserted('db.collection("')).toEqual(["a\\\"b'c`$\\\\\\n"]);
    expect(inserted("db.collection('")).toEqual(["a\"b\\'c`$\\\\\\n"]);
    expect(inserted("db.collection(`")).toEqual(["a\"b'c\\`\\$\\\\\\n"]);
  });

  test.each([['db.collection("users").where("age", "'], ["db.collection('users').where('age', 'array"]])(
    "offers where's operators at %j",
    (before) => {
      expect(at(before).items).toEqual(
        OPERATORS.map((operator) => ({ label: operator, insertText: operator, kind: "operator" })),
      );
    },
  );

  test.each([
    ['db.collection("users").where("'],
    ['db.collection("users").where("age", "==", "'],
    ['db.collection("users").orderBy("'],
    ['db.collection(["'],
    ['db.collection("a", "'],
    ['db.collection("u\n'],
    ['// db.collection("'],
    ["// db."],
    ['"'],
  ])("offers nothing at %j", (before) => {
    expect(at(before).items).toEqual([]);
  });
});

describe("registerFirestoreCompletionProvider", () => {
  test("offers db at the start and the state's methods after a dot", () => {
    expect(at("")).toEqual({ start: 0, items: [{ label: "db", insertText: "db", kind: "keyword" }] });
    expect(at("db.").items).toEqual(
      FIRESTORE_CHAIN.root.map((method) => ({ label: method, insertText: method, kind: "method" })),
    );
  });

  test("offers nothing where the typed part spans a line, or where the context offers nothing", () => {
    expect(at('db.collection("u\n').items).toEqual([]);
    expect(at("/* db.").items).toEqual([]);
  });

  test("a method is offered whatever the schema holds", () => {
    expect(at("db.", [])).toEqual(at("db."));
  });
});
