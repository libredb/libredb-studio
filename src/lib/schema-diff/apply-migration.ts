"use client";

import { declaredFieldNames, type ClientCatalog, type ClientEngine } from "@/lib/catalog/client-catalog";
import { connectionResolutionKey } from "@/hooks/use-connection-payload";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import type { ProviderCapabilities } from "@/lib/db/types";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import { findEmbeddedTransactionControl, validateAndUnwrapMigrationWith } from "@/lib/schema-diff/migration-sql";
import type { MigrationSafetySummary } from "@/lib/schema-diff/migration-safety";
import type { MigrationExecutionResult, UnresolvedMigrationLock } from "@/lib/schema-diff/migration-execution-types";
import type { DatabaseConnection } from "@/lib/types";

export interface MigrationConfirmationContext {
  readonly connectionName: string;
  readonly database?: string;
  readonly schema?: string;
  readonly summary: MigrationSafetySummary | null;
  readonly summaryUnavailable?: boolean;
  readonly transactionalDdl: boolean;
  readonly strategyDescription: string;
  readonly partialApplicationRisk: string;
}

export interface SchemaMigrationApplyRequest {
  readonly sql: string;
  readonly typedConfirmation?: string;
  readonly catalog?: string;
}

/** Error raised when a migration execution request fails before or during execution. */
export class MigrationApplyError extends Error {
  readonly uncertain: boolean;

  constructor(message: string, uncertain = false) {
    super(message);
    this.name = "MigrationApplyError";
    this.uncertain = uncertain;
  }
}

/**
 * Stable lock key identifying the connection target and optional server catalog session. Never varies with
 * migration SQL text, comparison snapshot IDs, cosmetic connection labels, or session-container scopes.
 */
export function migrationSessionKey(conn: DatabaseConnection, catalog: ClientCatalog, serverCatalog?: string): string {
  const target =
    conn.managed && conn.seedId
      ? `seed:${conn.seedId}`
      : connectionResolutionKey(conn, declaredFieldNames(catalog, conn.type));
  return `${target}::${serverCatalog ?? ""}`;
}

/** True when a migration outcome left unknown execution or open/unverified transaction state requiring lock recovery. */
function isUncertainMigrationResult(result: MigrationExecutionResult): boolean {
  return (
    result.status === "interrupted" ||
    result.status === "rollback_failed" ||
    result.rollback.outcome === "failed" ||
    result.rollback.outcome === "unknown" ||
    result.unconfirmedStatements.length > 0 ||
    result.unansweredStatements.length > 0
  );
}

/** Computes the durable session lock record for a settled migration result, or `null` when resolved cleanly. */
export function unresolvedLockFromResult(
  sessionKey: string,
  result: MigrationExecutionResult,
  supportsTransactions?: boolean,
): UnresolvedMigrationLock | null {
  if (!isUncertainMigrationResult(result)) return null;
  const openTx = result.status === "rollback_failed" || result.rollback.outcome === "failed";
  return {
    sessionKey,
    inFlight: false,
    status: result.status === "rollback_failed" ? "rollback_failed" : "interrupted",
    transactionState: openTx ? "in-transaction" : "unknown",
    supportsTransactions,
    correlationId: result.correlationId,
    message: result.message,
    recoveryError: null,
  };
}

/** Computes the durable session lock record when a migration request threw an error, or `null` when non-uncertain. */
export function unresolvedLockFromError(
  sessionKey: string,
  error: unknown,
  supportsTransactions?: boolean,
): UnresolvedMigrationLock | null {
  if (!(error instanceof MigrationApplyError) || !error.uncertain) return null;
  return {
    sessionKey,
    inFlight: false,
    status: "interrupted",
    transactionState: "unknown",
    supportsTransactions,
    message: error.message,
    recoveryError: null,
  };
}

/**
 * Builds the confirmation disclosure for Schema Diff's Apply Migration modal from client-visible engine facts and
 * session capabilities without branching on engine IDs.
 */
export function migrationConfirmationContext(params: {
  readonly connection: DatabaseConnection;
  readonly engine: ClientEngine | undefined;
  readonly capabilities: ProviderCapabilities | undefined;
  readonly sql: string;
  readonly summary: MigrationSafetySummary | null;
  readonly summaryUnavailable: boolean;
  readonly database?: string;
  readonly schema?: string;
}): MigrationConfirmationContext {
  const { connection, engine, capabilities, sql, summary, summaryUnavailable, database, schema } = params;
  const ddlEntry = engine?.client.migrationDdl ?? null;
  const wrapper = ddlEntry !== null && ddlEntry.tableDdl === "written" ? ddlEntry.transactionWrapper : null;
  const hasWrapper = wrapper !== null;
  const grammarSpec = sqlTextOf(engine);
  const parsed = validateAndUnwrapMigrationWith(sql, grammarSpec !== null, grammarSpec?.grammar ?? null, wrapper);
  const txControlIssue =
    parsed.ok && grammarSpec !== null
      ? findEmbeddedTransactionControl(parsed.migration.innerSql, grammarSpec.grammar)
      : undefined;
  const implicitRefusal =
    grammarSpec === null
      ? "grammar-unavailable"
      : !parsed.ok
        ? "validation-failed"
        : sandboxRefusal(
            parsed.migration.innerSql,
            grammarSpec.grammar,
            capabilities?.implicitCommitStatements,
            capabilities?.implicitCommitExceptions,
          );

  const transactionalDdl =
    hasWrapper &&
    parsed.ok &&
    capabilities !== undefined &&
    capabilities.supportsTransactions === true &&
    txControlIssue === undefined &&
    implicitRefusal === undefined;

  let strategyDescription: string;
  let partialApplicationRisk: string;

  if (transactionalDdl) {
    strategyDescription = "Server-managed transaction (BEGIN -> DDL statements -> COMMIT).";
    partialApplicationRisk =
      "Statements execute inside one transaction and roll back on failure when the session stays healthy. If the connection drops or rollback fails, inspect database state before retrying.";
  } else if (!hasWrapper) {
    strategyDescription = "Sequential statement execution (no engine transactional DDL wrapper).";
    partialApplicationRisk =
      "Statements commit as they run. If a later statement fails, earlier statements will remain applied in the database.";
  } else if (capabilities === undefined) {
    strategyDescription = "Server-verified migration execution (strategy verified against live database session).";
    partialApplicationRisk =
      "If the database commits DDL implicitly or the session does not support transactional DDL, earlier statements may remain applied when a later statement fails.";
  } else if (!capabilities.supportsTransactions) {
    strategyDescription = "Sequential statement execution (session does not offer server transactions).";
    partialApplicationRisk =
      "Statements commit individually. If a later statement fails, earlier statements remain applied.";
  } else if (!parsed.ok || txControlIssue !== undefined) {
    strategyDescription =
      "Sequential execution or validation refusal (transaction wrapper/control check did not confirm safety).";
    partialApplicationRisk = !parsed.ok ? parsed.error : (txControlIssue as string);
  } else {
    strategyDescription = "Sequential execution (migration includes statements that commit DDL implicitly).";
    partialApplicationRisk =
      "This database commits DDL implicitly. A failure partway through will leave earlier statements applied.";
  }

  return {
    connectionName: connection.name || connection.database || "Current connection",
    ...(database ? { database } : {}),
    ...(schema ? { schema } : {}),
    summary,
    summaryUnavailable,
    transactionalDdl,
    strategyDescription,
    partialApplicationRisk,
  };
}
