/**
 * The durable ledger one agent run is made of (#329, epic #325).
 *
 * A run has no mutable row anywhere: it IS its append-only ledger, and the
 * `AgentRunRecord` a caller reads is a fold over that ledger. Two consequences
 * are the whole reason for the shape:
 *
 *  - A restarted process reads back exactly what the previous one wrote, because
 *    there is no in-memory state to lose and nothing to reconcile. Status,
 *    history, which steps settled and whether a cancellation is pending are all
 *    derived from the same ordered entries.
 *  - A tool invocation can be recorded BEFORE its effect. That ordering is what
 *    makes "no tool execution is performed twice" provable after a crash: a step
 *    whose invocation is on disk is never re-performed, even when its outcome
 *    never made it there. The run service owns that rule; this module owns the
 *    durability it rests on.
 *
 * **The substrate is the durable backend T1 selects**, reached through the four
 * `world.streams` methods every sanctioned world implements (`AgentLedgerWorld`). Nothing
 * here knows which world it has: the zero-config local backend and the opt-in
 * multi-replica one satisfy the same seam, so the ledger inherits whichever durability the operator configured
 * instead of introducing a second storage mechanism next to it.
 *
 * Three deliberate boundaries, each of which a reader would otherwise have to
 * infer:
 *
 *  - **This module enforces one lifecycle boundary, and only one.** `append`
 *    refuses once the run's stream has been closed in this process
 *    (`RUN_ALREADY_CLOSED`), because the backend reports success for a write to a
 *    closed stream while `read` never returns the entry — silent loss, which is the
 *    worse failure mode and the one this guard exists to make loud. Everything
 *    else stays the run service's: whether the run exists, whether it is terminal,
 *    and whether it is allowed to emit a given event are all decided there, from
 *    the view it reads before every operation, and keeping them out of here means
 *    one round trip per append rather than two. The remaining cost of the split is
 *    real and measured rather than assumed: appending to a run that was never
 *    opened produces a headerless ledger, which every later read then refuses.
 *  - **Opening a run is read-then-append with no fencing.** Two concurrent opens
 *    on one caller-supplied id therefore write two headers, and a second header is
 *    permanent corruption to the fold (below) rather than a race one side wins.
 *    Run creation has to be serialized by its caller; backlog B5 records
 *    that constraint and what would lift it.
 *  - **Every entry passes `assertPersistableState` before it is written**, so the
 *    inertness rule T2 defined is enforced at the only place that can enforce it —
 *    the write. A refusal there is a refusal to persist: nothing is written.
 *    Per T2, a non-`AgentStateError` throw from the guard (a genuine stack
 *    exhaustion) is a legitimate refusal channel and is deliberately not caught.
 *  - **A run id may not contain `-`.** The 4.x local backend selected a stream's
 *    chunk files by the prefix `<streamName>-`, so with dashes allowed, run `a`'s
 *    ledger would also have read run `a-b`'s entries. The 5.x backends match a
 *    stream name exactly, and the charset stays: run ids already written keep
 *    their shape, and an id is one token in every stream name built from it. The
 *    parser re-checks the header's own run id as a second line of defence.
 *  - **A ledger is read in the vocabulary its header names.** `read` checks the
 *    header's statement language, workflow and goal verifier before any other
 *    line is parsed; a header naming one this build does not hold, or holds as
 *    retired, is refused by name (`AgentRunUnavailableError`), and the ledger is
 *    left as it was for a Studio that has the id. `stream` does not check the
 *    header: it relies on its caller having read the run first, as
 *    `AgentRunService.follow` does.
 */

import { randomUUID } from "node:crypto";
import { AGENT_ANSWER_TEXT_STREAM_PREFIX, type AgentTextStreamLine, isAnswerText } from "./answer-text";
import type { AgentAttachment } from "./attachments";
import type { AgentColumnValuesRequest } from "./column-values-request";
import { AGENT_HISTORY_MAX_CONVERSATIONS } from "./execution-policy";
import { getAgentRuntimeConfig } from "./config";
import { AGENT_RUN_ID_PATTERN } from "./run-id";
import {
  type AgentHistoryCursor,
  type AgentHistoryEntry,
  type AgentHistoryLine,
  type AgentHistoryOpening,
  type AgentHistoryPage,
  type AgentHistoryQuery,
  type AgentIndexedConversation,
  foldHistoryEntries,
  historyStreamName,
  isListedBy,
  paginateHistory,
  parseHistoryEntry,
} from "./history";
import type { AgentStatementLanguageId } from "./agent-manifest";
import type { AgentGoalVerifierId } from "./goal-verifier";
import { type AgentFollowedEntry, followRun } from "./run-follow";
import { readFlatDeclaredEvidence } from "./languages/server";
import { type AgentRunHeaderRefusal, RUN_HEADER_REASON_VERB, runHeaderRefusal } from "./run-ledger-ids";
import { assertPersistableState } from "./state-guard";
import { streamedLedgerEntry } from "./streamed-entry";
import {
  type AgentChosenContainers,
  type AgentThreadHeader,
  type AgentRunActor,
  type AgentRunEvent,
  type AgentPermission,
  type AgentRunMode,
  type AgentRunNote,
  type AgentRunRecord,
  type AgentRunStatus,
  type AgentRunWorkflowReading,
  type AgentRunWorkflowSource,
  type AgentRunWorkflowType,
  DEFAULT_AGENT_WORKFLOW_READING,
  DEFAULT_AGENT_WORKFLOW_SOURCE,
  DEFAULT_AGENT_WORKFLOW_TYPE,
  AgentToolProtocol,
} from "./types";

/** Stream-name prefix, so one world may carry ledgers next to other streams. */
export const AGENT_LEDGER_STREAM_PREFIX = "agent-ledger-";

/**
 * The stream that names every run this world holds: one line per opened run, the run id and nothing else, written by
 * `openRun` before the run's header. The resume sweep reads it to find runs, because a world's stream API lists the
 * streams of one run only. A crash between the index line and the header leaves an id with no ledger, which `read`
 * answers as `null`; the other order would leave a ledger nothing lists, which no sweep would ever resume.
 */
export const AGENT_RUN_INDEX_STREAM = "agent-runs";

