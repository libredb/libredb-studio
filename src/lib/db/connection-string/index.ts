import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_CONNECTION_STRINGS } from "@/lib/db/engine-catalog/connection-string.generated";
import type { ConnectionStringEntry } from "@/lib/db/engine-catalog/projection";
import { boundFunction, type FunctionTable, heldRowFunction } from "@/lib/db/function-table";
import { typeIdRow } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { NO_CONNECTION_CONNECTION_STRING } from "./no-connection";
import type {
  ConnectionStringPaste,
  ConnectionStringPasteReader,
  ConnectionStringSpec,
  ParsedConnection,
  SeedCheck,
  ServerReadPaste,
  UrlTlsReader,
} from "./types";
import { urlFormReader } from "./url-form";

/**
 * Studio's connection string function table: for each slot kind a declaration's connection string names a function at,
 * the functions Studio's own source holds, per engine and name. A name is bound only at its own kind, so a function
 * held as a URL TLS reader is never run as a seed check.
 */
export interface ConnectionStringFunctions {
  /** `urlTls`: the TLS a URL carries in its query string. */
  readonly urlTlsReaders: FunctionTable<UrlTlsReader>;
  /** `paste.reader`: the three operations that read a pasted connection string, for a paste that names a reader. */
  readonly pasteReaders: FunctionTable<ConnectionStringPasteReader>;
  /** `seedCheck`: the checks the engine's provider makes before any socket, run at seed load. */
  readonly seedChecks: FunctionTable<SeedCheck>;
}

/**
 * The functions the committed declarations name (docs/providers/CONTRACT.md, clause M-74), each the one Studio's source
 * holds for that engine at that slot, exported by the engine's own module beside its provider as `<ID>_URL_TLS`,
 * `<ID>_PASTE_READER` or `<ID>_SEED_CHECK`. The dialog runs these paste readers in the browser. A function only a package
 * holds has no place here: no package function runs in a browser, and a bundled engine's name this table does not hold
 * is refused when the connection string is composed; a provider package's paste reader is read on Studio's server
 * (`composeServerPaste`). A paste that states a URL form names no function: Studio's own reader reads the form
 * (./url-form, clause M-95), for a bundled engine and a provider package's engine alike.
 * tests/unit/db/connection-string/compose.test.ts holds the table to exactly the names the committed declarations give.
 */
export const CONNECTION_STRING_FUNCTIONS: ConnectionStringFunctions = Object.freeze({
  urlTlsReaders: Object.freeze({}),
  pasteReaders: Object.freeze({}),
  seedChecks: Object.freeze({}),
});

/** A declared paste, as an engine's projected connection string states it. */
type DeclaredPaste = NonNullable<ConnectionStringEntry["paste"]>;

/**
 * The three operations of `paste`, engine `type`'s declared paste, by the one reading it states: Studio's own reader
 * over its URL form (`urlFormReader`), or the function `bind` answers for the reader it names, undefined where `bind`
 * binds none.
 *
 * @throws {Error} Naming the engine, for a paste that states neither reading or both, which the manifest validator
 * refuses (`paste-reading-not-one`), so no admitted declaration reaches this.
 */
function pasteReaderOf<Bound extends ConnectionStringPasteReader | undefined>(
  type: ParsedConnection["type"],
  paste: DeclaredPaste,
  bind: (name: string) => Bound,
): ConnectionStringPasteReader | Bound {
  if (paste.reader === null && paste.urlForm !== undefined) return urlFormReader(type, paste.urlForm);
  if (paste.reader !== null && paste.urlForm === undefined) return bind(paste.reader);
  throw new Error(`${type} states a paste that does not state exactly one reading, a named reader or a URL form.`);
}

/** `paste`'s row: its declared catch-all flag and formats, and `reader`'s three operations by identity, frozen. */
function composedPaste(paste: DeclaredPaste, reader: ConnectionStringPasteReader): ConnectionStringPaste {
  return Object.freeze({
    catchAll: paste.catchAll,
    claims: reader.claims,
    names: reader.names,
    parse: reader.parse,
    formats: paste.formats,
  });
}

