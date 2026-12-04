/**
 * kubectl's confirmation reader, at the function table's slot `/statementLanguageData/confirmation/function`: Studio
 * calls it on its server with the statement alone, for a text of at most the language's `maxTextBytes` (the console's
 * 65,536 bytes), and its answer is the gate's whole answer (`decidesAlone`).
 *
 * It reads the text with the parser the console runs, through guard.ts (`kubectlRefusal`), so what asks and what runs
 * are one parse of one text. Every statement the parser accepts reads, so it names no operation and nothing asks; a
 * statement the parser refuses, a write, exec, a tunnel, a connection flag or a flag outside v1, is refused before
 * anything is sent, with the parser's sentence. The parser echoes a word only where it reads as a command or flag name
 * (`echoName` in commands.ts), so no sentence carries a character the SDK refuses in a confirmation sentence;
 * confirmation.test runs the SDK's answer check over every answer of the corpus.
 */
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { kubectlRefusal } from "./guard";

/** The confirmation gate's reading of one statement: no operation, or the parser's refusal. */
export function kubectlConfirmation(text: string): ConfirmationReading {
  const sentence = kubectlRefusal(text);
  return sentence === undefined ? { kind: "operations", operations: [] } : { kind: "refusal", sentence };
}
