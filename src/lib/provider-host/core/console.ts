/**
 * The host's console calls, part of the
 * provider host core.
 *
 * `executeCall`, `cancelCall`, `endScopeCall` and `transactionCall` make one console call on a session and answer a
 * record of how it ended. Each call is checked before it is made: `checkCallStart` refuses a call whose deadline passed or whose signal
 * aborted, then `checkExecuteRequest` refuses a request field the session does not honour and `checkReadOnlyRequest`
 * a read-only execute to a session not opened for read-only statements or a plain one to a session that is,
 * or `checkConsoleFacet` a facet it does not offer. Each refusal is answered as a record, `called` false, and
 * the provider is never called. Then the context and the request are frozen in place, `freezeContext` and `freezeData`,
 * so the caller builds both fresh for each call.
 *
 * The call is waited for with `awaitWithin` until the context's signal. An execute's run is the provider's execute,
 * then the first result pumped by the SDK's `pumpRows` within the limits `pumpLimits` sets from the answer, with a
 * turn of the event loop between two pulls (`withTurns`), its rows kept as values for the record under the page budget
 * the calls are bound to (`keptRows`) or handed to the taker those limits name (`PageLimits.into`), each pull once there
 * is room for it (`withPageRoom`), and read to its end behind that page where those limits say so and the result does not say that
 * its statement runs whole without that (`withWholeRead`, `ResultSource.runsWhole`), then every other result closed once. A `CallRefusalError` the pump throws, or the provider's
 * result source throws from its own copy of the SDK, is read by its record (`callRefusalRecord`) and answered as a
 * refused record, `called` true, only where every refusal it holds is of a rule a page reading names
 * (`PAGE_REFUSAL_RULES`); any other is thrown as it is, the package's own error, so no refusal a source throws after
 * execute answered reads as a call refused before it was sent; a value whose record is malformed ends the call with the
 * SDK's `TypeError` naming the member. When the run sees the signal aborted after execute answered, it closes every
 * source and pumps nothing. Every path that closes results, a refused answer's, an aborted run's and a page's other
 * results, closes them through `closeResults`: only an element of the list held as an object by its own data
 * descriptor is closed, walked by index up to the first hole, so an element that is an accessor is never read and one
 * that is no object is never closed.
 *
 * Every execute answer of a provider package's session is read by `checkExecuteAnswer` right after it
 * answered, before the abort check and the pump: a result list, a first result's columns or row count,
 * an execution time, a warning list or a warning outside the SDK's types is refused as a record, `called` true, after
 * every source is closed once and none pulled, and a close that fails rides on the record as `closeFailures`, never
 * thrown past the refusal (`refusedAnswer`). The page record carries the members the check read, its warnings a
 * fresh frozen list, so no caller re-checks them and none reads the session's answer again. A result whose rows were
 * still coming when the execute answered says the rest as it closes, which the pump reads (`Page.sourceEnd`): its row
 * count where it stated none, the warnings and the results that came after the answer's, and the session state after
 * the statement. Its statement ran on while the page was read, so the time its pulls and its close took is added to the
 * execute's (`withReadTime`).
 *
 * A read-only execute on a session that states its engine's metadata-only operations (`metadataOnly`) is
 * held to them too: right after that check, before the abort check and the pump, `checkMetadataOnlyColumns` answers
 * the stated operation whose columns the first result's are, and an answer with no first result or with columns of no
 * stated operation is refused as a `refusedAnswer`; right after the pump, `checkMetadataOnlyRows` reads every cell of
 * the page against that operation's kinds, and a cell outside them, or a column that the rows brought beside the
 * operation's, is refused as a record, `called` true, the slot
 * released and the other results closed once, a close that fails riding on the record as `closeFailures`. The page
 * record then carries the fresh frozen rows the check read, never the package's own row arrays, and the operation's
 * column names as `metadataColumns`, never the package's own column objects. A taker the limits name is handed those
 * rows only then, and none before the check.
 *
 * A cancel call answers whether its session stopped the run, read by `checkCancelAnswer`, and an endScope call the
 * outcome its session answered, read by `checkEndScopeAnswer`, for every provider package's session:
 * an answer that is not a plain record of its one member, a boolean `cancelled` or an
 * `openTransaction` of `none` or `rolled-back`, is refused as a record, `called` true, never read as a run not
 * cancelled or as no open transaction. The cancel a stopped execute sends answers nothing a caller reads, so its answer
 * is not read. Core's execute never ends a scope: the caller that minted a scope sends it with its executes and ends
 * it through `endScopeCall` after them, under a cleanup context of its own.
 *
 * A transaction call answers the session state its session answered, read by `checkTransactionAnswer`, and a statement
 * sent with `transaction` has its answer's session state read by `checkTransactionStatement` right after its execute
 * answered, before the abort check and the pump, its page record carrying that state; a state refusal is answered alone,
 * before any refusal of `checkExecuteAnswer`. An answer the host cannot read
 * is refused as a record, `called` true, never read as any state, and a refused statement's sources are closed once.
 * The core keeps no copy of a session state between calls: every record carries the state its own call answered, and
 * a stopped call carries none.
 *
 * A page record holds its page's large-page slot, if it took one, until the caller calls its `release`, exactly once,
 * after building its answer body. A run that ends without a page gives the slot back before it answers or throws, and a
 * page answered after the wait on its call ended is released by the call's late handler. A stop that ends the call while
 * its page waits for a slot, or for the room its taker asks for, is marked `waitingFor: "large-page-slot"`, one that ends it while its page is
 * read otherwise, from the first pull until the pump answered, the rest of a statement read whole included,
 * `waitingFor: "page"`, and one that ends it after that, while the run closes its other results,
 * `waitingFor: "other-results"`: in each the statement ran.
 *
 * A wait the signal ends answers a stop, the signal's reason by reference: a call is stopped exactly when its signal
 * aborted and the rejection is that signal's reason, so a provider that throws its own signal's reason is stopped too.
 * A stopped execute sends the run's cancel, when the session offers `console.cancel` and the request names a run, under
 * a cleanup context of its own (`cleanupCallContext`), and a cancel that fails or is cut reaches `ports.cancelFailed`. The
 * run it stopped waiting for keeps its handler: a later failure reaches `ports.late` once, and a later answer has
 * already closed what it held and given back its slot. Every stop's record carries `settled`, which resolves once the
 * call it stopped waiting for has settled either way, so a caller can tell when that call can no longer change the
 * session.
 *
 * Every execute begins with a turn of the event loop (`consoleCalls`). A package that runs its engine in this process may
 * answer a whole statement without one, and a script runs its statements one after the other: the server's other
 * requests, and the end of this one, come in between two of them.
 *
 * Core answers plain records and passes a provider's errors by reference; it constructs no class a caller in another
 * bundle would test with `instanceof`, so the caller's accessor builds its own classes from the records. It imports only
 * the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no module state
 * (tests/unit/lib/provider-host/core-boundary.test.ts). The tree, source, key scan and edit calls
 * (src/lib/provider-host/core/objects.ts) read the same machinery, `refusedBefore`, `stoppedBy`, `lateFailure`,
 * `settledOf` and `startCall`, exported from here.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  awaitWithin,
  type CallContext,
  type CallRefusal,
  type CancelAnswer,
  type CancelRequest,
  checkCallStart,
  checkCancelAnswer,
  checkConsoleFacet,
  checkEndScopeAnswer,
  checkExecuteAnswer,
  checkExecuteRequest,
  checkMetadataOnlyColumns,
  checkMetadataOnlyRows,
  checkReadOnlyRequest,
  checkTransactionAnswer,
  checkTransactionStatement,
  type EndScopeAnswer,
  type EndScopeRequest,
  type ExecuteAnswer,
  type ExecuteRequest,
  freezeContext,
  freezeData,
  type JsonCellText,
  type LateOutcome,
  type Page,
  type PumpLimits,
  pumpRows,
  type QueryStat,
  type ResultSource,
  type TransactionAnswer,
  type TransactionRequest,
  type Warning,
} from "@libredb/provider-sdk/calls";
import type { SessionState } from "@libredb/provider-sdk/errors";
import type { ComposedCalls, MetadataOnlyOperation } from "@libredb/provider-sdk/manifest";
import { cleanupCallContext } from "./call-deadline";
import { callRefusalRecord } from "./call-refusal-record";
import { keptRows, type PageBudget, type PageHold, type PageTaker, withPageRoom } from "./page-budget";
import { withReadTime } from "./read-time";
import { withTurns } from "./turns";
import { withWholeRead } from "./whole-read";

/**
 * The rules a page reading refuses by: the call's signal and deadline (`checkCallStart`, before every pull), and those
 * of the SDK's `pumpRows` for a batch, a row and what a source says as it closes.
 */