/**
 * Which event kinds a ledger line may carry: the core's own, and every kind a language pack declares. A provider
 * package's curated reading writes under the core's own `declared-evidence`, its spelling a member of the line, so a
 * line is admitted whatever the installed catalog states, and a spelling its language no longer states stays readable.
 * A kind outside this set is read by `parseEntry` only as a flat evidence line a served declared language states.
 *
 * Derived from a total record rather than written as an array, because the failure
 * mode of the array was demonstrated: adding `closing-statement` to `AgentRunEvent`
 * left this list behind, and the first run to write one made its own ledger
 * unreadable — the validator rejected an event the writer had just appended. An array
 * of the union's own type does not catch that; only exhaustiveness does. Add a kind to
 * the contract now and `bun run typecheck` fails here until it is admitted.
 */
const EVENT_KINDS: ReadonlySet<string> = new Set(
  Object.keys({
    "run-started": true,
    "run-paused": true,
    "run-resumed": true,
    "driver-resolved": true,
    "context-captured": true,
    "context-reused": true,
    "context-unavailable": true,
    "statement-drafted": true,
    "tool-invoked": true,
    "tool-completed": true,
    "tool-refused": true,
    "report-composed": true,
    "table-profiled": true,
    "plan-comparison": true,
    recommendation: true,
    "call-held": true,
    "call-declined": true,
    "model-stopped-saying": true,
    "guidance-issued": true,
    "closing-statement": true,
    "plan-statement-drafted": true,
    "answer-composed": true,
    "declared-evidence": true,
    "run-finished": true,
  } satisfies Record<AgentRunEvent["kind"], true>),
);

/**
 * What a ledger line can be. The header is written once; `event` carries one of
 * T2's semantic events verbatim; `cancellation-requested` is a control record and
 * deliberately NOT an `AgentRunEvent` — T2 pinned that union closed, and a request
 * to stop is not something that has happened to the run yet. The run is still
 * running until its own loop reaches a checkpoint and finishes it.
 */
export type AgentLedgerEntry =
  | {
      readonly kind: "run-opened";
      readonly atMs: number;
      readonly runId: string;
      readonly mode: AgentRunMode;
      /** Absent on a run that was opened by mode and workflow; see `AgentRunRecord.permission`. */
      readonly permission?: AgentPermission;
      /**
       * Optional, and only on the READ side: `openRun` always writes one. A header
       * written before this field existed folds to
       * `DEFAULT_AGENT_WORKFLOW_TYPE`, which `tests/unit/lib/agent/ledger-compatibility.test.ts`
       * asserts against a real pre-change ledger rather than a hand-written one.
       */
      readonly workflowType?: AgentRunWorkflowType;
      /**
       * Optional on the READ side for the same reason `workflowType` is: `openRun`
       * always writes one, and a header written before this field existed folds to
       * `DEFAULT_AGENT_WORKFLOW_SOURCE` — `"chosen"`, because there was no classifier
       * then and every such run carried a workflow its caller sent explicitly.
       */
      readonly workflowSource?: AgentRunWorkflowSource;
      /**
       * Optional on the READ side for the same reason `workflowType` is: `openRun`
       * always writes one, and a header written before this field existed folds to
       * `DEFAULT_AGENT_WORKFLOW_READING` — `"unrecorded"`, which is the only reading
       * such a header supports: it records no classifier outcome, and neither of the
       * other two answers could be read out of its absence without inventing one.
       */
      readonly workflowReading?: AgentRunWorkflowReading;
      /**
       * Optional for the same reason, and absent folds to `native`: every run written
       * before the prose path existed asked for tools natively, because there was no
       * other way to ask.
       */
      readonly toolProtocol?: AgentToolProtocol;
      /**
       * Optional for the same reason, and absent folds to `sql`: every run written before
       * the statement-language layer was an SQL run.
       */
      readonly statementLanguage?: AgentStatementLanguageId;
      /**
       * Optional for the same reason, and never defaulted: a header written before this field names no
       * engine, and its run is offered the six curated readings it was opened with; see
       * `AgentRunRecord.engine`.
       */
      readonly engine?: string;
      /**
       * Optional for the same reason, and absent folds to the verifier of the run's
       * variant, which is the rule that judged every run written before this field.
       */
      readonly verifier?: AgentGoalVerifierId;
      /**
       * Optional on the READ side for the same reason `workflowType` is: `openRun`
       * writes it only when a run CONTINUES a conversation, and a header written
       * before this field existed folds to a thread of one named after itself —
       * which is what was true of it, since no run belonged to a conversation then.
       */
      readonly thread?: AgentThreadHeader;
      readonly actor: AgentRunActor;
      readonly connectionId: string;
      /**
       * Which database `connectionId` addressed at open; see
       * `AgentRunRecord.connectionIdentity`. Optional on both sides and never
       * defaulted: a header written before this field says nothing about the database
       * it read, and the fold must not turn that silence into an answer.
       */
      readonly connectionIdentity?: string;
      /** The database a server-level connection's run reads (#1530); see `AgentRunRecord.catalog`. */
      readonly catalog?: string;
      /** Absent where the question was not limited; see `AgentRunRecord.chosen`. */
      readonly chosen?: AgentChosenContainers;
      readonly objective: string;
      /** Absent where the person attached nothing; see `AgentRunRecord.attachments`. */
      readonly attachments?: readonly AgentAttachment[];
      /** Absent where the question said nothing of them; see `AgentRunRecord.columnValues`. */
      readonly columnValues?: AgentColumnValuesRequest;
    }
  | { readonly kind: "event"; readonly event: AgentRunEvent }
  | { readonly kind: "cancellation-requested"; readonly atMs: number; readonly bySessionId: string }
  | { readonly kind: "drive-claimed"; readonly atMs: number; readonly driveId: string; readonly expiresAtMs: number }
  | { readonly kind: "drive-released"; readonly atMs: number; readonly driveId: string };

/** The two events that settle a step: the run asked, and something answered. */
export type AgentSettledStepEvent = Extract<AgentRunEvent, { kind: "tool-completed" | "tool-refused" }>;

