/**
 * The MongoDB tab's completions stated as data: the mongodb engine's `editor.language.completionData`, read through the
 * small JSON tokenizer stated beside it (`tokenizerData`) by the SDK's completion entry, as Studio's browser runs it.
 * The tab renders in Studio's own `json` language, so the tokenizer draws nothing: it only reads where the cursor stands
 * in a request.
 *
 * The legacy completion (registerMongoDBCompletionProvider in Studio's mongodb editor-completions.ts) offered every
 * collection's fields inside a string with a "Field (type)" detail, and the collections after `"collection": "`. The
 * table offers the same names, each written as the JSON string it is, so the item replaces the typed text from its
 * opening quote. A field of a type the table names no detail for (a field whose sampled values mix types) shows
 * "Field".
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
const language = engine?.editor.language;
const DATA = language?.completionData as EditorCompletion;
const TOKENIZER = language?.tokenizerData as EditorTokenizer;
if (DATA === undefined || TOKENIZER === undefined) throw new Error("The mongodb engine states no completion table.");
const COMPILED = compileCompletions(DATA, TOKENIZER);

/** Two collections and a view as the editor hands them, with the field types the package's schema reads. */
const SCHEMA: readonly CompletionSchemaObject[] = [
  {
    name: "users",
    kind: "collection",
    path: ["shop", "users"],
    columns: [
      { name: "_id", type: "objectId" },
      { name: "name", type: "string" },
      { name: "age", type: "number" },
      { name: "address.city", type: "string" },
      { name: "tags", type: "mixed(array|null)" },
    ],
  },
  {
    name: "orders",
    kind: "collection",
    path: ["shop", "orders"],
    columns: [
      { name: "_id", type: "objectId" },
      { name: "placed", type: "date" },
      { name: "paid", type: "boolean" },
    ],
  },
  { name: "recent", kind: "view", path: ["shop", "recent"], columns: [{ name: "total", type: "number" }] },
];

/** What the table offers at the end of `before`. */
const at = (before: string): CompletionAnswer => completionItemsAt(COMPILED, before, before.length, SCHEMA);
/** Each item at the end of `before` as `insert text | detail`. */
const offered = (before: string): string[] => at(before).items.map((item) => `${item.insertText} | ${item.detail}`);

describe("the MongoDB tab's completions stated as data", () => {
  test("a field is offered inside a key string with its type, and a collection after collection", () => {
    const filter = '{ "collection": "users", "operation": "find", "filter": { "na';
    expect(offered(filter)).toEqual([
      '"_id" | Field (objectId)',
      '"name" | Field (string)',
      '"age" | Field (number)',
      '"address.city" | Field (string)',
      '"tags" | Field',
      '"placed" | Field (date)',
      '"paid" | Field (boolean)',
      '"total" | Field (number)',
    ]);
    // The typed text is the string from its opening quote, so the item replaces it whole.
    expect(at(filter).start).toBe(filter.length - 3);
    expect(at(filter).items[1]).toEqual({
      label: "name",
      insertText: '"name"',
      kind: "field",
      detail: "Field (string)",
      filterText: '"name"',
    });

    const collection = '{\n  "collection": "us';
    expect(offered(collection)).toEqual(['"users" | Collection', '"orders" | Collection', '"recent" | Collection']);
    expect(at(collection).start).toBe(collection.length - 3);
    expect(offered('{ "collection" : ')).toEqual([
      '"users" | Collection',
      '"orders" | Collection',
      '"recent" | Collection',
    ]);
  });

  test("a value string, a closed string and a request's other keys offer nothing", () => {
    expect(offered('{ "collection": "users", "operation": "fi')).toEqual([]);
    expect(offered('{ "collection": "users"')).toEqual([]);
    expect(offered('{ "collection": "users", "filter": { "name": "Ad')).toEqual([]);
    expect(offered('{ "collection": "users", "filter": { "name": 4')).toEqual([]);
  });

  test("a key nested in a pipeline stage on a later line is offered the fields", () => {
    const pipeline =
      '{\n  "collection": "orders",\n  "operation": "aggregate",\n  "pipeline": [\n    { "$match": { "pa';
    expect(offered(pipeline)).toContain('"paid" | Field (boolean)');
  });

  test("a name holding a quote or a backslash is written with JSON's escapes", () => {
    const objects: CompletionSchemaObject[] = [
      { name: 'odd"name', kind: "collection", columns: [{ name: "a\\b", type: "string" }] },
    ];
    expect(completionItemsAt(COMPILED, '{ "collection": "', 17, objects).items.map((item) => item.insertText)).toEqual([
      '"odd\\"name"',
    ]);
    expect(completionItemsAt(COMPILED, '{ "', 3, objects).items.map((item) => item.insertText)).toEqual(['"a\\\\b"']);
  });
});
