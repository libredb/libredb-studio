import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { pageOptionError } from "@/lib/api/page-probe";
import { NextRequest, NextResponse } from "next/server";
import type { SessionState } from "@libredb/provider-sdk/errors";
import { sessionPrincipal } from "@/lib/session-principal";
import { editorCacheKey } from "@/lib/db/factory";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { createErrorResponse } from "@/lib/api/errors";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { enterSessionCall, sessionScopeKey } from "@/lib/api/session-exclusivity";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { requestCatalog } from "@/lib/db/catalog-scope";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { assertEditorFieldsOffered, cachedEditorConsoleTarget, editorTarget } from "@/lib/api/editor-provider";
import type { ConsoleTarget } from "@/lib/api/session-target";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { readBoundParams } from "@/lib/api/bound-params";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import { countCodeStatements, splitExecutionUnits, type ExecutionUnit } from "@/lib/sql/statement-splitter";
import { isDatabaseError, NO_ACTIVE_TRANSACTION, NO_TRANSACTION_OPENED, QueryError } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { openWithinBudget, queryTimeoutError } from "@/lib/api/editor-query";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { openTransactionScript, type TransactionScript } from "@/lib/api/editor-script";
import {
  beginInTransaction,
  type CredentialRollback,
  endTransaction,
  type FailedCall,
  inTransactionAnswer,
  type NotSentCall,
  readTransactionState,
  readTransactionStateOrUnknown,
  rollBackAfterCredentialChange,
  runInTransaction,
  type TransactionCaller,
  transactionOffered,
  type UnansweredCall,
} from "@/lib/api/editor-transaction";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import { logger } from "@/lib/logger";
import type { JsonCellText, QueryWarning } from "@/lib/types";
import {
  connectionTextScrub,
  type ProviderTextScrub,
  withheldProviderError,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import type { UserPayload } from "@/lib/auth";
import { clientAddress } from "@/lib/api/client-address";
import type { GovernedConnection } from "@/lib/governance/visible";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { gateHttpRun } from "@/lib/api/run-confirmation";
import { runConfirmationIssuerForSession } from "@/lib/api/run-confirmation-token";
import { queryEventStart } from "@/lib/query-events/build";
import {
  awaitStoppedCall,
  callsRunning,
  claimTransaction,
  endAsSeen,
  endTransactionEvent,
  finishOwnerCall,
  markTransaction,
  OWNERSHIP_IDLE_MS,
  type OwnerCall,
  recordChangedSince,
  recordTransactionStatement,
  releaseIfProviderChanged,
  resolveTransaction,
  settleTransaction,
  startOwnerCall,
  stopOwnerCall,
  stoppedCallRunning,
  type TransactionEnd,
  type TransactionEventDetail,
  type TransactionEventScope,
  type TransactionOwner,
  transactionKey,
  transactionOwner,
  watchTransactionTimeout,
} from "@/lib/api/transaction-ownership";

/** The label every log line of this route is written under. */
const ROUTE = "api/db/transaction";

/** One statement's entry in a script's answer. */
interface ScriptStatement {
  readonly index: number;
  readonly sql: string;
  readonly startLine: number;
  readonly status: "success" | "error";
  readonly rows?: Record<string, unknown>[];
  readonly fields?: string[];
  readonly rowCount?: number;
  /** The texts of its rows' JSON documents (`QueryResult.jsonTexts`), which the answer states in its main result alone. */
  readonly jsonTexts?: readonly JsonCellText[];
  /** Studio's word that its rows go without those texts (`rowsHeldWithTexts`), absent otherwise. */
  readonly warnings?: readonly QueryWarning[];
  readonly executionTime: number;
  readonly error?: string;
}

/**
 * Run a script's statements in order on the transaction's connection, stopping at the first one
 * that fails (#1390).
 *
 * The editor sends a selection to this route whole whenever BEGIN or SANDBOX is on, and a driver
 * that runs one statement per call answers a syntax error at the second: measured on one shipped engine,
 * two UPDATE lines failed "near 'UPDATE ...' at line 2". The answer has the shape
 * `/api/db/multi-query` gives a script, which the editor already reports (the executed count, the
 * statement that failed, the last successful statement's result), plus `inTransaction`.
 *
 * Each statement runs through the host core's console execute sent with `transaction`, under its own deadline and the
 * request's signal (`openTransactionScript`, src/lib/api/editor-script.ts),
 * which sends its text as this route always sent it: only the last statement is bounded, and only when it is a single
 * statement and not a batch. A failure is part of the answer, not a thrown error: the statements before it ran inside
 * the transaction and their work is still there to commit or roll back. A statement that ends the transaction ends the
 * run as well, because the next one is refused by the provider ("No active transaction") rather than autocommitted. A
 * statement Studio stopped waiting for is its error too, and is answered as `stopped`: its outcome is unknown, and it
 * goes on in the database. A statement's error is answered once through the request's record of a provider package's
 * failures (`answers`, as an execute's), and the script answers the message of what core's scrub answers for that, so
 * one whose text holds a credential of the connection answers the withheld sentence; the stopped unit's answered error
 * is the one `stopped` carries.
 */
async function runScriptInTransaction(
  script: TransactionScript,
  units: ExecutionUnit[],
  scrub: ProviderTextScrub,
  answers: PackageAnswers,
) {
  const statements: ScriptStatement[] = [];
  // The last successful statement is the script's own outcome (#2271): a write or an empty
  // SELECT is shown as itself, not by the last result that happened to carry rows.
  let shown: ScriptStatement | undefined;
  let totalExecutionTime = 0;
  let stopped: UnansweredCall | undefined;
  for (const [index, unit] of units.entries()) {
    const startTime = performance.now();
    const identity = { index, sql: unit.sql, startLine: unit.startLine };
    // Each unit runs after the one before it settled.
    // oxlint-disable-next-line no-await-in-loop -- a script's order is its meaning.
    const outcome = await script.runUnit(index, (result) => ({
      rows: rowsWithNonFiniteWords(result.rows),
      fields: result.fields,
      rowCount: result.rowCount,
      ...(result.jsonTexts && { jsonTexts: result.jsonTexts }),
      ...(result.warnings && { warnings: result.warnings }),
    }));
    const executionTime = Math.round(performance.now() - startTime);
    totalExecutionTime += executionTime;
    if (outcome.kind === "answered") {
      shown = { ...identity, status: "success", ...outcome.value, executionTime };
      // Its JSON texts are sent once, in the main result, as `/api/db/multi-query` sends a script's.
      statements.push(withoutJsonTexts(shown));
      continue;
    }
    const failure = answers.answer("execute", outcome.error);
    const answered = withholdProviderError(scrub, failure);
    statements.push({
      ...identity,
      status: "error",
      executionTime,
      error: answered instanceof Error ? answered.message : "Unknown error",
    });
    if (outcome.kind === "unanswered") stopped = { ...outcome, error: failure as Error };
    break;
  }
  const answer = {
    rows: shown?.rows ?? [],
    fields: shown?.fields ?? [],
    rowCount: shown?.rowCount ?? 0,
    ...(shown?.jsonTexts && { jsonTexts: shown.jsonTexts }),
    ...(shown?.warnings && { warnings: shown.warnings }),
    executionTime: totalExecutionTime,
    multiStatement: true,
    statementCount: units.length,
    executedCount: statements.length,
    hasError: statements.some((r) => r.status === "error"),
    statements,
  };
  return { answer, stopped };
}

// One string literal each, never a concatenation across lines: bun's line coverage under-counts the continuation lines
// of a message built that way.
const CREDENTIAL_CHANGED_ROLLED_BACK =
  "Your access to this connection changed while your transaction was open, so the transaction was rolled back and none of its changes were saved. Begin a new transaction to continue with your current access.";
const CREDENTIAL_CHANGED_UNCONFIRMED =
  "Your access to this connection changed while your transaction was open, so the transaction cannot continue. Studio asked the database to roll it back and could not confirm that it did; none of its changes were committed. Begin a new transaction to continue with your current access.";
const CREDENTIAL_CHANGED_OUTCOME_UNKNOWN =
  "Your access to this connection changed while your transaction was open, so the transaction cannot continue. A call of yours whose outcome Studio does not know may have ended it before Studio's rollback, so Studio cannot tell whether its changes were committed or rolled back; check the data before you run its work again. Begin a new transaction to continue with your current access.";

/**
 * Roll back the transaction a governed owner opened on the editor session cached under `providerKey`, the frame its
 * `begin` resolved, once a request of theirs resolves another key (docs/GOVERNANCE.md#per-user-providers), and answer
 * how it ended. `providerScrub` is core's scrub of that session's credential, the one `begin` resolved.
 *
 * A session that is no longer cached was closed when it was removed, which ended its transaction, so it holds none, and
 * so does one whose session does not offer `console.transaction` (`transactionOffered`). Otherwise the state is read
 * and the rollback sent through the provider host on its console target (`cachedEditorConsoleTarget`), a provider
 * package's session, within Studio's own allowance,
 * `CREDENTIAL_CHANGE_ROLLBACK_MS` (`rollBackAfterCredentialChange`): a transaction its session already ended
 * (a server that ends a session ends its transaction too) is not sent a second rollback, which the
 * provider would refuse with "No active transaction". A rollback that fails, or that the host stopped waiting for at
 * the allowance, is logged and answered as unconfirmed rather than waited for: the transaction runs on a credential its
 * owner no longer resolves, so their requests no longer reach it, and what is left of it ends with its session.
 *
 * The session runs on the credential its begin resolved, which this request no longer carries, so its failure is
 * answered through a record of `engine`'s failures built with `providerScrub` (`packageAnswers`, as a transaction
 * call's): a provider package's failure is logged there once, through the scrub of that credential, and the route's
 * line carries it only where the record did not log it, through the same scrub.
 */
async function rollBackOnProvider(
  providerKey: string,
  providerScrub: ProviderTextScrub,
  catalog: string | undefined,
  connection: EngineConnection,
  engine: EngineRecord,
): Promise<CredentialRollback["kind"]> {
  const answers = packageAnswers(engine, providerScrub, ROUTE);
  let failure: unknown;
  try {
    const target = await cachedEditorConsoleTarget(connection, providerKey, catalog);
    if (target === null || !transactionOffered(target)) return "none-open";
    const answer = await rollBackAfterCredentialChange(target, ROUTE);
    if (answer.kind !== "unconfirmed") return answer.kind;
    failure = answer.error;
  } catch (error) {
    failure = error;
  }
  const answered = answers.answer("transaction", failure);
  const logged = answers.logged(answered) ? undefined : withholdProviderError(providerScrub, answered);
  logger.error("A transaction whose credential changed was released without a confirmed rollback", logged, {
    route: ROUTE,
    connectionId: connection.id,
  });
  return "unconfirmed";
}

/** The actions that send a statement to the database: BEGIN, the caller's own, COMMIT and ROLLBACK. */
const STATEMENT_ACTIONS: ReadonlySet<unknown> = new Set(["begin", "query", "commit", "rollback"]);

/** Of those, the ones that run inside the caller's transaction. */
const IN_TRANSACTION_ACTIONS: ReadonlySet<unknown> = new Set(["query", "commit", "rollback"]);

/** How the refusal of a call sent while a call Studio stopped waiting for still runs names each action. */
const ACTION_NAMES: Readonly<Record<string, string>> = {
  begin: "BEGIN",
  query: "statement",
  commit: "COMMIT",
  rollback: "ROLLBACK",
};

/**
 * Under governance, what every query event of a transaction the caller opens says about who and where
 * (docs/GOVERNANCE.md#query-events): the session's subject, username and role, and the connection with the grant level
 * its credential carries.
 */
function transactionEventScope(
  session: UserPayload,
  subject: string,
  connection: EngineConnection,
  req: NextRequest,
): TransactionEventScope {
  return {
    principal: { subject, username: session.username, role: session.role },
    connection: {
      id: connection.id,
      name: connection.name,
      engine: connection.type,
      accessLevel: (connection as Partial<GovernedConnection>).grantLevel ?? null,
    },
    clientIp: clientAddress(req),
  };
}

/** A count a query event can hold: a whole number from 0, and none for a driver that reports -1 or nothing. */
function eventRowCount(count: number | undefined): number | undefined {
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/**
 * What a query event says of a failure (docs/GOVERNANCE.md#query-events): the SQLSTATE the driver reported, else the
 * API code the error carries, and its text. When the text holds a credential of the connection (core's scrub) the
 * event records the withheld sentence and the API code, never the SQLSTATE, which is one of the texts the scrub reads.
 */
function eventError(scrub: ProviderTextScrub, error: unknown): { errorCode?: string; errorMessage?: string } {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  const apiCode = typeof code === "string" ? code : undefined;
  const withheld = withheldProviderError(scrub, error);
  if (withheld !== null) return { errorCode: apiCode, errorMessage: withheld.message };
  const sqlstate = isDatabaseError(error) ? error.sqlstate : undefined;
  return { errorCode: sqlstate ?? apiCode, errorMessage: error instanceof Error ? error.message : String(error) };
}

/**
 * Records a statement, COMMIT or ROLLBACK of the owner's that did not answer, and settles the record by the session
 * state it left (src/lib/api/transaction-ownership.ts). One the host refused
 * before the call left everything as it was: an `open` event, the record untouched. One the host stopped waiting for
 * left an unknown state: an `open` event, the record kept and marked unresolved until that call settles
 * (`awaitStoppedCall`). One the provider failed is settled by
 * the state read at once after it: still in a transaction, or unknown, an `open` event and the record kept; no
 * transaction left, the record released and the terminal event `closedEnd`, or `unknown` on an unresolved record. The
 * read settles the record only when it is unchanged since `call`'s mark, taken right after its own count
 * (`settleTransaction`); a call Studio stopped waiting for moves from in flight to unsettled (`stopOwnerCall`).
 * Returns the state the call left, unknown where none was read after it, which the error answer carries.
 */
function settleFailure(
  owned: string,
  call: OwnerCall,
  owner: TransactionOwner | null,
  failure: FailedCall | UnansweredCall | NotSentCall,
  detail: TransactionEventDetail,
  closedEnd: TransactionEnd,
): SessionState {
  const state = failure.kind === "failed" ? failure.sessionState : "unknown";
  if (failure.kind === "not-sent") {
    if (owner !== null) recordTransactionStatement(owner, detail);
    return state;
  }
  settleTransaction(owned, state, call.mark);
  if (failure.kind === "unanswered") stopOwnerCall(owned, call, failure.settled);
  if (owner === null) return state;
  if (state === "not-in-transaction") endTransactionEvent(owner, endAsSeen(owner, closedEnd), detail);
  else recordTransactionStatement(owner, detail);
  return state;
}

/**
 * Records the end of `released`, the record an answered statement or script of the owner's released because the session
 * it answered on holds no transaction: `unknown`, since Studio cannot tell whether the statement ended it (a typed COMMIT
 * or ROLLBACK, or an implicit commit) or the provider's own timer did while it ran. One terminal event, as every end
 * (`endTransactionEvent`); nothing when the settle released no record.
 */
function recordEndFound(released: TransactionOwner | undefined): void {
  if (released === undefined) return;
  endTransactionEvent(released, "unknown", { statement: null, status: "success", started: queryEventStart() });
}

/**
 * How a failed COMMIT that left no transaction ended (Q3): rolled back only when the COMMIT cannot have reached the
 * server (`not-sent`), and otherwise unknown, since the server may have committed it before the failure.
 */
function failedCommitEnd(error: unknown): TransactionEnd {
  return errorOutcome(error) === "not-sent" ? "rolled-back" : "unknown";
}

/** What a script of the owner's inside the transaction runs with, and what its answer and its event are read from. */
interface ScriptCall {
  /** The console target of the provider whose transaction the script runs in. */
  readonly target: ConsoleTarget;
  readonly units: ExecutionUnit[];
  readonly options: QueryPrepareOptions;
  readonly caller: TransactionCaller;
  readonly scrub: ProviderTextScrub;
  /** The request's record of a provider package's failures, which answers each failed unit's error once. */
  readonly answers: PackageAnswers;
  readonly owned: string;
  readonly ownCall: OwnerCall;
  readonly owner: TransactionOwner | null;
  /** The script's one `open` event as the query action records it, the text the user submitted. */
  readonly event: Pick<TransactionEventDetail, "statement" | "started">;
  readonly confirmation: { readonly confirmation?: "unconfirmed" };
}

/**
 * Runs a script of several statements inside the owner's transaction (`runScriptInTransaction`), settles the record by
 * the state it left and records its one `open` event, and answers it.
 * After a statement Studio stopped waiting for, the state is unknown and nothing is read: the record is marked
 * unresolved and the script's call counts as stopped until that statement settles (`settleFailure`), the event carries
 * the stop's code, and the answer `inTransaction: null`. Otherwise the state after the script is read once through the
 * host, and the statements ran, so a read that fails answers `unknown`, logged, as after a failure: the record stays,
 * unresolved, and the answer still reports their results.
 */
async function answerScriptInTransaction(call: ScriptCall): Promise<NextResponse> {
  const script = openTransactionScript(call.target, {
    units: call.units,
    options: call.options,
    signal: call.caller.signal,
    route: ROUTE,
  });
  const { answer, stopped } = await runScriptInTransaction(script, call.units, call.scrub, call.answers);
  if (stopped !== undefined) {
    settleFailure(
      call.owned,
      call.ownCall,
      call.owner,
      stopped,
      { ...call.event, status: "error", ...eventError(call.scrub, stopped.error) },
      "unknown",
    );
    return NextResponse.json({ ...answer, inTransaction: null, ...call.confirmation });
  }
  if (call.owner !== null) {
    recordTransactionStatement(call.owner, { ...call.event, status: answer.hasError ? "error" : "success" });
  }
  const stillOpen = await readTransactionStateOrUnknown(call.target, call.caller);
  recordEndFound(settleTransaction(call.owned, stillOpen, call.ownCall.mark));
  return NextResponse.json({ ...answer, inTransaction: inTransactionAnswer(stillOpen), ...call.confirmation });
}

export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/db/transaction", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the sessions the resolved connection opens and the request's record of a provider package's
  // failures, held out here for the `catch` below: before the connection resolves no session ran.
  let scrub: ProviderTextScrub | undefined;
  let answers: PackageAnswers | undefined;
  // The caller's call on its transaction's record, counted from before it is sent until it answers (`startOwnerCall`);
  // held out here so the `finally` below drops its count on every path, after the answer settled the record.
  let counted: OwnerCall | undefined;
  // The session state a statement, COMMIT or ROLLBACK that failed left, held out here for the `catch` below: until one
  // fails there is none to answer.
  let stateAfterFailure: SessionState | undefined;
  let releaseSessionCall: (() => void) | undefined;
  try {
    // A body that is not a JSON object is a malformed request, refused before any connection resolves.
    const body = await readJsonObject(req);
    if (body === null) {
      return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    }
    // `options` is handed on as the page options it names, as it was when the body was read untyped.
    const {
      action,
      sql,
      options = {},
    } = body as {
      options?: QueryPrepareOptions & Record<string, unknown>;
    } & Record<string, unknown>;

    // An engine of an admitted provider package is served too: its connection resolves with every guard of every route,
    // with the server catalog's record of its engine, whose offers and statement grammar decide each step below that
    // differs between engines. Every failure of the session's calls is
    // answered once through the request's record (`packageAnswers`), so the route writes no second line.
    const { connection, engine } = await resolveServedConnection(body, guard.session);
    const connectionScrub = connectionTextScrub(connection, undefined, "any");
    scrub = connectionScrub;
    const answering = packageAnswers(engine, connectionScrub, ROUTE);
    answers = answering;

    if (!action) {
      return NextResponse.json({ error: "Connection and action are required" }, { status: 400 });
    }
    // A query action's text is read before its provider resolves. A `sql` that is present but not a string, a falsy
    // one (0, false) included, is refused in words: a truthy one answered 500 with a TypeError of its own, thrown by
    // the splitter without `params` and by the provider's prepareQuery with them, so it never reached
    // queryInTransaction. For a number the two read "input.slice is not a function" and "sql.slice is not a function".
    // A missing (null) or empty one keeps its answer below.
    if (action === "query" && sql != null && typeof sql !== "string") {
      return NextResponse.json({ error: "sql must be a string" }, { status: 400 });
    }

    // Each database of a server-level connection holds its own transaction (#1530), so ownership is per database.
    const catalog = requestCatalog(body);

    // A query action's own fields, then a request field the engine's record does not offer, refused by name
    // (`assertEditorFieldsOffered`), then the server's confirmation gate, all before any session is opened or the
    // admission gate is asked, so a request either refuses opens nothing and runs nothing. BEGIN, COMMIT and ROLLBACK
    // are Studio's own statements and are not classified.
    let checked: { readonly sql: string; readonly params: unknown[] | undefined } | undefined;
    if (action === "query") {
      if (!sql || typeof sql !== "string") {
        return NextResponse.json({ error: "SQL query is required for transaction query" }, { status: 400 });
      }
      // The values of a generated statement are bound here as well: a row edit
      // applied while a transaction is open takes this endpoint, and it would
      // otherwise be the one path that still carried them as text (#290).
      const bound = readBoundParams(body.params);
      if (!bound.valid) {
        return NextResponse.json({ error: bound.message }, { status: 400 });
      }
      const optionError = pageOptionError(options);
      if (optionError !== null) {
        return NextResponse.json({ error: optionError }, { status: 400 });
      }
      // The connection's statement timeout, which each statement's deadline is computed from, held to the query route's
      // rule before anything is gated or opened.
      const timeoutError = queryTimeoutError(connection.queryTimeout);
      if (timeoutError !== null) {
        return NextResponse.json({ error: timeoutError }, { status: 400 });
      }
      checked = { sql, params: bound.params };
    }
    // Every action is an editor statement, refused on an engine whose record offers none; the route reads a `catalog`
    // for every action and an unbounded page for a query's statement; neither an explain nor a key-space `database` is
    // a field of it.
    assertEditorFieldsOffered(engine, {
      connection,
      body,
      explain: false,
      database: undefined,
      unlimited: action === "query" && options.unlimited === true,
    });
    let query:
      { readonly sql: string; readonly params: unknown[] | undefined; readonly unconfirmed: boolean } | undefined;
    if (checked !== undefined) {
      const gate = await gateHttpRun({
        route: "transaction",
        issuer: runConfirmationIssuerForSession(guard.session),
        connection,
        engine,
        catalog,
        sql: checked.sql,
        params: checked.params,
        confirmation: body.confirmation,
        explain: false,
      });
      if (gate.kind === "answer") return NextResponse.json(gate.body, { status: gate.status });
      query = { ...checked, unconfirmed: gate.unconfirmed };
    }
    // Under governance each user's transaction is held on that user's own provider
    // (docs/GOVERNANCE.md#per-user-providers), so ownership is per user as well: the key and the record carry the owner
    // the editor context names, the session's identity provider subject. Without governance there is none, and the key
    // is the one every user of the connection shares.
    const execution = editorExecutionContext(guard.session, connection);
    const subject = execution.owner;
    const owned = transactionKey(connection.id, catalog, subject);
    const principal = sessionPrincipal(guard.session);
    const scopeKey = sessionScopeKey(connection, catalog, subject);
    if (scopeKey !== undefined) {
      const access = enterSessionCall(scopeKey, principal, "transaction");
      if (!access.ok) {
        if (action === "status") {
          return NextResponse.json({
            inTransaction: null,
            ownedByYou: access.samePrincipal,
            heldByAnotherSession: !access.samePrincipal,
            startedAt: new Date(access.startedAt).toISOString(),
          });
        }

        return NextResponse.json(
          {
            error: "A schema migration is currently running on this connection.",
            code: access.samePrincipal ? ApiErrorCode.TRANSACTION_CALL_RUNNING : ApiErrorCode.TRANSACTION_NOT_OWNED,
          },
          { status: 409 },
        );
      }
      releaseSessionCall = access.release;
    }
    // Under governance the provider's cache key also frames the credential of the caller's grant level, and the record
    // keeps the key its begin resolved (src/lib/api/transaction-ownership.ts). A transaction the caller's key no longer
    // names is rolled back where it runs and answered here, for every action, before a provider of the new credential
    // is opened at all. Without governance no key is computed, and every request goes on as before.
    const providerKey = subject === undefined ? undefined : await editorCacheKey(connection, execution);
    const released = providerKey === undefined ? null : releaseIfProviderChanged(owned, providerKey);
    if (released !== null) {
      const started = queryEventStart();
      // A call of the owner's still in flight, or stopped and still running, on the released record may end the
      // transaction before Studio's rollback, which on a connection that runs one call at a time queues behind it: the
      // rollback is still sent, to end whatever transaction that call leaves, but its answer says nothing of how the
      // transaction ended. Taken before the rollback, from the record's own count.
      const callRan = callsRunning(released);
      const rollback = await rollBackOnProvider(
        released.providerKey,
        released.providerScrub,
        catalog,
        connection,
        engine,
      );
      // So is a rollback that found no transaction on a record whose state was unknown: a call of the owner's whose
      // outcome Studio does not know may have committed it.
      const outcomeUnknown = callRan || (released.unresolved && rollback === "none-open");
      const rolledBack = !outcomeUnknown && rollback !== "unconfirmed";
      // Studio's own rollback ends the transaction: its terminal event, unless the reload that took the grant away
      // already recorded it (src/lib/governance/grant-diff.ts). On a record whose state was unknown only a rollback
      // that answered, with no call of the owner's running, says how it ended.
      const end = rollback === "rolled-back" ? "rolled-back" : endAsSeen(released, "rolled-back");
      endTransactionEvent(released, outcomeUnknown ? "unknown" : end, {
        statement: "ROLLBACK",
        status: rollback === "unconfirmed" ? "error" : "success",
        started,
      });
      let answered = rolledBack ? CREDENTIAL_CHANGED_ROLLED_BACK : CREDENTIAL_CHANGED_UNCONFIRMED;
      if (outcomeUnknown) answered = CREDENTIAL_CHANGED_OUTCOME_UNKNOWN;
      return NextResponse.json(
        { error: answered, code: ApiErrorCode.TRANSACTION_CREDENTIAL_CHANGED, rolledBack },
        { status: 409 },
      );
    }
    // THE OPEN, the query route's: the editor's session of the connection's record in the factory's editor cache
    // (`editorTarget`), a provider package's session, or the session of the request's catalog on a connection that
    // serves catalog sessions, as its console target. It is waited for within the connect budget the engine's record states (`packageConnectBudget`) and while
    // the request stays (`openWithinBudget`): a wait that ends answers 504 or 499, not-sent, and the open goes on for
    // the next request. A failure of the open is the package's open's.
    const target = await openWithinBudget(req.signal, packageConnectBudget(engine), (wait) =>
      editorTarget(guard.session, connection, engine, catalog, wait),
    ).catch((error: unknown) => {
      throw answering.answer("open", error);
    });

    // A session that does not offer `console.transaction` is answered the route's one refusal for every engine, before
    // any call.
    if (!transactionOffered(target)) {
      return NextResponse.json(
        { error: "Transaction control is not supported for this database type" },
        { status: 400 },
      );
    }

    // A query action's text is held to the console text bound the engine's record states, where it states one, as the
    // query route holds it (`checkEditorQuery` in src/lib/api/editor-query.ts): answered 413, naming the size and the
    // bound and never the text, after the open above and before any transaction or statement call: on a session not yet
    // cached the package's open precedes the 413, and no statement is sent. A session that does not offer the
    // transaction answers the refusal above first.
    const textLimit = rowTextByteLimit(engine.statementLanguageRow);
    const overLimit =
      query === undefined || textLimit === undefined ? undefined : consoleTextOverLimit(query.sql, textLimit);
    if (overLimit !== undefined) return NextResponse.json({ error: overLimit }, { status: 413 });

    // The session holds ONE transaction, and without governance every Studio user who reaches it
    // drives it, so the caller's right to act on it is decided here, before any action runs. See
    // src/lib/api/transaction-ownership.ts for what was measured. Every call on the session below, this state read
    // included, runs through the provider host under a deadline the host owns and the request's signal
    // (src/lib/api/editor-transaction.ts), on the session's console target.
    const caller: TransactionCaller = { signal: req.signal, route: ROUTE };
    // The record as it was before the read: a read that answers after another request of the owner's claimed, changed or
    // ended it is not about it, so it neither releases nor settles it (`resolveTransaction`).
    const readMark = markTransaction(owned);
    const sessionState = await readTransactionState(target, caller).catch((error: unknown) => {
      throw answering.answer("transaction", error);
    });
    // Whether the record changed while the read ran, taken before this request's own resolve changes it.
    const readChanged = recordChangedSince(owned, readMark);
    let owner = transactionOwner(owned);
    if (owner !== null) {
      // A session that holds no transaction ended it without a call of Studio's - a session the server ended ends its
      // transaction - so the record names a transaction that no longer exists. Dropping it here
      // is what stops that record from refusing the next user; under governance its end is recorded once, whichever
      // path sees it first. A state the host could not tell keeps the record: an unknown state is never read as
      // closed, and while a call of the owner's is in flight or a stopped one
      // still runs no read releases it, whatever state it finds.
      owner = resolveTransaction(owned, owner, sessionState, readMark);
    }
    const ownedByYou = owner !== null && owner.principal === principal;
    const heldByAnother = owner !== null && !ownedByYou;

    if (owner !== null && !ownedByYou && action !== "status") {
      // 409, not 403: the caller's credentials are fine, the connection is busy. The body carries
      // the whole answer because src/hooks/use-transaction-control.ts renders `error` verbatim in
      // a toast and nothing else reaches the user - a refusal with no deadline in it would be the
      // five-minute lockout this fix exists to avoid.
      const availableAt = new Date(owner.lastActiveAt + OWNERSHIP_IDLE_MS).toISOString();
      return NextResponse.json(
        {
          error: `This connection has an open transaction that belongs to another session, started at ${new Date(owner.startedAt).toISOString()}. Only the session that opened it can query it, commit it or roll it back. It is released for other sessions at ${availableAt} if its owner does not act on it before then.`,
          code: ApiErrorCode.TRANSACTION_NOT_OWNED,
          startedAt: new Date(owner.startedAt).toISOString(),
          availableAt,
        },
        { status: 409 },
      );
    }

    // While a call of the owner's that Studio stopped waiting for still runs on the transaction, nothing about the
    // session's state is known: on a connection that runs one call at a time a call sent now would queue behind it,
    // and it may end the transaction first, so a COMMIT or ROLLBACK would answer an end Studio cannot name and a
    // statement could run outside the transaction. Every action that sends a statement is refused by name before it is
    // sent; the state read above is still answered.
    if (owner !== null && stoppedCallRunning(owner) && STATEMENT_ACTIONS.has(action)) {
      return NextResponse.json(
        {
          error: `The ${ACTION_NAMES[action as string]} was not sent: a call Studio stopped waiting for is still running on this connection's transaction. Send it again once that call has finished; the status action reads the transaction's state.`,
          code: ApiErrorCode.TRANSACTION_CALL_RUNNING,
        },
        { status: 409 },
      );
    }

    // Every action that sends a statement, a script of several included, passes the admission gate first, so
    // while the query event sink cannot record a statement's event the statement is refused rather than run
    // (docs/GOVERNANCE.md#query-events).
    if (STATEMENT_ACTIONS.has(action)) admitQueryExecution();
    // Under governance every statement this route sends belongs to a transaction the caller owns, whose record carries
    // the scope of its query events (docs/GOVERNANCE.md#query-events). Without that record a statement would reach the
    // database with no event behind it: right after the provider's own timeout (the reconcile above), or on a
    // transaction whose record is gone. Every provider that implements the transaction interface refuses a statement
    // outside a transaction with NO_ACTIVE_TRANSACTION anyway, so this is refused with that same sentence, before the
    // provider runs anything, and the editor reads it as the end of its transaction as it does the provider's.
    if (subject !== undefined && owner === null && IN_TRANSACTION_ACTIONS.has(action)) {
      throw new QueryError(NO_ACTIVE_TRANSACTION);
    }

    // A call that changes the session is counted on the record before it is sent, and its mark taken after its own
    // count: its answer and failure carry a state read taken during the call, which settles the record only when
    // nothing else changed it meanwhile.
    const ownCall: OwnerCall = STATEMENT_ACTIONS.has(action)
      ? startOwnerCall(owned)
      : { mark: markTransaction(owned), counted: undefined };
    counted = ownCall;
    switch (action) {
      case "begin": {
        // After the provider, never before: a begin that throws must leave no owner behind. Under governance the record
        // also keeps the key of the provider this transaction runs on, which the check above compares, and the scope of
        // the transaction's query events, and a timer looks for the provider's own timeout once it is due. The scrub of
        // this provider's credential is kept beside its key, for a rollback after the credential changes.
        const claim = () => {
          const events =
            subject === undefined ? undefined : transactionEventScope(guard.session, subject, connection, req);
          const claimed = claimTransaction(
            owned,
            principal,
            subject,
            providerKey,
            events,
            subject === undefined ? undefined : connectionScrub,
          );
          // The timer's read is Studio's own, under no request.
          const watcher: TransactionCaller = { signal: new AbortController().signal, route: ROUTE };
          watchTransactionTimeout(owned, claimed, () => readTransactionStateOrUnknown(target, watcher));
        };
        // SANDBOX sends `requireReportedState: true`: it is about to promise a rollback, so a
        // server that never says whether a transaction is open is refused rather than trusted.
        const opened = await beginInTransaction(target, body.requireReportedState === true, caller);
        if (opened.kind === "failed" || opened.kind === "not-sent") throw answering.answer("transaction", opened.error);
        if (opened.kind === "unanswered") {
          // Studio stopped waiting for a BEGIN that may have opened a transaction only its caller can own: it is
          // claimed for the caller, its state unknown, when no record holds the key and the session held no
          // transaction before it.
          if (owner === null && sessionState !== "in-transaction") {
            claim();
            settleTransaction(owned, "unknown", markTransaction(owned));
            awaitStoppedCall(owned, opened.settled);
          } else stopOwnerCall(owned, ownCall, opened.settled);
          throw answering.answer("transaction", opened.error);
        }
        // A server that accepted BEGIN and opened nothing holds no transaction to claim.
        if (opened.sessionState === "not-in-transaction") {
          throw new QueryError(NO_TRANSACTION_OPENED);
        }
        claim();
        settleTransaction(owned, opened.sessionState, markTransaction(owned));
        // `stateReported: false` lets the UI say Studio cannot verify this transaction; `null`
        // is a provider that does not say, which is not a claim either way.
        return NextResponse.json({
          status: "active",
          message: "Transaction started",
          stateReported: opened.stateReported ?? null,
        });
      }

      case "commit": {
        const started = queryEventStart();
        const ended = await endTransaction(target, "commit", caller);
        if (ended.kind !== "answered") {
          const failure = answering.answer("transaction", ended.error);
          stateAfterFailure = settleFailure(
            owned,
            ownCall,
            owner,
            ended,
            { statement: "COMMIT", status: "error", started, ...eventError(connectionScrub, failure) },
            ended.kind === "failed" ? failedCommitEnd(failure) : "unknown",
          );
          throw failure;
        }
        // The reconcile above would also drop this record, on whatever call comes next. This is
        // not the authorization boundary and no test can tell it apart from that reconcile: it is
        // here so the record's lifetime matches the transaction's, rather than lasting until
        // somebody happens to touch this connection again - which for an idle connection is the
        // life of the process.
        settleTransaction(owned, ended.sessionState, ownCall.mark);
        if (owner !== null)
          endTransactionEvent(owner, "committed", { statement: "COMMIT", status: "success", started });
        return NextResponse.json({ status: "committed", message: "Transaction committed" });
      }

      case "rollback": {
        const started = queryEventStart();
        const ended = await endTransaction(target, "rollback", caller);
        if (ended.kind !== "answered") {
          const failure = answering.answer("transaction", ended.error);
          stateAfterFailure = settleFailure(
            owned,
            ownCall,
            owner,
            ended,
            { statement: "ROLLBACK", status: "error", started, ...eventError(connectionScrub, failure) },
            "rolled-back",
          );
          throw failure;
        }
        settleTransaction(owned, ended.sessionState, ownCall.mark);
        if (owner !== null) {
          endTransactionEvent(owner, "rolled-back", { statement: "ROLLBACK", status: "success", started });
        }
        return NextResponse.json({ status: "rolled_back", message: "Transaction rolled back" });
      }

      case "query": {
        // Read and gated above, before the provider: `query` is set whenever the action is "query".
        const { sql, params, unconfirmed } = query as NonNullable<typeof query>;
        const bound = { params };
        const confirmation = unconfirmed ? { confirmation: "unconfirmed" as const } : {};

        // Under governance one `open` event per query action, carrying the text the user submitted
        // (docs/GOVERNANCE.md#query-events).
        const started = queryEventStart();
        const recordStatement = (status: "success" | "error", outcome: { rowCount?: number; error?: unknown }) => {
          if (owner === null) return;
          const failure = outcome.error === undefined ? {} : eventError(connectionScrub, outcome.error);
          recordTransactionStatement(owner, {
            statement: sql,
            status,
            started,
            rowCount: outcome.rowCount,
            ...failure,
          });
        };

        // Several statements run one by one (#1390). Comment-only fragments are dropped first, so
        // a statement with a trailing `-- note` stays one statement on the path below. Never with
        // bound values: they belong to one statement's placeholders. One statement is sent as the
        // splitter read it, as `/api/db/multi-query` sends it: without the comment-only fragment
        // after it and without a script separator line (a lone `/`), which the engine refuses.
        // The splitter reads the grammar the engine's record states; a record that states no SQL text states none, and
        // its text is sent as one statement.
        let statementSql: string = sql;
        let statementStart = 0;
        const grammar = engine.statementGrammar;
        if (bound.params === undefined && grammar !== null) {
          const units = splitExecutionUnits(sql, grammar).filter((unit) => countCodeStatements(unit.sql, grammar) > 0);
          if (units.length > 1) {
            // Each statement runs through the provider host, and the state after them is read through it too
            // (`answerScriptInTransaction`).
            return await answerScriptInTransaction({
              target,
              units,
              options,
              caller,
              scrub: connectionScrub,
              answers: answering,
              owned,
              ownCall,
              owner,
              event: { statement: sql, started },
              confirmation,
            });
          }
          if (units.length === 1) {
            statementSql = units[0].sql;
            statementStart = units[0].start;
          }
        }

        // One statement runs through the provider host, its page held to the host's page budget as on
        // POST /api/db/query, and answers the session state after it (`runInTransaction`).
        const ran = await runInTransaction(
          target,
          {
            statement: statementSql,
            inRequest: (position) => statementStart + position,
            params: bound.params,
            options,
            scrub: connectionScrub,
          },
          caller,
        );
        if (ran.kind !== "answered") {
          // A statement can fail and leave no transaction behind: the provider found its database session ended
          // (TRANSACTION_LOST), or the statement was a COMMIT the server ended in failure. The record goes now, with
          // the transaction's terminal event, so the next request's reconcile does not record it as timed out.
          const failure = answering.answer("execute", ran.error);
          stateAfterFailure = settleFailure(
            owned,
            ownCall,
            owner,
            ran,
            { statement: sql, status: "error", started, ...eventError(connectionScrub, failure) },
            "rolled-back",
          );
          throw failure;
        }
        recordStatement("success", { rowCount: eventRowCount(ran.body.rowCount) });

        // The provider ends its session when the SERVER says the statement ended the
        // transaction: a typed COMMIT or ROLLBACK, or a statement the engine commits implicitly (DDL
        // on an engine that commits it). Reported rather than hidden, because the caller is about to ask for a
        // ROLLBACK that would answer success and undo nothing (SANDBOX said "Changes
        // auto-rolled back" over a committed CREATE TABLE). The record goes with it.
        recordEndFound(settleTransaction(owned, ran.sessionState, ownCall.mark));

        // THE SAME CONJUNCT AS `/api/db/query` (#816), for the same reason and on purpose: the page body is the one
        // `runEditorQuery` answers (`editorPageBody`, src/lib/api/editor-query.ts).
        //
        // This route is not a second-class copy: `use-query-execution.ts` sends a run
        // here whenever a transaction is open or the playground is driving, and that
        // includes a Load More click. `wasLimited` is the limiter saying it rewrote the
        // statement, which is the only thing that makes advancing the bound meaningful:
        // a statement returned untouched runs the same way at every offset, so a control
        // offered on one appends the rows already on screen.
        //
        // `pagination.hasMore` has one meaning wherever it is produced, and it is read
        // outside the grid as well — `lib/export/scope.ts` swings the export dialog's
        // copy on it.
        return NextResponse.json({
          ...ran.body,
          inTransaction: inTransactionAnswer(ran.sessionState),
          ...confirmation,
        });
      }

      case "status": {
        // Never refused because another session holds the transaction: this is the surface that tells
        // a user why the connection is busy and when it comes back, so refusing it would hide the
        // refusal above. (Under governance the caller's OWN transaction whose credential changed is
        // answered with 409 before this, because that is the news it would otherwise hide.) The three
        // booleans are distinguishable on purpose - an open transaction with no live owner record
        // (a restarted process, or a lapsed lease) reports `inTransaction` true with both of the
        // others false, and that state is the one any session is allowed to end.
        // `inTransaction` is null while the session state is unknown, which is neither, and the next read resolves it.
        // While a call of the owner's is in flight or a stopped one still runs it is null whatever the read found: the
        // provider may report the transaction open or closed only because that call has not answered or settled. So it
        // is when the record changed while the read ran, which is then not about it.
        const stateKnown = !readChanged && (owner === null || !callsRunning(owner));
        return NextResponse.json({
          inTransaction: inTransactionAnswer(stateKnown ? sessionState : "unknown"),
          ownedByYou,
          heldByAnotherSession: heldByAnother,
          startedAt: owner ? new Date(owner.startedAt).toISOString() : null,
        });
      }

      default:
        return NextResponse.json(
          { error: `Unknown transaction action: ${action}. Valid: begin, commit, rollback, query, status` },
          { status: 400 },
        );
    }
  } catch (error) {
    const answer = createErrorResponse(error, { route: ROUTE, scrub, logged: answers?.logged(error) === true });
    if (stateAfterFailure === undefined) return answer;
    // As a statement that answered says whether the transaction is still open, so does one that failed: a COMMIT the
    // server refused has usually ended it, and without this the editor would offer COMMIT and ROLLBACK on a
    // transaction that is gone (`handleTransaction` in src/hooks/use-transaction-control.ts).
    return NextResponse.json(
      { ...(await answer.json()), inTransaction: inTransactionAnswer(stateAfterFailure) },
      { status: answer.status },
    );
  } finally {
    if (counted !== undefined) finishOwnerCall(counted);
    releaseSessionCall?.();
  }
}
