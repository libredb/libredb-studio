/**
 * What a kubectl statement is to the confirmation gate: the vocabulary row's `refuse`.
 *
 * Pure: it reads a text through the language's own reading (`readKubectlRun` in ./paging), the one the console runs
 * too, so what the gate refuses and what the console refuses are one parse of one text. v1 only reads, so nothing
 * asks for a confirmation; a statement the parser refuses is never sent.
 */
import { readKubectlRun } from "./paging";

/** The sentence the provider would refuse the text with, paging line included; undefined to send it. */
export function kubectlRefusal(text: string): string | undefined {
  const run = readKubectlRun(text);
  return run.ok ? undefined : run.message;
}
