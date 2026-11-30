import { inPickerOrder, type PickerOrdered } from "@/lib/catalog/engine-order";
import { CONNECTION_STRING_FUNCTIONS, composeServedPaste, type PasteSource } from "@/lib/db/connection-string";

/**
 * The texts the connection dialog's Paste URL box reads, as one phrase for its hint and its refusal alike (SF-024):
 * two copies of this list drifted once, and the refusal named no Snowflake form while the hint did. Each engine names
 * its own forms in the `formats` of its declared paste; this lists the formats of each engine of `engines` whose paste
 * the box's parser reads (`composeServedPaste` over Studio's function table, the rows `servedPasteRows` walks), in the
 * picker's order (`inPickerOrder`).
 *
 * An engine whose paste no reader in this Studio reads adds none, so the box never names a format it would refuse: a
 * provider package's engine whose paste names a reader, which no package function runs in a browser to read
 * (docs/providers/CONTRACT.md, clause M-32), while one whose paste states a URL form names its formats, since Studio's
 * own reader reads it (clause M-95); and a bundled engine whose row reads no paste: Elasticsearch, OpenSearch and Trino
 * are addressed by host and port like Druid, and `http(s)://` already resolves to ClickHouse; DuckDB, SQLite and the
 * embedded store are file-based, and the Paste URL control is never drawn for them.
 */
export function pasteFormatsText(engines: Iterable<PickerOrdered & PasteSource>): string {
  return inPickerOrder(engines)
    .flatMap((engine) => composeServedPaste(engine, CONNECTION_STRING_FUNCTIONS)?.formats ?? [])
    .join(", ");
}
