/**
 * A provider package's own errors and warnings as Studio answers them.
 *
 * One function, `packageFailureAnswer`, answers every failure of a provider package's call on every route, whatever its
 * record grants. A package's error is any value one of its calls rejects with that is not Studio's own `DatabaseError`:
 * the SDK gives a package no error class to raise, and Studio's classes are outside a package's closure. The two Studio
 * errors a package is handed are a refusal of core's socket egress service and a refusal of the run's read allowance,
 * which the package may change in place, so each is answered from the host's record of what core raised
 * (`studioFailureAnswer`), never from the object as it stands.
 * A package raises a kind as data instead, the value the SDK's `providerError` returns,
 * which `packageErrorKind` (src/lib/db/error-record.ts) reads and which is
 * answered as a fresh error of the Studio class of that kind (`raisedKindAnswer`); any other value is of kind internal.
 * It is logged once under the route, its words through core's scrub of the connection, on both grants. An open that
 * fails sent no statement, so it is answered marked not-sent, as the error of the kind it raised or else as a
 * `ConnectionError`: in Studio's sentence naming its code where no register row grants the engine its own words,
 * in the error's own words through core's scrub where one does, its record's
 * `grants.ownWords` `"scrubbed"`, and in the package-defect words below for a refusal of what the package's open
 * answered. An execute that fails may have run, so it is answered in Studio's sentence where no row grants the words,
 * and through core's scrub where one does, as the error of the kind it raised or else as raised; a tree read, a source
 * read, a key scan, a health read, a panel read, a pool statistics read, a maintenance run, a maintenance preview, a
 * cancel and a transaction call that fail are answered as an execute is. A statement sent on a read-only statement
 * session that fails is a statement failure: the error of the kind it raised, or else a `QueryError` in the same words
 * (`packageStatementFailure`).
 *
 * A value the host core builds about a package's answer it cannot read, a `HostDefectError` with a refusal of a rule
 * `REFUSAL_AUTHOR` names the package's, is the package's defect: on both grants it is answered and logged in Studio's
 * words under `PACKAGE_DEFECT_PREFIX`, where the accessor's message names Studio, as a not-sent `ConnectionError` for
 * an open and a plain `Error` for any other call, a tree, source, panel, pool statistics, health, maintenance run,
 * maintenance preview, cancel, end of scope, transaction or key scan answer the core refused (`checkTreeAnswer`,
 * `checkSourceAnswer`, `checkKeyScanAnswer`, `checkPanelAnswer`, `checkPoolStatsAnswer`, `checkHealthAnswer`,
 * `checkMaintenanceRunAnswer`, `checkMaintenancePreviewAnswer`, `checkCancelAnswer`, `checkEndScopeAnswer`,
 * `checkTransactionAnswer`, `checkTransactionStatement`) included; an end of scope's under the call whose run it ended.
 * Its one log line names each rule and pointer, and the words of each close that failed after the refused answer,
 * through core's scrub (`loggedDefect`). The client is answered each rule and pointer where a register row grants the
 * package's words, each refusal's sentence through core's scrub, since its pointer and the key it names may hold a key
 * the package chose, and each rule alone where none does (`packageDefectAnswer`). A `HostDefectError` whose refusals
 * are each about Studio's own request is Studio's defect, and is answered as Studio's own internal error.
 *
 * Every failure `packageFailureAnswer` answers as the package's (`isPackageFailure`) it logs, once; the query route,
 * the Test Connection route (through `testConnection`'s `failure`, src/lib/api/test-connection.ts) and the route that
 * lists a typed connection's names (through `connectionContainers`' `failure`, ./connection-containers), which render
 * the answer, pass `logged` to `createErrorResponse` (src/lib/api/errors.ts), so they write no second line. A request
 * whose facades answer its failures inside (`providerMonitoring`, `providerMaintenance`), an object route's tree or
 * source read (`handleObjectRequest` in src/lib/api/object-route.ts), or a request that answers several calls of one
 * session (the cancel and the transaction routes), holds one `packageAnswers` record, which answers each failure
 * through `packageFailureAnswer` and tells its route which errors it already logged.
 *
 * A package's warnings reach the route as the host core checked and rebuilt them (`checkExecuteAnswer`); where no row
 * grants its own words they reach the client only as Studio's sentence naming their count, each logged once through
 * the same scrub (`packageWarnings`).
 */
