/**
 * The run-history index: one append-only stream per actor, folded into the
 * conversation list the history surface reads (#830).
 *
 * The run ledger itself has no enumeration — every stream method is addressed by
 * a run id, and nothing lists ids. The history index is the enumeration: a run
 * appends one self-contained entry when it opens and one when it finishes to a
 * stream named after its actor, and the listing folds that stream into
 * conversations. It is a second write next to the run ledger, deliberately: the run ledger stays the
 * authority on what a run DID, and the index is only how a user finds runs to
 * open. A listing built from the index can therefore be stale or incomplete
 * without ever contradicting the ledger: the ledger is what a reopened run reads.
 *
 * Three properties the design rests on:
 *
 *  - **The stream name is a fixed-width hash.** `sha256(sessionId)` is 64 hex
 *    characters for every input, so a session id of any shape (an email, an
 *    OIDC subject at its issuer) reaches a stream name of one charset and one length without
 *    a charset audit, and two sessions never share a name.
 *  - **Entries are inert and self-contained.** Everything the listing needs of a
 *    finished run is in its entry, so the listing opens no ledger for it. Only a run
 *    that has an opened entry and no finished one is looked up in its own ledger,
 *    because an index cannot say whether a process is still alive (`run-state.ts`).
 *  - **Reading is forward-tolerant.** A line that is not one of the entries this
 *    build knows (unparseable, a future kind, or a field this build does not know how
 *    to validate) is skipped rather than fatal. The run ledger must refuse
 *    malformed lines because it is the record a resumed drive acts on; the index
 *    is a pointer list, and a pointer list that refuses to read over one bad line
 *    would take down the whole history, which the ledger's own record does not.
 */

import { createHash } from "node:crypto";

import { AGENT_HISTORY_MAX_CONVERSATIONS, AGENT_HISTORY_PAGE_DEFAULT } from "./execution-policy";
import type {
  AgentConversationStep,
  AgentConversationSummary,
  AgentRunMode,
  AgentRunTerminalStatus,
  AgentRunWorkflowType,
} from "./types";

/** Stream-name prefix, so one actor's index sits beside the run ledgers it points at. */
const AGENT_HISTORY_STREAM_PREFIX = "agent-history-";

/**
 * The stream one actor's runs are indexed under.
 *
 * Fixed-width hex on purpose; see the module docblock. A session id is the
 * session's principal (src/lib/session-principal.ts), the same value
 * `AgentRunActor.sessionId` carries, so a user's history survives a re-login and
 * is never shared with another user of the same display name.
 */
export function historyStreamName(sessionId: string): string {
  return `${AGENT_HISTORY_STREAM_PREFIX}${createHash("sha256").update(sessionId).digest("hex")}`;
}

/** What both entries of a run say. */
interface AgentHistoryLineBase {
  readonly atMs: number;
  readonly runId: string;
  readonly sessionId: string;
  /** The conversation this run belongs to; `runId` for a thread's first step. */
  readonly threadId: string;
  readonly objective: string;
  readonly workflowType: AgentRunWorkflowType;
  readonly mode: AgentRunMode;
  readonly connectionId: string;
  /** The database of a connection that reaches a whole server. A line an earlier Studio wrote has none. */
  readonly catalog?: string;
}

/**
 * A run that was opened, `atMs` being the moment.
 *
 * Written by the store's `openRun` before the run's own header, so a conversation that is being answered is found from
 * another browser (#3890). An opened entry whose run has no ledger is what a crash between the two writes leaves, and
 * the reader leaves such a run out.
 */
export interface AgentHistoryOpening extends AgentHistoryLineBase {
  readonly kind: "history-opened";
}

/**
 * One finished run, as the index records it.
 *
 * Written once, by `run-service.ts`'s `finalize`, which is the single path every
 * terminal run goes through.
 */
export interface AgentHistoryEntry extends AgentHistoryLineBase {
  readonly kind: "history-finished";
  readonly createdAtMs: number;
  readonly status: AgentRunTerminalStatus;
  /**
   * The goal verifier's verdict: `true` when the run answered, `false` when it
   * did not, and `null` when there is no verdict to report — a run that ended
   * before it entered the loop.
   */
  readonly answered: boolean | null;
}

export type AgentHistoryLine = AgentHistoryOpening | AgentHistoryEntry;

/** One question of a conversation as the index knows it: `status` is null while no finished entry was written. */
export type AgentIndexedQuestion = Omit<AgentConversationStep, "status"> & {
  readonly status: AgentRunTerminalStatus | null;
};

/** A conversation as the index knows it, its questions in the order they were first recorded. */
export interface AgentIndexedConversation {
  readonly threadId: string;
  readonly steps: readonly AgentIndexedQuestion[];
}

/** The database a conversation is about: its connection, and the one of its databases where that reaches many. */
export interface AgentConversationDatabase {
  readonly connectionId: string;
  readonly catalog?: string;
}

/** The conversations about one database, or with `others` those about every other one. */
export interface AgentHistoryFilter extends AgentConversationDatabase {
  readonly others: boolean;
}

