/**
 * Guarded schema migration validation, permission enforcement, strategy selection, and server-side execution helpers.
 *
 * Pure SQL validation and strategy selection live here free of Next.js so they are unit-tested independently before the
 * route handler invokes them. Never infers transactional DDL support from generic transaction support alone and never
 * branches on engine IDs; every check reads declared provider capabilities and Studio grants on `EngineRecord`.
 */
import { randomUUID } from "node:crypto";
import { CLEANUP_DEADLINE_MS } from "@libredb/provider-sdk/calls";
import type { ExecutionUnit } from "@libredb/provider-sdk/sql";
import type { ApiErrorCode } from "@/lib/api/error-codes";
import { findEmbeddedTransactionControl, validateAndUnwrapMigrationWith } from "@/lib/schema-diff/migration-sql";
import { openEditorScript, openTransactionScript } from "@/lib/api/editor-script";
import {
  beginInTransaction,
  type EndOutcome,
  endTransaction,
  type TransactionCaller,
} from "@/lib/api/editor-transaction";
import type { PackageAnswers } from "@/lib/api/package-errors";
import type { ConsoleTarget } from "@/lib/api/session-target";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { PermissionDeniedError } from "@/lib/db/errors";
import { type ProviderTextScrub, withholdProviderError } from "@/lib/db/operations/provider-text";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import type { GovernedConnection } from "@/lib/governance/visible";
import type { AuditReason } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { queryEventStart } from "@/lib/query-events/build";
import { type QueryEventRequest, recordExecutedUnit } from "@/lib/query-events/route-events";
import type {
  MigrationExecutionResult,
  MigrationExecutionStatus,
  MigrationFailedStatement,
  MigrationRollbackReport,
  MigrationUnansweredStatement,
} from "@/lib/schema-diff/migration-execution-types";

export type { MigrationExecutionResult, MigrationExecutionStatus } from "@/lib/schema-diff/migration-execution-types";

/** Maximum HTTP JSON body accepted by `POST /api/db/schema-migration` (8 MiB, matching object edit routes). */
export const MIGRATION_BODY_BYTE_LIMIT = 8 * 1024 * 1024;

/** Maximum migration SQL character length accepted before parsing/confirmation (1,000,000 chars). */
export const MIGRATION_SQL_CHAR_LIMIT = 1_000_000;

const SCRIPT_PAGE_OPTIONS: QueryPrepareOptions = { limit: 1000, offset: 0 };

/** Raised when migration SQL or wrapper structure fails server validation before any DB work occurs. */
export class MigrationValidationError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly code?: ApiErrorCode,
  ) {
    super(message);
    this.name = "MigrationValidationError";
  }
}

/** Validated and cleanly unwrapped migration ready for confirmation gating and ordered execution. */
export interface ParsedMigration {
  readonly wrapped: boolean;
  readonly innerSql: string;
  readonly units: readonly ExecutionUnit[];
}

/** Migration transaction strategy chosen strictly from declared capabilities and runtime session state. */
export type MigrationStrategyDecision =
  | { readonly strategy: "transactional"; readonly reason?: undefined }
  | { readonly strategy: "sequential"; readonly reason: string };

export interface SchemaMigrationEventSink {
  readonly request: QueryEventRequest;
  readonly connection: EngineConnection;
  readonly correlationId: string;
}

export interface ExecuteSchemaMigrationParams {
  readonly target: ConsoleTarget;
  readonly parsed: ParsedMigration;
  readonly strategy: MigrationStrategyDecision;
  readonly caller: TransactionCaller;
  readonly answers: PackageAnswers;
  readonly scrub: ProviderTextScrub;
  readonly correlationId?: string;
  readonly events?: SchemaMigrationEventSink;
}

export type SchemaMigrationAuditReading =
  | { readonly result: "success"; readonly reason?: undefined }
  | { readonly result: "failure"; readonly reason: AuditReason };