/**
 * One drive's claim on a run, as the ledger records it. A control record rather
 * than a run event: it decides who may drive, never what happened.
 */
export interface AgentDriveClaim {
  readonly driveId: string;
  readonly expiresAtMs: number;
}

/**
 * Everything a run's ledger says, folded once. `record` is the product contract;
 * the rest is what the run loop needs and the record deliberately does not carry.
 */
export interface AgentRunLedgerView {
  readonly record: AgentRunRecord;
  /** The run has stopped. Terminal runs accept no further entries. */
  readonly terminal: boolean;
  /** When a stop was asked for, or `null`. Not a run event; see `AgentLedgerEntry`. */
  readonly cancellationRequestedAtMs: number | null;
  /**
   * The run's current drive claim, or `null` when none is held or the one that was
   * held has been released. Expiry is judged by the caller against its clock, never
   * by this fold, so the fold stays pure.
   */
  readonly driveClaim: AgentDriveClaim | null;
  /** Step id → the event that settled it. A settled step is never re-performed. */
  readonly settledSteps: ReadonlyMap<string, AgentSettledStepEvent>;
  /**
   * Steps whose invocation is recorded with no outcome. Whether the statement ran
   * cannot be known from here — that is exactly what the write-ahead ordering
   * buys — so these are never re-performed either.
   */
  readonly unsettledStepIds: readonly string[];
}

export type AgentRunStoreReason =
  | "INVALID_RUN_ID"
  | "RUN_NOT_FOUND"
  | "RUN_ALREADY_OPEN"
  | "RUN_ALREADY_CLOSED"
  | "MALFORMED_LEDGER"
  | "LEDGER_WRITE_FAILED"
  | "RUNTIME_DISABLED"
  | "RUN_UNAVAILABLE";

export class AgentRunStoreError extends Error {
  readonly reasonCode: AgentRunStoreReason;

  constructor(reasonCode: AgentRunStoreReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgentRunStoreError";
    this.reasonCode = reasonCode;
    Object.setPrototypeOf(this, AgentRunStoreError.prototype);
  }
}

/**
 * A run whose header names a statement language, workflow or goal rule this build does not hold, or holds only as
 * retired (`runHeaderRefusal`). Thrown by `read` before any other line of the ledger is parsed, so nothing of such a run is
 * folded, resolved or driven here; the ledger itself is left as it was, for a Studio that has the id.
 */
export class AgentRunUnavailableError extends AgentRunStoreError {
  readonly runId: string;
  /** The actor the header persists, so a caller can answer someone else's run as one that does not exist. */
  readonly actor: AgentRunActor;
  readonly refusal: AgentRunHeaderRefusal;

  constructor(runId: string, actor: AgentRunActor, refusal: AgentRunHeaderRefusal) {
    super(
      "RUN_UNAVAILABLE",
      `agent run "${runId}" names ${refusal.named}, which this LibreDB Studio ${RUN_HEADER_REASON_VERB[refusal.reason]}`,
    );
    this.name = "AgentRunUnavailableError";
    this.runId = runId;
    this.actor = actor;
    this.refusal = refusal;
    Object.setPrototypeOf(this, AgentRunUnavailableError.prototype);
  }
}

