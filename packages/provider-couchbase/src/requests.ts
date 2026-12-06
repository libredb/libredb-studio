/**
 * Couchbase's tree click and Generate Query: the two request functions its manifest names at
 * `sqlStatements.requestFunctions`, which Studio calls on its server with the object's path and its columns as
 * `{ name, type }` records. Ported from Studio's SQL generator forms for Couchbase (`COUCHBASE_GENERATOR_TABLE` and
 * `COUCHBASE_GENERATOR_SELECT`, src/lib/db/providers/document/couchbase/generators.ts at 99045ca7a), which Studio
 * handed the address it had quoted; the package quotes it itself, as Studio's backtick-always quoting did. Neither
 * reads the scope: a SELECT is a read whatever the connection's mode, and the path never names a key.
 *
 * Both statements are about the projection: the document key is not a column, so the grid has nothing to show without
 * the alias. Every field is reached through the keyspace alias, and the document key comes from META() rather than
 * from the document body. Generate Query ends in a literal `;`, which SQL++ accepts.
 *
 * Names are quoted unconditionally: reserved words (`bucket`, `scope`, ...) are a syntax error unquoted, and a
 * schemaless document may name a field anything at all, so there is no safe unquoted subset worth detecting.
 */
import type { DialectRequestColumn } from "@libredb/provider-sdk/calls";
import { COUCHBASE_DOCUMENT_KEY_COLUMN } from "./introspect";

/**
 * The alias every statement binds its keyspace to. SQL++ needs a name to hang `META()` and field references off, and
 * the function has only the collection's path to work from, so the alias is fixed rather than derived: `d` for
 * document. It never collides with a field, because fields are only ever referenced through it.
 */
const COUCHBASE_ALIAS = "d";

/**
 * The document key projection. `SELECT *` nests whole documents under the keyspace name and never yields the key at
 * all, so every statement projects it explicitly through the alias, under the column name the schema tree gives it.
 */
const COUCHBASE_KEY_PROJECTION = `META(${COUCHBASE_ALIAS}).id AS ${COUCHBASE_DOCUMENT_KEY_COLUMN}`;

/** Backtick-quote a SQL++ identifier, doubling any backtick it contains. */
function couchbaseQuote(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

/**
 * The keyspace `path` names, each segment quoted and joined by dots. Studio refuses an empty address before it calls a
 * request function, so an empty path here is a defect of the caller, refused in Studio's words.
 */
function keyspace(path: readonly string[]): string {
  if (path.length === 0) throw new Error("Cannot generate a query: the object address has no segments.");
  return path.map(couchbaseQuote).join(".");
}

/** The tree click (run): the document key as `__id` and every field of each document, through the alias. */
export function couchbaseTable(path: readonly string[]): string {
  return `SELECT ${COUCHBASE_KEY_PROJECTION}, ${COUCHBASE_ALIAS}.* FROM ${keyspace(path)} AS ${COUCHBASE_ALIAS};`;
}

/**
 * Generate Query (written, not run): the document key as `__id` and each other column through the alias, or the whole
 * document where the columns hold no field beside the key, under `WHERE 1=1 LIMIT 100;`.
 */
export function couchbaseSelect(path: readonly string[], columns: readonly DialectRequestColumn[]): string {
  const fields = columns.filter((column) => column.name !== COUCHBASE_DOCUMENT_KEY_COLUMN);
  const projected =
    fields.length > 0
      ? fields.map((column) => `  ${COUCHBASE_ALIAS}.${couchbaseQuote(column.name)}`)
      : [`  ${COUCHBASE_ALIAS}.*`];
  const projection = [`  ${COUCHBASE_KEY_PROJECTION}`, ...projected].join(",\n");
  return `SELECT\n${projection}\nFROM ${keyspace(path)} AS ${COUCHBASE_ALIAS}\nWHERE 1=1\nLIMIT 100;`;
}