const SCHEMA_MIGRATION_AUDIT: Readonly<Record<MigrationExecutionStatus, SchemaMigrationAuditReading>> = {
  applied: { result: "success" },
  rolled_back: { result: "failure", reason: "schema_migration_rolled_back" },
  rollback_failed: { result: "failure", reason: "schema_migration_rollback_failed" },
  partial_failure: { result: "failure", reason: "schema_migration_partial_failure" },
  failed: { result: "failure", reason: "schema_migration_failed" },
  interrupted: { result: "failure", reason: "schema_migration_outcome_unknown" },
};

/** Maps every migration execution outcome to its closed AuditEvent result and closed AuditReason. */
export function schemaMigrationAuditReadingFor(status: MigrationExecutionStatus): SchemaMigrationAuditReading {
  return SCHEMA_MIGRATION_AUDIT[status];
}

/**
 * Validates SQL syntax safety, rejects ambiguous or mismatched transaction wrappers and embedded transaction
 * control (including semicolon-free batch statements), and extracts the ordered executable DDL units. Fails closed on
 * any ambiguity.
 */
export function validateAndUnwrapMigration(sql: string, engine: EngineRecord): ParsedMigration {
  const migrationEntry = engine.client.migrationDdl;
  const wrapper =
    migrationEntry !== null && migrationEntry.tableDdl === "written" ? migrationEntry.transactionWrapper : null;
  const parsed = validateAndUnwrapMigrationWith(sql, engine.grants.readsSqlText, engine.statementGrammar, wrapper);
  if (!parsed.ok) {
    throw new MigrationValidationError(parsed.error, 400);
  }
  return parsed.migration;
}

/** Enforces connection write reach, read-only flags, and governance write grants before confirmation or DB work. */
export function assertMigrationWritable(connection: EngineConnection, engine: EngineRecord): void {
  if (engine.grants.writeReach === "none") {
    throw new PermissionDeniedError(`Connections of type "${engine.displayName}" do not allow write operations.`);
  }
  if (connection.readOnly === true) {
    throw new PermissionDeniedError("This connection is in read-only mode and cannot apply migrations.");
  }
  if ((connection as Partial<GovernedConnection>).grantLevel === "read") {
    throw new PermissionDeniedError(
      "Your access grant on this connection is read-only and does not permit applying migrations.",
    );
  }
}

/** Validates SQL size bounds against both the global migration cap and any engine statement byte ceiling. */
export function assertMigrationWithinBounds(sql: string, engine: EngineRecord): void {
  if (sql.length > MIGRATION_SQL_CHAR_LIMIT) {
    throw new MigrationValidationError(
      `Migration SQL is ${sql.length} characters, exceeding the ${MIGRATION_SQL_CHAR_LIMIT}-character limit.`,
      413,
    );
  }
  const engineLimit = rowTextByteLimit(engine.statementLanguageRow);
  if (engineLimit !== undefined) {
    const refusal = consoleTextOverLimit(sql, engineLimit);
    if (refusal !== undefined) throw new MigrationValidationError(refusal, 413);
  }
}

/**
 * Selects `"transactional"` only when every server-verified guarantee holds:
 * 1. Studio reads SQL text under an explicit grammar.
 * 2. Provider declares writable table DDL AND an explicit non-null `transactionWrapper`.
 * 3. Provider session contract declares `console.transaction === "offered"` (and runtime session did not withdraw it).
 * 4. `sandboxRefusal` reports no implicit-commit or unsafe transaction-ending statements in `innerSql`.
 */
