/**
 * SQL Server's SQL grammar as the package's tests read it: the grammar facts of Studio's legacy declaration
 * (tests/fixtures/legacy-declaration.json, a copy of src/lib/db/engine-declarations/mssql.json at 99045ca7a), compiled
 * by the SDK's `grammarFromFacts`, which is how Studio resolved the engine's grammar before the move.
 */
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import legacy from "../fixtures/legacy-declaration.json" with { type: "json" };

export const MSSQL_TEST_GRAMMAR: SqlGrammar = grammarFromFacts(
  legacy.sqlText.grammar as Parameters<typeof grammarFromFacts>[0],
);
