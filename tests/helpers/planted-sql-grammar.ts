/**
 * The SQL grammar a planted package engine declares, composed as the server catalog composes a package engine's
 * (`grammarFromFacts`): the grammar facts of the SDK's minimal manifest, admitted with `edit` applied to them. Its
 * engine id is generated at run time, so no engine id, driver or dialect name of Studio's is written here.
 */
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { plantedEngineId } from "./generator-engine";
import { admittedManifest } from "./package-catalog";

/** A script whose `CREATE TRIGGER ... BEGIN ... END` body is one statement, its inner `;` the body's own. */
export const TRIGGER_BODY_SCRIPT = Object.freeze({
  blocks: "trigger-body",
  separatorLine: null,
  unit: "statement",
  terminatedStatements: [],
});

/** The planted grammar: the minimal manifest's grammar facts, changed by `edit`, admitted and composed. */
export function plantedSqlGrammar(edit: (facts: Record<string, unknown>) => void = () => undefined): SqlGrammar {
  const manifest = admittedManifest(plantedEngineId(), (engine) =>
    edit(engine.sqlText.grammar as Record<string, unknown>),
  );
  const facts = (manifest.engines[0] as unknown as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar;
  return grammarFromFacts(facts);
}
