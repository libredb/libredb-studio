import { deadlineSignal } from "@libredb/provider-sdk/calls";
import type { ErrorKind } from "@libredb/provider-sdk/errors";
import { type ObjectTree, objectTreeWithinCall } from "@/lib/api/object-tree";
import { providerTreeTarget, type ReadOnlyStatementTarget, type TreeTarget } from "@/lib/api/session-target";
import { hostCore } from "@/lib/provider-host/instance";
import { errorKind } from "@/lib/db/error-record";
import { QueryCancelledError, type ReadAllowanceExceededError, type RefusedBeforeSendError } from "@/lib/db/errors";
import { ENGINE_TOO_LARGE_TEXTS } from "@/lib/sql/read-only-refusals";
import { type ReadQueryForms, readQueryFormsOf } from "@/lib/sql/read-query-forms";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { analyzeUnderGrammar } from "@/lib/db/utils/query-limiter";
import type { ExecutionProfile } from "@/lib/db/factory";
import type { DatabaseProvider } from "@/lib/db/types";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import type { ManagedConnection } from "@/lib/seed";
import type { DatabaseType } from "@/lib/types";
import type { McpToolCall } from "../context";

/**
 * The pure rules run_read_query follows (#246).
 *
 * A failure is answered by its class, its error kind (src/lib/db/error-record.ts), never by its words: a provider's
 * or Studio's row, byte, cut-value or serialised budget refusal is answered as too large, in this server's words; a
 * time budget refusal is the timeout; a statement refused before it was sent is the provider's refusal; and any other
 * failure is the engine's, whatever its message says. A `TimeoutError` before the deadline is the engine's too: its
 * class says some timeout fired, not that it was the call's (Cassandra's coordinator, a connection's own query
 * timeout), so its own text, not a sentence claiming timeout_ms was reached, says which. `MCP_FAILURE_OF_KIND` holds one answer for every
 * kind, so a kind added to `ERROR_KINDS` fails typecheck until it is given one. Which provider sites raise a budget
 * refusal as its class is held by tests/unit/db/operations/budget-refusal-census.test.ts. Any failure that settles
 * once the deadline has passed is the deadline, answered as the deadline timer's own answer is, so which of the two
 * settles first never changes what the client reads.
 * The deadline race stops the wait for a statement, not the statement: no provider can cancel a read-only statement
 * yet (backlog D128).
 * An acquisition, and the open of a provider package's read-only metadata session or read-only statement session, waits
 * within the call too (`acquireWithinCall`, `metadataTargetWithinCall`, `statementTargetWithinCall`): the factory's
 * open is handed the call's wait, so the host's open releases the call at the same moment the race stops waiting
 * (docs/providers/CONTRACT.md, clause C-81).
 * The schema reads, inspect_schema's and the database choice's, are host core tree calls within the call too
 * (`mcpTargetTree`, clause C-82), each under the call's one deadline and the request's signal, and `treeReadWithinCall`
 * answers each read's end as a raced step's.
 *
 * The statements an engine takes and its own paging clause differ by engine, so every text that names either reads the
 * read query forms the engine's record carries (`EngineRecord.readQueryForms`, src/lib/sql/read-query-forms.ts), a
 * legacy engine's row of Studio's hand table and a provider package engine's composed from its declaration, rather
 * than one engine's words for all; the offset refusal reads the statement under the grammar the record holds.
 */

/** The kinds of read-only budget refusal a provider raises. */
export type ReadOnlyRefusalKind = "rows" | "bytes" | "cut-value" | "serialised" | "time";

/**
 * The bounds of every MCP tool's `timeout_ms`: at least 500 ms, unless a statement facet raises its own least
 * (`leastTimeout`), and at most 30000 ms, the most a timeout answer offers.
 */
export const MCP_TIMEOUT_BOUNDS_MS = { min: 500, max: 30_000 } as const;

