/**
 * What a query the model wrote into its answer does, as far as Studio's own readers can tell (#3889): the guard every
 * agent statement passes says what is a read, and the reader behind the editor's confirmation, under the engine's own
 * grammar, says what is a change. Nothing is executed. Server-only: the guard loads a schema library no page may load.
 */
import { inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { readingOfRecord, statementAsks, unreadableRun } from "@/lib/sql/dangerous-query";
import { readOperativeKeyword } from "@/lib/sql/operative-keyword";
import { splitStatements } from "@/lib/sql/statement-splitter";
import type { AgentSuggestedQuery } from "./types";

/** The writes the confirmation does not ask about, because they take nothing away. */
const ADDING_KEYWORDS: ReadonlySet<string> = new Set(["INSERT", "CREATE", "REPLACE"]);

/** `unknown` wherever neither reader recognises the text, so a query is called a read only by the agent's own guard. */
export function suggestedQueryEffect(sql: string, engine: EngineRecord): AgentSuggestedQuery["effect"] {
  const reading = readingOfRecord(engine);
  const { grammar, grants } = reading;
  if (grammar === null || !grants.reviewedGrammar || !grants.readsSqlText || unreadableRun(sql, reading)) {
    return "unknown";
  }
  const changes = splitStatements(sql, grammar).some(
    (statement) =>
      ADDING_KEYWORDS.has(readOperativeKeyword(statement.sql, grammar)?.keyword ?? "") ||
      statementAsks(statement.sql, reading),
  );
  if (changes) return "change";
  return inspectAgentStatement(sql) === null ? "read" : "unknown";
}
