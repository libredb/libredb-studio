/**
 * The Firestore statement's completion stated as data: the manifest's `editor.language.completionData`, read by the
 * SDK's completion over the language's tokenizer (grammar.test holds the tokenizer). The titles of Studio's legacy
 * completion test (tests/unit/editor/firestore-completions.test.ts at e2f35740b, over firestoreCompletionContext and
 * registerFirestoreCompletionProvider of editor-completions.ts) are ported here through `completionItemsAt`, where the
 * legacy `start` is the answer's `start` and its `state` the methods the chain's state offers (FIRESTORE_CHAIN).
 *
 * What the legacy completion offered and the data offers alike: `db` where a statement starts, and after a `.` on the
 * chain the methods its state takes next, read past strings with escapes, comments and line breaks, replacing only the
 * part of a method name typed so far. A method is offered as the `property` kind, the vocabulary holding no method kind.
 *
 * What the data cannot state, within the SDK's twelve tokenizer states (grammar.test names them), recorded with the
 * answers below as the answer change of the firestore/completionOffers parity row: the listed collection ids inside the first string argument of `collection`,
 * `collectionGroup` or `doc`, and the ten operators inside `where`'s second string argument, since a string inside a
 * call is read in the one nested state, which no position reads; so the quotes are no trigger characters either.
 * And three answers differ, in the same answer change: the chain's end (after `get()`, `explain()`, `listCollections()`,
 * `listDocuments()` or `getAll()`) and a method the chain does not take share one state with a vector or aggregation
 * query, so `explain` and `get` are offered there; and where no chain has started (after a line comment, or after a
 * chain that does not start at `db`), `db` is offered.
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

/** The schema the editor holds: two top-level collections and a subcollection, as the tree lists them. */
const SCHEMA: readonly CompletionSchemaObject[] = [
  { name: "users", type: "collection", path: ["users"] },
  { name: "orders", type: "collection", path: ["orders"] },
] as unknown as readonly CompletionSchemaObject[];

/** What the completion answers with the cursor at the end of `before`. */
const at = (before: string, schema: readonly CompletionSchemaObject[] = SCHEMA): CompletionAnswer =>
  completionItemsAt(COMPILED, before, before.length, schema);

const labels = (answer: CompletionAnswer) => answer.items.map((item) => item.label);

describe("the declared completion", () => {
  test("is triggered by a dot, and offers db and each chain state's methods as word lists", () => {
    expect(TABLE.triggerCharacters).toEqual(["."]);
    // A table that offers no name leaves its name lists out (#3252).
    expect(TABLE.nameLists).toBeUndefined();
    const lists = Object.fromEntries((TABLE.wordLists ?? []).map((list) => [list.name, list.words]));
    expect(lists).toEqual({
      db: ["db"],
      rootMethods: FIRESTORE_CHAIN.root,
      collectionMethods: FIRESTORE_CHAIN.collection,
      queryMethods: FIRESTORE_CHAIN.query,
      tailMethods: FIRESTORE_CHAIN.vector,
      documentMethods: FIRESTORE_CHAIN.document,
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
    ["// db.", ["db"]],
    ["admin.firestore().", ["db"]],
  ])("answers a parity row's offer at %j, where legacy offered nothing", (before, offered) => {
    expect(labels(at(before))).toEqual(offered);
  });
});

describe("offers the data cannot state (the completionOffers answer change)", () => {
  test.each([['db.collection("'], ["db.collection('us"], ["db.collectionGroup(`"], ['db.doc("us']])(
    "no collection id is offered inside the first string argument at %j",
    (before) => {
      expect(at(before).items).toEqual([]);
    },
  );

  test("no operator is offered inside where's second string argument", () => {
    expect(at('db.collection("users").where("age", "').items).toEqual([]);
  });
});

describe("registerFirestoreCompletionProvider", () => {
  test("offers db at the start and the state's methods after a dot", () => {
    expect(at("")).toEqual({ start: 0, items: [{ label: "db", insertText: "db", kind: "keyword" }] });
    expect(at("db.").items).toEqual(
      FIRESTORE_CHAIN.root.map((method) => ({ label: method, insertText: method, kind: "property" })),
    );
  });

  test("offers nothing where the typed part spans a line, or where the context offers nothing", () => {
    expect(at('db.collection("u\n').items).toEqual([]);
    expect(at("/* db.").items).toEqual([]);
  });

  test("reads no schema object, since no name is offered", () => {
    expect(at("db.", [])).toEqual(at("db."));
  });
});
