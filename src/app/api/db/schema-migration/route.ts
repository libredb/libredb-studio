import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { clientAddress } from "@/lib/api/client-address";
import { openWithinBudget } from "@/lib/api/editor-query";
import { editorTarget } from "@/lib/api/editor-provider";
import { readTransactionState, transactionOffered } from "@/lib/api/editor-transaction";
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
  executeSchemaMigration,
  MIGRATION_BODY_BYTE_LIMIT,
  MigrationValidationError,
  schemaMigrationAuditReadingFor,
  validateAndUnwrapMigration,
} from "@/lib/api/schema-migration";
import { acquireExclusiveSession, sessionScopeKey } from "@/lib/api/session-exclusivity";
import { callsRunning, transactionKey, transactionOwner } from "@/lib/api/transaction-ownership";
import { sessionPrincipal } from "@/lib/session-principal";
import { emitAuditEvent } from "@/lib/audit";
import { assertCatalogServed, requestCatalog } from "@/lib/db/catalog-scope";
import { TYPED_NAME_MISSING_REFUSAL } from "@/lib/editor/statement-analysis";
import { QueryCancelledError } from "@/lib/db/errors";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { queryEventStart } from "@/lib/query-events/build";
import { queryEventRequest, recordRefusedRequest, requestedConnectionId } from "@/lib/query-events/route-events";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";

export const dynamic = "force-dynamic";

const ROUTE = "api/db/schema-migration";

