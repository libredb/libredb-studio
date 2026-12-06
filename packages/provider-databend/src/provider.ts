/**
 * Databend's provider calls (design 2): self-hosted Databend and Databend Cloud over the HTTP query API, one statement
 * per request, every statement in a session of its own.
 *
 * COMPOSITION AND DELEGATION ONLY (design 2.2). The connection rules live in `connection-options.ts`, the I/O loop in
 * `http-transport.ts` and the pure modules it calls, the statement guard in `sql-text.ts`, the cell decoding in
 * `decode.ts`, the object surface in `objects.ts`, monitoring in `introspect.ts`, the session sentences in `session.ts`
 * and every failure's category and sentence in `errors.ts`. What stays here is the session's lifecycle, each
 * statement's permit, deadline and run, the shape of a console answer, and the raising of a `DatabendError` as the
 * contract kind of its category at this boundary (`toProviderError`). It names no request, page, header or `system.`
 * table: `seam-guard.test.ts` fails if it starts to. The capabilities, labels, paging and billed compute the legacy
 * provider stated in code are the manifest's data.
 *
 * One limiter covers every statement (design 2.3, 3.12) [X04]: a run, the open's probe and its cautions, the tree,
 * describe, source and monitoring each hold one permit of the engine key `databend` for the statement's whole loop,
 * two per session and two per engine in this process, so with three sockets a kill always has one. The kill, final,
 * ROLLBACK and logout a statement sends run inside that statement and never wait for a permit. A permit wait counts
 * inside the statement's deadline, and a deadline or a cancel that ends the wait sends nothing [X16].
 *
 * Every deadline is the call's: an editor statement runs under the call's signal and the time the call has left,
 * read on the transport's clock, and a statement Studio writes itself under that and the surface deadline as well,
 * the injected `deadline(ms)` of the transport deps, so no test waits on a real timer. An editor statement the caller
 * names (`runId`) is registered in the session's run registry, so `cancel` reaches it. The registry answers a cancel
 * as soon as it aborts a run, before Databend has said anything, so `cancel` waits for the run to end and answers
 * true only when it ended `cancelled` [X02]. `close` aborts every statement, waiting or running, and the transport's
 * close then kills each running one under its own 5 s [X31].
 *
 * EVERY REQUEST GOES THROUGH THE CALL'S EGRESS SERVICE: the transport the open builds resolves each host it dials
 * through the lookup the open's `ctx.socketEgress` answers, and an open with no service dials nothing
 * (`connection-options.ts`); the service's refusal passes on as the very object.
 */
