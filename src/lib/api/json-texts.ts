/**
 * The JSON texts of a provider package's page in the answer a client receives: the engine's own text of each cell that
 * is a JSON document whose parse changed a number (`PageRecord.jsonTexts`), answered as `jsonTexts` beside the rows
 * (`QueryResult`).
 *
 * The host bounds a page by its rows alone, so the texts are counted here: the rows, as the pump measured them, and
 * their texts together take at most the bytes the rows may take. A page whose next page can be asked for ends before
 * the row that would pass them. Any other result would lose that row for good, so it keeps every row and goes without
 * its texts, as it was before Studio read any.
 */
import { encodedRowBytes } from "@libredb/provider-sdk/calls";
import type { PageRecord } from "@/lib/provider-host/core/console";
import type { JsonCellText, QueryResult, QueryWarning } from "@/lib/types";

/** Studio's word, in an editor's answer, that its documents go without their texts. */
const TEXTS_LEFT_OUT: QueryWarning = {
  message:
    "This result is too large to carry the engine's own text of its JSON documents, so in them an integer past 2^53 is shown and exported as a string, and a number of more digits than a double keeps is rounded.",
};

/** What an answer holds of a page. */
interface HeldRows {
  /** How many rows, counted from the page's first. */
  readonly rows: number;
  /** The texts of those rows, none where the answer goes without them. */
  readonly jsonTexts: readonly JsonCellText[];
  /** What those texts take in the answer. */
  readonly textBytes: number;
  /** Studio's word that it goes without them, none otherwise. */
  readonly warnings: readonly QueryWarning[];
}

/**
 * What an answer of at most `maxBytes` holds of the first `asked` rows of the page `record` holds. Where `nextPage`, the
 * rows left out can be asked for, so it ends before the row that would pass `maxBytes`, and a first row no page can hold
 * with its texts goes without them, so that a next page starts after it. Otherwise it holds every row.
 *
 * The walk ends at the text with which the texts alone pass `maxBytes`, or pass what the rows leave of it where every row
 * stays, so no more of them are made than one answer can carry. The rows are measured again only where they and their
 * texts may pass `maxBytes`, an absent cell as null, as the pump counts it.
 */
export function rowsHeldWithTexts(record: PageRecord, asked: number, maxBytes: number, nextPage: boolean): HeldRows {
  const { page } = record;
  const room = nextPage ? maxBytes : maxBytes - page.bytes;
  const jsonTexts: JsonCellText[] = [];
  const sizes = new Map<number, number>();
  let bytes = 0;
  for (const entry of record.jsonTexts ?? []) {
    if (entry.row >= asked) break;
    // Its JSON in the answer, and the comma after it.
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    jsonTexts.push(entry);
    sizes.set(entry.row, (sizes.get(entry.row) ?? 0) + size);
    bytes += size;
    if (bytes > room) break;
  }
  if (jsonTexts.length === 0 || page.bytes + bytes <= maxBytes) {
    return { rows: asked, jsonTexts, textBytes: bytes, warnings: [] };
  }
  if (!nextPage) return { rows: asked, jsonTexts: [], textBytes: 0, warnings: [TEXTS_LEFT_OUT] };
  bytes = 0;
  const past = page.rows.slice(0, asked).findIndex((cells, row) => {
    bytes += encodedRowBytes(cells.map((cell) => cell ?? null)) + (sizes.get(row) ?? 0);
    return bytes > maxBytes;
  });
  if (past === 0) return { rows: 1, jsonTexts: [], textBytes: 0, warnings: [TEXTS_LEFT_OUT] };
  const rows = past === -1 ? asked : past;
  let textBytes = 0;
  for (const [row, size] of sizes) if (row < rows) textBytes += size;
  return { rows, jsonTexts: jsonTexts.filter(({ row }) => row < rows), textBytes, warnings: [] };
}

/** `result` without the texts it carries. */
export function withoutJsonTexts<Result extends Pick<QueryResult, "jsonTexts">>(
  result: Result,
): Omit<Result, "jsonTexts"> {
  const rest = { ...result };
  delete rest.jsonTexts;
  return rest;
}