const PAGE_REFUSAL_RULES: readonly CallRefusal["rule"][] = Object.freeze([
  "call-signal-aborted",
  "call-deadline-passed",
  "batch-malformed",
  "batch-over-rows",
  "batch-over-bytes",
  "batch-empty-not-done",
  "row-not-positional",
  "row-over-page",
  "close-answer-unreadable",
]);

/**
 * How a caller has the first result of an execute read, set from the answer: the limits of its page, whether the
 * statement is read to its end behind that page, and what takes the page's rows.
 */
export interface PageLimits extends PumpLimits {
  /**
   * Whether the statement must run to its end whatever its page took: a result that does not say it does by itself
   * (`ResultSource.runsWhole`) has the rows past the page pulled too, and dropped, before it is closed
   * (`withWholeRead` in ./whole-read.ts).
   */
  readonly wholeRead?: boolean;
  /**
   * Whether the rows of a statement that runs to its end are pulled of any result, one that says it does so by itself
   * among them, so that the host counts them (`PageRecord.rowsRead`): what the result states may not be their count.
   */
  readonly countsRows?: boolean;
  /**
   * What takes the page's rows as they are read, in the place of its record, whose page then holds none, and of a
   * large-page slot; absent where the record keeps them.
   */
  readonly into?: PageTaker;
}