export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/db/schema-migration", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  const events = queryEventRequest("schema-migration", guard.session, req);
  const started = queryEventStart();
  let scrub: ProviderTextScrub | undefined;
  let answers: ReturnType<typeof packageAnswers> | undefined;
  let resolved: EngineConnection | undefined;
  let requestedId: string | undefined;
  let submitted: string | null = null;
  let admitting = false;
  let releaseSessionClaim: (() => void) | undefined;
  let planRecorded = false;
  let outcomeRecorded = false;
  let fallbackAuditBase:
    | {
        readonly type: "schema_migration";
        readonly target: string;
        readonly connectionName: string;
        readonly user: string;
        readonly ip: string;
        readonly correlationId: string;
      }
    | undefined;
  let chosenStrategy: "transactional" | "sequential" | undefined;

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
    const catalog = requestCatalog(body);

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

    const gate = await gateHttpRun({
      route: "schema-migration",
      issuer: runConfirmationIssuerForSession(guard.session),
      connection,
      engine,
      catalog,
      sql,
      params: undefined,
      confirmation: body.confirmation,
      explain: false,
      alwaysConfirm: true,
    });
    if (gate.kind === "answer") {
      return NextResponse.json(gate.body, { status: gate.status });
    }

    const execution = editorExecutionContext(guard.session, connection);
    const principal = sessionPrincipal(guard.session);
    const ownedKey = transactionKey(connection.id, catalog, execution.owner);
    const scopeKey = sessionScopeKey(connection, catalog, execution.owner);
    const owner = transactionOwner(ownedKey) ?? (scopeKey && scopeKey !== ownedKey ? transactionOwner(scopeKey) : null);
    if (owner !== null) {
      const code = callsRunning(owner) ? ApiErrorCode.TRANSACTION_CALL_RUNNING : ApiErrorCode.TRANSACTION_NOT_OWNED;
      return NextResponse.json(
        {
          error: "A transaction is already open on this connection. Commit or roll back before applying a migration.",
          code,
        },
        { status: 409 },
      );
    }

    if (scopeKey !== undefined) {
      const access = acquireExclusiveSession(scopeKey, principal);
      if (!access.ok) {
        const code = access.samePrincipal ? ApiErrorCode.TRANSACTION_CALL_RUNNING : ApiErrorCode.TRANSACTION_NOT_OWNED;
        return NextResponse.json(
          {
            error: "Another query, transaction, or schema migration is currently running on this connection.",
            code,
          },
          { status: 409 },
        );
      }
      releaseSessionClaim = access.release;
    }

    admitting = true;
    admitQueryExecution();
    admitting = false;

    const target = await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
      editorTarget(guard.session, connection, engine, catalog, wait),
    ).catch((error: unknown) => {
      throw answering.answer("open", error);
    });
    if (req.signal.aborted) throw new QueryCancelledError("The migration was cancelled.");

    const caller = { signal: req.signal, route: ROUTE };
    const offersTx = transactionOffered(target);
    const strategy = determineMigrationStrategy(engine, parsed.innerSql, offersTx);

    if (offersTx) {
      const sessionState = await readTransactionState(target, caller).catch((error: unknown) => {
        throw answering.answer("transaction", error);
      });
      if (sessionState === "in-transaction") {
        return NextResponse.json(
          {
            error: "An active database transaction is already open on this session. Commit or roll back first.",
            code: ApiErrorCode.TRANSACTION_NOT_OWNED,
          },
          { status: 409 },
        );
      }
      if (strategy.strategy === "transactional" && sessionState === "unknown") {
        return NextResponse.json(
          {
            error: "Cannot confirm transaction state on this connection before beginning a transactional migration.",
            code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
          },
          { status: 409 },
        );
      }
    }

    const correlationId = randomUUID();
    const auditTarget = catalog
      ? `schema-migration:${catalog}`
      : connection.database
        ? `schema-migration:${connection.database}`
        : "schema-migration";
    const auditBase = {
      type: "schema_migration",
      target: auditTarget,
      connectionName: connection.name || connection.database || "unknown",
      user: guard.session.username || "unknown",
      ip: clientAddress(req),
      correlationId,
    } as const;

    // Decision event MUST succeed before any database mutation begins; an audit outage aborts the migration.
    fallbackAuditBase = auditBase;
    chosenStrategy = strategy.strategy;
    emitAuditEvent({
      ...auditBase,
      action: "PLAN",
      details: `strategy=${strategy.strategy};statements=${parsed.units.length}`,
      result: "success",
    });
    planRecorded = true;

    const result = await executeSchemaMigration({
      target,
      parsed,
      strategy,
      caller,
      answers: answering,
      scrub: connectionScrub,
      correlationId,
      events: { request: events, connection, correlationId },
    });

    const reading = schemaMigrationAuditReadingFor(result.status);
    let auditWarning: string | undefined;
    try {
      emitAuditEvent({
        ...auditBase,
        action: result.strategy,
        details: `status=${result.status};applied=${result.appliedStatements.length};rolled_back=${result.rolledBackStatements.length};unconfirmed=${result.unconfirmedStatements.length};unexecuted=${result.notExecutedStatements.length};unanswered=${result.unansweredStatements.length};rollback=${result.rollback.outcome}`,
        result: reading.result,
        ...(reading.reason === undefined ? {} : { reason: reading.reason }),
        duration: result.durationMs,
      });
      outcomeRecorded = true;
    } catch (auditError) {
      logger.error("Failed to record schema migration outcome audit event", auditError, { route: ROUTE });
      auditWarning = "Migration execution finished, but recording the outcome audit event failed.";
      outcomeRecorded = true;
    }

    return NextResponse.json(auditWarning === undefined ? result : { ...result, auditWarning });
  } catch (error) {
    if (planRecorded && !outcomeRecorded && fallbackAuditBase !== undefined) {
      try {
        emitAuditEvent({
          ...fallbackAuditBase,
          action: chosenStrategy ?? "sequential",
          details: "status=interrupted;reason=unexpected_route_error",
          result: "failure",
          reason: "schema_migration_outcome_unknown",
        });
      } catch (auditError) {
        logger.error("Failed to record schema migration fallback outcome audit event", auditError, { route: ROUTE });
      }
    }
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
    return createErrorResponse(error, { route: ROUTE, scrub, logged: answers?.logged(error) === true });
  } finally {
    releaseSessionClaim?.();
  }
}