/**
 * Engine `id`'s connection string, composed from `entry`, its projected connection string, and `functions`: the scheme
 * as declared; `readTls` the bound URL TLS reader, or null; `paste` null, or the declared catch-all flag, the three
 * operations of the reading it states (the bound paste reader's by identity, or Studio's reader over its URL form) and
 * the declared formats; `validateSeed` the bound seed check, or null. The row and its paste are frozen.
 *
 * @throws {Error} Naming the engine and the name, for a function name `functions` holds none for at its slot, including
 * a name it holds only at another slot.
 */
export function composeConnectionString(
  id: BundledEngineId,
  entry: ConnectionStringEntry,
  functions: ConnectionStringFunctions,
): ConnectionStringSpec {
  const { scheme, urlTls, paste, seedCheck } = entry;
  return Object.freeze({
    scheme,
    readTls: urlTls === null ? null : boundFunction(id, functions.urlTlsReaders, urlTls),
    paste:
      paste === null
        ? null
        : composedPaste(
            paste,
            pasteReaderOf(id, paste, (name) => boundFunction(id, functions.pasteReaders, name)),
          ),
    validateSeed: seedCheck === null ? null : boundFunction(id, functions.seedChecks, seedCheck),
  });
}

/**
 * Each engine's connection string facts, one row per type id, each composed when this module loads from the engine's
 * declaration (docs/providers/CONTRACT.md, clause M-74): its `connection.connectionString` scheme, URL TLS reader,
 * paste and seed check, which src/lib/db/engine-catalog/connection-string.generated.ts holds as
 * `BUNDLED_CONNECTION_STRINGS`, each named function bound through `CONNECTION_STRING_FUNCTIONS`. The generated record
 * is typed over the bundled ids, `BundledEngineId`, so every bundled engine's declaration says whether it has a scheme,
 * URL TLS or seed checks, and a name Studio holds no function for stops this module from loading, naming the engine and
 * the name.
 */
export const CONNECTION_STRING: Readonly<Record<BundledEngineId, ConnectionStringSpec>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(BUNDLED_CONNECTION_STRINGS) as BundledEngineId[]).map((id) => [
      id,
      composeConnectionString(id, BUNDLED_CONNECTION_STRINGS[id], CONNECTION_STRING_FUNCTIONS),
    ]),
  ) as Record<BundledEngineId, ConnectionStringSpec>,
);

/**
 * The bundled engines whose row reads a pasted connection string, in the order the parser offers a paste to them: the
 * first row that claims the text parses it. This is the one place that order is kept. It decides between two rows
 * only where both claim one text, and each such pair is declared in `CONNECTION_STRING_PASTE_OVERLAPS` below, which
 * lists none: every text is claimed by one row alone, which `tests/unit/db/connection-string/paste.test.ts` holds for
 * every text the parser tests paste. A served catalog's walk
 * (`servedPasteRows`) keeps this order for the bundled rows and places a declared URL form after every bundled row that
 * is no catch-all, and a catch-all form after every other row.
 */
export const CONNECTION_STRING_PASTE_ORDER: readonly BundledEngineId[] = Object.freeze([]);

/** Two rows that may both claim one text, `first` walked first and so taking it from `second`, with a text both claim. */
export interface PasteOverlap {
  readonly first: BundledEngineId;
  readonly second: BundledEngineId;
  readonly text: string;
}

/**
 * The only pairs of rows that may both claim a text; the paste order above decides each. A text two rows claim that is
 * not a pair here is a row taking another engine's text, and the paste tests fail on it by name.
 */
export const CONNECTION_STRING_PASTE_OVERLAPS: readonly PasteOverlap[] = Object.freeze([]);

