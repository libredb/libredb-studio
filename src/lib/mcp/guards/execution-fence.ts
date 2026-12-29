import { inspectAgentStatement, type AgentStatementViolation } from "@/lib/db/operations/statement-guard";

/**
 * Validates that an SQL statement is strictly safe for read-only execution via MCP.
 * Reuses LibreDB Studio's native execution fence (`inspectAgentStatement`), blocking DDL, DML,
 * multi-statements, manual transactions, and side-effect keywords.
 * Returns null if safe, or the violation code if rejected.
 */
export function checkReadOnlyStatement(sql: string): AgentStatementViolation | null {
  return inspectAgentStatement(sql, { allowPlanExecution: false });
}