/**
 * The result limits every MCP statement tool shares, the clause its description is filled with as `limits`. The SDK
 * counts a declared description's `limits` fill at its bound (`AGENT_MCP_DESCRIPTION_BOUND`), and Studio's census,
 * tests/unit/mcp/descriptions.test.ts, holds this clause within it.
 */
export const MCP_STATEMENT_LIMITS =
  "Returns at most max_rows rows (default 100, at most 500) and at most 32 KiB; truncated and pagination.hasMore say when rows were cut";

/** The answer a statement tool gives a failure of each kind before the deadline. */
type McpFailureClass = Exclude<ReadOnlyRefusalKind, "time"> | "timeout" | "allowance" | "not-sent" | "engine";

/**
 * One answer for every error kind, so a kind added to `ERROR_KINDS` fails typecheck until it has one. A budget
 * refusal is too large (`rows`, `bytes`, `cut-value`, `serialised`) or the timeout, Studio's and the provider's alike;
 * the call's read allowance is too large in its own sentence; a statement refused before it was sent is the
 * provider's refusal; every other kind, `timeout` among them, is the engine's error. MCP answers Studio's offset
 * refusal, and a provider's under a non-zero offset, by class before this table is read, so the `studio-offset-refusal`
 * row is never reached on an MCP statement path, and the `offset-unsupported` row only for a refusal with no offset.
 * Studio's object model refusal answers a tree read and never a statement, so its row is never reached on one either.
 */
export const MCP_FAILURE_OF_KIND: Readonly<Record<ErrorKind, McpFailureClass>> = {
  database: "engine",
  config: "engine",
  "unknown-provider": "engine",
  "provider-unavailable": "engine",
  "package-engine-unsupported": "engine",
  "not-offered": "engine",
  connection: "engine",
  "transaction-lost": "engine",
  authentication: "engine",
  permission: "engine",
  "pool-exhausted": "engine",
  query: "engine",
  "offset-unsupported": "engine",
  "studio-offset-refusal": "engine",
  "studio-object-model-refusal": "engine",
  "refused-before-send": "not-sent",
  "read-allowance-exceeded": "allowance",
  "row-budget-refusal": "rows",
  "byte-budget-refusal": "bytes",
  "time-budget-refusal": "timeout",
  "cut-value-refusal": "cut-value",
  "serialised-result-refusal": "serialised",
  "studio-row-budget-refusal": "rows",
  "studio-byte-budget-refusal": "bytes",
  "studio-time-budget-refusal": "timeout",
  timeout: "engine",
  "studio-timeout-refusal": "engine",
  cancelled: "engine",
  "execution-profile": "engine",
  "studio-profile-refusal": "engine",
  "provider-text-withheld": "engine",
  internal: "engine",
};

/** The too-large answer of each budget class, where an arm's statement language gives none of its own. */
const TOO_LARGE_TEXTS: Record<Exclude<ReadOnlyRefusalKind, "time">, string> = {
  rows: "The result has more than 1000 rows, the most this server reads for one call. Add a LIMIT of 1000 or less, or remove your own LIMIT and page with offset.",
  bytes:
    "The result is larger than 1 MiB, the most this server reads for one call. Select fewer or narrower columns, or add a smaller LIMIT.",
  "cut-value": ENGINE_TOO_LARGE_TEXTS["cut-value"],
  serialised: ENGINE_TOO_LARGE_TEXTS.serialised,
};

/**
 * `deadline` is a failure that settled at or after the call's deadline, answered as the deadline itself is; `timeout`
 * is a time budget refusal before it.
 */
export type ReadQueryFailure =
  | { readonly kind: "deadline" }
  | { readonly kind: "timeout" }
  | { readonly kind: "too-large"; readonly text: string }
  | { readonly kind: "not-sent"; readonly error: RefusedBeforeSendError }
  | { readonly kind: "engine"; readonly error: unknown };

/**
 * The answer to a failed statement, by its error kind (`MCP_FAILURE_OF_KIND`). `texts` answers a budget refusal in a
 * statement language's own words; a refusal it leaves out keeps the shared text. A kind names its class by
 * construction (`errorKind` walks the prototype chain), so the `allowance` and `not-sent` answers hold the error as
 * that class.
 */
