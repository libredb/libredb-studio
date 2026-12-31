/** The hash that says whether a tab still holds the text it held when something was attached from it (#3892). */
import { sha256Hex } from "@/lib/sha256";

/** The last text and its hash: an answer after another is compared with the same tab, at every change of it. */
let last = { text: "", hash: sha256Hex("") };

/**
 * One hash for a text and the same text with other line endings or a byte order mark: the editor writes the endings of
 * its document in its own way, and nobody changed the query by that.
 */
export function tabTextHash(text: string): string {
  if (last.text !== text) last = { text, hash: sha256Hex(text.replace(/^\uFEFF/, "").replace(/\r\n|\r/g, "\n")) };
  return last.hash;
}