/** One page of already-written chunks, in index order. */
interface AgentStreamChunkPage {
  readonly data: readonly { readonly data: Uint8Array }[];
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

/**
 * The backend seam: the four `world.streams` methods of the durable world, and
 * nothing else. Structural on purpose: the store depends on the capability, not
 * on a world class, so both sanctioned backends satisfy it and a test can
 * substitute one without a mocking framework.
 */
export interface AgentLedgerWorld {
  readonly streams: {
    write(runId: string, name: string, chunk: string | Uint8Array): Promise<void>;
    getChunks(
      runId: string,
      name: string,
      options?: { readonly limit?: number; readonly cursor?: string },
    ): Promise<AgentStreamChunkPage>;
    get(runId: string, name: string, startIndex?: number): Promise<ReadableStream<Uint8Array>>;
    close(runId: string, name: string): Promise<void>;
  };
}

export interface AgentRunOpenInput {
  readonly mode: AgentRunMode;
  /** The permission `mode` and `workflowType` come from; see `AgentRunRecord.permission`. */
  readonly permission?: AgentPermission;
  /** Defaults to `DEFAULT_AGENT_WORKFLOW_TYPE`; see `AgentRunWorkflowType`. */
  readonly workflowType?: AgentRunWorkflowType;
  /** Defaults to `DEFAULT_AGENT_WORKFLOW_SOURCE`; see `AgentRunWorkflowSource`. */
  readonly workflowSource?: AgentRunWorkflowSource;
  /** Defaults to `DEFAULT_AGENT_WORKFLOW_READING`; see `AgentRunWorkflowReading`. */
  readonly workflowReading?: AgentRunWorkflowReading;
  /** Defaults to `native`. Decided by the capability gate at start; see `AgentRunRecord`. */
  readonly toolProtocol?: AgentToolProtocol;
  /** Defaults to `sql`. Decided from the manifest at start; see `AgentRunRecord`. */
  readonly statementLanguage?: AgentStatementLanguageId;
  /** The connection's engine id, decided at start; absent only from a caller that records none. See `AgentRunRecord`. */
  readonly engine?: string;
  /** Defaults to the variant's verifier. Decided from the manifest at start; see `AgentRunRecord`. */
  readonly verifier?: AgentGoalVerifierId;
  /** The conversation this run continues; written to the header only when it does. */
  readonly thread?: AgentThreadHeader;
  readonly actor: AgentRunActor;
  readonly connectionId: string;
  /** Which database that connection addresses; see `AgentRunRecord.connectionIdentity`. */
  readonly connectionIdentity?: string;
  /** The database a server-level connection's run reads; see `AgentRunRecord.catalog`. */
  readonly catalog?: string;
  /** What the person limited the question to; see `AgentRunRecord.chosen`. */
  readonly chosen?: AgentChosenContainers;
  readonly objective: string;
  /** What the person attached to it; see `AgentRunRecord.attachments`. */
  readonly attachments?: readonly AgentAttachment[];
  /** What it said of the values of columns; see `AgentRunRecord.columnValues`. */
  readonly columnValues?: AgentColumnValuesRequest;
  /**
   * Supplied when the run's identity is minted elsewhere — the workflow run id, so
   * the durable run and its ledger are one thing rather than two to correlate.
   */
  readonly runId?: string;
}

export function ledgerStreamName(runId: string): string {
  return `${AGENT_LEDGER_STREAM_PREFIX}${runId}`;
}

function answerTextStreamName(runId: string): string {
  return `${AGENT_ANSWER_TEXT_STREAM_PREFIX}${runId}`;
}

const invalidRunIdMessage = (raw: string): string =>
  `agent run id "${raw}" is not usable as a ledger name: expected 1-64 characters of [A-Za-z0-9_]`;

function assertRunId(runId: string): string {
  if (typeof runId !== "string" || !AGENT_RUN_ID_PATTERN.test(runId)) {
    throw new AgentRunStoreError("INVALID_RUN_ID", invalidRunIdMessage(String(runId)));
  }
  return runId;
}

function mintRunId(): string {
  // Dashes stripped, not replaced: the charset excludes them, and a fixed-width
  // id is also what makes the prefix argument in the docblock hold by length.
  return `arun_${randomUUID().replaceAll("-", "")}`;
}

function malformed(runId: string, detail: string): AgentRunStoreError {
  return new AgentRunStoreError("MALFORMED_LEDGER", `agent run "${runId}" has an unreadable ledger: ${detail}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads one ledger line back. The ledger is written only by this module's own
 * server code, so this is a corruption tripwire rather than a parser for hostile
 * input: it establishes that the line is one of the three known entry kinds and
 * that a header belongs to the run being read, then trusts the contract. One event
 * is read rather than trusted: a line in the flat form a module language wrote
 * before its language moved into a provider package, whose kind a served declared
 * language states, is read as the core's `declared-evidence`
 * (`readFlatDeclaredEvidence`), so a run written then stays readable, and a member
 * no reading of it names is refused as corruption. The ids
 * a header persists that this build resolves against its own vocabulary are the
 * exception: `read` checks them through `assertReadableHeader`, because a ledger
 * outlives the build that wrote it. `stream` parses with this function alone.
 */
function parseEntry(runId: string, line: string): AgentLedgerEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw malformed(runId, "a ledger line is not valid JSON");
  }
  if (!isRecord(parsed)) throw malformed(runId, "a ledger line is not an object");

  if (parsed.kind === "run-opened") {
    if (parsed.runId !== runId) throw malformed(runId, `its header names run "${String(parsed.runId)}"`);
    return parsed as unknown as AgentLedgerEntry;
  }
  if (parsed.kind === "cancellation-requested") return parsed as unknown as AgentLedgerEntry;
  if (parsed.kind === "drive-claimed") return parsed as unknown as AgentLedgerEntry;
  if (parsed.kind === "drive-released") return parsed as unknown as AgentLedgerEntry;
  if (parsed.kind === "event" && isRecord(parsed.event) && EVENT_KINDS.has(String(parsed.event.kind))) {
    return parsed as unknown as AgentLedgerEntry;
  }
  if (parsed.kind === "event" && isRecord(parsed.event)) {
    // A line a module language wrote before its language moved into a provider package, read by the spelling the
    // package's language states.
    const flat = readFlatDeclaredEvidence(parsed.event);
    if (flat !== null) {
      if ("problem" in flat) throw malformed(runId, flat.problem);
      return { ...parsed, event: flat.event } as unknown as AgentLedgerEntry;
    }
  }
  throw malformed(runId, `a ledger line carries the unknown kind "${String(parsed.kind)}"`);
}

/**
 * The header's persisted vocabulary ids, checked before any other line is parsed: a present id that is not text is
 * corruption, and an id this build does not hold, or holds as retired, makes the run unavailable here.
 *
 * @throws {AgentRunStoreError} `MALFORMED_LEDGER` for an id that is not text.
 * @throws {AgentRunUnavailableError} For an id `runHeaderRefusal` refuses.
 */
function assertReadableHeader(runId: string, header: Extract<AgentLedgerEntry, { kind: "run-opened" }>): void {
  const raw: {
    readonly statementLanguage?: unknown;
    readonly workflowType?: unknown;
    readonly verifier?: unknown;
    readonly engine?: unknown;
  } = header;
  for (const field of ["statementLanguage", "workflowType", "verifier", "engine"] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== "string") {
      throw malformed(runId, `its header's ${field} is not text`);
    }
  }
  const refusal = runHeaderRefusal(header);
  if (refusal !== null) throw new AgentRunUnavailableError(runId, header.actor, refusal);
}

const TEXT_STREAM_KINDS: ReadonlySet<unknown> = new Set(
  Object.keys({
    "answer-text": true,
    "answer-text-end": true,
    "schema-looked-up": true,
    "text-before-call": true,
    "request-shortened": true,
    "column-values-unread": true,
  } satisfies Record<AgentTextStreamLine["kind"], true>),
);

/** Reads one line of the answer's text back, null where a later release wrote a kind this one does not know. */
function parseAnswerText(runId: string, line: string): AgentTextStreamLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw malformed(runId, "a line of its answer's text is not an object with a kind: it is not valid JSON");
  }
  if (!isRecord(parsed) || typeof parsed.kind !== "string") {
    throw malformed(runId, "a line of its answer's text is not an object with a kind");
  }
  return TEXT_STREAM_KINDS.has(parsed.kind) ? (parsed as unknown as AgentTextStreamLine) : null;
}

function entryAtMs(entry: AgentLedgerEntry): number {
  return entry.kind === "event" ? entry.event.atMs : entry.atMs;
}

export function nextStatus(current: AgentRunStatus, event: AgentRunEvent): AgentRunStatus {
  if (event.kind === "run-started") return "running";
  if (event.kind === "run-paused") return "paused";
  if (event.kind === "run-resumed") return "running";
  if (event.kind === "run-finished") return event.status;
  return current;
}