export function determineMigrationStrategy(
  engine: EngineRecord,
  innerSql: string,
  sessionOffersTransaction = true,
): MigrationStrategyDecision {
  if (!engine.grants.readsSqlText || engine.statementGrammar === null) {
    return { strategy: "sequential", reason: "Engine SQL grammar is not available for transactional analysis." };
  }
  const migrationEntry = engine.client.migrationDdl;
  if (migrationEntry === null || migrationEntry.tableDdl !== "written" || migrationEntry.transactionWrapper === null) {
    return { strategy: "sequential", reason: "Database engine does not declare transactional DDL support." };
  }
  if (servedPackage(engine).session.calls.console.transaction !== "offered") {
    return { strategy: "sequential", reason: "Provider does not declare server-managed transaction support." };
  }
  if (!sessionOffersTransaction) {
    return { strategy: "sequential", reason: "Connected session does not offer transaction control." };
  }
  const txControlIssue = findEmbeddedTransactionControl(innerSql, engine.statementGrammar);
  if (txControlIssue !== undefined) {
    return { strategy: "sequential", reason: txControlIssue };
  }
  const refusal = sandboxRefusal(
    innerSql,
    engine.statementGrammar,
    engine.implicitCommit?.statements,
    engine.implicitCommit?.exceptions,
  );
  if (refusal !== undefined) {
    return {
      strategy: "sequential",
      reason: "Migration contains DDL statements that commit implicitly on this engine.",
    };
  }
  return { strategy: "transactional" };
}

function indexRange(start: number, end: number): number[] {
  const indexes: number[] = [];
  for (let i = start; i < end; i += 1) indexes.push(i);
  return indexes;
}

function withholdMessage(scrub: ProviderTextScrub, error: unknown): string {
  const withheld = withholdProviderError(scrub, error);
  return withheld instanceof Error ? withheld.message : String(withheld);
}

function scrubError(
  scrub: ProviderTextScrub,
  answers: PackageAnswers,
  action: "execute" | "transaction",
  error: unknown,
): { readonly answered: unknown; readonly message: string } {
  const answered = answers.answer(action, error);
  return { answered, message: withholdMessage(scrub, answered) };
}

function recordMigrationUnitEvent(
  events: SchemaMigrationEventSink | undefined,
  started: ReturnType<typeof queryEventStart>,
  unit: ExecutionUnit,
  index: number,
  correlationId: string,
  ended: { readonly rowCount: number } | { readonly error: unknown },
): void {
  if (events === undefined) return;
  recordExecutedUnit(events.request, {
    connection: events.connection,
    statement: unit.sql,
    started,
    unitIndex: index,
    correlationId,
    ended,
  });
}

function cleanupCaller(route: string): TransactionCaller {
  return { signal: AbortSignal.timeout(CLEANUP_DEADLINE_MS), route };
}

function isDefiniteStatementFailure(error: unknown): boolean {
  if (errorOutcome(error) === "not-sent") return true;
  const kind = errorKind(error);
  return kind === "query" || kind === "permission" || kind === "authentication";
}

function buildResult(
  correlationId: string,
  startedAt: number,
  strategy: MigrationStrategyDecision,
  statementCount: number,
  fields: Pick<MigrationExecutionResult, "status" | "message"> & Partial<MigrationExecutionResult>,
): MigrationExecutionResult {
  return {
    appliedStatements: [],
    rolledBackStatements: [],
    unconfirmedStatements: [],
    unansweredStatements: [],
    notExecutedStatements: [],
    rollback: { attempted: false, outcome: "not-needed" },
    schemaRefreshRecommended: false,
    ...fields,
    ...(strategy.reason === undefined ? {} : { strategyReason: strategy.reason }),
    strategy: strategy.strategy,
    statementCount,
    correlationId,
    durationMs: Date.now() - startedAt,
  };
}

function rollbackReportOf(
  outcome: EndOutcome,
  answers: PackageAnswers,
  scrub: ProviderTextScrub,
): { readonly report: MigrationRollbackReport; readonly status: MigrationExecutionStatus } {
  if (outcome.kind === "answered" && outcome.sessionState === "not-in-transaction") {
    return { report: { attempted: true, outcome: "confirmed" }, status: "rolled_back" };
  }
  if (outcome.kind === "unanswered" || ("sessionState" in outcome && outcome.sessionState === "unknown")) {
    const error =
      outcome.kind === "answered"
        ? "Transaction rollback completed without confirmed non-transaction state."
        : scrubError(scrub, answers, "transaction", outcome.error).message;
    return { report: { attempted: true, outcome: "unknown", error }, status: "interrupted" };
  }
  const error =
    outcome.kind === "answered"
      ? "Database session remained inside an open transaction after rollback."
      : scrubError(scrub, answers, "transaction", outcome.error).message;
  return { report: { attempted: true, outcome: "failed", error }, status: "rollback_failed" };
}

