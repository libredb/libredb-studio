/**
 * What a tree click, Generate Query and Generate Count Query write for a MongoDB collection or view: the dialect's
 * request functions the manifest names (`editor.dialect.requestFunctions`), which Studio calls on its server with the object's path and its
 * columns as `{ name, type }` records. Ported from Studio's legacy generator row for the JSON language
 * (`MONGODB_JSON_GENERATORS`, src/lib/db/providers/document/mongodb/generators.ts at 99045ca7a), its `table`,
 * `select` and `count` documents kept; the declared levels it read from the provider's capabilities are the manifest's
 * (`objects.containerLevels`). Only Generate Query's reads the scope, for the sample a column profile asks: a find
 * and a count are reads whatever the connection's mode, and the path never names a key. Generate Test Data's request is
 * written by `test-data.ts`, called with arguments of its own, from the address and the text this module writes.
 *
 * A text holds no control character but a line feed, no format character and no line or paragraph separator, which
 * the SDK refuses in a request: JSON writes a C0 control in a name as an escape and leaves the others as they are, so
 * each is written as its `\u` escape, which JSON reads back as the same name. The legacy row wrote them as they are.
 */
import type { DialectRequestColumn, DialectRequestFunction } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };

/** The `mongodb` engine's container levels, as its manifest states them: the one database level. */
const MONGODB_LEVELS: readonly { readonly id: string }[] = (() => {
  const engine = manifest.engines.find((candidate) => candidate.id === "mongodb");
  if (engine === undefined) throw new TypeError("The MongoDB manifest states no mongodb engine");
  return engine.objects.containerLevels;
})();

/** The place of the database in a path: the level the manifest names `schema`. */
const DATABASE_LEVEL = (() => {
  const index = MONGODB_LEVELS.findIndex((level) => level.id === "schema");
  if (index < 0) throw new TypeError('The MongoDB manifest states no "schema" container level for a database');
  return index;
})();

/**
 * The address a JSON command carries: the collection's own segment, and the database that
 * holds it as a key of its own (#843). `db.collection("sample_shop.users")` would name a
 * collection literally called that, so the database cannot ride inside `collection`.
 *
 * The database is the segment the declaration assigns to its `schema` level, never
 * `path[0]` (standing ruling 5g), and it is emitted unconditionally, including for the
 * connected database, for the reason `quoteObjectPath` qualifies unconditionally. A path
 * whose length does not match the declared levels is refused: a collection that lost its
 * database would otherwise read the connected database's same-named collection, which is
 * the wrong answer #843 was.
 *
 * The one reader for every statement the package writes for MongoDB: the three request functions below and Generate
 * Test Data's (`test-data.ts`).
 */
export function jsonCommandAddress(path: readonly string[]): { database?: string; collection: string } {
  const levels = MONGODB_LEVELS;
  if (path.length !== levels.length + 1) {
    const shape = [...levels.map((level) => level.id), "name"].join(", ");
    throw new Error(`Cannot generate a query: the object path is [${shape}], received ${JSON.stringify(path)}.`);
  }
  // The object's own segment is the last one, never `path[0]`.
  return { database: path[DATABASE_LEVEL], collection: path[levels.length] as string };
}

/**
 * The field paths a MongoDB projection may name together: every path whose ancestor is also
 * listed is dropped, since projecting the subdocument already returns it.
 *
 * Inferred columns name a subdocument and its dotted children side by side (`address`,
 * `address.city`, `address.geo.lat`, as the session samples them), and MongoDB
 * refuses a projection or `$project` that names a path beside one of its sub-paths:
 * `Path collision at address.city remaining portion city` (measured on mongo:8.2.12). An
 * ancestor is a whole segment, so `addressBook` survives `address`. Order is kept and
 * duplicates collapse.
 */
export function outermostFieldPaths(names: readonly string[]): string[] {
  const listed = new Set(names);
  return [...listed].filter((name) => {
    const segments = name.split(".");
    return !segments.some((_, i) => i > 0 && listed.has(segments.slice(0, i).join(".")));
  });
}

/** A character no request may hold as itself: a control character but the line feed, a format character, U+2028, U+2029. */
const UNWRITABLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/gu;

/**
 * `document` as the indented JSON the legacy row wrote, each character no request may hold written as its `\u`
 * escape. Only a string's own characters can be such a character, since JSON's structure is ASCII and its line breaks
 * are line feeds; an astral format character is two UTF-16 code units, so each unit gets its own escape, which JSON
 * reads back as the one character.
 */
export function requestText(document: object): string {
  return JSON.stringify(document, null, 2).replace(UNWRITABLE, (ch) => {
    let escaped = "";
    for (let i = 0; i < ch.length; i++) escaped += `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`;
    return escaped;
  });
}

/** Generate Query's find document: the outermost column paths as its projection, or none, under `limit: 100`. */
function selectDocument(path: readonly string[], columns: readonly DialectRequestColumn[]): string {
  const projection: Record<string, number> = {};
  outermostFieldPaths(columns.map((c) => c.name)).forEach((name) => {
    projection[name] = 1;
  });
  return requestText({
    ...jsonCommandAddress(path),
    operation: "find",
    filter: {},
    options: {
      projection: Object.keys(projection).length > 0 ? projection : undefined,
      limit: 100,
    },
  });
}

/**
 * A tree click's find keeps its own bound, `limit: 50`: MongoDB cannot be asked for page two at all (the console
 * offers no paging, measured), so the bound in the document is the only one there is.
 */
export const mongodbTable: DialectRequestFunction = (path) =>
  requestText({ ...jsonCommandAddress(path), operation: "find", filter: {}, options: { limit: 50 } });

/**
 * The documents a column profile reads: `size` of the collection's drawn at random, projected to the outermost column
 * paths, and whole where no column is named, since MongoDB refuses an empty `$project`. It is the pipeline Studio 1.3.0
 * profiled with: a find's first documents are the oldest, which hide a field only later ones hold.
 */
function sampleDocument(path: readonly string[], columns: readonly DialectRequestColumn[], size: number): string {
  const names = outermostFieldPaths(columns.map((c) => c.name));
  return requestText({
    ...jsonCommandAddress(path),
    operation: "aggregate",
    pipeline: [
      { $sample: { size } },
      ...(names.length > 0 ? [{ $project: Object.fromEntries(names.map((name) => [name, 1])) }] : []),
    ],
  });
}

/**
 * Generate Query (written, not run): a find under `limit: 100`, the outermost column paths as its projection; and,
 * where the scope states a sample's size, the read a column profile runs.
 */
export const mongodbSelect: DialectRequestFunction = (path, columns, scope) =>
  scope.sampleSize === undefined ? selectDocument(path, columns) : sampleDocument(path, columns, scope.sampleSize);

/** Generate Count Query (written, not run): a `count` with an empty filter, addressed as the tree click is. */
export const mongodbCount: DialectRequestFunction = (path) =>
  requestText({ ...jsonCommandAddress(path), operation: "count", filter: {} });