function foldLedger(runId: string, entries: readonly AgentLedgerEntry[]): AgentRunLedgerView {
  const [header, ...rest] = entries;
  if (!header || header.kind !== "run-opened") throw malformed(runId, "it does not open with a run header");

  const events: AgentRunEvent[] = [];
  const settledSteps = new Map<string, AgentSettledStepEvent>();
  const invokedStepIds: string[] = [];
  let status: AgentRunStatus = "queued";
  let cancellationRequestedAtMs: number | null = null;
  let driveClaim: AgentDriveClaim | null = null;

  for (const entry of rest) {
    if (entry.kind === "cancellation-requested") {
      cancellationRequestedAtMs ??= entry.atMs;
      continue;
    }
    // The drive claim is a control record, not a run event: it changes who may
    // drive, never what happened. Released only by the drive that took it, so a
    // stray `drive-released` from another drive cannot clear a live claim.
    if (entry.kind === "drive-claimed") {
      driveClaim = { driveId: entry.driveId, expiresAtMs: entry.expiresAtMs };
      continue;
    }
    if (entry.kind === "drive-released") {
      if (driveClaim?.driveId === entry.driveId) driveClaim = null;
      continue;
    }
    // A run is opened once. A second header means two writers believed they owned
    // this run, so the history cannot be trusted — refuse rather than pick one.
    if (entry.kind === "run-opened") throw malformed(runId, "it carries a second run header");
    const event = entry.event;
    events.push(event);
    status = nextStatus(status, event);
    if (event.kind === "tool-invoked") invokedStepIds.push(event.stepId);
    if (event.kind === "tool-completed" || event.kind === "tool-refused") settledSteps.set(event.stepId, event);
  }

  const lastEntry = entries[entries.length - 1];
  return {
    record: {
      runId,
      mode: header.mode,
      ...(header.permission === undefined ? {} : { permission: header.permission }),
      workflowType: header.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE,
      workflowSource: header.workflowSource ?? DEFAULT_AGENT_WORKFLOW_SOURCE,
      workflowReading: header.workflowReading ?? DEFAULT_AGENT_WORKFLOW_READING,
      // Spread rather than defaulted: `native` is the absence, so writing it would put
      // a field on every record to say what its absence already says.
      ...(header.toolProtocol === undefined ? {} : { toolProtocol: header.toolProtocol }),
      // Spread for the same reason: `sql` and the variant's verifier are what absence says.
      ...(header.statementLanguage === undefined ? {} : { statementLanguage: header.statementLanguage }),
      ...(header.verifier === undefined ? {} : { verifier: header.verifier }),
      // Spread for the same reason: an absent engine is a run recorded before the field.
      ...(header.engine === undefined ? {} : { engine: header.engine }),
      // Defaulted rather than spread, because every run HAS a conversation: one it
      // continues, or one of its own that begins here. A header written before this
      // field folds to a thread of one named after itself, which is what was true of
      // it, and a run that starts a conversation today folds to exactly the same.
      thread:
        header.thread === undefined
          ? { threadId: runId, steps: [], text: "" }
          : { ...header.thread, threadId: header.thread.threadId ?? runId },
      status,
      actor: header.actor,
      connectionId: header.connectionId,
      // Spread rather than defaulted, because absence is a real answer here and not a
      // missing one: an older header read some database this fold cannot name, and a
      // placeholder would be a claim about it.
      ...(header.connectionIdentity === undefined ? {} : { connectionIdentity: header.connectionIdentity }),
      ...(header.catalog === undefined ? {} : { catalog: header.catalog }),
      ...(header.chosen === undefined ? {} : { chosen: header.chosen }),
      objective: header.objective,
      ...(header.attachments === undefined ? {} : { attachments: header.attachments }),
      ...(header.columnValues === undefined ? {} : { columnValues: header.columnValues }),
      createdAtMs: header.atMs,
      updatedAtMs: entryAtMs(lastEntry),
      events,
    },
    terminal: status !== "queued" && status !== "running" && status !== "paused",
    cancellationRequestedAtMs,
    driveClaim,
    settledSteps,
    unsettledStepIds: invokedStepIds.filter((stepId) => !settledSteps.has(stepId)),
  };
}

/**
 * Runs whose stream has been closed in THIS process. Module-level and never pruned,
 * on purpose: a run's ledger is append-only for the life of the process, so a closed
 * stream never reopens, and sharing the set across every `AgentRunStore` instance is
 * what makes a `close` on one instance refuse an `append` on another. Growth is
 * bounded by the number of runs this process opens before it restarts.
 */
const closedStreams = new Set<string>();

/**
 * How many chunks one whole-stream read asks for per page: the most the world
 * interface documents for `getChunks` (its default is 100), so a 10 000-entry
 * history index is a handful of round trips rather than a hundred.
 */
const STREAM_CHUNK_PAGE_SIZE = 1000;

/** How many ledger entries `readCounted` holds as they were written: a capture of a large schema is over a megabyte. */
const COUNTED_READ_PAGE_SIZE = 20;

/**
 * The outcome of asking the ledger for the right to drive a run. The refusal
 * reasons are the store's, not the service's: the service maps them onto
 * `AgentRunServiceError` for callers that speak the service vocabulary.
 */
export type AgentDriveClaimResult =
  | { readonly claimed: true; readonly driveId: string }
  | { readonly claimed: false; readonly reason: "RUN_ALREADY_TERMINAL" | "RUN_ALREADY_DRIVEN" };

/**
 * The run ledger. One instance per process is enough: it holds no run state of
 * its own, only the world it writes through.
 */
export class AgentRunStore {
  private readonly world: AgentLedgerWorld;
  private readonly clock: () => number;
  /** Serializes claim checks against their appends, per store instance. */
  private claimQueue: Promise<unknown> = Promise.resolve();

  constructor(options: { readonly world: AgentLedgerWorld; readonly clock?: () => number }) {
    this.world = options.world;
    // Wall-clock, injected: these timestamps are read by people in the run
    // timeline. The run DEADLINE is a different clock and lives in `deadline.ts`.
    this.clock = options.clock ?? Date.now;
  }

