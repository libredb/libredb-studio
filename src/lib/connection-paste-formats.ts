import { inPickerOrder, type PickerOrdered } from "@/lib/catalog/engine-order";
import {
  CONNECTION_STRING_FUNCTIONS,
  composeServedPaste,
  composeServerPaste,
  type PasteSource,
} from "@/lib/db/connection-string";

/**
 * The texts the connection dialog's Paste URL box reads, as one phrase for its hint and its refusal alike (SF-024):
 * two copies of this list drifted once, and the refusal named no Snowflake form while the hint did. Each engine names
 * its own forms in the `formats` of its declared paste; this lists the formats of each engine of `engines` whose paste
 * the box reads, in the browser (`composeServedPaste` over Studio's function table) or on Studio's server
 * (`composeServerPaste`), the rows `servedPasteRows` walks, in the picker's order (`inPickerOrder`).
 *
 * An engine whose paste no reader reads adds none, so the box never names a format it would refuse: a provider
 * package's engine names its formats, whether its paste states a URL form, which Studio's own reader reads (clause
 * M-95), or names a reader, which its package exports and Studio's server runs; a bundled engine whose row reads no
 * paste names none: Elasticsearch, OpenSearch and Trino are addressed by host and port like Druid, and `http(s)://`
 * already resolves to ClickHouse; DuckDB, SQLite and the embedded store are file-based, and the Paste URL control is
 * never drawn for them.
 */
export function pasteFormatsText(engines: Iterable<PickerOrdered & PasteSource>): string {
  return inPickerOrder(engines)
    .flatMap(
      (engine) =>
        (
          composeServedPaste(engine, CONNECTION_STRING_FUNCTIONS) ??
          composeServerPaste(engine, CONNECTION_STRING_FUNCTIONS)
        )?.formats ?? [],
    )
    .join(", ");
}
