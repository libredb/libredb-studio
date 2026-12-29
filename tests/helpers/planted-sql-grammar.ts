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

/**
 * Grammar facts changed to run a script in batches: `[...]` quotes a name, `#` is part of the code (a name may open
 * with it), block comments nest, and a line holding only `GO` ends a batch, inside which a `MERGE` needs its own
 * terminator. No engine Studio bundles states a batch script, so a core test of Studio's batch script readers plants
 * these facts, with no engine of Studio's named.
 */
export function withBatchScript(facts: Record<string, unknown>): void {
  facts.hash = "code";
  facts.bracket = "quoted-identifier";
  facts.blockComment = "nesting";
  facts.script = { blocks: "none", separatorLine: "GO", unit: "batch", terminatedStatements: ["MERGE"] };
}

/** The planted grammar whose script runs in batches (`withBatchScript`), admitted and composed. */
export function batchScriptGrammar(): SqlGrammar {
  return plantedSqlGrammar(withBatchScript);
}

/**
 * Grammar facts changed to read `#` as a line comment, to end a block comment at its first closer and to read `[...]` as a
 * quoted name. A core test of Studio's readers over a `#` comment plants these facts, with no engine of Studio's named.
 */
export function withHashComment(facts: Record<string, unknown>): void {
  facts.hash = "comment";
  facts.blockComment = "flat";
  facts.bracket = "quoted-identifier";
}

/**
 * Grammar facts changed to run a procedural script: a unit opened by `DECLARE`, `BEGIN` or a stored-code `CREATE` runs
 * to its own `END;` as one statement, a line holding only `/` ends a unit and is never sent, `q'[...]'` is an
 * alternate-quoted literal, and `#` is part of the code (a name may carry it). No engine Studio bundles states a
 * procedural script since Oracle moved into its provider package, so a core test of Studio's procedural script readers
 * plants these facts, with no engine of Studio's named.
 */
export function withProceduralScript(facts: Record<string, unknown>): void {
  facts.hash = "code";
  facts.alternateQuoting = true;
  facts.script = { blocks: "pl-sql", separatorLine: "/", unit: "statement", terminatedStatements: [] };
}

/** The planted grammar whose script runs procedural units (`withProceduralScript`), admitted and composed. */
export function proceduralScriptGrammar(): SqlGrammar {
  return plantedSqlGrammar(withProceduralScript);
}
