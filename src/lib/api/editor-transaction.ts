import type { ExecuteRequest, TransactionAction, TransactionRequest } from "@libredb/provider-sdk/calls";
import { CLEANUP_DEADLINE_MS, checkConsoleFacet } from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import {
  withCallContext,
  type EditorQueryBody,
  EXECUTE_SLACK_MS,
  executeDeadlineFor,
  type ExecuteViews,
  executeViewsFor,
  hostPorts,
} from "@/lib/api/editor-query";
import { notePackageBound, type RequestPosition } from "@/lib/api/package-errors";
import type { RowForm, ValueRows } from "@/lib/api/page-rows";
import { type ConsoleTarget, markedCall, type StatementForm } from "@/lib/api/session-target";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { DatabaseError, markNotSent, StudioOffsetRefusal, waitedSeconds } from "@/lib/db/errors";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { type CallerView, refusalError, stopError } from "@/lib/provider-host/access";
import type { ExecuteRecord, PageRecord, RefusedRecord, TransactionRecord } from "@/lib/provider-host/core/console";
import { hostCore } from "@/lib/provider-host/instance";

/*
 * THE TRANSACTION ROUTE'S CALLS ON THE PROVIDER HOST CORE.
 *
 * The caller facade of `POST /api/db/transaction`, beside `runEditorQuery`: a begin, a COMMIT, a ROLLBACK, the state
 * read and one statement inside the transaction each run on the console target's session (`ConsoleTarget` in
 * ./session-target), a provider package's session, through the host core's
 * transaction or execute call, each call counted on the cache entry its session lives in from its start until it
 * answered, or until the call a stop answered has settled, on the core the process's composition root installed, read
 * before anything else in every call. Each
 * call builds a fresh request and context, so the core freezes nothing a caller holds, and the facade keeps no state:
 * every outcome carries the session state its own call answered, never one kept from an earlier call.
 * A script of several statements inside the transaction runs its units through `openTransactionScript` in
 * src/lib/api/editor-script.ts, whose stopped unit is this module's `UnansweredCall`. Whether a target's
 * session offers the transaction at all is `transactionOffered`, which the route reads before any call.
 *
 * Deadlines. A begin, a COMMIT, a ROLLBACK and a statement wait until `executeDeadlineFor` the target's
 * statement timeout, that timeout plus `EXECUTE_SLACK_MS`, and the state read until `CLEANUP_DEADLINE_MS`, each also ended by the caller's
 * signal. The rollback after a credential change reads the state and rolls back within one allowance of its own,
 * `CREDENTIAL_CHANGE_ROLLBACK_MS`, under a signal of its own and not the caller's: it is Studio's own cleanup, which
 * the caller did not ask for, and the caller's signal may have aborted already.
 *
 * Outcomes. A call is `answered` with its session state; `failed` with the provider's error by reference and the state
 * read at once after it, except a begin's failure, after which nothing is read since the route claims nothing for it;
 * `unanswered` when the host stopped waiting for it, its caller gone or its deadline passed, or could not read what it
 * answered, so its state is unknown and nothing is read after it, with `settled` for when the call itself has settled;
 * and `not-sent` when the host refused it before the call. Each error is this bundle's class, built by the accessor: a
 * stop is outcome unknown, since the call may have reached the database, and a refusal before the call not-sent.
 *
 * A state read after a failure that is itself stopped answers `unknown` and is logged in Studio's own sentence, and
 * one that fails answers `unknown` and is logged by kind and code, never its text, since the call's own error is the
 * one answered. A call that fails after its wait ended is logged by kind and code through the core's late port.
 */

/** Who waits for a transaction call: the request's signal, and the route a late failure is logged under. */
export interface TransactionCaller {
  readonly signal: AbortSignal;
  readonly route: string;
}

/** A call the session answered, with the session state after it. */
export interface AnsweredCall {
  readonly kind: "answered";
  readonly sessionState: SessionState;
}

/** A call the provider failed: its error by reference, and the state read at once after it. */
export interface FailedCall {
  readonly kind: "failed";
  readonly error: unknown;
  readonly sessionState: SessionState;
}

/**
 * A call the host stopped waiting for, or whose answer it could not read: its session state is unknown. `settled`
 * resolves once the call itself has settled, and never rejects: until then it may still change the session.
 * A call whose answer the host could not read has settled already.
 */
export interface UnansweredCall {
  readonly kind: "unanswered";
  readonly error: Error;
  readonly settled: Promise<void>;
}

/** A call the host refused before it was made: the session was not called, and its state is what it was. */
export interface NotSentCall {
  readonly kind: "not-sent";
  readonly error: Error;
}

