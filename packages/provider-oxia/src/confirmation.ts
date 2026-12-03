/**
 * oxiacli's confirmation reader, at the function table's slot `/statementLanguageData/confirmation/function`: Studio
 * calls it on its server with the statement alone, for a text within the language's `maxTextBytes`, and its answer is
 * the gate's whole answer (`decidesAlone`).
 *
 * It reads the text with the parser the console runs (`cli/guard.ts`), so what asks and what runs are one parse of one
 * text. Every command the parser accepts reads (O1), so it names no operation and nothing asks; a command the parser
 * refuses is refused before anything is sent, with the parser's sentence. The reader knows no connection, so it reads
 * with the gate's empty context: a -a or -n that names another address or namespace is accepted here and refused by the
 * console's run (SB2-12 D7).
 *
 * Where the parser's sentence quotes a word that holds a character no confirmation sentence may show, the reader answers
 * the same refusal with the word named by its line and column instead (the parser's `echo.placed`), so the command stays
 * refused rather than failing the SDK's answer check and asking. Those characters are the SDK's own two sentence rules
 * in `checkFunctionAnswer` (packages/provider-sdk/src/calls/functions.ts, `SENTENCE_CONTROL_CHARACTER` and
 * `REQUEST_FORMAT_CHARACTER`, which it does not export): a control character, a format character, or a line or paragraph
 * separator. confirmation.test runs that check over every answer.
 */
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { oxiaGateRefusal } from "./cli/guard";

/** A character the SDK refuses in a confirmation sentence: C0 and C1 controls, DEL, format characters, U+2028, U+2029. */
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/** The confirmation gate's reading of one command: no operation, or the parser's refusal. */
export function oxiaConfirmation(text: string): ConfirmationReading {
  const refusal = oxiaGateRefusal(text);
  if (refusal === undefined) return { kind: "operations", operations: [] };
  const sentence =
    refusal.echo !== undefined && UNSHOWABLE.test(refusal.echo.word) ? refusal.echo.placed : refusal.message;
  return { kind: "refusal", sentence };
}