export function classifyReadQueryFailure(
  error: unknown,
  settledAt: number,
  deadline: number,
  texts: Partial<Record<Exclude<ReadOnlyRefusalKind, "time">, string>> = {},
): ReadQueryFailure {
  if (settledAt >= deadline) return { kind: "deadline" };
  const answer = MCP_FAILURE_OF_KIND[errorKind(error)];
  switch (answer) {
    case "timeout":
      return { kind: "timeout" };
    // The call's read allowance, refused by this server before anything was sent: its own sentence, never the
    // database's error.
    case "allowance":
      return { kind: "too-large", text: (error as ReadAllowanceExceededError).message };
    // Any other statement refused before it was sent, a provider's own fence: the error itself, which the caller
    // renders as the provider's text behind a notice naming it, never as the database's error.
    case "not-sent":
      return { kind: "not-sent", error: error as RefusedBeforeSendError };
    case "engine":
      return { kind: "engine", error };
    default:
      return { kind: "too-large", text: texts[answer] ?? TOO_LARGE_TEXTS[answer] };
  }
}

/**
 * The read query forms of the engine `type` names, read from its served record (`servedEngineRecord`).
 *
 * @throws {UnknownProviderError} When `type` names no engine the server serves.
 * @throws {Error} Naming the engine, for a record that carries no read query forms (`readQueryFormsOf`).
 */
function formsOf(type: DatabaseType): ReadQueryForms {
  return readQueryFormsOf(servedEngineRecord(type));
}

/**
 * Whether the statement Studio sends for a page of `type`'s SQL can be paged with an offset; where it cannot, no offset
 * is ever named or taken.
 */
export function pagesWithOffset(type: DatabaseType): boolean {
  return formsOf(type).pagesWithOffset;
}

/**
 * The budget refusals in `type`'s words where they differ from the shared ones: an engine with no offset is never told
 * to page with one, and an engine with no `LIMIT` is told its own row limiting clause.
 */
export function tooLargeTextsOf(type: DatabaseType): Partial<Record<"rows" | "bytes", string>> {
  const { rowLimit, paging } = formsOf(type);
  if (rowLimit !== undefined) {
    return {
      rows: `The result has more than 1000 rows, the most this server reads for one call. Add ${rowLimit.add} with n of 1000 or less, or remove your own ${rowLimit.own} and page with offset.`,
      bytes: `The result is larger than 1 MiB, the most this server reads for one call. Select fewer or narrower columns, or add ${rowLimit.add} with a smaller n.`,
    };
  }
  if (pagesWithOffset(type)) return {};
  return {
    rows: `The result has more than 1000 rows, the most this server reads for one call. Add a LIMIT of 1000 or less, and page it in SQL: ${paging}.`,
  };
}

export function inSqlPaging(type: DatabaseType): string {
  return `Page it in SQL: ${formsOf(type).paging}.`;
}

export function moreRowsThanPageableHint(type: DatabaseType): string {
  return `More rows exist than this result holds, and this query cannot be paged with offset. ${inSqlPaging(type)}`;
}

export const ROW_OVER_CAP_TEXT =
  "One row of this result is larger than the 32 KiB result limit. Select fewer or narrower columns, for example a substring of a long text column.";

const NOT_PAGEABLE_TEXT = "This statement's result cannot be paged. Call again without offset.";

/**
 * Which of the three cases kept the statement from being paged, read under the grammar the engine's record holds
 * (`EngineRecord.statementGrammar`).
 *
 * @throws {Error} Naming the engine, a host defect, for a record that carries read query forms and no statement
 *   grammar, which composition never builds.
 */
