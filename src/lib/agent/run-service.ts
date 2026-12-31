/**
 * The run service: what starts, reports, cancels, resumes and streams one agent
 * run (#329, epic #325). It is the only thing that decides a run's lifecycle, and
 * it decides it from the run's own durable ledger (`run-store.ts`) rather than
 * from anything a request body, a callback or an in-memory flag says.
 *
 * Three rules carry the milestone's durability criterion, and each is asserted
 * rather than described:
 *
 *  1. **A tool invocation is in the ledger before its effect.** `runStep` writes
 *     `tool-invoked` and waits for that write, then performs the effect. A reader
 *     — including a restarted process — therefore always sees the intent no later
 *     than the effect, never the other way around.
 *  2. **A step is performed at most once by one run loop.** A step id that already
 *     settled is replayed from the ledger; a step id whose invocation is recorded
 *     with no outcome is reported `indeterminate` and is NOT retried. That second
 *     case is the process-death window, and re-running it is precisely the
 *     duplicate execution the milestone forbids. What the run loop may do is draft
 *     a new step; what it may not do is repeat this one. The qualifier is real and
 *     not modesty: the check is read-then-append with no compare-and-append
 *     fencing, so TWO loops driving one run concurrently would both read "not
 *     invoked" and both execute. Nothing in this repository enforces single
 *     ownership of a running run — the durable backend's queue is what would, and
 *     backlog B5 records both the gap and what would lift it. The
 *     milestone's criterion is about a RESTART, where the dead process is gone by
 *     construction, and that case this does cover.
 *  3. **Cancellation is enforced here, not by a driver.** `cancel` records a
 *     request; the run's own loop honours it at its next step checkpoint and ends
 *     the run, releasing its budget. Where this process drives the run, the model
 *     call under way is aborted too (`run-stops.ts`). Nothing relies on
 *     a cancel propagating out of a database driver — after the tool layer's own
 *     commit it does not.
 *
 * Cost, stated because it is a real trade: every operation folds the run's whole
 * ledger before acting, and the record returned after an append is re-read rather
 * than patched in memory. Both are deliberate — one fold implementation means the
 * service and a resumed process cannot disagree about a run's status, and agent
 * runs are tens of entries, not millions.
 *
 * What is NOT here, on purpose: no workflow enqueue (T7b owns the workflow that
 * drives these steps), no authorization (the persisted actor is the authority and
 * T9's routes are what check a caller against it), and no tool execution — the
 * effect is a callback, so this module reaches no database and no model.
 */