/**
 * One session as the host core calls it: its calls, whether it is a read-only statement session, and its console
 * functions with the handle already bound.
 */
export interface ConsoleSession {
  readonly calls: ComposedCalls;
  /**
   * Whether the session was opened under the read-only policy to be sent statements, its open policy's `readOnly` and
   * `sendsStatements` both true: such a session takes only read-only executes, and no other session takes one.
   * Required, so every session states it.
   */
  readonly readOnlyStatements: boolean;
  /**
   * The metadata-only operations the engine's declaration states (`safeguards.metadataOnly`), which every
   * read-only execute answer of the session is held to; stated only by a read-only statement session of a provider
   * package whose declaration states some.
   */
  readonly metadataOnly?: readonly MetadataOnlyOperation[];
  /**
   * That the session's statements run on the host's own thread, so the host answers no other request while one runs;
   * stated only by a provider package's session whose open stated it (the refinement's `runsStatements`).
   */
  readonly runsStatementsOnHostThread?: true;
  /**
   * The explain format the session's open stated it measured (the refinement's `explain`), one its engine declares, or
   * null where the open withdrew Explain for the session; stated only by a provider package's session whose open stated
   * one. Absent, the engine's declared explain format stands.
   */
  readonly explainFormat?: string | null;
  /**
   * That a ROLLBACK on this session's server may leave its DDL in place, although the engine's declaration says its DDL
   * runs in a transaction; stated only by a provider package's session whose open stated it (the refinement's
   * `transactionalDdl`). Absent, the engine's declaration stands.
   */
  readonly transactionalDdlNotGuaranteed?: true;
  execute(request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer>;
  cancel?(request: CancelRequest, ctx: CallContext): Promise<CancelAnswer>;
  endScope?(request: EndScopeRequest, ctx: CallContext): Promise<EndScopeAnswer>;
  transaction?(request: TransactionRequest, ctx: CallContext): Promise<TransactionAnswer>;
}

/**
 * A call the host refused: before the provider was called (`called` false), or of what the provider answered (`called`
 * true). `cause` is the signal's reason, by reference, for a refusal of an aborted signal.
 */
export interface RefusedRecord {
  readonly kind: "refused";
  readonly called: boolean;
  readonly refusals: readonly CallRefusal[];
  readonly cause?: unknown;
  /** On a refused execute answer only: the error of each source whose close failed, when one did. */
  readonly closeFailures?: readonly unknown[];
}

/**
 * A call whose wait the context's signal ended, with the signal's reason by reference. `waitingFor` names a wait inside
 * the run the stop ended, after its execute answered, so the statement ran: `large-page-slot` when its page was waiting
 * for room beside the other large pages, `page` when its page was being read otherwise, and `other-results` when its page
 * had been read and the run was closing its other results. `settled` resolves once the call the host
 * stopped waiting for has settled, answered or failed, and never rejects: until then that call may still change the
 * session.
 */
export interface StoppedRecord {
  readonly kind: "stopped";
  readonly reason: unknown;
  readonly waitingFor?: "large-page-slot" | "page" | "other-results";
  readonly settled: Promise<void>;
}

/** An execute that answered a page of its first result. */
export interface PageRecord {
  readonly kind: "page";
  /** The page, its rows as the package answered them; it holds none where `PageLimits.into` took them. */
  readonly page: Page;
  /** How many results the statement had: those the execute answered, and those its first said came after them. */
  readonly resultCount: number;
  /** The first result's own row count, where the provider gave one with the result or as it closed. */
  readonly rowCount?: number;
  /** How many rows the first result holds as the host read them, where it pulled them all (`PageLimits.wholeRead`). */
  readonly rowsRead?: number;
  /**
   * Set when the first result stated sparse rows, as `checkExecuteAnswer` read it and the pump measured the page under
   * it: a cell of the page whose value is `undefined`, or which its row ends before, is then a member the row lacks.
   */
  readonly sparseRows?: true;
  /**
   * The texts the first result states of its cells that are JSON documents whose parse changed a number, row by row.
   * Present where it states them, except on an answer held to a metadata-only operation, which may hold only values of
   * its declared kinds. Each is made as the record's reader walks them, which it does at most once. One may be of a row
   * past the page, and none is counted in the page's bytes.
   */
  readonly jsonTexts?: Iterable<JsonCellText>;
  readonly pageApplied: boolean;
  /** Set when a bound of the provider's own cut the first result, as the execute answered or the result said as it closed. */
  readonly boundApplied?: true;
  /**
   * How long the statement took: the package's own number and, of a result whose rows were still coming when the
   * execute answered, as one that says something as it closes was (`Page.sourceEnd`), the time its pulls and its close
   * took after that (`withReadTime`).
   */
  readonly executionTimeMs: number;
  /**
   * The engine's figures the answer carried at `/stats` (`QueryStat`), a fresh frozen copy. Absent for an engine
   * that reports none, an empty list included.
   */
  readonly stats?: readonly QueryStat[];
  /** The execute's warnings, then those the first result told as it closed. */
  readonly warnings: readonly Warning[];
  /**
   * The session state after the statement, present exactly when the request was sent with `transaction`: what the first
   * result said as it closed, or else what the execute answered.
   */
  readonly sessionState?: SessionState;
  /**
   * The column names of the metadata-only operation the answer was held to, frozen, present exactly when
   * it was held to one: the names a caller answers the page under, never the package's own column objects, which the
   * package may change after the check and which carry types the declaration does not state.
   */
  readonly metadataColumns?: readonly string[];
  /**
   * Ends the page's hold on its large-page slot, if it took one: the caller calls it exactly once, after building its
   * answer body.
   *
   * @throws {Error} For a record already released, a defect of its caller.
   */
  readonly release: () => void;
}

export type ExecuteRecord = RefusedRecord | StoppedRecord | PageRecord;

export type CancelRecord = RefusedRecord | StoppedRecord | { readonly kind: "answered"; readonly cancelled: boolean };

/** How an endScope call ended: answered with the outcome its session answered, refused, or stopped. */
export type EndScopeRecord =
  | RefusedRecord
  | StoppedRecord
  | { readonly kind: "answered"; readonly openTransaction: EndScopeAnswer["openTransaction"] };

/** A transaction call that answered: the session state after it, and for a begin whether the server reported it. */
export interface AnsweredTransaction {
  readonly kind: "answered";
  readonly sessionState: SessionState;
  readonly stateReported?: boolean;
}

/** How a transaction call ended. A stop carries no state: the caller reads it as `unknown`. */
export type TransactionRecord = RefusedRecord | StoppedRecord | AnsweredTransaction;

/** Where a call hands what it no longer waits for: each called once per failure, never with a detached rejection. */
export interface HostCallPorts {
  /** A failure of a call after its wait ended. */
  readonly late: (error: unknown) => void;
  /** A failure or a cut of the cancel a stopped execute sent. */
  readonly cancelFailed: (error: unknown) => void;
}

const RECORD_RELEASED_TWICE =
  "A page record was released twice, a defect of its caller: each page record is released exactly once, after its answer body is built.";

const EMPTY_PAGE: Page = Object.freeze({ rows: Object.freeze([]), bytes: 0, end: "done" });

/** The record of a call refused before it was made, the signal's reason as its cause when the signal aborted. */
export function refusedBefore(refusals: readonly CallRefusal[], ctx: CallContext): RefusedRecord {
  return { kind: "refused", called: false, refusals, ...(ctx.signal.aborted ? { cause: ctx.signal.reason } : {}) };
}

/** Whether `error` is the stop of the call `ctx`: its signal aborted, and `error` is that signal's reason. */
export function stoppedBy(ctx: CallContext, error: unknown): boolean {
  return ctx.signal.aborted && error === ctx.signal.reason;
}

/** A late handler that hands a failure after the wait on the call `ctx` ended to `port`, unless it is that call's stop. */
export function lateFailure(ctx: CallContext, port: (error: unknown) => void): (outcome: LateOutcome<unknown>) => void {
  return (outcome) => {
    if (outcome.kind === "failed" && !stoppedBy(ctx, outcome.error)) port(outcome.error);
  };
}

/** The late handler of an execute: a page answered after the wait ended is released, a failure goes to `lateFailure`. */
function lateExecute(ctx: CallContext, port: (error: unknown) => void): (outcome: LateOutcome<ExecuteRecord>) => void {
  const failure = lateFailure(ctx, port);
  return (outcome) => {
    if (outcome.kind === "answered") {
      if (outcome.value.kind === "page") outcome.value.release();
      return;
    }
    failure(outcome);
  };
}

/**
 * How far one execute's run got, for the marker of a stop that ends it: `execute` until the provider's execute
 * answered, `page` from the page's first pull until the pump answered, `other-results` while the run closes the rest.
 */
interface RunProgress {
  phase: "execute" | "page" | "other-results";
}

/**
 * Moves `progress` to `phase` only while the call's signal has not aborted, so the phase a stop reads is the one the
 * run was in when the signal aborted, whatever order the abort's reactions run.
 */
function enterPhase(progress: RunProgress, phase: RunProgress["phase"], ctx: CallContext): void {
  if (!ctx.signal.aborted) progress.phase = phase;
}

/**
 * The wait a stop ended, for its record: the slot while the page waits for one, otherwise the run's phase after its
 * execute answered, and none for the execute itself.
 */
function stopMarker(hold: PageHold, progress: RunProgress): Pick<StoppedRecord, "waitingFor"> {
  if (hold.waiting) return { waitingFor: "large-page-slot" };
  if (progress.phase === "execute") return {};
  return { waitingFor: progress.phase };
}

/** Gives back the slot `hold` holds, if any, and forgets it. */
function releaseHold(hold: PageHold): void {
  const { slot } = hold;
  if (slot === undefined) return;
  delete hold.slot;
  slot.release();
}

/** The release of a page record over `hold`: once, and refused by name after that. */
function recordRelease(hold: PageHold): () => void {
  let released = false;
  return () => {
    if (released) throw new Error(RECORD_RELEASED_TWICE);
    released = true;
    releaseHold(hold);
  };
}

/** Resolves once `call` has settled, answered or failed, and never rejects: a stopped record's `settled`. */
export function settledOf(call: Promise<unknown>): Promise<void> {
  return call.then(
    () => undefined,
    () => undefined,
  );
}

/** Runs `call`, with a throw before it answers a promise read as its rejection. */
export function startCall<T>(call: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(call());
  });
}

