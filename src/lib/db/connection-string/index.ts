import type { ConnectionStringEntry } from "@/lib/db/engine-catalog/projection";
import { type FunctionTable, heldRowFunction } from "@/lib/db/function-table";
import type {
  ConnectionStringPaste,
  ConnectionStringPasteReader,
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
 * The functions Studio's source holds per engine at each slot (docs/providers/CONTRACT.md, clause M-74): none. A function
 * only a package holds has no place here, since no package function runs in a browser: a provider package's paste reader
 * is read on Studio's server (`composeServerPaste`). A paste that states a URL form names no function: Studio's own
 * reader reads the form (./url-form, clause M-95).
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
 * What a served engine's paste is composed from: its id and the connection string of its client facts
 * (`ClientFactsEntry` in ../engine-catalog/projection), as an engine of the page's catalog (`ClientEngine` in
 * src/lib/catalog/client-catalog.ts) and a served record of the VS Code extension's backend hold them. Stated here rather than imported from the catalog module, whose type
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
 * `engine`'s paste, composed from its catalog entry: null where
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
 * `composeServerPaste`), an engine that reads none left out, in one order of two keys. Every catch-all comes after
 * every other row, and within each half the rows keep the catalog's order. So a pasted text is offered to the declared
 * claims and URL forms, then to every catch-all. Frozen; composed on each call, with no cache.
 */
export function servedPasteRows(engines: Iterable<PasteSource>): readonly ServedPasteRow[] {
  const rows = [...engines].flatMap((engine, position) => {
    const row = servedPasteRow(engine);
    return row === null ? [] : [{ row, position }];
  });
  const keyed = ({ row, position }: (typeof rows)[number]) => [row.paste.catchAll ? 1 : 0, position] as const;
  rows.sort((a, b) => {
    const [x, y] = [keyed(a), keyed(b)];
    return x[0] - y[0] || x[1] - y[1];
  });
  return Object.freeze(rows.map(({ row }) => Object.freeze(row)));
}
