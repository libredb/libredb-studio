/**
 * The query events of the routes that run statements (docs/GOVERNANCE.md#query-events): what a route knows about a
 * request and a unit, turned into the `QueryEventInput` that `recordQueryEvent()` records under governance and ignores
 * without it.
 *
 * A route makes one `QueryEventRequest` per request, then records each unit that ran with `recordExecutedUnit()`, or
 * the request Studio turned away before anything ran with `recordRefusedRequest()`, or with `recordGateRefusal()` where
 * the run gate refused its statement. Every function here only reads what the route already holds and never throws, so
 * recording cannot change an answer.
 */
import type { PlanMode } from "@libredb/provider-sdk/plan";
import { clientAddress } from "@/lib/api/client-address";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { HttpRunGateDecision } from "@/lib/api/run-confirmation";
import type { Role } from "@/lib/auth";
import { errorCode as recordCode } from "@/lib/db/error-record";
import { isDatabaseError, isQueryCancelledError } from "@/lib/db/errors";
import { connectionTextScrub, withheldProviderError } from "@/lib/db/operations/provider-text";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { GovernedConnection } from "@/lib/governance/visible";
import { contractConnectionId } from "./build";
import { recordQueryEvent } from "./sink";
import type { QueryEventConnection, QueryEventPrincipal, QueryEventSource, QueryEventStart } from "./types";

/** What every event of one request shares: the surface, who asked and from where. */
export interface QueryEventRequest {
  readonly source: QueryEventSource;
  readonly principal: QueryEventPrincipal;
  readonly clientIp: string;
}

/** The events of one request on `source` by `session`. */
export function queryEventRequest(
  source: QueryEventSource,
  session: { readonly role: Role; readonly username: string; readonly idpSubject?: string },
  request: { readonly headers: Headers },
): QueryEventRequest {
  return {
    source,
    // Under governance every session that reaches a route carries its subject (src/lib/local-accounts.ts), and the
    // builder refuses an empty one, so a session without it is logged as a defect rather than recorded unnamed.
    principal: { subject: session.idpSubject ?? "", username: session.username, role: session.role },
    clientIp: clientAddress(request),
  };
}

/**
 * The id a request names its connection by, the way `resolveServedConnection()` reads it: `connectionId`, else the
 * `seed:` id an inline record claims.
 */
export function requestedConnectionId(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { connectionId, connection } = body as { connectionId?: unknown; connection?: { id?: unknown } };
  if (typeof connectionId === "string") return connectionId;
  const claimed = typeof connection === "object" && connection !== null ? connection.id : undefined;
  return typeof claimed === "string" ? claimed : undefined;
}

/**
 * A resolved connection of any engine the server serves as its events name it, its engine by its id: a governed record
 * carries the level of its credential.
 */
export function resolvedConnection(connection: EngineConnection): QueryEventConnection {
  const { grantLevel } = connection as Partial<Pick<GovernedConnection, "grantLevel">>;
  return { id: connection.id, name: connection.name, engine: connection.type, accessLevel: grantLevel ?? null };
}