  /** Opens a run. The header is the ledger's first entry and is written once. */
  async openRun(input: AgentRunOpenInput): Promise<AgentRunRecord> {
    const runId = input.runId === undefined ? mintRunId() : assertRunId(input.runId);
    const entry = {
      kind: "run-opened",
      atMs: this.clock(),
      runId,
      mode: input.mode,
      ...(input.permission === undefined ? {} : { permission: input.permission }),
      // Written unconditionally, unlike the optional fields on `run-finished`: every
      // run HAS a workflow type, so there is no "ending that has neither" case whose
      // bytes an omission would keep identical. The compatibility is on the read side.
      workflowType: input.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE,
      // Written unconditionally alongside the workflow it describes: a header that
      // carried one without the other would leave a reader guessing which generation
      // of writer produced it, which is the ambiguity the read-side fold exists to
      // resolve once and for all headers.
      workflowSource: input.workflowSource ?? DEFAULT_AGENT_WORKFLOW_SOURCE,
      // And the outcome of the reading that produced it, written for the same reason:
      // a header carrying a provenance without a reading is the one generation of
      // writer whose runs a reader can say nothing certain about, and there is no
      // reason to produce another.
      workflowReading: input.workflowReading ?? DEFAULT_AGENT_WORKFLOW_READING,
      ...(input.toolProtocol === undefined ? {} : { toolProtocol: input.toolProtocol }),
      ...(input.statementLanguage === undefined ? {} : { statementLanguage: input.statementLanguage }),
      ...(input.verifier === undefined ? {} : { verifier: input.verifier }),
      ...(input.engine === undefined ? {} : { engine: input.engine }),
      // Written only when a run CONTINUES a conversation, so a ledger opened before
      // this field and one that starts its own thread are the same bytes.
      ...(input.thread === undefined ? {} : { thread: input.thread }),
      actor: input.actor,
      connectionId: input.connectionId,
      // Written only when the opener resolved a connection to fingerprint, so a ledger
      // opened before this field and one opened by a caller that cannot supply it are
      // the same bytes.
      ...(input.connectionIdentity === undefined ? {} : { connectionIdentity: input.connectionIdentity }),
      // Only on a server-level connection (#1530), so every other run writes the same bytes as before.
      ...(input.catalog === undefined ? {} : { catalog: input.catalog }),
      ...(input.chosen === undefined ? {} : { chosen: input.chosen }),
      objective: input.objective,
      ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
      ...(input.columnValues === undefined ? {} : { columnValues: input.columnValues }),
    } satisfies AgentLedgerEntry;
    if ((await this.read(runId)) !== null) {
      throw new AgentRunStoreError("RUN_ALREADY_OPEN", `agent run "${runId}" already has a ledger`);
    }
    await this.world.streams.write(runId, AGENT_RUN_INDEX_STREAM, `${runId}\n`);
    // Before the header for the reason the line above is: a run nobody can find is worse than an entry with no run,
    // which the readers leave out.
    await this.writeHistoryLine({
      kind: "history-opened",
      atMs: entry.atMs,
      runId,
      sessionId: input.actor.sessionId,
      threadId: input.thread?.threadId ?? runId,
      objective: input.objective,
      workflowType: entry.workflowType,
      mode: input.mode,
      connectionId: input.connectionId,
      ...(input.catalog === undefined ? {} : { catalog: input.catalog }),
    });
    await this.append(runId, entry);
    return foldLedger(runId, [entry]).record;
  }

  /** Appends one semantic event. Resolves only once the entry is durable. */
  async appendEvent(runId: string, event: AgentRunEvent): Promise<void> {
    await this.append(assertRunId(runId), { kind: "event", event });
  }

  /**
   * Records that a stop was asked for. The run keeps running until its own loop
   * reaches a checkpoint — enforcement is the run service's, and this is the
   * persisted state it enforces from, which is why it survives a restart and
   * crosses process boundaries without a shared in-memory flag.
   */
  async requestCancellation(runId: string, by: AgentRunActor): Promise<void> {
    await this.append(assertRunId(runId), {
      kind: "cancellation-requested",
      atMs: this.clock(),
      bySessionId: by.sessionId,
    });
  }

  /**
   * Claims the right to drive a run, durably. The check-then-append is serialized
   * per store instance, so two drives in ONE process cannot both read "no claim"
   * and both append one.
   *
   * **Scope:** the local `AgentLedgerWorld` provides single-process claim
   * serialization. Cross-process/distributed claim atomicity is outside this PR
   * and depends on the future multi-replica world implementation (B16); the local
   * world is single-process by construction, and backlog B5 records the multi-replica case.
   *
   * An expired claim is no claim. The expiry must outlive the run's own deadline,
   * so a still-live drive is never mistaken for a stale one.
   */
  async tryClaimDrive(runId: string, driveId: string, expiresAtMs: number): Promise<AgentDriveClaimResult> {
    const id = assertRunId(runId);
    return this.withClaimLock(async () => {
      const view = await this.read(id);
      if (view === null) {
        throw new AgentRunStoreError("RUN_NOT_FOUND", `agent run "${id}" does not exist`);
      }
      if (view.terminal) return { claimed: false, reason: "RUN_ALREADY_TERMINAL" };
      if (view.driveClaim !== null && view.driveClaim.expiresAtMs > this.clock()) {
        return { claimed: false, reason: "RUN_ALREADY_DRIVEN" };
      }
      await this.append(id, { kind: "drive-claimed", atMs: this.clock(), driveId, expiresAtMs });
      return { claimed: true, driveId };
    });
  }

  /**
   * Records that the named drive has released its claim. Safe to repeat: the fold
   * clears a claim only when the released drive id matches the one it holds, so a
   * release that arrives after the claim was already cleared is ignored.
   */
  async releaseDrive(runId: string, driveId: string): Promise<void> {
    const id = assertRunId(runId);
    await this.withClaimLock(async () => {
      await this.append(id, { kind: "drive-released", atMs: this.clock(), driveId });
    });
  }

  private withClaimLock<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.claimQueue.then(operation, operation);
    // A failed claim must not poison the queue for the next claimant.
    this.claimQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** The whole run, folded. `null` when no such run was ever opened. */
  async read(runId: string): Promise<AgentRunLedgerView | null> {
    const id = assertRunId(runId);
    const entries = await this.readEntries(id);
    return entries.length === 0 ? null : foldLedger(id, entries);
  }

