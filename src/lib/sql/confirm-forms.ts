/**
 * Where a dialect's own confirmation forms (`SqlGrammar.confirmForms`, `confirmFormsWhen`, `confirmExemptForms` and
 * `confirmCodeForms`) are found in a statement's code, for the confirmation gate (`isDangerousQuery`).
 *
 * The reader lives in the provider SDK (libredb-studio-plugins/sdk/src/sql/confirm-forms.ts) and is exported from
 * `@libredb/provider-sdk/sql`, so the gate and a provider package's plan statement function read one grammar's forms
 * with one implementation and cannot drift apart. `formOperates`, `formInCode` and `FormTree` are the SDK's, re-exported.
 *
 * The SDK keeps no module-level state, so it compiles a grammar's forms anew at each call; the gate asks for them at
 * every dangerous keyword of a block, and a compile per ask breaks the cost bound the gate's tests hold it to. So this
 * module keeps the one per-grammar memo of the SDK's `compileConfirmForms`, keyed by the grammar record, which is a
 * constant, and its four readers read that memo.
 */

import {
  type ConfirmForms,
  compileConfirmForms,
  type FormTree,
  hasConfirmCodeForm as hasCompiledConfirmCodeForm,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import { type CodeWordIndex, type CodeWordQuery, indexCodeWords } from "@/lib/sql/words";

export { type FormTree, formInCode, formOperates } from "@libredb/provider-sdk/sql";

const GRAMMAR_FORMS = new WeakMap<SqlGrammar, ConfirmForms>();

/** `grammar`'s compiled forms, compiled at its first ask and remembered for the grammar record. */
function grammarForms(grammar: SqlGrammar): ConfirmForms {
  const known = GRAMMAR_FORMS.get(grammar);
  if (known !== undefined) return known;
  const forms = compileConfirmForms(grammar);
  GRAMMAR_FORMS.set(grammar, forms);
  return forms;
}

/** `confirmForms` and `confirmFormsWhen`, the forms that ask where they operate a statement, as one tree. */
export function operatingForms(grammar: SqlGrammar): FormTree {
  return grammarForms(grammar).operating;
}

/** `confirmExemptForms`, as one tree. */
export function exemptForms(grammar: SqlGrammar): FormTree {
  return grammarForms(grammar).exempt;
}

/** The code words, prefixes and quoted names every form of `grammar` is found by, for `indexCodeWords`. */
export function confirmFormQuery(grammar: SqlGrammar): CodeWordQuery {
  return grammarForms(grammar).query;
}

/**
 * Whether any of `grammar`'s `confirmCodeForms` appears in the code of `text`; a grammar without them has none. `code`
 * is the text's code words as `indexCodeWords` read them for a query that holds `confirmFormQuery(grammar)`, which a
 * caller that already read them passes rather than have them read again.
 */
export function hasConfirmCodeForm(
  text: string,
  grammar: SqlGrammar,
  code: CodeWordIndex = indexCodeWords(text, confirmFormQuery(grammar), grammar),
): boolean {
  return hasCompiledConfirmCodeForm(text, grammar, grammarForms(grammar), code);
}
