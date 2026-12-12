import { admitted } from "@/lib/db/admitted";
import type { ConnectionStringEntry } from "@/lib/db/engine-catalog/projection";
import { type ComposedPaste, composeStringEntry } from "@/lib/db/connection-compose";
import type { ConnectionStringPaste, ConnectionStringPasteReader, ParsedConnection, ServerReadPaste } from "./types";
import { urlFormReader } from "./url-form";

/**
 * The three operations of `paste`, engine `type`'s declared paste composed (`composeStringEntry` in
 * ../connection-compose), read in the browser: Studio's reader over its URL form (`urlFormReader`) where
 * it states one, and null where it names a reader, which its provider package exports and Studio's server runs
 * (`composeServerPaste`), since no package function runs in a browser.
 *
 * @throws {Error} Naming the engine, for a paste that states neither reading or both, which the manifest validator
 * refuses (`paste-reading-not-one`), so no admitted declaration reaches this.
 */
function pasteReaderOf(type: ParsedConnection["type"], paste: ComposedPaste): ConnectionStringPasteReader | null {
  if (paste.reader === null && paste.urlForm !== undefined) return urlFormReader(type, paste.urlForm);
  if (paste.reader !== null && paste.urlForm === undefined) return null;
  throw new Error(`${type} states a paste that does not state exactly one reading, a named reader or a URL form.`);
}

/** `paste`'s row: its composed catch-all flag, its formats, and `reader`'s three operations by identity, frozen. */
function composedPaste(paste: ComposedPaste, reader: ConnectionStringPasteReader): ConnectionStringPaste {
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
 * One served engine's paste, with the id it belongs to: read where it is claimed (`reads: "browser"`), by Studio's
 * reader over a URL form, or on Studio's server by the reader its provider package exports (`reads: "server"`), claimed
 * by its declared prefixes.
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

/** A bare dotted host name and nothing else: no scheme, port, path, user, query or white space. */
const BARE_HOST = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/i;

/** `text`, the trimmed paste, as the `https://` URL of the bare dotted host name it is, or null where it is none. */
export function bareHostUrl(text: string): string | null {
  return BARE_HOST.test(text) ? `https://${text}` : null;
}

/**
 * `engine`'s paste read in the browser, composed from its catalog entry: null where the entry reads no paste; Studio's
 * reader over its URL form where it states one; and null where it names a reader, since no package
 * function runs in a browser: `composeServerPaste` composes that row, read on
 * Studio's server. Frozen.
 *
 * The served id is handed to the reader as the parsed connection's `type`, which the dialog reads as a served id.
 *
 * @throws {Error} As `pasteReaderOf` throws, for a paste that states neither reading or both.
 */
export function composeServedPaste(engine: PasteSource): ConnectionStringPaste | null {
  const { paste } = composeStringEntry(engine.client.connectionString);
  if (paste === null) return null;
  const reader = pasteReaderOf(engine.id, paste);
  return reader === null ? null : composedPaste(paste, reader);
}

/**
 * `engine`'s paste where it names a reader its provider package exports, read on Studio's server: null where the entry
 * reads no paste or states a URL form (`composeServedPaste` reads that one in the browser); otherwise the composed
 * catch-all flag (`composeStringEntry`), the declared formats, and a claim of the declared prefixes alone
 * (`claimsText`). It loads no package code.
 * Frozen.
 *
 * @throws {Error} Naming the engine, for a named reader that states no claims, which the manifest validator refuses
 * (`paste-claims-missing`, or `paste-reading-not-one` beside a URL form), so no admitted declaration reaches this.
 */
export function composeServerPaste(engine: PasteSource): ServerReadPaste | null {
  const { paste } = composeStringEntry(engine.client.connectionString);
  if (paste === null || paste.reader === null) return null;
  // A reader beside a URL form is refused whatever it claims (paste-reading-not-one); a reader alone, for no claims.
  const rule = paste.urlForm === undefined ? "paste-claims-missing" : "paste-reading-not-one";
  const claims = admitted(paste.claims, rule, `${engine.id}'s paste reader`);
  return Object.freeze({
    catchAll: paste.catchAll,
    claims: (text: string) => claimsText(claims, text),
    formats: paste.formats,
  });
}

/** `engine`'s served paste row, read in the browser (`composeServedPaste`) or on Studio's server (`composeServerPaste`). */
function servedPasteRow(engine: PasteSource): ServedPasteRow | null {
  const browser = composeServedPaste(engine);
  if (browser !== null) return { type: engine.id, reads: "browser", paste: browser };
  const server = composeServerPaste(engine);
  return server === null ? null : { type: engine.id, reads: "server", paste: server };
}

/**
 * The paste rows of a served catalog, `engines`: each engine's paste composed
 * from its entry (`servedPasteRow`: in the browser by `composeServedPaste`, else on Studio's server by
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