/**
 * Closes once, all at once, every element of `results`, a provider's result list, from index `from` that it can close
 * (`closableSources`), and answers the errors of those whose close failed. It never throws: a close that throws is read
 * as its rejection. Every path of the run that closes results closes them through it: a refused answer's, an aborted
 * run's, and a page's other results.
 */
async function closeResults(results: readonly unknown[], from = 0): Promise<readonly unknown[]> {
  const settled = await Promise.allSettled(
    closableSources(results, from).map((source) => startCall(() => source.close())),
  );
  return settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
}

/** `error`, or, when closing failed too, an `AggregateError` holding `error` first and each close's error after it. */
function withCloseErrors(error: unknown, closeErrors: readonly unknown[]): unknown {
  if (closeErrors.length === 0) return error;
  return new AggregateError(
    [error, ...closeErrors],
    "A console execute call failed, and closing its result sources failed too.",
  );
}

/** The console cancel of `session`, a host defect when the session offers it and holds no function for it. */
function sessionCancel(session: ConsoleSession, request: CancelRequest, ctx: CallContext): Promise<CancelAnswer> {
  if (session.cancel === undefined) {
    throw new Error("The session offers console.cancel and has no cancel function, a defect of the host's session.");
  }
  return session.cancel(request, ctx);
}

