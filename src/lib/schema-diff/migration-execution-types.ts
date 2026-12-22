/**
 * Pure execution result types shared between the server migration route (`POST /api/db/schema-migration`) and
 * Schema Diff UI components. Kept separate from server modules so published client bundles and type declarations
 * carry no edge into server-only governance or query-event modules.
 */

/** Overall outcome status reported by `POST /api/db/schema-migration`. */
export type MigrationExecutionStatus =
  "applied" | "rolled_back" | "rollback_failed" | "partial_failure" | "failed" | "interrupted";

/** Rollback verification disposition recorded for transactional migrations. */
export type MigrationRollbackOutcome = "not-needed" | "confirmed" | "failed" | "unknown";

export interface MigrationRollbackReport {
  readonly attempted: boolean;
  readonly outcome: MigrationRollbackOutcome;
  readonly error?: string;
}

export interface MigrationFailedStatement {
  readonly index: number;
  readonly sql: string;
  readonly error: string;
}

export interface MigrationUnansweredStatement {
  readonly index: number;
  readonly sql: string;
  readonly error: string;
}

export interface MigrationExecutionResult {
  readonly status: MigrationExecutionStatus;
  readonly strategy: "transactional" | "sequential";
  readonly strategyReason?: string;
  readonly statementCount: number;
  readonly appliedStatements: readonly number[];
  readonly rolledBackStatements: readonly number[];
  readonly unconfirmedStatements: readonly number[];
  readonly failedStatement?: MigrationFailedStatement;
  readonly unansweredStatements: readonly MigrationUnansweredStatement[];
  readonly notExecutedStatements: readonly number[];
  readonly rollback: MigrationRollbackReport;
  readonly schemaRefreshRecommended: boolean;
  readonly correlationId: string;
  readonly durationMs: number;
  readonly message: string;
  readonly error?: string;
  readonly auditWarning?: string;
}

export type UnresolvedTransactionState = "unknown" | "in-transaction" | "not-in-transaction";

export interface UnresolvedMigrationLock {
  readonly sessionKey: string;
  readonly inFlight: boolean;
  readonly status: "running" | "interrupted" | "rollback_failed" | "unverified";
  readonly transactionState: UnresolvedTransactionState;
  readonly supportsTransactions?: boolean;
  readonly correlationId?: string;
  readonly message: string;
  readonly recoveryError?: string | null;
}