/** One bundled engine's paste reader, with the type it belongs to, read in the browser as every bundled reader is. */
export interface PasteRow {
  readonly type: BundledEngineId;
  readonly reads: "browser";
  readonly paste: ConnectionStringPaste;
}

/** The paste reader of each type in `order`, from `rows`, in that order; a listed row that reads no paste is refused. */
export function pasteRows(
  order: readonly BundledEngineId[],
  rows: Readonly<Record<BundledEngineId, ConnectionStringSpec>>,
): readonly PasteRow[] {
  return Object.freeze(
    order.map((type) => {
      const row: ConnectionStringSpec = rows[type];
      const paste = row.paste;
      if (paste === null) throw new Error(`the paste order lists ${type}, whose row reads no paste`);
      return { type, reads: "browser" as const, paste };
    }),
  );
}

/**
 * Each bundled row's paste reader with its type, in `CONNECTION_STRING_PASTE_ORDER`: the rows `parseConnectionString`
 * walks. A surface that reads a person's paste walks the served catalog's rows instead (`servedPasteRows`), which over a
 * catalog serving only the bundled engines are these rows.
 */
export const CONNECTION_STRING_PASTES: readonly PasteRow[] = pasteRows(
  CONNECTION_STRING_PASTE_ORDER,
  CONNECTION_STRING,
);

/**
 * What a served engine's paste is composed from: its id and the connection string of its client facts
 * (`ClientFactsEntry` in ../engine-catalog/projection), as an engine of the page's catalog (`ClientEngine` in
 * src/lib/catalog/client-catalog.ts) and a served record of the VS Code extension's backend hold them, for a bundled
 * engine and a provider package's engine alike. Stated here rather than imported from the catalog module, whose type
 * graph reaches the server catalog.
 */
export interface PasteSource {
  readonly id: string;
  readonly client: { readonly connectionString: ConnectionStringEntry };
}

/**
 * One served engine's paste, with the id it belongs to: read where it is claimed (`reads: "browser"`), by a reader of
 * Studio's own or Studio's reader over a URL form, or on Studio's server by the reader its provider package exports
 * (`reads: "server"`), claimed by its declared prefixes.
 */
export type ServedPasteRow =
  | { readonly type: string; readonly reads: "browser"; readonly paste: ConnectionStringPaste }
  | { readonly type: string; readonly reads: "server"; readonly paste: ServerReadPaste };

/**
 * Whether one of `claims`, a paste's declared prefixes, each lower-case, claims `text`, the trimmed paste with its
 * scheme lower-cased: whether `text` starts with it, its first characters compared without letter case, so a claim of
 * a keyword form (`server=`) claims it however the person wrote it. The one reading of declared claims, for the
 * browser's and the VS Code backend's rows and Studio's server alike.
 */
export function claimsText(claims: readonly string[], text: string): boolean {
  return claims.some((claim) => text.slice(0, claim.length).toLowerCase() === claim);
}

/**
 * `engine`'s paste, composed from its catalog entry as `composeConnectionString` composes a bundled engine's: null where
 * the entry reads no paste; Studio's own reader over its URL form where it states one (clause M-95); and where it names
 * a reader, the function the row `functions.pasteReaders` holds for the engine binds (`heldRowFunction`), and null where
 * the table holds no row for it. So a provider package's engine whose paste names a reader reads none in the browser,
 * since no package function runs there (docs/providers/CONTRACT.md, clause M-32): `composeServerPaste` composes its row,
 * read on Studio's server. The decision is by row, not by where the engine comes from, as the connection form's
 * `catalogBinding` decides it. Frozen.
 *
 * The served id is handed to the reader as the parsed connection's `type`: the published `DatabaseType` union lists no
 * provider package's engine yet, and the dialog reads a parsed type as a served id, as its `connectionType` does.
 *
 * @throws {Error} Naming the engine and the name, for a name a held row lacks.
 */
