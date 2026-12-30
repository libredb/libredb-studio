import { encodedRowBytesWithin } from "@libredb/provider-sdk/calls";
import { encodeValue, type WireValue } from "@libredb/provider-sdk/values";
import { MCP_RESULT_CAP_BYTES } from "../output";

/**
 * `rows` from the first on, each encoded, as far as one result can hold them.
 *
 * A statement reads up to `MCP_PROVIDER_BYTE_CAP`, and a result holds a thirty-second of that. The values of a row may take
 * many times its text, and to encode them makes as much once more. So the cells of a row are measured before it is
 * encoded, and where they take more than the cap together with those of the rows before it, no result holds that row.
 *
 * Each row is encoded on its own, as the host's pump measured it, so the list around the rows adds no level to a cell's
 * nesting: every cell is one the pump admitted to the value codec's domain and Studio's row form kept there
 * (`packageRows` in src/lib/api/package-rows.ts), so the codec refuses none of them here.
 */
export function encodedRowsWithinCap(
  rows: readonly Readonly<Record<string, unknown>>[],
): { [column: string]: WireValue }[] {
  const encoded: { [column: string]: WireValue }[] = [];
  let bytes = 0;
  for (const row of rows) {
    bytes += encodedRowBytesWithin(Object.values(row), MCP_RESULT_CAP_BYTES - bytes);
    if (bytes > MCP_RESULT_CAP_BYTES) break;
    encoded.push(encodeValue(row) as { [column: string]: WireValue });
  }
  return encoded;
}
