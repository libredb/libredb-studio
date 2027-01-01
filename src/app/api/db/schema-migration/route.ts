import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { clientAddress } from "@/lib/api/client-address";
import { openWithinBudget } from "@/lib/api/editor-query";
import { editorTarget } from "@/lib/api/editor-provider";
import {
  readTransactionState,
  readTransactionStateOrUnknown,
  transactionOffered,
  type TransactionCaller,
} from "@/lib/api/editor-transaction";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { createErrorResponse } from "@/lib/api/errors";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { ObjectRouteError, objectRouteErrorBody, readObjectRouteBody } from "@/lib/api/object-route";
import { packageAnswers } from "@/lib/api/package-errors";
import { guardRoute } from "@/lib/api/require-session";
import { gateHttpRun } from "@/lib/api/run-confirmation";
import { runConfirmationIssuerForSession } from "@/lib/api/run-confirmation-token";
import {
  assertMigrationWithinBounds,
  assertMigrationWritable,
  determineMigrationStrategy,
  dryRunSchemaMigration,
  executeSchemaMigration,
  MIGRATION_BODY_BYTE_LIMIT,
  type MigrationEnd,
  MigrationValidationError,
  schemaMigrationAuditReadingFor,
  validateAndUnwrapMigration,
} from "@/lib/api/schema-migration";
import {
  claimedByAnother,
  claimMigration,
  finishMigration,
  markTransaction,
  MIGRATION_RUNNING,
  resolveTransaction,
  stoppedCallRunning,
  transactionKey,
  type TransactionOwner,
  transactionOwner,
  watchTransactionTimeout,
} from "@/lib/api/transaction-ownership";
import { type AuditEvent, emitAuditEvent } from "@/lib/audit";
import { assertCatalogServed, requestCatalog } from "@/lib/db/catalog-scope";
import { QueryCancelledError } from "@/lib/db/errors";
import { editorCacheKey } from "@/lib/db/factory";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection } from "@/lib/db/server-catalog";
import { TYPED_NAME_MISSING_REFUSAL } from "@/lib/editor/statement-analysis";
import { logger } from "@/lib/logger";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { queryEventStart } from "@/lib/query-events/build";
import {
  queryEventRequest,
  recordGateRefusal,
  recordRefusedRequest,
  requestedConnectionId,
  resolvedConnection,
} from "@/lib/query-events/route-events";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { sessionPrincipal } from "@/lib/session-principal";

export const dynamic = "force-dynamic";

const ROUTE = "api/db/schema-migration";

/** What a migration answers beside an open transaction, whoever holds it. */
const TRANSACTION_OPEN =
  "This connection has an open transaction. Apply the migration once it has been committed or rolled back.";

/**
 * The container the migration was written for, as the request names it: the one Schema Diff read, which the person
 * confirmed. The audit events record it, and nothing else reads it: every statement names its own tables. An empty
 * string names none, as on the maintenance route.
 *
 * @throws {ObjectRouteError} 400, for a value that is not text.
 */
function requestContainer(body: Record<string, unknown>): string | undefined {
  const { container } = body;
  if (container !== undefined && typeof container !== "string") {
    throw new ObjectRouteError(`"container" must be a string naming the container the migration was written for`, 400);
  }
  return container || undefined;
}

/**
 * Whether the request asks for a dry run: its `mode` is `"dry-run"`, where `"apply"` or none applies the migration.
 *
 * @throws {ObjectRouteError} 400, for any other value: a mode Studio does not know is never read as an apply.
 */
function requestsDryRun({ mode }: Record<string, unknown>): boolean {
  if (mode !== undefined && mode !== "apply" && mode !== "dry-run") {
    throw new ObjectRouteError('"mode" must be "apply" or "dry-run"', 400);
  }
  return mode === "dry-run";
}

/** Why no migration may start while `holder`'s record holds the connection. */
function heldAnswer(holder: TransactionOwner): { readonly error: string; readonly code: ApiErrorCode } {
  if (holder.migrating) return { error: MIGRATION_RUNNING, code: ApiErrorCode.TRANSACTION_CALL_RUNNING };
  if (stoppedCallRunning(holder)) {
    return {
      error:
        "A statement Studio stopped waiting for is still running on this connection. Apply the migration once it has finished.",
      code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
    };
  }
  return { error: TRANSACTION_OPEN, code: ApiErrorCode.TRANSACTION_OPEN };
}