export function composeServedPaste(
  engine: PasteSource,
  functions: ConnectionStringFunctions,
): ConnectionStringPaste | null {
  const { paste } = engine.client.connectionString;
  if (paste === null) return null;
  const type = engine.id as ParsedConnection["type"];
  const reader = pasteReaderOf(type, paste, (name) => heldRowFunction(engine.id, functions.pasteReaders, name));
  return reader === undefined ? null : composedPaste(paste, reader);
}

/**
 * `engine`'s paste where it names a reader its provider package exports, read on Studio's server: null where the entry
 * reads no paste, states a URL form, or names a reader `functions.pasteReaders` holds a row for (`composeServedPaste`
 * reads that one in the browser); otherwise the declared catch-all flag and formats, and a claim of the declared
 * prefixes alone (`claimsText`). It loads no package code. Frozen.
 *
 * @throws {Error} Naming the engine, for a named reader that states no claims, which the manifest validator refuses
 * (`paste-claims-missing`), so no admitted declaration reaches this.
 */
export function composeServerPaste(engine: PasteSource, functions: ConnectionStringFunctions): ServerReadPaste | null {
  const { paste } = engine.client.connectionString;
  if (paste === null || paste.reader === null) return null;
  if (heldRowFunction(engine.id, functions.pasteReaders, paste.reader) !== undefined) return null;
  const { claims } = paste;
  if (claims === undefined) {
    throw new Error(`${engine.id} names a paste reader with no claims, the prefixes of the texts it reads.`);
  }
  return Object.freeze({
    catchAll: paste.catchAll,
    claims: (text: string) => claimsText(claims, text),
    formats: paste.formats,
  });
}

/** `engine`'s served paste row, read in the browser (`composeServedPaste`) or on Studio's server (`composeServerPaste`). */
function servedPasteRow(engine: PasteSource): ServedPasteRow | null {
  const browser = composeServedPaste(engine, CONNECTION_STRING_FUNCTIONS);
  if (browser !== null) return { type: engine.id, reads: "browser", paste: browser };
  const server = composeServerPaste(engine, CONNECTION_STRING_FUNCTIONS);
  return server === null ? null : { type: engine.id, reads: "server", paste: server };
}

/**
 * The paste rows of a served catalog, `engines` (docs/providers/CONTRACT.md, clause M-41): each engine's paste composed
 * with Studio's function table (`servedPasteRow`: in the browser by `composeServedPaste`, else on Studio's server by
 * `composeServerPaste`), an engine that reads none left out, in one order of three keys. Every catch-all comes after
 * every other row. Within each half, the rows `CONNECTION_STRING_PASTE_ORDER` lists come first, in its order, and then
 * the others in the catalog's order. So a pasted text is offered to Studio's bundled readers that claim their own
 * spellings, then to the declared claims and URL forms, then to every catch-all, and over a catalog serving only the
 * bundled engines the rows are `CONNECTION_STRING_PASTES`, reader for reader. Frozen; composed on each call, with no
 * cache.
 */
