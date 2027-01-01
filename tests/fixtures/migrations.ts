/** A confirmed migration and the server's answer to it, for the tests of Schema Diff's Apply Migration (#3595). */
import type { MigrationPlan } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";

export function migrationPlan(overrides: Partial<MigrationPlan> = {}): MigrationPlan {
  return {
    sql: "BEGIN;\nCREATE TABLE a (id int);\nDROP TABLE b;\nCOMMIT;",
    units: ["CREATE TABLE a (id int)", "DROP TABLE b"],
    unit: "statement",
    statementCount: 2,
    places: [
      { label: "Database", names: ["appdb"] },
      { label: "Schema", names: ["public"] },
    ],
    transactional: true,
    wrapperNotSent: false,
    ...overrides,
  };
}

export function migrationResult(overrides: Partial<MigrationExecutionResult> = {}): MigrationExecutionResult {
  return {
    status: "applied",
    strategy: "transactional",
    unit: "statement",
    statementCount: 2,
    statementDurationsMs: [1, 2],
    appliedStatements: [0, 1],
    rolledBackStatements: [],
    unconfirmedStatements: [],
    unansweredStatements: [],
    notExecutedStatements: [],
    rollback: { attempted: false, outcome: "not-needed" },
    schemaRefreshRecommended: true,
    correlationId: "corr-1",
    durationMs: 3,
    message: "Migration applied successfully.",
    ...overrides,
  };
}
