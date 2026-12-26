/**
 * Guarded schema migration validation, permission enforcement, strategy selection, and server-side execution helpers.
 *
 * Pure SQL validation and strategy selection live here free of Next.js so they are unit-tested independently before the
 * route handler invokes them. Never infers transactional DDL support from generic transaction support alone and never
 * branches on engine IDs; every check reads declared provider capabilities and Studio grants on `EngineRecord`.
 *
 * THE RUN. `executeSchemaMigration` answers what happened to each statement, and the state the run left its session in
 * (`MigrationEnd`), which the route ends its hold on the connection by (`finishMigration` in
 * src/lib/api/transaction-ownership.ts). A migration never leaves its transaction open for somebody else to find: a
 * failure, a cancel and a host defect are followed by a ROLLBACK under a signal of Studio's own, since the request may
 * be the very thing that ended. While a call Studio stopped waiting for still runs nothing is sent after it, because the
 * session runs one call at a time: the result says so, and the ROLLBACK follows once that call has settled
 * (`rollBackOnceSettled`). `interrupted` and `rollback_failed` are the only results that leave a call running, a
 * transaction open or the session's state unknown; after every other one nothing is left to resolve.
 */
import type { SessionState } from "@libredb/provider-sdk/errors";
import type { ExecutionUnit } from "@libredb/provider-sdk/sql";
import type { ApiErrorCode } from "@/lib/api/error-codes";
import { type UnwrappedMigrationSql, validateAndUnwrapMigrationWith } from "@/lib/schema-diff/migration-sql";
import { type EditorScript, openEditorScript, openTransactionScript } from "@/lib/api/editor-script";
import {
  beginInTransaction,
  type BeginOutcome,
  endTransaction,
  readTransactionStateOrUnknown,
  type TransactionCaller,
} from "@/lib/api/editor-transaction";
import type { PackageAnswers } from "@/lib/api/package-errors";
import type { ConsoleTarget } from "@/lib/api/session-target";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { NO_TRANSACTION_OPENED, PermissionDeniedError } from "@/lib/db/errors";
import { type ProviderTextScrub, withholdProviderError } from "@/lib/db/operations/provider-text";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { DEFAULT_QUERY_TIMEOUT, type QueryPrepareOptions } from "@/lib/db/types";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import type { GovernedConnection } from "@/lib/governance/visible";
import type { AuditReason } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { queryEventStart } from "@/lib/query-events/build";
import { type QueryEventRequest, recordExecutedUnit } from "@/lib/query-events/route-events";
import type {
  DryRunUnit,
  MigrationExecutionResult,
  MigrationExecutionStatus,
  MigrationRollbackReport,
  MigrationStatementError,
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

/** Migration transaction strategy chosen strictly from declared capabilities and runtime session state. */
export type MigrationStrategyDecision =
  | { readonly strategy: "transactional"; readonly reason?: undefined }
  | { readonly strategy: "sequential"; readonly reason: string };

/** A confirmed migration, and what it runs with. */
export interface SchemaMigrationRun {
  readonly dryRun?: boolean;
  readonly target: ConsoleTarget;
  readonly parsed: UnwrappedMigrationSql;
  readonly strategy: MigrationStrategyDecision;
  readonly caller: TransactionCaller;
  readonly answers: PackageAnswers;
  readonly scrub: ProviderTextScrub;
  /** The id its result, its audit events and its query events are joined by. */
  readonly correlationId: string;
  /** The request and the connection the query event of each statement names. */
  readonly events: { readonly request: QueryEventRequest; readonly connection: EngineConnection };
  /** Whether somebody else has claimed the connection since, so a transaction open on it is not this migration's. */
  readonly claimedByAnother: () => boolean;
}

/** How a migration ended. */
export interface MigrationEnd {
  readonly result: MigrationExecutionResult;
  /**
   * The state it left its session in: a promise while a call Studio stopped waiting for still runs, resolved once that
   * call has settled and what it left open was rolled back. It never rejects.
   */
  readonly left: SessionState | Promise<SessionState>;
}

export type SchemaMigrationAuditReading =
  | { readonly result: "success"; readonly reason?: undefined }
  | { readonly result: "failure"; readonly reason: AuditReason };

const SCHEMA_MIGRATION_AUDIT: Readonly<Record<MigrationExecutionStatus, SchemaMigrationAuditReading>> = {
  dry_run_passed: { result: "success" },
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
 * The statements of `sql` as `engine` is sent them, without the transaction wrapper the generator wrote them in.
 *
 * @throws {MigrationValidationError} 400, for a text Studio cannot read or one that holds a transaction statement.
 */
export function validateAndUnwrapMigration(sql: string, engine: EngineRecord, dryRun = false): UnwrappedMigrationSql {
  const migrationEntry = engine.client.migrationDdl;
  const wrapper =
    migrationEntry !== null && migrationEntry.tableDdl === "written" ? migrationEntry.transactionWrapper : null;
  const parsed = validateAndUnwrapMigrationWith(
    sql,
    engine.grants.readsSqlText ? engine.statementGrammar : null,
    wrapper,
    dryRun,
  );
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

/** A dry run has no sequential fallback, even when an opened session withdraws transaction support. */
export function requireTransactionalDdl(strategy: MigrationStrategyDecision): void {
  if (strategy.strategy === "sequential") throw new MigrationValidationError(strategy.reason, 409);
}

/** A run on its way: when it started, which every result measures its duration from. */
type StartedRun = SchemaMigrationRun & {
  readonly startedAt: number;
  readonly expired?: () => boolean;
  readonly report?: DryRunUnit[];
};

/** The indexes of the statements from `start` on. */
function statementsFrom(run: StartedRun, start: number): number[] {
  return run.parsed.units.map((_, index) => index).slice(start);
}

/** Statement `index` as a message names it: "statement 3", or "batch 3" where the engine is sent whole batches. */
function unitName(run: StartedRun, index: number): string {
  return `${run.parsed.unit} ${index + 1}`;
}

/** A failure of the run answered once through the request's record, and its text with the credentials withheld. */
function failureOf(
  run: StartedRun,
  action: "execute" | "transaction",
  error: unknown,
): { readonly answered: unknown; readonly message: string } {
  const answered = run.answers.answer(action, error);
  const withheld = withholdProviderError(run.scrub, answered);
  return { answered, message: withheld instanceof Error ? withheld.message : String(withheld) };
}

/** Records the query event of statement `index`, which `ended` with an answer or an error. */
function recordStatement(
  run: StartedRun,
  index: number,
  started: ReturnType<typeof queryEventStart>,
  ended: { readonly rowCount: number } | { readonly error: unknown },
): void {
  recordExecutedUnit(run.events.request, {
    connection: run.events.connection,
    statement: (run.parsed.units[index] as ExecutionUnit).sql,
    started,
    unitIndex: index,
    correlationId: run.correlationId,
    ended,
  });
}

/** Statement `index` as a result names one that failed, or whose outcome is not known. */
function statementReport(run: StartedRun, index: number, error: string): MigrationStatementError {
  return { index, sql: (run.parsed.units[index] as ExecutionUnit).sql, error };
}

/** Whether `error` says that the statement did not run: it was never sent, or the database refused it. */
function isDefiniteStatementFailure(error: unknown): boolean {
  if (errorOutcome(error) === "not-sent") return true;
  const kind = errorKind(error);
  return kind === "query" || kind === "permission" || kind === "authentication";
}

/** A result of `run`: `fields` over a run of which nothing was applied, rolled back or left open. */
function resultOf(
  { strategy, parsed, correlationId, startedAt }: StartedRun,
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
    unit: parsed.unit,
    statementCount: parsed.units.length,
    correlationId,
    durationMs: Date.now() - startedAt,
  };
}

/** The result of a migration every statement of which was applied. */
function appliedResult(run: StartedRun): MigrationExecutionResult {
  return resultOf(run, {
    status: "applied",
    appliedStatements: statementsFrom(run, 0),
    schemaRefreshRecommended: true,
    message: "Migration applied successfully.",
  });
}

/** Studio's own caller, for a call the migration needs even when its request is gone: only the call's deadline ends it. */
function studioCaller(run: StartedRun): TransactionCaller {
  return { signal: new AbortController().signal, route: run.caller.route };
}

/**
 * Rolls back what a call Studio stopped waiting for left open, once that call has settled, and answers the state the
 * session is in then. The request has been answered by now, so a ROLLBACK that fails is logged here, and its
 * transaction stays with the owner of the connection's record, who can end it. Never rejects.
 */
async function rollBackOnceSettled(run: StartedRun, settled: Promise<void>): Promise<SessionState> {
  await settled;
  // Somebody's BEGIN opened its transaction before this migration's own: what is open now is not Studio's to end.
  if (run.claimedByAnother()) return "unknown";
  const own = studioCaller(run);
  const state = await readTransactionStateOrUnknown(run.target, own);
  if (state === "not-in-transaction" || run.claimedByAnother()) return state;
  const ended = await endTransaction(run.target, "rollback", own);
  if (ended.kind === "answered") return ended.sessionState;
  logger.error(
    "Studio could not roll back a migration it had stopped waiting for",
    withholdProviderError(run.scrub, ended.error),
    { route: own.route, correlationId: run.correlationId },
  );
  if (ended.kind === "not-sent") return state;
  if (ended.kind === "failed") return ended.sessionState;
  await ended.settled;
  return readTransactionStateOrUnknown(run.target, own);
}

/** What ended a migration inside its open transaction, which Studio then rolls back. */
interface MigrationStop {
  /** The statements that ran before it. */
  readonly ran: readonly number[];
  /** The statement the database refused. */
  readonly failed?: MigrationStatementError;
  /** The statement whose outcome is not known, until the ROLLBACK undoes it either way. */
  readonly unanswered?: MigrationStatementError;
  readonly notExecuted: readonly number[];
  readonly error?: string;
  /** A statement answered without confirming that the transaction survived. */
  readonly lostState?: SessionState;
  /** Whether Studio's dry-run execution deadline expired before cleanup began. */
  readonly timedOut?: boolean;
}

/** Rolls back the transaction of a migration that `stop` ended, and answers how that went. */
async function rollBack(run: StartedRun, stop: MigrationStop): Promise<MigrationEnd> {
  // Some servers accept ROLLBACK outside a transaction. That answer proves nothing about earlier DDL.
  const state =
    stop.lostState ??
    (run.dryRun && (stop.failed || stop.unanswered)
      ? await readTransactionStateOrUnknown(run.target, studioCaller(run))
      : "in-transaction");
  const timedOut = stop.timedOut ? { timedOut: true } : {};
  // An editor BEGIN already in flight can replace the record while the migration awaits a provider.
  const replaced = run.dryRun && run.claimedByAnother();
  if (replaced || state === "not-in-transaction") {
    return {
      left: state,
      result: resultOf(run, {
        ...timedOut,
        status: "interrupted",
        unconfirmedStatements: stop.ran,
        notExecutedStatements: stop.notExecuted,
        failedStatement: stop.failed,
        unansweredStatements: stop.unanswered ? [stop.unanswered] : [],
        rollback: { attempted: false, outcome: "unknown" },
        schemaRefreshRecommended: true,
        message: replaced
          ? "Another operation owns the transaction. Studio stopped the dry run without rolling it back."
          : "The database ended the transaction before rollback. Check the database before retrying.",
      }),
    };
  }
  const ended = await endTransaction(run.target, "rollback", studioCaller(run));
  const error = ended.kind === "answered" ? undefined : failureOf(run, "transaction", ended.error).message;
  const statement = stop.failed ?? stop.unanswered;
  const passed = run.dryRun && stop.error === undefined && stop.ran.length === run.parsed.units.length;
  const failed = passed
    ? "Dry run finished"
    : `Migration failed${statement === undefined ? "" : ` at ${unitName(run, statement.index)}`}`;
  const stopped = {
    ...timedOut,
    ...(stop.failed === undefined ? {} : { failedStatement: stop.failed }),
    notExecutedStatements: stop.notExecuted,
    ...(stop.error === undefined ? {} : { error: stop.error }),
  };
  if (ended.kind === "answered" && ended.sessionState === "not-in-transaction") {
    if (state === "unknown")
      return {
        left: ended.sessionState,
        result: resultOf(run, {
          ...stopped,
          status: "interrupted",
          unconfirmedStatements: stop.ran,
          rollback: { attempted: true, outcome: "unknown" },
          schemaRefreshRecommended: true,
          message: "The database did not confirm that the transaction remained open until rollback.",
        }),
      };
    return {
      result: resultOf(run, {
        ...stopped,
        status: passed ? "dry_run_passed" : "rolled_back",
        rolledBackStatements: stop.ran,
        rollback: { attempted: true, outcome: "confirmed" },
        schemaRefreshRecommended: !run.dryRun,
        message: run.dryRun
          ? `${passed ? "Dry run passed" : failed}. Rollback confirmed.`
          : `${failed}, and its transaction was rolled back.`,
      }),
      left: "not-in-transaction",
    };
  }
  const unproven = {
    ...stopped,
    unconfirmedStatements: stop.ran,
    ...(stop.unanswered === undefined ? {} : { unansweredStatements: [stop.unanswered] }),
    schemaRefreshRecommended: true,
  };
  const report = (outcome: MigrationRollbackReport["outcome"]): MigrationRollbackReport => ({
    attempted: true,
    outcome,
    ...(error === undefined ? {} : { error }),
  });
  if (ended.kind === "failed" && ended.sessionState === "not-in-transaction") {
    return {
      result: resultOf(run, {
        ...unproven,
        status: "failed",
        rollback: report("unknown"),
        message: `${failed}, and the database had ended its transaction before Studio could roll it back. Check the refreshed schema before retrying.`,
      }),
      left: "not-in-transaction",
    };
  }
  if (ended.kind === "unanswered" || (ended.kind !== "not-sent" && ended.sessionState === "unknown")) {
    return {
      result: resultOf(run, {
        ...unproven,
        status: "interrupted",
        rollback: report("unknown"),
        message: `${failed}, and Studio could not tell whether it was rolled back. Check the database before retrying.`,
      }),
      left: ended.kind === "unanswered" ? rollBackOnceSettled(run, ended.settled) : "unknown",
    };
  }
  return {
    result: resultOf(run, {
      ...unproven,
      status: "rollback_failed",
      rollback: report("failed"),
      message: `${failed}, and its transaction is still open because the ROLLBACK did not end it.`,
    }),
    left: "in-transaction",
  };
}

/** Commits the migration's transaction, every statement of which ran, and answers how that went. */
async function commit(run: StartedRun): Promise<MigrationEnd> {
  const ran = statementsFrom(run, 0);
  const ended = await endTransaction(run.target, "commit", run.caller);
  if (ended.kind === "answered" && ended.sessionState === "not-in-transaction") {
    return { result: appliedResult(run), left: "not-in-transaction" };
  }
  const error =
    ended.kind === "answered"
      ? "The COMMIT answered without ending the transaction."
      : failureOf(run, "transaction", ended.error).message;
  // Still open: nothing was committed, so the transaction is rolled back like one a statement failed in.
  if (ended.kind === "not-sent" || (ended.kind !== "unanswered" && ended.sessionState === "in-transaction")) {
    return rollBack(run, { ran, notExecuted: [], error });
  }
  const unproven = {
    unconfirmedStatements: ran,
    rollback: { attempted: false, outcome: "unknown" },
    schemaRefreshRecommended: true,
    error,
  } as const;
  if (ended.kind !== "unanswered" && ended.sessionState === "not-in-transaction") {
    return {
      result: resultOf(run, {
        ...unproven,
        status: "failed",
        message: "The COMMIT failed. Check the refreshed schema for whether the migration was applied.",
      }),
      left: "not-in-transaction",
    };
  }
  return {
    result: resultOf(run, {
      ...unproven,
      status: "interrupted",
      message: "Studio could not tell whether the COMMIT went through. Check the database before retrying.",
    }),
    left: ended.kind === "unanswered" ? rollBackOnceSettled(run, ended.settled) : "unknown",
  };
}

/** The end of a migration whose BEGIN opened no transaction Studio can rely on: no statement of it was sent. */
async function refuseWithoutTransaction(run: StartedRun, begin: BeginOutcome, timedOut = false): Promise<MigrationEnd> {
  const notExecutedStatements = statementsFrom(run, 0);
  const message = "The migration could not start a transaction, so no statement was run.";
  const deadlineHit = run.dryRun && timedOut ? { timedOut: true } : {};
  if (begin.kind === "unanswered") {
    return {
      result: resultOf(run, {
        ...deadlineHit,
        status: "interrupted",
        notExecutedStatements,
        rollback: { attempted: false, outcome: "unknown" },
        message:
          "Studio stopped waiting for the BEGIN, so no statement was run. It ends the transaction as soon as the database answers.",
        error: failureOf(run, "transaction", begin.error).message,
      }),
      left: rollBackOnceSettled(run, begin.settled),
    };
  }
  if (begin.kind === "answered" && begin.sessionState !== "not-in-transaction") {
    const error =
      "This server does not say whether BEGIN opened a transaction, so Studio could not promise to roll the migration back.";
    const { result, left } = await rollBack(run, { ran: [], notExecuted: notExecutedStatements, error });
    if (left !== "not-in-transaction") return { result, left };
    // Nothing was run, so a transaction that is gone, however it ended, leaves nothing to look at.
    return { result: { ...result, status: "failed", message, schemaRefreshRecommended: false }, left };
  }
  const error = begin.kind === "answered" ? NO_TRANSACTION_OPENED : failureOf(run, "transaction", begin.error).message;
  return {
    result: resultOf(run, { ...deadlineHit, status: "failed", notExecutedStatements, message, error }),
    left: "not-in-transaction",
  };
}

/**
 * The end of a migration whose transaction was over once statement `last` was answered, before Studio sent COMMIT. A
 * server that commits DDL on its own answers this, and so does a package that rolled the transaction back, so what ran
 * may be applied or undone. The statements after it are not sent: outside the transaction their failure is not undone.
 */
function endedEarly(run: StartedRun, last: number): MigrationEnd {
  const notExecutedStatements = statementsFrom(run, last + 1);
  const unknown =
    notExecutedStatements.length === 0
      ? "whether the migration was applied."
      : "whether what it sent was applied. The rest of the migration was not sent.";
  const result = resultOf(run, {
    status: "interrupted",
    unconfirmedStatements: statementsFrom(run, 0).slice(0, last + 1),
    notExecutedStatements,
    rollback: { attempted: false, outcome: "unknown" },
    schemaRefreshRecommended: true,
    message: `The transaction ended at ${unitName(run, last)}, before Studio sent COMMIT, so Studio does not know ${unknown} Check the refreshed schema before retrying.`,
  });
  return { result, left: "not-in-transaction" };
}

/** Runs the migration in one transaction: BEGIN, its statements in order, then ROLLBACK for Dry Run or COMMIT for Apply. */
async function executeTransactional(run: StartedRun): Promise<MigrationEnd> {
  const { target, caller } = run;
  const { units } = run.parsed;
  // Opened before the BEGIN: it reads the host core, which throws where none is installed.
  const script = openTransactionScript(target, {
    units,
    options: SCRIPT_PAGE_OPTIONS,
    signal: caller.signal,
    route: caller.route,
  });
  const begin = await beginInTransaction(target, true, caller);
  const beginExpired = run.expired?.() === true;
  // `stateReported` false is a server that did not say. A provider that does not say leaves it out, which is no claim
  // either way: the state it answers is the one to go by.
  if (begin.kind !== "answered" || begin.sessionState !== "in-transaction" || begin.stateReported === false) {
    return refuseWithoutTransaction(run, begin, beginExpired);
  }

  const ran: number[] = [];
  let index = 0;
  try {
    for (; index < units.length; index += 1) {
      const expired = run.expired?.() === true;
      if (expired || caller.signal.aborted || (run.dryRun && run.claimedByAnother())) {
        const error = `The migration was cancelled before ${unitName(run, index)}.`;
        return await rollBack(run, { ran, notExecuted: statementsFrom(run, index), error, timedOut: expired });
      }
      const started = queryEventStart();
      let status: "passed" | "failed" | "unknown" = "unknown";
      let outcome;
      try {
        outcome = await script.runUnit(index, () => true);
        status = outcome.kind === "answered" ? "passed" : outcome.kind === "failed" ? "failed" : "unknown";
      } finally {
        if (run.report)
          run.report[index] = { index, status, durationMs: Math.round(performance.now() - started.monotonicMs) };
      }
      if (outcome.kind === "answered") {
        ran.push(index);
        recordStatement(run, index, started, { rowCount: 0 });
        if (run.dryRun && outcome.sessionState !== "in-transaction") {
          return await rollBack(run, {
            ran,
            notExecuted: statementsFrom(run, index + 1),
            lostState: outcome.sessionState ?? "unknown",
            error: "Transaction state lost.",
          });
        }
        if (outcome.sessionState === "not-in-transaction") return endedEarly(run, index);
        continue;
      }
      const unitTimedOut = outcome.kind === "unanswered" && run.dryRun && run.expired?.() === true;
      const { answered, message } = failureOf(run, "execute", outcome.error);
      recordStatement(run, index, started, { error: answered });
      const statement = statementReport(run, index, message);
      const notExecuted = statementsFrom(run, index + 1);
      if (outcome.kind === "failed") {
        return await rollBack(run, { ran, failed: statement, notExecuted, error: message });
      }
      return {
        result: resultOf(run, {
          ...(unitTimedOut ? { timedOut: true } : {}),
          status: "interrupted",
          unconfirmedStatements: ran,
          unansweredStatements: [statement],
          notExecutedStatements: notExecuted,
          rollback: { attempted: false, outcome: "unknown" },
          schemaRefreshRecommended: true,
          message: `Studio stopped waiting for ${unitName(run, index)}. It rolls the migration back as soon as the database finishes that ${run.parsed.unit}.`,
          error: message,
        }),
        left: rollBackOnceSettled(run, outcome.settled),
      };
    }
  } catch (defect) {
    const { message } = failureOf(run, "execute", defect);
    return rollBack(run, {
      ran,
      ...(ran.includes(index) ? {} : { unanswered: statementReport(run, index, message) }),
      notExecuted: statementsFrom(run, index + 1),
      error: message,
    });
  }
  if (run.dryRun) {
    const expired = run.expired?.() === true;
    return rollBack(run, {
      ran,
      notExecuted: [],
      ...(expired || caller.signal.aborted ? { error: "The dry run was cancelled.", timedOut: expired } : {}),
    });
  }
  return commit(run);
}

/** Runs the statements of a migration one by one, each committed as it runs, up to the first that is not answered. */
async function runInOrder(
  run: StartedRun,
  script: EditorScript,
): Promise<{ readonly result: MigrationExecutionResult; readonly settled?: Promise<void> }> {
  const { units } = run.parsed;
  const applied: number[] = [];
  const unknownOutcome = (index: number, reported: boolean, error: string, message: string) =>
    resultOf(run, {
      status: "interrupted",
      appliedStatements: applied,
      ...(reported ? {} : { unansweredStatements: [statementReport(run, index, error)] }),
      notExecutedStatements: statementsFrom(run, index + 1),
      schemaRefreshRecommended: true,
      message,
      error,
    });
  let index = 0;
  try {
    for (; index < units.length; index += 1) {
      const status = applied.length > 0 ? "partial_failure" : "failed";
      const earlier = run.parsed.unit === "batch" ? "batches" : "statements";
      const kept = applied.length > 0 ? ` Earlier ${earlier} (${applied.length}) remain applied.` : "";
      if (run.caller.signal.aborted) {
        const error = `The migration was cancelled before ${unitName(run, index)}.`;
        const result = resultOf(run, {
          status,
          appliedStatements: applied,
          notExecutedStatements: statementsFrom(run, index),
          schemaRefreshRecommended: applied.length > 0,
          message: `${error}${kept}`,
          error,
        });
        return { result };
      }
      const started = queryEventStart();
      const outcome = await script.runUnit(index, () => true);
      if (outcome.kind === "answered") {
        applied.push(index);
        recordStatement(run, index, started, { rowCount: 0 });
        continue;
      }
      const { answered, message } = failureOf(run, "execute", outcome.error);
      recordStatement(run, index, started, { error: answered });
      if (!isDefiniteStatementFailure(answered)) {
        const what =
          outcome.settled === undefined
            ? `The database did not say whether ${unitName(run, index)} was applied.`
            : `Studio stopped waiting for ${unitName(run, index)}, which may still be running in the database.`;
        return { result: unknownOutcome(index, false, message, `${what}${kept}`), settled: outcome.settled };
      }
      const result = resultOf(run, {
        status,
        appliedStatements: applied,
        failedStatement: statementReport(run, index, message),
        notExecutedStatements: statementsFrom(run, index + 1),
        schemaRefreshRecommended: applied.length > 0,
        message: `Migration failed at ${unitName(run, index)}.${kept}`,
        error: message,
      });
      return { result };
    }
  } catch (defect) {
    const { message } = failureOf(run, "execute", defect);
    const what = `Studio failed at ${unitName(run, index)}, so what it did is not known. Check the database before retrying.`;
    return { result: unknownOutcome(index, applied.includes(index), message, what) };
  }
  return { result: appliedResult(run) };
}

/** Runs the migration statement by statement, for an engine that cannot hold it in one transaction. */
async function executeSequential(run: StartedRun): Promise<MigrationEnd> {
  const { target, caller, scrub } = run;
  const script = openEditorScript(target, {
    units: run.parsed.units,
    options: SCRIPT_PAGE_OPTIONS,
    signal: caller.signal,
    route: caller.route,
    scrub,
  });
  const { result, settled } = await runInOrder(run, script);
  // The script runs in a scope of its own, never in the console's transaction, so it leaves none open there.
  const left = settled === undefined ? "not-in-transaction" : settled.then((): SessionState => "not-in-transaction");
  const uncertain = (message: string, rollback: MigrationRollbackReport): MigrationExecutionResult => ({
    ...result,
    status: "interrupted",
    rollback,
    schemaRefreshRecommended: true,
    message: result.status === "applied" ? message : `${result.message} ${message}`,
    error: result.error === undefined ? message : `${result.error} ${message}`,
  });
  try {
    const ended = await script.end();
    if (!ended.offered || ended.openTransaction === "none") return { result, left };
    const undone =
      "The database still had a transaction open after the last statement, which Studio rolled back, so statements reported as applied may have been undone.";
    return { result: uncertain(undone, { attempted: true, outcome: "confirmed" }), left };
  } catch (failure) {
    const { message } = failureOf(run, "execute", failure);
    const unread = `Studio could not tell whether the database still has a transaction open after the last statement: ${message}`;
    return { result: uncertain(unread, { attempted: false, outcome: "unknown", error: message }), left };
  }
}

/** Runs a confirmed migration: in one transaction where the strategy says so, otherwise statement by statement. */
export async function executeSchemaMigration(run: SchemaMigrationRun): Promise<MigrationEnd> {
  const started = { ...run, startedAt: Date.now() };
  if (run.dryRun) {
    requireTransactionalDdl(run.strategy);
    // A chain of immediately fulfilled units can delay the timer callback. Check elapsed time between units too.
    const budget = Math.min(run.target.timeout(), DEFAULT_QUERY_TIMEOUT);
    const expiresAt = performance.now() + budget;
    const deadline = AbortSignal.timeout(budget);
    const expired = () => deadline.aborted || performance.now() >= expiresAt;
    const signal = AbortSignal.any([run.caller.signal, deadline]);
    const report: DryRunUnit[] = run.parsed.units.map((_, index) => ({ index, status: "not-run" }));
    const { result, left } = await executeTransactional({
      ...started,
      expired,
      report,
      caller: { ...run.caller, signal },
    });
    return {
      left,
      result: {
        ...result,
        dryRun: report,
      },
    };
  }
  return run.strategy.strategy === "transactional" ? executeTransactional(started) : executeSequential(started);
}