import {
  type CallContext,
  type CancelAnswer,
  type CancelRequest,
  type Column,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectSourceDocument,
  type OpenAnswer,
  type OpenCaution,
  type OpenContext,
  type ProviderImpl,
  rowsSource,
  type SourceRequest,
  type TreeAnswer,
  type TreeRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { DATABEND_ANSWER_SENTENCES } from "./answer";
import { databendCloudHostWarehouse } from "./cloud-host";
import {
  buildDatabendConnectionOptions,
  DATABEND_LIMITER_OPTIONS,
  DATABEND_SURFACE_TIMEOUT_MS,
  type DatabendConnectionOptions,
} from "./connection-options";
import { decodeOutcome } from "./decode";
import { type DatabendFailureContext, toProviderError, unsentStopError } from "./errors";
import { createDatabendHttpTransport, DATABEND_WARNING_LIMIT, type DatabendHttpTransportDeps } from "./http-transport";
import {
  DATABEND_MONITORING_SENTENCES,
  getActiveSessions,
  getHealth,
  getIndexStats,
  getOverview,
  getPerformanceMetrics,
  getSlowQueries,
  getStorageStats,
  getTableStats,
  killSession,
} from "./introspect";
import {
  createRunRegistry,
  engineLimiter,
  type LimiterTicket,
  LimiterFullError,
  type ProviderLimiter,
  type RunRegistry,
  RunRefusal,
} from "./limiter";
import {
  countObjects,
  DATABEND_DEFAULT_CATALOG,
  DATABEND_OBJECT_SENTENCES,
  DATABEND_SURFACE_ROW_CUT,
  DATABEND_VERSION_SQL,
  type DatabendStatementRunner,
  databendContainer,
  databendObject,
  describeObject,
  describeObjects,
  listCatalogs,
  listDatabases,
  listObjects,
  readNoPasswordCaution,
  readObjectSource,
} from "./objects";
import {
  globalSettingsChangedWarning,
  ROLE_NOT_CARRIED,
  SETTINGS_NOT_CARRIED,
  TEMP_TABLES_DROPPED,
  TRANSACTION_ENDED,
  TRANSACTION_MAY_STAY_OPEN,
  USE_NOT_CARRIED,
} from "./session";
import { databendStatementRefusal } from "./sql-text";
import {
  type DatabendCloseStep,
  DatabendError,
  type DatabendNotice,
  type DatabendTransport,
  type DatabendTruncation,
  type StatementOrigin,
  type StatementOutcome,
} from "./transport";

const DATABEND = "databend";

const databendLimiter = engineLimiter(DATABEND, DATABEND_LIMITER_OPTIONS);

/** The steps a `close-failed`, `close-refused` or `close-skipped` notice names, as a sentence says them. */
const CLOSE_STEPS: Readonly<Record<DatabendCloseStep, string>> = {
  final: "close the finished statement (final)",
  rollback: "roll back the transaction it left open",
  logout: "end its session (logout)",
};

/** Every sentence this file shows. */
export const DATABEND_PROVIDER_SENTENCES = Object.freeze({
  params: "Databend's HTTP API takes no bound parameters from Studio; write the value in the statement.",
  resultCut: (cut: DatabendTruncation) =>
    `The result reached Studio's statement budget of ${DATABEND_OBJECT_SENTENCES.bound(cut)}, so only the rows before it are shown.`,
  closeFailed: (step: keyof typeof CLOSE_STEPS) =>
    `The statement finished, but Studio's request to ${CLOSE_STEPS[step]} got no answer within 5 seconds.`,
  closeRefused: (step: keyof typeof CLOSE_STEPS) =>
    `The statement finished, but Studio's request to ${CLOSE_STEPS[step]} was answered with an error.`,
  closeSkipped: (step: keyof typeof CLOSE_STEPS) =>
    `The statement finished, but Databend then refused the sign-in, so Studio did not send its request to ${CLOSE_STEPS[step]}, or any further request for this statement.`,
  warningsLeftOut: (count: number) =>
    `Studio shows the first ${DATABEND_WARNING_LIMIT} different warnings of this statement and left out the ${count} more that Databend sent past them, repeats included.`,
  slotsBusy: (seconds: string) =>
    `Studio's Databend statement slots stayed busy for ${seconds} seconds, so nothing was sent. Try again when a running statement finishes.`,
  maintenanceRefused: (operation: string) =>
    `Databend has no "${operation}" operation in Studio: the only one it runs is stopping a session's current statement (kill).`,
});

/** The ids of the cautions the manifest declares, which the open names where they apply (design 6.4). */
const CAUTIONS = Object.freeze({
  databaseMissing: "database-missing",
  noPassword: "no-password",
  unverifiedTls: "unverified-tls",
});

/**
 * The closes a stopped run may still send, each under its own close timeout: the kill, then the ROLLBACK and the
 * logout of the end-open (design 3.4). A cancel waits no longer than these for the run to end.
 */
const CLOSES_AFTER_STOP = 3;

/** Below the last container level nothing nests: an answer, not a refusal. */
const CONTAINER_DEPTH = 2;

/** The database a session opens in when Database is blank, the one the tree marks as the session's own. */
const DEFAULT_DATABASE = "default";

/** The two databases every catalog generates, which the database list leaves out and no caution names. */
const GENERATED_DATABASES: ReadonlySet<string> = new Set(["system", "information_schema"]);

/** What the record takes from outside: the transport's deps, each with its production default. */
export type DatabendProviderDeps = Partial<DatabendHttpTransportDeps>;

/** One open session: the transport, what it was opened with, its permits and runs, and the signal `close` aborts. */
export interface DatabendSession {
  readonly options: DatabendConnectionOptions;
  readonly transport: DatabendTransport;
  readonly lifetime: AbortController;
  readonly limiter: ProviderLimiter;
  readonly runs: RunRegistry;
  /** Each registered run's end, by its run id: whether it ended `cancelled`, and how long its closes may take. */
  readonly runEnds: Map<string, { readonly cancelled: Promise<boolean>; readonly closesMs: number }>;
  /** A signal that fires after `ms`, the transport deps' own. */
  readonly deadline: (ms: number) => AbortSignal;
  /** The clock the call's time left is read on, the transport deps' own. */
  readonly now: () => number;
}

/** A notice of the transport as the warning a person reads, in the sentences of `session.ts` and `answer.ts` (I18). */
function noticeWarning(notice: DatabendNotice): Warning {
  switch (notice.kind) {
    case "use-not-carried":
      return { message: USE_NOT_CARRIED };
    case "settings-not-carried":
      return { message: SETTINGS_NOT_CARRIED };
    case "global-settings-changed":
      return { message: globalSettingsChangedWarning(notice.keys) };
    case "role-not-carried":
      return { message: ROLE_NOT_CARRIED };
    case "transaction-ended":
      return { message: TRANSACTION_ENDED };
    case "transaction-may-stay-open":
      return { message: TRANSACTION_MAY_STAY_OPEN };
    case "temp-tables-dropped":
      return { message: TEMP_TABLES_DROPPED };
    case "close-failed":
      return { message: DATABEND_PROVIDER_SENTENCES.closeFailed(notice.step) };
    case "close-refused":
      return { message: DATABEND_PROVIDER_SENTENCES.closeRefused(notice.step) };
    case "close-skipped":
      return { message: DATABEND_PROVIDER_SENTENCES.closeSkipped(notice.step) };
    case "result-mode":
      return { message: DATABEND_ANSWER_SENTENCES.resultMode(notice.mode) };
    case "server-warning":
      return { message: notice.text };
    case "warnings-left-out":
      return { message: DATABEND_PROVIDER_SENTENCES.warningsLeftOut(notice.count) };
  }
}

/**
 * One completed editor statement as console execute answers it: one result set of `decode.ts`'s rows, positional
 * under its columns with each declared type, a DML count row kept as Trino keeps it (I18); its notices as warnings;
 * and a cut at the statement budget stated as a bound of the provider's own (`boundApplied`) and as a warning.
 */
function executeAnswer(outcome: StatementOutcome, executionTimeMs: number): ExecuteAnswer {
  const decoded = decodeOutcome(outcome);
  const columns: Column[] = decoded.fields.map((name) => ({ name, type: decoded.columnTypes[name] }));
  const rows = decoded.rows.map((row) => decoded.fields.map((name) => row[name]));
  const warnings = outcome.notices.map(noticeWarning);
  if (outcome.truncated !== null) warnings.push({ message: DATABEND_PROVIDER_SENTENCES.resultCut(outcome.truncated) });
  return {
    results: [rowsSource(columns, rows, decoded.rowCount)],
    warnings,
    executionTimeMs,
    pageApplied: false,
    ...(outcome.truncated === null ? {} : { boundApplied: true as const }),
  };
}

/** Which of Studio's own stops ended a permit wait: a deadline carries a `TimeoutError` reason. */
function isDeadline(reason: unknown): boolean {
  return reason instanceof DOMException && reason.name === "TimeoutError";
}

/**
 * A failure as this boundary raises it: a `DatabendError` as the contract kind of its category, a refusal of the
 * limiter or the run registry as the query kind with its own sentence, and anything else, the call's egress refusal
 * among it, as the very object.
 */
function thrown(error: unknown): unknown {
  if (error instanceof DatabendError) return toProviderError(error);
  if (error instanceof LimiterFullError || error instanceof RunRefusal) {
    return providerError("query", { message: error.message });
  }
  return error;
}

/** The time the call has left, in whole milliseconds on the session's clock, never below one. */
function timeLeft(session: Pick<DatabendSession, "now">, ctx: CallContext): number {
  return Math.max(1, Math.ceil(ctx.deadline - session.now()));
}

/** What `errors.ts` needs to word a failure of one statement that sent nothing. */
function failureContext(
  options: DatabendConnectionOptions,
  origin: StatementOrigin,
  sql: string,
  timeoutMs: number,
): DatabendFailureContext {
  return {
    request: "post",
    origin,
    sql,
    warehouse: options.warehouse,
    endpoint: options.endpoint,
    timeoutMs,
    secretForms: options.secretForms,
  };
}

/**
 * One statement under one permit, held for its whole loop. A wait the deadline or a cancel ends sends nothing, and
 * a full queue refuses at once; both raise before any request. `rowCut` is the statement's row cut (an editor
 * statement's is the surface's, Studio's unlimited-rows bound), and `timeoutMs` the time the call has left.
 */
async function statement(
  session: DatabendSession,
  sql: string,
  origin: StatementOrigin,
  rowCut: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<StatementOutcome> {
  const statementSignal = AbortSignal.any([signal, session.lifetime.signal]);
  let ticket: LimiterTicket;
  try {
    ticket = await session.limiter.acquire(statementSignal);
  } catch (error) {
    if (error instanceof LimiterFullError) throw error;
    const waited = origin === "user" ? timeoutMs : Math.min(DATABEND_SURFACE_TIMEOUT_MS, timeoutMs);
    const context = failureContext(session.options, origin, sql, waited);
    // Nothing was sent, so neither the warehouse nor the statement is to blame for the wait, and no statement timed
    // out: the slots were not available in time, `unavailable` as a resuming warehouse is, so a route shows this.
    if (!isDeadline(statementSignal.reason)) throw unsentStopError("cancel", context);
    throw new DatabendError("unavailable", DATABEND_PROVIDER_SENTENCES.slotsBusy(String(waited / 1000)));
  }
  try {
    return await session.transport.run({ sql, origin, rowCut, signal: statementSignal, timeoutMs });
  } finally {
    ticket.release();
  }
}

/**
 * The runner `objects.ts` and `introspect.ts` read through: each statement a provider statement under the call's
 * signal and the surface deadline. It throws the raw `DatabendError`, whose code a monitoring panel reads.
 */
function runner(session: DatabendSession, ctx: CallContext): DatabendStatementRunner {
  return (sql, rowCut) =>
    statement(
      session,
      sql,
      "provider",
      rowCut,
      AbortSignal.any([ctx.signal, session.deadline(DATABEND_SURFACE_TIMEOUT_MS)]),
      timeLeft(session, ctx),
    );
}

/** One surface call over the runner, its failure raised at this boundary. */
async function surface<T>(
  session: DatabendSession,
  ctx: CallContext,
  read: (run: DatabendStatementRunner) => Promise<T>,
): Promise<T> {
  try {
    return await read(runner(session, ctx));
  } catch (error) {
    throw thrown(error);
  }
}

/** Whether the connection's Database is missing from the default catalog's databases; a read that fails is no. */
async function databaseMissing(run: DatabendStatementRunner, database: string): Promise<boolean> {
  if (GENERATED_DATABASES.has(database)) return false;
  try {
    const databases = await listDatabases(run, DATABEND_DEFAULT_CATALOG);
    return !databases.some((container) => container.name === database);
  } catch {
    return false;
  }
}

/** The cautions of design 6.4 that apply, by the ids the manifest declares, each best effort: a failed read is none. */
async function readCautions(session: DatabendSession, ctx: CallContext): Promise<OpenCaution[]> {
  const run = runner(session, ctx);
  const { database, user, tls, hasPassword } = session.options;
  const cautions: OpenCaution[] = [];
  if (database !== undefined && (await databaseMissing(run, database))) cautions.push({ id: CAUTIONS.databaseMissing });
  if (await readNoPasswordCaution(run, user)) cautions.push({ id: CAUTIONS.noPassword });
  if (tls !== null && !tls.rejectUnauthorized && hasPassword) cautions.push({ id: CAUTIONS.unverifiedTls });
  return cautions;
}

/**
 * Opens one session: the connection's options, then the version probe under the surface deadline, then the
 * best-effort cautions. A failure closes the transport it opened and is raised as its kind; the probe's own deadline
 * on a named warehouse is the resuming sentence [X07]. The sentences name the warehouse an older Databend Cloud host
 * carries as they name a Warehouse (section 4.4); the header is the Warehouse field's alone, set when the options
 * were built.
 */
async function openSession(deps: DatabendProviderDeps, ctx: OpenContext): Promise<OpenAnswer<DatabendSession>> {
  let session: DatabendSession | undefined;
  try {
    const built = buildDatabendConnectionOptions(ctx);
    const options = { ...built, warehouse: built.warehouse ?? databendCloudHostWarehouse(built.endpoint.host) };
    session = {
      options,
      transport: createDatabendHttpTransport(options, deps),
      lifetime: new AbortController(),
      limiter: databendLimiter(),
      runs: createRunRegistry(),
      runEnds: new Map(),
      deadline: deps.deadline ?? ((ms) => AbortSignal.timeout(ms)),
      now: deps.now ?? Date.now,
    };
    await runner(session, ctx)(DATABEND_VERSION_SQL, DATABEND_SURFACE_ROW_CUT);
    const cautions = await readCautions(session, ctx);
    return { handle: session, engineUser: options.user, ...(cautions.length === 0 ? {} : { cautions }) };
  } catch (error) {
    await session?.transport.close();
    throw thrown(error);
  }
}

/** Aborts every statement, waiting or running; the transport's close kills each running one [X31]. */
async function closeSession(session: DatabendSession): Promise<void> {
  session.lifetime.abort();
  await session.transport.close();
}

/**
 * One statement, as the editor sends it: bound parameters and a text the guard refuses never reach a socket
 * (design 5.3). A run the caller names is registered under its id, so `cancel` reaches it, and its end is kept beside
 * it until it ends, so `cancel` can read whether it ended `cancelled`. The manifest honours no request field, so
 * Studio sends no parameter and pages by the manifest's paging; a parameter that arrives anyway is refused.
 */
async function execute(session: DatabendSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  const sql = request.statement;
  const { runId } = request;
  try {
    if (request.params !== undefined && request.params.length > 0) {
      throw new DatabendError("statement", DATABEND_PROVIDER_SENTENCES.params);
    }
    const refusal = databendStatementRefusal(sql);
    if (refusal !== null) throw new DatabendError("statement", refusal);
    const handle = session.runs.begin(runId, ctx.signal);
    const ended = Promise.withResolvers<boolean>();
    const runEnd = { cancelled: ended.promise, closesMs: CLOSES_AFTER_STOP * session.options.closeTimeoutMs };
    if (runId !== undefined) session.runEnds.set(runId, runEnd);
    let cancelled = false;
    try {
      const started = performance.now();
      const outcome = await statement(
        session,
        sql,
        "user",
        DATABEND_SURFACE_ROW_CUT,
        handle.signal,
        timeLeft(session, ctx),
      );
      return executeAnswer(outcome, Math.round(performance.now() - started));
    } catch (error) {
      cancelled = error instanceof DatabendError && error.category === "cancelled";
      throw error;
    } finally {
      handle.end();
      // Only this run's own entry: once it ended, the same id may name a newer run.
      if (runId !== undefined && session.runEnds.get(runId) === runEnd) session.runEnds.delete(runId);
      ended.resolve(cancelled);
    }
  } catch (error) {
    throw thrown(error);
  }
}

/**
 * Stops a running or waiting run by its id, and answers true only once the run ended `cancelled`: Databend
 * acknowledged its kill or reported 1043, or nothing had been sent [X02]. A kill that got no answer, one Databend
 * refused, and a statement that finished first each answer false, which the editor shows as a cancel not confirmed.
 * The wait is bounded by the closes the run may still send, and by the call's own signal, so a cancel never waits
 * longer than the run can close. An unknown id answers false and sends nothing.
 */
async function cancel(session: DatabendSession, request: CancelRequest, ctx: CallContext): Promise<CancelAnswer> {
  const runEnd = session.runEnds.get(request.runId);
  if (runEnd === undefined || !session.runs.cancel(request.runId)) return { cancelled: false };
  const expiry = AbortSignal.any([ctx.signal, session.deadline(runEnd.closesMs)]);
  const expired = Promise.withResolvers<boolean>();
  const expire = () => expired.resolve(false);
  if (expiry.aborted) expire();
  expiry.addEventListener("abort", expire, { once: true });
  try {
    return { cancelled: await Promise.race([runEnd.cancelled, expired.promise]) };
  } finally {
    expiry.removeEventListener("abort", expire);
  }
}

/**
 * The object tree: every catalog, one catalog's databases, or nothing below a database, the session's own database
 * marked in the default catalog, the one a session opens in; each kind's count, a kind's objects, and one object's or
 * a container's columns. A path is read against the manifest's object model before any statement.
 */
async function tree(session: DatabendSession, request: TreeRequest, ctx: CallContext): Promise<TreeAnswer> {
  return surface(session, ctx, async (run): Promise<TreeAnswer> => {
    switch (request.action) {
      case "containers": {
        const parent = request.parent ?? [];
        if (parent.length >= CONTAINER_DEPTH) return { containers: [] };
        if (parent.length === 0) return { containers: await listCatalogs(run) };
        const [catalog] = parent;
        const database = session.options.database ?? DEFAULT_DATABASE;
        return {
          containers: await listDatabases(run, catalog, catalog === DATABEND_DEFAULT_CATALOG ? database : undefined),
        };
      }
      case "count":
        return { counts: await countObjects(run, databendContainer(request.container), session.options.secretForms) };
      case "list":
        return { objects: await listObjects(run, databendContainer(request.container), request.kind) };
      case "describe": {
        const { container, name } = databendObject(request.path, request.kind);
        return { detail: await describeObject(run, container, request.kind, name) };
      }
      case "describeMany":
        return describeObjects(run, databendContainer(request.container), request.kind, request.limit);
    }
  });
}

/** One object's definition text; Studio cuts a long one at its own bound. */
async function source(
  session: DatabendSession,
  request: SourceRequest,
  ctx: CallContext,
): Promise<ObjectSourceDocument> {
  return surface(session, ctx, (run) => {
    const { container, name } = databendObject(request.path, request.kind);
    return readObjectSource(run, container, request.kind, name, session.options.secretForms);
  });
}

/** One monitoring panel; the performance panel measures nothing and sends nothing [12 #18]. */
async function panel(
  session: DatabendSession,
  request: MonitoringPanelRequest,
  ctx: CallContext,
): Promise<MonitoringPanelAnswer> {
  return surface(session, ctx, async (run): Promise<MonitoringPanelAnswer> => {
    switch (request.panel) {
      case "overview":
        return { overview: await getOverview(run) };
      case "performance":
        return { performance: getPerformanceMetrics() };
      case "slowQueries":
        return { slowQueries: await getSlowQueries(run, { limit: request.limit }) };
      case "activeSessions":
        return { activeSessions: await getActiveSessions(run, { limit: request.limit }) };
      case "tables":
        return { tables: await getTableStats(run, request.schema === undefined ? {} : { schema: request.schema }) };
      case "indexes":
        return { indexes: await getIndexStats(run, request.schema === undefined ? {} : { schema: request.schema }) };
      case "storage":
        return { storage: await getStorageStats(run) };
    }
  });
}

/** The session's health: the overview, then the slow queries and the sessions. */
async function health(session: DatabendSession, ctx: CallContext): Promise<HealthInfo> {
  return surface(session, ctx, (run) => getHealth(run));
}

/** `kill` only [X08]: `KILL QUERY` on a session id from the Sessions panel; every other operation sends nothing. */
async function maintenanceRun(
  session: DatabendSession,
  request: MaintenanceRunRequest,
  ctx: CallContext,
): Promise<MaintenanceRunAnswer> {
  if (request.operation !== "kill") {
    throw providerError("query", { message: DATABEND_PROVIDER_SENTENCES.maintenanceRefused(request.operation) });
  }
  const pid = request.target ?? "";
  const started = performance.now();
  await surface(session, ctx, (run) => killSession(run, pid));
  return {
    success: true,
    executionTime: Math.round(performance.now() - started),
    message: DATABEND_MONITORING_SENTENCES.killAsked(pid),
  };
}

/**
 * The implementation the package's record serves, every session's transport built with `deps` over the production
 * defaults: the SDK's text transport, the process's sign-in latch and real time in the record, a scripted transport
 * and injected time in a test.
 */
export function databendProviderImpl(deps: DatabendProviderDeps = {}): ProviderImpl<DatabendSession> {
  return {
    open: (ctx) => openSession(deps, ctx),
    close: closeSession,
    health,
    console: { execute, cancel },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
