/**
 * libredbkv's confirmation reader, for the function table's slot `/statementLanguageData/confirmation/function`, which
 * the package's table exports under the name the statement language data states there (functions.ts): Studio calls it
 * on its server with the statement alone, and its answer decides alone, since a LibreDB command is no SQL text and
 * Studio's SQL keyword reading has nothing to add to it.
 *
 * The console runs one command, the first line that is neither blank nor a `#` comment (`firstLibreDBCommandLine`), so
 * that is the line read here, with the console's tokenizer: the reader names `delete`, the language's one destructive
 * operation, exactly when that line's first token is `delete` in any letter case, quoted or not, as the console's
 * dispatch reads it. A `put` overwrites a value and is not named, as Studio's legacy gate did not ask for one. A delete
 * on a later line is never sent and is not named. A command line holding an unmatched quote is answered with the
 * console's own refusal, so it stops before anything is sent instead of asking about a command that cannot run.
 *
 * Measured on Studio's legacy gate at 1689df5c3, which read these texts with its SQL keyword reading: `delete
 * users:1`, `DELETE users:1` and `# c\ndelete a` asked; `get`, `put`, `prefix`, `range`, `get a\ndelete b` and an
 * empty text did not.
 */
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { firstLibreDBCommandLine, LIBREDB_UNMATCHED_QUOTE, tokenizeLibreDBCommand } from "./command";

/** The language's one destructive operation: a delete removes a key, and nothing else the console runs does. */
const DELETE = "delete";

/** The confirmation part of libredbkv's statement language data: its operations, deciding alone, no text bound. */
export const LIBREDB_CONFIRMATION = Object.freeze({
  operations: Object.freeze([DELETE]),
  decidesAlone: true,
  maxTextBytes: null,
});

/** The confirmation gate's reading of one LibreDB text: the console's refusal, or the declared operation it runs. */
export function libredbConfirmation(text: string): ConfirmationReading {
  const line = firstLibreDBCommandLine(text);
  if (line === "") return { kind: "operations", operations: [] };
  const parts = tokenizeLibreDBCommand(line);
  if (parts === null) return { kind: "refusal", sentence: LIBREDB_UNMATCHED_QUOTE };
  return { kind: "operations", operations: parts[0]?.toLowerCase() === DELETE ? [DELETE] : [] };
}