import { type CallRefusal, type CallRefusalRule, callRefusalSentence, type Warning } from "@libredb/provider-sdk/calls";
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";
import {
  type ErrorRecordCode,
  errorCode,
  type PackageErrorKind,
  packageErrorKind,
  packageErrorPosition,
} from "@/lib/db/error-record";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  CutValueRefusal,
  DatabaseConfigError,
  DatabaseError,
  ExecutionProfileError,
  markNotSent,
  OffsetUnsupportedError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioProfileRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  TransactionLostError,
} from "@/lib/db/errors";
import {
  PROVIDER_TEXT_WITHHELD,
  type ProviderTextScrub,
  recordedProviderCode,
  scrubProviderText,
  scrubProviderWarnings,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { appendedBoundNoteOf, writtenPosition } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import { HostDefectError } from "@/lib/provider-host/access";
import { recordedReadAllowanceRefusal } from "@/lib/provider-host/package-read-allowance";
import { recordedSocketEgressRefusal } from "@/lib/provider-host/socket-egress-refusals";
import type { QueryWarning } from "@/lib/types";

/**
 * Whose defect a refusal of each rule is on a provider package's session: Studio's, for what Studio sent or when it
 * called, or the package's, for what the package answered. Typed over every rule, so a new rule cannot go unread.
 */
const REFUSAL_AUTHOR: Readonly<Record<CallRefusalRule, "studio" | "package">> = Object.freeze({
  "request-field-not-honoured": "studio",
  "request-scope-not-offered": "studio",
  "request-transaction-not-offered": "studio",
  "request-scope-in-transaction": "studio",
  "request-read-only-not-opened": "studio",
  "request-read-only-missing": "studio",
  "request-operation-not-offered": "studio",
  "request-field-empty": "studio",
  "request-placement-not-offered": "studio",
  "request-preview-not-offered": "studio",
  "request-panel-not-offered": "studio",
  "request-limit-out-of-range": "studio",
  "request-level-not-stated": "studio",
  "request-kind-not-stated": "studio",
  "request-source-not-stated": "studio",
  "request-edit-not-stated": "studio",
  "request-content-not-stated": "studio",
  "request-content-version-not-stated": "studio",
  "request-content-value-refused": "studio",
  "request-upload-not-stated": "studio",
  "request-upload-parts-not-stated": "studio",
  "request-upload-value-refused": "studio",
  "request-path-not-admitted": "studio",
  "request-cursor-unreadable": "studio",
  "request-key-scan-level-not-stated": "studio",
  "request-key-scan-database-not-stated": "studio",
  "request-reading-not-stated": "studio",
  "request-input-key-not-stated": "studio",
  "request-input-value-refused": "studio",
  "request-input-character-refused": "studio",
  "request-reading-session-not-read-only": "studio",
  "facet-not-offered": "studio",
  "call-deadline-passed": "studio",
  "call-signal-aborted": "studio",
  "refinement-key-unknown": "package",
  "refinement-unreadable": "package",
  "refinement-widens": "package",
  "batch-malformed": "package",
  "batch-over-rows": "package",
  "batch-over-bytes": "package",
  "row-not-positional": "package",
  "row-over-page": "package",
  "batch-empty-not-done": "package",
  "close-answer-unreadable": "package",
  "transaction-answer-unreadable": "package",
  "execute-answer-unreadable": "package",
  "tree-answer-unreadable": "package",
  "source-answer-unreadable": "package",
  "panel-answer-unreadable": "package",
  "pool-stats-answer-unreadable": "package",
  "health-answer-unreadable": "package",
  "maintenance-run-answer-unreadable": "package",
  "maintenance-preview-answer-unreadable": "package",
  "cancel-answer-unreadable": "package",
  "end-scope-answer-unreadable": "package",
  "metadata-only-answer-unreadable": "package",
  "key-scan-answer-unreadable": "package",
  "edit-answer-unreadable": "package",
  "content-answer-unreadable": "package",
  "upload-answer-unreadable": "package",
  "upload-write-answer-unreadable": "package",
  "upload-begin-answer-unreadable": "package",
  "open-answer-unreadable": "package",
  "test-connection-answer-unreadable": "package",
  "agent-reading-answer-unreadable": "package",
});

/** The words that open the message of the error logged for a refusal of what a provider package answered. */
export const PACKAGE_DEFECT_PREFIX =
  "The provider host refused what a provider package answered, which is a defect of the package:";

/** Whether `error` is a defect of Studio's own: a `HostDefectError` none of whose refusals is about the package's answer. */
function isStudioDefect(error: unknown): error is HostDefectError {
  return (
    error instanceof HostDefectError && error.refusals.every((refusal) => REFUSAL_AUTHOR[refusal.rule] === "studio")
  );
}

/**
 * The sentence of `refusal`, a refusal of what the package answered, through core's scrub of the connection: its
 * pointer and its name may hold a key the package chose, so the sentence is withheld whole (`PROVIDER_TEXT_WITHHELD`)
 * where it, or a reference token of its pointer as the package wrote the key, holds a credential of the connection. A
 * pointer writes `/` and `~` in a key as `~1` and `~0` (RFC 6901), which the scrub's readings do not undo, so each
 * token is read unescaped too.
 */
function scrubbedRefusalSentence(scrub: ProviderTextScrub, refusal: CallRefusal): string {
  const sentence = callRefusalSentence(refusal);
  const keys = refusal.pointer
    .split("/")
    .slice(1)
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
  const withheld = [sentence, ...keys].some((text) => scrubProviderText(scrub, text) === PROVIDER_TEXT_WITHHELD);
  return withheld ? PROVIDER_TEXT_WITHHELD : sentence;
}

/**
 * The words of `error`, a host defect with a refusal of what the package answered: the same refusals' sentences, each
 * naming its rule's place by its pointer and each through core's scrub (`scrubbedRefusalSentence`), under
 * `PACKAGE_DEFECT_PREFIX`, so they name the package as the author, where the accessor's message names Studio.
 */
function packageDefectWords(error: HostDefectError, scrub: ProviderTextScrub): string {
  return `${PACKAGE_DEFECT_PREFIX} ${error.refusals.map((refusal) => scrubbedRefusalSentence(scrub, refusal)).join(" ")}`;
}

/**
 * The error logged for `error`, a host defect with a refusal of what the package answered: `packageDefectWords`, then
 * the words of each close that failed after the refused answer, each through core's scrub of the connection.
 */
function loggedDefect(error: HostDefectError, scrub: ProviderTextScrub): Error {
  const words = packageDefectWords(error, scrub);
  if (error.closeFailures.length === 0) return new Error(words);
  const closes = error.closeFailures.map((failure) =>
    scrubProviderText(scrub, failure instanceof Error ? failure.message : String(failure)),
  );
  return new Error(`${words} Closing the result sources it handed over failed too: ${closes.join("; ")}.`);
}

/**
 * The words a client is answered for `error`, a host defect with a refusal of what the package answered, by `engine`'s
 * grant: `packageDefectWords`, through core's scrub, where its words are `"scrubbed"`, and otherwise each rule once, in
 * Studio's sentence, with no pointer, since a pointer may hold a key the package chose.
 */
function packageDefectAnswer(engine: EngineRecord, error: HostDefectError, scrub: ProviderTextScrub): string {
  if (engine.grants.ownWords === "scrubbed") return packageDefectWords(error, scrub);
  const rules = [...new Set(error.refusals.map((refusal) => refusal.rule))];
  return `${PACKAGE_DEFECT_PREFIX} it broke the ${rules.length === 1 ? "rule" : "rules"} ${rules.join(", ")}; the server's log names where.`;
}

/** Studio's sentence for a provider package's error of `call`, which names its `code`; its words go to the log only. */
function packageErrorSentence(call: string, code: ErrorRecordCode): string {
  return `The provider package's ${call} failed (${code}); the server's log holds its words.`;
}

/**
 * How the Studio class of each kind a provider package may raise (`PROVIDER_ERROR_KINDS`) is built from a message, on
 * the package's behalf, the one place core constructs a provider's class for a package: the SDK gives a package none of
 * Studio's classes, which are outside its closure, so it raises the kind as data
 * and this answers it as the class of Studio's errors that kind names. A switch over every kind, so a kind added to
 * `PROVIDER_ERROR_KINDS` fails typecheck here. `notSent` is the record's claim, which only `transaction-lost` reads, as
 * `beforeSend`: `refused-before-send` and `offset-unsupported` are not-sent by their classes, and the SDK and
 * `packageErrorKind` refuse the claim on every kind but `transaction-lost` and `refused-before-send`. `execution-profile` takes `reasonCode`, the deny code the record states (one of the SDK's
 * `PROVIDER_PROFILE_DENY_CODES`, each one of Studio's own codes, so the agent run's reason and repair sentence follow
 * it), and `PROFILE_UNSUPPORTED_BY_PROVIDER`, the code Studio answers for a package
 * that cannot serve a statement profile, where it states none. `authentication` takes `fixStatement`, the statement
 * `raisedKindAnswer` carries, as an `AuthenticationError`'s own, and `query` and `refused-before-send` take `position`,
 * the place `raisedKindAnswer` carries, as a `QueryError`'s own. The provider is left undefined, as on every answer of
 * a package's failure.
 */
function kindErrorBuilder(
  kind: ProviderErrorKind,
  notSent: boolean,
  reasonCode: ProviderProfileDenyCode | undefined,
  fixStatement: string | undefined,
  position: number | undefined,
): (message: string) => DatabaseError | ExecutionProfileError {
  switch (kind) {
    case "database":
      return (message) => new DatabaseError(message);
    case "config":
      return (message) => new DatabaseConfigError(message);
    case "connection":
      return (message) => new ConnectionError(message);
    case "transaction-lost":
      return (message) =>
        new TransactionLostError(message, undefined, undefined, undefined, notSent ? { beforeSend: true } : {});
    case "authentication":
      return (message) =>
        new AuthenticationError(message, undefined, fixStatement === undefined ? {} : { fixStatement });
    case "permission":
      return (message) => new PermissionDeniedError(message);
    case "pool-exhausted":
      return (message) => new PoolExhaustedError(message);
    case "query":
      return (message) => new QueryError(message, undefined, undefined, position);
    case "offset-unsupported":
      return (message) => new OffsetUnsupportedError(message);
    case "refused-before-send":
      return (message) => new RefusedBeforeSendError(message, undefined, undefined, position);
    case "row-budget-refusal":
      return (message) => new RowBudgetRefusal(message);
    case "byte-budget-refusal":
      return (message) => new ByteBudgetRefusal(message);
    case "time-budget-refusal":
      return (message) => new TimeBudgetRefusal(message);
    case "cut-value-refusal":
      return (message) => new CutValueRefusal(message);
    case "serialised-result-refusal":
      return (message) => new SerialisedResultRefusal(message);
    case "timeout":
      return (message) => new TimeoutError(message);
    case "cancelled":
      return (message) => new QueryCancelledError(message);
    case "execution-profile":
      return (message) => new ExecutionProfileError(message, reasonCode ?? "PROFILE_UNSUPPORTED_BY_PROVIDER");
  }
}

/**
 * The place of each failure `notePackageBound` answered in the text its user wrote: the request's own, or one statement
 * of a script, whose answer carries its words alone. The position a package states counts in the statement it was sent,
 * which Studio may have written, so a failure with no entry here, such as one of a statement the data profile composed,
 * is answered without one.
 */
const REQUEST_POSITIONS = new WeakMap<Error, number | undefined>();

/**
 * The answer of `error`, a provider package's failure of `call` raising `raised`, a kind it may raise: a fresh error of
 * that kind's class (`kindErrorBuilder`), so nothing of the raised value but what is read here reaches a client, its
 * `name` and any other member included. Where `granted`, the engine's register row grants its words: its message is
 * the error's own through core's scrub, and the record's SQLSTATE and engine code are carried, each dropped where it
 * holds a form of the connection's credential (`recordedProviderCode`), and so is the fix statement an authentication
 * refusal states, which Test Connection draws to copy, left out where it holds a form of the credential
 * (`scrubProviderText`), and the place a statement's failure has in the request's text (`REQUEST_POSITIONS`). Where
 * not, its message is Studio's sentence naming the class's own code, and no code, statement or position the package
 * chose is carried. An open's answer is marked not-sent, as the host marks every failure of a connect.
 */
function raisedKindAnswer(
  call: PackageCall,
  raised: Exclude<PackageErrorKind, { readonly kind: "internal" }>,
  error: Error,
  granted: boolean,
  scrub: ProviderTextScrub,
): DatabaseError | ExecutionProfileError {
  const fixStatement =
    granted &&
    raised.fixStatement !== undefined &&
    scrubProviderText(scrub, raised.fixStatement) === raised.fixStatement
      ? raised.fixStatement
      : undefined;
  const position = granted ? REQUEST_POSITIONS.get(error) : undefined;
  const build = kindErrorBuilder(raised.kind, raised.outcome === "not-sent", raised.reasonCode, fixStatement, position);
  const answer = build(
    granted ? scrubProviderText(scrub, error.message) : packageErrorSentence(call, errorCode(build(""))),
  );
  if (granted && answer instanceof DatabaseError) {
    const sqlState = recordedProviderCode(scrub, raised.sqlState);
    const engineCode = recordedProviderCode(scrub, raised.engineCode);
    if (sqlState !== undefined) answer.sqlstate = sqlState;
    if (engineCode !== undefined) answer.engineCode = engineCode;
  }
  if (call === "open") markNotSent(answer);
  return answer;
}

/**
 * Logs `refusals`, of what a provider package's `call` answered that Studio answers without failing the call, once as
 * the package's defect: `loggedDefect`'s words through core's scrub of the connection, under `route`, with each rule
 * refused and the caller's `fields`, which name no value of the answer. Test Connection logs here a refused list of
 * cautions an open answered, and a Test Connection check's answer the host core refused, with its engine and kind
 * (src/lib/api/test-connection.ts).
 */
export function logPackageDefect(
  call: PackageCall,
  refusals: readonly CallRefusal[],
  scrub: ProviderTextScrub,
  route: string,
  fields: Readonly<Record<string, string>> = {},
): void {
  const defect = loggedDefect(new HostDefectError(refusals), scrub);
  logger.error(`A provider package's ${call} answered what the provider host refused`, defect, {
    route,
    ...fields,
    rules: [...new Set(refusals.map((refusal) => refusal.rule))],
  });
}

/** Logs a provider package's error of `call` once, its words through core's scrub of the connection, under `route`. */
function logPackageError(call: string, error: unknown, scrub: ProviderTextScrub, route: string): void {
  logger.error(`A provider package's ${call} failed`, withholdProviderError(scrub, error), { route });
}

/**
 * Whether `error`, a failure of a provider package's call, is Studio's own: Studio's `DatabaseError` or
 * `StudioProfileRefusal` (a profile refusal is one only core constructs), or a host defect of Studio's own
 * (`isStudioDefect`). The SDK gives a package none of these classes; the instances of them a package is handed are a
 * refusal of core's socket egress service and a refusal of the run's read allowance. A caller answers each as Studio's
 * own through `studioFailureAnswer`, never as the package's.
 */
export function isStudioFailure(error: unknown): boolean {
  return error instanceof DatabaseError || error instanceof StudioProfileRefusal || isStudioDefect(error);
}

/**
 * The error Studio answers for `error`, a failure of a provider package's call that is not the package's
 * (`isPackageFailure`): a refusal core's socket egress service raised, answered from the host's record of it as a fresh
 * not-sent `DatabaseConfigError` in the sentence and code core raised it with (`recordedSocketEgressRefusal` in
 * src/lib/provider-host/socket-egress-refusals.ts), and a refusal the run's read allowance raised for a package's
 * charge, answered from the host's record of it as a fresh `ReadAllowanceExceededError` in the sentence the ledger
 * raised it with (`recordedReadAllowanceRefusal` in src/lib/provider-host/package-read-allowance.ts), each whatever
 * the object the package held holds by then; any other value as itself.
 */
export function studioFailureAnswer(error: unknown): unknown {
  return recordedSocketEgressRefusal(error) ?? recordedReadAllowanceRefusal(error) ?? error;
}

/**
 * The place in the request's own text of a place in the statement a run was handed for it, both from 1 in UTF-16 code
 * units, or undefined where it has none there: the relation a route states where the two texts differ, as it does for a
 * plan statement and for the one statement of a longer text.
 */
export type RequestPosition = (position: number) => number | undefined;

/**
 * The failure a provider package's statement answers, read against the text it was written for: `error`, the package's
 * failure of the statement `sent` that Studio wrote for the user's `written`. Where the package states a position in
 * `sent` that has a place in `written` (`writtenPosition`), that place in the request's own text (`inRequest`, for a
 * `written` that is another text) is kept for `raisedKindAnswer` to answer (`REQUEST_POSITIONS`). Any other failure has
 * no position to answer, and its words are noted where they point into a bound Studio added (`notedFailure`), which a
 * fault placed in the user's own text does not, whatever word it is at. Any value that is no `Error` and Studio's own
 * failure (`isStudioFailure`), whose sentence names no token of the bound, pass as themselves.
 */
export function notePackageBound(
  error: unknown,
  written: string,
  sent: string,
  inRequest: RequestPosition = (position) => position,
): unknown {
  if (!(error instanceof Error) || isStudioFailure(error)) return error;
  const stated = packageErrorPosition(error);
  const place = stated === undefined ? undefined : writtenPosition(stated, written, sent);
  REQUEST_POSITIONS.set(error, place === undefined ? undefined : inRequest(place));
  return place === undefined ? notedFailure(error, written, sent) : error;
}

/**
 * `error`, a package's failure of the statement `sent` that Studio wrote for `written`, noted where its message points
 * into the bound Studio added (`appendedBoundNoteOf`). The package's object is
 * never written to, a frozen one included: the noted failure is a new plain `Error` of its message and the note, with
 * the package's error as its cause and the kind it raised as data raised again under the same record (`providerError`),
 * so `packageFailureAnswer` answers it in the class and the words grant it answers the package's own. An `Error` whose
 * message is no string passes as itself, and so does every failure of a statement sent as written.
 */
function notedFailure(error: Error, written: string, sent: string): Error {
  const { message } = error;
  if (typeof message !== "string") return error;
  const note = appendedBoundNoteOf(message, written, sent);
  if (note === undefined) return error;
  const raised = packageErrorKind(error);
  const text = `${message} ${note}`;
  if (raised.kind === "internal") return new Error(text, { cause: error });
  const { kind, ...members } = raised;
  const noted = providerError(kind, { message: text, ...members });
  Object.defineProperty(noted, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return noted;
}

/**
 * Whether `packageFailureAnswer` answers `error`, a failure of an engine's call, as the package's, and so logs it once:
 * any failure that is not Studio's own (`isStudioFailure`).
 */
export function isPackageFailure(error: unknown): boolean {
  return !isStudioFailure(error);
}

/**
 * The warnings a client receives for `warnings`, the ones a provider package's `call` answered, as the host core
 * checked and rebuilt them: none for none, and otherwise Studio's one sentence naming their count. Each warning is
 * logged once under `route`, its words through core's scrub of the connection.
 */
export function packageWarnings(
  call: string,
  warnings: readonly Warning[],
  scrub: ProviderTextScrub,
  route: string,
): QueryWarning[] {
  for (const warning of scrubProviderWarnings(scrub, warnings)) {
    logger.warn(`A provider package's ${call} returned a warning`, { route, warning });
  }
  if (warnings.length === 0) return [];
  const count = warnings.length === 1 ? "1 warning" : `${warnings.length} warnings`;
  return [{ message: `The provider package returned ${count}; the server's log holds their words.` }];
}

/** The call a provider package's failure is answered for: the noun Studio's sentence and the log line name it by. */
export type PackageCall =
  | "open"
  | "execute"
  | "tree read"
  | "source read"
  | "key scan"
  | "object edit plan"
  | "object edit current read"
  | "object edit apply"
  | "content read"
  | "upload"
  | "health"
  | "panel read"
  | "pool statistics read"
  | "maintenance run"
  | "maintenance preview"
  | "cancel"
  | "transaction"
  | "Test Connection check";

/**
 * The error a route answers for `error`, a failure of the `call` of `engine`'s session, the one answer of a provider
 * package's failure on every route: Studio's own failure (`isStudioFailure`) as `studioFailureAnswer` answers it; a
 * host defect with a refusal of what the package answered logged once as `loggedDefect` and answered in
 * `packageDefectAnswer`'s words, on both grants, as a `ConnectionError`
 * marked not-sent for an open; and any other value logged once as the package's (`logPackageError`), on both grants, then answered by
 * the record's `grants.ownWords`. What it logs is exactly what `isPackageFailure` holds for. A value raising a kind as
 * data (`packageErrorKind`) is answered as a fresh error of that kind's class on every call (`raisedKindAnswer`), an
 * open's marked not-sent. Any other open's is a `ConnectionError` marked not-sent, since an open sends no statement:
 * its message the error's own through core's scrub where the words are `"scrubbed"`, and Studio's sentence naming its
 * code where they are `"code-only"` or the value is no `Error` and has no words. Any other execute's is the error as
 * raised where the words are `"scrubbed"`, answered through core's scrub by the route, and a plain `Error` with
 * Studio's sentence, kind internal and outcome unknown, where they are `"code-only"`, since the statement may have
 * run. A tree read's, a source read's, a key scan's, an object edit call's, a content read's, an upload's, a health read's, a panel
 * read's, a pool statistics read's, a maintenance run's, a maintenance preview's, a cancel's and a transaction call's
 * are answered as an execute's.
 * `call` is the noun Studio's sentence and the log line name the call by.
 */
export function packageFailureAnswer(
  engine: EngineRecord,
  call: PackageCall,
  error: unknown,
  scrub: ProviderTextScrub,
  route: string,
): unknown {
  if (!isPackageFailure(error)) return studioFailureAnswer(error);
  if (call === "open") return packageOpenFailureAnswer(engine, error, scrub, route);
  const own = loggedOwnFailure(engine, call, error, scrub, route);
  if (own.kind === "defect") return new Error(own.words);
  if (own.kind === "raised") return own.answer;
  return own.granted ? error : new Error(packageErrorSentence(call, errorCode(error)));
}

/**
 * The error a route answers for `error`, a provider package's own failure of an open of `engine`'s session, one
 * `isPackageFailure` holds for, as `packageFailureAnswer` answers an open: always an `Error`, marked not-sent, since an
 * open sends no statement. The library's providers record it as the package's own open failure
 * (src/lib/provider-host/package-open-failures.ts), a record of `Error`s.
 */
export function packageOpenFailureAnswer(
  engine: EngineRecord,
  error: unknown,
  scrub: ProviderTextScrub,
  route: string,
): Error {
  const own = loggedOwnFailure(engine, "open", error, scrub, route);
  if (own.kind === "defect") return notSentConnectionError(own.words);
  if (own.kind === "raised") return own.answer;
  return notSentConnectionError(
    own.granted && error instanceof Error
      ? scrubProviderText(scrub, error.message)
      : packageErrorSentence("open", errorCode(error)),
  );
}

/**
 * A provider package's own failure of `call`, logged once (`logPackageError`), as `packageFailureAnswer` reads it: a
 * host defect, answered in `packageDefectAnswer`'s words; a value raising a kind as data, answered by
 * `raisedKindAnswer`; or any other value, with whether the record grants its own words.
 */
function loggedOwnFailure(
  engine: EngineRecord,
  call: PackageCall,
  error: unknown,
  scrub: ProviderTextScrub,
  route: string,
):
  | { readonly kind: "defect"; readonly words: string }
  | { readonly kind: "raised"; readonly answer: DatabaseError | ExecutionProfileError }
  | { readonly kind: "internal"; readonly granted: boolean } {
  if (error instanceof HostDefectError) {
    logPackageError(call, loggedDefect(error, scrub), scrub, route);
    return { kind: "defect", words: packageDefectAnswer(engine, error, scrub) };
  }
  logPackageError(call, error, scrub, route);
  const granted = engine.grants.ownWords === "scrubbed";
  const raised = packageErrorKind(error);
  if (raised.kind !== "internal") {
    return { kind: "raised", answer: raisedKindAnswer(call, raised, error as Error, granted, scrub) };
  }
  return { kind: "internal", granted };
}

/**
 * The answer of a provider package's failure of a statement it was sent on a read-only statement session of `engine`:
 * `packageFailureAnswer`'s answer of an execute, logged once there. A value raising a kind as data keeps the class of
 * that kind that answer built. Any other is a statement failure, a `QueryError`, so the agent's repair loop and
 * MCP's statement answers read one class, in the words the record grants: Studio's sentence naming its
 * code, the package-defect words, or the error's own message through core's scrub, and Studio's sentence naming its
 * code for a value that is no `Error` and has no words; its outcome is unknown, since the statement may have run.
 * Studio's own failure is answered as `packageFailureAnswer` answers it.
 */
export function packageStatementFailure(
  engine: EngineRecord,
  error: unknown,
  scrub: ProviderTextScrub,
  route: string,
): unknown {
  const answer = packageFailureAnswer(engine, "execute", error, scrub, route);
  if (!isPackageFailure(error) || packageErrorKind(error).kind !== "internal") return answer;
  return new QueryError(
    answer instanceof Error
      ? scrubProviderText(scrub, answer.message)
      : packageErrorSentence("execute", errorCode(answer)),
  );
}

/**
 * What one request answers of `engine`'s failures: each through `packageFailureAnswer` under core's scrub of the
 * connection and the request's route, and which answers it gave for a failure it logged as the package's, so the route
 * answers each with no second log line (`logged` of `createErrorResponse` in src/lib/api/errors.ts). The facades of a
 * request (`providerMonitoring`, `providerMaintenance`) and its route share one, so a route reads by identity which
 * error was already logged, never by the error's class: a plain `Error` Studio raised outside the answered calls, such
 * as a read before the host core's install, is logged by the route as Studio's own.
 */
export interface PackageAnswers {
  readonly engine: EngineRecord;
  readonly route: string;
  /** `packageFailureAnswer(engine, call, error, scrub, route)`, remembered when it logged `error` as the package's. */
  answer(call: PackageCall, error: unknown): unknown;
  /** Whether `error` is an answer `answer` gave for a failure it logged as the package's (`isPackageFailure`). */
  logged(error: unknown): boolean;
}

/**
 * The record of one request's answers of `engine`'s failures, under core's scrub `scrub` and `route`. Its remembered
 * answers are a `Set`, not a `WeakSet`, since a granted package's failure is answered as the value it raised, which may
 * be a primitive; it lives as long as the request that holds it.
 */
export function packageAnswers(engine: EngineRecord, scrub: ProviderTextScrub, route: string): PackageAnswers {
  const logged = new Set<unknown>();
  return {
    engine,
    route,
    answer: (call, error) => {
      const answer = packageFailureAnswer(engine, call, error, scrub, route);
      if (isPackageFailure(error)) logged.add(answer);
      return answer;
    },
    logged: (error) => logged.has(error),
  };
}

/** A `ConnectionError` of `message` marked not-sent: the answer of a failed open, which sends no statement. */
function notSentConnectionError(message: string): ConnectionError {
  const failed = new ConnectionError(message);
  markNotSent(failed);
  return failed;
}