export function servedPasteRows(engines: Iterable<PasteSource>): readonly ServedPasteRow[] {
  const rank = new Map<string, number>(CONNECTION_STRING_PASTE_ORDER.map((type, index) => [type, index]));
  const rows = [...engines].flatMap((engine, position) => {
    const row = servedPasteRow(engine);
    return row === null ? [] : [{ row, position }];
  });
  const keyed = ({ row, position }: (typeof rows)[number]) =>
    [row.paste.catchAll ? 1 : 0, rank.get(row.type) ?? CONNECTION_STRING_PASTE_ORDER.length, position] as const;
  rows.sort((a, b) => {
    const [x, y] = [keyed(a), keyed(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  return Object.freeze(rows.map(({ row }) => Object.freeze(row)));
}

/**
 * Whether a paste reader bundled with Studio claims `text`: whether any row of `CONNECTION_STRING_PASTES` claims it. A
 * bundled reader's claim is a function, so this asks it. Admission's set rule `paste-scheme`
 * (src/lib/db/server-catalog-compose.ts) reads it for each prefix a package's named reader declares.
 */
export function bundledReaderClaimsText(text: string): boolean {
  return CONNECTION_STRING_PASTES.some(({ paste }) => paste.claims(text));
}

/**
 * Whether a paste reader bundled with Studio claims the scheme `scheme`: whether it claims the text `<scheme>://`
 * (`bundledReaderClaimsText`), the prefix every paste of a URL form's scheme starts with. Every bundled reader claims
 * the bare prefix of each scheme and alias it reads, and nothing else. Admission's set rule `paste-scheme`
 * (src/lib/db/server-catalog-compose.ts) reads it.
 */
export function bundledReaderClaimsScheme(scheme: string): boolean {
  return bundledReaderClaimsText(`${scheme}://`);
}

/**
 * The spec for a connection's type: `NO_CONNECTION_CONNECTION_STRING` without one, and the engine's row for a type id,
 * read through `typeIdRow`, so any other value is refused by name and a prototype key never reaches an
 * `Object.prototype` member.
 *
 * @throws {UnknownProviderError} When `type` is defined and not a type id: a string that names no provider, `""`,
 * `null`, or a value that is not text.
 */
export function connectionStringFor(type: string | undefined): ConnectionStringSpec {
  if (type === undefined) return NO_CONNECTION_CONNECTION_STRING;
  return typeIdRow(CONNECTION_STRING, type);
}

/**
 * The canonical URI scheme each engine is reachable by, for the engines that HAVE one.
 * Built from the `scheme` of each engine's row in `CONNECTION_STRING` above, which its declaration states, so a
 * scheme is added there. Its key order is `CONNECTION_STRING`'s and carries no meaning: readers look a type up by
 * key, and the login signature orders by the engine list.
 *
 * Deliberately partial, and the gaps are the point: SQLite is a file path, LibreDB is
 * embedded in the process, and Druid is reached over plain HTTP through the form. Inventing
 * `sqlite://` or `druid://` to make the map look complete would put a scheme on the login
 * page that no row's `paste` reads - a claim the product does not honour,
 * which is the class of defect issue #425 exists to remove.
 *
 * Cassandra is absent for a different reason again, and a stronger one: its driver needs
 * a REQUIRED `localDataCenter` alongside the contact points (measured on 4.9.0 - it
 * refuses to construct a client without one), and no URI convention in use carries that
 * field. A `cassandra://host:9042/keyspace` form would therefore parse into a connection
 * that cannot open, which is worse than no paste at all.
 *
 * Trino is the sharpest version of that gap, and worth naming because it looks like it
 * belongs here: it HAS a canonical URL, `jdbc:trino://host:port/catalog/schema`. That is
 * a JDBC URL and not a URI - `new URL()` reads its scheme as `jdbc:` - and stripping the
 * prefix to make one would invent a `trino://` form no Trino tool emits. So the id is
 * absent, its capabilities say `supportsConnectionString: false`, and its form offers no
 * paste toggle. Pinned by tests/unit/lib/connection-string-parser.test.ts.
 *
 * Aliases the parser also accepts (`postgresql://`,
 * `sqlserver://` and `couchbases://`) are not listed: this map
 * answers "what is the one scheme to show a reader for this engine", not "what will parse".
 *
 * `tests/unit/lib/connection-string-parser.test.ts` pins the entries against the parser
 * itself - every scheme here must round-trip to its own `DatabaseType` - so the map cannot
 * drift away from the rows' paste claims without failing CI.
 */
export const ENGINE_URI_SCHEMES: Partial<Record<DatabaseType, string>> = Object.fromEntries(
  (Object.keys(CONNECTION_STRING) as BundledEngineId[]).flatMap((type) => {
    const spec: ConnectionStringSpec = CONNECTION_STRING[type];
    return spec.scheme === null ? [] : [[type, spec.scheme]];
  }),
);