/** The console endScope of `session`, a host defect when the session offers it and holds no function for it. */
function sessionEndScope(session: ConsoleSession, request: EndScopeRequest, ctx: CallContext): Promise<EndScopeAnswer> {
  if (session.endScope === undefined) {
    throw new Error(
      "The session offers console.endScope and has no endScope function, a defect of the host's session.",
    );
  }
  return session.endScope(request, ctx);
}

/** The console transaction of `session`, a host defect when the session offers it and holds no function for it. */
function sessionTransaction(
  session: ConsoleSession,
  request: TransactionRequest,
  ctx: CallContext,
): Promise<TransactionAnswer> {
  if (session.transaction === undefined) {
    throw new Error(
      "The session offers console.transaction and has no transaction function, a defect of the host's session.",
    );
  }
  return session.transaction(request, ctx);
}

/**
 * The elements of `results`, a provider's result list, from index `from` that the host can close: each element read
 * through its own data descriptor whose value is an object, walked by index up to the first hole. An element that is
 * an accessor is never called, and one that is no object is never closed.
 */
function closableSources(results: readonly unknown[], from: number): readonly ResultSource[] {
  const sources: ResultSource[] = [];
  for (let index = from; index < results.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(results, index);
    if (descriptor === undefined) break;
    if ("value" in descriptor && typeof descriptor.value === "object" && descriptor.value !== null) {
      sources.push(descriptor.value as ResultSource);
    }
  }
  return sources;
}

/**
 * The record of an execute answer the host refused, `refusals` its refusals, after every source of `results` it can
 * close (`closeResults`) is closed once. It never throws past the refusal: the error of each close that failed
 * rides on the record as `closeFailures`, for the caller's one log line of the refusal.
 */
async function refusedAnswer(results: readonly unknown[], refusals: readonly CallRefusal[]): Promise<RefusedRecord> {
  const closeFailures = await closeResults(results);
  return { kind: "refused", called: true, refusals, ...(closeFailures.length > 0 ? { closeFailures } : {}) };
}

/**
 * A fresh frozen list of fresh frozen warnings, rebuilt from `lists` in order, each read as warnings of the SDK by
 * `checkExecuteAnswer` or the pump, so a page record holds nothing the session answered by reference. Walked by index,
 * as the checks walked them.
 */
function checkedWarnings(...lists: readonly (readonly Warning[])[]): readonly Warning[] {
  const rebuilt: Warning[] = [];
  for (const warnings of lists) {
    for (let index = 0; index < warnings.length; index++) {
      const { message, code, severity } = warnings[index] as Warning;
      rebuilt.push(
        Object.freeze({
          message,
          ...(code === undefined ? {} : { code }),
          ...(severity === undefined ? {} : { severity }),
        }),
      );
    }
  }
  return Object.freeze(rebuilt);
}

/**
 * A fresh frozen copy of `stats`, so a package that changes its list after the check changes nothing the caller
 * holds. `checkExecuteAnswer` already refused a malformed item.
 */
function checkedStats(stats: readonly QueryStat[]): readonly QueryStat[] {
  return Object.freeze(
    stats.map((stat) =>
      Object.freeze({
        key: stat.key,
        label: stat.label,
        value: stat.value,
        ...(stat.unit === undefined ? {} : { unit: stat.unit }),
        ...(stat.hint === undefined ? {} : { hint: stat.hint }),
        ...(stat.inline === true ? { inline: true as const } : {}),
      }),
    ),
  );
}

