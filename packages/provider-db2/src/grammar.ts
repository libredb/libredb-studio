/**
 * Db2's SQL grammar, compiled once from the facts the manifest states at `sqlText.grammar`, the facts Studio's grammar
 * for the engine was compiled from while Studio held them (`resolveSqlGrammar("db2")`, src/lib/sql/grammar.ts at
 * 367669a4c). The session's row bound and the agent's derived table read a statement's end under it.
 */
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };

export const DB2_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);