async function rollbackTransactionalMigration(params: {
  readonly target: ConsoleTarget;
  readonly route: string;
  readonly answers: PackageAnswers;
  readonly scrub: ProviderTextScrub;
  readonly strategy: MigrationStrategyDecision;
  readonly units: readonly ExecutionUnit[];
  readonly executedInTx: readonly number[];
  readonly failedStatement?: MigrationFailedStatement;
  readonly unknownStatement?: MigrationUnansweredStatement;
  readonly notExecutedStatements: readonly number[];
  readonly failureMessage: string;
  readonly correlationId: string;
  readonly startedAt: number;
}): Promise<MigrationExecutionResult> {
  const rbOutcome = await endTransaction(params.target, "rollback", cleanupCaller(params.route));
  const { report, status } = rollbackReportOf(rbOutcome, params.answers, params.scrub);
  const rolledBack = status === "rolled_back";
  const failedUnit = params.failedStatement ?? params.unknownStatement;
  const failedAt = failedUnit !== undefined ? ` at statement ${failedUnit.index + 1}` : "";
  const message = rolledBack
    ? `Migration failed${failedAt}. All changes were rolled back.`
    : status === "interrupted"
      ? `Migration failed${failedAt} and the rollback outcome could not be verified. Check database state before retrying.`
      : `Migration failed${failedAt} and rollback failed (${report.error ?? "unknown rollback error"}). Check database state before retrying.`;
  return buildResult(params.correlationId, params.startedAt, params.strategy, params.units.length, {
    status,
    rolledBackStatements: rolledBack ? params.executedInTx : [],
    unconfirmedStatements: rolledBack ? [] : params.executedInTx,
    ...(params.failedStatement === undefined ? {} : { failedStatement: params.failedStatement }),
    ...(params.unknownStatement === undefined || rolledBack ? {} : { unansweredStatements: [params.unknownStatement] }),
    notExecutedStatements: params.notExecutedStatements,
    rollback: report,
    schemaRefreshRecommended: !rolledBack,
    message,
    error: params.failureMessage,
  });
}

async function commitTransactionalMigration(
  params: ExecuteSchemaMigrationParams,
  appliedInTx: readonly number[],
  correlationId: string,
  startedAt: number,
): Promise<MigrationExecutionResult> {
  const { target, parsed, strategy, caller, answers, scrub } = params;
  const allIndexes = indexRange(0, parsed.units.length);
  const commit = await endTransaction(target, "commit", caller);

  if (commit.kind === "answered" && commit.sessionState === "not-in-transaction") {
    return buildResult(correlationId, startedAt, strategy, parsed.units.length, {
      status: "applied",
      appliedStatements: allIndexes,
      schemaRefreshRecommended: true,
      message: "Migration applied successfully.",
    });
  }

  if (commit.kind === "unanswered" || ("sessionState" in commit && commit.sessionState === "unknown")) {
    const error =
      commit.kind === "answered"
        ? "COMMIT completed without confirming whether the transaction committed."
        : scrubError(scrub, answers, "transaction", commit.error).message;
    return buildResult(correlationId, startedAt, strategy, parsed.units.length, {
      status: "interrupted",
      unconfirmedStatements: appliedInTx,
      schemaRefreshRecommended: true,
      message:
        "The COMMIT outcome could not be verified. Inspect the database state before attempting another migration.",
      error,
    });
  }

  if (commit.kind === "failed" && commit.sessionState === "not-in-transaction") {
    const error = scrubError(scrub, answers, "transaction", commit.error).message;
    return buildResult(correlationId, startedAt, strategy, parsed.units.length, {
      status: "failed",
      unconfirmedStatements: appliedInTx,
      rollback: { attempted: false, outcome: "unknown" as const, error },
      schemaRefreshRecommended: true,
      message: `Migration COMMIT failed: ${error}. Previously executed statements could not be confirmed committed or rolled back; inspect the database state.`,
      error,
    });
  }

  const commitErr =
    commit.kind === "answered"
      ? "COMMIT did not close the transaction."
      : scrubError(scrub, answers, "transaction", commit.error).message;
  return rollbackTransactionalMigration({
    target,
    route: caller.route,
    answers,
    scrub,
    strategy,
    units: parsed.units,
    executedInTx: appliedInTx,
    notExecutedStatements: [],
    failureMessage: commitErr,
    correlationId,
    startedAt,
  });
}