/** The refusal of an answer held to a metadata-only operation whose rows brought a column beside that operation's. */
const OTHER_COLUMNS = Object.freeze({
  kind: "refused",
  refusals: Object.freeze([Object.freeze({ rule: "metadata-only-answer-unreadable", pointer: "/newColumns" })]),
} as const);

/** Whether `at` is a place counted from 0. */
function isPlace(at: unknown): at is number {
  return Number.isSafeInteger(at) && (at as number) >= 0;
}

/**
 * The texts of `stated`, `jsonTexts` of the provider SDK's `ResultSource`, each rebuilt from its own three members as
 * they are walked. `checkExecuteAnswer` holds the list to an own object that can be walked and reads none of its
 * entries, so what is no text of a cell is left out here.
 */
function* cellTexts(stated: Iterable<unknown>): Generator<JsonCellText> {
  for (const entry of stated) {
    const { row, column, text } = (entry ?? {}) as Partial<Record<keyof JsonCellText, unknown>>;
    if (isPlace(row) && isPlace(column) && typeof text === "string") yield { row, column, text };
  }
}

/**
 * The run of an execute call: the provider's execute, its first result pumped, its rows kept under `budget` or handed
 * to the taker its limits name, every other result closed. The slot the page takes is recorded in `hold`, and given back
 * on every path that answers no page; the phase the run is in is recorded in `progress`.
 */
async function runExecute(
  budget: PageBudget,
  hold: PageHold,
  progress: RunProgress,
  session: ConsoleSession,
  request: ExecuteRequest,
  ctx: CallContext,
  pumpLimits: (answer: ExecuteAnswer) => PageLimits,
): Promise<ExecuteRecord> {
  const answer = await session.execute(request, ctx);
  const check = checkExecuteAnswer(answer);
  const answerRefusals = check.kind === "refused" ? check.refusals : [];
  // A result list the check refused holds no source the run can close.
  const sources = answerRefusals.some((refusal) => refusal.pointer === "/results") ? [] : answer.results;
  // A statement sent inside a transaction answers the session state after it, read before anything else of the run.
  const inTransaction = Object.hasOwn(request, "transaction");
  const stateRefusals = inTransaction ? checkTransactionStatement(answer) : [];
  if (stateRefusals.length > 0) return refusedAnswer(sources, stateRefusals);
  if (answerRefusals.length > 0) return refusedAnswer(sources, answerRefusals);
  // A read-only answer of a session that states metadata-only operations is held to one of them.
  let operation: MetadataOnlyOperation | undefined;
  if (session.metadataOnly !== undefined && request.readOnly !== undefined) {
    const held = checkMetadataOnlyColumns(session.metadataOnly, sources);
    if (held.kind === "refused") return refusedAnswer(sources, held.refusals);
    operation = held.answer;
  }
  if (ctx.signal.aborted) {
    const closeErrors = await closeResults(sources);
    if (closeErrors.length > 0) throw new AggregateError(closeErrors, "Closing a stopped run's result sources failed.");
    // The run answers this record as it settles, so the call it names has settled.
    return { kind: "stopped", reason: ctx.signal.reason, settled: Promise.resolve() };
  }
  let limits: PageLimits;
  try {
    limits = pumpLimits(answer);
  } catch (error) {
    throw withCloseErrors(error, await closeResults(sources));
  }
  // The check read the first result as an own data object; the others are closed by `closeResults` from index 1.
  const first = sources.length === 0 ? undefined : (sources[0] as ResultSource);
  const { into, batchMaxBytes } = limits;
  const kept = keptRows(budget, hold, batchMaxBytes);
  // The rows of an answer held to a metadata-only operation are handed on only once every cell of them was checked.
  const taker = into === undefined || operation !== undefined ? kept : into;
  let page: Page;
  let rowsRead: number | undefined;
  let waitedMs = 0;
  // The wrapped source is frozen, so the statement the record carries is the one the pump read.
  let sparseRows = false;
  let jsonTexts: Iterable<JsonCellText> | undefined;
  enterPhase(progress, "page", ctx);
  try {
    if (first === undefined) page = EMPTY_PAGE;
    else {
      const turned = withTurns(
        withReadTime(first, (ms) => (waitedMs += ms)),
        ctx,
      );
      const pullsRest = limits.wholeRead === true && (first.runsWhole !== true || limits.countsRows === true);
      const whole = pullsRest ? withWholeRead(turned, (rows) => (rowsRead = (rowsRead ?? 0) + rows)) : turned;
      // The rest is pulled inside the wrap that waits for room: rows nobody keeps never wait for any.
      const pumped = withPageRoom(whole, taker, ctx, hold);
      sparseRows = pumped.sparseRows === true;
      const read = await pumpRows(pumped, limits, ctx, (rows, bytes, added) => taker.take(rows, bytes, added));
      page = Object.freeze({ ...read, rows: kept.rows });
      if (operation === undefined && first.jsonTexts !== undefined) jsonTexts = cellTexts(first.jsonTexts);
    }
  } catch (error) {
    releaseHold(hold);
    enterPhase(progress, "other-results", ctx);
    const closeErrors = await closeResults(sources, 1);
    if (closeErrors.length > 0) throw withCloseErrors(error, closeErrors);
    const refused = callRefusalRecord(error);
    if (refused === undefined || !refused.refusals.every(({ rule }) => PAGE_REFUSAL_RULES.includes(rule))) throw error;
    return { kind: "refused", called: true, ...refused };
  }
  // What the first result could not say when the execute answered, its rows still coming.
  const {
    rowCount: countedAtClose,
    boundApplied = answer.boundApplied,
    warnings: laterWarnings = [],
    laterResults = 0,
    sessionState,
  } = page.sourceEnd ?? {};
  const rowCount = first?.rowCount ?? countedAtClose;
  const executionTimeMs = answer.executionTimeMs + (page.sourceEnd === undefined ? 0 : Math.round(waitedMs));
  if (operation !== undefined) {
    const cells = page.newColumns === undefined ? checkMetadataOnlyRows(operation, page.rows) : OTHER_COLUMNS;
    if (cells.kind === "refused") {
      releaseHold(hold);
      enterPhase(progress, "other-results", ctx);
      const closeFailures = await closeResults(sources, 1);
      return {
        kind: "refused",
        called: true,
        refusals: cells.refusals,
        ...(closeFailures.length > 0 ? { closeFailures } : {}),
      };
    }
    page = Object.freeze({ rows: cells.answer, bytes: page.bytes, end: page.end });
    into?.take(page.rows, page.bytes, []);
  }
  enterPhase(progress, "other-results", ctx);
  const closeErrors = await closeResults(sources, 1);
  if (closeErrors.length > 0) releaseHold(hold);
  if (closeErrors.length === 1) throw closeErrors[0];
  if (closeErrors.length > 1) throw new AggregateError(closeErrors, "Closing a run's other result sources failed.");
  return {
    kind: "page",
    page,
    resultCount: sources.length + laterResults,
    ...(rowCount === undefined ? {} : { rowCount }),
    ...(rowsRead === undefined ? {} : { rowsRead }),
    ...(sparseRows ? { sparseRows: true as const } : {}),
    ...(jsonTexts === undefined ? {} : { jsonTexts }),
    pageApplied: answer.pageApplied,
    ...(boundApplied === true ? { boundApplied: true as const } : {}),
    executionTimeMs,
    ...(answer.stats === undefined || answer.stats.length === 0 ? {} : { stats: checkedStats(answer.stats) }),
    warnings: checkedWarnings(answer.warnings, laterWarnings),
    ...(inTransaction ? { sessionState: sessionState ?? (answer.sessionState as SessionState) } : {}),
    ...(operation === undefined
      ? {}
      : { metadataColumns: Object.freeze(operation.columns.map(({ column }) => column)) }),
    release: recordRelease(hold),
  };
}