/** Which conversations of a person are listed: one page of them all, or of those `of` names. */
export interface AgentHistoryQuery {
  readonly limit?: number;
  readonly cursor?: AgentHistoryCursor;
  readonly of?: AgentHistoryFilter;
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["succeeded", "failed", "cancelled"]);
const MODES: ReadonlySet<string> = new Set(["planning", "agent"]);
const WORKFLOW_TYPES: ReadonlySet<string> = new Set([
  "investigation",
  "query-optimization",
  "database-assessment",
  "operations",
  "data-analysis",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads one index line back, or `null` when the line is not a usable entry.
 *
 * Narrowed rather than trusted, for the reason `conversation-wire.ts`'s readers
 * narrow: an index survives an upgrade, so a line written by a later build must
 * read as absent rather than as a half-read entry behind a sentence about it.
 */
export function parseHistoryEntry(line: string): AgentHistoryLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || (parsed.kind !== "history-finished" && parsed.kind !== "history-opened")) return null;
  const candidate = parsed as Record<string, unknown>;

  if (
    typeof candidate.atMs !== "number" ||
    typeof candidate.runId !== "string" ||
    typeof candidate.sessionId !== "string" ||
    typeof candidate.threadId !== "string" ||
    typeof candidate.objective !== "string" ||
    !isWorkflowType(candidate.workflowType) ||
    !isMode(candidate.mode) ||
    typeof candidate.connectionId !== "string" ||
    (candidate.catalog !== undefined && typeof candidate.catalog !== "string")
  ) {
    return null;
  }

  const shared: AgentHistoryLineBase = {
    atMs: candidate.atMs,
    runId: candidate.runId,
    sessionId: candidate.sessionId,
    threadId: candidate.threadId,
    objective: candidate.objective,
    workflowType: candidate.workflowType,
    mode: candidate.mode,
    connectionId: candidate.connectionId,
    ...catalogOf(candidate.catalog),
  };
  if (parsed.kind === "history-opened") return { kind: "history-opened", ...shared };

  const { createdAtMs, status, answered } = candidate;
  if (typeof createdAtMs !== "number" || !isTerminalStatus(status) || !isAnswered(answered)) return null;
  return { kind: "history-finished", ...shared, createdAtMs, status, answered };
}

const catalogOf = (catalog: string | undefined): { readonly catalog?: string } =>
  catalog === undefined ? {} : { catalog };

function isTerminalStatus(value: unknown): value is AgentRunTerminalStatus {
  return typeof value === "string" && TERMINAL_STATUSES.has(value);
}

function isMode(value: unknown): value is AgentRunMode {
  return typeof value === "string" && MODES.has(value);
}

function isWorkflowType(value: unknown): value is AgentRunWorkflowType {
  return typeof value === "string" && WORKFLOW_TYPES.has(value);
}

function isAnswered(value: unknown): value is boolean | null {
  return value === true || value === false || value === null;
}

/**
 * When a conversation last changed: the latest time any of its questions ended, or was asked where it has no end.
 * The list is sorted by it and its cursors carry it.
 */
export function latestAtMs(conversation: AgentIndexedConversation): number {
  return conversation.steps.reduce((latest, { updatedAtMs }) => Math.max(latest, updatedAtMs), 0);
}

/**
 * The database a conversation is about. All its questions are asked on one, so it is the one any of its lines names:
 * those an earlier Studio wrote name none.
 */
export function conversationDatabase({ steps }: AgentIndexedConversation): AgentConversationDatabase {
  return {
    connectionId: steps[0].connectionId,
    ...catalogOf(steps.find(({ catalog }) => catalog !== undefined)?.catalog),
  };
}

/** Whether a conversation is one of those a filter names. */
export function isListedBy({ connectionId, catalog, others }: AgentHistoryFilter) {
  return (conversation: AgentIndexedConversation): boolean => {
    const about = conversationDatabase(conversation);
    return (about.connectionId === connectionId && about.catalog === catalog) !== others;
  };
}

/** What a run's entry says about it; an opened one has no ending to tell. */
function questionOf(entry: AgentHistoryLine): AgentIndexedQuestion {
  const { runId, objective, workflowType, mode, connectionId, catalog, atMs } = entry;
  const ending =
    entry.kind === "history-finished"
      ? { status: entry.status, answered: entry.answered, createdAtMs: entry.createdAtMs }
      : { status: null, answered: null, createdAtMs: atMs };
  return { runId, objective, workflowType, mode, connectionId, ...catalogOf(catalog), ...ending, updatedAtMs: atMs };
}

/**
 * Folds index entries into conversations, newest first.
 *
 * Entries are already in append order, so a thread's steps end up oldest first
 * with no second sort: a run keeps the place of its first entry. The retention cap is a READ bound: the index stream is
 * never trimmed, so this is the only place the cap applies.
 */