/** What a begin answers. A begin's failure carries no state: nothing is read after it. */
export type BeginOutcome =
  | (AnsweredCall & { readonly stateReported?: boolean })
  | { readonly kind: "failed"; readonly error: unknown }
  | UnansweredCall
  | NotSentCall;

/** What a COMMIT or a ROLLBACK answers. */
export type EndOutcome = AnsweredCall | FailedCall | UnansweredCall | NotSentCall;

/** What a statement inside the transaction answers: its page's body when it answered. */
export type StatementOutcome<Rows = ValueRows> =
  (AnsweredCall & { readonly body: EditorQueryBody<Rows> }) | FailedCall | UnansweredCall | NotSentCall;

/** One statement inside the transaction: its text, its bound params, its page options and the connection's scrub. */
export interface TransactionStatement<Rows = ValueRows> {
  readonly statement: string;
  /** Where `statement` is a part of the request's own text: the place there a failure's position is answered as. */
  readonly inRequest?: RequestPosition;
  readonly params?: readonly unknown[];
  readonly options: QueryPrepareOptions;
  /** The form the answer holds its rows in (./page-rows). */
  readonly rows: RowForm<Rows>;
  readonly scrub: ProviderTextScrub;
}

/**
 * How long the state read and the rollback of a transaction whose credential changed may take together before the
 * answer goes out (docs/GOVERNANCE.md#per-user-providers).
 */
export const CREDENTIAL_CHANGE_ROLLBACK_MS = 5_000;

/** What the rollback after a credential change answers: the rollback answered, no transaction was held, or neither. */
export type CredentialRollback =
  | { readonly kind: "rolled-back" }
  | { readonly kind: "none-open" }
  | { readonly kind: "unconfirmed"; readonly error: unknown };

/** The words of each statement the transaction calls send, for the deadline sentences. */
const STATEMENT_WORDS: Readonly<Record<Exclude<TransactionAction, "state">, string>> = {
  begin: "BEGIN",
  commit: "COMMIT",
  rollback: "ROLLBACK",
};

/** What a call of each action leaves open when Studio stopped waiting for it. */
const LEFT_OPEN: Readonly<Record<Exclude<TransactionAction, "state">, string>> = {
  begin: "the transaction may be open",
  commit: "the transaction may have been committed or rolled back",
  rollback: "the transaction may still be open",
};

/** The view of a begin, COMMIT or ROLLBACK on `target`, naming the statement and what it may have left. */
function actionView(
  target: ConsoleTarget,
  action: Exclude<TransactionAction, "state">,
  caller: AbortSignal,
): CallerView {
  return {
    caller,
    deadlineSentence: `The ${STATEMENT_WORDS[action]} did not answer within the statement timeout of ${waitedSeconds(target.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it, and ${LEFT_OPEN[action]}.`,
  };
}

/** The view of a state read for `caller`. */
function stateView(caller: AbortSignal): CallerView {
  return {
    caller,
    deadlineSentence: `The transaction state read did not answer within ${waitedSeconds(CLEANUP_DEADLINE_MS)}, so Studio stopped waiting for it.`,
  };
}

/** The view of the rollback after a credential change, whose allowance is its own. */
const CREDENTIAL_VIEW_SENTENCE = `The rollback after a credential change did not answer within ${waitedSeconds(CREDENTIAL_CHANGE_ROLLBACK_MS)}, so Studio stopped waiting for it.`;

/** A refused record's outcome: not-sent before the call, unanswered once the provider was called. */
function refusedOutcome(record: RefusedRecord, view: CallerView): UnansweredCall | NotSentCall {
  const error = refusalError(record, view);
  return record.called ? { kind: "unanswered", error, settled: Promise.resolve() } : { kind: "not-sent", error };
}

/**
 * One transaction call on `target`'s session through the installed core, read before anything else of the call, with a
 * fresh request and a context of the target's environment, counted on the target's entry (`markedCall`).
 */
function transactionOn(
  target: ConsoleTarget,
  request: TransactionRequest,
  deadline: number,
  signal: AbortSignal,
  route: string,
): Promise<TransactionRecord> {
  const core = hostCore();
  return markedCall(target, () =>
    withCallContext(deadline, signal, target, (ctx) =>
      core.transactionCall(target.session, request, ctx, hostPorts(route)),
    ),
  );
}

/** A state read, or the error of a read the host stopped waiting for or refused before the call. */
type StateRead =
  { readonly kind: "read"; readonly sessionState: SessionState } | { readonly kind: "unread"; readonly error: Error };

/**
 * Reads the session state of `target` until `deadline` under `signal`.
 *
 * @throws The provider's error by reference, or a host defect for an answer the host could not read.
 */
