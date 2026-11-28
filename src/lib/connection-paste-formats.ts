import { inPickerOrder, type PickerOrdered } from "@/lib/catalog/engine-order";
import { CONNECTION_STRING_PASTES } from "@/lib/db/connection-string";

/** The formats of each paste row the parser walks, by the row's type id. */
const PASTE_FORMATS_BY_ID: ReadonlyMap<string, readonly string[]> = new Map(
  CONNECTION_STRING_PASTES.map(({ type, paste }) => [type, paste.formats]),
);

/**
 * The texts the connection dialog's Paste URL box reads, as one phrase for its hint and its refusal alike (SF-024):
 * two copies of this list drifted once, and the refusal named no Snowflake form while the hint did. Each engine names
 * its own forms in the `formats` of its row's `paste`, beside its provider; this lists the formats of each engine of
 * `engines` whose connection string the box's parser reads (`CONNECTION_STRING_PASTES`, the rows `parseConnectionString`
 * walks), in the picker's order (`inPickerOrder`).
 *
 * An engine the parser holds no paste row for adds none, so the box never names a format it would refuse: a provider
 * package's engine, whose paste no reader in this Studio parses (docs/providers/CONTRACT.md, clause M-32), and a bundled
 * engine whose row reads no paste: Elasticsearch, OpenSearch and Trino are addressed by host and port like Druid, and
 * `http(s)://` already resolves to ClickHouse; DuckDB, SQLite and the embedded store are file-based, and the Paste URL
 * control is never drawn for them.
 */
export function pasteFormatsText(engines: Iterable<PickerOrdered>): string {
  return inPickerOrder(engines)
    .flatMap(({ id }) => PASTE_FORMATS_BY_ID.get(id) ?? [])
    .join(", ");
}