  /**
   * The run as `read` answers it, except that a capture's objects are counted and not listed, as the browser is sent it
   * (`streamedLedgerEntry`). The ledger is read a few entries at a time and each capture is let go as it is parsed, so
   * a conversation of many questions on a large schema is never in memory whole.
   */
  async readCounted(runId: string): Promise<AgentRunLedgerView | null> {
    const id = assertRunId(runId);
    const entries: AgentLedgerEntry[] = [];
    for await (const lines of this.streamLines(id, ledgerStreamName(id), COUNTED_READ_PAGE_SIZE)) {
      for (const line of lines) {
        const entry = parseEntry(id, line);
        if (entries.length === 0 && entry.kind === "run-opened") assertReadableHeader(id, entry);
        entries.push(streamedLedgerEntry(entry));
      }
    }
    return entries.length === 0 ? null : foldLedger(id, entries);
  }

  /**
   * The run's entries, replayed from `startIndex` and then followed live. Ends
   * when the run is closed. Cancelling the returned stream releases the
   * backend's watcher, so a disconnected reader costs nothing. The header's ids
   * are not checked here: a caller reads the run first (`read`), which refuses a
   * header this build cannot resolve, as `AgentRunService.follow` does.
   */
  async stream(runId: string, options?: { readonly startIndex?: number }): Promise<ReadableStream<AgentLedgerEntry>> {
    const id = assertRunId(runId);
    return this.followLines(id, ledgerStreamName(id), options?.startIndex ?? 0, (line) => parseEntry(id, line));
  }

  /** The run as `stream` follows it, with the text of its answers from the beginning; see `followRun`. */
  async follow(runId: string): Promise<ReadableStream<AgentFollowedEntry>> {
    const id = assertRunId(runId);
    return followRun({
      ledger: await this.stream(id),
      text: await this.followLines(id, answerTextStreamName(id), 0, (line) => parseAnswerText(id, line)),
      storedText: () => this.readAnswerText(id),
    });
  }

  /** Every line of the run's answer text so far, its notes too; none where the run wrote none. */
  async readAnswerText(runId: string): Promise<readonly AgentTextStreamLine[]> {
    const id = assertRunId(runId);
    const lines = await this.readStreamLines(id, answerTextStreamName(id));
    return lines.map((line) => parseAnswerText(id, line)).filter((line) => line !== null);
  }

  /** What the run said about its work so far, in the order it was written. */
  async readNotes(runId: string): Promise<readonly AgentRunNote[]> {
    return (await this.readAnswerText(runId)).filter((line) => !isAnswerText(line));
  }

  /**
   * Appends to the text of the run's answer, or a note. A run that has ended takes no more of it, and says nothing: a drive whose
   * run was stopped under it may still be reading its model, and nobody is waiting for those words.
   */
  async appendAnswerText(runId: string, entry: AgentTextStreamLine): Promise<void> {
    const id = assertRunId(runId);
    if (closedStreams.has(id)) return;
    assertPersistableState(entry, "agent.run.answer-text");
    await this.world.streams.write(id, answerTextStreamName(id), `${JSON.stringify(entry)}\n`);
  }

  /**
   * A stream's lines, replayed from `startIndex` and then followed live until the stream is closed. A line that `parse`
   * answers null for is left out.
   */
  private async followLines<Entry>(
    runId: string,
    name: string,
    startIndex: number,
    parse: (line: string) => Entry | null,
  ): Promise<ReadableStream<Entry>> {
    const source = await this.world.streams.get(runId, name, startIndex);
    const reader = source.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    return new ReadableStream<Entry>({
      async pull(controller) {
        for (;;) {
          const newline = buffered.indexOf("\n");
          if (newline >= 0) {
            const line = buffered.slice(0, newline);
            buffered = buffered.slice(newline + 1);
            const entry = parse(line);
            if (entry === null) continue;
            controller.enqueue(entry);
            return;
          }
          const next = await reader.read();
          if (next.done) {
            controller.close();
            return;
          }
          buffered += decoder.decode(next.value, { stream: true });
        }
      },
      async cancel(reason) {
        await reader.cancel(reason);
      },
    });
  }

  /**
   * Ends the run's two streams, so every live reader of its timeline completes. The answer's text goes first: whoever
   * is told that the run is over finds all of it.
   *
   * The closed marker is recorded BEFORE the backend close so that an append that
   * races this call fails loudly instead of resolving against a stream the backend
   * has already cut short — the silent-loss mode `append` cannot detect, because a
   * write to a closed stream reports success while `read` never returns the entry.
   */
  async close(runId: string): Promise<void> {
    const id = assertRunId(runId);
    closedStreams.add(id);
    try {
      await this.world.streams.close(id, answerTextStreamName(id));
    } finally {
      await this.world.streams.close(id, ledgerStreamName(id));
    }
  }

  /**
   * Appends one finished run to the actor's history index (#830).
   *
   * Written by `run-service.ts`'s `finalize` — the single path every terminal
   * run goes through. The entry is inert and self-contained, so the listing below
   * never opens the run's own ledger.
   */
  async recordHistoryFinish(entry: Omit<AgentHistoryEntry, "kind">): Promise<void> {
    await this.writeHistoryLine({ kind: "history-finished", ...entry });
  }

  private async writeHistoryLine(entry: AgentHistoryOpening | AgentHistoryEntry): Promise<void> {
    assertPersistableState(entry, "agent.history");
    await this.world.streams.write(entry.runId, historyStreamName(entry.sessionId), `${JSON.stringify(entry)}\n`);
  }

  /**
   * The finished conversations this actor can reopen, newest first.
   *
   * One stream read, folded in `history.ts`; the retention cap and the page
   * boundary both live there, so the store is only the I/O seam.
   */
  async listConversations(
    sessionId: string,
    options?: { readonly limit?: number; readonly cursor?: AgentHistoryCursor },
  ): Promise<AgentHistoryPage> {
    const entries = (await this.readHistory(sessionId)).filter((entry) => entry.kind === "history-finished");
    return paginateHistory(foldHistoryEntries(entries), options ?? {});
  }