export function offsetRefusalText(sql: string, type: DatabaseType): string {
  const engine = servedEngineRecord(type);
  const { rowLimit, paging, pagesWithOffset: offsetPages } = readQueryFormsOf(engine);
  if (engine.statementGrammar === null) {
    throw new Error(`run_read_query holds read query forms for ${engine.id}, whose record holds no statement grammar`);
  }
  const info = analyzeUnderGrammar(sql, engine.statementGrammar);
  if (info.type !== "SELECT") return NOT_PAGEABLE_TEXT;
  if (!offsetPages) {
    return `This engine's SQL has no OFFSET, so this query cannot be paged with offset. Page it in SQL: ${paging}.`;
  }
  if (!info.hasLimit) return `This query cannot be paged with offset. Page it in SQL: ${paging}.`;
  return `This query has its own ${rowLimit?.own ?? "LIMIT or TOP"}, so it cannot be paged with offset. Remove it and page with offset, or page it in SQL: ${paging}.`;
}

/** The timeout answer of every statement tool; more time is offered only below the most `timeout_ms` allows. */
export function timeoutText(timeoutMs: number): string {
  const more = timeoutMs < MCP_TIMEOUT_BOUNDS_MS.max ? `, or raise timeout_ms up to ${MCP_TIMEOUT_BOUNDS_MS.max}` : "";
  return `The statement did not finish within timeout_ms (${timeoutMs} ms). Narrow it${more}.`;
}

export function nextPageHint(nextOffset: number): string {
  return `Call again with offset ${nextOffset} for the next page.`;
}

export function fenceRefusalText(code: string, type: DatabaseType): string {
  return `The statement was refused before it reached the database (${code}). On this engine run_read_query runs one read-only statement: ${formsOf(type).statements}.`;
}

export function profileRefusalText(message: string, engines: string, tool: string): string {
  // #1462: inspect_schema runs under the same role-checking profile on PostgreSQL, so
  // it is not true that inspect_schema works on every engine; and an ExecutionProfileError
  // message (packages/provider-postgres/src/session.ts's assertAgentRoleIsUnprivileged) already ends in a period, so
  // appending unconditionally produced a double period. Strip any trailing ones first.
  const sentence = message.replace(/\.+$/, "");
  return `${tool} cannot run on this connection: ${sentence}. It runs on ${engines}.`;
}

export type Raced<T> =
  | { readonly kind: "settled"; readonly value: T }
  | { readonly kind: "failed"; readonly error: unknown; readonly settledAt: number }
  | { readonly kind: "cancelled" }
  | { readonly kind: "timeout" };