export function foldHistoryEntries(
  entries: readonly AgentHistoryEntry[],
  maxConversations?: number,
): readonly AgentConversationSummary[];
export function foldHistoryEntries(
  entries: readonly AgentHistoryLine[],
  maxConversations?: number,
): readonly AgentIndexedConversation[];
export function foldHistoryEntries(
  entries: readonly AgentHistoryLine[],
  maxConversations: number = AGENT_HISTORY_MAX_CONVERSATIONS,
): readonly AgentIndexedConversation[] {
  const byThread = new Map<string, Map<string, AgentIndexedQuestion>>();
  // One step per run, however many times the index saw that run: `finalize` is
  // the single writer, but a retried or double-driven finish could append the
  // same run twice, and the fold must collapse that into one step rather than
  // let a duplicate rewrite the conversation. A run id is the identity, so the
  // first finished entry wins over every other entry of the run, the opened one included.
  const threadOfRun = new Map<string, string>();
  for (const entry of entries) {
    const threadId = threadOfRun.get(entry.runId) ?? entry.threadId;
    threadOfRun.set(entry.runId, threadId);
    let steps = byThread.get(threadId);
    if (steps === undefined) byThread.set(threadId, (steps = new Map()));
    const known = steps.get(entry.runId);
    if (known !== undefined && (known.status !== null || entry.kind === "history-opened")) continue;
    // A Map keeps the place of a key that is set again, which is what keeps the order the questions were asked in.
    // A run of an earlier Studio can end under this one, or the other way round, so either line may name its database.
    steps.set(entry.runId, { ...catalogOf(known?.catalog), ...questionOf(entry) });
  }

  const summaries: AgentIndexedConversation[] = [];
  for (const [threadId, steps] of byThread) summaries.push({ threadId, steps: [...steps.values()] });

  // Newest conversation first; a tie on the timestamp is broken by the
  // thread id so the order is total and therefore stable across pages.
  summaries.sort((a, b) => {
    const aAt = latestAtMs(a);
    const bAt = latestAtMs(b);
    if (aAt !== bAt) return bAt - aAt;
    // Thread ids are unique by construction (one conversation per thread), so a
    // tie on the timestamp is settled by the id and the comparator never sees two
    // equal ids.
    return a.threadId < b.threadId ? -1 : 1;
  });

  return summaries.slice(0, maxConversations);
}

/** The opaque cursor one history page hands back for the page after it. */
export interface AgentHistoryCursor {
  readonly updatedAtMs: number;
  readonly threadId: string;
}

/**
 * Encodes a cursor as `<updatedAtMs>.<threadId>`.
 *
 * A thread id is a run id (`[A-Za-z0-9_]{1,64}`), so it never contains `.` and
 * the join is unambiguous. Carrying both values is what makes a page boundary
 * correct when two conversations share a finish timestamp: `<` on the pair, not
 * on the timestamp alone.
 */
export function encodeHistoryCursor(cursor: AgentHistoryCursor): string {
  return `${cursor.updatedAtMs}.${cursor.threadId}`;
}

/** Decodes a cursor, or `null` when the caller sent something this build cannot read. */
export function decodeHistoryCursor(raw: string): AgentHistoryCursor | null {
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const updatedAtMs = Number(raw.slice(0, dot));
  const threadId = raw.slice(dot + 1);
  if (!Number.isInteger(updatedAtMs) || updatedAtMs < 0) return null;
  if (!/^[A-Za-z0-9_]{1,64}$/.test(threadId)) return null;
  return { updatedAtMs, threadId };
}

export interface AgentHistoryPage<Conversation extends AgentIndexedConversation = AgentConversationSummary> {
  readonly conversations: readonly Conversation[];
  /** The cursor for the page after this one, or `null` when there is no more. */
  readonly nextCursor: string | null;
}

/**
 * Slices a bounded, already-sorted conversation list into one page.
 *
 * `cursor` is exclusive: the page starts at the first conversation strictly
 * older than the cursor's position, so a caller that replays the cursor it was
 * handed gets the rest and nothing twice.
 */
export function paginateHistory<Conversation extends AgentIndexedConversation>(
  summaries: readonly Conversation[],
  options: { readonly limit?: number; readonly cursor?: AgentHistoryCursor },
): AgentHistoryPage<Conversation> {
  const limit = options.limit ?? AGENT_HISTORY_PAGE_DEFAULT;

  let start = 0;
  if (options.cursor !== undefined) {
    const { updatedAtMs, threadId } = options.cursor;
    // The list is sorted newest-first, with a tie on the finish timestamp
    // broken by ASCENDING thread id. The cursor is the last item of the
    // previous page, so the next page begins at the first item that sorts
    // strictly AFTER it: an older timestamp, or the same timestamp with a
    // greater thread id.
    const found = summaries.findIndex((summary) => {
      const at = latestAtMs(summary);
      if (at !== updatedAtMs) return at < updatedAtMs;
      return summary.threadId > threadId;
    });
    start = found < 0 ? summaries.length : found;
  }

  const page = summaries.slice(start, start + limit);
  const last = page[page.length - 1];
  const hasMore = start + limit < summaries.length;

  return {
    conversations: page,
    nextCursor:
      hasMore && last !== undefined
        ? encodeHistoryCursor({ updatedAtMs: latestAtMs(last), threadId: last.threadId })
        : null,
  };
}