/**
 * Sends the cancel of the run `request` names, when the session offers `console.cancel` and the request names a run,
 * under a cleanup context of its own with the environment, socket egress service and Studio version of `ctx`; its failure, or its cut at the cleanup deadline, reaches `ports.cancelFailed`.
 */
function cancelStoppedRun(
  session: ConsoleSession,
  request: ExecuteRequest,
  ctx: CallContext,
  ports: HostCallPorts,
): void {
  if (request.runId === undefined || checkConsoleFacet(session.calls, "cancel").length > 0) return;
  const { context, release } = cleanupCallContext(ctx.env, ctx.socketEgress, ctx.studioVersion);
  const cleanup = freezeContext(context);
  const cancelRequest = freezeData({ runId: request.runId });
  awaitWithin(
    startCall(() => sessionCancel(session, cancelRequest, cleanup)),
    cleanup.signal,
    lateFailure(cleanup, ports.cancelFailed),
  )
    .finally(release)
    .catch(ports.cancelFailed);
}

/**
 * One console execute on `session`: checked, frozen, waited for until `ctx.signal`, its first result pumped within
 * `pumpLimits(answer)` under `budget`, answered as a record.
 *
 * @throws The provider's error, or a pull's, by reference, after every source is closed once; an `AggregateError` when
 * a close failed beside it.
 */