import { randomUUID } from "node:crypto";
import { releaseExecutionRun } from "@/lib/db/operations/execution";
import { logger } from "@/lib/logger";
import { AGENT_WORKFLOW_BUDGETS } from "./execution-policy";
import type { AgentStatementLanguageId } from "./agent-manifest";
import type { AgentAttachment } from "./attachments";
import type { AgentColumnValuesRequest } from "./column-values-request";
import { type AgentGoalVerifierId, verifyRunGoal, withheldGoalRule } from "./goal-verifier";
import type { AgentHistoryCursor, AgentHistoryPage, AgentHistoryQuery } from "./history";
import { servedClientPacks } from "./languages/server";
import type { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import type { RunReadAllowance } from "@/lib/db/read-allowance";
import type { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { QueryResult } from "@/lib/types";
import { holdsUnnumbered, lastResultNumber, numberedEvents, resultId } from "./result-ids";
import { oneAtATime } from "./one-at-a-time";
import { registerDrive, stopDrive, unregisterDrive } from "./run-stops";
import { AgentRunStoreError } from "./run-store";
import type { AgentRunLedgerView, AgentRunStore, AgentRunStoreReason, AgentSettledStepEvent } from "./run-store";
import { isSameDatabase } from "./thread-context";
import { AnswerTextWriter, isAnswerText } from "./answer-text";
import {
  type AgentConversationPage,
  type AgentConversationHead,
  type AgentConversationView,
  listConversationStates,
  readConversation,
  readConversationHead,
} from "./conversations";
import type { AgentFollowedEntry } from "./run-follow";
import type { AgentOperationId, AgentToolName } from "./tools";
import { AGENT_TERMINAL_STATUSES } from "./types";
import type {
  AgentChosenContainers,
  AgentArtifactReference,
  AgentContextUse,
  AgentModelError,
  AgentModelWindow,
  AgentThreadHeader,
  AgentRunActor,
  AgentRunEvent,
  AgentPermission,
  AgentRunMode,
  AgentRunNote,
  AgentRunRecord,
  AgentRunFailureReason,
  AgentRunStopReason,
  AgentRunTerminalStatus,
  AgentRunWorkflowType,
  AgentToolRefusal,
  AgentToolProtocol,
} from "./types";

/**
 * How a run ended, as the two independent things it can be: `reason` says why a drive
 * died before or outside the loop, `stopReason` says how the loop itself ended. An
 * options bag rather than two positional optionals, because `finish(id, s, undefined,
 * x)` is exactly the call site that eventually passes one in the other's place.
 * `packageSentence` goes only beside `reason`: the provider package's own sentence for the profile refusal it names,
 * already scrubbed by the caller (the `run-finished` member of the same name says when one is written).
 * `modelWindow` goes only beside the reasons `context-overflow` and `context-window-too-small`: the token counts that
 * are known.
 */
export interface AgentRunEnding {
  readonly reason?: AgentRunFailureReason;
  readonly stopReason?: AgentRunStopReason;
  readonly packageSentence?: string;
  readonly modelWindow?: AgentModelWindow;
  readonly modelError?: AgentModelError;
  readonly contextUse?: AgentContextUse;
  /** What a run that ends in text answered with, and what the server attached to it (#3889). */
  readonly answer?: AgentTextAnswer;
}

/** The members of `run-finished` a run that ends in text writes. */
export type AgentTextAnswer = Pick<
  Extract<AgentRunEvent, { kind: "run-finished" }>,
  "answerResult" | "answerFacts" | "suggestedQueries"
> & { readonly answerText: string };

/**
 * The events a run TELLS, as opposed to the ones that happen to it. Everything
 * outside this set is written by the lifecycle methods below, which is what keeps
 * the write-ahead ordering in one place.
 *
 * The core's own narrative kinds and the evidence event of a curated reading a statement language declares as data
 * (`declared-evidence`), which the drive writes beside a step that settles on its own, so it settles none.
 */
export type AgentRunNarrativeEvent = CoreNarrativeEvent | DeclaredEvidenceRunEvent;

/** The evidence event of a declared curated reading, written inside its settled step (`readDeclaredReading`). */
type DeclaredEvidenceRunEvent = Extract<AgentRunEvent, { kind: "declared-evidence" }>;

type CoreNarrativeEvent = Extract<
  AgentRunEvent,
  {
    kind:
      | "context-captured"
      // The capture that did NOT happen, which is narrative for the same reason the
      // successful one is: the drive is telling the ledger what it established, or in
      // this case what it could not (B54). Nothing was executed by a model and no step
      // was settled — the catalog read that was refused is on the audit stream under
      // its own operation id, and this entry is the run's own account of being left
      // ungrounded.
      | "context-unavailable"
      // The inventory the run did not read, because this process already held one (B56).
      // Narrative for the same reason both entries above are: no catalog was read, no step
      // was settled, and the run is recording where its ground came from — which is the one
      // thing a reused inventory left no trace of.
      | "context-reused"
      | "statement-drafted"
      | "report-composed"
      // A call the drive turned back, with what it asked for instead. It belongs here
      // for the same reason the three below do: nothing was executed and no step was
      // settled — the run is telling the ledger a decision it made, not recording an
      // effect. Without it a held call is invisible, and a reader sees a run that
      // reported once where it in fact tried, was asked for something, and tried again.
      | "call-held"
      // A ledger-only TOOL that declined, which belongs here for the same reason the hold
      // above does and closes the same gap one layer down: these tools execute nothing, so
      // a refusal from one settles no step. A database tool that declines writes
      // `tool-refused`; before this, a ledger tool that declined wrote nothing at all, and
      // a reader could not tell a call the tool sent back from a call never made.
      | "call-declined"
      // What the model said on the turn it stopped. Narrative for the same reason the two
      // above are: nothing was executed and no step settled -- the run is recording a fact
      // about its own ending, which is the largest unexplained group in the measurements.
      | "model-stopped-saying"
      // A sentence the drive said on a turn nothing was refused. Narrative like the entries
      // above: no effect ran and no step settled, and the run is recording a decision it made.
      | "guidance-issued"
      // Both reach no database and settle no step: they record what the run has
      // ALREADY established, which is exactly what a narrative entry is.
      | "plan-comparison"
      | "recommendation"
      | "table-profiled"
      // Which result IS the answer: a decision about a read already on the ledger,
      // reaching nothing and settling no step, like the three above it.
      | "answer-composed"
      | "closing-statement"
      // The plan run's own deliverable. It reaches no database and settles no step —
      // a planning model holds no tool — so it is narrative in exactly the sense the
      // entries above it are: what the run has already established, written down.
      | "plan-statement-drafted";
  }
>;

/** Distributes over the union, so each variant loses `atMs` rather than the union collapsing. */
type WithoutTimestamp<T> = T extends unknown ? Omit<T, "atMs"> : never;

/**
 * The one event `recordDriver` writes, named here so its method's parameter cannot widen.
 *
 * Extracted rather than spelled out again: the shape lives in `AgentRunEvent` with the reasoning
 * for each of its three provenance cases, and a second copy here would be a second place for it
 * to drift from the ledger it is written into.
 */
type AgentRunDriverEvent = Extract<AgentRunEvent, { kind: "driver-resolved" }>;

/**
 * A narrative entry as a CALLER states it: everything but the timestamp, which
 * the service stamps from its own clock. A caller that supplied one could date a
 * run's history from a different clock than the one every other entry uses.
 */
export type AgentRunNarrative = WithoutTimestamp<AgentRunNarrativeEvent>;

/**
 * The run-scoped resources a run holds in THIS process: its budget accounting and
 * its artifact store. Both are keyed by run id. When the run ends the accounting is
 * released, and the results its steps stored stay readable for the store's whole
 * time again (`releaseExecutionRun`).
 */
export interface AgentRunResources {
  readonly tracker: ExecutionBudgetTracker;
  readonly artifacts: ExecutionArtifactStore<QueryResult>;
}

export interface AgentRunStartInput {
  readonly mode: AgentRunMode;
  /** The permission `mode` and `workflowType` come from; see `AgentRunRecord.permission`. */
  readonly permission?: AgentPermission;
  /** What the run is FOR. Defaults to `DEFAULT_AGENT_WORKFLOW_TYPE`. */
  readonly workflowType?: AgentRunWorkflowType;
  /** Defaults to `native`; see `AgentRunRecord.toolProtocol`. */
  readonly toolProtocol?: AgentToolProtocol;
  /** Defaults to `sql`; see `AgentRunRecord.statementLanguage`. */
  readonly statementLanguage?: AgentStatementLanguageId;
  /** The connection's engine id; see `AgentRunRecord.engine`. */
  readonly engine?: string;
  /** Defaults to the variant's verifier; see `AgentRunRecord.verifier`. */
  readonly verifier?: AgentGoalVerifierId;
  /** The conversation this run continues; the route derives it, the store persists it. */
  readonly thread?: AgentThreadHeader;
  readonly actor: AgentRunActor;
  readonly connectionId: string;
  /**
   * Which database that connection addresses, as `connectionIdentity` fingerprints it.
   *
   * The route supplies it because the route is what resolved the connection: this layer
   * holds an id and never the record behind it. What it buys is on the READ side — a
   * follow-up can tell that a saved connection has been re-pointed since the
   * conversation it continues was established. See `AgentRunRecord.connectionIdentity`.
   */
  readonly connectionIdentity?: string;
  /** The database a server-level connection's run reads (#1530); see `AgentRunRecord.catalog`. */
  readonly catalog?: string;
  /** What the person limited the question to; see `AgentRunRecord.chosen`. */
  readonly chosen?: AgentChosenContainers;
  readonly objective: string;
  /** What the person attached to it; see `AgentRunRecord.attachments`. */
  readonly attachments?: readonly AgentAttachment[];
  /** What it said of the values of columns; see `AgentRunRecord.columnValues`. */
  readonly columnValues?: AgentColumnValuesRequest;
  readonly runId?: string;
}

/** What a caller may know about a run: the record, plus whether a stop is pending. */
export interface AgentRunStatusReport {
  readonly record: AgentRunRecord;
  readonly cancellationRequested: boolean;
}

export interface AgentRunResumeReport {
  readonly record: AgentRunRecord;
  /** Steps whose result the ledger already holds; replay them, do not re-run them. */
  readonly settledStepIds: readonly string[];
  /** Steps invoked without a recorded outcome. Their result is unknown and unknowable. */
  readonly indeterminateStepIds: readonly string[];
  readonly cancellationRequested: boolean;
}

/** One step of a run: the model asked for a tool, and this is which. */
export interface AgentRunInvocation {
  readonly stepId: string;
  readonly tool: AgentToolName;
  /** Present when the tool reaches the canonical operation layer. */
  readonly operationId?: AgentOperationId;
}

/**
 * How a step ended, in the vocabulary the ledger records.
 *
 * `not-attempted` is the run loop's own outcome — a spent deadline, a repair
 * ledger refusing a statement it has already failed on, a toolless mode. Nothing
 * was asked of the database, so there is no policy answer and no engine error to
 * record, and T2's event union has no variant for it: this task does not widen
 * that union to invent one. The step therefore stays unsettled in the ledger,
 * which is why it may not be retried under the same step id.
 */
export type AgentRunStepSettlement =
  | {
      readonly kind: "completed";
      readonly artifact: AgentArtifactReference;
      /** How many of the stored rows the model was shown whole; absent where it was shown something else. */
      readonly rowsShown?: number;
    }
  | { readonly kind: "refused"; readonly refusal: AgentToolRefusal }
  | { readonly kind: "not-attempted" };

export type AgentRunStepResult =
  | { readonly kind: "performed"; readonly settlement: AgentRunStepSettlement }
  | { readonly kind: "replayed"; readonly event: AgentSettledStepEvent }
  | { readonly kind: "indeterminate"; readonly stepId: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "paused" };

/** A stored result of a conversation: where it is, and what produced it. */
export interface AgentConversationResult {
  readonly runId: string;
  readonly resultId: string;
  readonly artifact: AgentArtifactReference;
  readonly tool: string;
  /** The statement the step drafted; absent for a reading, which drafts none. */
  readonly statement?: string;
  /** How many of its rows the step showed the model, where the ledger says so. */
  readonly rowsShown?: number;
}

export type AgentRunServiceReason =
  | "RUN_NOT_FOUND"
  | "RUN_ALREADY_TERMINAL"
  | "RUN_NOT_RESUMABLE"
  | "RUN_NOT_STARTABLE"
  | "RUN_NOT_RUNNING"
  | "RUN_NOT_PAUSED"
  /** A stop was already asked for; pausing would strand it with a pending cancel. */
  | "RUN_CANCELLATION_PENDING"
  | "RUN_HAS_LIVE_EXECUTION"
  /** The caller's target scope is not the connection the run was opened for. */
  | "RUN_CONNECTION_MISMATCH"
  /**
   * Another drive already owns this run. The refusal comes first from the
   * in-process `activeDrives` map, then from the durable `drive-claimed` ledger
   * record the claim wrote, so a second drive is refused before it can read a
   * step as uninvoked and execute it twice.
   *
   * That fence is whole in ONE process only. `AgentRunStore.tryClaimDrive`
   * serializes its read-then-append per store instance, which two OS processes
   * over the same ledger do not share: both could read "no claim" and both
   * append one. Making the durable half hold needs a conditional append on the
   * stream's tail index, which the world does not offer (backlog B5,
   * B16).
   */
  | "RUN_ALREADY_DRIVEN";

export class AgentRunServiceError extends Error {
  readonly reasonCode: AgentRunServiceReason;

  constructor(reasonCode: AgentRunServiceReason, message: string) {
    super(message);
    this.name = "AgentRunServiceError";
    this.reasonCode = reasonCode;
    Object.setPrototypeOf(this, AgentRunServiceError.prototype);
  }
}

function report(view: AgentRunLedgerView): AgentRunStatusReport {
  return { record: view.record, cancellationRequested: view.cancellationRequestedAtMs !== null };
}

/**
 * How long a drive claim outlives the run's own deadline. The claim is written
 * BEFORE the run is started or resumed, so a drive whose model call runs to the
 * deadline must still be inside its claim when the loop checks it again.
 */
const DRIVE_CLAIM_GRACE_MS = 60_000;

/** Why a ledger that exists cannot be read by this Studio. Every other error is about the store and is raised. */
const UNREADABLE_LEDGER: ReadonlySet<AgentRunStoreReason> = new Set(["MALFORMED_LEDGER", "RUN_UNAVAILABLE"]);

/**
 * The runs this process is currently driving, with the drive id each one holds and what stops it.
 * Process memory plus the durable claim in the ledger: the set refuses fast and
 * the ledger refuses across processes (backlog B5).
 */
const activeDrives = new Map<string, { readonly driveId: string; readonly stop: AbortController }>();

/** The drive id of each run whose release this process could not write. Nobody drives it, so the next claim writes it. */
const unwrittenReleases = new Map<string, string>();

export class AgentRunService {
  private readonly store: AgentRunStore;
  private readonly resources: AgentRunResources;
  private readonly clock: () => number;

  constructor(options: {
    readonly store: AgentRunStore;
    readonly resources: AgentRunResources;
    readonly clock?: () => number;
  }) {
    this.store = options.store;
    this.resources = options.resources;
    this.clock = options.clock ?? Date.now;
  }

  /** Every run id this service's world holds, for the resume sweep; see `AgentRunStore.listRunIds`. */
  async listRunIds(): Promise<readonly string[]> {
    return this.store.listRunIds();
  }

  /**
   * Claims the right to drive a run, durably. A second drive — in this process or
   * another — refuses rather than waits, because two drives would both pass
   * `runStep`'s read-then-append check and execute the same step twice. The caller
   * releases in a `finally`, so a drive that throws still leaves the run claimable
   * by the next one.
   *
   * The durable claim carries an expiry that outlives the run's own deadline by
   * `DRIVE_CLAIM_GRACE_MS`: a drive whose model call runs to the deadline must
   * still be inside its claim. A process death therefore releases the claim when
   * it lapses, which is the seam the B9 sweep producer will read.
   */
  async claimDrive(runId: string): Promise<AbortSignal> {
    if (activeDrives.has(runId)) {
      throw new AgentRunServiceError(
        "RUN_ALREADY_DRIVEN",
        `agent run "${runId}" is already being driven in this process`,
      );
    }
    const view = await this.readOrThrow(runId);
    const ownDrive = unwrittenReleases.get(runId);
    if (ownDrive !== undefined && view.driveClaim?.driveId === ownDrive && !view.terminal) {
      await this.store.releaseDrive(runId, ownDrive);
    }
    unwrittenReleases.delete(runId);
    const budget = AGENT_WORKFLOW_BUDGETS[view.record.workflowType].runDeadlineMs;
    const expiresAtMs = this.clock() + budget + DRIVE_CLAIM_GRACE_MS;
    const driveId = randomUUID();
    const result = await this.store.tryClaimDrive(runId, driveId, expiresAtMs);
    if (!result.claimed) {
      throw new AgentRunServiceError("RUN_ALREADY_DRIVEN", `agent run "${runId}" is already being driven`);
    }
    const stop = registerDrive(runId);
    activeDrives.set(runId, { driveId, stop });
    return stop.signal;
  }

  /**
   * Releases the drive claim taken by `claimDrive`. Idempotent: a run this process
   * never claimed is left untouched. The durable release is skipped once the run is
   * terminal — a finished run's claim is moot, and its ledger is closed.
   *
   * A release that cannot be written is written by the next claim in this process.
   */
  async releaseDrive(runId: string): Promise<void> {
    const drive = activeDrives.get(runId);
    activeDrives.delete(runId);
    if (drive === undefined) return;
    unregisterDrive(runId, drive.stop);
    try {
      const view = await this.store.read(runId);
      if (view !== null && !view.terminal) {
        await this.store.releaseDrive(runId, drive.driveId);
      }
    } catch (error) {
      unwrittenReleases.set(runId, drive.driveId);
      logger.error(
        `agent run ${runId}: failed to record the drive release; the next claim here records it, or it lapses`,
        error,
        { runId },
      );
    }
  }

  /**
   * Opens a run in the durable ledger, queued. Starting the workflow that drives
   * it is T7b's; a run that nothing picks up stays queued and is cancellable.
   */
  async start(input: AgentRunStartInput): Promise<AgentRunRecord> {
    return this.store.openRun(input);
  }

  /**
   * Marks a queued run as running. The mode recorded is the run's own, never a
   * caller's.
   *
   * Deliberately NOT idempotent: a second call refuses rather than doing nothing,
   * because two `run-started` entries would mean two loops believed they owned the
   * run. A resumed run needs no call at all — its ledger already reads `running` —
   * so a handler that replays this on resume should read the status first rather
   * than treat the refusal as an error.
   */
  async markRunning(runId: string): Promise<AgentRunRecord> {
    const view = await this.readOrThrow(runId);
    if (view.record.status !== "queued") {
      throw new AgentRunServiceError("RUN_NOT_STARTABLE", `agent run "${runId}" is already ${view.record.status}`);
    }
    await this.store.appendEvent(runId, { kind: "run-started", atMs: this.clock(), mode: view.record.mode });
    return (await this.readOrThrow(runId)).record;
  }

  /**
   * Records WHAT DROVE this stretch of the run: the model, and where its settings came from.
   *
   * Its own method rather than an admission to `recordEvent`, on that method's own rule. The
   * narrative type there is the access control, and this is not something the run narrated — it
   * is a lifecycle fact, the same class as `run-started`, and it is written by the drive at the
   * moment it resolves a model rather than by anything the model did.
   *
   * Per DRIVE and not per run, which is why it is not folded into `markRunning`: that fires once,
   * and a resume can pick up a different model after an operator changed the configuration and
   * restarted. Each stretch writes what it ran on, so a resumed run carries one entry per stretch
   * and a reader can see them disagree.
   *
   * Running only, like every other write here: a queued run's ledger is not open for entries and
   * a terminal one's is closed.
   */
  async recordDriver(runId: string, driver: Omit<AgentRunDriverEvent, "atMs" | "kind">): Promise<void> {
    const view = await this.readOrThrow(runId);
    if (view.record.status !== "running") {
      throw new AgentRunServiceError("RUN_NOT_RUNNING", `agent run "${runId}" is ${view.record.status}`);
    }
    // `kind` is the method's, not the caller's: this writes exactly one event, so asking a caller
    // to restate its name is a field they can only get wrong. `recordEvent` takes it because it
    // accepts many kinds and the kind is the choice being made there.
    await this.store.appendEvent(runId, { ...driver, kind: "driver-resolved", atMs: this.clock() });
  }

  /**
   * Records something the run NARRATED — the schema it captured, a statement it
   * drafted, the report it composed. Never something that happened to a tool.
   *
   * The parameter type is the whole access control: `tool-invoked`,
   * `tool-completed` and `tool-refused` belong to `runStep`, which is what orders
   * them against the effect they describe, and `run-started`/`run-finished` belong
   * to the lifecycle methods. Admitting them here would give a caller a second way
   * to write the entries the durability argument rests on, so the type refuses at
   * compile time rather than a check refusing at run time.
   *
   * A narrative entry may be added to a RUNNING run or a PAUSED one: a pause means
   * "take no new step", not "lose the sentence the model already wrote". A queued
   * run has nothing in flight to narrate, and a terminal run's ledger is closed —
   * an append after `close` resolves while `read` never returns it (`run-store.ts`).
   */
  async recordEvent(runId: string, narrative: AgentRunNarrative): Promise<void> {
    const view = await this.readOrThrow(runId);
    if (view.record.status !== "running" && view.record.status !== "paused") {
      throw new AgentRunServiceError("RUN_NOT_RUNNING", `agent run "${runId}" is ${view.record.status}, not running`);
    }
    await this.store.appendEvent(runId, { ...narrative, atMs: this.clock() } as AgentRunNarrativeEvent);
  }

  /** Tells the person who waits how the work goes. Stamped by the clock of the entries it stands among. */
  async recordNote(runId: string, note: WithoutTimestamp<AgentRunNote>): Promise<void> {
    await this.store.appendAnswerText(runId, { ...note, atMs: this.clock() });
  }

  /** The run as it stands, or `null` when there is no such run. */
  async status(runId: string): Promise<AgentRunStatusReport | null> {
    const view = await this.store.read(runId);
    if (view === null) return null;
    return { ...report(view), record: await this.numbered(view.record) };
  }

  /**
   * Asks for a run to stop.
   *
   * A run with nothing in flight — queued, or paused — is ended here and now:
   * there is no checkpoint to wait for, and leaving it with a pending request
   * would be a cancel that never lands. A running run gets the request recorded —
   * its own loop is what ends it, at the next step, which is the only place where
   * the run's resources can be released with nothing in flight. The model call of a
   * drive in this process is aborted, so that step comes at once; a drive in another
   * process reads the request between two turns.
   *
   * The gap that leaves, stated rather than implied: a run whose loop DIED while
   * running keeps a pending request and is not ended by anything this service
   * does. What closes it is the next drive — `runInvestigation` reads the request at
   * its own checkpoint and ends the run before asking the model anything, which is
   * asserted in `tests/isolated/agent-investigation.test.ts`. What still has to
   * arrange for a drive to happen at all is the durable backend (the local world
   * re-enqueues pending/running runs when the world starts) plus the route that
   * starts it; no module here creates a workflow run or starts a world, so that half
   * belongs to T9.
   */
  async cancel(runId: string, by: AgentRunActor): Promise<AgentRunStatusReport> {
    try {
      const view = await this.readOrThrow(runId);
      if (view.terminal) return report(view);
      if (view.record.status === "queued" || view.record.status === "paused") {
        const ended = report(await this.finalize(runId, "cancelled", { stopReason: "cancelled" }));
        // A drive whose run was paused can still be waiting for its model.
        stopDrive(runId);
        return ended;
      }
      await this.store.requestCancellation(runId, by);
      // After the write, so the drive that wakes up finds the request on the ledger.
      stopDrive(runId);
      return report(await this.readOrThrow(runId));
    } catch (error) {
      /*
        A run closed between the read above and the write below was ended by another
        writer, and `finalize` — the only caller of `close` — appends `run-finished`
        BEFORE it closes. So the re-read settles it: a terminal view is the answer the
        caller asked for, and returning it beats a refusal the route would turn into a
        500 for a user who pressed stop on a run that had just ended.

        The re-read is checked rather than trusted. A closed stream over a run the
        ledger does not show as ended means the cancellation was genuinely lost, and
        answering 200 on a run still queued or running would be exactly the silent loss
        `RUN_ALREADY_CLOSED` exists to make loud — so that case rethrows.
      */
      if (error instanceof AgentRunStoreError && error.reasonCode === "RUN_ALREADY_CLOSED") {
        const settled = await this.readOrThrow(runId);
        if (settled.terminal) return report(settled);
      }
      throw error;
    }
  }

  /**
   * Ends a run and releases its budget. Its results stay readable for a while.
   *
   * A run that was asked to stop ends as `cancelled`, whatever the caller reports (#3890): an answer, a report or a
   * failure that arrives after Stop is not what the person was told would happen. What the run did stays on its
   * ledger.
   */
  async finish(runId: string, status: AgentRunTerminalStatus, ending: AgentRunEnding = {}): Promise<AgentRunRecord> {
    const view = await this.readOrThrow(runId);
    if (view.terminal) {
      throw new AgentRunServiceError("RUN_ALREADY_TERMINAL", `agent run "${runId}" already ${view.record.status}`);
    }
    // A paused run is not advanced to terminal from here: it has not failed, and
    // finishing it would record an outcome its drive never reached. Resume it, or
    // cancel it; the drive's own pause checkpoints are what stop it cleanly.
    if (view.record.status === "paused") {
      throw new AgentRunServiceError("RUN_NOT_RUNNING", `agent run "${runId}" is paused, not running`);
    }
    return (await this.finalize(runId, status, ending)).record;
  }

  /**
   * Pauses a RUNNING run: its ledger records `run-paused`, and the run holds no
   * further steps until it is unpaused. A paused run is not terminal — it keeps
   * its artifacts, and an unpause continues the same run.
   *
   * A pause after a stop was asked for is refused: the run is already on its way
   * to being cancelled, and pausing it would strand it with a pending request. A
   * pause that lost a race to the run ending answers the run's current state
   * instead of throwing, the way `cancel` reconciles the same race.
   */
  async pause(runId: string): Promise<AgentRunRecord> {
    try {
      const view = await this.readOrThrow(runId);
      if (view.terminal) return view.record;
      if (view.cancellationRequestedAtMs !== null) {
        throw new AgentRunServiceError("RUN_CANCELLATION_PENDING", `agent run "${runId}" has a pending cancellation`);
      }
      if (view.record.status !== "running") {
        throw new AgentRunServiceError("RUN_NOT_RUNNING", `agent run "${runId}" is ${view.record.status}, not running`);
      }
      await this.store.appendEvent(runId, { kind: "run-paused", atMs: this.clock() });
      return (await this.readOrThrow(runId)).record;
    } catch (error) {
      if (error instanceof AgentRunStoreError && error.reasonCode === "RUN_ALREADY_CLOSED") {
        const settled = await this.readOrThrow(runId);
        if (settled.terminal) return settled.record;
      }
      throw error;
    }
  }

  /**
   * Unpauses a PAUSED run: its ledger records `run-resumed` and it is `running`
   * again, claimable and drivable by the next drive. The user-visible unpause is
   * what the PATCH route then drives in-process; see the route.
   *
   * An unpause that lost a race to the run ending answers the run's current state
   * instead of throwing.
   */
  async unpause(runId: string): Promise<AgentRunRecord> {
    try {
      const view = await this.readOrThrow(runId);
      if (view.terminal) return view.record;
      if (view.record.status !== "paused") {
        throw new AgentRunServiceError("RUN_NOT_PAUSED", `agent run "${runId}" is ${view.record.status}, not paused`);
      }
      await this.store.appendEvent(runId, { kind: "run-resumed", atMs: this.clock() });
      return (await this.readOrThrow(runId)).record;
    } catch (error) {
      if (error instanceof AgentRunStoreError && error.reasonCode === "RUN_ALREADY_CLOSED") {
        const settled = await this.readOrThrow(runId);
        if (settled.terminal) return settled.record;
      }
      throw error;
    }
  }

  /**
   * What a process taking over a run needs to know: what the ledger already
   * settled, and which steps are beyond re-deriving. A resumed run re-derives
   * from this; it does not repeat work.
   */
  async resume(runId: string): Promise<AgentRunResumeReport> {
    const view = await this.readOrThrow(runId);
    if (view.terminal) {
      throw new AgentRunServiceError("RUN_NOT_RESUMABLE", `agent run "${runId}" already ${view.record.status}`);
    }
    return {
      record: await this.numbered(view.record),
      settledStepIds: [...view.settledSteps.keys()],
      indeterminateStepIds: view.unsettledStepIds,
      cancellationRequested: view.cancellationRequestedAtMs !== null,
    };
  }

  /**
   * The result a conversation calls `name`, which is its short name or its correlation id: one of this run's, or one of
   * a run it continues. Null where the conversation has none. A result of anybody else is never found, because a run
   * only ever continues runs of its own actor on its own connection.
   */
  async findResult(record: AgentRunRecord, name: string): Promise<AgentConversationResult | null> {
    for (let run: AgentRunRecord | null = record; run !== null; run = await this.previousRun(run)) {
      const { events, runId } = await this.numbered(run);
      for (const event of events) {
        if (event.kind !== "tool-completed" || event.resultId === undefined) continue;
        if (event.resultId !== name && event.artifact.correlationId !== name) continue;
        const { stepId, artifact } = event;
        const tool = events.findLast((other) => other.kind === "tool-invoked" && other.stepId === stepId);
        const drafted = events.findLast((other) => other.kind === "statement-drafted" && other.stepId === stepId);
        return {
          runId,
          resultId: event.resultId,
          artifact,
          tool: tool?.kind === "tool-invoked" ? tool.tool : artifact.operationId,
          ...(drafted?.kind === "statement-drafted" ? { statement: drafted.sql } : {}),
          ...(event.rowsShown === undefined ? {} : { rowsShown: event.rowsShown }),
        };
      }
    }
    return null;
  }

  /**
   * The ended runs this one continues, oldest first, each with the name of every result on its event and without its
   * schema captures, which are large and no part of an earlier question (#3888).
   */
  async earlierRuns(record: AgentRunRecord): Promise<readonly AgentRunRecord[]> {
    const newestFirst: AgentRunRecord[] = [];
    for (let run = await this.previousRun(record); run !== null; run = await this.previousRun(run)) {
      newestFirst.push({ ...run, events: run.events.filter((event) => event.kind !== "context-captured") });
    }
    let number = 0;
    return newestFirst.reverse().flatMap((run) => {
      const events = numberedEvents(run.events, number);
      number = lastResultNumber(events) ?? number;
      return AGENT_TERMINAL_STATUSES.has(run.status) ? [{ ...run, events }] : [];
    });
  }

  /**
   * The run this one continues, null where it continues none. A run that is not this one's to continue, or whose ledger
   * this Studio cannot read, is passed over for the one before it: the run's own header names them all.
   */
  private async previousRun(record: AgentRunRecord): Promise<AgentRunRecord | null> {
    for (const { runId } of record.thread.steps.toReversed()) {
      // oxlint-disable-next-line no-await-in-loop -- the newest one that can be read ends the search.
      const previous = await this.readableRun(runId);
      // The route checked these when it derived the header. They are checked again here because this is where rows are read.
      if (
        previous?.actor.sessionId === record.actor.sessionId &&
        previous.connectionId === record.connectionId &&
        isSameDatabase(previous, record.connectionIdentity)
      ) {
        return previous;
      }
    }
    return null;
  }

  /** A run of the conversation, null where it is gone or this Studio cannot read its ledger. */
  private async readableRun(runId: string): Promise<AgentRunRecord | null> {
    try {
      return (await this.store.read(runId))?.record ?? null;
    } catch (error) {
      if (!(error instanceof AgentRunStoreError) || !UNREADABLE_LEDGER.has(error.reasonCode)) throw error;
      logger.warn(`agent run ${runId}: a later question goes on without it, because its ledger cannot be read`, {
        runId,
        reason: error.reasonCode,
      });
      return null;
    }
  }

  /** The record with the name of every stored result on its event, also where an older release wrote none. */
  private async numbered(record: AgentRunRecord): Promise<AgentRunRecord> {
    if (!holdsUnnumbered(record.events)) return record;
    return { ...record, events: numberedEvents(record.events, await this.highestResultBefore(record)) };
  }

  /** The highest number a result of the continued runs has, 0 where they stored none. */
  private async highestResultBefore(record: AgentRunRecord): Promise<number> {
    for (let run = await this.previousRun(record); run !== null; run = await this.previousRun(run)) {
      const highest = lastResultNumber((await this.numbered(run)).events);
      if (highest !== null) return highest;
    }
    return 0;
  }

  /** The run's timeline and the text of its answers, replayed and then followed live. */
  async follow(runId: string): Promise<ReadableStream<AgentFollowedEntry>> {
    await this.readOrThrow(runId);
    return this.store.follow(runId);
  }

  /**
   * What writes the text of a drive's turns. A text an earlier drive left open is ended first: that drive is gone, and
   * this one asks the model again.
   */
  async openAnswerText(runId: string, scrub: ProviderTextScrub): Promise<AnswerTextWriter> {
    const last = (await this.store.readAnswerText(runId)).findLast(isAnswerText);
    if (last?.kind === "answer-text") {
      await this.store.appendAnswerText(runId, { kind: "answer-text-end", turn: last.turn, final: false });
    }
    return new AnswerTextWriter({
      write: (entry) => this.store.appendAnswerText(runId, entry),
      scrub,
      lastTurn: last?.turn ?? 0,
    });
  }

  /**
   * The finished conversations this actor can reopen (#830).
   *
   * Scoped by the caller's session id, which the route supplies from the
   * verified session — the same `actor.sessionId` every run record carries, so
   * a user can only ever list their own history. The service delegates straight
   * to the store: authorization is the route's decision, not this layer's.
   */
  async listConversations(
    sessionId: string,
    options?: { readonly limit?: number; readonly cursor?: AgentHistoryCursor },
  ): Promise<AgentHistoryPage> {
    return this.store.listConversations(sessionId, options);
  }

  /** The actor's conversations with the state of each, those being answered included; see `conversations.ts`. */
  async conversations(sessionId: string, options: AgentHistoryQuery): Promise<AgentConversationPage> {
    return listConversationStates(this.store, sessionId, options, this.clock());
  }

  /** One conversation of the actor's with its turns, null where the actor has none of that id. */
  async conversation(sessionId: string, conversationId: string): Promise<AgentConversationView | null> {
    return readConversation(this.store, sessionId, conversationId, this.clock());
  }

  /** Where the next question of a conversation of the actor's stands, null where the actor has none of that id. */
  async conversationHead(sessionId: string, conversationId: string): Promise<AgentConversationHead | null> {
    return readConversationHead(this.store, sessionId, conversationId, this.clock());
  }

  /**
   * Performs one step of a run, with the ledger written ahead of the effect.
   *
   * The order is the contract: checkpoint, then the durable invocation, then the
   * effect, then the outcome. `execute` is what reaches the tool layer; this
   * module never touches a database itself. An `execute` that throws leaves the
   * invocation recorded and the step unsettled — the honest record of "it was
   * asked for and we do not know what happened".
   *
   * `execute` is given the name its result has if it stores one, because the text the model reads is written before the
   * outcome is recorded. A step that stores none leaves the name to the next one.
   *
   * `readAllowance` is the drive's billed-read allowance: the outcome records what
   * the run has spent of it by then (`readsSpent`), so a resumed drive opens its own
   * with what is left.
   */
  async runStep(
    runId: string,
    invocation: AgentRunInvocation,
    execute: (resultId: string) => Promise<AgentRunStepSettlement>,
    readAllowance?: RunReadAllowance,
  ): Promise<AgentRunStepResult> {
    const view = await this.readOrThrow(runId);
    if (view.terminal) {
      throw new AgentRunServiceError("RUN_ALREADY_TERMINAL", `agent run "${runId}" already ${view.record.status}`);
    }
    // A pause is a stop the drive must honour, not an error to record: without this
    // checkpoint the next step would throw RUN_NOT_RUNNING and the drive would end
    // the run as failed. Like the cancellation checkpoint below, the run stays
    // non-terminal and the drive stops of its own accord.
    if (view.record.status === "paused") {
      return { kind: "paused" };
    }
    // A step may only run on a run that is RUNNING. Without this, "a queued run
    // has nothing in flight" would be an assumption, and `cancel` ends a queued
    // run on the spot precisely because it believes that.
    if (view.record.status !== "running") {
      throw new AgentRunServiceError("RUN_NOT_RUNNING", `agent run "${runId}" is ${view.record.status}, not running`);
    }
    if (view.cancellationRequestedAtMs !== null) {
      await this.finalize(runId, "cancelled", { stopReason: "cancelled" });
      return { kind: "cancelled" };
    }
    const settled = view.settledSteps.get(invocation.stepId);
    if (settled !== undefined) return { kind: "replayed", event: settled };
    const { events } = await this.numbered(view.record);
    const name = resultId((lastResultNumber(events) ?? (await this.highestResultBefore(view.record))) + 1);
    if (view.unsettledStepIds.includes(invocation.stepId)) {
      return { kind: "indeterminate", stepId: invocation.stepId };
    }

    await this.store.appendEvent(runId, {
      kind: "tool-invoked",
      atMs: this.clock(),
      stepId: invocation.stepId,
      tool: invocation.tool,
      ...(invocation.operationId === undefined ? {} : { operationId: invocation.operationId }),
    });

    const settlement = await execute(name);
    const outcome = this.settlementEvent(invocation.stepId, settlement, name, readAllowance?.spent() ?? 0);
    if (outcome !== null) await this.store.appendEvent(runId, outcome);
    return { kind: "performed", settlement };
  }

  private settlementEvent(
    stepId: string,
    settlement: AgentRunStepSettlement,
    name: string,
    readsSpent: number,
  ): AgentSettledStepEvent | null {
    const atMs = this.clock();
    // Written only once the run has spent a billed read, so a run on an engine that bills none records nothing new.
    const spend = readsSpent > 0 ? { readsSpent } : {};
    if (settlement.kind === "completed") {
      const { artifact, rowsShown } = settlement;
      const shown = rowsShown === undefined ? {} : { rowsShown };
      return { kind: "tool-completed", atMs, stepId, artifact, resultId: name, ...shown, ...spend };
    }
    if (settlement.kind === "refused") {
      return { kind: "tool-refused", atMs, stepId, refusal: settlement.refusal, ...spend };
    }
    return null;
  }

  /**
   * Ends a run: nothing in flight, then the ledger entry, then the resources, then
   * the stream.
   *
   * It first waits until the run has no live execution. A statement Studio stopped
   * waiting for at its timeout keeps its execution live until the provider's call
   * settles (`executeAuditedOperation`), while the loop has already moved on, so the
   * run's end waits for that call, as it waits for every statement the loop sends.
   *
   * The live-execution check has to come FIRST, and the reason is a state that is
   * otherwise unrecoverable. `ExecutionBudgetTracker.endRun` refuses while an
   * execution is live — correctly, since dropping live usage would reset the
   * concurrency and total-run budgets mid-flight — but it refuses AFTER this
   * method has already written `run-finished`. A run would then be terminal on
   * disk with its budget and artifacts still held, `finish` and `cancel` would
   * both refuse it as already ended, and its stream would never close, so every
   * live reader of its timeline would hang. Checking first means the refusal
   * persists nothing and the run stays finishable once the statement lands.
   *
   * The check's strength is exactly the single-writer premise and no more: it
   * reads process-local accounting before an `await`, so an execution starting
   * during that append, or one live on another replica, is invisible to it, and
   * only an execution begun while the wait above settled is refused by it. Both
   * need a second writer on one run, which backlog B5 puts outside this
   * layer's contract; within one loop the reading is reliable, because
   * `execution.ts` releases every execution it begins, on the throwing path too,
   * and the wait above outlasts every provider call one still holds.
   *
   * Closing the stream sits in a `finally` for the same reason: whatever else
   * fails, a run whose ending is recorded must not leave readers waiting forever.
   */
  private async finalize(
    runId: string,
    reported: AgentRunTerminalStatus,
    reportedEnding: AgentRunEnding,
  ): Promise<AgentRunLedgerView> {
    // One ending at a time, so the second of two finds the first (#3890): two stops at the same moment are two calls.
    return oneAtATime(["ending", runId], () => this.end(runId, reported, reportedEnding));
  }

  private async end(
    runId: string,
    reported: AgentRunTerminalStatus,
    reportedEnding: AgentRunEnding,
  ): Promise<AgentRunLedgerView> {
    await this.resources.tracker.whenIdle(runId);
    const live = this.resources.tracker.usage(runId).activeExecutions;
    if (live > 0) {
      throw new AgentRunServiceError(
        "RUN_HAS_LIVE_EXECUTION",
        `agent run "${runId}" still has ${live} execution(s) in flight and cannot be ended`,
      );
    }
    /*
      The verdict is decided BEFORE the ending is written, from the run as it will
      be: everything the run did, under the status it is about to take. That status
      is passed explicitly rather than read back, because the verifier distinguishes
      a run a user stopped from one that simply did not answer, and until this append
      lands the ledger still reads `running`.

      The ending is among the events it reads, as it will be on the ledger: a run that ends in
      text is judged by the text its ending holds (#3889). The verdict is the one member that is
      added after, because it is the answer to that reading.

      A run that never entered the loop gets NO verdict. Its status is still `queued`
      here — no `run-started` was ever appended — which is `runtime.ts`'s
      `recordDriveFailure` path: the drive died before the run could try. Calling that
      "did not answer" would read as a judgement on a run that was never given the
      chance to, so the field is omitted and the failure reason speaks alone. Found by
      review on #347.
    */
    const before = await this.readOrThrow(runId);
    if (before.terminal) return before;
    const { record, cancellationRequestedAtMs } = before;
    const stopped = cancellationRequestedAtMs !== null;
    const status = stopped ? "cancelled" : reported;
    // An answer in text that was whole when the stop was read is kept, as the closing words of any other run are.
    const ending: AgentRunEnding = stopped
      ? { stopReason: "cancelled", contextUse: reportedEnding.contextUse, answer: reportedEnding.answer }
      : reportedEnding;
    const { reason, stopReason, packageSentence, modelWindow, modelError, contextUse, answer } = ending;
    // Spread rather than the fields outright: an ending that has none of them writes the
    // entry it always wrote, so a ledger from before these fields and one after them
    // are the same bytes for the same event. The finish timestamp is computed once
    // and shared with the history index below, so the two records of one ending
    // cannot disagree on when it happened.
    const finishedAt = this.clock();
    const finished = {
      kind: "run-finished",
      atMs: finishedAt,
      status,
      ...(reason === undefined ? {} : { reason }),
      ...(packageSentence === undefined ? {} : { packageSentence }),
      ...(modelWindow === undefined ? {} : { modelWindow }),
      ...(modelError === undefined ? {} : { modelError }),
      ...(contextUse === undefined ? {} : { contextUse }),
      ...(stopReason === undefined ? {} : { stopReason }),
      ...answer,
    } as const;
    // A run whose goal rule its provider package no longer states is judged by no rule: it is written with no verdict
    // and the rule's id, which the timeline names in Studio's sentence.
    const withheld = record.status === "queued" ? null : withheldGoalRule(record);
    // The run's language facts are read from the server's registry composed from the installed catalog.
    const verdict =
      record.status === "queued" || withheld !== null
        ? null
        : verifyRunGoal({ ...record, status, events: [...record.events, finished] }, servedClientPacks());

    await this.store.appendEvent(runId, {
      ...finished,
      ...(withheld === null ? {} : { goalRuleWithdrawn: withheld }),
      ...(verdict === null
        ? {}
        : {
            goalVerdict: {
              outcome: verdict.outcome,
              verifier: verdict.verifier,
              // Omitted when the run answered, so the two halves cannot disagree.
              ...(verdict.unmet.length === 0 ? {} : { unmet: verdict.unmet }),
            },
          }),
    });

    /*
      The history index is a pointer list, not the record: the run ledger above is
      the authority a resumed drive and a reopened report read from. A write that
      fails here must not fail the finish the ledger has already recorded, so it is
      caught and logged — the run is still terminal and reopenable by id, it is
      only missing from the listing until it is driven again.
    */
    try {
      await this.store.recordHistoryFinish({
        atMs: finishedAt,
        runId,
        sessionId: record.actor.sessionId,
        threadId: record.thread.threadId,
        objective: record.objective,
        workflowType: record.workflowType,
        mode: record.mode,
        connectionId: record.connectionId,
        ...(record.catalog === undefined ? {} : { catalog: record.catalog }),
        createdAtMs: record.createdAtMs,
        status,
        answered: verdict === null ? null : verdict.outcome === "answered",
      });
    } catch (error) {
      logger.error(`agent run ${runId}: failed to record the history index entry`, error, { runId });
    }

    try {
      // What a step of the run recorded as its result stays readable for a while, for the person and for the next
      // question. A catalog read that grounded the run is no result of it, and goes here.
      releaseExecutionRun(
        { runId, tracker: this.resources.tracker, artifacts: this.resources.artifacts },
        {
          correlationIds: new Set(
            record.events.flatMap((event) => (event.kind === "tool-completed" ? [event.artifact.correlationId] : [])),
          ),
          nowMs: finishedAt,
        },
      );
    } finally {
      await this.store.close(runId);
    }
    const view = await this.readOrThrow(runId);

    /*
      Whether the run ANSWERED, said where an operator actually looks — as well as on
      the ledger above, which is what a user reads.

      Here rather than in the run loop because every terminal path goes through this
      method: the loop's own `conclude`, and the cancellation checkpoint inside
      `runStep` that ends a run without returning to it. A log line at either of those
      two sites would have covered one ending and quietly missed the other.
    */
    const verdictSentence =
      verdict === null
        ? "ended before it began"
        : verdict.outcome === "answered"
          ? `answered (${verdict.verifier})`
          : `unanswered (${verdict.verifier}: ${verdict.unmet.join(", ")})`;
    logger.info(`agent run ${runId} ${verdictSentence}`, {
      runId,
      status,
      ...(stopReason === undefined ? {} : { stopReason }),
    });
    return view;
  }

  private async readOrThrow(runId: string): Promise<AgentRunLedgerView> {
    const view = await this.store.read(runId);
    if (view === null) throw new AgentRunServiceError("RUN_NOT_FOUND", `agent run "${runId}" does not exist`);
    return view;
  }
}