/** The outcome event's own fields of a migration that ended with `result`. */
function outcomeOf(result: MigrationExecutionResult): Pick<AuditEvent, "details" | "result" | "reason" | "duration"> {
  const details = [
    `status=${result.status}`,
    `applied=${result.appliedStatements.length}`,
    `rolled_back=${result.rolledBackStatements.length}`,
    `unconfirmed=${result.unconfirmedStatements.length}`,
    `unanswered=${result.unansweredStatements.length}`,
    `unexecuted=${result.notExecutedStatements.length}`,
    `rollback=${result.rollback.outcome}`,
  ];
  return { ...schemaMigrationAuditReadingFor(result.status), details: details.join(";"), duration: result.durationMs };
}

/**
 * Applies a confirmed migration on the editor's session of a connection, in one transaction where the engine runs its
 * DDL in one and statement by statement otherwise (`executeSchemaMigration`), or dry runs it
 * (`dryRunSchemaMigration`), which a migration that cannot run in one transaction is refused.
 *
 * How it runs depends on the server the session opened, not on the engine alone, so the session is opened before the
 * confirmation is asked for, unlike on the query routes. The answer that asks for it says the `strategy`, which is what
 * the person confirms, and the token is good for that one alone. Nothing of the migration is sent before it.
 *
 * It holds the connection by the record of the console's transaction (src/lib/api/transaction-ownership.ts): claimed
 * before the first statement, in the same synchronous step as the checks that found the connection free, and ended by
 * the state the migration left. So one migration runs on a connection at a time, none starts beside an open
 * transaction, and nobody ends one that is half done. Queries and scripts are not held up.
 *
 * Two audit events joined by a correlation id: the decision, recorded before anything is sent, so a broken audit sink
 * stops the migration, and the outcome, on every path.
 */