async function executeCall(
  budget: PageBudget,
  session: ConsoleSession,
  request: ExecuteRequest,
  ctx: CallContext,
  pumpLimits: (answer: ExecuteAnswer) => PageLimits,
  ports: HostCallPorts,
): Promise<ExecuteRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const fields = checkExecuteRequest(session.calls, request);
  if (fields.length > 0) return refusedBefore(fields, ctx);
  const policy = checkReadOnlyRequest(session.readOnlyStatements, request);
  if (policy.length > 0) return refusedBefore(policy, ctx);
  freezeContext(ctx);
  freezeData(request);
  const hold: PageHold = { waiting: false };
  const progress: RunProgress = { phase: "execute" };
  const run = startCall(() => runExecute(budget, hold, progress, session, request, ctx, pumpLimits));
  try {
    return await awaitWithin(run, ctx.signal, lateExecute(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    cancelStoppedRun(session, request, ctx, ports);
    // `waiting` is cleared only when a slot is granted and the phase moves only before the signal aborted, so both are
    // read the same whatever order the abort's reactions run.
    return { kind: "stopped", reason: error, ...stopMarker(hold, progress), settled: settledOf(run) };
  }
}

/**
 * One console cancel on `session`: checked, the facet included, frozen, waited for until `ctx.signal`, its answer read
 * by `checkCancelAnswer` and answered as a record built fresh from that answer's `cancelled`. An answer the host cannot
 * read is refused, `called` true. A failure after the wait ended reaches `ports.late` once.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and holds no function.
 */
export async function cancelCall(
  session: ConsoleSession,
  request: CancelRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<CancelRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkConsoleFacet(session.calls, "cancel");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  freezeContext(ctx);
  freezeData(request);
  let answer: unknown;
  const call = startCall(() => sessionCancel(session, request, ctx));
  try {
    answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
  const check = checkCancelAnswer(answer);
  if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
  return { kind: "answered", cancelled: check.answer.cancelled };
}

/**
 * One console endScope on `session`: checked, the facet included, frozen, waited for until `ctx.signal`, its answer
 * read by `checkEndScopeAnswer` and answered as a record built fresh from that answer's `openTransaction`. An answer the
 * host cannot read is refused, `called` true. A failure after the wait ended reaches `ports.late` once, and a later
 * answer is dropped. The caller that minted the scope makes this call, under a cleanup context of its own.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and holds no function.
 */
export async function endScopeCall(
  session: ConsoleSession,
  request: EndScopeRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<EndScopeRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkConsoleFacet(session.calls, "endScope");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  freezeContext(ctx);
  freezeData(request);
  let answer: unknown;
  const call = startCall(() => sessionEndScope(session, request, ctx));
  try {
    answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
  const check = checkEndScopeAnswer(answer);
  if (check.kind === "refused") return { kind: "refused", called: true, refusals: check.refusals };
  return { kind: "answered", openTransaction: check.answer.openTransaction };
}

/**
 * One console transaction call on `session`: checked, the facet included, frozen, waited for until `ctx.signal`, its
 * answer read by `checkTransactionAnswer` and answered as a record built fresh from that answer's data properties. An
 * answer the host cannot read is refused, `called` true; a stop answers no state. A failure after the wait ended
 * reaches `ports.late` once, and a later answer is dropped.
 *
 * @throws The provider's error by reference, or a host defect when the session offers the facet and holds no function.
 */
export async function transactionCall(
  session: ConsoleSession,
  request: TransactionRequest,
  ctx: CallContext,
  ports: Pick<HostCallPorts, "late">,
): Promise<TransactionRecord> {
  const start = checkCallStart(ctx);
  if (start.length > 0) return refusedBefore(start, ctx);
  const facet = checkConsoleFacet(session.calls, "transaction");
  if (facet.length > 0) return refusedBefore(facet, ctx);
  freezeContext(ctx);
  freezeData(request);
  let answer: unknown;
  const call = startCall(() => sessionTransaction(session, request, ctx));
  try {
    answer = await awaitWithin(call, ctx.signal, lateFailure(ctx, ports.late));
  } catch (error) {
    if (!stoppedBy(ctx, error)) throw error;
    return { kind: "stopped", reason: error, settled: settledOf(call) };
  }
  const refusals = checkTransactionAnswer(request, answer);
  if (refusals.length > 0) return { kind: "refused", called: true, refusals };
  // Both are data properties of the state's vocabulary and a boolean once the check passed.
  const { sessionState, stateReported } = answer as TransactionAnswer;
  return { kind: "answered", sessionState, ...(stateReported === undefined ? {} : { stateReported }) };
}

/** A console execute bound to a page budget: the arguments of `executeCall` after its budget. */
export type ExecuteCall = (
  session: ConsoleSession,
  request: ExecuteRequest,
  ctx: CallContext,
  pumpLimits: (answer: ExecuteAnswer) => PageLimits,
  ports: HostCallPorts,
) => Promise<ExecuteRecord>;

/**
 * The console calls one host core holds: the execute bound to its page budget, and the cancel, the endScope and the
 * transaction call, which pump nothing.
 */
export interface ConsoleCalls {
  readonly executeCall: ExecuteCall;
  readonly cancelCall: typeof cancelCall;
  readonly endScopeCall: typeof endScopeCall;
  readonly transactionCall: typeof transactionCall;
}

/** The console calls with every execute's page run under `budget`, after a turn of the event loop. */
export function consoleCalls(budget: PageBudget): ConsoleCalls {
  return {
    async executeCall(session, request, ctx, pumpLimits, ports) {
      // Before the call and not after it: its record may hold the page's rows as values, and no turn passes over those
      // of a batch (`withTurns`).
      await nextTurn();
      return executeCall(budget, session, request, ctx, pumpLimits, ports);
    },
    cancelCall,
    endScopeCall,
    transactionCall,
  };
}
