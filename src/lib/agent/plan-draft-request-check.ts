/**
 * Which request check reads a plan draft whose language the statement guard cannot read (#3379).
 *
 * An engine's provider package can state two readers of a request that run before anything is sent, and they are not
 * one check:
 *
 *  - the editor's reader: the `refuse` of the engine's statement language row (`statementLanguageRow` in
 *    src/lib/db/statement-language-row.ts), which the editor and the server's run gate read through `rowRefusal`
 *    before a statement is sent;
 *  - agent mode's request rules: the language's `admit` (`AgentLanguageServerAdapter` in ./languages/pack.ts), which
 *    the agent's tool path and MCP read before a request is sent.
 *
 * On some engines they answer differently: agent mode's rules are narrower than the console, so they refuse requests
 * the editor runs. A draft is a statement for the editor, so this module states one explicit precedence:
 *
 *  1. the editor's reader, where the engine's row has one;
 *  2. else the agent request rules, where the language states them, the one reading of that language the package
 *     gives Studio;
 *  3. else no request check: the draft keeps the mark of a draft nothing examined.
 *
 * Nothing here executes a draft, and nothing is caught: a host defect a reader throws fails the run loudly, as it does
 * on the agent tool path. A package reader's own failure is already answered by the host, as the declared `failed`
 * refusal (agent rules) or as unreadable, which is not a refusal (editor's reader). The module imports no catalog and
 * no provider host, and names no engine: the caller hands it the engine's row and its language's admission.
 */

import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { rowRefusal } from "@/lib/db/statement-language-row";
import type { AgentLanguageServerAdapter } from "./languages/pack";
import type { PlanDraftRequestReader } from "./plan-statement";

/**
 * The request check that reads this engine's plan drafts, or undefined where the engine states none.
 *
 * `row` is the engine's statement language row and `admit` its statement language's admission; `scrub` is handed
 * every refusal's sentence and its answer is what is recorded, so a sentence holding the connection's secrets never
 * reaches the ledger. The editor's reader is read through `rowRefusal`, the editor's own entry: the row's text bound
 * first, then its `refuse`.
 */
export function planDraftRequestReader(
  row: DestructiveVocabulary | null,
  admit: AgentLanguageServerAdapter["admit"] | undefined,
  scrub: (sentence: string) => string,
): PlanDraftRequestReader | undefined {
  if (row !== null && row.refuse !== undefined) {
    return (text) => {
      const sentence = rowRefusal(row, text);
      return sentence === undefined
        ? { rules: "editor", verdict: "accepted" }
        : { rules: "editor", verdict: "refused", sentence: scrub(sentence) };
    };
  }
  if (typeof admit === "function") {
    return (text) => {
      const refusal = admit(text);
      return refusal === null
        ? { rules: "agent", verdict: "accepted" }
        : { rules: "agent", verdict: "refused", code: refusal.code, sentence: scrub(refusal.message) };
    };
  }
  return undefined;
}