/** The SQLSTATE the driver reported, else the code the error carries, such as an API code. */
function errorCode(error: unknown): string | undefined {
  if (isDatabaseError(error) && error.sqlstate !== undefined) return error.sqlstate;
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** A count the builder accepts, a whole number from 0, or none: a driver reports -1 or nothing when it has none. */
function rowCount(count: number | undefined): number | undefined {
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/** One unit that ran: the connection it ran on, the text the user submitted for it and how it ended. */
export interface ExecutedUnit {
  readonly connection: EngineConnection;
  /** The text the user submitted, never the statement Studio built around it. */
  readonly statement: string | null;
  readonly started: QueryEventStart;
  /** Its rows when it succeeded, or what it threw when it failed or was cancelled. */
  readonly ended: { readonly rowCount: number | undefined } | { readonly error: unknown };
  readonly explain?: "estimate" | "analyze";
  readonly unitIndex?: number;
  readonly correlationId?: string;
}

/**
 * The code and message a failed unit's event records. An error whose text holds a credential of the unit's connection
 * (core's scrub of a connection of any engine, `connectionTextScrub(connection, undefined, "any")`) records the withheld
 * sentence and the error's own API code, never its SQLSTATE, which is one of the texts the scrub reads. The event keeps
 * only that sentence and that code, never the provider a withheld error names, so the scrub names none.
 */
function failure(connection: EngineConnection, error: unknown): { errorCode?: string; errorMessage: string } {
  const withheld = withheldProviderError(connectionTextScrub(connection, undefined, "any"), error);
  if (withheld !== null) return { errorCode: recordCode(error), errorMessage: withheld.message };
  return { errorCode: errorCode(error), errorMessage: error instanceof Error ? error.message : String(error) };
}

/** Records one unit that ran: `success` with its rows, `cancelled` for a cancel, and `error` for any other failure. */
export function recordExecutedUnit(request: QueryEventRequest, unit: ExecutedUnit): void {
  const { ended } = unit;
  const outcome =
    "error" in ended
      ? {
          status: isQueryCancelledError(ended.error) ? ("cancelled" as const) : ("error" as const),
          ...failure(unit.connection, ended.error),
        }
      : { status: "success" as const, rowCount: rowCount(ended.rowCount) };
  recordQueryEvent({
    source: request.source,
    principal: request.principal,
    clientIp: request.clientIp,
    connection: resolvedConnection(unit.connection),
    statement: unit.statement,
    started: unit.started,
    explain: unit.explain,
    unitIndex: unit.unitIndex,
    correlationId: unit.correlationId,
    ...outcome,
  });
}

/** One request Studio turned away before anything ran. */
export interface RefusedRequest {
  /** The id the request named, for a request refused before its connection resolved. */
  readonly requestedId: string | undefined;
  /** The resolved connection, for a request the admission gate refused. */
  readonly connection: EngineConnection | undefined;
  readonly statement: string | null;
  readonly started: QueryEventStart;
  /** The plan mode the request asked for, for a plan request only. */
  readonly explain?: PlanMode;
  /** The refusal, whose code the event records. */
  readonly error: unknown;
}

/**
 * Records one `refused` event: with the resolved connection's engine and level when the admission gate refused, and
 * with neither when the connection did not resolve. A request that names no well-formed `seed:` id leaves no row,
 * because no row can be made without the connection it names.
 */
export function recordRefusedRequest(request: QueryEventRequest, refused: RefusedRequest): void {
  let connection: QueryEventConnection;
  if (refused.connection !== undefined) {
    connection = resolvedConnection(refused.connection);
  } else {
    const id = refused.requestedId;
    if (id === undefined || contractConnectionId(id) === null) return;
    connection = { id, name: null, engine: null, accessLevel: null };
  }
  recordRefusal(request, connection, refused, errorCode(refused.error));
}

/** A request the run gate answered (`gateHttpRun`) instead of letting its statement run. */
export interface GateAnsweredRequest {
  readonly connection: EngineConnection;
  readonly statement: string | null;
  readonly started: QueryEventStart;
  /** The plan mode the request asked for, for a plan request only. */
  readonly explain?: PlanMode;
  /** The gate's answer. */
  readonly body: Extract<HttpRunGateDecision, { kind: "answer" }>["body"];
}

/**
 * Records one `refused` event where the run gate refused the request's statement (`STATEMENT_REFUSED`), with the
 * resolved connection's engine and level. Any other answer leaves no row: one that asks for a confirmation, or says why
 * the one sent does not hold, refuses no statement, and the same statement can be sent again.
 */
export function recordGateRefusal(request: QueryEventRequest, answered: GateAnsweredRequest): void {
  if (!("code" in answered.body) || answered.body.code !== ApiErrorCode.STATEMENT_REFUSED) return;
  recordRefusal(request, resolvedConnection(answered.connection), answered, answered.body.code);
}

/** One `refused` event of `request` on `connection`, with the refusal's `code`. */
function recordRefusal(
  request: QueryEventRequest,
  connection: QueryEventConnection,
  { statement, started, explain }: Pick<RefusedRequest, "statement" | "started" | "explain">,
  code: string | undefined,
): void {
  recordQueryEvent({
    source: request.source,
    principal: request.principal,
    clientIp: request.clientIp,
    connection,
    statement,
    started,
    explain,
    status: "refused",
    errorCode: code,
  });
}