async function executeTransactional(
  params: ExecuteSchemaMigrationParams,
  correlationId: string,
  startedAt: number,
): Promise<MigrationExecutionResult> {
  const { target, parsed, strategy, caller, answers, scrub } = params;
  const units = parsed.units;
  const allIndexes = indexRange(0, units.length);

  if (caller.signal.aborted) {
    return buildResult(correlationId, startedAt, strategy, units.length, {
      status: "failed",
      notExecutedStatements: allIndexes,
      message: "Migration was cancelled before beginning a transaction.",
      error: "Migration cancelled before BEGIN.",
    });
  }

  const begin = await beginInTransaction(target, true, caller);

  if (begin.kind !== "answered" || begin.sessionState !== "in-transaction" || begin.stateReported !== true) {
    if (begin.kind === "unanswered") {
      const error = scrubError(scrub, answers, "transaction", begin.error).message;
      return buildResult(correlationId, startedAt, strategy, units.length, {
        status: "interrupted",
        notExecutedStatements: allIndexes,
        rollback: { attempted: false, outcome: "unknown" },
        message: "The transaction BEGIN outcome could not be verified. Check the database state before retrying.",
        error,
      });
    }
    const error =
      begin.kind === "answered"
        ? "Database session could not confirm an active transaction after BEGIN."
        : scrubError(scrub, answers, "transaction", begin.error).message;
    if (begin.kind === "answered" && begin.sessionState === "in-transaction") {
      await endTransaction(target, "rollback", cleanupCaller(caller.route)).catch(() => {});
    }
    return buildResult(correlationId, startedAt, strategy, units.length, {
      status: "failed",
      notExecutedStatements: allIndexes,
      message: `Migration could not start a verified transaction: ${error}`,
      error,
    });
  }

  const script = openTransactionScript(target, {
    units,
    options: SCRIPT_PAGE_OPTIONS,
    signal: caller.signal,
    route: caller.route,
  });

  const appliedInTx: number[] = [];

  for (let i = 0; i < units.length; i += 1) {
    if (caller.signal.aborted) {
      return rollbackTransactionalMigration({
        target,
        route: caller.route,
        answers,
        scrub,
        strategy,
        units,
        executedInTx: appliedInTx,
        notExecutedStatements: indexRange(i, units.length),
        failureMessage: `Migration was cancelled before statement ${i + 1}.`,
        correlationId,
        startedAt,
      });
    }

    const eventStart = queryEventStart();
    let unitRan = false;
    try {
      const outcome = await script.runUnit(i, () => true);
      if (outcome.kind === "answered") {
        appliedInTx.push(i);
        unitRan = true;
        recordMigrationUnitEvent(params.events, eventStart, units[i], i, correlationId, { rowCount: 0 });
        continue;
      }

      if (outcome.kind === "unanswered") {
        const { answered, message } = scrubError(scrub, answers, "execute", outcome.error);
        recordMigrationUnitEvent(params.events, eventStart, units[i], i, correlationId, { error: answered });
        return buildResult(correlationId, startedAt, strategy, units.length, {
          status: "interrupted",
          unconfirmedStatements: appliedInTx,
          unansweredStatements: [{ index: i, sql: units[i].sql, error: message }],
          notExecutedStatements: indexRange(i + 1, units.length),
          rollback: { attempted: false, outcome: "unknown" },
          schemaRefreshRecommended: true,
          message:
            "The database execution outcome could not be verified. Check the database state before attempting another migration.",
          error: message,
        });
      }

      const { answered, message } = scrubError(scrub, answers, "execute", outcome.error);
      recordMigrationUnitEvent(params.events, eventStart, units[i], i, correlationId, { error: answered });
      return rollbackTransactionalMigration({
        target,
        route: caller.route,
        answers,
        scrub,
        strategy,
        units,
        executedInTx: appliedInTx,
        failedStatement: { index: i, sql: units[i].sql, error: message },
        notExecutedStatements: indexRange(i + 1, units.length),
        failureMessage: message,
        correlationId,
        startedAt,
      });
    } catch (unexpected) {
      const { message } = scrubError(scrub, answers, "execute", unexpected);
      return rollbackTransactionalMigration({
        target,
        route: caller.route,
        answers,
        scrub,
        strategy,
        units,
        executedInTx: appliedInTx,
        ...(unitRan ? {} : { unknownStatement: { index: i, sql: units[i].sql, error: message } }),
        notExecutedStatements: indexRange(i + 1, units.length),
        failureMessage: message,
        correlationId,
        startedAt,
      });
    }
  }

  return commitTransactionalMigration(params, appliedInTx, correlationId, startedAt);
}

