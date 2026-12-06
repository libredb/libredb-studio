import {
  CLEANUP_DEADLINE_MS,
  type CallContext,
  type Column,
  checkConsoleFacet,
  cleanupContext,
  deadlineSignal,
  type EndScopeAnswer,
  type EnvReader,
  type SocketEgress,
  envReader,
  type ExecuteRequest,
  type PageBound,
  type Warning,
} from "@libredb/provider-sdk/calls";
import { callStudioVersion } from "@/lib/app-version";
import { firstResultSet } from "@/lib/api/first-result-set";
import { notePackageBound, packageWarnings } from "@/lib/api/package-errors";
import { packageRows } from "@/lib/api/package-rows";
import { packageColumnChannels } from "@/lib/api/package-result-columns";
import type { ConsoleTarget } from "@/lib/api/session-target";
import { pageOfProbe, pageOptionError } from "@/lib/api/page-probe";
import { connectBudgetFor, openDeadlineSentence } from "@/lib/db/connect-budget";
import { consoleTextOverLimit, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { errorCode, errorKind } from "@/lib/db/error-record";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { QueryCancelledError, waitedSeconds } from "@/lib/db/errors";
import { type ProviderTextScrub, scrubProviderWarnings, withScrubbedWarnings } from "@/lib/db/operations/provider-text";
import {
  DEFAULT_QUERY_TIMEOUT,
  type DatabaseProvider,
  newQueryCallScope,
  type QueryPrepareOptions,
} from "@/lib/db/types";
import { QUERY_TIMEOUT_REFUSAL, validQueryTimeout } from "@/lib/db/statement-timeout";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import { type CallerView, openStopError, refusalError, stopError } from "@/lib/provider-host/access";
import type {
  CancelRecord,
  ConsoleSession,
  EndScopeRecord,
  ExecuteRecord,
  HostCallPorts,
  PageRecord,
  StoppedRecord,
} from "@/lib/provider-host/core/console";
import type { HostCore } from "@/lib/provider-host/core/host-core";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { hostCore } from "@/lib/provider-host/instance";
import type { AnsweredRun } from "@/lib/provider-host/legacy-bridge";
import type { DatabaseType, QueryPagination, QueryResult, QueryWarning } from "@/lib/types";

/*
 * THE EDITOR QUERY'S PROVIDER-FACING STEPS, WITH NO NEXT IN THEM.
 *
 * Two callers run one statement through these two steps, in this order: `POST /api/db/query`
 * (`src/app/api/db/query/route.ts`) and the VS Code extension's backend child, whose `query/run`
 * re-does what the route does for one statement. `checkEditorQuery` holds the checks that run before
 * any provider resolves; `runEditorQuery` takes what the caller already opened under its posture and
 * catalog, a console target (`ConsoleTarget` in ./session-target): a legacy provider's, or a provider
 * package's session's, and runs it.
 *
 * What stays with each caller is what only that caller has: the session guard and rate limit, seed
 * resolution, the `sql` and `queryId` field checks, bound params, EXPLAIN, the `database` key-space
 * override, the admission gate, query events, how the provider is resolved, and how an error is
 * answered.
 */

/**
 * What `checkEditorQuery` reads: the statement as sent, the record of the engine whose console text bound applies, the
 * connection's statement timeout, and the page bounds as sent. The statement is `unknown` because the route hands over
 * its body field unchecked; the caller still owns the `sql` and `queryId` field checks. The statement timeout is the
 * connection's own `queryTimeout`, which an inline connection carries unchecked.
 */
export interface EditorQueryRequest {
  statement: unknown;
  /**
   * The server catalog's record of the connection's engine, whose statement language row states the console text bound
   * that applies, or none (`EngineRecord.statementLanguageRow`), for a legacy engine and a package's alike.
   */
  engine: EngineRecord;
  options: unknown;
  queryTimeout: unknown;
}

/** A request refused before any provider resolves, with the status and sentence the route answers. */
export interface EditorQueryRefusal {
  status: 400 | 413;
  error: string;
}

/** The longest a timer waits on Node.js, which runs a longer one after one millisecond. */
const TIMER_MAX_MS = 2_147_483_647;

/**
 * Why a connection's statement timeout `value` is refused, or null when the host can wait on it: the one rule and
 * sentence of src/lib/db/statement-timeout.ts, refused by name here because the host's deadline is computed from it (a
 * value that is not a whole number of milliseconds made that deadline NaN, and every query answered 500). Read by
 * `checkEditorQuery`, by `POST /api/db/multi-query`, whose units each wait on it, and by `POST /api/db/profile`, whose
 * reads each wait on it.
 */
export function queryTimeoutError(value: unknown): string | null {
  return validQueryTimeout(value) ? null : QUERY_TIMEOUT_REFUSAL;
}

/**
 * Why this request is refused, or null when no check refuses it: the page bounds first, then the connection's
 * statement timeout, then the console text bound the engine's statement language row states, where it states one.
 * Null does not mean the request can run: only an engine with a text bound has its statement held to a string here, so
 * a new caller checks that the statement and the `queryId` are strings itself before it calls `runEditorQuery`. The
 * route checks that `sql` is present and is a string, and that `queryId` is a string, before it calls this.
 */
export function checkEditorQuery(request: EditorQueryRequest): EditorQueryRefusal | null {
  const optionError = pageOptionError(request.options);
  if (optionError !== null) return { status: 400, error: optionError };
  const timeoutError = queryTimeoutError(request.queryTimeout);
  if (timeoutError !== null) return { status: 400, error: timeoutError };

  // An engine whose statement language row states a console text bound is held to it here, before the bound
  // parameters, the provider and the statement cache are reached, so an oversize text opens no socket. The answer
  // names the size and the bound and never repeats the text. The bound is read from the engine's record, after the
  // JSON has been parsed: a streamed bound on the request itself would change every engine and is a separate decision.
  const textLimit = rowTextByteLimit(request.engine.statementLanguageRow);
  if (textLimit !== undefined) {
    if (typeof request.statement !== "string") return { status: 400, error: "sql must be a string" };
    const over = consoleTextOverLimit(request.statement, textLimit);
    if (over !== undefined) return { status: 413, error: over };
  }
  return null;
}

/** One run of a statement that `checkEditorQuery` passed, on the console target the caller opened (`ConsoleTarget`). */
export interface EditorQueryRun {
  /** The text that runs: the route's EXPLAIN-built one, or the caller's own. */
  statement: string;
  /**
   * `true` where Studio composed `statement`, the query route's plan statement its explain strategy built: on a provider
   * package's session it is sent exactly as composed, as an every-row call with no page written into it and no next page
   * offered, and a non-zero offset is refused before anything is sent (`composedStatement` in ./session-target). A
   * legacy provider's statement form does not read it: its bridge prepares the statement as its provider always has.
   * Set by code only, never from a request field.
   */
  composed?: true;
  /**
   * `true` where `statement` is the caller's own, sent with the execute request field `plan` for its plan, which the
   * session's execute plans without running it: on a provider package's session it is sent as written, as a composed
   * statement is (`composedStatement` in ./session-target), with `plan` beside it. A session whose execute does not
   * honour `plan`, a legacy provider's bridge among them, is refused it by the host core before anything is sent. Set by
   * code only, never from a request field.
   */
  plan?: true;
  /** The page bounds, already passed by `checkEditorQuery`. */
  options: QueryPrepareOptions;
  /** Bound params, bound to `statement` as written. */
  params?: unknown[];
  /** The id a provider tracks the run under and a cancel names it by. */
  queryId?: string;
  /** Aborted when the caller goes away; the run is then cancelled under `queryId`. */
  signal: AbortSignal;
  /** The label a failed cancel is logged under. */
  route: string;
  /**
   * The core scrub of the connection the provider was built from (`connectionTextScrub` of the connection of any
   * engine on the query route, `providerTextScrub(connection, "any")` of the connection of any engine in the VS Code
   * extension's child): a warning field that holds one of its credential forms is answered as `PROVIDER_TEXT_WITHHELD`. Required,
   * so each caller holds it.
   */
  scrub: ProviderTextScrub;
}

/** The answer's body: the first result set's page, with `pagination` always present. */
export interface EditorQueryBody extends Omit<QueryResult, "resultSets" | "pagination"> {
  openTransaction?: "rolled-back";
  pagination: QueryPagination;
}

/** The body, and how many result sets the text produced, which the body itself does not carry. */
export interface EditorQueryAnswer {
  body: EditorQueryBody;
  resultSetCount: number;
}

/**
 * How long after the statement timeout the host still waits: the engine's own timeout answer arrives within it, so
 * today's timeout answer wins wherever the engine answers in time. The end of the run's scope comes after the run,
 * under a cleanup deadline of its own (`CLEANUP_DEADLINE_MS`).
 */
export const EXECUTE_SLACK_MS = 10_000;

/** A legacy provider reads no declared environment, so its calls get a reader of none. */
const NO_ENVIRONMENT = envReader([], () => undefined);

/** The statement timeout `provider` was built with: the connection's own, or Studio's default. */
export function statementTimeout(provider: Pick<DatabaseProvider, "config">): number {
  return provider.config.queryTimeout ?? DEFAULT_QUERY_TIMEOUT;
}

/**
 * When the execute call of a run that starts at `now` on `provider` must have answered: the statement timeout plus
 * `EXECUTE_SLACK_MS`, capped at the longest a timer waits.
 */
export function executeDeadline(provider: Pick<DatabaseProvider, "config">, now: number): number {
  return executeDeadlineFor(statementTimeout(provider), now);
}

/**
 * When the execute call of a run that starts at `now` under the statement timeout `timeout` must have answered: the
 * body of `executeDeadline`, which `runEditorQuery`, the transaction calls and the script inside a transaction read
 * for their console target's timeout, and the object tree's reads for their target's timeout
 * (src/lib/api/object-tree.ts).
 */
export function executeDeadlineFor(timeout: number, now: number): number {
  return now + Math.min(timeout + EXECUTE_SLACK_MS, TIMER_MAX_MS);
}

/**
 * Resolves an editor call's provider through `open`, waiting for it at most its engine's connect budget from `now`
 * (`connectBudgetFor`, src/lib/db/connect-budget.ts) or until `caller` aborts (docs/providers/CONTRACT.md, clauses
 * C-44, C-51 and M-51). The budget is the engine's own connect bound plus 10 s for its connect failure to arrive, so a
 * provider that bounds its connect answers in its own words, as `EXECUTE_SLACK_MS` lets the engine's own timeout win.
 * `open` is handed the call's open wait, which the caller passes to `getOrCreateProvider`, so the call stops waiting
 * while the open goes on for every other caller and admits itself. A rejection with the wait's own reason answers this
 * bundle's class (`openStopError`): `QueryCancelledError` when the caller left, `StudioTimeoutRefusal` naming the
 * engine's budget when the allowance ended, both not-sent. Any other failure of the open passes as the same object,
 * and an opener that answers despite its wait is answered as it is. The open's own deadline, the same budget from the
 * open's start (clause C-55), answers the same class and sentence. The execute keeps its own deadline, which starts
 * once the provider resolved.
 */
export function openWithinCall<T>(
  caller: AbortSignal,
  type: DatabaseType,
  open: (wait: OpenWait) => Promise<T>,
  now: number = Date.now(),
): Promise<T> {
  return openWithinBudget(caller, connectBudgetFor(type), open, now);
}

/**
 * `openWithinCall` with the allowance `budget` in milliseconds rather than read by type: the query route reads every
 * engine's budget from its record (`packageConnectBudget`), a legacy engine's being the one `connectBudgetFor` reads.
 */
export async function openWithinBudget<T>(
  caller: AbortSignal,
  budget: number,
  open: (wait: OpenWait) => Promise<T>,
  now: number = Date.now(),
): Promise<T> {
  const wait: OpenWait = { signal: deadlineSignal(now + budget, caller) };
  try {
    return await open(wait);
  } catch (error) {
    if (wait.signal.aborted && error === wait.signal.reason) {
      throw openStopError(error, { caller, deadlineSentence: openDeadlineSentence(budget) });
    }
    throw error;
  }
}

/** The page a request asks for, as the contract states it: every row, or a limit and an offset. */
export function pageBound(options: QueryPrepareOptions): PageBound {
  if (options.unlimited === true) return { unlimited: true };
  return { limit: options.limit ?? DEFAULT_QUERY_LIMIT, offset: options.offset ?? 0 };
}

/**
 * Where the host core hands what a call no longer waits for, logged under `route`: a failure after the caller left,
 * and a failed cancel, each by its kind and code and never its text, which can carry a server's words. Once the run's
 * cancel was sent (`cancelSent`), a `QueryCancelledError` after it is the run's expected end and is not logged.
 */
export function hostPorts(route: string, cancelSent: () => boolean = () => false): HostCallPorts {
  return {
    late: (failure) => {
      if (failure instanceof QueryCancelledError && cancelSent()) return;
      logger.warn("A statement Studio stopped waiting for failed afterwards", {
        route,
        kind: errorKind(failure),
        code: errorCode(failure),
      });
    },
    cancelFailed: (failure) =>
      logger.warn("The cancel sent after the request was aborted failed", {
        route,
        kind: errorKind(failure),
        code: errorCode(failure),
      }),
  };
}

/**
 * A call's context on a wait the caller already holds: `deadline`, and `signal` itself, by reference, so a caller that
 * holds a deadline signal of its own keeps one deadline and no second timer races it. `env` is the environment the
 * session's calls are given: none for a legacy provider, the declared one for a provider package's session;
 * `socketEgress`, by reference where it is given, the socket egress service of a provider package's session, which a
 * legacy provider's calls carry none of; and `studioVersion`, Studio's version read when the context is built, where
 * the build reports one (`callStudioVersion`).
 */
export function contextOn(
  deadline: number,
  signal: AbortSignal,
  env: EnvReader = NO_ENVIRONMENT,
  socketEgress?: SocketEgress,
): CallContext {
  const studioVersion = callStudioVersion();
  return {
    deadline,
    signal,
    env,
    ...(socketEgress !== undefined && { socketEgress }),
    ...(studioVersion !== undefined && { studioVersion }),
  };
}

/**
 * A call's context: `deadline`, and a signal that aborts at it or when `caller` aborts first; `env`, `socketEgress` and
 * `studioVersion` as `contextOn`.
 */
export function callContext(
  deadline: number,
  caller: AbortSignal,
  env: EnvReader = NO_ENVIRONMENT,
  socketEgress?: SocketEgress,
): CallContext {
  return contextOn(deadline, deadlineSignal(deadline, caller), env, socketEgress);
}

/*
 * THE EDITOR QUERY ON THE PROVIDER HOST CORE (docs/providers/CONTRACT.md, clauses C-48 to C-51 and C-60).
 *
 * `runEditorQuery` is the caller facade: it answers today's body for the console target the caller opened, while the
 * run goes through the host core's execute call, on the legacy bridge for a legacy provider and on the session itself
 * for a provider package's, as the target's statement form states it, the entry that holds that session counting the
 * run while its call runs. The core is the one the process's
 * composition root installed (`hostCore`, src/lib/provider-host/instance.ts, clause C-52), read before anything else,
 * so a call made before the install fails by name and this bundle holds no copy of the core's calls; the ports and the
 * accessor that read this bundle's classes stay this bundle's, built per call. It builds a fresh request and
 * context for each call, so the core freezes nothing a caller holds; the core checks the call before it is made,
 * waits for it until its deadline or the caller's going, and pumps its first result within the 32 MiB page budget
 * with a turn of the event loop before every pull. A page that needs more than one batch waits for the core's one
 * large-page slot (clause C-53), and the facade releases the page record once it has built the answer body, in a
 * `finally`, so the next large page waits for no more than that. A page whose wait for the slot its deadline ended
 * answers `StudioTimeoutRefusal` in a sentence naming that wait, outcome unknown, since the statement ran (clause C-54),
 * a page whose reading its deadline ended answers it in a sentence saying the statement answered, and a run whose
 * closing of its other results its deadline ended, after its page was read, in a sentence saying so (clause C-48).
 * The accessor turns each record the core answers into this bundle's own error class.
 *
 * A caller that goes while the statement runs is answered at once, and the core sends the run's cancel; the
 * statement's own end is handled late, logged by kind and code when it fails, unless it is the provider's cancellation
 * answer to that cancel. A provider that never answers is cut at the deadline, `StudioTimeoutRefusal`, answered 504.
 *
 * The run's scope is the facade's: it mints one for a session that offers `console.endScope`, sends it with the execute,
 * and ends it through the core's endScope call after the run, under the cleanup deadline (see the D74 and D87 note
 * above `runEditorQuery`).
 *
 * A script of `POST /api/db/multi-query` runs its units through a facade of its own, `openEditorScript` in
 * src/lib/api/editor-script.ts (clause C-83), which reads this module's deadline, views, ports and scope end.
 */

/** How the accessor reads an execute's records: the view of the call, and the view of a stop by the wait it ended. */
export interface ExecuteViews {
  readonly view: CallerView;
  readonly stopView: (record: StoppedRecord) => CallerView;
}

/** The views of an execute on `provider` for `caller`, each naming the statement timeout and the host's slack. */
export function executeViews(provider: Pick<DatabaseProvider, "config">, caller: AbortSignal): ExecuteViews {
  return executeViewsFor(statementTimeout(provider), caller);
}

/**
 * The views of an execute under the statement timeout `timeout` for `caller`: the body of `executeViews`, which the
 * facades read with their console target's timeout.
 */
export function executeViewsFor(timeout: number, caller: AbortSignal): ExecuteViews {
  const view: CallerView = {
    caller,
    deadlineSentence: `The statement did not answer within its timeout of ${waitedSeconds(timeout)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
  };
  // The statement answered, but its page waited for the core's large-page slot until the deadline (clause C-54).
  const slotView: CallerView = {
    caller,
    deadlineSentence: `The statement answered, but its page waited for another large page to be answered past its timeout of ${waitedSeconds(timeout)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more, so Studio stopped waiting for it.`,
  };
  // The statement answered, but its page was still being read at the deadline (clause C-48).
  const pageView: CallerView = {
    caller,
    deadlineSentence: `The statement answered, but Studio did not finish reading its page within its timeout of ${waitedSeconds(timeout)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more, so it stopped waiting for it.`,
  };
  // The statement answered and its page was read, but its other results were still being closed (clause C-48).
  const otherResultsView: CallerView = {
    caller,
    deadlineSentence: `The statement answered and Studio read its page, but closing its other results did not finish within its timeout of ${waitedSeconds(timeout)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more, so Studio stopped waiting for them.`,
  };
  const stopViews: Readonly<Record<NonNullable<StoppedRecord["waitingFor"]>, CallerView>> = {
    "large-page-slot": slotView,
    page: pageView,
    "other-results": otherResultsView,
  };
  return { view, stopView: (record) => (record.waitingFor === undefined ? view : stopViews[record.waitingFor]) };
}

/**
 * The answer body of the page `record` holds, built from what the bridged execute that answered left (`answeredRun`),
 * its warnings through `scrub`; the record is released once, in a `finally`, whether or not the body was built. The
 * run's `openTransaction` is not the page's: `runEditorQuery` appends it from the end of the run's scope.
 */
export function editorPageBody(
  record: PageRecord,
  answeredRun: () => AnsweredRun,
  scrub: ProviderTextScrub,
): EditorQueryAnswer {
  try {
    const { prepared, result } = answeredRun();
    // The page the host pumped holds the rows that fit the page's row limit and its 32 MiB; the answer is the legacy
    // rows themselves, as the provider returned them, by that count.
    const pumped = result.rows.slice(0, record.page.rows.length);
    // A page the host cut by bytes ends before the rows ran out.
    const byteCut = record.page.end === "byte-limit";

    // PAGE TWO IS ONLY OFFERED FOR A BOUND THIS LAYER APPLIED (#816).
    //
    // `wasLimited` is the limiter saying it rewrote the statement, and it is the only
    // thing that makes advancing the bound meaningful: a statement returned untouched
    // (one carrying the user's own `LIMIT 50`, or a ClickHouse query whose trailing
    // `FORMAT`/`SETTINGS` clause the limiter declines to cut into) runs the same way at
    // every offset. Without this conjunct such a statement, answering with exactly
    // `prepared.limit` rows, offered a Load More whose click re-ran it unchanged and
    // appended the rows already on screen, which the user cannot tell from new ones.
    //
    // One rule, per statement, with no branching on database type: if the bound is ours,
    // pagination is offered; if it is the user's, or the statement could not be
    // rewritten, it is not.
    //
    // The probe row is the proof (#1440): more than `prepared.limit` rows came back, so a next
    // page exists, and the page itself is cut back to the limit asked for. A page the host cut
    // by bytes under a bound this layer wrote has a next page too, which the client reads from
    // its offset plus the rows answered, so it continues after the page's last row.
    const probed = pageOfProbe(prepared, pumped);
    const hasMore = probed.hasMore || (byteCut && prepared.wasLimited);
    const pageRows = probed.rows;
    const answered = firstResultSet(withScrubbedWarnings(scrub, result));
    return {
      body: {
        ...answered,
        // The probe row is not part of the answer, nor are the rows past a byte cut, so the count that names the rows
        // is the page's.
        ...((hasMore || byteCut) && { rowCount: pageRows.length }),
        // NaN and the infinities as words: `JSON.stringify` would write each as null, which
        // the grid and every export then show as SQL NULL (`src/lib/non-finite.ts`).
        rows: rowsWithNonFiniteWords(pageRows),
        pagination: {
          limit: prepared.limit,
          offset: prepared.offset,
          hasMore,
          totalReturned: pageRows.length,
          // A bound the PROVIDER applied is reported too (#1085, section 5.4). A provider that cuts
          // its own result, as the Prometheus provider cuts a vector at its series cap, says so on
          // the result's own `pagination`, and the badge this field drives says "Studio bounded this
          // result", which is as true of that bound as of the limiter's, and as true of a page the host
          // cut by bytes. Only a `true` crosses, so a provider cannot clear a filled bound this layer
          // applied. A short page does not show the limiter badge; `hasMore` above stays on
          // `prepared.wasLimited`, because an offset can only advance a bound this layer wrote.
          wasLimited: hasMore || byteCut || result.pagination?.wasLimited === true,
        },
      },
      resultSetCount: result.resultSets?.length ?? 1,
    };
  } finally {
    record.release();
  }
}

/*
 * A SINGLE STATEMENT CAN LEAVE A TRANSACTION OPEN, SO THE RUN ENDS ITS SCOPE (D74, D87;
 * docs/providers/CONTRACT.md, clause C-60).
 *
 * MEASURED 2026-09-15 against PostgreSQL 18.4 through the query route with the real
 * provider and the real process-wide cache: a lone `BEGIN` answered 200 and released
 * its pooled client in status `T`, and the next request on the same cached provider,
 * which is any other signed-in user of that stored connection, ran its `CREATE TABLE`
 * inside that stranger's transaction, answered 200, and an independent reader saw no
 * such table. Driven the other way the loss is loud: a `BEGIN` followed by a statement
 * naming a missing relation leaves the client in `E` and the next request answers 500.
 *
 * Ending the run's transaction was tried once before and REVERTED, because the ender named
 * one shared pointer: it rolled back whichever client anybody had recorded last, which
 * cost a concurrent `/api/db/multi-query` script its committed `CREATE TABLE` and an
 * interactive `POST /api/db/transaction` session its own. D87 fixed that in the
 * provider, where the borrowed client is in scope, and the `scope` minted here is what
 * names this run's own session: nothing this run did not run on can be ended.
 *
 * The scope is minted only for a session that offers `console.endScope`, since the host refuses
 * a scope to any other (clause C-9), and it is ended through the host core's endScope call
 * after the run, under a cleanup context of its own that the caller's leaving does not end: on
 * every path the statement may have run on, the failing one included, since the statement
 * that poisons a client is usually the one that threw. A run refused before its call ran
 * nothing and ends nothing; a run Studio stopped waiting for is ended once its call settled,
 * and that end's failure is logged, since its answer has already gone.
 */

/** Studio's sentence for an end of a run's scope its cleanup deadline stopped. */
const END_SCOPE_DEADLINE_SENTENCE = `Ending the transaction this request may have left open did not answer within ${waitedSeconds(CLEANUP_DEADLINE_MS)}, so Studio stopped waiting for it.`;

/**
 * The late handler of every end of a run's scope, logged under `route`: a failure of the end after Studio stopped
 * waiting for it, or the end of a stopped run's scope that failed or was stopped, by its kind and code and never its
 * text, which can carry a server's words.
 */
export function lateScopeEnd(route: string): (failure: unknown) => void {
  return (failure) =>
    logger.warn("Ending the transaction a run Studio stopped waiting for may have left open failed", {
      route,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
}

/**
 * Ends `scope` on `session` through the host core's endScope call, under a cleanup context of its own with `env`, the
 * environment the session's calls are given, `socketEgress`, its socket egress service where it has one, and Studio's
 * version where the build reports one.
 */
function endScopeRecord(
  core: HostCore,
  session: ConsoleSession,
  scope: string,
  route: string,
  env: EnvReader = NO_ENVIRONMENT,
  socketEgress?: SocketEgress,
): Promise<EndScopeRecord> {
  return core.endScopeCall(session, { scope }, cleanupContext(env, socketEgress, callStudioVersion()), {
    late: lateScopeEnd(route),
  });
}

/**
 * The outcome an end of a run's scope answered.
 *
 * @throws The provider's error by reference; `StudioTimeoutRefusal` naming the end when its cleanup deadline stopped
 * it, outcome unknown; a host defect for a refusal.
 */
function endedScope(record: EndScopeRecord, caller: AbortSignal): EndScopeAnswer["openTransaction"] {
  const view: CallerView = { caller, deadlineSentence: END_SCOPE_DEADLINE_SENTENCE };
  if (record.kind === "answered") return record.openTransaction;
  if (record.kind === "stopped") throw stopError(record.reason, view);
  throw refusalError(record, view);
}

/**
 * Ends the run's `scope`, when it has one, and answers the outcome; see `endedScope` for what it throws. `env` is the
 * environment the session's calls are given, a provider package's declared one for its session, and `socketEgress` its
 * socket egress service where it has one.
 */
async function endRunScope(
  core: HostCore,
  session: ConsoleSession,
  scope: string | undefined,
  run: Pick<EditorQueryRun, "route" | "signal">,
  env: EnvReader = NO_ENVIRONMENT,
  socketEgress?: SocketEgress,
): Promise<EndScopeAnswer["openTransaction"]> {
  if (scope === undefined) return "none";
  return endedScope(await endScopeRecord(core, session, scope, run.route, env, socketEgress), run.signal);
}

/**
 * Ends the run's scope as the execute's `record` says, and answers the end's outcome: at once for a page, before its
 * body is built, releasing the record if the end throws, and for a refusal after the call; once the stopped call has
 * settled for a stop, its failure logged, since the stop is answered at once; and not at all for a refusal before the
 * call, which ran nothing.
 */
async function endAfterRun(
  record: ExecuteRecord,
  end: () => Promise<EndScopeAnswer["openTransaction"]>,
  route: string,
): Promise<EndScopeAnswer["openTransaction"]> {
  if (record.kind === "stopped") {
    record.settled.then(end).then(() => undefined, lateScopeEnd(route));
    return "none";
  }
  if (record.kind === "refused" && !record.called) return "none";
  if (record.kind === "refused") return end();
  try {
    return await end();
  } catch (error) {
    record.release();
    throw error;
  }
}

/**
 * The page a run on a provider package's session answers: its limit and offset as the answer's pagination names them,
 * the most rows the page holds, and whether a page after it can be asked for.
 */
export interface PackagePage {
  readonly limit: number;
  readonly offset: number;
  /**
   * The most rows the page holds: `limit` for a page the session was asked for or a bound Studio wrote, so a row past
   * it is the probe row, and every row the host pumped for a statement Studio sent as written.
   */
  readonly holds: number;
  /**
   * Whether a page after this one can be asked for: a bound Studio wrote (`EngineRecord.paging`), or a page the session
   * applied (`pageApplied`) on a session that honours `offset`; never a statement that runs the same at every offset.
   */
  readonly nextPage: boolean;
}

/**
 * The warnings a client receives for `warnings`, the ones a provider package's execute answered, by how the engine's
 * record grants the package its own words, `ownWords`: through core's `scrub` where they are `"scrubbed"`, and as
 * `packageWarnings` answers them under `route` where they are `"code-only"`, Studio's one sentence naming their count,
 * each logged once. Read by a statement's page body (`packagePageBody`) and by a unit of a script of
 * `POST /api/db/multi-query` on a package's session (`entryConsoleTarget` in ./session-target).
 */
export function packageWarningsByGrant(
  warnings: readonly Warning[],
  ownWords: EngineRecord["grants"]["ownWords"],
  scrub: ProviderTextScrub,
  route: string,
): QueryWarning[] {
  return ownWords === "scrubbed"
    ? scrubProviderWarnings(scrub, warnings)
    : packageWarnings("execute", warnings, scrub, route);
}

/**
 * The answer body of the page `record` holds, under `columns`, the first result's columns the package answered, and
 * `page`; its warnings by how the engine's record grants its own words, `ownWords` (`packageWarningsByGrant`); and the
 * declared types and vector shapes of the columns that state them (`packageColumnChannels` in ./package-result-columns).
 * The columns' names and vector shapes, the execution time, the row count and the warnings are the members the host core checked before it
 * pumped the page (`checkExecuteAnswer`, clause C-112), so none is checked again here. The rows are records keyed by
 * the column names, each cell in a legacy provider's row form (`packageRows` in ./package-rows) and a non-finite
 * number written as its word, as `editorPageBody` answers a legacy provider's rows. The record is released once, in
 * a `finally`, whether or not the body was built. A provider package's statement form builds its body with it
 * (`entryConsoleTarget` in ./session-target).
 */
export function packagePageBody(
  record: PageRecord,
  columns: readonly Column[],
  page: PackagePage,
  ownWords: EngineRecord["grants"]["ownWords"],
  scrub: ProviderTextScrub,
  route: string,
): EditorQueryAnswer {
  try {
    const fields = columns.map((column) => column.name);
    const pumped = record.page.rows;
    // The probe row is the proof that a next page exists (#1440), and a page the host cut by bytes ends before the
    // rows ran out; either is a next page only where one can be asked for (#816).
    const probed = pumped.length > page.holds;
    const byteCut = record.page.end === "byte-limit";
    const hasMore = page.nextPage && (probed || byteCut);
    const rows = rowsWithNonFiniteWords(
      packageRows(fields, pumped.slice(0, page.holds), { sparseRows: record.sparseRows === true }),
    );
    const warnings = packageWarningsByGrant(record.warnings, ownWords, scrub, route);
    return {
      body: {
        rows,
        fields,
        ...packageColumnChannels(columns),
        // The provider's own count where the page holds every row it answered; the rows answered otherwise.
        rowCount: probed || byteCut || record.rowCount === undefined ? rows.length : record.rowCount,
        executionTime: record.executionTimeMs,
        ...(warnings.length > 0 && { warnings }),
        pagination: {
          limit: page.limit,
          offset: page.offset,
          hasMore,
          totalReturned: rows.length,
          wasLimited: probed || byteCut || record.boundApplied === true,
        },
      },
      resultSetCount: record.resultCount,
    };
  } finally {
    record.release();
  }
}

/**
 * Runs one statement on `target`, the console target the caller opened, and answers its first result set's page. The
 * run's steps are one for every form; what differs by form is the statement form the target states
 * (`ConsoleTarget.statement` in ./session-target): the page, the pump's limits, the cancel flag and the body. The run is
 * counted on the target's cache entry from its start until its body was built, or until the call a stop answered has
 * settled. A provider package's own errors reach the caller by reference (clause C-31); the query route answers them
 * by its record (`packageFailureAnswer` in ./package-errors).
 *
 * @throws {QueryCancelledError} When the caller left.
 * @throws {StudioTimeoutRefusal} When the deadline ended the run.
 * @throws {FacetNotOfferedError} Not-sent, for bound params a package's session does not honour.
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset a package's session does not honour, or one asked of a
 *   statement Studio did not write a page into on an engine whose record states `paging`, or of a statement Studio
 *   composed on a package's session.
 */
export async function runEditorQuery(target: ConsoleTarget, run: EditorQueryRun): Promise<EditorQueryAnswer> {
  const core = hostCore();
  const form = target.statement(run);
  const timeout = target.timeout();
  const deadline = executeDeadlineFor(timeout, Date.now());
  const views = executeViewsFor(timeout, run.signal);
  const scope = checkConsoleFacet(form.session.calls, "endScope").length === 0 ? newQueryCallScope() : undefined;
  const end = () => endRunScope(core, form.session, scope, run, target.env, target.socketEgress);
  const request: ExecuteRequest = {
    statement: form.statement,
    page: form.page,
    ...(run.params === undefined ? {} : { params: [...run.params] }),
    ...(run.queryId === undefined ? {} : { runId: run.queryId }),
    ...(scope === undefined ? {} : { scope }),
    ...(run.plan === true && { plan: true as const }),
  };
  target.started();
  let record: ExecuteRecord | undefined;
  try {
    try {
      record = await core.executeCall(
        form.session,
        request,
        callContext(deadline, run.signal, target.env, target.socketEgress),
        form.pumpLimits,
        hostPorts(run.route, form.cancelSent),
      );
    } catch (error) {
      await end();
      // An error that names the bound Studio wrote says so, rather than pointing into text the user never wrote; a
      // statement sent as written gets no note, and the package's own error object is never written to.
      throw notePackageBound(error, run.statement, form.statement);
    }
    const openTransaction = await endAfterRun(record, end, run.route);
    if (record.kind === "refused") throw refusalError(record, views.view);
    if (record.kind === "stopped") throw stopError(record.reason, views.stopView(record));
    const answer = form.body(record);
    // Present only when there was a transaction to end, the way `/api/db/multi-query`
    // reports it, so an always-present "none" would announce something that did not happen.
    // `use-query-execution.ts` raises the notice off this field on BOTH paths; it used to raise
    // it only inside its `multiStatement` branch, which a lone statement never sets, so this
    // field was answered and never rendered for its whole first commit.
    if (openTransaction !== "rolled-back") return answer;
    return { ...answer, body: { ...answer.body, openTransaction } };
  } finally {
    target.ended(record);
  }
}

/** What a cancel answers: the provider cannot cancel, or whether the engine stopped the run. */
export type EditorCancelAnswer = { readonly offered: false } | { readonly offered: true; readonly cancelled: boolean };

/**
 * Cancels the run `queryId` names on `target`'s session through the host core's cancel call, under the cleanup
 * deadline, `CLEANUP_DEADLINE_MS`, the target's environment and the caller's signal, the call counted on the target's
 * cache entry from its start until it ended (`started`, `ended`): a legacy provider's bridged session
 * (`providerConsoleTarget` in ./session-target) or a provider package's own (`entryConsoleTarget`). A session that does
 * not offer `console.cancel` is answered `offered: false` without a call, and each caller keeps its own answer for it;
 * a caller already gone starts nothing.
 *
 * @throws The session's error by reference; `StudioTimeoutRefusal` when the cleanup deadline stopped the cancel; a host
 * defect for any other refusal, an answer the core refused (`cancel-answer-unreadable`) included.
 */
export async function cancelEditorRun(
  target: ConsoleTarget,
  queryId: string,
  caller: AbortSignal,
  route: string,
): Promise<EditorCancelAnswer> {
  const core = hostCore();
  const view: CallerView = {
    caller,
    deadlineSentence: `The cancel did not answer within ${waitedSeconds(CLEANUP_DEADLINE_MS)}, so Studio stopped waiting for it.`,
  };
  target.started();
  let record: CancelRecord | undefined;
  try {
    record = await core.cancelCall(
      target.session,
      { runId: queryId },
      callContext(Date.now() + CLEANUP_DEADLINE_MS, caller, target.env, target.socketEgress),
      hostPorts(route),
    );
  } finally {
    target.ended(record);
  }
  if (record.kind === "answered") return { offered: true, cancelled: record.cancelled };
  if (record.kind === "stopped") throw stopError(record.reason, view);
  if (record.refusals.some((refusal) => refusal.rule === "facet-not-offered")) return { offered: false };
  throw refusalError(record, view);
}

/**
 * Ends `scope`, which the script facade (`openEditorScript`, src/lib/api/editor-script.ts) minted for a session that
 * offers `console.endScope` and sent with every unit it ran on `target`, through the session's `console.endScope` (the
 * legacy bridge's for a legacy provider) and the host core's endScope call, on the target's session, under a cleanup
 * context of its own with the target's declared environment that `caller`'s leaving does not end
 * (docs/providers/CONTRACT.md, clause C-60), the call counted on the target's cache entry from its start until it
 * ended, and answers the end's outcome.
 *
 * @throws The session's error by reference; `StudioTimeoutRefusal` naming the end when its cleanup deadline stopped
 * it, outcome unknown; a host defect for a refusal, the facet's included, since a scope is minted only where the facet
 * is offered.
 */
export async function endEditorScope(
  target: ConsoleTarget,
  scope: string,
  caller: AbortSignal,
  route: string,
): Promise<EndScopeAnswer["openTransaction"]> {
  const core = hostCore();
  target.started();
  let record: EndScopeRecord | undefined;
  try {
    record = await endScopeRecord(core, target.session, scope, route, target.env, target.socketEgress);
  } finally {
    target.ended(record);
  }
  return endedScope(record, caller);
}