/** One awaited step of a call, raced against the call's signal and its deadline; nothing starts late. */
export async function raceDeadline<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  deadline: number,
): Promise<Raced<T>> {
  if (signal.aborted) return { kind: "cancelled" };
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { kind: "timeout" };
  const settled = (async () => work())().then(
    (value): Raced<T> => ({ kind: "settled", value }),
    (error: unknown): Raced<T> => ({ kind: "failed", error, settledAt: Date.now() }),
  );
  const interrupted = Promise.withResolvers<Raced<T>>();
  const onAbort = () => interrupted.resolve({ kind: "cancelled" });
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => interrupted.resolve({ kind: "timeout" }), remaining);
  try {
    return await Promise.race([settled, interrupted.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * An open of the call's connection, `open`, waited for within the call: it is handed a wait whose signal aborts when the
 * request's signal does or at `deadline` (`deadlineSignal`), so the host's open releases this call with that reason, and
 * it is raced against the same signal and deadline (`raceDeadline`), so the call's one deadline also bounds every step
 * of the open the wait does not reach, and nothing starts late. A failure that is the wait's own reason, by reference,
 * is that wait ending: `cancelled` when the request left, `timeout` otherwise, never a failure of the open.
 */
async function openWithinCall<T>(
  tool: McpToolCall,
  open: (wait: OpenWait) => Promise<T>,
  deadline: number,
): Promise<Raced<T>> {
  // The wait is built only once the step starts, so a step `raceDeadline` never starts arms no deadline timer.
  const handed: { wait?: OpenWait } = {};
  const raced = await raceDeadline(
    () => {
      handed.wait = { signal: deadlineSignal(deadline, tool.signal) };
      return open(handed.wait);
    },
    tool.signal,
    deadline,
  );
  if (raced.kind !== "failed" || handed.wait === undefined || raced.error !== handed.wait.signal.reason) return raced;
  return tool.signal.aborted ? { kind: "cancelled" } : { kind: "timeout" };
}

/** The connection's acquisition under `profile`, waited for within the call (`openWithinCall`). */
export function acquireWithinCall(
  tool: McpToolCall,
  listed: ManagedConnection,
  profile: ExecutionProfile,
  deadline: number,
): Promise<Raced<DatabaseProvider>> {
  return openWithinCall(tool, (wait) => tool.context.acquire(listed, profile, wait), deadline);
}

/**
 * The tree target of the connection's read-only metadata session, a provider package's record's, waited for within the
 * call (`openWithinCall`, `McpConnectionContext.metadataTarget`).
 */
export function metadataTargetWithinCall(
  tool: McpToolCall,
  listed: ManagedConnection,
  deadline: number,
): Promise<Raced<TreeTarget>> {
  return openWithinCall(tool, (wait) => tool.context.metadataTarget(listed, wait), deadline);
}

/**
 * The read-only execute's target of the connection's read-only statement session, a provider package's record's,
 * waited for within the call (`openWithinCall`, `McpConnectionContext.statementTarget`).
 */
export function statementTargetWithinCall(
  tool: McpToolCall,
  listed: ManagedConnection,
  deadline: number,
): Promise<Raced<ReadOnlyStatementTarget>> {
  return openWithinCall(tool, (wait) => tool.context.statementTarget(listed, wait), deadline);
}

/**
 * The time refusal of MCP's own tree reads, built only by `mcpTargetTree`: a read the call's deadline ended. Module
 * private, so a provider's own timeout error can never be read as the call's deadline.
 */
class McpCallDeadline extends Error {
  constructor() {
    super("The MCP call's deadline ended a schema read before it answered.");
    this.name = "McpCallDeadline";
  }
}

/**
 * The object tree of `target`'s session within one MCP call (clause C-82): every read one host core tree call under the
 * call's one `deadline` and the request's `signal`, a read's failure after the call stopped waiting logged under
 * `/api/mcp`.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any read.
 * @throws {FacetNotOfferedError} Not-sent, before any read, when the session does not offer `objects.tree`.
 */
export function mcpTargetTree(target: TreeTarget, signal: AbortSignal, deadline: number): ObjectTree {
  return objectTreeWithinCall(target, {
    deadline,
    caller: signal,
    timeRefusal: () => new McpCallDeadline(),
    route: "/api/mcp",
  });
}

/**
 * The object tree of `provider` within one MCP call (`mcpTargetTree`), on its bridged session (`providerTreeTarget`).
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before the provider's capabilities
 *   are read and before any read.
 */
export function mcpObjectTree(provider: DatabaseProvider, signal: AbortSignal, deadline: number): ObjectTree {
  // The boot order is read first, so a call before the host core's install is refused by name before the bridged
  // session is built, which reads the provider's capabilities; the facade reads the installed core again for its reads.
  hostCore();
  return mcpTargetTree(providerTreeTarget(provider), signal, deadline);
}

/**
 * One read of an `mcpTargetTree`, answered as a raced step: its value by reference; `timeout` when the call's deadline
 * ended it; `cancelled` when the request left (`QueryCancelledError` while `signal` has aborted); otherwise the
 * provider's failure by reference with the time it settled, a provider's own timeout or cancel error among them.
 */
export async function treeReadWithinCall<T>(read: () => Promise<T>, signal: AbortSignal): Promise<Raced<T>> {
  try {
    return { kind: "settled", value: await read() };
  } catch (error) {
    if (error instanceof McpCallDeadline) return { kind: "timeout" };
    if (error instanceof QueryCancelledError && signal.aborted) return { kind: "cancelled" };
    return { kind: "failed", error, settledAt: Date.now() };
  }
}
