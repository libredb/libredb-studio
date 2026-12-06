/**
 * A Firestore statement as the confirmation reader judges it (`fsqueryConfirmation` in `language.ts`, spec 3.1): the
 * sentence the provider would refuse it with, or null to send it. Pure. It runs the lexer, parser and compiler the
 * record runs, against a fixed target, because no refusal depends on the project; a statement it refuses is never sent.
 */
import { DEFAULT_DATABASE_ID } from "../constants";
import type { FirestoreTarget } from "../names";
import { compileStatement } from "./compile";
import { parseStatement } from "./parser";

export const GUARD_TARGET: FirestoreTarget = { projectId: "studio-guard", databaseId: DEFAULT_DATABASE_ID };

/** What the provider would refuse the statement with, as it was thrown, or null to send it; never throws. */
export function firestoreRefusalThrown(text: string): { readonly thrown: unknown } | null {
  try {
    compileStatement(parseStatement(text), text, { target: GUARD_TARGET, explainButton: false });
    return null;
  } catch (thrown) {
    return { thrown };
  }
}

/** The refusal sentence, or null; never throws. */
export function firestoreRefusal(text: string): string | null {
  const refusal = firestoreRefusalThrown(text);
  if (refusal === null) return null;
  return refusal.thrown instanceof Error ? refusal.thrown.message : String(refusal.thrown);
}
