/**
 * DuckDB's SQL grammar, compiled once from the facts the manifest states at `sqlText.grammar`, the facts Studio's grammar
 * for the engine was compiled from while Studio held them (`resolveSqlGrammar("duckdb")`, src/lib/sql/grammar.ts at
 * 1689df5c3). The Unicode-space refusal and the read-only statement guard read a statement under it, so the statement
 * they check is the one DuckDB parses.
 */
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };

export const DUCKDB_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);