async function readState(
  target: ConsoleTarget,
  deadline: number,
  signal: AbortSignal,
  view: CallerView,
  route: string,
): Promise<StateRead> {
  const record = await transactionOn(target, { action: "state" }, deadline, signal, route);
  if (record.kind === "answered") return { kind: "read", sessionState: record.sessionState };
  if (record.kind === "stopped") return { kind: "unread", error: stopError(record.reason, view) };
  const error = refusalError(record, view);
  if (record.called) throw error;
  return { kind: "unread", error };
}

/**
 * The session state of `target` now, read through the host core under the cleanup deadline from `now` and the
 * caller's signal. A read the host stopped waiting for, or refused before the call, answers `unknown`, logged in
 * Studio's own sentence by kind and code.
 *
 * @throws The provider's error by reference, or a host defect for an answer the host could not read.
 */
export async function readTransactionState(
  target: ConsoleTarget,
  caller: TransactionCaller,
  now: number = Date.now(),
): Promise<SessionState> {
  const read = await readState(
    target,
    now + CLEANUP_DEADLINE_MS,
    caller.signal,
    stateView(caller.signal),
    caller.route,
  );
  if (read.kind === "read") return read.sessionState;
  logger.warn(read.error.message, { route: caller.route, kind: errorKind(read.error), code: errorCode(read.error) });
  return "unknown";
}

/**
 * The session state of `target` read as `readTransactionState` reads it, answering `unknown` for a read that fails,
 * logged by kind and code and never its text: the state read after a provider's failure, whose own error is the one
 * answered, and the read of the route's timeout watch. It never rejects.
 */