export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/db/schema-migration", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  const events = queryEventRequest("schema-migration", guard.session, req);
  const started = queryEventStart();
  // Held out here for the `catch` below: before the connection resolves no session ran.
  let scrub: ProviderTextScrub | undefined;
  let answers: ReturnType<typeof packageAnswers> | undefined;
  let resolved: EngineConnection | undefined;
  let requestedId: string | undefined;
  let submitted: string | null = null;
  let admitting = false;
  let running = false;

  try {
    const body = await readObjectRouteBody(req, MIGRATION_BODY_BYTE_LIMIT);
    requestedId = requestedConnectionId(body);
    const { connection, engine } = await resolveServedConnection(body, guard.session);
    resolved = connection;
    const connectionScrub = connectionTextScrub(connection, undefined, "any");
    scrub = connectionScrub;
    const answering = packageAnswers(engine, connectionScrub, ROUTE);
    answers = answering;

    const sql = body.sql;
    if (typeof sql !== "string") {
      return NextResponse.json({ error: "Migration SQL is required" }, { status: 400 });
    }
    submitted = sql;
    const dryRun = requestsDryRun(body);
    const catalog = requestCatalog(body);
    const container = requestContainer(body) ?? catalog;

    assertMigrationWritable(connection, engine);
    if (catalog !== undefined) {
      assertCatalogServed(engine, connection, catalog);
    }
    assertMigrationWithinBounds(sql, engine);
    const parsed = validateAndUnwrapMigration(sql, engine);

    if (
      connection.environment === "production" &&
      (typeof connection.name !== "string" || connection.name.trim() === "")
    ) {
      return NextResponse.json({ error: TYPED_NAME_MISSING_REFUSAL }, { status: 400 });
    }

    // The key and the record are the transaction route's, per user under governance.
    const execution = editorExecutionContext(guard.session, connection);
    const subject = execution.owner;
    const owned = transactionKey(connection.id, catalog, subject);
    const providerKey = subject === undefined ? undefined : await editorCacheKey(connection, execution);

    admitting = true;
    admitQueryExecution();
    admitting = false;

    const target = await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
      editorTarget(guard.session, connection, engine, catalog, wait),
    ).catch((error: unknown) => {
      throw answering.answer("open", error);
    });
    if (req.signal.aborted) throw new QueryCancelledError("The migration was cancelled.");

    const offersTransaction = transactionOffered(target);
    const strategy = determineMigrationStrategy(engine, parsed.innerSql, {
      offersTransaction,
      ddlNotGuaranteed: target.session.transactionalDdlNotGuaranteed === true,
    });
    if (dryRun && strategy.strategy === "sequential") {
      const error = `A dry run needs a migration that runs in one transaction. ${strategy.reason}`;
      return NextResponse.json({ error }, { status: 409 });
    }

    const gate = await gateHttpRun({
      route: dryRun ? "schema-migration-dry-run" : "schema-migration",
      issuer: runConfirmationIssuerForSession(guard.session),
      connection,
      engine,
      catalog,
      sql,
      params: undefined,
      confirmation: body.confirmation,
      explain: false,
      alwaysConfirm: true,
      strategy: strategy.strategy,
    });
    if (gate.kind === "answer") {
      recordGateRefusal(events, { connection, statement: submitted, started, body: gate.body });
      const asks = gate.body.confirmation !== undefined;
      return NextResponse.json(asks ? { ...gate.body, strategy: strategy.strategy } : gate.body, {
        status: gate.status,
      });
    }

    const caller: TransactionCaller = { signal: req.signal, route: ROUTE };
    const readMark = markTransaction(owned);
    const sessionState = offersTransaction
      ? await readTransactionState(target, caller).catch((error: unknown) => {
          throw answering.answer("transaction", error);
        })
      : "not-in-transaction";

    // From here to the claim nothing is awaited, so of two migrations that arrive together one is refused.
    let holder = transactionOwner(owned);
    // As on the transaction route, a record whose transaction the database has ended holds nothing up. One whose
    // transaction runs on the provider of another credential is not what the read above is about.
    if (holder !== null && offersTransaction && holder.providerKey === providerKey) {
      holder = resolveTransaction(owned, holder, sessionState, readMark);
    }
    if (holder !== null) return NextResponse.json(heldAnswer(holder), { status: 409 });
    if (sessionState === "in-transaction") {
      return NextResponse.json({ error: TRANSACTION_OPEN, code: ApiErrorCode.TRANSACTION_OPEN }, { status: 409 });
    }
    if (sessionState === "unknown" && strategy.strategy === "transactional") {
      return NextResponse.json(
        { error: "Studio could not tell whether this connection has an open transaction, so nothing was run." },
        { status: 409 },
      );
    }

    const correlationId = randomUUID();
    const audit = {
      type: "schema_migration",
      target: container === undefined ? "schema-migration" : `schema-migration:${container}`,
      connectionName: connection.name || connection.database || "unknown",
      user: guard.session.username || "unknown",
      ip: clientAddress(req),
      correlationId,
    } as const;
    emitAuditEvent({
      ...audit,
      action: "PLAN",
      details: `${dryRun ? "mode=dry-run;" : ""}strategy=${strategy.strategy};statements=${parsed.units.length}`,
      result: "success",
    });

    const claimed = claimMigration(
      owned,
      sessionPrincipal(guard.session),
      subject,
      providerKey,
      // Statement by statement no transaction is opened, so none may be recorded as ended.
      subject === undefined || strategy.strategy === "sequential"
        ? undefined
        : { principal: events.principal, connection: resolvedConnection(connection), clientIp: events.clientIp },
      subject === undefined ? undefined : connectionScrub,
    );
    running = true;
    // The timer's read is Studio's own, under no request.
    const watcher: TransactionCaller = { signal: new AbortController().signal, route: ROUTE };
    watchTransactionTimeout(owned, claimed, () => readTransactionStateOrUnknown(target, watcher));

    // The database has acted by now, so a broken sink never turns a migration that ran into a failed request.
    const recordOutcome = (outcome: ReturnType<typeof outcomeOf>) => {
      try {
        emitAuditEvent({ ...audit, action: dryRun ? "dry-run" : strategy.strategy, ...outcome });
      } catch (auditError) {
        logger.error("Failed to record schema migration outcome audit event", auditError, { route: ROUTE });
      }
    };
    let left: MigrationEnd["left"] = "unknown";
    try {
      const run = dryRun ? dryRunSchemaMigration : executeSchemaMigration;
      const ended = await run({
        target,
        parsed,
        strategy,
        caller,
        answers: answering,
        scrub: connectionScrub,
        correlationId,
        events: { request: events, connection },
        claimedByAnother: () => claimedByAnother(owned, claimed),
      });
      left = ended.left;
      recordOutcome(outcomeOf(ended.result));
      return NextResponse.json(ended.result);
    } catch (defect) {
      recordOutcome({ details: "status=unknown", result: "failure", reason: "schema_migration_outcome_unknown" });
      throw defect;
    } finally {
      finishMigration(owned, claimed, left);
    }
  } catch (error) {
    if (admitting || (resolved === undefined && error instanceof SeedConnectionError)) {
      recordRefusedRequest(events, { requestedId, connection: resolved, statement: submitted, started, error });
    }
    if (error instanceof ObjectRouteError) {
      return NextResponse.json(objectRouteErrorBody(error), { status: error.status });
    }
    if (error instanceof MigrationValidationError) {
      return NextResponse.json(
        { error: error.message, ...(error.code ? { code: error.code } : {}), statusCode: error.status },
        { status: error.status },
      );
    }
    const answer = createErrorResponse(error, { route: ROUTE, scrub, logged: answers?.logged(error) === true });
    // A connection that does not resolve is answered as every connection route answers it.
    if (resolved === undefined) return answer;
    // Whatever became of the call that failed, before the claim no statement of the migration was sent.
    return NextResponse.json({ ...(await answer.json()), outcome: running ? "unknown" : "not-sent" }, answer);
  }
}