  /**
   * The conversations of this actor, those being answered included, newest first (#3890). The retention cap applies to
   * those asked for, so newer conversations about another database never crowd out the ones about this.
   */
  async listIndexedConversations(
    sessionId: string,
    { of, ...page }: AgentHistoryQuery,
  ): Promise<AgentHistoryPage<AgentIndexedConversation>> {
    const all = foldHistoryEntries(await this.readHistory(sessionId), Number.POSITIVE_INFINITY);
    const wanted = of === undefined ? all : all.filter(isListedBy(of));
    return paginateHistory(wanted.slice(0, AGENT_HISTORY_MAX_CONVERSATIONS), page);
  }

  /**
   * One conversation of this actor by its id, also one the list no longer shows; null where this actor has none of
   * that id, whoever else may.
   */
  async indexedConversation(sessionId: string, threadId: string): Promise<AgentIndexedConversation | null> {
    const entries = (await this.readHistory(sessionId)).filter((entry) => entry.threadId === threadId);
    return foldHistoryEntries(entries)[0] ?? null;
  }

  private async readHistory(sessionId: string): Promise<readonly AgentHistoryLine[]> {
    // A history stream holds many runs' entries; neither world reads the run id on a read, so none is named.
    const lines = await this.readStreamLines("", historyStreamName(sessionId));
    return lines.map((line) => parseHistoryEntry(line)).filter((entry) => entry !== null);
  }

  /**
   * Every run id the run index names, once each, in the order the runs were opened. An id may name a run with no
   * ledger (see `AGENT_RUN_INDEX_STREAM`); a line that is not a run id is refused by the index's name.
   */
  async listRunIds(): Promise<readonly string[]> {
    // The index holds many runs' lines; neither world reads the run id on a read, so none is named.
    const lines = await this.readStreamLines("", AGENT_RUN_INDEX_STREAM);
    const ids = new Set<string>();
    for (const [index, line] of lines.entries()) {
      if (!AGENT_RUN_ID_PATTERN.test(line)) {
        throw new AgentRunStoreError(
          "MALFORMED_LEDGER",
          `the agent run index "${AGENT_RUN_INDEX_STREAM}" holds a line that is not a run id at line ${index + 1}`,
        );
      }
      ids.add(line);
    }
    return [...ids];
  }

  private async append(runId: string, entry: AgentLedgerEntry): Promise<void> {
    if (closedStreams.has(runId)) {
      throw new AgentRunStoreError(
        "RUN_ALREADY_CLOSED",
        `agent run "${runId}" has ended; its ledger accepts no further entries`,
      );
    }
    assertPersistableState(entry, "agent.run.ledger");
    // One newline-terminated entry per write. Framing is on newlines rather than
    // on chunk boundaries because a backend is free to coalesce or split chunks;
    // JSON escapes any newline inside the payload, so the framing is unambiguous.
    await this.world.streams.write(runId, ledgerStreamName(runId), `${JSON.stringify(entry)}\n`);
  }

  /**
   * The run's entries. The first line is parsed alone and, when it is a header, its ids are checked before any other
   * line is parsed, so a ledger written in a vocabulary this build does not have is named by that vocabulary rather
   * than by the first line of it this build cannot parse.
   */
  private async readEntries(runId: string): Promise<readonly AgentLedgerEntry[]> {
    const [first, ...rest] = await this.readStreamLines(runId, ledgerStreamName(runId));
    if (first === undefined) return [];
    const head = parseEntry(runId, first);
    if (head.kind === "run-opened") assertReadableHeader(runId, head);
    return [head, ...rest.map((line) => parseEntry(runId, line))];
  }

  /** Reads a stream back as whole lines, in chunk order. */
  private async readStreamLines(runId: string, name: string): Promise<readonly string[]> {
    const all: string[] = [];
    for await (const lines of this.streamLines(runId, name, STREAM_CHUNK_PAGE_SIZE)) {
      for (const line of lines) all.push(line);
    }
    return all;
  }

  /**
   * A stream's whole lines, one page of `pageSize` chunks at a time.
   *
   * One decoder runs over the whole stream: a multi-byte character may straddle a
   * chunk boundary, so per-chunk decoding would corrupt an objective written in
   * any non-ASCII script. A line that straddles a page waits for the next one, and
   * a last line without its newline is yielded as it is.
   */
  private async *streamLines(runId: string, name: string, pageSize: number): AsyncGenerator<readonly string[]> {
    const decoder = new TextDecoder();
    let rest = "";
    let cursor: string | undefined;
    do {
      const page = await this.world.streams.getChunks(
        runId,
        name,
        cursor === undefined ? { limit: pageSize } : { limit: pageSize, cursor },
      );
      const lines = (rest + page.data.map((chunk) => decoder.decode(chunk.data, { stream: true })).join("")).split(
        "\n",
      );
      rest = lines.pop() ?? "";
      yield lines.filter((line) => line.length > 0);
      cursor = page.hasMore && page.cursor !== null ? page.cursor : undefined;
    } while (cursor !== undefined);
    rest += decoder.decode();
    if (rest.length > 0) yield [rest];
  }
}

/**
 * The world the agent runs on: the backend T1 resolved from
 * `WORKFLOW_TARGET_WORLD`, reached through the SDK's own resolution so the
 * ledger, the queue and the workflow runtime all share one instance.
 *
 * Refuses while the runtime is unavailable: no model configured, or the operator
 * switched it off. It does not refuse while the switch or a setting of the model is
 * unknown, since a run that began still has to be ended (`getAgentRuntimeConfig`), nor
 * for a caller that opens it `toEndQuestions` while the switch is off or no model is set up.
 * Nothing may build a world for a server that has no agent, and the import is dynamic (mirroring
 * `src/lib/llm/factory.ts` and `model-adapter.ts`) so the runtime stays out of
 * the static module graph of anything that merely imports this file.
 */
export async function resolveAgentLedgerWorld(toEndQuestions = false): Promise<AgentLedgerWorld> {
  const config = getAgentRuntimeConfig(toEndQuestions);
  if (!config.enabled) {
    throw new AgentRunStoreError("RUNTIME_DISABLED", "the agent runtime is disabled, so no durable backend is built");
  }
  const { getWorld } = await import("workflow/runtime");
  return getWorld();
}