function finalizeSequentialWithCleanupError(
  result: MigrationExecutionResult,
  startedAt: number,
  cleanupMsg: string,
  openTransactionRollback: MigrationRollbackReport,
): MigrationExecutionResult {
  const message =
    result.status === "applied"
      ? `Statements executed (${result.appliedStatements.length}/${result.statementCount}), but ${cleanupMsg} Inspect database state before retrying.`
      : `${result.message} ${cleanupMsg}`;
  return {
    ...result,
    status: "interrupted",
    rollback: result.rollback.attempted ? result.rollback : openTransactionRollback,
    schemaRefreshRecommended: true,
    message,
    error: result.error ? `${result.error}; ${cleanupMsg}` : cleanupMsg,
    durationMs: Date.now() - startedAt,
  };
}

async function executeSequential(
  params: ExecuteSchemaMigrationParams,
  correlationId: string,
  startedAt: number,
): Promise<MigrationExecutionResult> {
  const { target, parsed, strategy, caller, answers, scrub } = params;
  const units = parsed.units;
  const script = openEditorScript(target, {
    units,
    options: SCRIPT_PAGE_OPTIONS,
    signal: caller.signal,
    route: caller.route,
    scrub,
  });

  const applied: number[] = [];
  let result: MigrationExecutionResult | undefined;

  for (let i = 0; i < units.length; i += 1) {
    if (caller.signal.aborted) {
      const msg = `Migration was cancelled before statement ${i + 1} was executed.`;
      result = buildResult(correlationId, startedAt, strategy, units.length, {
        status: applied.length > 0 ? "partial_failure" : "failed",
        appliedStatements: applied,
        notExecutedStatements: indexRange(i, units.length),
        schemaRefreshRecommended: applied.length > 0,
        message:
          applied.length > 0 ? `Migration stopped at statement ${i + 1}. Earlier statements remain applied.` : msg,
        error: msg,
      });
      break;
    }

    const eventStart = queryEventStart();
    let unitRan = false;
    try {
      const outcome = await script.runUnit(i, () => true);
      if (outcome.kind === "answered") {
        applied.push(i);
        unitRan = true;
        recordMigrationUnitEvent(params.events, eventStart, units[i], i, correlationId, { rowCount: 0 });
        continue;
      }

      const { answered, message } = scrubError(scrub, answers, "execute", outcome.error);
      recordMigrationUnitEvent(params.events, eventStart, units[i], i, correlationId, { error: answered });
      if (!isDefiniteStatementFailure(answered)) {
        result = buildResult(correlationId, startedAt, strategy, units.length, {
          status: "interrupted",
          appliedStatements: applied,
          unansweredStatements: [{ index: i, sql: units[i].sql, error: message }],
          notExecutedStatements: indexRange(i + 1, units.length),
          rollback: { attempted: false, outcome: "unknown" },
          schemaRefreshRecommended: true,
          message:
            "The database execution outcome could not be verified. Check the database state before attempting another migration.",
          error: message,
        });
        break;
      }

      const partial = applied.length > 0;
      result = buildResult(correlationId, startedAt, strategy, units.length, {
        status: partial ? "partial_failure" : "failed",
        appliedStatements: applied,
        failedStatement: { index: i, sql: units[i].sql, error: message },
        notExecutedStatements: indexRange(i + 1, units.length),
        schemaRefreshRecommended: partial,
        message: partial
          ? `Migration failed at statement ${i + 1}. Earlier statements (${applied.length}) remain applied.`
          : `Migration failed at statement ${i + 1}.`,
        error: message,
      });
      break;
    } catch (unexpected) {
      const { message } = scrubError(scrub, answers, "execute", unexpected);
      result = buildResult(correlationId, startedAt, strategy, units.length, {
        status: "interrupted",
        appliedStatements: applied,
        ...(unitRan ? {} : { unansweredStatements: [{ index: i, sql: units[i].sql, error: message }] }),
        notExecutedStatements: indexRange(i + 1, units.length),
        rollback: { attempted: false, outcome: "unknown", error: message },
        schemaRefreshRecommended: true,
        message:
          "The database execution outcome could not be verified. Check the database state before attempting another migration.",
        error: message,
      });
      break;
    }
  }

  result ??= buildResult(correlationId, startedAt, strategy, units.length, {
    status: "applied",
    appliedStatements: applied,
    schemaRefreshRecommended: true,
    message: "Migration applied successfully.",
  });

  try {
    const ended = await script.end();
    if (ended.offered) {
      const openTx = ended.openTransaction as string;
      if (openTx === "still-open") {
        return finalizeSequentialWithCleanupError(
          result,
          startedAt,
          "scope cleanup reported an open transaction still active.",
          { attempted: false, outcome: "unknown", error: "Session remained in an open transaction." },
        );
      }
      if (openTx === "unknown") {
        return finalizeSequentialWithCleanupError(
          result,
          startedAt,
          "scope cleanup could not verify transaction state.",
          { attempted: false, outcome: "unknown", error: "Cleanup transaction state is unknown." },
        );
      }
      if (openTx === "rolled-back") {
        return finalizeSequentialWithCleanupError(
          result,
          startedAt,
          "scope cleanup rolled back an open transaction left by sequential execution.",
          { attempted: true, outcome: "confirmed", error: "Unexpected open transaction rolled back at scope cleanup." },
        );
      }
    }
  } catch (cleanupErr) {
    const { message: cleanupMsg } = scrubError(scrub, answers, "execute", cleanupErr);
    return finalizeSequentialWithCleanupError(result, startedAt, `scope cleanup failed (${cleanupMsg}).`, {
      attempted: false,
      outcome: "unknown",
      error: cleanupMsg,
    });
  }

  return { ...result, durationMs: Date.now() - startedAt };
}

/** Executes a confirmed migration using either a verified server-managed transaction or sequential fallback. */
export async function executeSchemaMigration(params: ExecuteSchemaMigrationParams): Promise<MigrationExecutionResult> {
  const correlationId = params.correlationId ?? randomUUID();
  const startedAt = Date.now();
  if (params.strategy.strategy === "transactional") {
    return executeTransactional(params, correlationId, startedAt);
  }
  return executeSequential(params, correlationId, startedAt);
}
