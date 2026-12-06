/**
 * Studio's sentence for an open its connect budget ended. A provider package states its engine's connect budget in its
 * manifest (`connection.connectBudgetMs`), which the host reads from the engine's record (`packageConnectBudget`).
 */
import { waitedSeconds } from "@/lib/db/errors";

/** Studio's sentence for an open its connect budget of `budgetMs` ended: nothing was sent. */
export function openDeadlineSentence(budgetMs: number): string {
  return `The connection did not open within ${waitedSeconds(budgetMs)}, so Studio stopped waiting for it and sent nothing.`;
}