export async function readTransactionStateOrUnknown(
  target: ConsoleTarget,
  caller: TransactionCaller,
): Promise<SessionState> {
  try {
    return await readTransactionState(target, caller);
  } catch (failure) {
    logger.warn("A transaction state read failed, so the state is unknown", {
      route: caller.route,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
    return "unknown";
  }
}

/** Opens a transaction on `target`'s session, asking the server to report its state when `requireReportedState`. */
export async function beginInTransaction(
  target: ConsoleTarget,
  requireReportedState: boolean,
  caller: TransactionCaller,
  now: number = Date.now(),
): Promise<BeginOutcome> {
  const view = actionView(target, "begin", caller.signal);
  let record: TransactionRecord;
  try {
    record = await transactionOn(
      target,
      { action: "begin", ...(requireReportedState ? { requireReportedState: true as const } : {}) },
      executeDeadlineFor(target.timeout(), now),
      caller.signal,
      caller.route,
    );
  } catch (error) {
    return { kind: "failed", error };
  }
  if (record.kind === "refused") return refusedOutcome(record, view);
  if (record.kind === "stopped") {
    return { kind: "unanswered", error: stopError(record.reason, view), settled: record.settled };
  }
  return record;
}

/** Ends the transaction on `target`'s session with a COMMIT or a ROLLBACK. */
export async function endTransaction(
  target: ConsoleTarget,
  action: "commit" | "rollback",
  caller: TransactionCaller,
  now: number = Date.now(),
): Promise<EndOutcome> {
  const view = actionView(target, action, caller.signal);
  let record: TransactionRecord;
  try {
    record = await transactionOn(
      target,
      { action },
      executeDeadlineFor(target.timeout(), now),
      caller.signal,
      caller.route,
    );
  } catch (error) {
    return { kind: "failed", error, sessionState: await readTransactionStateOrUnknown(target, caller) };
  }
  if (record.kind === "refused") return refusedOutcome(record, view);
  if (record.kind === "stopped") {
    return { kind: "unanswered", error: stopError(record.reason, view), settled: record.settled };
  }
  return { kind: "answered", sessionState: record.sessionState };
}

/**
 * Runs one statement inside the transaction on `target`'s session and answers its first result set's page, as
 * `runEditorQuery` answers it: on the statement form the target states, within the host's budgets of large pages, the
 * body the form builds, with the session state the statement answered, the call counted on the
 * target's entry from its start until its body was built, or until the call a stop answered has settled. The statement
 * sent is the form's: on a provider package's engine whose record states `paging`, the one Studio wrote its page into,
 * whose failure that points into the bound says so (`notePackageBound`); a non-zero offset on a statement Studio did not
 * write a page into, which the target refuses as `StudioOffsetRefusal` when it builds the form, is answered not-sent
 * before anything is sent, and any other refusal of Studio's while it builds the form, such as the limiter's
 * `QueryError` for a statement that ends in more clauses than it reads, is a failed statement marked not-sent, with the
 * session state read after it. A host defect
 * there stays a rejection.
 */
export async function runInTransaction<Rows>(
  target: ConsoleTarget,
  run: TransactionStatement<Rows>,
  caller: TransactionCaller,
  now: number = Date.now(),
): Promise<StatementOutcome<Rows>> {
  const core = hostCore();
  const views = executeViewsFor(target.timeout(), caller.signal);
  let form: StatementForm<Rows>;
  try {
    const { statement, options, rows, scrub } = run;
    form = target.statement({ statement, options, rows, scrub, route: caller.route });
  } catch (error) {
    // Refused before anything was sent: a non-zero offset on a statement Studio did not write a page into.
    if (error instanceof StudioOffsetRefusal) return { kind: "not-sent", error };
    // Studio's refusal to write the statement's bound, nothing sent: a failed statement.
    if (!(error instanceof DatabaseError)) throw error;
    markNotSent(error);
    return { kind: "failed", error, sessionState: await readTransactionStateOrUnknown(target, caller) };
  }
  const request: ExecuteRequest = {
    statement: form.statement,
    page: form.page,
    ...(run.params === undefined ? {} : { params: [...run.params] }),
    transaction: true,
  };
  target.started();
  let record: ExecuteRecord | undefined;
  try {
    try {
      record = await withCallContext(executeDeadlineFor(target.timeout(), now), caller.signal, target, (ctx) =>
        core.executeCall(form.session, request, ctx, form.pumpLimits, hostPorts(caller.route)),
      );
      // The package makes each of the page's JSON texts as the body walks them, so it can fail here too.
      return answeredStatement(record, form.body, views);
    } catch (error) {
      // An error that names the bound Studio wrote says so; a statement sent as written gets no note.
      const noted = notePackageBound(error, run.statement, form.statement, run.inRequest);
      return { kind: "failed", error: noted, sessionState: await readTransactionStateOrUnknown(target, caller) };
    }
  } finally {
    target.ended(record);
  }
}

/** The outcome of a statement inside the transaction whose execute answered `record`, its page's body by `body`. */
function answeredStatement<Rows>(
  record: ExecuteRecord,
  body: (record: PageRecord) => { readonly body: EditorQueryBody<Rows> },
  views: ExecuteViews,
): StatementOutcome<Rows> {
  if (record.kind === "refused") return refusedOutcome(record, views.view);
  if (record.kind === "stopped") {
    return { kind: "unanswered", error: stopError(record.reason, views.stopView(record)), settled: record.settled };
  }
  // Present on every page of a statement sent with `transaction`.
  const sessionState = record.sessionState as SessionState;
  return { kind: "answered", body: body(record).body, sessionState };
}

/**
 * Rolls back the transaction `target`'s session holds after its owner's credential changed: the state read, then the rollback
 * when the state is `in-transaction` or `unknown`, both within `CREDENTIAL_CHANGE_ROLLBACK_MS` from `now` under a
 * signal of the allowance's own. A rollback that answered is `rolled-back`, a session that held none `none-open`, and
 * every other end `unconfirmed` with its error: the provider's by reference, or this bundle's class for a stop or a
 * refusal, named by the allowance.
 */
export async function rollBackAfterCredentialChange(
  target: ConsoleTarget,
  route: string,
  now: number = Date.now(),
): Promise<CredentialRollback> {
  const deadline = now + CREDENTIAL_CHANGE_ROLLBACK_MS;
  // Studio's own signal, which only the allowance ends.
  const own = new AbortController().signal;
  const view: CallerView = { caller: own, deadlineSentence: CREDENTIAL_VIEW_SENTENCE };
  try {
    const read = await readState(target, deadline, own, view, route);
    if (read.kind === "read" && read.sessionState === "not-in-transaction") return { kind: "none-open" };
    const record = await transactionOn(target, { action: "rollback" }, deadline, own, route);
    if (record.kind === "answered") return { kind: "rolled-back" };
    if (record.kind === "stopped") return { kind: "unconfirmed", error: stopError(record.reason, view) };
    return { kind: "unconfirmed", error: refusalError(record, view) };
  } catch (error) {
    return { kind: "unconfirmed", error };
  }
}

/**
 * Whether `target`'s session offers `console.transaction`, read from its calls as the host core reads them
 * (`checkConsoleFacet`): a provider package's session as its open answered them. The transaction route answers its one
 * refusal where
 * it does not, before any call, and the rollback after a credential change finds no transaction there.
 */
export function transactionOffered(target: ConsoleTarget): boolean {
  return checkConsoleFacet(target.session.calls, "transaction").length === 0;
}

/** The `inTransaction` an answer carries for `state`: `null` when the state is unknown, which is neither. */
export function inTransactionAnswer(state: SessionState): boolean | null {
  if (state === "unknown") return null;
  return state === "in-transaction";
}
