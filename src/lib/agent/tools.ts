/**
 * The agent's tool layer over the M1 operation pipeline (#329, epic #325).
 *
 * This is the only place in the agent runtime that reaches a database, and it does
 * so through exactly one path: `executeAuditedOperation` (`src/lib/db/operations/`)
 * against a read-only session of the run's engine, opened through its record. There is
 * no second path, no statement anyone but this server composed, and no session call
 * reached outside a registered operation: a reach that skipped this module would be a
 * defect by the milestone's own constraint, not a shortcut. The one plain execute is
 * `readStatisticsForGrounding` under the operations profile, which sends a statement it
 * composes itself, exactly as composed, on the engine's read-only metadata session
 * (`runComposedSessionStatement`, `src/lib/api/composed-statement.ts`), and only after
 * the statement guard admits it as `sql.query.read`'s input contract would. Every other
 * statement goes through `runReadOnlyExecute` (`src/lib/api/read-only-execute.ts`), the
 * host core's read-only execute, which holds the provider's answer to the row, byte and
 * time budget this layer handed out.
 *
 * Four properties are load-bearing, and each is asserted rather than asserted-in-prose:
 *
 * 1. **Tool selection is a server-side function of the run's persisted mode and
 *    workflow type.** `selectAgentTools` reads nothing else. Planning yields an EMPTY set whatever
 *    the run is for, and
 *    a client-supplied tool list has no way in — not because it is filtered, but
 *    because there is no parameter for it. The same rule is enforced a second time
 *    at the execution seam, and since the plan-mode grounding design of 2026-08-15
 *    the seam states it precisely: outside agent mode a call is refused
 *    (`MODE_HAS_NO_TOOLS`, before the ledger, the deadline or an acquisition) UNLESS
 *    it is marked `grounding`, which is the server establishing a plan run's context
 *    before the model's first turn. Nothing a model sends can carry that flag — a
 *    planning run is still handed an empty tool set, so no dispatch of a model's tool
 *    call reaches the seam at all — and the two exported grounding entry points
 *    (`readCatalogForGrounding`, `readStatementForGrounding`) are called by
 *    `establishContext` with SERVER-composed statements. The property that survives
 *    unchanged is the one that matters: no model, in any mode, executes anything the
 *    selector did not offer it. What is NOT claimed is that the seam is a boundary
 *    against the server's own callers: `readStatementForGrounding` takes arbitrary
 *    SQL, and what keeps it read-only is the same statement guard, policy, profile
 *    and audit trail every other call meets, not the mode check.
 * 2. **A policy denial is a different KIND of outcome than a database error.** The
 *    two travel as distinct variants of `AgentToolRefusal` (T2 pinned that union so
 *    a denial has no readable `message` field at all), and the text handed to the
 *    model says a boundary decided this, never that the statement was ill-formed.
 *    Feeding a denial back as if it were bad SQL is what turns a refusal into a
 *    repair loop against the security layer.
 * 3. **The repair loop is bounded and never repeats a failed statement.** Every
 *    call passes the run's `AgentRepairLedger` first, keyed on a canonical
 *    fingerprint. A denial records the statement as unrepeatable but does NOT
 *    consume a repair attempt: nothing ran, and there is nothing to repair.
 * 4. **Database content is untrusted input.** Every result and every engine message
 *    that crosses into a prompt goes through `fenceUntrustedContent` first. Nothing
 *    in this module hands a model text that a row could have written.
 *
 * The run's wall-clock deadline (`deadline.ts`) is consulted here too, because this
 * is the layer that knows a call is about to be made: `admit` refuses a call that
 * no longer fits and clamps the statement timeout down to what is left of the run.
 * The clamp is applied by handing the pipeline a policy whose `statementTimeoutMs`
 * is the granted value, so the timeout the execution profile receives is the
 * pipeline's own `effectiveBudget` — there is no second budget to keep in step.
 *
 * The engine's sessions are INJECTED rather than imported (`AgentEngineSessions`): the
 * spy-provider invariant above needs a seam, and a static import of the factory would
 * make this module's behaviour depend on whether a test has replaced that module with
 * `mock.module`, which has no undo within the process it runs in.
 */

import {
  AGENT_READING_PANELS,
  type HealthInfo,
  type MonitoringPanelRequest,
  type TreeContainersAnswer,
} from "@libredb/provider-sdk/calls";
import { z } from "zod";
import { type GrantedObjectTree, grantedObjectTree } from "@/lib/api/object-tree";
import {
  type AgentReadingTarget,
  type ComposedStatementsTarget,
  type MonitoringTarget,
  type ObjectRead,
  raisedByTreeRead,
  type ReadOnlyStatementTarget,
  recordingRaised,
  type TreeTarget,
} from "@/lib/api/session-target";
import { isPackageFailure, type PackageAnswers, packageAnswers, packageFailureAnswer } from "@/lib/api/package-errors";
import { hostCore } from "@/lib/provider-host/instance";
import { driveCaller, type GrantedRead, readGrantedHealth, readGrantedPanel } from "@/lib/api/provider-monitoring";
import { runComposedSessionStatement } from "@/lib/api/composed-statement";
import { withoutJsonTexts } from "@/lib/api/json-texts";
import { runReadOnlyExecute } from "@/lib/api/read-only-execute";
import { type AuditReason, emitAuditEvent } from "@/lib/audit";
import type { PanelMember } from "@/lib/db/engine-facets/monitoring";
import {
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  PackageEngineUnsupportedError,
  PoolExhaustedError,
  ProviderUnavailableError,
  QueryError,
  RefusedBeforeSendError,
  StudioObjectModelRefusal,
  StudioTimeoutRefusal,
  waitedSeconds,
} from "@/lib/db/errors";
import type { ErrorKind } from "@libredb/provider-sdk/errors";
import type { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import {
  errorRecord,
  isStudioRefusal,
  connectionTextScrub,
  engineAuthor,
  type ProviderTextScrub,
  type ProviderWords,
  providerSentence,
  scrubProviderText,
  withScrubbedWarnings,
} from "@/lib/db/operations/provider-text";
import type { ExecutionBudget, ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import {
  type AgentCuratedReadInput,
  CURATED_OPERATION_KINDS,
  type CuratedOperationKind,
  agentCuratedReadInput,
  isStatementReadOperation,
} from "@/lib/db/operations/descriptors";
import { type EngineConnection, type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { assertStatementsReviewed } from "@/lib/db/statement-review";
import type { AgentEngineCapabilities, AgentEngineLabels } from "@/lib/agent/engine-view";
import {
  type AuditedInvocation,
  actorLabel,
  executeAuditedOperation,
  refuseAuditedInput,
} from "@/lib/db/operations/execution";
import type { ExecutionActor, ExecutionPolicy, PolicyDenyCode, TargetScope } from "@/lib/db/operations/policy";
import { holdReadOnlyRows } from "@/lib/db/operations/read-only-statement";
import type { OperationRegistry } from "@/lib/db/operations/registry";
import {
  admitComposedStatement,
  agentQueryReadSqlInput,
  type ComposedStatementAdmission,
} from "@/lib/db/operations/statement-guard";
import type {
  Container,
  DatabaseObject,
  ObjectDetail,
  ReadOnlyStatementBudget,
  ReadOnlyStatementMode,
} from "@/lib/db/types";
import type { ContainerEnumeration } from "@/lib/db/container-walk";
import type { RunReadAllowance } from "@/lib/db/read-allowance";
import {
  enumerationOf,
  kindsByContainer,
  scopeGroundingContainers,
  scopeReadsUnder,
  sessionDefaultContainer,
} from "@/lib/db/container-walk";
import {
  type ObjectKindView,
  applicableKinds,
  containerDepth,
  enumerableKinds,
  isCountSampled,
  isCountUnavailable,
  isIndexesUnavailable,
  kindCountIsListing,
  kindNamesWithheld,
} from "@/lib/db/object-kinds";
import { pathKey } from "@/lib/db/object-path";
import { machineColumns } from "@/lib/db/detailed-object";
// The inventory route's bounds, and now nobody's second copy of them: one owner, so the
// agent's grounding walk and `POST /api/db/objects/inventory` cannot come to disagree about
// how much of a database an inventory is. They used to be declared again here, because
// `object-route.ts` imports `next/server` at its top level and the agent tree must not
// (#789). Both are stated again in `docs/AGENT.md`.
import {
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  PAIR_TRUNCATION_REASON,
} from "@/lib/db/inventory-bounds";
import { hasOptimizerHint } from "@/lib/sql/optimizer-hints";
import {
  type AgentStatementArgument,
  AgentManifestError,
  type AgentStatementLanguageId,
  PLAN_ESTIMATE_OPERATIONS,
} from "./agent-manifest";
import { connectionIdentity, heldSnapshotForConnection, rowBudgetIn } from "./context-snapshot";
import { offersRefusalExamples } from "./models";
import type { ColumnSchema, QueryResult } from "@/lib/types";
import { tableNames, type TableNames } from "./context/tables";
import { inventoryNoun } from "./inventory-noun";
import { contextBudget } from "./context/budget";
import { describeTables, searchSchema, type SchemaToolAnswer } from "./context/context-tools";
import {
  columnCalled,
  type Digest,
  type DigestOptions,
  jsonDigest,
  resultColumns,
  rowsDigest,
  textWithin,
} from "./context/digest";
import { weightWithin } from "./context/estimate";
import { endsInText } from "./goal-rule-of-run";
import { ASSUMED_WINDOW_TOKENS } from "./context/window/model-window";
import { isEarlierResult, resultNameOf, withCorrelationIds } from "./result-ids";
import type { ShownRows } from "./text-answer";
import { markerText, OUT_OF_TIME } from "./text-ending";
import {
  type AgentSchemaToolName,
  describeTablesInput,
  READ_RESULT_DEFINITION,
  readResultInput,
  type ReadResultRequest,
  SCHEMA_TOOL_DEFINITIONS,
  searchSchemaInput,
} from "./schema-tools";
import { type ProfileTargetResolution, type ResolvedProfileTarget, resolveProfileTarget } from "./inventory-address";
import { addressableObjects } from "./inventory-objects";
import type {
  AgentInventory,
  AgentInventoryKind,
  AgentInventoryObject,
  AgentUnlistedParent,
  AgentUnlistedParentsNotNamed,
  AgentUnreadPart,
  AgentUnreadPartAddress,
  AgentUnreadPartRead,
} from "./types";
import { composeCatalogRead, composeEstimatingExplain, composeStatisticsAvailabilityProbe } from "./composed-sql";
import {
  type AgentCatalogKind,
  type AgentCatalogRead,
  type AgentCatalogRows,
  AgentComposedSqlError,
  type AgentEstimatingExplain,
} from "./composed-sql-primitives";
import type { AgentDeadlineDenyCode, AgentRunDeadline } from "./deadline";
import { AGENT_MINIMUM_CALL_MS, AGENT_WORKFLOW_BUDGETS, catalogReadPolicy } from "./execution-policy";
import type { AgentRepairDenyCode, AgentRepairLedger } from "./repair-ledger";
import { fingerprintStatement } from "./repair-ledger";
import { statementFamilyOf } from "./languages/client";
import { engineServerDialect } from "./package-dialect";
import type {
  AgentDeclaredReadOperation,
  AgentFamilyOperationIds,
  AgentOfferedTool,
  AgentPlanReading,
  AgentRecommendationCard,
  AgentToolOverrides,
} from "./languages/pack";
import {
  CURATED_CALL_LANGUAGE,
  LANGUAGE_BASE_DEFINITIONS,
  REFERENCE_RECOMMEND_CHANGE,
  REFERENCE_STATEMENT_DEFINITIONS,
  languageServer,
  languageServerPack,
  runServerPack,
  serverLanguageClientPack,
} from "./languages/server";
import { type AgentAutoExecutePlan, evaluateAutoExecute } from "./auto-execute";
import { type AgentPlanSummary, agentPlanReading, summarisePlan } from "./plan-summary";
import {
  MAX_PROFILE_COLUMNS,
  type AgentProfileDepth,
  type AgentTableProfile,
  composeTableProfile,
  findUnindexedForeignKeys,
  readTableProfile,
} from "./table-profile";
import {
  AGENT_ANSWER_CONTRACT,
  AGENT_EVIDENCE_CONTRACT,
  READING_REFUSAL_TEXT,
  UNAVAILABLE_TEXT,
  capturedSnapshot,
  catalogSelectorSchema,
  describeFindings,
  evidenceSchema,
  handoverText,
  inventoryCheckRefusal,
  presentAnswerSchema,
  profileSelectorSchema,
  unavailable,
} from "./tool-contracts";
import type {
  AgentArtifactReference,
  AgentChartSpec,
  AgentContextSnapshot,
  AgentEvidenceReference,
  AgentPlanSide,
  AgentReadingDenyCode,
  AgentReportClaim,
  AgentRunActor,
  AgentRunEvent,
  AgentRunMode,
  AgentRunRecord,
  AgentRunWorkflowType,
  AgentToolRefusal,
} from "./types";
import {
  fenceProviderText,
  fenceUntrustedContent,
  nameForPrompt,
  neutraliseUntrustedMarkers,
  oneLineForPrompt,
  quoteIdentifierForPrompt,
} from "@/lib/ai/untrusted-content";

/** The tools an agent-mode run may be offered. Nothing else is a tool. */
export type AgentToolName =
  | "inspect_schema"
  | "run_read_query"
  | "inspect_plan"
  | "compose_report"
  /** Database assessment only: bounded per-table profiling, counts only. */
  | "profile_table"
  /** Query optimization only: two estimated plans of the same question. */
  | "compare_plans"
  /** Query optimization only: a change the user may apply. Never executed here. */
  | "recommend_change"
  /** Operations only: one curated reading of what the engine says about itself. */
  | "inspect_operations"
  /**
   * Which result IS the answer, and how it should be shown. Reaches no database.
   *
   * Offered to `data-analysis` alone: the workflow variants in `agent-manifest.ts` are
   * the one place a tool set is decided, and only that workflow's verdict asks for an
   * answer.
   */
  | "present_answer"
  /** Tables of the captured inventory by words, and by name. Reach no database (`schema-tools.ts`). */
  | AgentSchemaToolName
  /** Another part of a stored result. Reaches no database (`readResultTool`). */
  | "read_result"
  /** The tool of a curated reading a statement language declares as data, offered in the reading's workflow alone. */
  | AgentDeclaredToolName;

declare const declaredTool: unique symbol;

/**
 * The tool of a curated reading a statement language declares as data (`statementLanguageData.agent.readings`), named
 * by the package, branded so only the composers of a declared language's facets (`declared-client.ts`,
 * `declared-server.ts`) build one. A record keyed by `AgentToolName` is never indexed with one: a reader resolves it
 * through the run's language first (`declaredReadingTool` in languages/declared-execution.ts), and reads Studio's own
 * records with `Object.hasOwn`.
 */
export type AgentDeclaredToolName = string & { readonly [declaredTool]: true };

/**
 * A tool Studio's agent defines itself, every `AgentToolName` but a declared reading's: the names
 * `AGENT_TOOL_DEFINITIONS` holds, each resolved through `agentToolDefinition`. A declared reading's tool is never
 * looked up by its name: the server facet of its language carries its definition in the workflow's list
 * (`AgentLanguageServerPack.workflowTools`).
 */
export type AgentCoreToolName = Exclude<AgentToolName, AgentDeclaredToolName>;

declare const declaredReadingOperation: unique symbol;

/**
 * The operation of a curated reading a statement language declares as data, `<language>.<reading id>.read`
 * (`declaredReadingDescriptor` in src/lib/db/operations/declared-reading.ts), branded so only the composer of the
 * reading's tool builds one.
 */
export type AgentDeclaredReadingOperation = `${string}.${string}.read` & { readonly [declaredReadingOperation]: true };

/**
 * The canonical operations a tool may drive. `sql.explain.analyze` is a member so
 * the approval gate is reachable — and therefore testable — from this layer, NOT
 * because a tool maps onto it: no entry in `AGENT_TOOL_DEFINITIONS` names it, and
 * its descriptor is default-denied, so the pipeline can only ever answer
 * require-approval for it.
 */
export type AgentOperationId =
  /**
   * A curated operational reading. The one operation on this list that carries no
   * statement — see `dbOperationsReadDescriptor` for why it needs its own id.
   */
  | "db.operations.read"
  /**
   * The provider's own schema inspection, driven by the SERVER's grounding read and
   * by no tool — see `dbSchemaReadDescriptor` for why it needs its own id. It is on
   * this list because the audited path types every operation it runs through it, not
   * because a model can ask for it.
   */
  | "db.schema.read"
  /** Every module family's own operations, one row per family in `AgentFamilyOperationIds`. */
  | AgentFamilyOperationIds[keyof AgentFamilyOperationIds]
  /** The read of each statement language an engine declares as data, which has no row. */
  | AgentDeclaredReadOperation
  /** Each curated reading a statement language declares as data, which has no row either. */
  | AgentDeclaredReadingOperation;

export interface AgentToolDefinition {
  readonly name: AgentToolName;
  readonly description: string;
  /** The contract a caller enforces on the model's arguments before invoking the tool. */
  readonly inputSchema: z.ZodType<unknown>;
  /** The canonical operation this tool drives; absent for the tool that reaches no database. */
  readonly operationId?: AgentOperationId;
}

/**
 * A `recommend_change` definition and the card that reads a call of it, carried together, so the card that owns the
 * offered schema is the definition's own and never looked up beside it.
 */
export interface AgentRecommendChangeDefinition extends AgentToolDefinition {
  readonly name: "recommend_change";
  readonly card: AgentRecommendationCard;
}

/**
 * The sessions of a run's engine a tool opens through the engine's record: the package's
 * read-only metadata session (`readOnlyMetadataSession` in src/lib/api/editor-provider.ts), opened under the read-only
 * policy that does not send the model's statements, as a tree target, which the grounding walk of a run that sends no
 * statement reads a provider package's engine on, as a monitoring target, which the curated readings read it on, and as
 * a composed statements target, which the statistics read's composed statements are sent on
 * (`readStatisticsForGrounding`), all of one entry; and the package's read-only statement session
 * (`readOnlyStatementSession`), its statements target and its tree target on one entry, which the grounding walk of a
 * statement-sending run and its statements open, and its agent reading target, which a declared curated reading is
 * read on (`declaredReadingTool` in languages/declared-execution.ts). The drive builds all four for every record; only
 * a package engine's walk, readings, statements and composed statements call them.
 */
export interface AgentEngineSessions {
  metadataTree(): Promise<TreeTarget>;
  monitoring(): Promise<MonitoringTarget>;
  readOnlyStatements(): Promise<{
    readonly statements: ReadOnlyStatementTarget;
    readonly tree: TreeTarget;
    readonly agent: AgentReadingTarget;
  }>;
  composedStatements(): Promise<ComposedStatementsTarget>;
}

/**
 * Everything one run's tool call needs. Note what is NOT here: no execution
 * policy (this layer reads the frozen constant, so no caller can widen it) and no
 * tool list (the mode decides).
 */
export interface AgentToolContext {
  readonly runId: string;
  /**
   * Which model is driving, so a tool can decide per model what to say when it refuses.
   *
   * Here rather than passed to each refusal because a tool that says no should not need the
   * drive to tell it who it is saying no to. Every behaviour added from here defaults to what
   * was measured before it and turns on per model, which is what stopped a change from winning
   * one cell and quietly costing another.
   */
  readonly modelId: string;
  /** The run's PERSISTED mode. The only thing that decides which tools exist. */
  readonly mode: AgentRunMode;
  /**
   * The run's PERSISTED workflow. It decides which tools exist and, through
   * `AGENT_WORKFLOW_BUDGETS`, what this run may spend.
   *
   * Here rather than read from a module-level constant because the ceilings differ
   * per workflow: a layer that enforced one constant while the meter stated another
   * would be stating a number the server does not enforce. Like `mode`, it can only
   * have come from the run record — there is no parameter through which a request
   * body could contribute one.
   */
  readonly workflowType: AgentRunWorkflowType;
  /**
   * The run's PERSISTED statement language, absent for `sql`. Like `workflowType`, it
   * can only have come from the run record, never from the live connection.
   */
  readonly statementLanguage?: AgentStatementLanguageId;
  /**
   * The run's PERSISTED engine, the engine id its connection had when it opened. Like `statementLanguage`, it can only
   * have come from the run record. Absent for a run recorded before the field, which is offered the six curated
   * readings it was opened with.
   */
  readonly engine?: string;
  /** The persisted actor — the sole authority for authorizing this call. */
  readonly actor: AgentRunActor;
  /** The run's connection, of any engine the server serves; the engine's record is read by its type (`runEngine`). */
  readonly connection: EngineConnection;
  /** The engine's facts the run reads, its package's declaration of it (`agentEngineDeclarations`). */
  readonly capabilities: AgentEngineCapabilities;
  /**
   * The engine's own vocabulary, read the same way and at the same moment as its
   * capabilities (#414).
   *
   * Here for one job: what this engine CALLS the rows of a schema inventory. Every
   * block a run is shown said "table" on every engine until a live drive found what
   * that costs on a keyspace — see `inventory-noun.ts`. The alternative was branching
   * on `connection.type` in the prompt layer, which `tests/unit/lib/no-engine-branches.test.ts` forbids and which
   * would have had to be extended by hand for every engine added since.
   *
   * The agent's view of the labels (`AgentEngineLabels`): a provider package's engine is
   * named by its declared object model (`agentEngineDeclarations`).
   */
  readonly labels: AgentEngineLabels;
  readonly registry: OperationRegistry;
  readonly scope: TargetScope;
  readonly tracker: ExecutionBudgetTracker;
  readonly artifacts: ExecutionArtifactStore<QueryResult>;
  readonly deadline: AgentRunDeadline;
  readonly repairs: AgentRepairLedger;
  /** The sessions of the run's engine opened through its record (`AgentEngineSessions`). */
  readonly sessions: AgentEngineSessions;
  /**
   * The run's billed-read allowance, handed to the provider inside every budget the drive's
   * reads carry (`readOnlyBudgetFor`), so the grounding's catalog reads and the model's
   * statements draw on one allowance and two runs on one cached provider never share one.
   * `runInvestigation` creates it with the drive's context, opened with what the run's earlier
   * drives spent; a context built outside a drive may leave it out, and its reads then carry none.
   */
  readonly readAllowance?: RunReadAllowance;
  /**
   * How a stored result is written for this run's model. A context built outside a drive may leave it out: a result is
   * then named by its correlation id and written for the assumed window.
   */
  readonly handover?: AgentResultHandover;
  /** Whether the run may call `run_read_query` at this moment. Absent where nobody asks a model. */
  readonly mayQuery?: boolean;
  /** The highest number a result of the earlier questions has. Absent or 0 where the model was shown none. */
  readonly earlierResults?: number;
  /** Whether the run ends in text: it points at a result with `[r7]`, and is never sent to a report (#3889). */
  readonly answersInText?: boolean;
  /** Injected for the audited-execution elapsed measurement, as in `execution.ts`. */
  readonly clock?: () => number;
}

/** What a tool needs to know to write a result for the model (#3886). */
export interface AgentResultHandover {
  /** What the model calls the result of the step being performed: `r7` (`AgentRunService.runStep` gives it). */
  readonly resultId?: string;
  /** One result's share of the window, in tokens (`contextBudget`). */
  readonly share: number;
  /** Whether the run holds `read_result` at this moment. */
  readonly readsMore: boolean;
  /** How many results the run itself has stored, the one being written included. Only an answer in text asks. */
  readonly results?: number;
}

/**
 * What a result says about itself in a run that ends in text. Only the rows of a statement the model wrote stand below
 * an answer: a plan, a profile and a reading of the server are given their name and nothing else.
 */
export const resultNoteInText = (
  name: string,
  amongOthers: boolean,
  { operationId, summary }: Pick<AgentArtifactReference, "operationId" | "summary">,
): string =>
  isStatementReadOperation(operationId) ? markerText(name, amongOthers, summary.rowCount) : `This is result ${name}.`;

/** What the model is told to do with the result it was just handed. `earlier` is one of an earlier question. */
const resultNote = (
  { answersInText }: AgentToolContext,
  { resultId, results }: Required<AgentResultHandover>,
  artifact: Pick<AgentArtifactReference, "operationId" | "summary">,
  earlier = false,
): string =>
  answersInText === true ? resultNoteInText(resultId, earlier || results > 1, artifact) : handoverText(resultId);

/**
 * The record of the run's engine, read by its connection's type: the one reading of the run's engine every author,
 * scrub and type read of a tool takes, as `runServerPack` and `catalogReadAdmission` read it.
 */
export function runEngine(context: Pick<AgentToolContext, "connection">): EngineRecord {
  return servedEngineRecord(context.connection.type);
}

/**
 * Core's scrub of the run's connection, the twin of MCP's (`mcpTextScrub` in src/lib/mcp/context.ts): a provider
 * package's scrub covers every secret of the connection (`"any"`), the connection's own password beside the agent's: a
 * package's read-only sessions receive the seed's agent credential where the seed states one and the connection's own
 * otherwise, and `"any"` is a superset of what either receives.
 */
export function runTextScrub(context: Pick<AgentToolContext, "connection">): ProviderTextScrub {
  return connectionTextScrub(context.connection, undefined, "any");
}

/** The author a notice names for the text the run's engine relayed (`engineAuthor`), read from the run's record. */
export function runAuthor(context: Pick<AgentToolContext, "connection">): string {
  return engineAuthor(runEngine(context));
}

/**
 * The per-statement budget a provider read of this run is handed: the caps the pipeline allowed
 * the call, and the run's read allowance. Every agent read that takes a budget builds it here, so
 * no read of a run can reach the provider without the allowance the rest of the run spends.
 */
export function readOnlyBudgetFor(context: AgentToolContext, budget: ExecutionBudget): ReadOnlyStatementBudget {
  return {
    statementTimeoutMs: budget.statementTimeoutMs,
    maxResultRows: budget.maxResultRows,
    maxResultBytes: budget.maxResultBytes,
    ...(context.readAllowance === undefined ? {} : { readAllowance: context.readAllowance }),
  };
}

/**
 * Why a tool produced no result and no refusal. These are the run loop's own
 * outcomes — nothing was attempted at the database and no policy was consulted — so
 * they are deliberately not `AgentToolRefusal` variants (T2 pinned that union
 * closed, and widening it from here would blur "the boundary said no" with "the run
 * decided not to ask").
 */
export type AgentToolUnavailableCode =
  | "MODE_HAS_NO_TOOLS"
  | "INVALID_TOOL_INPUT"
  /**
   * A curated reading the run's recorded engine does not offer agent mode (Studio's grant of its agent readings, its
   * engine record's `grants.agentReadings`), refused before any provider is acquired, any budget charged or any repair
   * entry made.
   */
  | "READING_NOT_OFFERED"
  | "UNVERIFIABLE_EVIDENCE"
  /** A cited plan is not an estimating plan THIS run produced. */
  | "UNVERIFIABLE_PLAN"
  /**
   * The named table IS inventoried, but not under the schema the call qualified it with.
   *
   * Split from `TABLE_NOT_INVENTORIED` because the two need different sentences: this one
   * is a caller that has the right table and the wrong qualifier, and can be told the name
   * to use, while that one has no such table at all.
   */
  | "TABLE_QUALIFIER_UNKNOWN"
  /** The named table is not in the inventory this run captured. */
  | "TABLE_NOT_INVENTORIED"
  /**
   * More than one inventoried object answers to the spelling, so there is nothing to profile
   * YET and nothing missing either.
   *
   * Split from `TABLE_NOT_INVENTORIED` for the reason the other two were split from it, and
   * this is the sharpest case of it: the run read BOTH objects and answered that it had read
   * neither. Measured against an inventory of ten relations holding `public.orders` and
   * `sales.orders`, a call naming `orders` was told the table was not in the inventory at
   * all and then offered the first six profilable names, neither of which was a candidate.
   * A model can repair an ambiguity by qualifying its spelling and can do nothing at all
   * about an absence, so the candidates travel as the detail (#789).
   */
  | "TABLE_SPELLING_AMBIGUOUS"
  /**
   * The named object IS inventoried, and its declared kind is not one with rows to count.
   *
   * Split from `TABLE_NOT_INVENTORIED` for the reason `TABLE_QUALIFIER_UNKNOWN` was split
   * from it: the inventory a run reads carries the schema's views, sequences and functions
   * beside its tables (#789), and a model told "that table is not in the inventory" about a
   * name it can SEE in the inventory has been told something it can check and disbelieve.
   * Measured on the qualifier case, it then repeats the identical call rather than changing
   * it. This one confirms the object and refuses the action.
   */
  | "OBJECT_NOT_PROFILABLE"
  /** The profile ran, and its aggregate row could not be read back. */
  | "PROFILE_UNREADABLE"
  /** The requested column offset is past the end of the table. */
  | "NO_COLUMNS_AT_OFFSET"
  /** One plan cited as both sides: a before and an after have to be two plans. */
  | "IDENTICAL_PLANS"
  /** The statement does not match the card it is offered under. */
  | "RECOMMENDATION_SHAPE_MISMATCH"
  /** The plan was this run's, and its rows are no longer held to be read. */
  | "PLAN_RESULT_RELEASED"
  /** This run has already recorded an answer, and a run answers once. */
  | "ANSWER_ALREADY_RECORDED"
  /** The answer names an artifact this run never produced. */
  | "ANSWER_ARTIFACT_UNKNOWN"
  /** The answer's result is this run's, and it is not a reading of the DATA. */
  | "ANSWER_NOT_A_DATA_READ"
  /** The answer's result exists, and no statement this run drafted produced it. */
  | "ANSWER_STATEMENT_UNKNOWN"
  /** The answer's result was this run's, and its rows are no longer held to be checked. */
  | "ANSWER_RESULT_RELEASED"
  /** A chart names a column the result does not have. */
  | "CHART_COLUMN_NOT_IN_RESULT"
  /** A chart's value column does not hold numbers in the rows that were delivered. */
  | "CHART_COLUMN_NOT_NUMERIC"
  /** A chart of fewer than two rows: the component renders an empty state. */
  | "CHART_TOO_FEW_ROWS"
  /** The chart type does not fit the columns named. */
  | "CHART_SHAPE_MISMATCH"
  /**
   * The language's own reader refused the statement before the policy pipeline saw it, and its sentence is the
   * detail. The pipeline's input stage keeps only a reason code, so without this a model refused for `exec` would read
   * only that its read had the wrong shape. SQL has no such reader and never meets it.
   */
  | "STATEMENT_NOT_ADMITTED"
  /**
   * A provider package's inventory check found, from the inventory the run read, that the admitted request would answer
   * nothing (an unknown collection, a case-variant spelling), and its sentence is the detail, fenced as the provider's
   * text. Split from `STATEMENT_NOT_ADMITTED` because that one is Studio's or the language's own sentence, told
   * unfenced, and this one is the package's.
   */
  | "INVENTORY_CHECK_REFUSED"
  | AgentDeadlineDenyCode
  | AgentRepairDenyCode;

/**
 * A refusal that performed nothing, spelled once because six outcomes carried it identically.
 *
 * `detail` is what this server said no ABOUT — the validator's field paths, the codes it can
 * name — and never what it was sent. It exists because the code alone proved undiagnosable:
 * eight `INVALID_TOOL_INPUT` refusals in one evaluated model's run said the shape was wrong
 * eight times and never which part.
 */
type AgentToolUnavailable = {
  readonly kind: "unavailable";
  readonly reasonCode: AgentToolUnavailableCode;
  readonly modelText: string;
  readonly detail?: string;
};

export type AgentToolOutcome =
  | {
      readonly kind: "completed";
      readonly artifact: AgentArtifactReference;
      readonly modelText: string;
      /** How many of the stored rows `modelText` shows whole; absent for a read whose rows go to the server alone. */
      readonly rowsShown?: number;
    }
  | { readonly kind: "refused"; readonly refusal: AgentToolRefusal; readonly modelText: string }
  | AgentToolUnavailable;

export type AgentTableProfileOutcome =
  | {
      readonly kind: "profiled";
      readonly artifact: AgentArtifactReference;
      readonly profile: AgentTableProfile;
      readonly modelText: string;
    }
  | { readonly kind: "refused"; readonly refusal: AgentToolRefusal; readonly modelText: string }
  | AgentToolUnavailable;

export type AgentPlanComparisonOutcome =
  | {
      readonly kind: "compared";
      readonly before: AgentPlanSide;
      readonly after: AgentPlanSide;
      readonly modelText: string;
    }
  | AgentToolUnavailable;

/**
 * Everything a `recommendation` event carries except when it happened, arm by arm: `Omit` over the union itself would
 * keep only the fields both arms share, and lose the statement of the statement card.
 */
export type AgentRecommendation =
  Extract<AgentRunEvent, { kind: "recommendation" }> extends infer Arm
    ? Arm extends unknown
      ? Omit<Arm, "kind" | "atMs">
      : never
    : never;

export type AgentRecommendationOutcome =
  | { readonly kind: "recommended"; readonly recommendation: AgentRecommendation; readonly modelText: string }
  | AgentToolUnavailable;

/** Everything an `answer-composed` event carries except when it happened. */
export type AgentComposedAnswer = Omit<Extract<AgentRunEvent, { kind: "answer-composed" }>, "kind" | "atMs">;

/** The limits a call names for its answer, where they are not the workflow's own. */
export type AgentResultLimits = "catalog";

/** How an answer is to be shown, as the event records it and the description shows it. */
type AgentAnswerPresentation = AgentComposedAnswer["presentation"];

export type AgentAnswerOutcome =
  | { readonly kind: "answered"; readonly answer: AgentComposedAnswer; readonly modelText: string }
  | AgentToolUnavailable;

export type AgentReportOutcome =
  | { readonly kind: "composed"; readonly claims: readonly AgentReportClaim[]; readonly modelText: string }
  | AgentToolUnavailable;

export interface AgentOperationRequest {
  readonly operationId: AgentOperationId;
  /** The statement as it will be evaluated — composed by the server for two of the tools. */
  readonly sql: string;
  /**
   * The key the descriptor's input carries the statement under: `sql` for `sql.query.read`, and the key a declared
   * language's read names, such as `statement` for a command-line language's read. Absent reads as `sql`, so every
   * server-composed SQL read is unchanged. The request keeps `sql` as its own field name because it is this server's
   * text, not the model's argument, and every layer from the descriptor to the provider reads that one text.
   */
  readonly argument?: AgentStatementArgument;
  /** Prose naming what the result is, for the untrusted-content header. */
  readonly label?: string;
  /** Declared target dimensions, so a scope allowlist can bound them. */
  readonly target?: { readonly catalog?: string; readonly schema?: string };
  /**
   * What the provider is being asked to do with `sql`: run it, or answer with the
   * engine's ESTIMATE of how it would run it. Absent means run it.
   *
   * Only `inspect_plan` sets it, and only because an estimating plan is not a
   * statement prefix on every engine. `ReadOnlyStatementMode` in `db/types.ts`
   * carries that argument. It rides on the REQUEST rather than on the descriptor
   * because it is a property of the one call, not of the operation: the same
   * `sql.explain.estimate` descriptor governs both spellings.
   */
  readonly mode?: ReadOnlyStatementMode;
  /**
   * Marks this call as the SERVER's own grounding read rather than a tool the model
   * asked for — the one thing that may reach a database outside agent mode.
   *
   * The mode gate below exists to enforce "a planning run's MODEL cannot invoke a
   * tool", and it enforced that by refusing every call any planning run made. Since
   * the plan-mode grounding design of 2026-08-15 a planning run establishes its
   * context server-side before its first turn, exactly as an agent run does, so the
   * gate has to distinguish the two things it was conflating. It is spelled as a flag
   * on the REQUEST rather than on the context because a context is what the tool
   * dispatch already holds: a marker there would travel to every call the dispatch
   * makes, while this one can only be set by a caller composing a specific statement.
   *
   * Nothing else about the call is relaxed. The statement is still server-composed,
   * still read-only, still audited, still bounded by the run's budget and deadline,
   * and still refused by the same policy — and the model is still handed no tools.
   */
  readonly grounding?: boolean;
  /**
   * Which limits the answer is held to. Absent, the workflow's own, sized for an answer the model reads. `"catalog"`
   * is a catalog read whose rows go to the server and to no prompt (`catalogReadPolicy` in execution-policy.ts): a
   * larger row and byte limit, no rows in the outcome's `modelText`, and a failure that costs the model no repair.
   */
  readonly resultLimits?: AgentResultLimits;
  /**
   * The engine's answer turned into the rows the call reads as, before the run keeps it: only the catalog read sets
   * it, from its engine's row mapper (`AgentCatalogRead.mapRows`). Absent keeps the answer as the engine gave it.
   */
  readonly mapRows?: (rows: readonly Record<string, unknown>[]) => AgentCatalogRows;
  /**
   * The admission of the one statement the catalog read composed, for an engine whose overlay claims its catalog
   * statement a command (`AgentCatalogRead.commandShaped`) and whose engine record grants that claim
   * (`grants.catalogReadCommandShaped`): the fence admits that statement, word for word, past its read-keyword allowlist.
   * Only the catalog read sets it, and a statement other than the one it was minted for meets the fence unchanged.
   */
  readonly composed?: ComposedStatementAdmission;
}

// ============================================================================
// Tool definitions and server-side selection
// ============================================================================

/**
 * What the server's own catalog read takes: the selector `inspect_schema` is defined with, plus `statistics`.
 *
 * `statistics` is composed only while the SERVER establishes a run's context, and the
 * definition does not name it.
 */
const groundingSelectorSchema = catalogSelectorSchema.extend({
  kind: z.enum(["columns", "relations", "indexes", "statistics"]).optional(),
});

const reportSchema = z.strictObject({
  claims: z.array(z.strictObject({ claim: z.string().min(1), evidence: z.array(evidenceSchema).min(1) })).min(1),
});

/**
 * A plan comparison names two artifacts and NOTHING else.
 *
 * Deliberately no statement text: the ledger already records which statement each
 * plan inspection explained, so the server joins them itself. A model-supplied
 * label would let a comparison attribute a plan to a statement that never produced
 * it — the exact mislabelling a before/after claim rests on not doing.
 */
const planComparisonSchema = z.strictObject({
  before: z.string().min(1),
  after: z.string().min(1),
});

/**
 * A presentation a model sent as a STRING of JSON, read back once before validation.
 *
 * Measured 2026-08-16: `qwen3.8` called `present_answer` three times with a correct artifact id
 * and a correct chart spec — right type, right x, right y, columns spelled as the result spells
 * them — and every call was refused as `INVALID_TOOL_INPUT`, because it had serialized the nested
 * object rather than nesting it:
 *
 *     {"artifact": "67fb…", "presentation": "{\"kind\": \"chart\", \"spec\": {…}}"}
 *
 * The run then reported without an answer and was scored `no-answer`, so what a reader saw was a
 * model that would not present — while its own closing prose said the presentation "is being
 * persistently rejected despite conforming to the declared shape". It was.
 *
 * Read ONCE and never recursively: this accepts a serialization the model chose, it does not
 * invent a second encoding. The value still goes through the same schema, so a string holding the
 * wrong shape is refused exactly as the object would have been — nothing is admitted here that
 * would not have been admitted written properly.
 *
 * At the CALL BOUNDARY rather than inside the schema, and that placement is the whole of what
 * makes it safe. Wrapping the field in `z.preprocess` instead would produce a `ZodPipe`, and the
 * model's copy of the contract is derived from this same object with
 * `toJSONSchema(schema, { target: 'draft-7', io: 'input' })`
 * (`modelToolJsonSchema()` in src/lib/agent/model-tool-schema.ts, the SDK's own `zod4Schema()`
 * conversion reached from `declaredTools()` in src/lib/agent/investigation.ts) — where a `ZodPipe` is not counted as a
 * required key. Measured over every entry of `AGENT_TOOL_DEFINITIONS` with that wrapper in place,
 * `present_answer` was the ONLY tool whose two contracts disagreed: runtime
 * `[artifact, presentation]` against advertised `[artifact]`, while all eight others matched
 * exactly. So a model that OBEYED the advertised contract would send `artifact` alone and be
 * refused — and because this tool is ledger-only, its refusal records no event and the run is
 * scored `no-answer` with nothing saying why: the same invisible failure this fix exists to remove,
 * re-created for correct models instead of sloppy ones. Reading here leaves the advertised schema
 * byte-identical to what it always was.
 *
 * That placement puts a dependency between this read and the run loop, and it is worth naming
 * because it is invisible from here. The SDK validates the model's arguments against this same
 * strict schema BEFORE any of this runs, and a serialized presentation fails it: measured against
 * `ai@7.0.59`, `doParseToolCall` throws, the SDK catches it, re-parses the raw JSON without a
 * schema and enqueues the tool-call part anyway with `invalid: true`. So this function is reached
 * only because `takeTurn` dispatches every tool-call part without consulting that flag
 * (src/lib/agent/investigation.ts). Hardening that dispatch to `!part.invalid` would
 * drop the call before it arrives here and silently undo this fix — and it is a plausible edit
 * rather than an imagined one, because `observeProbe()` in `src/lib/agent/capability-probe.ts`
 * already treats the flag as meaningful (`part.invalid !== true`).
 * `tests/isolated/agent-investigation.test.ts` drives the whole path through the real SDK so that
 * edit fails a test rather than a run.
 */
/**
 * A claims array a model sent as a STRING of JSON, read back once before validation.
 *
 * The same encoding `readSerializedPresentation` was written for, on the tool that ENDS a run.
 * That one costs a presentation; this one costs everything the run did.
 *
 * Measured on `llama3.1:8b` — the most-pulled tool-capable model on Ollama — five operate runs
 * produced SEVENTY `INVALID_TOOL_INPUT` declines and every one was the same line:
 *
 *     the fields that did not match — claims: expected array, received string
 *
 * The model serialized the array rather than nesting it, roughly fourteen times per run, until
 * the turn limit ended the run. By then the sentence is complete — it names the field, the type
 * expected and the type that arrived — and the model still cannot act on it. A message can only
 * do so much; this is the other half, and the repository already decided that half is worth
 * having when it wrote the sibling.
 *
 * Every bound the sibling states holds here unchanged and for the same reasons: read ONCE and
 * never recursively, so this accepts a serialization the model chose rather than inventing a
 * second encoding; at the CALL BOUNDARY rather than in the schema, so the contract the SDK
 * advertises stays byte-identical; and the value still goes through the same strict schema, so a
 * string holding the wrong shape is refused exactly as the object would have been. Nothing is
 * admitted here that would not have been admitted written properly.
 */
/** Whether `claims` arrived as a string that is not JSON, which no read here can recover. */
function claimsArrivedAsUnparseableText(input: unknown): boolean {
  if (typeof input !== "object" || input === null) return false;
  const { claims } = input as { claims?: unknown };
  if (typeof claims !== "string") return false;
  try {
    JSON.parse(claims);
    return false;
  } catch {
    return true;
  }
}

/**
 * What a run is told when its claims arrived as text that is not JSON.
 *
 * `readSerializedClaims` recovers the case a model serialized properly. This is the case it
 * cannot: measured on `llama3.1:8b`, the claims arrive as a PYTHON repr — single quotes
 * throughout — with the claim true, the source right and the correlation id one the run actually
 * produced. Only the quote character is wrong. Converting it here would be inventing an encoding
 * rather than reading one the model chose, and it breaks on the first apostrophe in a sentence.
 *
 * What was wrong was the sentence. `claims: expected array, received string` is true and, to a
 * model that believes it sent an array, unusable — across five assess runs it re-sent the
 * identical bytes THIRTY times. This names the fault and what a JSON array requires, and quotes
 * nothing the model wrote: the rule the refusals here are bounded by is that a server sentence
 * carries the path and the shape, never the value.
 */
const AGENT_CLAIMS_NOT_JSON =
  "Your claims argument arrived as TEXT rather than as an array, and it is not JSON either. Send the array itself as the argument value — not a string containing it. If your tooling can only send a string, it must be JSON: double quotes around every key and every string value, never single quotes.";

function readSerializedClaims(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  const { claims } = input as { claims?: unknown };
  if (typeof claims !== "string") return input;
  // Cannot throw: `composeReportTool` refuses a claims string that is not JSON before this runs.
  return { ...input, claims: JSON.parse(claims) };
}

/**
 * A key that is the schema's own name wearing an affix, moved onto the field it names.
 *
 * `renamesAmong` works this pairing out already and has stated it in the refusal since #4xx -
 * "rename artifact_id to artifact" - and the models kept re-sending the same key. Measured twice:
 * `llama3.1:8b` had `present_answer` declined in all five analyze runs, never once on the value it
 * carried, and the 2026-09-17 argument capture found the same call again, five of seventeen
 * refusals, `{"artifact_id": "<a real id>"}` with nothing wrong but the key.
 *
 * Naming it left the model two sentences - a field absent AND a field surplus - for what is one
 * displaced key plus, here, one genuine omission. Reading the key leaves one sentence about the one
 * thing actually missing, which is the difference between a refusal a model can act on and a wall.
 *
 * The pairing rule is `renamesAmong`'s, deliberately: the two names must be the same word once
 * punctuation and case are set aside, one possibly carrying an affix the other does not, and each
 * side is claimed once so two surplus keys can never both land on one field. A confident rename to
 * the WRONG field would be worse than the two sentences it replaces.
 */
function readNearMissKeys(input: unknown, keys: readonly string[]): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const read = { ...(input as Record<string, unknown>) };
  const bare = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  const absent = keys.filter((key) => read[key] === undefined);
  const claimed = new Set<string>();
  for (const key of Object.keys(read)) {
    if (keys.includes(key)) continue;
    const match = absent.find(
      (name) => !claimed.has(name) && (bare(key).includes(bare(name)) || bare(name).includes(bare(key))),
    );
    if (match === undefined) continue;
    claimed.add(match);
    read[match] = read[key];
    delete read[key];
  }
  return read;
}

/**
 * The two ways a run that HAS its answer fails to say how to show it.
 *
 * Measured 2026-09-19 with the argument capture left on for a whole sweep: 206 of 221 refused calls
 * are these two, and both belong to the two models whose `data-analysis` cell sits at 0/5. Neither
 * is a model that failed to do the work - both read the data, produced the artifact, and lost the
 * run at the rendering.
 *
 *   A SPEC ON A TABLE. 113 refusals, all one model, all shaped like
 *   `{"kind":"table","spec":{"x":"total_rows","y":9488,"caption":"Total rows"}}`. It is not a chart
 *   and could not become one - no `type`, and `y` holds a number where a list of columns goes. It
 *   is a caption the model wanted to hang on a table. `kind` is explicit, so the surplus goes and
 *   the table stays: a decoration is not a reason to discard the answer.
 *
 *   NO PRESENTATION AT ALL. 93 refusals of `{"artifact":"<a real id>"}`. This reverses the line
 *   drawn on 2026-09-17, when the same call was left refused because defaulting it would be the
 *   server choosing how the user's answer is displayed. The measurement is what changed the
 *   reading: a table is not a choice between renderings, it is this contract's own statement that
 *   a result shown as itself is a complete answer - and the alternative on offer was never a better
 *   rendering, it was no answer at all.
 *
 * Bounded to an ABSENT presentation. One that arrived and failed to validate is a model saying
 * something specific, and overriding that would be the server choosing: `{"kind":"spreadsheet"}`
 * stays refused.
 */
function readMisrenderedPresentation(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const read = { ...(input as Record<string, unknown>) };
  if (read["artifact"] === undefined) return read;

  const { presentation } = read;
  if (presentation === undefined) return { ...read, presentation: { kind: "table" } };
  if (typeof presentation !== "object" || presentation === null || Array.isArray(presentation)) return read;

  const shown = presentation as Record<string, unknown>;
  /*
    A table keeps `kind` and nothing else.

    The first version dropped `spec` by name and left three more surplus keys that models use for
    the same purpose - 47 further refusals in one sweep: `data` holding the row, `rows` holding the
    list, `columns` holding name/value pairs. The model is pasting the RESULT into the presentation,
    which it never needs to: the artifact beside it already names those rows and `presentation` only
    says how to show them. Dropping by name is the mistake that produced the second round.

    Safe because a table takes no options at all. A CHART is left untouched - its `spec` IS the
    instruction, and discarding an unrecognised key there could change the picture silently.
  */
  if (shown["kind"] === "table") {
    return Object.keys(shown).length === 1 ? read : { ...read, presentation: { kind: "table" } };
  }
  return read;
}

function readSerializedPresentation(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  const { presentation } = input as { presentation?: unknown };
  if (typeof presentation !== "string") return input;
  try {
    return { ...input, presentation: JSON.parse(presentation) };
  } catch {
    // Left as the string it was: the schema refuses it, and reporting a parse failure here would
    // replace the contract's own wording with this function's.
    return input;
  }
}

/**
 * The one-line skeleton of the `present_answer` CALL, for failures in the wrapper rather than
 * in the presentation inside it.
 *
 * `AGENT_ANSWER_CONTRACT` above describes `presentation` in full — chart types, y columns, when
 * a table is the right answer — and never says what the call itself looks like. Measured across
 * every data-analysis and query-optimization loss on record (423 runs): `present_answer` is 1023
 * of 1887 `INVALID_TOOL_INPUT` refusals, more than `compose_report` and `recommend_change`
 * together, and its three commonest details are all the wrapper: `artifact: expected string`
 * (409), `the arguments object: remove presentation` (184), `evidence: expected array` (154). A
 * model that misplaced the id was answered with a careful explanation of the half it got right.
 *
 * Ungated, on the same split `AGENT_CLAIM_SHAPE` makes: one line stating the contract goes to
 * every model, while `exampleAnswerCall` — a whole call rebuilt from this run's ledger — stays
 * behind `refusalExamples`.
 */
const AGENT_ANSWER_SHAPE =
  'The call is ONE object: {"artifact": "<the id a completed step reported>", "presentation": { ... }} — "artifact" is that id as a plain string, and nothing else belongs beside these two fields.';

/**
 * Whether the arguments failed in the WRAPPER rather than inside `presentation`.
 *
 * A wrong chart type is a fault in the object the contract already explains at length, and
 * answering it with the wrapper's shape would bury the one word that has to change.
 */
function isAnswerShapeFailure(problems: string): boolean {
  return /\bartifact:|arguments object:|^presentation: |\bpresentation: expected/.test(problems);
}

/**
 * The curated readings a run is offered: Studio's grant of its recorded engine's `facets.agentReadings`, read from the
 * engine's record (`servedEngineRecord(engine).grants.agentReadings`), or all six kinds for a run recorded before the
 * engine field, which was told those six in its earlier turns.
 *
 * @throws {UnknownProviderError} When `engine` names no engine the server knows.
 * @throws {ProviderUnavailableError} When every package naming the engine was refused at boot.
 */
export function agentReadingsOf(engine: string | undefined): readonly CuratedOperationKind[] {
  return engine === undefined ? CURATED_OPERATION_KINDS : servedEngineRecord(engine).grants.agentReadings;
}

/** Each curated reading as `inspect_operations` describes it to the model. */
const CURATED_READING_GLOSS: Readonly<Record<CuratedOperationKind, string>> = Object.freeze({
  sessions: "sessions (who is connected, what each is running, how long it has been running and whether it is blocked)",
  "slow-queries": "slow-queries (the statements this engine reports as costly)",
  "table-stats": "table-stats (row counts and sizes, and dead rows where the engine tracks them)",
  "index-stats": "index-stats (size and how many scans each index has served, so an unused one is visible)",
  storage: "storage (space and its growth)",
  health: "health (one row of connection, size and cache figures)",
});

/** `a`, `a or b`, `a, b or c`: a list of alternatives in prose. */
function alternatives(items: readonly string[]): string {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** `a`, `a and b`, `a, b and c`: a list of members in prose. */
function members(items: readonly string[]): string {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** One frozen definition per distinct list of readings, so a run is handed the same definition on every turn. */
const INSPECT_OPERATIONS_DEFINITIONS = new Map<string, AgentToolDefinition>();

/**
 * The `inspect_operations` definition offering exactly `kinds`: its `kind` enum holds only those, and its description
 * lists only those, names `schema` only where a table or index reading is offered, and says a kind not offered here is
 * refused before anything is read. The handler still parses with the six-kind contract (`agentCuratedReadInput`), so
 * a call naming a kind this definition left out reaches it and is refused by name (`READING_NOT_OFFERED`).
 *
 * @throws {Error} On an empty list: a run on an engine that offers agent mode no reading is not opened in the
 * operations workflow (`workflowAvailability`) and its header is refused when read (`runHeaderRefusal`), so there is
 * no run to build this tool for, and an empty enum would be a tool that can only refuse.
 */
function inspectOperationsDefinition(kinds: readonly CuratedOperationKind[]): AgentToolDefinition {
  if (kinds.length === 0) throw new Error("agent tool layer: no operations reading to offer");
  const key = kinds.join(",");
  const held = INSPECT_OPERATIONS_DEFINITIONS.get(key);
  if (held !== undefined) return held;
  const narrows = kinds.includes("table-stats") || kinds.includes("index-stats");
  const bounds = narrows
    ? "limit bounds EVERY kind, and schema narrows the table and index ones; the server applies both itself, so they hold whatever the engine does with them."
    : "limit bounds EVERY kind; the server applies it itself, so it holds whatever the engine does with it.";
  const definition: AgentToolDefinition = Object.freeze({
    name: "inspect_operations",
    description: `Read what the engine says about ITSELF, right now. Pass kind to choose the reading. The readings offered here: ${alternatives(kinds.map((kind) => CURATED_READING_GLOSS[kind]))}. No SQL is involved: you name the reading and the server calls the engine's own reporting interface, and a kind not offered here is refused before anything is read. ${bounds} EVERY READING IS A MOMENT, not a history: it says what is true as it is taken, and calling it twice does not make a trend.`,
    inputSchema: z.strictObject({
      ...agentCuratedReadInput.shape,
      kind: z.enum(kinds as readonly [CuratedOperationKind, ...CuratedOperationKind[]]),
    }),
    operationId: "db.operations.read",
  });
  INSPECT_OPERATIONS_DEFINITIONS.set(key, definition);
  return definition;
}

export const AGENT_TOOL_DEFINITIONS: Readonly<Record<AgentToolName, AgentToolDefinition>> = Object.freeze({
  ...REFERENCE_STATEMENT_DEFINITIONS,
  compare_plans: {
    name: "compare_plans",
    description:
      "Record a before/after comparison of two ESTIMATED plans this run already inspected. Pass the artifact ids of two inspect_plan results; the server reads both plans itself and states how each reaches its rows. Nothing is executed, and no timings exist — the executing form of EXPLAIN is refused by policy.",
    inputSchema: planComparisonSchema,
  },
  recommend_change: REFERENCE_RECOMMEND_CHANGE,
  // What a run with no recorded engine is offered; `selectAgentTools` hands every other run its engine's readings.
  inspect_operations: inspectOperationsDefinition(CURATED_OPERATION_KINDS),
  ...LANGUAGE_BASE_DEFINITIONS,
  present_answer: {
    name: "present_answer",
    description: `Record that one result you have already read IS the answer, and how it should be shown. Only a result of a run_read_query you drafted can be the answer: a plan describes a statement without running it and a profile returns counts about a table, so neither may be presented — both may still be cited as evidence. Pass the artifact id that read reported; the statement behind it comes from this run's own ledger, so you do not supply it. The columns a chart names are checked against that result's real columns and refused if they do not match. Your report must then cite this same artifact in at least one claim: the presentation shows the result and the claims say what it means, so a report resting on other evidence entirely leaves the run scored as not having answered. ${AGENT_ANSWER_CONTRACT}`,
    inputSchema: presentAnswerSchema,
  },
  compose_report: {
    name: "compose_report",
    description: `Compose the run's findings and finish. Every claim must cite at least one artifact this run read or the schema snapshot it captured; an uncited claim is refused. ${AGENT_EVIDENCE_CONTRACT}`,
    inputSchema: reportSchema,
  },
  ...SCHEMA_TOOL_DEFINITIONS,
  read_result: READ_RESULT_DEFINITION,
} satisfies Record<AgentToolName, AgentToolDefinition>);

/**
 * The definition a run of `workflow` in `language` is offered for Studio's own tool `name`.
 *
 * Every SQL run, and every run recorded before languages existed, reads the record above unchanged, which is what
 * keeps the SQL tool schemas byte-identical. A workflow on a later language overrides only the entries whose argument
 * it names differently; the lookup is here so that the run loop's offer and its dispatch read the same definition.
 * Total: the record above holds every core name. A declared reading's tool is not a core name, and its definition is
 * the one its language's server facet carries in the workflow's list (`workflowTools`).
 */
export function agentToolDefinition(
  language: AgentStatementLanguageId | undefined,
  workflow: AgentRunWorkflowType,
  name: AgentCoreToolName,
): AgentToolDefinition {
  return (
    languageServerPack(statementFamilyOf(language)).toolOverrides[workflow]?.[name] ?? AGENT_TOOL_DEFINITIONS[name]
  );
}

/**
 * The `recommend_change` definition a run of `workflow` in `language` is offered, with the card it carries: the
 * workflow's override where its family replaces it, and the reference definition otherwise, the one
 * `agentToolDefinition` answers for the same run.
 */
function recommendChangeDefinition(
  language: AgentStatementLanguageId | undefined,
  workflow: AgentRunWorkflowType,
): AgentRecommendChangeDefinition {
  return (
    languageServerPack(statementFamilyOf(language)).toolOverrides[workflow]?.recommend_change ??
    REFERENCE_RECOMMEND_CHANGE
  );
}

/** Planning is toolless. Not "filtered to nothing" — there is nothing to filter. */
const NO_TOOLS: readonly AgentToolDefinition[] = Object.freeze([]);

/** The overrides of a workflow whose language replaces no definition, one key for every such workflow's offer. */
const NO_OVERRIDES: AgentToolOverrides = Object.freeze({});

/**
 * Workflow type → the tools that workflow may use (#330 T2), read from the server facet of
 * the run's language (`workflowTools`), whose list states the tools its client variant in
 * `agent-manifest.ts` names, in the same order, built from the same rule
 * (`tests/unit/lib/agent/offered-tool-lists.test.ts` holds the two equal), with
 * `inspect_operations` offering only the readings of the run's recorded engine. A core
 * name is resolved by `agentToolDefinition`; a declared reading's tool is its carried
 * definition.
 *
 * Memoised per offered list, per the workflow's overrides and per list of offered
 * readings, the three things an offer is resolved from, not per workflow, language or
 * engine, so a run is handed the same frozen array on every turn, as it was when each
 * set was a constant here, two lists of one workflow can never share a set by accident,
 * and two engines that offer the same readings share one.
 */
const OFFERED_TOOLS = new WeakMap<
  readonly AgentOfferedTool[],
  WeakMap<AgentToolOverrides, Map<string, readonly AgentToolDefinition[]>>
>();

/**
 * The tools a run of `workflow` in `language` is offered, as its server facet lists them.
 *
 * @throws {AgentManifestError} Naming both, where the language offers no tools for the workflow: it has no variant of
 *   it, which the run header check refuses before a run is driven.
 */
function workflowTools(
  language: AgentStatementLanguageId | undefined,
  workflow: AgentRunWorkflowType,
  engine: string | undefined,
): readonly AgentToolDefinition[] {
  const family = statementFamilyOf(language);
  const pack = languageServerPack(family);
  const offered = Object.hasOwn(pack.workflowTools, workflow) ? pack.workflowTools[workflow] : undefined;
  if (offered === undefined) throw new AgentManifestError(`no ${workflow} variant for ${family}`);
  const overrides = pack.toolOverrides[workflow] ?? NO_OVERRIDES;
  let byOverrides = OFFERED_TOOLS.get(offered);
  if (byOverrides === undefined) {
    byOverrides = new WeakMap();
    OFFERED_TOOLS.set(offered, byOverrides);
  }
  let byReadings = byOverrides.get(overrides);
  if (byReadings === undefined) {
    byReadings = new Map();
    byOverrides.set(overrides, byReadings);
  }
  const readings = agentReadingsOf(engine);
  const key = readings.join(",");
  let tools = byReadings.get(key);
  if (tools === undefined) {
    tools = Object.freeze(
      offered.map((tool) =>
        typeof tool !== "string"
          ? tool.definition
          : tool === "inspect_operations"
            ? inspectOperationsDefinition(readings)
            : agentToolDefinition(language, workflow, tool),
      ),
    );
    byReadings.set(key, tools);
  }
  return tools;
}

/** The sets of the runs that file a report in a workflow whose variant no longer does, by the variant's own set. */
const WITH_REPORT = new WeakMap<readonly AgentToolDefinition[], readonly AgentToolDefinition[]>();

/** `own` with `compose_report` last, where it stood while the workflow offered it. */
function withReport(run: AgentToolSelection, own: readonly AgentToolDefinition[]): readonly AgentToolDefinition[] {
  let tools = WITH_REPORT.get(own);
  if (tools === undefined) {
    tools = Object.freeze([...own, agentToolDefinition(run.statementLanguage, run.workflowType, "compose_report")]);
    WITH_REPORT.set(own, tools);
  }
  return tools;
}

/** What a run's tools are decided from. */
type AgentToolSelection = Pick<AgentRunRecord, "mode" | "workflowType" | "statementLanguage" | "engine" | "verifier">;

/**
 * The tools of this run's own workflow variant, decided from its persisted mode, workflow type,
 * statement language, engine and goal rule and nothing else.
 *
 * The rule decides one thing: a run whose rule asks for a report holds `compose_report`, also where its workflow has
 * gone over to answers in text since the run was opened (#3889).
 *
 * The parameter is the run record (narrowed to the five fields that matter) rather
 * than bare strings, so the values can only have come from persisted state. There is
 * no parameter through which a request body could contribute a tool, which is what
 * "a client-supplied tool list is ignored, not merged" means here.
 *
 * Mode is checked FIRST and the workflow cannot override it: planning is toolless by
 * contract whatever it is for, so a workflow type is never a way to give a planning
 * run a tool.
 */
export function selectAgentTools(run: AgentToolSelection): readonly AgentToolDefinition[] {
  if (run.mode !== "agent") return NO_TOOLS;
  const own = workflowTools(run.statementLanguage, run.workflowType, run.engine);
  return endsInText(run) || own.some(({ name }) => name === "compose_report") ? own : withReport(run, own);
}

/**
 * What a `read-data` question is offered beside the list of the workflow it is recorded as (#3890): the table profile
 * and the curated readings the run's language has in any workflow, with the definition they have there, and the readings
 * of what the engine reports about itself, where it offers agent mode any. Nobody opens those workflows for such a
 * question, so without this it would have none of them.
 */
function readDataTools(run: Pick<AgentRunRecord, "statementLanguage" | "engine">): readonly AgentToolDefinition[] {
  const { workflowTools: byWorkflow } = languageServerPack(statementFamilyOf(run.statementLanguage));
  const tools = new Map<AgentToolName, AgentToolDefinition>();
  for (const tool of Object.values(byWorkflow).flat()) {
    if (typeof tool === "object") tools.set(tool.definition.name, tool.definition);
    else if (tool === "profile_table") {
      tools.set(tool, agentToolDefinition(run.statementLanguage, "investigation", tool));
    }
  }
  const readings = agentReadingsOf(run.engine);
  return [...tools.values(), ...(readings.length === 0 ? [] : [inspectOperationsDefinition(readings)])];
}

/**
 * The tools this run is offered: those of its workflow variant and what Studio offers beside them.
 *
 * A variant's own list is not where Studio's additions go, because for a declared language it equals the SDK's list of
 * that workflow's tools. `inventory` is what the run captured, and null where it captured nothing.
 *
 * - `search_schema` and `describe_tables` go to every run whose inventory holds an object. Several engines list no name
 *   to the agent, and there both could only answer that there is nothing. An operations run does not get them, because
 *   it reads only what the server reports about itself.
 * - `read_result` goes to every run in agent mode, because every one of them can store a result larger than its part.
 * - A run opened with the permission `read-data` also gets `readDataTools`.
 * - `inspect_schema` is not offered to any run. Its definition stays, because the SDK's list and older ledgers name it.
 */
export function offeredTools(
  run: AgentToolSelection & Pick<AgentRunRecord, "permission">,
  inventory: AgentInventory | null,
): readonly AgentToolDefinition[] {
  const own = selectAgentTools(run).filter((definition) => definition.name !== "inspect_schema");
  const searches = run.workflowType !== "operations" && inventory !== null && inventory.objects.length > 0;
  if (run.mode !== "agent") return own;
  return [
    ...own,
    ...(run.permission === "read-data" ? readDataTools(run) : []),
    ...(searches ? Object.values(SCHEMA_TOOL_DEFINITIONS) : []),
    READ_RESULT_DEFINITION,
  ];
}

// ============================================================================
// Model-facing text
// ============================================================================

/**
 * What a denial tells the model it may try next. Three answers, because the codes
 * genuinely differ in whether ANYTHING the model can change would help:
 *
 * - `absolute` — the run is not permitted to do this at all (privilege, risk class,
 *   budget, a malformed server context). No statement the model writes changes it,
 *   and saying otherwise invites a repair loop against the security layer.
 * - `shape` — the statement fell outside the bounded-read CONTRACT. Not a syntax
 *   error (the SQL may be perfectly valid), and a differently shaped read genuinely
 *   can be admitted: the guard refuses `SELECT copy FROM ads` because `copy` reads
 *   as a side-effect word and admits `SELECT "copy" FROM ads`, which
 *   `statement-guard.ts` records as the escape hatch. Telling the model not to
 *   bother is how a legitimate column becomes unreachable for the whole run.
 * - `target` — the DECLARED target is outside the run's scope. The statement's
 *   wording is irrelevant, but a tool that takes a target selector (today
 *   `profile_table` and `inspect_operations`) can be asked for an in-scope one instead.
 *
 * A total `Record` rather than a comparison against a string: a new
 * `PolicyDenyCode` must not silently inherit whichever branch happened to be the
 * default. This is the same compiler-mirror pattern `DENY_REASONS` uses in
 * `execution.ts` and `DEADLINE_REASONS` uses below.
 *
 * The advice is keyed on the DENY CODE and not on the tool, which is a real
 * imprecision worth naming: for `profile_table` and `inspect_plan` the statement is
 * server-composed, so an `INPUT_VALIDATION_FAILED` there would be a server defect
 * rather than something the model shaped, and `shape`'s "a differently shaped read
 * may still be admitted" is advice it cannot act on. Left as-is on purpose. No
 * reachable case exists — every composed statement in `composed-sql.ts` is guard-clean
 * for both dialects and pinned by a test, and `inspect_plan`'s only model-supplied
 * part is the inner statement, which genuinely IS a shape the model chose. A per-tool
 * override would therefore be an uncoverable branch under the 100% line gate, which is
 * a worse trade than a sentence that is imprecise only in a state that cannot occur.
 */
type DenialAdvice = "absolute" | "shape" | "target";

const DENIAL_ADVICE: Record<PolicyDenyCode, DenialAdvice> = {
  UNKNOWN_OPERATION: "absolute",
  AMBIGUOUS_OPERATION: "absolute",
  MALFORMED_POLICY_CONTEXT: "absolute",
  INVALID_ACTOR: "absolute",
  TARGET_OUT_OF_SCOPE: "target",
  INPUT_VALIDATION_FAILED: "shape",
  CAPABILITY_UNSUPPORTED: "absolute",
  ROLE_FORBIDDEN: "absolute",
  MODE_FORBIDDEN: "absolute",
  RISK_EXCEEDS_POLICY: "absolute",
  CONCURRENCY_BUDGET_EXCEEDED: "absolute",
  STATEMENT_BUDGET_EXCEEDED: "absolute",
  TOTAL_RUN_BUDGET_EXCEEDED: "absolute",
};

const DENIAL_ADVICE_TEXT: Record<DenialAdvice, string> = {
  absolute:
    "This is a decision about what this run is permitted to do at all, not a remark about how the statement is written, so rewording it will not change the answer.",
  shape:
    "The statement's shape falls outside what a bounded read-only inspection may be, which is a decision about the contract rather than about valid SQL; a differently shaped read may still be admitted.",
  target:
    "The target this call declared falls outside the scope this run may reach, which is not about how the statement is written; where a tool takes a target selector, an in-scope one may still be admitted.",
};

/**
 * The text a policy denial produces. It names the reason code, says a boundary
 * decided this, and never describes the statement as ill-formed.
 *
 * The version is the one that DECIDED — the run's own workflow policy — rather than a
 * module-level constant, so what the model is told and what an operator can trace the
 * denial back to are the same string.
 *
 * A shape denial is told in the statement language's own words where the language has
 * them: a command-line language's read is neither valid nor invalid SQL. SQL keeps its sentence (D6).
 */
function denialText(reasonCode: PolicyDenyCode, policyVersion: string, language: AgentStatementLanguageId): string {
  const advice = DENIAL_ADVICE[reasonCode];
  return [
    `The database operation layer refused this call: ${reasonCode} (policy ${policyVersion}).`,
    advice === "shape"
      ? (languageServer(language).shapeAdvice ?? DENIAL_ADVICE_TEXT.shape)
      : DENIAL_ADVICE_TEXT[advice],
    "Choose a different approach that stays inside a bounded read-only inspection.",
  ].join(" ");
}

function approvalText(operationId: string): string {
  return [
    `The operation ${operationId} is default-denied and needs a human approval this run does not carry, so nothing was executed.`,
    "Use the estimating plan inspection instead; it describes a plan without running the statement.",
  ].join(" ");
}

/**
 * The bad-input refusal the two evidence-bearing tools give, with the contract in it.
 *
 * `INVALID_TOOL_INPUT` is shared by every tool, and a selector this layer could not
 * read has nothing to do with citing — so the contract is added HERE, at the two call
 * sites where the arguments that failed to parse carried evidence, rather than to the
 * shared sentence.
 *
 * Why a refusal restates something the description already said (#350): a description
 * is read by a model that is not yet confused, and a refusal is read by one that
 * demonstrably is. It got the shape wrong, and this reply is the next thing it reads.
 * `UNVERIFIABLE_EVIDENCE` carries the contract in `UNAVAILABLE_TEXT` itself, because
 * only these same two tools can produce it.
 */
/**
 * The one-line skeleton of a CLAIM, for the failures where the model sent the wrong kind of
 * thing rather than a wrong value inside the right one.
 *
 * `AGENT_EVIDENCE_CONTRACT` describes an evidence object in full and never says that a claim
 * is an object at all — so a model sending `claims: ["some prose"]` is answered with a
 * careful explanation of the part it did not get wrong. Measured: `claims.N: expected object`
 * is the single most repeated refusal detail in the corpus (66 occurrences), inside the
 * largest refusal there is — `INVALID_TOOL_INPUT` runs at 4.3 per run on data-analysis and
 * 3.2 on investigation, against 0.1 on operations.
 *
 * Ungated, unlike `exampleReportCall`, and the split is the one the column advice already
 * makes: this is ONE line stating the contract, the same for every run, while the worked call
 * is rebuilt from a run's own ledger and stays behind `refusalExamples`.
 */
const AGENT_CLAIM_SHAPE =
  'Each claim is ONE object: {"claim": "<the sentence>", "evidence": [ ... ]} — a bare string is not a claim.';

/**
 * Whether the arguments failed STRUCTURALLY — the wrong kind of thing in a position — rather
 * than on a value inside a well-formed one.
 *
 * The distinction decides whether the skeleton helps or buries: a model that built the object
 * correctly and typed `locator: 3` needs the one word `locator`, and answering it with the
 * whole shape hides that word in a sentence it has already satisfied.
 */
function isShapeFailure(problems: string): boolean {
  return /claims(\.\d+)?: expected (object|array)/.test(problems) || /claims: expected array/.test(problems);
}

function invalidEvidenceInput(
  problems: string,
  example?: string,
  shape?: string,
): AgentToolOutcome & { kind: "unavailable" } {
  return {
    kind: "unavailable",
    reasonCode: "INVALID_TOOL_INPUT",
    // The paths alone, without the contract and without the worked call: the ledger wants to
    // be countable, and the two long blocks below are the same text on every refusal.
    detail: problems,
    // The failing paths come FIRST, before the contract. This is the refusal a
    // `qwen3:8b` run received thirty-seven times in a row without changing its call, and
    // the contract was already in it every one of those times: restating a rule the model
    // has read and misapplied is not what it is missing. The field that failed is.
    /*
      And a literal call the model can copy, when the run holds an id to build one from.

      Naming the failing field was the previous step and it was not enough: one model was
      refused here TWENTY-EIGHT times in a row on one data-analysis run, each time with the
      paths named, and never changed the shape it sent. `qwen3:8b` did the same thirty-seven
      times before that. A model that has misread a schema description twice does not need it
      restated a third time; what it has never been given is an instance.

      Built from this run's own ledger, so the example is not only well-shaped but valid: the
      id in it is a result this run actually produced, which means a model that copies it
      verbatim and edits the prose gets a call that passes.
    */
    modelText: [
      `${UNAVAILABLE_TEXT.INVALID_TOOL_INPUT} (${problems})`,
      // Before the evidence contract, because a run that sent prose where an object goes has
      // not reached the evidence yet — and the contract answers a question it did not ask.
      ...(isShapeFailure(problems) ? [AGENT_CLAIM_SHAPE] : []),
      // The caller's own shape, on the same rule and in the same position: only
      // `recommendChangeTool` passes one, so no other tool's refusal changes a character.
      ...(shape === undefined ? [] : [shape]),
      AGENT_EVIDENCE_CONTRACT,
      ...(example === undefined ? [] : [`A call this run could make right now: ${example}`]),
    ].join(" "),
  };
}

/**
 * A minimal, VALID `compare_plans` call for this run, or nothing when it holds fewer than two.
 *
 * The two most recent plans, in the order the drive's own notice names them: a run that took
 * five is choosing between its latest readings, and the first plan it took is the one it has
 * moved on from.
 *
 * Nothing when there is only one plan, deliberately. There is no valid call to show, and what
 * such a run needs is the hold's sentence rather than a shape it cannot fill.
 */
function exampleCompareCall(events: readonly AgentRunEvent[]): string | undefined {
  const plans: string[] = [];
  for (const event of events) {
    if (event.kind === "tool-completed" && PLAN_ESTIMATE_OPERATIONS.has(event.artifact.operationId))
      plans.push(resultNameOf(events, event.artifact.correlationId));
  }
  if (plans.length < 2) return undefined;
  return JSON.stringify({ before: plans.at(-2), after: plans.at(-1) });
}

/**
 * A minimal, VALID `present_answer` call for this run, or nothing when it holds no result the
 * answer tool would accept.
 *
 * The id has to be one the tool will TAKE, not merely one the run produced: `present_answer`
 * refuses a plan, a profile and a catalog read, so an example built from the newest artifact
 * would hand a run that just profiled a table the very id it is about to be refused for. So
 * this looks for a completed data read with a statement of the model's behind it, which is
 * exactly what the tool accepts, and offers nothing when there is none.
 */
export function presentableArtifact(events: readonly AgentRunEvent[]): string | undefined {
  const drafted = new Set(events.flatMap((event) => (event.kind === "statement-drafted" ? [event.stepId] : [])));
  let latest: string | undefined;
  for (const event of events) {
    if (
      event.kind === "tool-completed" &&
      isStatementReadOperation(event.artifact.operationId) &&
      drafted.has(event.stepId)
    )
      latest = event.artifact.correlationId;
  }
  return latest;
}

function exampleAnswerCall(events: readonly AgentRunEvent[]): string | undefined {
  const latest = presentableArtifact(events);
  if (latest === undefined) return undefined;
  return JSON.stringify({ artifact: resultNameOf(events, latest), presentation: { kind: "table" } });
}

/**
 * A minimal, VALID `compose_report` call for this run, or nothing when it has read nothing.
 *
 * The claim text is deliberately a placeholder and says so: the shape is what the refusal
 * could not teach, and a sentence that looked like a finding would invite a model to file it
 * as one. The id is real, because an example citing a made-up id would fail the citation check
 * a turn later and teach the wrong lesson twice.
 */
function exampleReportCall(events: readonly AgentRunEvent[]): string | undefined {
  let latest: string | undefined;
  for (const event of events) {
    if (event.kind === "tool-completed") latest = resultNameOf(events, event.artifact.correlationId);
  }
  if (latest === undefined) return undefined;
  return JSON.stringify({
    claims: [{ claim: "<what you found, in one sentence>", evidence: [{ source: "artifact", correlationId: latest }] }],
  });
}

// ============================================================================
// A stored result as the model sees it
// ============================================================================

/** Which part of a stored result to write, and what the server says beside it. */
interface ResultPart {
  readonly handover: Required<AgentResultHandover>;
  readonly operationId: string;
  /** What the rows are, in the fence's own header. */
  readonly label: string;
  /** One more sentence of the server. */
  readonly note?: string;
  readonly from?: number;
  readonly rows?: number;
  readonly columns?: readonly string[];
}

/** A result's share where no step said it: the one of the window a run is given when its model states none. */
const ASSUMED_RESULT_SHARE = contextBudget(ASSUMED_WINDOW_TOKENS).result;

/** How much more than a data read's share a plan or a reading may take: it is one text, and a part of it says little. */
const JSON_RESULT_SHARES = 2;

/** The most of a result's room its warnings take, so they never leave none for the rows. */
const WARNINGS_DIVISOR = 4;

/**
 * One stored result for the model: the rows of a data read as lines under facts over all of them (`rowsDigest`), and
 * everything else, a plan or a reading, as the JSON it always was (`jsonDigest`). The one place a stored row becomes
 * text of a prompt, so a first look, a repeated statement and `read_result` cannot differ.
 *
 * What the provider said about its own answer (an applied tail, a defaulted container) is part of the answer: a model
 * that cannot see it reads 100 lines as the whole log. Fenced like the rows, because a provider may quote engine text
 * in one, and paid from the same share. Absent when there is none.
 */
function resultText(context: AgentToolContext, result: QueryResult, part: ResultPart): Digest {
  const { handover, operationId, label } = part;
  const fence = (body: string, about: string): string =>
    fenceUntrustedContent(body, {
      label: about,
      operationId,
      reference: handover.resultId,
      relayedBy: runAuthor(context),
    });
  const dataRead = isStatementReadOperation(operationId);
  const share = dataRead ? handover.share : JSON_RESULT_SHARES * handover.share;
  const warnings = neutraliseUntrustedMarkers((result.warnings ?? []).map((warning) => warning.message).join("\n"));
  const warned =
    warnings === ""
      ? ""
      : `\n${fence(textWithin(warnings, weightWithin(share) / WARNINGS_DIVISOR).text, `${label} warnings`)}`;
  const options: DigestOptions = {
    id: handover.resultId,
    share,
    readsMore: handover.readsMore,
    compose: (head, body) => `${head.join("\n")}\n${fence(body, `${label}, ${result.rows.length} row(s)`)}${warned}`,
    ...(part.note === undefined ? {} : { note: part.note }),
    ...(part.from === undefined ? {} : { from: part.from }),
    ...(part.rows === undefined ? {} : { rows: part.rows }),
    ...(part.columns === undefined ? {} : { columns: part.columns }),
  };
  return dataRead
    ? rowsDigest(result, {
        ...options,
        rowLimit: AGENT_WORKFLOW_BUDGETS[context.workflowType].policy.budgets.maxResultRows,
      })
    : jsonDigest(result, options);
}

/** What a stored result is called in its fence when it is shown again: the ledger does not hold the first label. */
const storedLabel = (operationId: string): string =>
  isStatementReadOperation(operationId)
    ? "read result"
    : PLAN_ESTIMATE_OPERATIONS.has(operationId)
      ? "query plan"
      : "stored result";

/**
 * The result of a step this run already completed, as the model first saw it, or null where its rows are gone. Nothing
 * is sent, so an identical statement costs the database nothing (#3886).
 */
export function heldResultText(
  context: AgentToolContext,
  artifact: AgentArtifactReference,
  name: string,
): string | null {
  const stored = context.artifacts.get(artifact.correlationId, (context.clock ?? Date.now)());
  if (stored === undefined) return null;
  const handover = { ...handoverOf(context, name), resultId: name };
  return resultText(context, stored.value, {
    handover,
    operationId: artifact.operationId,
    label: storedLabel(artifact.operationId),
    note: resultNote(context, handover, artifact),
  }).text;
}

const handoverOf = (context: AgentToolContext, correlationId: string): Required<AgentResultHandover> => ({
  resultId: correlationId,
  share: ASSUMED_RESULT_SHARE,
  readsMore: false,
  results: 0,
  ...context.handover,
});

/** The context of a step whose result, if it stores one, the model will call `resultId`. */
export const stepContext = (context: AgentToolContext, resultId: string): AgentToolContext => {
  const handover = handoverOf(context, resultId);
  return { ...context, handover: { ...handover, resultId, results: handover.results + 1 } };
};

/** What a `read_result` call asks for, or the refusal of arguments that say nothing. */
export function readResultRequest(
  context: AgentToolContext,
  input: unknown,
): { readonly kind: "asked"; readonly request: ReadResultRequest } | AgentToolUnavailable {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  const parsed = parseToolInput(readResultInput, input);
  return parsed.ok ? { kind: "asked", request: parsed.value } : unavailable("INVALID_TOOL_INPUT", parsed.problems);
}

/** The result a `read_result` call names, as the conversation's ledgers know it. */
export interface AgentReadableResult {
  readonly runId: string;
  readonly resultId: string;
  readonly artifact: AgentArtifactReference;
  readonly tool: string;
  readonly statement?: string;
}

/**
 * Another part of a stored result. Nothing is sent, so nothing is charged and no step is recorded.
 *
 * @param found What `AgentRunService.findResult` answered: a result of this conversation, null for anything else, so a
 *   result of somebody else reads as one that does not exist.
 * @returns The text for the model, and the rows it shows. An answer that shows none is a sentence about the call.
 */
export function readResultTool(
  context: AgentToolContext,
  found: AgentReadableResult | null,
  request: ReadResultRequest,
): { readonly text: string; readonly shown?: ShownRows } {
  if (found === null)
    return { text: `No result ${oneLineForPrompt(request.result).slice(0, 64)} in this conversation.` };
  const { artifact, resultId, statement, tool } = found;
  const handover = { ...handoverOf(context, artifact.correlationId), resultId };
  const stored = context.artifacts.get(artifact.correlationId, (context.clock ?? Date.now)());
  if (stored === undefined) {
    const gone = `The rows of ${resultId} are no longer held.`;
    if (statement === undefined) return { text: `${gone} They came from ${tool}.` };
    // The model's own statement, but a literal in it can be a value the model copied out of a row.
    const again = textWithin(oneLineForPrompt(statement), weightWithin(handover.share) / 2).text;
    return { text: `${gone} Run its statement again: ${again}` };
  }
  const { rows } = stored.value;
  const { from = 1 } = request;
  if (rows.length > 0 && from > rows.length) {
    return { text: `${resultId} has ${rows.length} row${rows.length === 1 ? "" : "s"}, so there is no row ${from}.` };
  }
  const every = resultColumns(stored.value);
  const columns = request.columns?.map((asked) => ({ asked, column: columnCalled(every, asked) }));
  const unknown = columns?.filter(({ column }) => column === undefined).map(({ asked }) => nameForPrompt(asked));
  if (unknown !== undefined && unknown.length > 0) {
    const refused = `${resultId} has no column ${unknown.join(", ")}. Read it without columns to see their names.`;
    return { text: textWithin(refused, weightWithin(handover.share)).text };
  }
  const { text, rowsShown } = resultText(context, stored.value, {
    handover,
    operationId: artifact.operationId,
    label: storedLabel(artifact.operationId),
    from,
    // Evidence is verified against the run that reports, so only a result of its own can be cited. An answer in text
    // may point at any result of the conversation.
    ...(found.runId === context.runId || context.answersInText === true
      ? { note: resultNote(context, handover, artifact, found.runId !== context.runId) }
      : {}),
    ...(request.rows === undefined ? {} : { rows: request.rows }),
    ...(columns === undefined ? {} : { columns: [...new Set(columns.flatMap(({ column }) => column ?? []))] }),
  });
  return { text, shown: { from, rows: rowsShown } };
}

// ============================================================================
// The audited execution seam
// ============================================================================

/**
 * Deadline refusals mapped to their audit reasons, typed as a total record so a new
 * deny code cannot reach production without a reason an operator can filter on —
 * the same mirror `DENY_REASONS` builds for policy denials. A run that stops on its
 * own deadline would otherwise leave nothing in the trail at all, because the
 * refusal happens before `executeAuditedOperation` is reached.
 *
 * DELIBERATE ASYMMETRY: the ledger refusals (`STATEMENT_ALREADY_FAILED`,
 * `REPAIR_BUDGET_EXHAUSTED`) and the two input refusals are NOT audited, and the
 * deadline ones are. The line is whether the reason is visible anywhere else. A
 * deadline refusal can end a run with no other trace, because the preceding calls
 * may all have succeeded. Every ledger refusal is preceded by the audited failure
 * that put the fingerprint in the ledger or spent the budget, so the trail already
 * records the cause and an extra line would only restate it. `MODE_HAS_NO_TOOLS`
 * and `INVALID_TOOL_INPUT` never reached a database or a policy at all. Revisit
 * this if the run service turns out to need the run's whole refusal history from
 * the audit stream rather than from the run record, which holds it either way.
 */
const DEADLINE_REASONS: Record<AgentDeadlineDenyCode, AuditReason> = {
  RUN_DEADLINE_EXCEEDED: "agent_run_deadline_exceeded",
  INSUFFICIENT_TIME_REMAINING: "agent_insufficient_time_remaining",
};

const DEADLINE_TARGET = "agent/operations/deadline";
const UNRESOLVED_OPERATION = "unresolved";

function auditDeadlineRefusal(
  context: AgentToolContext,
  actor: ExecutionActor,
  operationId: AgentOperationId,
  reasonCode: AgentDeadlineDenyCode,
): void {
  // The registry-resolved id, never the caller's string: the audited action stays a
  // closed vocabulary even though this entry point is typed.
  const resolution = context.registry.resolve(operationId);
  emitAuditEvent({
    type: "agent_operation",
    action: resolution.kind === "resolved" ? resolution.descriptor.id : UNRESOLVED_OPERATION,
    target: DEADLINE_TARGET,
    user: actorLabel(actor),
    result: "failure",
    reason: DEADLINE_REASONS[reasonCode],
  });
}

/**
 * Failures of the environment the statement RAN IN. No statement the model writes
 * fixes one, so each propagates instead of being spent as a repair attempt and
 * hidden from the caller.
 *
 * Note which classes are deliberately NOT here, because both look like they belong
 * and both would re-break the repair loop:
 *
 * - **`PermissionDeniedError`**, which a provider answers for a privilege the
 *   credential lacks (`src/lib/db/errors.ts`), such as `permission denied for table
 *   secrets`. It is routine on the least-privilege `agentUser` this programme recommends,
 *   whose per-table `SELECT` grants are what bound an agent's reads, so it is the model's
 *   first probe of an ungranted object, and reading a different table is exactly the
 *   repair that helps. A refused credential, `AuthenticationError`, stays out as it was
 *   when it also carried those refusals: it happens while connecting, a phase
 *   `runStatement` propagates whatever the class.
 * - **`QueryCancelledError`** covers an OPERATOR cancel (`pg_cancel_backend`,
 *   `canceling statement due to user request`) and stays repairable at the query
 *   phase for the same reason a `TimeoutError` is: narrowing the read is a rewrite
 *   the model can make. Since #1145 an engine's own statement timeout - the budget
 *   this layer itself installs through the engine's read-only session, which sets the
 *   timeout inside its transaction (its provider package's session module)
 *   - no longer arrives here: the provider's error mapping recognises `canceling statement
 *   due to statement timeout` BEFORE its cancellation branch and returns a
 *   `TimeoutError` (`errors.ts`), which is also repairable at this phase, so the
 *   repair loop is unchanged. Both classes stay OUT of `ENVIRONMENT_FAILURES`.
 *   FOR T7: a run cancellation must still be enforced by the run loop's own
 *   persisted state between tool calls, NOT by expecting a driver cancel to
 *   propagate out of this layer — it does not.
 *
 * HONEST LIMIT: this split is only as sharp as the provider's error classification,
 * which is SUBSTRING matching on the engine's message, and it is imprecise in BOTH
 * directions. Verified: `no such table: pooled_items` matches `pool` and arrives as
 * `PoolExhaustedError`, so a plainly repairable missing relation propagates and ends
 * the run; `Connection terminated unexpectedly` matches nothing, falls through to the
 * base class, and is offered to the model as a statement it could rewrite (bounded at
 * three attempts). Neither is a boundary failure — nothing runs that should not — and
 * neither is fixable here: the misreading happens before this layer sees the error.
 * Same root cause as backlog B4, which is where a real fix belongs.
 *
 * FOR T7, second: an error that PROPAGATES from this layer carries the driver's own
 * text unfenced, because it is an exception handed to server code rather than prompt
 * text. Anything that later renders one toward a model owes it `fenceUntrustedContent`,
 * which is otherwise applied to every engine message this module emits.
 */
const ENVIRONMENT_FAILURES = [
  ConnectionError,
  PoolExhaustedError,
  DatabaseConfigError,
  // The engine's provider package was refused when the server started (a `DatabaseConfigError` too, named for the
  // record), or this Studio opens no session on a package's engine yet.
  ProviderUnavailableError,
  PackageEngineUnsupportedError,
  // Studio refused a tree request naming a level or a kind the connection's object model does not state;
  // no statement rewrite changes the model.
  StudioObjectModelRefusal,
] as const;

/**
 * A failure the STATEMENT caused, which a rewrite may fix.
 *
 * Only ever consulted for a QUERY-phase failure; see `runStatement` for why the
 * acquisition phase needs no predicate at all.
 *
 * Classified BY EXCLUSION rather than by naming the repairable classes, and that is
 * the load-bearing part. A provider's error classification falls through to the BASE
 * `DatabaseError` (`src/lib/db/errors.ts`), so an enumeration of
 * `QueryError | TimeoutError` missed the most canonical repairable failure of all:
 * `no such table: ordrs` on one shipped engine, and another's `operator does not exist`,
 * `invalid input syntax for type …`, `function … does not exist` and `division by zero`.
 * Each of those escaped this layer as a raw throw instead of becoming a repairable
 * refusal, which killed the repair loop for exactly the errors it exists to serve.
 *
 * Exclusion also fails in the right direction as a provider's classification grows: a new
 * message pattern that lands on the base class is treated as the model's problem and
 * offered a repair, rather than crashing the run. A new ENVIRONMENT class has to be
 * added to the list above; the reflective test that walks the error module's exports
 * forces that decision to be recorded, though it cannot judge whether the recorded
 * answer is right — it says so itself.
 *
 * `ExecutionProfileError` needs no entry: it does not extend `DatabaseError` at all
 * (`src/lib/db/errors.ts`), so it is outside this predicate by construction — and it is
 * raised during acquisition, which propagates everything anyway.
 */
function isStatementFailure(error: unknown): error is DatabaseError {
  return error instanceof DatabaseError && !ENVIRONMENT_FAILURES.some((kind) => error instanceof kind);
}

/**
 * Opens the read-only statement session and runs the one statement the pipeline allowed.
 *
 * The open sits INSIDE this callback deliberately: `executeAuditedOperation`
 * only invokes it on a plain allow, so a denial, an approval requirement, a deadline
 * refusal and a ledger refusal all leave the connection pool untouched. The cost is
 * that an open failure is accounted as one executed statement and audited as
 * `agent_execution_failed` even though nothing ran — a statement out of
 * `maxStatementsPerRun` spent on a misconfiguration. That is the right trade and
 * should not be "fixed" by opening earlier: opening before the decision would
 * open a pool for every denied call, which is exactly what the spy-provider
 * invariant exists to forbid.
 *
 * The statement goes through `runReadOnlyExecute`, the host core's read-only execute on a
 * read-only statement session, which refuses an answer past the run's row or byte budget and
 * stops waiting at its statement timeout, in the sentences the providers raise, so an
 * over-budget answer is a repairable database error that reaches neither a row mapper nor the
 * model.
 *
 * The drive has no signal of its own, so the statement's caller is a signal that never aborts,
 * made for this call (`driveCaller`): a statement that ended is its deadline's, never the caller
 * leaving.
 *
 * The statement is sent on the package's read-only statement session (`packageStatements`), opened through the
 * engine's record, whose open the factory refuses by name for every engine it opens none for. A package's failure of
 * the statement reaches the repair loop as a `QueryError` in the words its record grants (`packageStatementFailure` in
 * src/lib/api/package-errors.ts).
 */
async function runStatement(
  context: AgentToolContext,
  validatedInput: unknown,
  budget: ExecutionBudget,
  phase: { statementSent: boolean },
  holdUntilSettled: AuditedInvocation["holdUntilSettled"],
  argument: AgentStatementArgument,
  mode?: ReadOnlyStatementMode,
): Promise<QueryResult> {
  const target = await packageStatements(context, runEngine(context));
  const sql = (validatedInput as Readonly<Record<string, string>>)[argument];
  // Set immediately before the statement leaves, and never reset. This flag is the
  // whole phase discriminator: anything that threw while we were still connecting
  // cannot be a statement the model could repair, whatever class it carries, so the
  // caller propagates it without consulting `isStatementFailure` at all. That is what
  // separates a wrong agent credential from `permission denied for table secrets`
  // without inspecting message text.
  phase.statementSent = true;
  // Through the host core's read-only execute, which holds the provider's answer to the rows, bytes and time this run
  // handed out, so an over-budget answer is refused before any of it is mapped or rendered. A stopped call keeps this
  // execution counted until it settles, also when the time refusal answered the run first.
  return runReadOnlyExecute(target, {
    type: context.connection.type,
    statement: sql,
    budget: readOnlyBudgetFor(context, budget),
    ...(mode === undefined ? {} : { mode }),
    caller: driveCaller(),
    route: AGENT_STATEMENT_ROUTE,
    holdUntilSettled,
  });
}

/** The route a statement's late failure is logged under. */
const AGENT_STATEMENT_ROUTE = "agent/statement";

/**
 * The statements target of `engine`'s read-only statement session, a provider package's, which the run's statements
 * are sent on. A failed open sent nothing: Studio's refusal is answered as Studio's own, and the package's own failure
 * as a not-sent error of the kind it raised or else a not-sent
 * `ConnectionError`, logged once (`packageFailureAnswer`).
 */
async function packageStatements(context: AgentToolContext, engine: EngineRecord): Promise<ReadOnlyStatementTarget> {
  try {
    return (await context.sessions.readOnlyStatements()).statements;
  } catch (error) {
    throw packageFailureAnswer(engine, "open", error, runTextScrub(context), AGENT_STATEMENT_ROUTE);
  }
}

/**
 * Runs one canonical operation for this run, with every gate in front of it.
 *
 * Order matters and is the cheapest-and-most-certain first: the mode (no state to
 * read), the repair ledger (in-memory), the run deadline (a clock reading), then the
 * policy pipeline. Nothing acquires a provider until the pipeline has allowed the
 * call, so a refusal at any of these stages leaves the database untouched.
 */
export async function executeAgentOperation(
  context: AgentToolContext,
  request: AgentOperationRequest,
): Promise<AgentToolOutcome> {
  const argument = request.argument ?? "sql";
  return runAuditedAgentCall(context, {
    operationId: request.operationId,
    // The statement IS the identity of a SQL call: two calls sending the same text
    // are the same call however the model worded its way to them.
    fingerprintSource: request.sql,
    fingerprintLanguage: statementFamilyOf(context.statementLanguage),
    ...(request.composed === undefined ? {} : { composedByServer: true }),
    input: { [argument]: request.sql, ...(request.composed === undefined ? {} : { composed: request.composed }) },
    ...(request.label === undefined ? {} : { label: request.label }),
    ...(request.target === undefined ? {} : { target: request.target }),
    ...(request.grounding === undefined ? {} : { grounding: request.grounding }),
    ...(request.resultLimits === undefined ? {} : { resultLimits: request.resultLimits }),
    invoke: (validatedInput, budget, phase, holdUntilSettled) => {
      const answered = runStatement(context, validatedInput, budget, phase, holdUntilSettled, argument, request.mode);
      const { mapRows } = request;
      return mapRows === undefined ? answered : answered.then((result) => withMappedRows(result, mapRows));
    },
  });
}

/**
 * `result` with the rows `mapRows` turns its rows into, the columns and the count those rows carry, and no text of a
 * cell they replace.
 */
function withMappedRows(
  result: QueryResult,
  mapRows: (rows: readonly Record<string, unknown>[]) => AgentCatalogRows,
): QueryResult {
  const mapped = mapRows(result.rows);
  return {
    ...withoutJsonTexts(result),
    rows: [...mapped.rows],
    fields: [...mapped.fields],
    rowCount: mapped.rows.length,
  };
}

/** The row mapper of `dialect`'s catalog read for one kind, or undefined where its statement answers the rows itself. */
function catalogRowMapper(
  dialect: string,
  kind: AgentCatalogKind,
): ((rows: readonly Record<string, unknown>[]) => AgentCatalogRows) | undefined {
  // Supplied: every caller has already composed this dialect's catalog statement, which refuses an unsupported one.
  const { mapRows } = engineServerDialect(dialect).catalogRead as AgentCatalogRead;
  return mapRows === undefined ? undefined : (rows) => mapRows(kind, rows);
}

/**
 * What one audited agent call needs, whatever KIND of call it is.
 *
 * The two paths differ in three things and nothing else: what identifies the call to
 * the repair ledger, what `input` the pipeline validates against the descriptor, and
 * what the invoke callback does. Everything that makes the call safe — the mode
 * check, the ledger, the deadline admission and its audited refusal, the budget
 * clamp, the audited execution, the artifact — is written once here, because a
 * second copy of a gate order is a second thing that can be got wrong quietly.
 */
export interface AuditedAgentCall {
  readonly operationId: AgentOperationId;
  /** Canonical text this call is identified by in the repair ledger. */
  readonly fingerprintSource: string;
  /**
   * The language `fingerprintSource` is written in, set by statement calls only. A curated call leaves it unset and
   * keeps the SQL fingerprint of its own `operations:...` or `objects:...` key, which is no statement in any language.
   */
  readonly fingerprintLanguage?: AgentStatementLanguageId;
  /**
   * Set when the call carries the server's admission of the statement it composed. The ledger then keys the call
   * apart from every model statement, so a model's refused copy of the same text never blocks the server's own read,
   * and the model's copy stays refused as before.
   */
  readonly composedByServer?: true;
  /** The input the DESCRIPTOR validates. `{sql}` or `{statement}` for a statement, the selector for a curated read. */
  readonly input: unknown;
  readonly label?: string;
  readonly target?: { readonly catalog?: string; readonly schema?: string };
  /** The server's own grounding read. See `AgentOperationRequest.grounding`. */
  readonly grounding?: boolean;
  /** Which limits the answer is held to. See `AgentOperationRequest.resultLimits`. */
  readonly resultLimits?: AgentResultLimits;
  /**
   * A statement this call sends that its descriptor's input does not carry, set by the operations-profile statistics
   * read alone: it is audited under `db.schema.read`, whose input is empty, and sends a composed statement through
   * the provider's plain `query`, on the host core's composed statement session (`runComposedStatement`). The statement
   * is validated with `agentQueryReadSqlInput`, the input contract `sql.query.read` applies, before the pipeline is
   * consulted, and a refusal is the pipeline's own input denial (`refuseAuditedInput`): audited, answered and recorded
   * in the repair ledger as one, with nothing acquired, charged or sent.
   */
  readonly guardedStatement?: { readonly sql: string; readonly composed?: ComposedStatementAdmission };
  readonly invoke: (
    validatedInput: unknown,
    budget: ExecutionBudget,
    phase: { statementSent: boolean },
    holdUntilSettled: AuditedInvocation["holdUntilSettled"],
  ) => Promise<QueryResult>;
}

/**
 * A curated reading the run decided not to keep, raised from inside the invoke
 * callback because that is the only place the answer is known.
 *
 * A sentinel rather than a return value: `executeAuditedOperation` owns the callback's
 * result type, and there is no seam for a second outcome. Caught by the one catch
 * below and turned into the typed `reading-refused` refusal — the call was made and
 * the audit records an execution, so the step settles like every other reach that
 * happened.
 */
export class AgentCuratedReadError extends Error {
  constructor(
    readonly reasonCode: AgentReadingDenyCode,
    /** The sentence the model reads, where this reading's advice differs from the generic one. */
    readonly modelText?: string,
  ) {
    super(reasonCode);
    this.name = "AgentCuratedReadError";
  }
}

/**
 * The columns a table actually has, for the largest family of database refusal there is.
 *
 * Roughly eighty of 368 `database-error` refusals are a column that is not there — `no such
 * column: salary.dept_no`, `employee.dept_no`, `d.dept_name`. The engine says which name failed
 * and never which names would have worked, and this process is holding exactly that:
 * `heldSnapshotForConnection` keeps the inventory for the connection the statement ran against.
 *
 * The identifier is extracted from the untrusted message and used ONLY as a lookup key. What
 * goes back is column names read out of our own snapshot, so no fragment of the engine's text
 * returns as though this server had verified it.
 *
 * A qualifier that matches no table produces nothing rather than a guess. It is usually the
 * table and sometimes an alias, and resolving an alias would need the statement's FROM clause;
 * inventing a mapping is worse than saying nothing.
 */
function columnsThatExist(message: string, connection: EngineConnection): string | undefined {
  // The LAST two segments, because the engine names the column as the statement wrote it and a
  // statement usually writes an alias in front: `e.dept_emp.dept_no` is alias, table, column, and
  // taking the first two would look up "e" and find nothing. Measured — the only database error
  // this fix could have answered in a whole sweep had that shape, and the first version missed it.
  const qualified = /no such column:\s*(?:\w+\.)*?(\w+)\.(\w+)\s*$/i.exec(message.trim());
  const snapshot = heldSnapshotForConnection(
    connectionIdentity(connection, servedEngineRecord(connection.type).connection.agentIdentityFields),
  );
  if (snapshot === null) return undefined;
  /*
    The column named with NO table in front of it, which is what a model writes most of the time.

    The qualified form is what this function was built for and it leaves the commonest shape
    unanswered: `no such column: dept_name`. Measured 2026-09-23 on `granite4:3b` - two drafts in
    one run, `dept_name` then `dept_no`, both bare, both answered with the engine's four words and
    nothing else; the run then offered its table profile as the answer and was refused 121 times
    across the sweep. That cell, data-analysis 0/5, is the only one between that model and 30/30.

    With no qualifier there is no table whose columns to list, so what is named is WHERE the column
    lives. That is the half that moves a model anyway - a join it can write, rather than a fact
    about a table it did not ask about. A name that is nowhere in the inventory produces nothing:
    saying "no table has it" is true and leads nowhere, and the inventory is already in the prompt.
  */
  if (qualified === null) {
    const bare = /no such column:\s*(\w+)\s*$/i.exec(message.trim());
    if (bare === null) return undefined;
    const [, missing] = bare;
    const holders = snapshot.objects
      .filter((entry) => entry.columns.some((column) => column.name.toLowerCase() === missing.toLowerCase()))
      .slice(0, 6)
      .map((entry) => nameForPrompt(entry.name));
    if (holders.length === 0) return undefined;
    return `${missing} is in ${holders.join(", ")} — join through one of those, or qualify it.`;
  }
  const [, qualifier, missing] = qualified;
  // The inventory names a table as the engine qualifies it - `public.engineering` on
  // a schema-qualifying engine - while the error names it as the statement wrote it, usually bare. So the last
  // segment is compared as well, which is what makes the two spellings meet.
  const wanted = qualifier.toLowerCase();
  const table = snapshot.objects.find((entry) => {
    const name = entry.name.toLowerCase();
    return name === wanted || name.split(".").at(-1) === wanted;
  });
  /*
    A qualifier that is an ALIAS still gets the half of the answer that does not need it.

    This returned nothing here, on the reasoning that resolving `e` to `employee` needs the FROM
    clause and inventing a mapping is worse than silence. The silence is worse. Measured
    2026-09-23 on `granite4:3b`: told where a bare `dept_name` lived, it rewrote the statement
    with the right join and hit `no such column: e.dept_no` — then sent the identical statement
    three more times, because that refusal carried nothing. Its columns cannot be listed without
    knowing the table; WHERE the column lives needs no alias at all, and that is the half a model
    can act on.
  */
  if (table === undefined || table.columns.length === 0) {
    const holders = snapshot.objects
      .filter((entry) => entry.columns.some((column) => column.name.toLowerCase() === missing.toLowerCase()))
      .slice(0, 6)
      .map((entry) => nameForPrompt(entry.name));
    return holders.length === 0
      ? undefined
      : `${missing} is in ${holders.join(", ")} — "${qualifier}" is not one of them.`;
  }
  // Bounded: a wide table's whole column list would bury the sentence that carries it.
  const named = table.columns.slice(0, 12).map((column) => nameForPrompt(column.name));
  /*
    And WHERE the column it wanted actually lives, when the inventory has it elsewhere.
    Measured: one model asked for `department.emp_no` twice in one run, having been told after
    the first that department has dept_no and dept_name. Naming what a table holds does not
    answer a model looking for a join key — `emp_no` exists, in dept_emp, employee, salary and
    title — and the whole inventory is already in hand.
  */
  const elsewhere = snapshot.objects
    .filter(
      (entry) => entry !== table && entry.columns.some((column) => column.name.toLowerCase() === missing.toLowerCase()),
    )
    .slice(0, 6)
    .map((entry) => nameForPrompt(entry.name));
  const found = elsewhere.length === 0 ? "" : ` ${missing} is in ${elsewhere.join(", ")} — join through one of those.`;
  return `${quoteIdentifierForPrompt(table.name)} has no ${missing}. Its columns are ${named.join(", ")}.${found}`;
}

/**
 * The other two things this layer can say about a failed statement.
 *
 * Split from `columnsThatExist` because the CLASS is decided separately from the sentence, and
 * only that one earns the free class — see the call site. Both branches here are a rewrite the
 * model has to author: a narrower query, or a different way of asking for the catalog. The
 * inventory branch is not, which is the whole distinction.
 *
 * Takes no connection: neither branch reads our own state, which is why neither can be free. The row
 * branch is decided by the failure's error kind, a row budget refusal of the provider's or of Studio's
 * own, and names the bound that refusal's own sentence states (`rowBudgetIn`), never the run's row
 * budget: a provider may refuse at a lower bound of its own (a time-series engine's cell cut, a search engine's
 * result limit), and a LIMIT it refuses again costs another repair attempt. A row budget refusal whose
 * sentence states no bound gets no row advice, since no LIMIT is known to pass. The catalog branch is
 * derived from the engine's message and from the engine this connection IS.
 *
 * The row-budget sentence is the statement language's own, since the way to ask for fewer rows is
 * written in that language. The catalog branch is the language's own too, and only SQL has one (its pack's
 * `catalogAdvice`): a foreign catalog is a SQL mistake.
 */
/** What the model reads after the run's read allowance refused a read, in this server's own voice. */
const READ_ALLOWANCE_ADVICE =
  "That read was refused by this server before it was sent; the database was not asked. This run cannot pay for a read that large: ask for a smaller one that fits what is left, or answer from what you have already read.";

const REFUSED_BEFORE_SEND_ADVICE =
  "That statement was refused by the provider above before it was sent; the database was not asked, so this is not a database error. Draft a statement that does not do what the refusal names, or answer from what you have already read.";

function otherStatementAdvice(
  kind: ErrorKind,
  message: string,
  engine: string,
  statement: string,
  language: AgentStatementLanguageId,
): string | undefined {
  const rowBudget = rowBudgetIn(kind, message);
  if (rowBudget !== undefined) return languageServer(language).rowCapAdvice(statement, String(rowBudget.allowed));
  if (kind === "row-budget-refusal" || kind === "studio-row-budget-refusal") return undefined;
  return languageServerPack(language).catalogAdvice?.(message, engine);
}

/**
 * The error kind of a refused tool outcome's failure, from its ledger refusal's record: `undefined` for any other
 * outcome, and for a `database-error` refusal that carries no record.
 */
export function refusedErrorKind(outcome: AgentToolOutcome): ErrorKind | undefined {
  if (outcome.kind !== "refused" || outcome.refusal.class !== "database-error") return undefined;
  return outcome.refusal.record?.kind;
}

/** Whether the statement guard refuses a call's guarded statement; a call with none has nothing to refuse. */
function guardRefuses(statement: AuditedAgentCall["guardedStatement"]): boolean {
  if (statement === undefined) return false;
  const input = statement.composed === undefined ? { sql: statement.sql } : statement;
  return !agentQueryReadSqlInput.safeParse(input).success;
}

/**
 * The key `call` is held under in the run's repair ledger. A statement fingerprint is a bare digest, so the prefix puts
 * a call carrying the server's admission where no model statement can land.
 */
function repairLedgerKey(call: AuditedAgentCall, statementFingerprint: string): string {
  return call.composedByServer === true ? `composed:${statementFingerprint}` : statementFingerprint;
}

/**
 * Settles once the run has no live execution, or once the time the run has left has passed, whichever comes first.
 * A run's execution outlives the call that made it only while a provider call it holds still runs.
 */
async function untilRunIdle(context: AgentToolContext): Promise<void> {
  if (context.tracker.usage(context.runId).activeExecutions === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, context.deadline.remainingMs());
  });
  try {
    await Promise.race([context.tracker.whenIdle(context.runId), outOfTime]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runAuditedAgentCall(
  context: AgentToolContext,
  call: AuditedAgentCall,
): Promise<AgentToolOutcome> {
  // Outside agent mode only a grounding read passes, and the flag is set by nothing
  // the model can reach: `selectAgentTools` still hands a planning run an empty tool
  // set, so no dispatch of a model's tool call ever arrives here with it.
  if (context.mode !== "agent" && call.grounding !== true) return unavailable("MODE_HAS_NO_TOOLS");

  const fingerprint = repairLedgerKey(
    call,
    languageServer(call.fingerprintLanguage ?? CURATED_CALL_LANGUAGE).fingerprint(call.fingerprintSource),
  );
  const repairAdmission = context.repairs.admit(fingerprint);
  if (!repairAdmission.admitted) return unavailable(repairAdmission.reasonCode);

  const actor: ExecutionActor = { sessionId: context.actor.sessionId, role: context.actor.role, mode: "agent" };

  // A read this run stopped waiting for at its timeout keeps the run's one execution live until its provider call
  // settles (`holdUntilSettled` in `executeAuditedOperation`). The loop is sequential, so the next call waits for that
  // call, as a run waits on its statement, within the time the run has left; the deadline admission below then reads
  // what the wait cost.
  await untilRunIdle(context);

  // The ceilings this run is bounded by, chosen by its OWN persisted workflow. Read
  // once here so that the deadline admission, the clamp and the denial text a model
  // reads can never come from three different rows.
  const forServer = call.resultLimits === "catalog";
  const { policy: modelPolicy } = AGENT_WORKFLOW_BUDGETS[context.workflowType];
  const workflowPolicy = forServer ? catalogReadPolicy(modelPolicy) : modelPolicy;

  const admission = context.deadline.admit({
    statementTimeoutMs: workflowPolicy.budgets.statementTimeoutMs,
    minimumMs: AGENT_MINIMUM_CALL_MS,
  });
  if (!admission.admitted) {
    auditDeadlineRefusal(context, actor, call.operationId, admission.reasonCode);
    const refusal = unavailable(admission.reasonCode);
    return context.answersInText === true ? { ...refusal, modelText: OUT_OF_TIME[admission.reasonCode] } : refusal;
  }

  // The clamp: the pipeline's own `effectiveBudget` becomes the clamped one, so the
  // execution profile cannot be handed a timeout larger than the run has left.
  const policy: ExecutionPolicy = {
    ...workflowPolicy,
    budgets: { ...workflowPolicy.budgets, statementTimeoutMs: admission.statementTimeoutMs },
  };

  // Which phase the invoke callback reached, read only on the failure path. A plain
  // mutable holder rather than a return value: the callback's result is the pipeline's
  // to shape, and on a throw there is no result to carry this in.
  const phase = { statementSent: false };

  /*
    What the tracker had charged this run BEFORE this execution, so a refusal below can
    say what this one cost it (#512).

    Read off the tracker rather than measured here with `context.clock`. The figure the
    meter owes a user is the one the ENFORCER charged against `maxTotalRunMs`, and a
    second measurement of the same span is a second number that can disagree with it —
    which is already the defect B13 records for the completed path, where the entry
    carries the engine's own elapsed time and the tracker charges the span around the
    whole call.

    A delta over a running total is only unambiguous while one execution of a run can
    be in flight, and it is: every agent workflow's budget freezes
    `maxConcurrentExecutions: 1` (`execution-policy.ts`, gated for every workflow by
    "runs one statement at a time: the loop is sequential"), and the policy pipeline
    DENIES a second call while `activeExecutions` has reached that ceiling, so no
    sibling can reach `endExecution` inside this span. `endRun` cannot land in it
    either — it refuses while an execution is live. Raise that ceiling above 1 and this
    delta becomes a sum over whatever settled alongside; read the tracker per execution
    then, rather than around the call. That premise is pinned by "a sibling execution's
    charge lands in the failed statement's span, which only maxConcurrentExecutions: 1
    rules out" (`tests/unit/lib/agent/tools.test.ts`), and the division of labour inside
    it is worth knowing before editing it: the body DEMONSTRATES the misattribution —
    charging the tracker from inside a failing execution and showing the 500 ms land on
    this figure — while what FAILS when the ceiling is raised is a value assertion over
    every workflow's budget, carrying that demonstration as its failure message. Under
    `maxConcurrentExecutions: 2` the arithmetic still passes, because the body charges the
    sibling directly and bypasses the policy gate; the message is what tells whoever
    raised it where to look.

    The named successor, for when this delta stops being worth defending:
    `executeAuditedOperation` already computes the failed execution's own charge and
    throws it away with the error. Carrying it — a module-level `WeakMap<object, number>`
    in `execution.ts` plus an exported reader, consulted here instead of subtracting —
    makes the figure correct under ANY concurrency, covers the `AgentCuratedReadError`
    site below as well, and retires the premise rather than asserting it, all without
    mutating the error object the "rethrown untouched" contract protects.
  */
  const chargedBeforeMs = context.tracker.usage(context.runId).totalElapsedMs;

  const evaluation = {
    registry: context.registry,
    policy,
    actor,
    scope: context.scope,
    request: {
      operationId: call.operationId,
      target: { connectionId: context.scope.connectionId, ...call.target },
      input: call.input,
    },
    capabilities: context.capabilities,
  };

  // Every provider text this call can carry to the ledger or the prompt passes core's scrub of the connection's
  // credential first (src/lib/db/operations/provider-text.ts).
  const scrub = runTextScrub(context);
  let outcome: Awaited<ReturnType<typeof executeAuditedOperation<QueryResult>>>;
  try {
    outcome = guardRefuses(call.guardedStatement)
      ? refuseAuditedInput(evaluation)
      : await executeAuditedOperation<QueryResult>(
          evaluation,
          {
            runId: context.runId,
            tracker: context.tracker,
            artifacts: context.artifacts,
            clock: context.clock,
          },
          // Scrubbed here, before the pipeline stores the result: the artifact store, the artifact route and the model
          // text all read the scrubbed warnings from this one place.
          async ({ validatedInput, budget, holdUntilSettled }) =>
            withScrubbedWarnings(scrub, await call.invoke(validatedInput, budget, phase, holdUntilSettled)),
        );
  } catch (error) {
    // A curated reading the run chose not to keep. First, because it is a decision
    // this layer made about a call that DID happen — not an environment failure and
    // not a statement the model could repair.
    //
    // It settles the step as a REFUSAL rather than leaving it unattempted, and that is
    // the whole reason it is not an `unavailable` code: by the time it is raised the
    // pipeline has allowed the call, `beginExecution` has run, one statement of the
    // run's budget is spent and an `agent_operation` execution event is on the audit
    // stream — and for `READING_OVER_BUDGET` the provider method has actually run and
    // returned rows. A ledger that recorded that as "nothing was attempted" would tell
    // a resumed run, in the server's own voice, something the audit trail contradicts.
    //
    // The failure is recorded so the identical reading is not asked for twice, and it
    // costs no repair attempt: no rewording of the request would change the answer.
    if (error instanceof AgentCuratedReadError) {
      context.repairs.recordFailure(fingerprint, "reading-refused");
      return {
        kind: "refused",
        // The duration goes on this variant for the same reason the class exists: the
        // execution was charged, and for `READING_OVER_BUDGET` the provider method
        // actually ran and returned rows. A ledger that recorded the statement and not
        // its cost would under-report a spend the tracker made.
        refusal: {
          class: "reading-refused",
          reasonCode: error.reasonCode,
          elapsedMs: context.tracker.usage(context.runId).totalElapsedMs - chargedBeforeMs,
        },
        // Studio's own words, or the reading's declared words for a declared reading, which the raiser hands in and
        // the manifest validator held to the text rule: nothing an engine wrote is in this sentence, so it is not
        // fenced. A declared code is never read from Studio's record, since its raiser always hands its words.
        modelText: error.modelText ?? READING_REFUSAL_TEXT[error.reasonCode],
      };
    }
    // The phase gate comes FIRST and is unconditional. A failure raised before the
    // statement was sent — a wrong credential, an unreachable host, a refused
    // execution profile, or anything the pipeline itself threw — is the environment's,
    // so it propagates whatever class it carries and costs no repair attempt.
    if (!phase.statementSent || !isStatementFailure(error)) throw error;
    /*
      Whether this server could tell the model what would have worked, decided BEFORE the ledger
      is told — because the answer changes what the failure costs.

      Five `lfm2:24b` data-analysis runs, driven together: every one spent its three attempts on
      `no such column`, and not one produced a successful read. The run read in full had the
      CORRECT statement as its fourth, refused before it reached the database. The advice added
      earlier today is what makes those retries converge — the model went from repeating one
      spelling to trying three and landing on the right one — and each convergent step was being
      charged as though it were a guess.

      The COST and the SENTENCE are deliberately two different decisions, and reading one off the
      other is what made the class too wide. Only the inventory branch is free: there the server
      held the answer, handed it over, and the next statement applies a correction it dictated.
      `otherStatementAdvice`'s two branches — the row budget, the foreign catalog — are advice
      about a REWRITE the model still has to author, and a rewrite is exactly what the budget of
      three exists to bound. A row-budget overrun in particular is the most expensive failure a run
      can produce: the statement ran to completion at the engine and returned rows before it blew
      the cap, and making it cheaper is not a correction anyone dictated.

      So `columns` decides the cost, and the advice the model reads is still whichever of the three
      applies. `columnsThatExist` is computed once and used for both rather than called twice.
    */
    // The failure's text, scrubbed once: every later reader (the ledger, the advice, the prompt) reads this, never
    // `error.message`, so a credential the provider's text carried reaches none of them.
    const message = scrubProviderText(scrub, error.message);
    // Refused before it was sent (a provider's own fence, or the run's read allowance), so the database never saw the
    // statement: it is not fenced as the database's words, and the refusal records it as not sent and who refused it.
    // The read allowance is this server's own sentence, said in its voice; a provider's refusal is the provider's
    // text, fenced naming the provider. A sent statement whose answer this server refused by its own row, byte or time
    // budget is this server's sentence too, said in its voice and recorded as Studio's; any other failure of a sent
    // statement is the database's text, fenced naming the provider that relayed it. Each one of the model's costs a
    // repair attempt, because the repair is a statement the model has to author.
    // The failure's class as its error record, built with the same scrub: the row advice and the ledger decide what
    // the failure is by it, never by `message`, which stays beside it for the model's repair.
    const record = errorRecord(scrub, error);
    const notSent = error instanceof RefusedBeforeSendError;
    const studioRefused = isStudioRefusal(error);
    const columns = notSent || forServer ? undefined : columnsThatExist(message, context.connection);
    // No advice on a catalog read of the server's own: the model wrote no statement it could correct or narrow.
    const advice = forServer
      ? undefined
      : notSent
        ? studioRefused
          ? READ_ALLOWANCE_ADVICE
          : REFUSED_BEFORE_SEND_ADVICE
        : (columns ??
          otherStatementAdvice(
            record.kind,
            message,
            context.connection.type,
            call.fingerprintSource,
            call.fingerprintLanguage ?? CURATED_CALL_LANGUAGE,
          ));
    const answered = columns !== undefined;
    context.repairs.recordFailure(
      fingerprint,
      forServer ? "grounding-error" : answered ? "database-error-answered" : "database-error",
    );
    return {
      kind: "refused",
      // `elapsedMs` is the tracker's own charge for this failed execution, recorded so
      // the meter folded from the ledger cannot sit below the bound being enforced
      // (#512). It is data, unlike `message`, which is the engine's text and is fenced
      // wherever it re-enters a prompt.
      refusal: {
        class: "database-error",
        statementFingerprint: fingerprint,
        message,
        elapsedMs: context.tracker.usage(context.runId).totalElapsedMs - chargedBeforeMs,
        // Recorded rather than left to be inferred: whether the inventory was in hand decides what
        // this failure cost, and it depends on a process-wide cache a run cannot see. See the
        // field's own note in `types.ts`.
        answered,
        ...(notSent
          ? { sent: false as const, refusedBy: studioRefused ? ("studio" as const) : ("provider" as const) }
          : studioRefused
            ? { refusedBy: "studio" as const }
            : {}),
        // Closed fields only, so a failure whose text was withheld still records its kind, code and outcome.
        record,
      },
      // The engine's own words: untrusted, so fenced. The fingerprint stands in for
      // a correlation id, which a failed execution never produced.
      //
      // The advice follows OUTSIDE the fence, because it is this server's sentence and not the
      // engine's: putting it inside would attribute our instruction to the database.
      modelText: [
        studioRefused
          ? message
          : notSent
            ? fenceProviderText(message, {
                label: "refusal before sending",
                operationId: call.operationId,
                reference: fingerprint,
                author: runAuthor(context),
              })
            : fenceUntrustedContent(message, {
                label: "database error",
                operationId: call.operationId,
                reference: fingerprint,
                relayedBy: runAuthor(context),
              }),
        // EVERY model, unlike the worked examples three tools below. Those are a whole call built
        // from the run's own ledger and long enough to crowd a small model's turn, so they stay
        // behind a lever a measurement opened. This is one sentence naming columns the operator's
        // own database has, and it went to two of sixteen models for as long as it existed —
        // `lfm2:24b` lost data-analysis 0/5 drafting `employee.dept_no`, being told only that no
        // such column exists, reading the schema, and drafting it again. Nothing about that is
        // particular to the model.
        //
        // The value computed above, not a second call: the same answer decides what this failure
        // COSTS, and the sentence and the cost disagreeing would be a bug nobody could see.
        advice ?? "",
      ]
        .filter((part) => part.length > 0)
        .join("\n"),
    };
  }

  if (outcome.kind === "denied") {
    const { decision } = outcome;
    if (decision.kind === "deny") {
      context.repairs.recordFailure(fingerprint, "policy-denied");
      return {
        kind: "refused",
        refusal: { class: "policy-denied", reasonCode: decision.reasonCode },
        modelText: denialText(decision.reasonCode, policy.version, call.fingerprintLanguage ?? CURATED_CALL_LANGUAGE),
      };
    }
    context.repairs.recordFailure(fingerprint, "approval-required");
    return {
      kind: "refused",
      refusal: { class: "approval-required", operationId: decision.operationId },
      modelText: approvalText(decision.operationId),
    };
  }

  const { result } = outcome;
  // NOTE for whatever renders a run: `summary.columnNames` is engine-supplied text
  // and is NOT fenced — it is a durable record field, not prompt text. Anything that
  // later puts an artifact summary INTO a prompt owes it the same fence the rows get.
  const artifact: AgentArtifactReference = {
    correlationId: outcome.correlationId,
    runId: context.runId,
    operationId: outcome.decision.operationId,
    summary: {
      rowCount: result.rowCount,
      // Copied: the durable reference must not alias a provider's own array.
      columnNames: [...result.fields],
      elapsedMs: result.executionTime,
    },
  };
  const handover = handoverOf(context, artifact.correlationId);
  // How to cite the result is said in the server's own voice before the fence (#350). This is the moment the name
  // changes hands, and it is where the model needs the form: the live runs that failed were HOLDING the id and still
  // never produced the object, so naming an id is demonstrably not the same as saying how to cite it. The name is the
  // server's own, so nothing untrusted is spliced into this sentence.
  const note = resultNote(context, handover, artifact);
  // A catalog read's rows go to the server alone, so they are not rendered into a text of up to 16 MiB nobody reads.
  if (forServer) return { kind: "completed", artifact, modelText: note };
  const { text, rowsShown } = resultText(context, result, {
    handover,
    operationId: artifact.operationId,
    label: call.label ?? "result",
    note,
  });
  return { kind: "completed", artifact, modelText: text, rowsShown };
}

// ============================================================================
// The four tools
// ============================================================================

/** Trimmed, but a blank stays blank so the composer refuses it rather than ignoring it. */
function normalizeSelector(input: {
  readonly kind?: AgentCatalogKind;
  readonly schema?: string;
  readonly table?: string;
}) {
  return {
    ...(input.kind === undefined ? {} : { kind: input.kind }),
    ...(input.schema === undefined ? {} : { schema: input.schema.trim() }),
    ...(input.table === undefined ? {} : { table: input.table.trim() }),
  };
}

/** What each inventory is called in the untrusted-content header the model reads. */
const CATALOG_LABELS: Readonly<Record<AgentCatalogKind, string>> = Object.freeze({
  columns: "schema inventory",
  relations: "foreign-key inventory",
  indexes: "index inventory",
  // The word "estimated" is part of the label rather than of the surrounding prose
  // because this header is what the model reads the rows under: every number below
  // it is the engine's own estimate, which may be stale or absent entirely.
  // `catalogSelectorSchema` does not offer this kind to the model — the statistics
  // read is composed server-side while a run establishes its context — so the label
  // is here to keep the record total, not because a tool call can reach it today.
  statistics: "estimated statistics inventory",
});

/**
 * Parses a tool's arguments against the schema the tool DECLARES, so the declaration
 * is load-bearing rather than advisory.
 *
 * A caller is expected to have validated already — an SDK enforces the declared
 * schema before invoking a tool — but "expected to" is not a guarantee, and these
 * arguments originate from a model. Without this, a non-string selector reached
 * `.trim()` and left the tool as a raw `TypeError` instead of a typed outcome. The
 * failure returns the same `INVALID_TOOL_INPUT` as a composition refusal: from the
 * model's side both mean "these arguments cannot become a statement".
 */
export function parseToolInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
  /**
   * Tools whose own refusal this run would meet if it followed the order, so the order is not
   * offered. See `TOOL_OWNING_FIELD` and the comment on the clause it changes.
   */
  wouldRefuse?: ReadonlySet<string>,
): { ok: true; value: T } | { ok: false; problems: string } {
  const parsed = schema.safeParse(input);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, problems: describeIssues(parsed.error.issues, input, wouldRefuse) };
}

/**
 * The TYPE that arrived where a type was expected, read off the arguments the tool was handed.
 *
 * The other half of a comparison this layer was only ever stating one side of, and by a wide
 * margin the largest single refusal measured here. Across twelve hours of sweeps `compose_report`
 * was declined 1530 times and ONE issue is 1110 of them — `claims: expected array` — with models
 * from three vendors sending the same bytes again after reading it. They are not ignoring the
 * message: a model that serialized `claims` as a JSON STRING agrees with "expected array", because
 * what it sent IS an array as far as it can tell. Nothing in the sentence contradicts it.
 *
 * Bounded by the rule the message already carries and stated in `describeIssues`: what crosses
 * over is server-authored — the path, and the type or rule — and never the VALUE. A type is
 * structural in exactly the way a field name is. `string` is not the model's text; it is the
 * shape of it, which is the thing the model got wrong and the one thing it was not told.
 *
 * Read from the input rather than from the issue because Zod 4 no longer carries `received`.
 * `null` is named as itself: `typeof null` is `object`, which would send a model looking for a
 * field it did not omit.
 */
function arrivedAt(input: unknown, path: readonly PropertyKey[]): string {
  let value: unknown = input;
  for (const key of path) {
    if (value === null || typeof value !== "object") return "nothing";
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  if (value === null) return "null";
  if (value === undefined) return "nothing";
  return Array.isArray(value) ? "array" : typeof value;
}

/**
 * The failing fields of a refused call, in this layer's own words.
 *
 * The largest measured shortfall on this project is `no-report` — 51 runs, about half of
 * every loss — and the wire recording of a `qwen3:8b` run shows it from the inside. The
 * model called `compose_report`, was told "The arguments did not match the shape this tool
 * declares", called it again unchanged, was told the same sentence, and did that for
 * THIRTY-SEVEN turns until the run ended having reported nothing. Another model's
 * `data-analysis` run spent 14 of its 42 turns the same way.
 *
 * The sentence is true and unusable: it names no field, so there is nothing in it to act
 * on. Zod knows the path that failed and what was expected there, and this layer was
 * throwing that away.
 *
 * What crosses over is server-authored — the path, and the type or rule that was expected —
 * and never the VALUE the model sent, which is the rule `composedSqlOutcome` states for the
 * same reason: a refusal quoting model text back inside a server sentence makes the
 * ledger's provenance unreadable. Field names are structural, not content, and naming them
 * is the whole point.
 *
 * Three at most, because a model that got the shape wrong is not helped by a fourth, and a
 * long list read as prose is how a refusal becomes another wall.
 */
/**
 * The tool each field belongs to, for a surplus key that is misfiled rather than stray.
 *
 * Measured 2026-09-17 on `granite4-3b`, one cell short of the whole model. Its analyze cell lost
 * 5/5, every loss `report-composed` with `no-answer`, and the captured arguments show a run that
 * had both halves of the answer and filed one on the wrong tool:
 *
 *     present_answer   {"artifact": "bfe7ca93-..."}
 *     compose_report   {"claims": [...], "presentation": {"kind": "table"}}
 *
 * Six refusals of the first for a missing `presentation`, three of the second CARRYING it. What the
 * server said to the second was `the arguments object: remove presentation`, so the model removed
 * the only presentation it ever composed, and the run was then scored for not having one.
 *
 * `remove` stays the right word for a key that belongs nowhere. For a key that is a field of
 * another tool this run holds, the true sentence is where it goes — and only the sentence: moving
 * a half-call from one tool to another would be the server making a call the model never made.
 */
const TOOL_OWNING_FIELD: Readonly<Record<string, string>> = Object.freeze({
  claims: "compose_report",
  presentation: "present_answer",
  artifact: "present_answer",
  change: "recommend_change",
  statement: "recommend_change",
  rationale: "recommend_change",
  recommendations: "recommend_change",
  before: "compare_plans",
  after: "compare_plans",
});

/**
 * The `source` each evidence field belongs to, for a citation sent under the wrong branch.
 *
 * `evidenceSchema` is a discriminated union on `source`, so a model holding an artifact id that
 * declares `context-snapshot` is validated against the snapshot branch: it is told its
 * `correlationId` is surplus and a `fingerprint` is missing. Both halves are true of that branch
 * and neither is the remedy, which is to name the branch the field it sent belongs to.
 *
 * Measured 2026-10-09 on `gemma4:e2b` investigation: 101 refusals in one five-run cell, all this
 * mistake, the cell at 0/5 with two runs spending seven minutes re-sending the same call. The same
 * refusal appears in `laguna-xs-2.1:latest` and `devstral-small-2:24b`. It is the shape
 * `TOOL_OWNING_FIELD` already answers one level up: the server can see which branch was meant
 * because the key is in the input, and `remove` is the one instruction that loses it.
 */
const EVIDENCE_SOURCE_OWNING_FIELD: Readonly<Record<string, string>> = Object.freeze({
  correlationId: "artifact",
  fingerprint: "context-snapshot",
});

/** The field the OTHER branch requires, so the half-truth about it can be dropped. */
const EVIDENCE_SIBLING_FIELD: Readonly<Record<string, string>> = Object.freeze({
  correlationId: "fingerprint",
  fingerprint: "correlationId",
});

function describeIssues(
  issues: readonly z.core.$ZodIssue[],
  input: unknown,
  wouldRefuse: ReadonlySet<string> = new Set(),
): string {
  const renames = renamesAmong(issues, input);
  const renamedTo = new Set(renames.values());
  // A citation under the wrong branch: the path of every evidence object that sent one branch's
  // field, mapped to that field, so the sibling's "expected string, received nothing" can be
  // dropped where it would contradict the instruction being given.
  const misbranched = new Map<string, string>();
  for (const issue of issues) {
    if (issue.code !== "unrecognized_keys") continue;
    for (const key of issue.keys) {
      if (EVIDENCE_SOURCE_OWNING_FIELD[key] !== undefined) misbranched.set(issue.path.join("."), key);
    }
  }
  const named = [
    ...[...renames].map(([from, to]) => `rename ${from} to ${to}`),
    ...issues.flatMap((issue) => {
      const where = issue.path.length === 0 ? "the arguments object" : issue.path.join(".");
      // Both halves of a rename are dropped here rather than filtered out of `issues` above,
      // because an `unrecognized_keys` issue can carry keys a rename did not claim and those
      // still have to be named.
      if (issue.code === "invalid_type" && issue.path.length === 1 && renamedTo.has(String(issue.path[0]))) return [];
      if (issue.code === "unrecognized_keys") {
        const surplus = issue.keys.filter((key) => !renames.has(key));
        if (surplus.length === 0) return [];
        // A key this tool does not take but a SIBLING does is not surplus, it is misfiled, and
        // `remove` is the one instruction that loses it. See `TOOL_OWNING_FIELD`.
        const misfiled = surplus.flatMap((key) => {
          const owner = TOOL_OWNING_FIELD[key];
          /*
            THE ORDER, not just the destination.

            `send it there` was measured on `qwen2.5:3b-instruct` data-analysis, 2026-10-05:
            FIFTY-FIVE refusals in one five-run cell, every one this exact sentence, the model
            re-sending the same call each time until the runs ended having reported nothing. The
            cell scored 0/5.

            Reading the whole message explains the loop. The wrapper says `Correct them and call
            the tool again`; this clause said `send it there`. Those are two different
            instructions about two different tools, in one sentence, and the model followed the
            first - correctly, by its own lights. A destination is not a sequence.

            So the clause now carries the sequence, which is the only part that was missing: the
            other call, first, and this one again without the field. It stays outside
            `refusalExamples` under the rule `present_answer` already follows one layer down - a
            whole worked call crowds a small model's turn, a short concrete value does not, and
            being told a field lives `somewhere` is not the same instruction as being told what
            to call.
          */
          if (owner === undefined) return [];
          /*
            THE ORDER IS ONLY AN INSTRUCTION WHERE THE OTHER CALL CAN SUCCEED.

            The sentence above was measured as a fix and shipped as one. It is now the single most
            frequent refusal in the ledger - 382 deliveries, beside 188
            `present_answer: ANSWER_NOT_A_DATA_READ`, and the two numbers are one loop. A run that
            has drafted no read holds nothing presentable, so the tool it is sent to refuses it, and
            it returns here with the same argument. `granite4:1b` analyze lost its one failing run
            to FIFTY refusals on 2026-10-11 while its passing runs finished in under ninety seconds.

            This tool does not need the field. Where the run could satisfy the other call the order
            stands; where it could not, the only move that ends the loop is to drop the field, and
            saying so is the difference between an instruction and a wall.
          */
          return wouldRefuse.has(owner)
            ? [
                `${key} is not an argument of this tool and this run has nothing ${owner} would accept — call this tool again without it`,
              ]
            : [`${key} belongs to ${owner} — call ${owner} with it first, then call this tool again without it`];
        });
        // A key that belongs to the OTHER BRANCH of this union is not surplus either: the model
        // sent the right id under the wrong `source`, and `remove` loses the id. See
        // `EVIDENCE_SOURCE_OWNING_FIELD`.
        const misbranchedHere = surplus.flatMap((key) => {
          const source = EVIDENCE_SOURCE_OWNING_FIELD[key];
          return source === undefined
            ? []
            : [`${where}: ${key} belongs to source "${source}" — set source to "${source}" and keep ${key}`];
        });
        const strays = surplus.filter(
          (key) => TOOL_OWNING_FIELD[key] === undefined && EVIDENCE_SOURCE_OWNING_FIELD[key] === undefined,
        );
        return [
          ...misfiled,
          ...misbranchedHere,
          ...(strays.length === 0 ? [] : [`${where}: remove ${strays.join(", ")}`]),
        ];
      }
      // The sibling branch's required field, where the model sent this branch's: naming it would
      // contradict the instruction above, which tells the model to keep what it sent.
      if (issue.code === "invalid_type" && issue.path.length > 0) {
        const parent = issue.path.slice(0, -1).join(".");
        const sent = misbranched.get(parent);
        if (sent !== undefined && EVIDENCE_SIBLING_FIELD[sent] === String(issue.path.at(-1))) return [];
      }
      return [describeIssue(issue, where, input)];
    }),
  ].slice(0, 3);
  return `the fields that did not match — ${named.join("; ")}`;
}

/**
 * The pairs of issues that are one mistake wearing two names.
 *
 * A model that sends `artifact_id` where the schema says `artifact` is refused twice over:
 * the field is missing AND a field is surplus. Both sentences are true, neither says they
 * are the same field, and the value the model sent was never wrong — only the key was. What
 * it reads is that something is absent and something is extra, and the repair that suggests
 * itself is to send the extra field again with more of it. That is the loop every other
 * refusal in this file exists to end, arriving by a route none of them cover.
 *
 * Measured on `llama3.1:8b`, the most-pulled tool-capable model on Ollama: five analyze runs,
 * `present_answer` declined in every one, never once on the value it carried. `artifact_id`
 * is not an exotic guess — it is what the field is called in most APIs that have one.
 *
 * A near miss and nothing looser: the two names have to be the same word once punctuation and
 * case are set aside, one of them possibly carrying an affix the other does not. Anything
 * broader would start pairing fields that are genuinely different, and a confident rename to
 * the WRONG field is worse than the two sentences it replaced.
 *
 * The rule the message is bounded by is untouched. Both names are keys — the model's and the
 * schema's — which are structural exactly as a path is, and the value never crosses over.
 */
function renamesAmong(issues: readonly z.core.$ZodIssue[], input: unknown): ReadonlyMap<string, string> {
  const absent = issues.flatMap((issue) =>
    issue.code === "invalid_type" && issue.path.length === 1 && arrivedAt(input, issue.path) === "nothing"
      ? [String(issue.path[0])]
      : [],
  );
  const surplus = issues.flatMap((issue) => (issue.code === "unrecognized_keys" ? issue.keys : []));
  const bare = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  const pairs = new Map<string, string>();
  for (const key of surplus) {
    // First match wins and each side is claimed once, so two surplus keys cannot both rename
    // onto one absent field and leave the model choosing between them.
    const match = absent.find(
      (name) =>
        !new Set(pairs.values()).has(name) && (bare(key).includes(bare(name)) || bare(name).includes(bare(key))),
    );
    if (match !== undefined && !pairs.has(key)) pairs.set(key, match);
  }
  return pairs;
}

/** One issue in this layer's words; see `describeIssues`, which owns the rules. */
function describeIssue(issue: z.core.$ZodIssue, where: string, input: unknown): string {
  if (issue.code === "invalid_type") {
    const arrived = arrivedAt(input, issue.path);
    /*
      THE TWO BIGGEST REFUSAL LOOPS IN THE LEDGER, and both were type reports.

      Counted 2026-10-09 across the sweep: `claims.N.evidence: expected array, received nothing`
      140 times and `expected array, received object` 127 times - 267 refusals, in the cell that is
      unlocked on fifteen of the sixteen rows in the candidate table. `cogito:3b` was refused thirty
      times in ONE optimize cell, `qwen3.5:0.8b` twenty-two, `gemma4:e2b` a hundred and one, and
      what those cells record as their loss is `model-timeout` with `no-report`: the consequence of
      spending a deadline re-sending a call nobody told them how to fix.

      Naming the types is not naming the move. A model that sent one citation where a list of one
      belongs needs to be told to wrap what it sent; a model that sent nothing needs to be told the
      field is required, which "received nothing" reports without saying. Both remedies are in hand
      at the point of refusal, which is the rule this file already turns on one branch down - a
      closed set gets its values, a refused call gets a worked example, a misfiled field gets the
      order of the two calls.
    */
    if (issue.expected === "array" && arrived !== "nothing")
      return `${where}: expected array, received one ${arrived} — wrap it in an array: [ the value you sent ]`;
    if (arrived === "nothing") return `${where}: expected ${issue.expected}, received nothing — this field is required`;
    return `${where}: expected ${issue.expected}, received ${arrived}`;
  }
  /*
      A closed set is named, because "invalid value" was not something a model could act on.

      One evaluated model was refused `recommend_change` thirty-two times in one run on this
      issue alone — one field, the same sentence every time, until the deadline. Zod reports
      one code here for two different mistakes, an absent field and a value outside the set,
      so neither the model nor a reader of the ledger could tell which; and the two words it
      did get back never included the only two words that would have worked.

      Naming what WOULD have worked is the move this whole effort turns on — the worked
      example does it, the citable-id list does it — and a closed set is its cheapest case:
      the permitted values are in the schema, already in hand at the point of refusal.
    */
  // The bare code, "too big", names no size that would have worked.
  if (issue.code === "too_big") {
    const unit = issue.origin === "array" ? " entries" : issue.origin === "string" ? " characters" : "";
    return `${where}: at most ${issue.maximum}${unit}`;
  }
  if (issue.code === "invalid_value") return `${where}: expected one of ${issue.values.join(", ")}`;
  /*
      A custom issue carries its sentence, because a declared field's rule is written as one: a curated reading's or a
      recommendation card's rationale rule (src/lib/db/operations/declared-reading.ts), a card's DNS label leaf
      refused in the SDK's sentence (src/lib/agent/languages/declared-card.ts), and a request field's refusal in
      its language's declared sentence. Each is Studio's, the SDK's or the language's own words and quotes no value, so it is
      named as it is; the bare code told a model nothing it could act on.
    */
  if (issue.code === "custom") return `${where}: ${issue.message}`;
  /*
      A DISCRIMINATED union lands here, and it is deliberately left alone.

      `claims.0.evidence.2.source: invalid union` looks like the same fault as the two cases above
      — a refusal printing a code instead of what would have worked — and it was read that way
      after `granite4.1:3b` lost two of five assessments to three refusals each. It is not.
      `invalidEvidenceInput` appends `AGENT_EVIDENCE_CONTRACT` to every refusal this path gives,
      so the model has already been handed both arms by name in the same message; the test above
      pins that. Zod reports no branch errors for a discriminated union whose discriminant matched
      nothing, so there is nothing here to read them from either.

      What is genuinely worse for the LEDGER — `detail` carrying the bare code while the model got
      the full sentence — is a reporting gap, not a blocked run, and pretending otherwise would
      have put dead code in front of a model that was never short of the answer.
    */
  return `${where}: ${issue.code.replaceAll("_", " ")}`;
}

/**
 * Turns a composition refusal into a tool outcome.
 *
 * Only the closed reason CODE reaches the model, never the composer's message: that
 * message interpolates the selector the model supplied, and echoing model text back
 * inside a server-authored sentence is the habit that makes provenance unreadable.
 */
function composedSqlOutcome(error: unknown): AgentToolOutcome {
  if (error instanceof AgentComposedSqlError) return unavailable("INVALID_TOOL_INPUT", error.reasonCode);
  throw error;
}

/**
 * The provider object read overran the time this call was granted.
 *
 * A sentinel rather than a refusal code, for the same reason `AgentCuratedReadError`
 * is one: `executeAuditedOperation` owns the invoke callback's result type and there
 * is no seam for a second outcome. It is raised INSIDE the callback, propagates
 * through the audited pipeline untouched — it is not a `DatabaseError`, so the phase
 * gate rethrows it rather than offering the model a repair — and is caught by the one
 * function below.
 */
class AgentSchemaReadTimeout extends Error {
  constructor(readonly grantedMs: number) {
    super(`the provider object read did not answer within ${grantedMs}ms`);
    this.name = "AgentSchemaReadTimeout";
  }
}

/**
 * The inventory an object-surface read produced: what was listed, what the kinds MEAN,
 * and whether it is all of it.
 *
 * `kinds` carries more than the provider's `ObjectKindSpec` because three facts that decide
 * whether the model is being told the truth are not on the spec: `sampledFrom`, which
 * makes every count and listing of that kind a FLOOR, `derivedGroupings`, which says
 * the rows are groupings this server derived rather than objects anybody named, and
 * `unavailable`, which says the kind could not be read at all, so none of it is listed
 * (#1089 4.7).
 */
export type AgentObjectInventoryRead =
  | {
      readonly kind: "completed";
      readonly inventory: AgentInventory;
      /**
       * The container the session is in, where the walk could say (#789).
       *
       * Beside the inventory rather than on it, because it is a fact about the READ and
       * not about what was read: it breaks a tie in `context-snapshot.ts`'s join and is
       * not part of the snapshot the run reasons over or fingerprints.
       */
      readonly defaultContainer?: readonly string[];
    }
  /** This engine declares no object kinds, so there is nothing to tag and nothing was read. */
  | { readonly kind: "unsupported" }
  /** `errorKind`: the kind of the failure that refused the read, when a database error's record names one. */
  | { readonly kind: "unavailable"; readonly modelText: string; readonly errorKind?: ErrorKind }
  | { readonly kind: "timed-out"; readonly grantedMs: number };

/**
 * Whether a run's object-inventory grounding is taken under the execution profile its statements are sent under: an
 * agent-mode run of a workflow that sends statements, on an engine whose statement language is its own (a command-line
 * or a document language). Such a run is refused at its grounding exactly where its first statement would be. A run
 * on an engine whose dialect states a catalog capture, a provider package's, grounds through the composed catalog
 * (its dialect's `catalogCapture`), under the read-only profile already; the other SQL
 * engines ground through `readObjectInventoryForGrounding` under the operations profile, which refuses only what their
 * own read-only open refuses, such as one engine's privileged principal (#1744's D345). Plan mode and the operations
 * workflow send no statement of the model's and ground under the operations profile.
 */
export function groundsUnderExecutionProfile(context: AgentToolContext): boolean {
  return context.mode === "agent" && context.workflowType !== "operations" && context.statementLanguage !== undefined;
}

/**
 * Whether this run's grounding STATEMENTS are sent under the execution profile: its object inventory is
 * (`groundsUnderExecutionProfile`), or its dialect grounds through the composed catalog (its dialect's
 * `catalogCapture`, a provider package's), whose statements are sent under the read-only profile
 * in every mode. The statistics read follows
 * it (`readStatisticsForGrounding`), so a run that grounds under the operations profile never acquires the read-only
 * one: that acquisition runs the engine's own read-only open, which refuses a login that can write and may send a
 * write probe to find out, on a run that is documented to run no statement of the user's and to write nothing.
 */
function groundingStatementsUnderExecutionProfile(context: AgentToolContext): boolean {
  return (
    groundsUnderExecutionProfile(context) ||
    engineServerDialect(context.connection.type).catalogCapture !== "unsupported"
  );
}

/**
 * The engine's own OBJECT inventory, taken by the server while it grounds a run (#789).
 *
 * The third grounding reading, beside the composed catalog and the provider schema
 * inspection, and the one that answers a question neither of the other two can: WHAT KIND
 * each entry is. A composed `information_schema.columns` read returns a view's columns
 * beside a table's with nothing to tell them apart, and `getSchema()` answers one flat
 * list on every engine, so a run was handed a view, a materialized view, a key-value
 * engine's key grouping and an analytics engine's datasource under one word. #414 measured what a model does with
 * that.
 *
 * TAKEN ON THE PROVIDER GROUNDING PATH ONLY, which is what makes the profile below the right
 * one (#789 fix round 2). The walk reaches the four curated provider methods, and each sends
 * its catalog statement through `provider.query`: nothing routes them through `queryReadOnly`,
 * so no read-only transaction can contain them. That matches the path that grounds through
 * the flat provider inspection this replaced took exactly - that whole grounding was a curated
 * call under this same profile - and it does not match a dialect that supplies a `catalogCapture`, where every
 * statement of the run arrives inside `BEGIN READ ONLY` and this read would have been the one
 * that left it.
 *
 * The dialects that do not take it are NOT the dialects without kinds (#789 fix round 3). A
 * composed path composes the kind as well: its statement selects the engine's own word for the
 * relation and `context-snapshot.ts` maps that onto the id the provider declares, so an engine
 * whose dialect states a catalog capture is kinded without a provider call and without leaving the envelope.
 * `context-snapshot.ts` is where both halves of that are written, beside the two paths it
 * chooses between.
 *
 * It costs ONE statement out of the run's budget, which is a charge for the READING rather
 * than a measure of its traffic: inside that one statement the walk issues a
 * `listContainers` per container level, a `countObjects` per container and a `listObjects`
 * per container-and-kind pair, up to the pair bound below. It is charged and audited
 * exactly like the other two, under the same `db.schema.read` descriptor: it is a schema read, an operator
 * denying that descriptor means to deny this too, and a second canonical descriptor for
 * the same fact would let the two be governed apart by accident. Its fingerprint source
 * differs from the schema read's, so the repair ledger does not read the two as one
 * attempt.
 *
 * IT READS COLUMNS TOO, and that is what makes it the WHOLE grounding on these engines rather
 * than half of it. Columns used to come from a second, flat reading (`getSchema()`) joined onto
 * this one by qualified NAME, which cost an object its columns whenever its name contained a dot
 * and matched nothing at all on an engine whose flat name and object path disagree. The flat
 * reading is gone, and `describeObjects` answers a whole container-and-kind folder in ONE round
 * trip, so the columns arrive with the identity and are joined on the PATH, which both halves
 * spell the same way because both came from the same call. The N+1 that got `includeColumns`
 * removed from the inventory route was one `describeObject` PER OBJECT; this is one call per
 * PAIR, bounded by the same pair limit the listing already obeys.
 *
 * `countObjects` is called per container before any listing, which is one extra provider
 * call per container and pays for itself twice: a kind the engine answers `{ count: 0 }`
 * for is not listed at all, and a kind whose count is SAMPLED is marked, which is the only
 * way this read can know its own listing is a floor. `listObjects` reports no bound of its
 * own, so without the count a key-value keyspace listing bounded by a 1,000-key `SCAN` would
 * reach the model as the whole keyspace.
 *
 * ONE PART'S FAILURE COSTS THAT PART (#3377). A read of the walk below its top-level listing that the package refused or
 * failed, by the rule `unreadPartRule` states, is recorded on the inventory as an unread part with its reason, and the
 * walk goes on with the rest: a principal the agent is told to use may lack one grant the walk reads under, or a
 * configured catalog may not load, and either used to leave the run with no inventory at all. The whole read fails, in
 * the first failure's own sentence and audited as a failure, only where the walk read nothing; any other failure ends
 * it as before.
 */
export async function readObjectInventoryForGrounding(context: AgentToolContext): Promise<AgentObjectInventoryRead> {
  // The kinds the object surface enumerates: a kind only the Keys panel enumerates is declared and
  // never walked, so no key name reaches the capture (#1089 3.4).
  const declared = enumerableKinds(context.capabilities);
  // Asked before anything is acquired, charged or audited: an engine that declares no
  // kinds has nothing to answer, and spending a statement to be told so would charge
  // every run on such an engine for a reading that cannot exist.
  if (declared.length === 0) return { kind: "unsupported" };

  const engine = runEngine(context);
  const scrub = runTextScrub(context);
  // One record of the walk's package failures, so each is logged once, and every value the package's tree function
  // raised, so only those are answered as the package's (`recordingRaised`).
  const answers = packageAnswers(engine, scrub, OBJECT_INVENTORY_ROUTE);
  const raised = new Map<unknown, ObjectRead>();
  let inventory: AgentInventory = { objects: [], kinds: [] };
  let defaultContainer: readonly string[] | undefined;
  let outcome: AgentToolOutcome;
  try {
    outcome = await runAuditedAgentCall(context, {
      operationId: "db.schema.read",
      fingerprintSource: `objects:${context.connection.id}`,
      input: {},
      label: "provider object inventory",
      grounding: true,
      invoke: async (_validatedInput, budget, phase, holdUntilSettled) => {
        // The boot order is read first, so a walk before the host core's install is refused by name before the walk's
        // bridged session is built, which reads the provider's capabilities, and before a package's session opens.
        hostCore();
        const target = await groundingTreeTarget(context, engine, answers, raised);
        const startedAtMs = context.clock?.() ?? Date.now();
        // THE HONEST LIMIT, stated because the alternative reading of this deadline is wrong: no
        // provider member here takes a budget, so what the walk's one deadline, the time its call
        // was granted, bounds is THE RUN and not the database. Every read is a host core tree call
        // under it (`grantedObjectTree`); the read in flight at the deadline is not cancelled and
        // counts against the run's concurrency until it settles, and the walk sends no further read.
        const tree = grantedObjectTree(target, {
          deadline: Date.now() + budget.statementTimeoutMs,
          timeRefusal: () => new AgentSchemaReadTimeout(budget.statementTimeoutMs),
          route: OBJECT_INVENTORY_ROUTE,
          holdUntilSettled,
        });
        phase.statementSent = true;

        try {
          const walked = await walkObjectInventory(
            tree,
            context.capabilities,
            declared,
            { scrub, ownWords: engine.grants.ownWords, route: OBJECT_INVENTORY_ROUTE },
            unreadPartRule(answers, raised, scrub),
          );
          inventory = walked.inventory;
          defaultContainer = walked.defaultContainer;
        } catch (error) {
          if (error instanceof AgentSchemaReadTimeout) throw error;
          // A failure a package's own tree function raised is answered by its record and logged once; any other is
          // Studio's own, answered as raised (`packageFailureAnswer`). An answer the walk's part rule already gave
          // (`unreadPartRule`) ends the walk as it is, logged once there.
          throw asReadingFailure(
            raisedByTreeRead(raised, error) && !answers.logged(error) ? answers.answer("tree read", error) : error,
          );
        }

        // The projection is one row per object naming its kind, so the artifact a claim
        // cites shows the same kinds the prompt was given rather than a bare name list.
        const rows = inventory.objects.map((object) => ({
          object: object.name,
          kind: object.kind ?? "",
        }));
        return {
          rows,
          fields: ["object", "kind"],
          rowCount: rows.length,
          executionTime: (context.clock?.() ?? Date.now()) - startedAtMs,
        };
      },
    });
  } catch (error) {
    if (error instanceof AgentSchemaReadTimeout) return { kind: "timed-out", grantedMs: error.grantedMs };
    throw error;
  }

  if (outcome.kind !== "completed") {
    const errorKind = refusedErrorKind(outcome);
    return errorKind === undefined
      ? { kind: "unavailable", modelText: outcome.modelText }
      : { kind: "unavailable", modelText: outcome.modelText, errorKind };
  }
  return defaultContainer === undefined
    ? { kind: "completed", inventory }
    : { kind: "completed", inventory, defaultContainer };
}

/**
 * The tree target the grounding walk reads `engine`, a provider package's engine, on: its read-only sessions open as the seed's agent credential where the
 * connection states one, and refuse by name, before the package opens, one the record's grant does not take
 * (`agentSessionConnection` in src/lib/db/factory.ts). A statement-sending
 * run grounds on the read-only statement session its statements are sent through, its own boundary
 * (`context.sessions.readOnlyStatements()`), whose opener refuses by name every engine it opens none for; a plan-mode
 * or operations run on its read-only metadata session (`context.sessions.metadataTree()`), the session MCP's
 * `inspect_schema` reads, opened under the read-only policy that does not send the model's statements, never the tree
 * routes'. A failed open is answered by the record (`answers`): Studio's
 * refusal as raised, so the drive ends a statement-sending run before its first model turn, and the package's own
 * failure as a not-sent error of the kind it raised or else a not-sent `ConnectionError`, logged once, so the capture
 * is unavailable and the plan run goes on. The target holds the run's read allowance (`TreeTarget.readAllowance`), so
 * each tree call of the walk hands the package the host's service over the run's ledger, and a charge past it is the
 * ledger's refusal,
 * answered in Studio's sentence. The target records every value the session's tree function raises in `raised`, named
 * by the read that raised it, so the walk answers only those as the package's.
 */
async function groundingTreeTarget(
  context: AgentToolContext,
  engine: EngineRecord,
  answers: PackageAnswers,
  raised: Map<unknown, ObjectRead>,
): Promise<TreeTarget> {
  let target: TreeTarget;
  try {
    target = groundsUnderExecutionProfile(context)
      ? (await context.sessions.readOnlyStatements()).tree
      : await context.sessions.metadataTree();
  } catch (error) {
    throw answers.answer("open", error);
  }
  // The run's read allowance, which each tree call of the walk hands the package as the host's service over it.
  const charged = context.readAllowance === undefined ? target : { ...target, readAllowance: context.readAllowance };
  return recordingRaised(charged, raised);
}

/**
 * The walk itself: every container, every kind the object surface enumerates, under both bounds.
 *
 * `declared` is `enumerableKinds()` and never `declaredKinds()`: a kind only the Keys panel
 * enumerates is declared so its Source tab and edit resolve, and walking it would put one entry per
 * key in the capture and in plan mode's prompt (#1089 3.4, E13).
 *
 * Written as one flat pair loop for the reason the route states: two nested loops need a
 * label to leave both, and a check in the outer one re-enters for every later container.
 * The counts are taken first because they decide which pairs are worth listing at all.
 *
 * A kind whose COUNT was refused is still listed. A refusal to count is not a refusal to
 * list, because on more than one engine the count is an aggregate over a catalog the listing
 * does not need, and skipping it would drop objects the engine would have named, which is the
 * absence this epic exists to prevent. A kind the engine counted as zero is skipped,
 * because that IS the engine's answer and listing it would cost a round trip to be told
 * the same thing.
 *
 * THE ONE EXCEPTION is a kind that declares `countIsListing` (`kindCountIsListing()`, #1089 4.7):
 * its count and its listing are one read, so a refused count IS a refused listing, and listing it
 * anyway would only meet the same refusal. For such a kind the walk
 * sends no listing and carries the provider's sentence as the kind's `unavailable`, which
 * `inventoryNotes` in `context-snapshot.ts` tells the run; a kind that declares nothing is listed
 * exactly as before.
 *
 * A read below the top-level listing that the package raised a failure of one part for (`part`, the rule
 * `unreadPartRule` states) costs that part, recorded in `unreadParts`: a failed count costs its container, which is
 * not listed, since the count is the package's one answer about it; a failed listing costs that kind in that
 * container; a failed bulk description costs the folder's columns and indexes, and its objects are kept by the names
 * the listing answered. Where no read answered what the inventory holds (a listing, or a count the walk keeps without a
 * listing: a kind counted as none, or one whose names are withheld), the walk throws Studio's answer of the first
 * failure, so a reading of nothing fails as it always did. Any other failure ends the walk.
 */
async function walkObjectInventory(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
  declared: readonly ObjectKindView[],
  words: ProviderWords,
  part: PartFailure,
): Promise<{ readonly inventory: AgentInventory; readonly defaultContainer?: readonly string[] }> {
  // The walk's first read, where the engine declares a container level (U189): a provider whose inventory is
  // configuration the connection lacks lists no container and says why on that top-level listing, and that empty
  // answer is no answer about what the engine holds. Every kind then carries the provider's sentence as
  // `unavailable`, the note a refused kind already has, and `context-snapshot.ts` says nothing was listed.
  const top = await topLevelListing(tree, capabilities);
  const needs = top.needsConfiguration;
  if (needs !== undefined) {
    return {
      inventory: {
        objects: [],
        kinds: declared.map((spec) =>
          inventoryKind(spec, capabilities, { unavailable: providerSentence(words, needs) }),
        ),
      },
    };
  }

  // A provider that declares a session-default walk scope is read in its session-default container and the ones it
  // names; the rest are counted, and a parent the scope reads nothing below whose listing failed is named, so the
  // inventory can say what it did not read.
  const unread: UnreadParts = { part, named: [], notNamed: 0 };
  const grounding = await enumerateGroundingContainers(tree, capabilities, unread, top.containers);
  const { unlistedParents, unlistedParentsNotNamed } = grounding;
  const scoped = scopeGroundingContainers(grounding.enumeration, capabilities.agentWalkScope, grounding.parentDefault);
  const enumeration = scoped.enumeration;
  const { containers, defaultContainer } = enumeration;
  // A container that names its kinds is walked for those alone: asking it for another would meet the
  // provider's refusal of a request the model does not state.
  const kindsOf = kindsByContainer(enumeration);
  const sampledFrom = new Map<string, string>();
  /** The provider's sentence for each `countIsListing` kind whose count was refused, never listed. */
  const unavailable = new Map<string, string>();
  /** What each kind whose names are withheld counted, summed over the containers read; none of it is listed. */
  const withheld = new Map<string, number>();
  /** The kinds whose names are withheld that some container read answered no count for. */
  const withheldUncounted = new Set<string>();
  const objects: AgentInventoryObject[] = [];
  let truncated: AgentInventory["truncated"];
  // The deepest level's words, because the scope keeps or skips containers at that level, and an unread part of a
  // container is named by them.
  const level = capabilities.containerLevels?.[containerDepth(capabilities) - 1];
  const at = (container: readonly string[]): AgentUnreadPartAddress =>
    level === undefined ? {} : { container: container.join("."), containerLabel: level.label };
  /**
   * Whether some read answered what the inventory holds: a listing, or a count the walk takes as the answer without
   * listing, a kind counted as none or one whose names are withheld. A count of a kind that is then listed holds
   * nothing of its own where that listing fails.
   */
  let answered = false;

  let pairs = 0;
  for (const container of containers) {
    let counts: Awaited<ReturnType<GrantedObjectTree["countObjects"]>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
      counts = await tree.countObjects(container);
    } catch (error) {
      recordUnreadPart(unread, error, { read: "count", ...at(container) });
      continue;
    }
    for (const spec of applicableKinds(declared, kindsOf.get(JSON.stringify(container)))) {
      const count = Object.hasOwn(counts, spec.id) ? counts[spec.id] : undefined;
      if (count !== undefined && !isCountUnavailable(count) && count.count === 0) {
        answered = true;
        continue;
      }
      // A kind whose names are withheld is counted and never listed, so no name of it reaches a model.
      if (kindNamesWithheld(spec)) {
        if (count === undefined) withheldUncounted.add(spec.id);
        else if (isCountUnavailable(count)) unavailable.set(spec.id, providerSentence(words, count.unavailable));
        else {
          answered = true;
          withheld.set(spec.id, (withheld.get(spec.id) ?? 0) + count.count);
          if (isCountSampled(count)) sampledFrom.set(spec.id, providerSentence(words, count.sampledFrom));
        }
        continue;
      }
      // The exception the docblock names: the refusal this count met is the refusal the listing
      // would meet, so no listing is sent and the sentence travels on the kind (#1089 4.7).
      if (count !== undefined && isCountUnavailable(count) && kindCountIsListing(capabilities, spec.id)) {
        unavailable.set(spec.id, providerSentence(words, count.unavailable));
        continue;
      }
      if (count !== undefined && isCountSampled(count)) {
        sampledFrom.set(spec.id, providerSentence(words, count.sampledFrom));
      }
      if (pairs >= INVENTORY_PAIR_LIMIT) {
        truncated = { limit: INVENTORY_PAIR_LIMIT, reason: PAIR_TRUNCATION_REASON };
        break;
      }
      pairs += 1;
      let answer: readonly DatabaseObject[];
      try {
        // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
        answer = await tree.listObjects(container, spec.id);
      } catch (error) {
        recordUnreadPart(unread, error, { read: "list", ...at(container), kind: spec.id });
        continue;
      }
      answered = true;
      const listed: DatabaseObject[] = [];
      for (const object of answer) {
        if (objects.length + listed.length >= INVENTORY_LIMIT) {
          // Overwrites a pair-limit reason where both bit, the same way the route resolves
          // it: the object limit is the one a reader can see reflected in what they hold.
          truncated = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON };
          break;
        }
        listed.push(object);
      }

      // One bulk read for the whole folder, bounded by what is left of the object budget, and
      // only where the folder held something: describing a pair that named nothing would buy a
      // round trip for an empty answer.
      let details: readonly ObjectDetail[] = [];
      if (listed.length > 0) {
        let batch: Awaited<ReturnType<GrantedObjectTree["describeObjects"]>> | undefined;
        try {
          // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
          batch = await tree.describeObjects(container, spec.id, listed.length);
        } catch (error) {
          // The names the listing answered are kept, with no detail, as a folder the provider bounded before it
          // reached them is: the part records that their columns and indexes were not read.
          recordUnreadPart(unread, error, { read: "describeMany", ...at(container), kind: spec.id });
        }
        if (batch !== undefined) {
          details = batch.details;
          // The provider's own bound in the provider's own words. Reported even when the listing
          // fitted, because a complete list of objects whose columns were cut is still an
          // incomplete reading, and a model told otherwise reads a missing column as an absent one.
          if (batch.truncated !== undefined) {
            truncated = { limit: batch.truncated.limit, reason: providerSentence(words, batch.truncated.reason) };
          }
        }
      }
      const byPath = new Map(details.map((detail) => [pathKey(detail.path), detail]));
      for (const object of listed) {
        const detail = byPath.get(pathKey(object.path));
        objects.push({
          path: object.path,
          name: object.name,
          kind: object.kind,
          // Empty rather than absent where the folder answered no detail for this object, which
          // is a true reading on both of its arms: a kind that has no columns at all, and a
          // bulk read the provider bounded before it reached this object. Neither may be shown
          // to a model as a column list that was read and found empty, which is why `truncated`
          // above travels with the inventory.
          // A column the engine only inferred from sampled data is named by the data, so it never enters the
          // inventory a model is grounded on.
          columns: machineColumns(detail?.columns ?? []),
          // A refused index read carries the provider's sentence, read under the record's grant of its words like every
          // other provider sentence here (`providerSentence`).
          indexes: isIndexesUnavailable(detail?.indexes)
            ? { unavailable: providerSentence(words, detail.indexes.unavailable) }
            : (detail?.indexes ?? []),
          foreignKeys: detail?.foreignKeys ?? [],
          // `rowCount` and `sizeBytes` are deliberately NOT carried, and the reason is the
          // fingerprint: a snapshot's identity is over the schema, so a row estimate on it
          // would change identity every time somebody inserted a row, and a resumed run
          // could no longer tell whether it was looking at the schema its earlier claims
          // were made about. Each engine means something different by the number anyway.
          // The ranges a grant reads are NOT carried either, since a piece may name a key (E13): only
          // the mark that they do not cover the object, so plan mode does not draft a read of all of it.
          ...(object.readRanges === undefined ? {} : { partlyReadable: true }),
        });
      }
      if (truncated !== undefined) break;
    }
    if (truncated !== undefined) break;
  }
  // A walk whose every read failed read nothing: it fails as the reading it was, in the first failure's sentence.
  if (unread.first !== undefined && !answered) throw unread.first.answer;

  const kinds = declared.map((spec) =>
    inventoryKind(spec, capabilities, {
      ...(sampledFrom.has(spec.id) ? { sampledFrom: sampledFrom.get(spec.id) } : {}),
      ...(unavailable.has(spec.id) ? { unavailable: unavailable.get(spec.id) } : {}),
      ...(withheld.has(spec.id) ? { withheldCount: withheld.get(spec.id) } : {}),
      ...(withheldUncounted.has(spec.id) ? { withheldUncounted: true as const } : {}),
    }),
  );

  const inventory: AgentInventory = {
    objects,
    kinds,
    ...(truncated === undefined ? {} : { truncated }),
    ...((scoped.unread > 0 || unlistedParents.length > 0) && level !== undefined
      ? {
          unreadContainers: {
            count: scoped.unread,
            label: level.label,
            labelPlural: level.labelPlural,
            read: containers.map((path) => path.join(".")),
            ...(unlistedParents.length === 0 ? {} : { unlistedParents }),
            ...(unlistedParentsNotNamed === undefined ? {} : { unlistedParentsNotNamed }),
          },
        }
      : {}),
    ...(unread.named.length === 0 ? {} : { unreadParts: unread.named }),
    ...(unread.notNamed === 0 ? {} : { unreadPartsNotNamed: unread.notNamed }),
  };
  return defaultContainer === undefined ? { inventory } : { inventory, defaultContainer };
}

/** What the inventory records of a declared kind: its declaration, what the walk read of it, and the derived mark. */
function inventoryKind(
  spec: ObjectKindView,
  capabilities: AgentEngineCapabilities,
  read: Omit<AgentInventoryKind, "id" | "role" | "label" | "labelPlural" | "derivedGroupings">,
): AgentInventoryKind {
  return {
    id: spec.id,
    role: spec.role,
    label: spec.label,
    labelPlural: spec.labelPlural,
    ...read,
    // The refusal `tablesAreDerivedGroupings` carries is about the rows of the inventory,
    // which are the relation kinds: a function library is a named object and a key pattern
    // is not, and both are declared by the one provider that sets the flag.
    ...(capabilities.tablesAreDerivedGroupings === true && spec.role === "relation" ? { derivedGroupings: true } : {}),
  };
}

/**
 * Every container the inventory covers, derived from the declared depth, and the SESSION
 * DEFAULT among them.
 *
 * `containerDepth()` decides, never `containerLevels.length`, and a zero-level engine has
 * exactly one container: the empty path, which is trivially the session's as well.
 *
 * The default is read off this walk and carried out of it because the join downstream ties
 * without it (#789). A bare `orders` in the flat reading answers two databases on any
 * server holding `app` beside `app_test` (measured on one shipped engine), and the object side of the join walks both
 * while the flat side is a reading of ONE. `sessionDefaultContainer` is the shared rule for
 * which container that is, taken at the DEEPEST level only under ruling 5a2, and `enumerationOf`
 * reads it, with each container's kinds, off that level. This walk calls it rather than
 * `enumerateContainers` for one reason: the depth here comes from the capabilities the RUN
 * CONTEXT holds, not from `provider.getCapabilities()`.
 *
 * `parentDefault` is the default the level above the deepest marks, read by the same rule, for a walk scope that
 * declares `whenNoDefault`; it is absent on an engine of one level.
 *
 * A parent whose listing the package failed by the rule `unreadPartRule` states costs the containers below it, and
 * the walk goes on with the other parents, because a configured catalog the engine cannot load, or one too large for
 * the provider to walk, would otherwise leave every run on the connection with no inventory. Under a walk scope, a
 * parent the scope reads nothing below (`scopeReadsUnder`) is carried in `unlistedParents` with Studio's answer of the
 * failure, since the walk would never have read it; any other is an unread part (`unread`). Past the first
 * `UNLISTED_PARENTS_NAMED_MAX` unlisted parents, in walk order, the rest are counted in `unlistedParentsNotNamed` and
 * not named, and every parent is still asked. Any other failure ends the walk, and a walk whose listings all answer is
 * unchanged.
 */
async function enumerateGroundingContainers(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
  unread: UnreadParts,
  topLevel: readonly Container[],
): Promise<{
  readonly enumeration: ContainerEnumeration;
  readonly parentDefault?: readonly string[];
  readonly unlistedParents: readonly AgentUnlistedParent[];
  readonly unlistedParentsNotNamed?: AgentUnlistedParentsNotNamed;
}> {
  const depth = containerDepth(capabilities);
  if (depth === 0) return { enumeration: { containers: [[]], defaultContainer: [] }, unlistedParents: [] };
  const levels = capabilities.containerLevels ?? [];

  let level = topLevel;
  let parentDefault: readonly string[] | undefined;
  const unlistedParents: AgentUnlistedParent[] = [];
  let unlistedParentsNotNamed: AgentUnlistedParentsNotNamed | undefined;
  for (let below = 1; below < depth; below += 1) {
    parentDefault = sessionDefaultContainer(level);
    const { label, labelPlural } = levels[below - 1];
    const next: Container[] = [];
    for (const parent of level) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
        next.push(...(await tree.containers(parent.path)).containers);
      } catch (error) {
        if (scopeReadsUnder(capabilities.agentWalkScope, parent)) {
          recordUnreadPart(unread, error, {
            read: "containers",
            container: parent.path.join("."),
            containerLabel: label,
          });
          continue;
        }
        const { reason } = unread.part(error);
        if (unlistedParents.length < UNLISTED_PARENTS_NAMED_MAX) {
          unlistedParents.push({ path: parent.path.join("."), label, reason });
        } else {
          unlistedParentsNotNamed = { count: (unlistedParentsNotNamed?.count ?? 0) + 1, label, labelPlural };
        }
      }
    }
    level = next;
  }

  const enumeration = enumerationOf(level);
  return {
    enumeration,
    ...(parentDefault === undefined ? {} : { parentDefault }),
    unlistedParents,
    ...(unlistedParentsNotNamed === undefined ? {} : { unlistedParentsNotNamed }),
  };
}

/**
 * How much of a provider's sentence for a parent it could not list reaches the inventory, in code points: the 200
 * the capability probe allows untrusted text in a message, since this sentence is read inside every packing of the
 * inventory and recorded with the snapshot.
 */
const UNLISTED_REASON_MAX_CHARS = 200;

/**
 * How many of the parents it could not list the walk names, each with the provider's sentence; the rest are counted.
 * Each note is read inside every packing of the inventory, and beside the parent's own name it is at most about 470
 * characters, the sentence cut and its quoting bounded by `unlistedReason`, so this many of them stay well inside
 * `OPERATIONS_INVENTORY_MAX_CHARS` and leave the packing room for its rows however many configured catalogs cannot load.
 * The inventory route names as many unlisted containers in a refusal before it counts the rest (`UNLISTED_ECHO_LIMIT`).
 */
const UNLISTED_PARENTS_NAMED_MAX = 5;

/**
 * How many of the reads it could not make the walk names (`AgentInventory.unreadParts`), each with its reason; the rest
 * are counted. Each is read inside every packing of the inventory beside the unlisted parents, and a note of one is at
 * most about 470 characters, its reason cut and quoted as an unlisted parent's is, so this many beside the parents'
 * notes stay inside `OPERATIONS_INVENTORY_MAX_CHARS` and leave the packing room for its rows however many reads fail.
 */
const UNREAD_PARTS_NAMED_MAX = 3;

/** A read of the walk below its top-level listing that failed one part: Studio's answer of it and the reason carried. */
interface FailedPart {
  readonly answer: unknown;
  readonly reason: string;
}

/** The failed part of a value one of the walk's reads raised (`unreadPartRule`), or a throw that ends the walk. */
type PartFailure = (error: unknown) => FailedPart;

/** What the walk could not read: the parts it names, the count past them, and the first failure, which it ends with. */
interface UnreadParts {
  readonly part: PartFailure;
  readonly named: AgentUnreadPart[];
  notNamed: number;
  first?: FailedPart;
}

/**
 * The rule that tells one part's failure from one that ends the walk, for a value `error` a read of the walk raised.
 * It is one part's where all three hold: the package's own tree function raised it (`raised`); it is the package's
 * failure and not Studio's own (`isPackageFailure`), so a refusal of the run's read allowance or of core's socket egress
 * service, which a package only passes on, is not; and Studio's answer of it is a statement failure
 * (`isStatementFailure`), so a lost connection, a configuration Studio refused, a profile refusal, a value that raises
 * no contract kind and a host defect are not. The part carries that answer's message through core's scrub, on one line
 * and cut (`unlistedReason`): the package's own words where its record grants them, and Studio's sentence naming the
 * code where it does not. Each answer is logged once, by `answers`; any value that is not one part's failure is thrown,
 * as raised where the package did not raise it and as Studio's answer where it did.
 */
function unreadPartRule(
  answers: PackageAnswers,
  raised: ReadonlyMap<unknown, ObjectRead>,
  scrub: ProviderTextScrub,
): PartFailure {
  return (error) => {
    if (!raised.has(error)) throw error;
    const answer = answers.answer("tree read", error);
    if (!isPackageFailure(error) || !isStatementFailure(answer)) throw answer;
    return { answer, reason: unlistedReason(scrubProviderText(scrub, answer.message)) };
  };
}

/** Records in `unread` the read `where` names as one the walk could not make, or throws `error` on (`PartFailure`). */
function recordUnreadPart(
  unread: UnreadParts,
  error: unknown,
  where: Omit<AgentUnreadPartRead, "reason"> & AgentUnreadPartAddress,
): void {
  const failed = unread.part(error);
  unread.first ??= failed;
  if (unread.named.length < UNREAD_PARTS_NAMED_MAX) unread.named.push({ ...where, reason: failed.reason });
  else unread.notNamed += 1;
}

/**
 * A provider's sentence as `AgentUnlistedParent.reason` carries it: on one line, so it cannot read as a line of the
 * inventory, and cut at `UNLISTED_REASON_MAX_CHARS` code points with the cut marked, so no surrogate pair is split.
 * A control character is read as a space and a lone surrogate as U+FFFD, because the note quotes the sentence as JSON,
 * which writes either as six characters: so quoted, a sentence at the cut stays near its own length.
 */
export function unlistedReason(message: string): string {
  const line = message
    .toWellFormed()
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  let end = 0;
  let count = 0;
  for (const point of line) {
    if (count === UNLISTED_REASON_MAX_CHARS) return `${line.slice(0, end)}...`;
    end += point.length;
    count += 1;
  }
  return line;
}

/** The route the grounding walk's reads that fail after the walk stopped waiting are logged under. */
const OBJECT_INVENTORY_ROUTE = "agent/object-inventory";

/**
 * An engine with no container level reads no top-level listing: its one container is the empty path, which
 * `enumerateGroundingContainers` answers without a read, so the walk has no listing to read the question on.
 */
const NO_TOP_LEVEL: TreeContainersAnswer = Object.freeze({ containers: Object.freeze([]) });

/**
 * The walk's first read: the top-level container listing, which carries the provider's reason where its inventory
 * needs configuration the session lacks, and whose containers are the walk's first level. None at depth 0.
 */
function topLevelListing(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
): Promise<TreeContainersAnswer> {
  return containerDepth(capabilities) === 0 ? Promise.resolve(NO_TOP_LEVEL) : tree.containers();
}

/**
 * One server-composed statement, taken as part of a run's grounding.
 *
 * The narrow companion to `readCatalogForGrounding`, for the one composed statement
 * that is not a catalog KIND: an embedded engine's statistics table availability probe, which has
 * to be its own statement because that engine resolves table names at prepare time (see
 * `composeStatisticsAvailabilityProbe`). The caller composes it — this layer neither
 * accepts nor builds SQL from anything a model wrote — and the statement guard,
 * the policy pipeline and the audit stream are the same ones every other call meets.
 */
export async function readStatementForGrounding(
  context: AgentToolContext,
  request: { readonly sql: string; readonly label: string },
): Promise<AgentToolOutcome> {
  return executeAgentOperation(context, {
    operationId: "sql.query.read",
    sql: request.sql,
    label: request.label,
    grounding: true,
  });
}

/** One of the two statements a statistics read sends: the availability probe, or the estimates themselves. */
export type AgentStatisticsStatement = "availability" | "estimates";

/**
 * One statement of the run's statistics read, taken by the server while it grounds a run, under the profile the run
 * grounds under (`groundingStatementsUnderExecutionProfile`).
 *
 * First, under either profile, an engine Studio's review record does not list (its record's `agentExecution` grant) is
 * refused by name (`assertStatementsReviewed`), so neither statement is composed into a call, audited, opened or sent
 * on it.
 *
 * Under the execution profile it is the composed read every other grounding statement is: `readStatementForGrounding`
 * for the probe and `readCatalogForGrounding` for the estimates, through `queryReadOnly`. Under the operations profile
 * it is the curated family `readObjectInventoryForGrounding` belongs to, and audited the same way, under the
 * `db.schema.read` descriptor with an empty input: the statement is composed HERE from the dialect's own composers,
 * the caller names only which of the two it wants, and no text from a caller or a model reaches the engine. After the
 * statement guard admits it as `sql.query.read`'s input contract admits the same statement on the execution profile (a
 * refusal is the pipeline's audited input denial, and nothing is acquired, opened or sent), it is sent exactly as
 * composed, as a plain execute on the engine's read-only metadata session (`sendPackageStatistics`), the
 * session its grounding walk reads, opened under the same context to the member. It is bounded the way the curated reads
 * are: a result over the run's row budget, or over its byte budget by each row's UTF-8 JSON bytes summed, is refused
 * rather than cut, and a read that outlasts the time the call was granted, at whatever wait of the host's, is refused as a
 * timeout, which `readSchemaStatistics` reports like any other read that did not complete. The read counts against the
 * run's concurrency until its provider or session call settles, as a read-only statement does, and a failure after
 * Studio stopped waiting is logged under `agent/statistics` by kind and code.
 *
 * @throws {StudioProfileRefusal} `PROFILE_ENGINE_NOT_REVIEWED`, before anything is sent, for an engine whose record does
 * not grant agent execution.
 */
export async function readStatisticsForGrounding(
  context: AgentToolContext,
  statement: AgentStatisticsStatement,
): Promise<AgentToolOutcome> {
  const engine = runEngine(context);
  assertStatementsReviewed(engine.id);
  const dialect = engine.id;
  if (groundingStatementsUnderExecutionProfile(context)) {
    return statement === "availability"
      ? readStatementForGrounding(context, { sql: availabilityProbe(dialect), label: STATISTICS_AVAILABILITY_LABEL })
      : readCatalogForGrounding(context, { kind: "statistics" });
  }
  const sql =
    statement === "availability" ? availabilityProbe(dialect) : composeCatalogRead(dialect, { kind: "statistics" });
  // The estimates are the dialect's catalog read, so they carry the admission `readCatalogForGrounding` gives that read;
  // the probe is validated plain, as `readStatementForGrounding` sends it. Supplied: `readSchemaStatistics` asks only where the
  // composer serves this dialect.
  const admission = statement === "estimates" ? catalogReadAdmission(dialect, sql) : {};
  // A provider package's engine sends it on its read-only metadata session (`sendPackageStatistics`), the session its
  // grounding walk reads.
  return runAuditedAgentCall(context, {
    operationId: "db.schema.read",
    fingerprintSource: `statistics:${statement}:${context.connection.id}`,
    input: {},
    guardedStatement: { sql, ...admission },
    label: statement === "availability" ? STATISTICS_AVAILABILITY_LABEL : CATALOG_LABELS.statistics,
    grounding: true,
    invoke: async (_validatedInput, budget, phase, holdUntilSettled) => {
      const startedAtMs = context.clock?.() ?? Date.now();
      const { reading } = await sendPackageStatistics(context, engine, sql, budget, holdUntilSettled);
      phase.statementSent = true;
      let read: QueryResult;
      try {
        read = await reading;
      } catch (error) {
        throw asReadingFailure(error);
      }
      // Each row's UTF-8 JSON bytes summed, a bigint as its decimal text, as the read-only path measures (B172).
      holdReadOnlyRows(read.rows, {
        type: undefined,
        statement: sql,
        maxRows: budget.maxResultRows,
        maxBytes: budget.maxResultBytes,
        refuseRows: () => new AgentCuratedReadError("READING_OVER_BUDGET"),
        refuseBytes: () => new AgentCuratedReadError("READING_OVER_BUDGET"),
      });
      // The estimates are a catalog kind, so they are kept as that kind's mapped rows, mapped once the engine's own
      // answer is inside the budget, as on the read-only path; the probe is no catalog kind.
      const mapRows = statement === "estimates" ? catalogRowMapper(dialect, "statistics") : undefined;
      const kept = mapRows === undefined ? read : withMappedRows(read, mapRows);
      return {
        rows: kept.rows,
        fields: kept.fields,
        rowCount: kept.rows.length,
        executionTime: (context.clock?.() ?? Date.now()) - startedAtMs,
      };
    },
  });
}

/** The statistics read sent: its pending answer, wrapped so awaiting the send never awaits the read itself. */
interface SentStatistics {
  readonly reading: Promise<QueryResult>;
}

/**
 * The package arm of the statistics read: `sql` exactly as
 * composed, a plain execute on the console target of the engine's read-only metadata session
 * (`AgentEngineSessions.composedStatements`, `runComposedSessionStatement`), within the call's budget. An engine whose
 * execute serves no editor statement (`offers.editorStatements` false) takes no plain execute, so its composed statement
 * is refused by name before anything opens, as a curated reading the engine serves no kind of, which the run goes on
 * from with its statistics unavailable. Answers the pending read once the session is open.
 *
 * @throws {AgentCuratedReadError} `KIND_UNSUPPORTED_BY_PROVIDER`, naming the engine, before anything opens, for an engine
 *   whose execute serves no editor statement.
 */
async function sendPackageStatistics(
  context: AgentToolContext,
  engine: EngineRecord,
  sql: string,
  budget: ExecutionBudget,
  holdUntilSettled: (settled: Promise<unknown>) => void,
): Promise<SentStatistics> {
  if (!engine.offers.editorStatements) {
    throw new AgentCuratedReadError(
      "KIND_UNSUPPORTED_BY_PROVIDER",
      `The provider package of the engine "${engine.id}" takes no statement Studio composed, since its execute serves no editor statement, so Studio sent its statistics read nowhere.`,
    );
  }
  const target = await context.sessions.composedStatements();
  const reading = runComposedSessionStatement(target, {
    statement: sql,
    deadline: Date.now() + budget.statementTimeoutMs,
    timeRefusal: () =>
      new StudioTimeoutRefusal("the statistics read did not answer in time", undefined, budget.statementTimeoutMs),
    route: STATISTICS_ROUTE,
    holdUntilSettled,
  });
  return { reading };
}

const STATISTICS_AVAILABILITY_LABEL = "statistics availability";

/** The route the statistics read's failures after Studio stopped waiting are logged under. */
const STATISTICS_ROUTE = "agent/statistics";

/** The dialect's availability probe. Asked for only where `readSchemaStatistics` found one, so its absence is a defect. */
function availabilityProbe(dialect: string): string {
  const probe = composeStatisticsAvailabilityProbe(dialect);
  if (probe === null) throw new Error(`agent tool layer: ${dialect} has no statistics availability probe to send`);
  return probe;
}

/**
 * The admission a composed catalog read of an engine of type `type` carries: minted here, right after composing, and
 * only where the connection's engine record grants the overlay's claim that its catalog statement is a command,
 * `grants.catalogReadCommandShaped`, the engine declaration's request granted against its register row.
 * The fence then admits this one statement by identity, and a retry's rewrite, which is another statement, meets the
 * fence unchanged.
 *
 * @throws {UnknownProviderError | ProviderUnavailableError} For a type the server catalog does not serve, as
 * `servedEngineRecord` raises it.
 */
function catalogReadAdmission(type: string, sql: string): { readonly composed?: ComposedStatementAdmission } {
  return servedEngineRecord(type).grants.catalogReadCommandShaped ? { composed: admitComposedStatement(sql) } : {};
}

/**
 * The catalog read, taken by the SERVER while it establishes a run's context.
 *
 * Per planning decision P1 this IS the canonical bounded read: the server composes the
 * statement, so no fourth operation descriptor is needed and the reach is audited exactly
 * like every other one. It is marked as a grounding read, so the mode gate admits it in
 * planning mode, where the model has no tools and sends nothing. No tool of a run calls it.
 *
 * The engines answer differently, and the difference is real rather than cosmetic: one
 * engine returns a structured column inventory from `information_schema`, while an embedded
 * engine returns each object's own DDL text from its schema table, because the guard refuses
 * the `pragma_*` table-valued functions that would give it a structured column list (see
 * `composed-sql.ts`).
 *
 * An empty answer is a completed read: it is the honest state of a database with no tables,
 * and the drive says so in its opening note.
 *
 * `resultLimits` is named by the caller, because `grounding` alone does not decide it: the inventory's reads answer the
 * server and ask for `"catalog"`, and the statistics read's answer goes into a plan run's prompt and names none.
 */
export async function readCatalogForGrounding(
  context: AgentToolContext,
  input: { readonly kind?: AgentCatalogKind; readonly schema?: string; readonly table?: string },
  resultLimits?: AgentResultLimits,
): Promise<AgentToolOutcome> {
  const parsed = parseToolInput(groundingSelectorSchema, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
  const selector = normalizeSelector(parsed.value);
  const type = context.connection.type;
  let sql: string;
  try {
    sql = composeCatalogRead(type, selector);
  } catch (error) {
    return composedSqlOutcome(error);
  }
  // Supplied: `composeCatalogRead` refuses an engine whose catalog read is unsupported.
  const { declaredSchema, retry } = engineServerDialect(type).catalogRead as AgentCatalogRead;
  const mapRows = catalogRowMapper(type, selector.kind ?? "columns");
  const request: AgentOperationRequest = {
    operationId: "sql.query.read",
    sql,
    grounding: true,
    ...(resultLimits === undefined ? {} : { resultLimits }),
    label: CATALOG_LABELS[selector.kind ?? "columns"],
    ...(mapRows === undefined ? {} : { mapRows }),
    // Minted right after composing, where Studio grants the overlay's claim that its catalog statement is a command
    // (`catalogReadAdmission`).
    ...catalogReadAdmission(type, sql),
    // Declared, so a scope carrying a schema allowlist bounds which schema may be
    // inspected. A raw read cannot declare its schema, which is why an allowlist
    // denies one, and it is not worked around here.
    //
    // That is a property of this layer rather than a live defect: nothing builds a
    // constrained scope today - `runtime.ts` calls `createTargetScope(connectionId)`
    // with no dimensions - so no allowlist is ever enforced in production. It matters
    // because the failure would LOOK like a policy bug: the model gets
    // `TARGET_OUT_OF_SCOPE` with advice to ask for an in-scope target, and for a raw
    // read there is no way to comply. Two honest resolutions when a caller first needs
    // scoping, and the choice between them is a product one: give `run_read_query` an
    // optional declared-schema argument and require it wherever the scope constrains
    // that dimension, or let the run service refuse to START a run whose scope
    // constrains a dimension its tool set cannot declare - louder, and it needs no
    // per-tool argument.
    // The CATALOG dimension is never declared by any tool in this layer, so a scope
    // built with a catalog allowlist denies every call here: `withinAllowlist`
    // refuses an undeclared dimension. That fails closed, which is the right
    // direction, but a caller wanting catalog scoping needs this layer to grow a
    // selector for it rather than expecting these calls to pass.
    //
    // The NORMALIZED name is declared, not the model's spelling: the composer
    // accepts an embedded engine's `main` case-insensitively while `withinAllowlist` compares
    // case-sensitively, so declaring a raw `MAIN` would compose fine and then be
    // denied against a `["main"]` allowlist.
    // The engine's `declaredSchema` is that fold, and an engine without one declares the
    // name as written.
    ...(selector.schema === undefined
      ? {}
      : { target: { schema: declaredSchema === undefined ? selector.schema : declaredSchema(selector.schema) } }),
  };
  let outcome = await executeAgentOperation(context, request);

  // The engine's one retry, when it declares one: a package engine's match and rewrite are its functions, called
  // through Studio's one entry (src/lib/agent/package-dialect.ts), so one that throws ends this read by name. The
  // rewrite is sent once, and a second refusal is the read's answer.
  if (
    retry !== undefined &&
    outcome.kind === "refused" &&
    outcome.refusal.class === "database-error" &&
    retry.matches(outcome.refusal.message)
  ) {
    const fallback = retry.rewrite(sql);
    if (fallback !== sql) {
      // The rewrite is another statement, so it goes without the admission minted for `sql`, which the fence would
      // refuse on any other text.
      outcome = await executeAgentOperation(context, { ...request, sql: fallback, composed: undefined });
    }
  }
  return outcome;
}

/**
 * One bounded read the model drafted, in the run's language. The statement guard is what bounds it.
 *
 * The input is unknown because it is re-validated here against the definition the run was offered, whose argument
 * the language names (`sql`, `statement` or `command`).
 */
export async function runReadQueryTool(
  context: AgentToolContext,
  input: unknown,
  snapshot: AgentContextSnapshot | null = null,
): Promise<AgentToolOutcome> {
  const language = statementFamilyOf(context.statementLanguage);
  const definition = agentToolDefinition(language, context.workflowType, "run_read_query");
  const parsed = parseToolInput(definition.inputSchema, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
  const argument = serverLanguageClientPack(language).copy.argument;
  const server = languageServer(language);
  // The text every server layer reads - the descriptor's input, the ledger's statement, the repair identity, the
  // provider's parse - is the language's own reading of the argument (`canonicalize`), made once here.
  const statement = server.canonicalize((parsed.value as Readonly<Record<string, unknown>>)[argument]);
  if (statement === null) return unavailable("INVALID_TOOL_INPUT", `The ${argument} is empty, and nothing was sent.`);
  // The reader's own sentence, before the policy pipeline: the pipeline's input stage keeps only a reason code, so
  // without this a model refused for `exec` would read only that its read had the wrong shape. SQL keeps its generic
  // shape advice (no `admit`), which the golden snapshot holds.
  const refusal = server.admit?.(statement) ?? null;
  if (refusal !== null) return unavailable("STATEMENT_NOT_ADMITTED", refusal.message);
  // After the reader, so a malformed command meets the reader's sentence first; before the pipeline, because what it
  // catches the engine would answer with an empty result rather than an error. Studio's own sentence (the check failed)
  // is told as Studio's; the package's is its provider's text, scrubbed of the connection's secrets and fenced.
  const problem = server.inventoryProblem?.(statement, snapshot) ?? null;
  if (problem?.author === "studio") return unavailable("STATEMENT_NOT_ADMITTED", problem.sentence);
  if (problem?.author === "package") {
    const sentence = scrubProviderText(runTextScrub(context), problem.sentence);
    return inventoryCheckRefusal(
      sentence,
      fenceProviderText(sentence, {
        label: "refusal before sending",
        operationId: server.readOperation,
        reference: server.fingerprint(statement),
        author: runAuthor(context),
      }),
    );
  }
  return executeAgentOperation(context, {
    operationId: server.readOperation,
    sql: statement,
    argument,
    label: "read result",
  });
}

// ============================================================================
// The curated operational read
// ============================================================================

/** A date the engine reported, as text a prompt can carry. Absent stays absent. */
const instant = (value: Date | undefined): string | null => (value === undefined ? null : value.toISOString());

/**
 * One curated reading: the host call that answers it, the columns it projects to, and
 * the name it is fenced under.
 *
 * The columns are DECLARED rather than derived from the first row, and that is what
 * makes the artifact a `QueryResult` a reader can trust: a reading that came back
 * empty still says what it would have contained, so `fields` is never a function of
 * whether the engine happened to have anything to report.
 *
 * Every reading but `health` is one monitoring panel call through the host core, its
 * panel the one `AGENT_READING_PANELS` names for it, and `health` is the host core's
 * health call (`readGrantedPanel` and `readGrantedHealth` in
 * src/lib/api/provider-monitoring.ts), each on the monitoring target of the provider the
 * run acquired (`providerMonitoringTarget` in src/lib/api/session-target.ts). A panel
 * the provider's session does not offer answers `not-offered` with no call, so a
 * provider that cannot serve a kind is refused by name rather than crashed: the
 * workflow's whole promise is that an engine which cannot answer says so.
 *
 * `schemaColumn` is what makes the `schema` selector mean the same thing on every
 * engine. The provider methods are asked to narrow where their signature allows it,
 * but four of the legacy providers' statistics methods took no options at all, so a
 * narrowing that lived only in the arguments would be silently dropped on those
 * engines and the run would report another schema's tables as the one it asked for.
 * The reading therefore names the projected column its schema lives in, and the
 * caller applies the filter itself.
 */
interface CuratedReading {
  readonly label: string;
  /** The call a provider package's failure of this reading is answered for (`PackageAnswers`). */
  readonly call: "panel read" | "health";
  readonly fields: readonly string[];
  /** The projected column `input.schema` narrows on, or absent when the reading has no schema dimension. */
  readonly schemaColumn?: string;
  /**
   * What the rows ARE, when the provider declares that its answer is only part of what the engine
   * holds, read off the run's labels. It goes in the header the model reads the rows under, as
   * "estimated" does for the statistics inventory. One metrics engine's table list is the metrics with the
   * most head series, and 50 of them under "table statistics, 50 row(s)" read as the count of every
   * table. That is a cap read as a count, the defect #513 closed for this run's own bounds in
   * `runCuratedRead`; a provider's own ranked list never meets those bounds, so only the provider's
   * declaration can say so (#1085 6.2).
   */
  readonly scope?: (labels: AgentEngineLabels) => string | undefined;
  /**
   * The reading's host call on `target`'s session within `grant`, started synchronously, so a read made before the host
   * core is installed throws by name rather than as the promise's rejection.
   */
  readonly read: (
    target: MonitoringTarget,
    input: AgentCuratedReadInput,
    limit: number,
    grant: GrantedRead,
  ) => Promise<CuratedRows>;
}

/** What a curated reading's host call answered: its projected rows, or that the session does not offer its panel. */
type CuratedRows =
  { readonly kind: "answered"; readonly rows: Record<string, unknown>[] } | { readonly kind: "not-offered" };

const NOT_OFFERED: CuratedRows = Object.freeze({ kind: "not-offered" });

/** One panel call on `target`'s session for `request` within `grant`, its member projected by `project`. */
function panelRows<R extends MonitoringPanelRequest>(
  target: MonitoringTarget,
  request: R,
  grant: GrantedRead,
  project: (member: PanelMember<R["panel"]>) => Record<string, unknown>[],
): Promise<CuratedRows> {
  return readGrantedPanel(target, request, grant).then((read) =>
    read.kind === "answered" ? { kind: "answered", rows: project(read.member) } : NOT_OFFERED,
  );
}

/** The request of a table or index panel: the schema only where the model named one. */
function schemaRequest<P extends "tables" | "indexes">(panel: P, input: AgentCuratedReadInput) {
  return input.schema === undefined ? { panel } : { panel, schema: input.schema };
}

/**
 * The MEASURED scalars of a health answer only. `HealthInfo` also nests its own slow-query and session
 * lists, and those are the two readings that have their own kind: projecting them
 * here as well would give one fact two shapes and two ways to be cited. Their
 * LENGTHS used to travel here, and that was the same defect one size down: every
 * provider that fills either list caps it (5 slow-query rows on seven providers, each in
 * its own dialect's row limit; and 10 sessions on those seven plus one more, 10 on both of
 * another's, where one limit serves its slow queries and its sessions alike, and 50 on
 * another's default session limit; each cap is in its provider package), and none of the slow-query
 * statements carries a slowness predicate at all: "slow" is the ORDERING. So the
 * length was the cap, permanently, on any server with that many digests; and where
 * the source could not be read it was 0, or 1, or 2 (two providers still push a
 * sentence wearing a row's clothes, and one provider's list is two integrity rows).
 * No name fixes a figure with no referent: the `slow-queries` and `sessions` kinds
 * carry those facts with their rows visible, which is the only form in which they
 * mean anything (#513).
 */
function healthRows(health: HealthInfo): CuratedRows {
  return {
    kind: "answered",
    rows: [
      {
        // `HealthInfo.activeConnections` is absent when the engine cannot measure
        // it (a wire-compatible server has no virtual tables keyspace; a denied grant
        // reads the same way). `null` here, the same convention this projection
        // uses for every other optional reading above, tells the model the count
        // is not published rather than reporting a fabricated 0.
        activeConnections: health.activeConnections ?? null,
        databaseSize: health.databaseSize,
        cacheHitRatio: health.cacheHitRatio,
      },
    ],
  };
}

const CURATED_READINGS: Readonly<Record<CuratedOperationKind, CuratedReading>> = Object.freeze({
  sessions: {
    label: "active sessions",
    call: "panel read",
    fields: [
      "pid",
      "user",
      "database",
      "applicationName",
      "clientAddr",
      "state",
      "query",
      "duration",
      "durationMs",
      "waitEventType",
      "waitEvent",
      "blocked",
    ],
    read: (target, _input, limit, grant) =>
      panelRows(target, { panel: AGENT_READING_PANELS.sessions, limit }, grant, (sessions) =>
        sessions.map((session) => ({
          pid: session.pid,
          user: session.user,
          database: session.database,
          applicationName: session.applicationName ?? null,
          clientAddr: session.clientAddr ?? null,
          state: session.state,
          query: session.query,
          duration: session.duration,
          durationMs: session.durationMs,
          waitEventType: session.waitEventType ?? null,
          waitEvent: session.waitEvent ?? null,
          blocked: session.blocked ?? false,
        })),
      ),
  },
  "slow-queries": {
    label: "slow queries",
    call: "panel read",
    fields: ["queryId", "query", "calls", "totalTime", "avgTime", "minTime", "maxTime", "rows"],
    read: (target, _input, limit, grant) =>
      panelRows(target, { panel: AGENT_READING_PANELS["slow-queries"], limit }, grant, (entries) =>
        entries.map((entry) => ({
          queryId: entry.queryId ?? null,
          query: entry.query,
          calls: entry.calls,
          totalTime: entry.totalTime,
          avgTime: entry.avgTime,
          minTime: entry.minTime ?? null,
          maxTime: entry.maxTime ?? null,
          rows: entry.rows,
        })),
      ),
  },
  "table-stats": {
    label: "table statistics",
    call: "panel read",
    schemaColumn: "schemaName",
    scope: (labels) => labels.tableStatsCaption,
    fields: [
      "schemaName",
      "tableName",
      "rowCount",
      "deadRowCount",
      "tableSize",
      "tableSizeBytes",
      "indexSizeBytes",
      "totalSizeBytes",
      "lastVacuum",
      "lastAnalyze",
      "bloatRatio",
    ],
    read: (target, input, _limit, grant) =>
      panelRows(target, schemaRequest(AGENT_READING_PANELS["table-stats"], input), grant, (tables) =>
        tables.map((table) => ({
          schemaName: table.schemaName,
          tableName: table.tableName,
          rowCount: table.rowCount ?? null,
          deadRowCount: table.deadRowCount ?? null,
          tableSize: table.tableSize,
          tableSizeBytes: table.tableSizeBytes,
          indexSizeBytes: table.indexSizeBytes ?? null,
          totalSizeBytes: table.totalSizeBytes,
          lastVacuum: instant(table.lastVacuum),
          lastAnalyze: instant(table.lastAnalyze),
          bloatRatio: table.bloatRatio ?? null,
        })),
      ),
  },
  "index-stats": {
    label: "index statistics",
    call: "panel read",
    schemaColumn: "schemaName",
    fields: [
      "schemaName",
      "tableName",
      "indexName",
      "indexType",
      "columns",
      "isUnique",
      "isPrimary",
      "indexSizeBytes",
      "scans",
      "usageRatio",
    ],
    read: (target, input, _limit, grant) =>
      panelRows(target, schemaRequest(AGENT_READING_PANELS["index-stats"], input), grant, (indexes) =>
        indexes.map((index) => ({
          schemaName: index.schemaName,
          tableName: index.tableName,
          indexName: index.indexName,
          indexType: index.indexType ?? null,
          columns: index.columns.join(", "),
          isUnique: index.isUnique,
          isPrimary: index.isPrimary,
          indexSizeBytes: index.indexSizeBytes ?? null,
          scans: index.scans,
          usageRatio: index.usageRatio ?? null,
        })),
      ),
  },
  storage: {
    label: "storage",
    call: "panel read",
    fields: ["name", "location", "size", "sizeBytes", "usagePercent", "walSizeBytes"],
    read: (target, _input, _limit, grant) =>
      panelRows(target, { panel: AGENT_READING_PANELS.storage }, grant, (stores) =>
        stores.map((store) => ({
          name: store.name,
          location: store.location ?? null,
          size: store.size,
          sizeBytes: store.sizeBytes,
          usagePercent: store.usagePercent ?? null,
          walSizeBytes: store.walSizeBytes ?? null,
        })),
      ),
  },
  health: {
    label: "health",
    call: "health",
    fields: ["activeConnections", "databaseSize", "cacheHitRatio"],
    read: (target, _input, _limit, grant) => readGrantedHealth(target, grant).then(healthRows),
  },
} satisfies Record<CuratedOperationKind, CuratedReading>);

/** The route a curated reading's late failures are logged under. */
const CURATED_READING_ROUTE = "agent/inspect_operations";

/**
 * Calls the one host call the reading names and projects what it returns.
 *
 * The reading is bounded by the time its call was granted: `budget.statementTimeoutMs`,
 * already clamped to what is left of the run, from the reading's start right after the
 * acquisition, with no slack, as the run's other bounded non-statement reads take it
 * (the grounding walk and the statistics read). The provider's members take no budget of their own, so the
 * deadline bounds THE RUN rather than the database: the host core stops waiting at it
 * and the reading is refused as a timeout, while the provider's call is not cancelled.
 * Its settlement is handed to `holdUntilSettled`, so the run's `maxConcurrentExecutions`
 * counts it until the provider's call settles, as it counts a read-only statement. The
 * agent's drive has no signal of its own, so a stopped reading is always the deadline's
 * (its caller signal, `driveCaller`, never aborts). What else binds: the run deadline decides
 * whether the call is admitted, the statement budget counts it, and the row and byte
 * caps are applied below by this projection instead of by the engine.
 *
 * The two BOUNDS both REFUSE, and the only CUT there is was asked for. `maxResultRows`
 * and `maxResultBytes` are this run's ceilings rather than anything the model named, so
 * a reading that only fits under either once rows are dropped is refused — the same
 * promise the read path makes, where both `queryReadOnly` implementations throw on
 * either overrun — and a delivered result is therefore a complete one. A `limit` the model itself named BELOW
 * the ceiling is different in kind: it is a request, slicing to it answers exactly that
 * request, and the reading is delivered cut. A `limit` at or above the ceiling is not
 * the model's own bound — the cut would sit where the budget's cut sits — so it refuses
 * with the rest. Reporting a ceiling-sized slice as `rowCount` would publish a cap the
 * model reads as a count, which is the defect #513 closed, one reading over.
 *
 * `limit` and `schema` are applied HERE, to the projected rows, and not merely passed
 * to the provider. That is not defensive duplication: only `getActiveSessions` and
 * `getSlowQueries` take a limit at all, and four of the curated methods take no
 * options whatsoever, so a selector honoured only in the arguments would be a promise
 * the tool description makes and half the engines silently break — and it is what makes
 * the over-budget refusal's advice ("ask again with a smaller limit") something the
 * model can actually act on. Narrowing before bounding, because a limit applied to the
 * wrong schema's rows answers a question nobody asked.
 */
async function runCuratedRead(
  context: AgentToolContext,
  validatedInput: unknown,
  budget: ExecutionBudget,
  phase: { statementSent: boolean },
  holdUntilSettled: AuditedInvocation["holdUntilSettled"],
): Promise<QueryResult> {
  const input = validatedInput as AgentCuratedReadInput;
  const reading = CURATED_READINGS[input.kind];
  const engine = runEngine(context);
  // One record of the reading's package failures, so each is logged once (`PackageAnswers`).
  const answers = packageAnswers(engine, runTextScrub(context), CURATED_READING_ROUTE);
  const targetOf = await curatedReadingSession(context, engine, answers);
  const grant: GrantedRead = {
    deadline: Date.now() + budget.statementTimeoutMs,
    deadlineSentence: `The ${reading.label} reading did not answer within the ${waitedSeconds(budget.statementTimeoutMs)} its call was granted, so Studio stopped waiting for it.`,
    route: CURATED_READING_ROUTE,
    holdUntilSettled,
  };

  // A model-supplied `limit` is a REQUEST, and only a limit BELOW this run's ceiling is
  // one: a wider one is a request for rows the run may not carry, which the budget has to
  // clamp, and what would come back under it is the ceiling rather than the model's own
  // number. The provider is still asked for the clamped figure either way, so the two
  // methods that take a limit narrow at the engine.
  const modelLimit = input.limit !== undefined && input.limit < budget.maxResultRows ? input.limit : undefined;
  const limit = modelLimit ?? budget.maxResultRows;
  const startedAtMs = context.clock?.() ?? Date.now();
  // Set immediately before the call leaves, for the same reason the statement path
  // sets it: anything that threw while we were still connecting is not the model's.
  phase.statementSent = true;

  // Started outside the `try`, so only the call's own failure is read as the reading's: a host core read before its
  // install throws here by name and is never taken for a provider's error. The boot order is read first, so it is
  // refused before the reading's bridged session is built, which reads the provider's capabilities, as the walk does.
  hostCore();
  const target = targetOf();
  const started = reading.read(target, input, limit, grant);
  let answered: CuratedRows;
  try {
    answered = await started;
  } catch (error) {
    // A provider package's failure is answered by its record and logged once, and Studio's own, its timeout refusal
    // among them, as Studio's (`packageFailureAnswer`).
    throw asReadingFailure(answers.answer(reading.call, error));
  }
  if (answered.kind === "not-offered") throw new AgentCuratedReadError("KIND_UNSUPPORTED_BY_PROVIDER");
  const read = answered.rows;

  const narrowed =
    reading.schemaColumn === undefined || input.schema === undefined
      ? read
      : read.filter((row) => row[reading.schemaColumn as string] === input.schema);
  // The ceiling REFUSES; the model's own limit CUTS. Slicing to the ceiling instead would
  // report the cap as `rowCount`, and the model's carrier for a reading is
  // `<label>, <rowCount> row(s)` with nothing in it saying rows were dropped — a cap read
  // as a count, which is that same defect one reading over (#513). So an unnarrowed reading that
  // overflows is refused the way the byte bound refuses below and the way the read path
  // refuses a row overflow (each provider package's read-only session), while a reading the model asked to
  // cut is delivered cut, because ten rows asked for and ten delivered is a complete
  // answer to what was asked.
  if (modelLimit === undefined && narrowed.length > budget.maxResultRows) {
    throw new AgentCuratedReadError("READING_OVER_BUDGET");
  }
  const rows = modelLimit === undefined ? narrowed : narrowed.slice(0, modelLimit);

  if (JSON.stringify(rows).length > budget.maxResultBytes) {
    throw new AgentCuratedReadError("READING_OVER_BUDGET");
  }

  return {
    rows,
    fields: [...reading.fields],
    rowCount: rows.length,
    executionTime: (context.clock?.() ?? Date.now()) - startedAtMs,
  };
}

/**
 * The session a curated reading reads `engine` on, as the monitoring target the reading builds once its call is sent:
 * its read-only metadata session, opened through the record under the
 * read-only policy that sends no statement (`context.sessions.monitoring()`), never the session the monitoring and
 * health routes read, after the host core's boot order is read, so no package open precedes it. The
 * session opens as the seed's agent credential where the connection states one, and its opener refuses by name one
 * the record's grant does not take (`agentSessionConnection` in src/lib/db/factory.ts). A failed open is answered by
 * the record (`answers`), so the reading is refused before its call is sent.
 */
async function curatedReadingSession(
  context: AgentToolContext,
  engine: EngineRecord,
  answers: PackageAnswers,
): Promise<() => MonitoringTarget> {
  hostCore();
  let target: MonitoringTarget;
  try {
    target = await context.sessions.monitoring();
  } catch (error) {
    throw answers.answer("open", error);
  }
  return () => target;
}

/**
 * A curated method's failure, in a class this layer's routing understands.
 *
 * The SQL path can rely on providers mapping their driver's errors: `queryReadOnly`
 * is implemented on two providers and both wrap what the driver throws. The curated
 * methods do NOT map uniformly: a legacy provider's `getTableStats` and `getIndexStats` called
 * `listCollections().toArray()` outside any try/catch, and several providers'
 * `ensureConnected` does the same, so a driver's server error or its own
 * `TypeError` can reach this seam raw. Without this, `isStatementFailure` would
 * answer false, the error would propagate out of the tool layer, and the run would be
 * classified `internal` and DIE, on exactly the engines this workflow exists to
 * reach.
 *
 * A `DatabaseError` is passed through untouched, whichever kind it is: the routing
 * above already separates an environment failure (connection, pool, config) from a
 * statement failure, and re-wrapping would destroy that distinction. Everything else
 * becomes a `QueryError` carrying the thrown value's own text, which then travels the
 * ordinary repairable path — fenced, on the ledger, and leaving the model free to ask
 * for a different kind.
 */
function asReadingFailure(error: unknown): unknown {
  if (error instanceof DatabaseError) return error;
  return new QueryError(error instanceof Error ? error.message : String(error));
}

/**
 * The operational reading: what the engine says about itself, right now.
 *
 * The one agent tool that sends no statement, which is exactly why it runs where the
 * others cannot. It reaches the database through the same audited pipeline as every
 * other tool — same registry, same policy, same budget tracker, same artifact store —
 * so its result is citable, showable and counted like any other, and an operator sees
 * it in the audit stream under its own operation id.
 */
export async function inspectOperationsTool(context: AgentToolContext, input: unknown): Promise<AgentToolOutcome> {
  const parsed = parseToolInput(agentCuratedReadInput, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
  const selector = parsed.value;
  // Before the audited call, so a kind the run's engine does not offer acquires no provider, charges no budget and
  // makes no repair entry: the definition this run was handed never offered it.
  const offered = agentReadingsOf(context.engine);
  if (!offered.includes(selector.kind)) {
    const label = runEngine(context).displayName;
    return unavailable(
      "READING_NOT_OFFERED",
      `"${selector.kind}" is not a reading the ${label} connection offers agent mode; it offers ${members(offered)}.`,
    );
  }
  const reading = CURATED_READINGS[selector.kind];
  const scope = reading.scope?.(context.labels);
  return runAuditedAgentCall(context, {
    operationId: "db.operations.read",
    // The reading, not a statement — canonical so that two identical requests are one
    // call to the repair ledger however the model ordered its arguments.
    fingerprintSource: `operations:${selector.kind}:${selector.limit ?? ""}:${selector.schema ?? ""}`,
    input: selector,
    label: scope === undefined ? reading.label : `${reading.label} (${scope})`,
    invoke: (validatedInput, budget, phase, holdUntilSettled) =>
      runCuratedRead(context, validatedInput, budget, phase, holdUntilSettled),
    ...(selector.schema === undefined ? {} : { target: { schema: selector.schema } }),
  });
}

/**
 * The ESTIMATING plan inspection, and only that one. The executing variant is a
 * separate, approval-gated descriptor and no tool reaches it.
 */
export async function inspectPlanTool(
  context: AgentToolContext,
  input: { readonly sql: string },
): Promise<AgentToolOutcome> {
  const parsed = parseToolInput(REFERENCE_STATEMENT_DEFINITIONS.inspect_plan.inputSchema, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
  const type = context.connection.type;
  let plan: AgentEstimatingExplain;
  try {
    plan = composeEstimatingExplain(type, parsed.value.sql);
  } catch (error) {
    return composedSqlOutcome(error);
  }
  return executeAgentOperation(context, {
    operationId: "sql.explain.estimate",
    sql: plan.sql,
    mode: plan.mode,
    label: "query plan",
  });
}

/**
 * Composes the run's report. Reaches no database at all.
 *
 * Its job is to REFUSE, not to format: every evidence reference is checked against
 * the run's own event log, so a claim citing an artifact the run never read — or a
 * schema snapshot it never captured — cannot be composed. A report is only worth
 * anything if its citations are the run's, and the model is the one thing here that
 * can invent a correlation id.
 */
/**
 * A run's own estimating plans, joined to the statements that produced them.
 *
 * Both halves come from the ledger: `tool-completed` says which artifact a step
 * produced and under which operation, and `statement-drafted` says what that step
 * asked. Nothing here is supplied by the model, which is the point — a comparison
 * whose sides the model labelled could attribute a plan to a statement that never
 * produced it, and the whole before/after claim rests on that not happening.
 */
function estimatedPlansOf(events: readonly AgentRunEvent[]): ReadonlyMap<string, { stepId: string; sql: string }> {
  const sqlByStep = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "statement-drafted") sqlByStep.set(event.stepId, event.sql);
  }
  const plans = new Map<string, { stepId: string; sql: string }>();
  for (const event of events) {
    // Every language's plan-estimate operation (`PLAN_ESTIMATE_OPERATIONS`), not one id: the
    // notion a comparison or the auto-execute gate holds - "the run inspected the plan of a
    // statement" - is about the KIND of artifact, not the language it was asked in.
    if (event.kind !== "tool-completed" || !PLAN_ESTIMATE_OPERATIONS.has(event.artifact.operationId)) continue;
    const sql = sqlByStep.get(event.stepId);
    if (sql !== undefined) plans.set(event.artifact.correlationId, { stepId: event.stepId, sql });
  }
  return plans;
}

/**
 * The reading the run weighs its estimating plans by (`agentPlanReading`): resolved from the run's engine, by its
 * connection's type as every reader of the run's dialect resolves it, and the explain format its capabilities state.
 */
function runPlanReading(
  context: Pick<AgentToolContext, "connection" | "capabilities">,
): AgentPlanReading | "unverified" {
  return agentPlanReading(context.connection.type, context.capabilities.explainFormat);
}

/** The plan the auto-execute gate weighs: `summary`, and whether `reading` is costed, left out where it is unverified. */
function weighedPlan(reading: AgentPlanReading | "unverified", summary: AgentPlanSummary): AgentAutoExecutePlan {
  return reading === "unverified" ? { summary } : { costed: reading.costed, summary };
}

/**
 * Reads one side of a comparison: the run's own plan, summarised by the server.
 *
 * Two refusals and they mean different things. A correlation id that is not an
 * estimating plan of this run is `UNVERIFIABLE_PLAN` — the model cited something
 * else. One that IS this run's but whose rows are gone is `PLAN_RESULT_RELEASED`:
 * the citation was honest and the evidence has simply expired, which is a different
 * thing to tell a model, and telling it the first would send it looking for a
 * mistake it did not make.
 */
function readPlanSide(
  context: AgentToolContext,
  plans: ReadonlyMap<string, { stepId: string; sql: string }>,
  correlationId: string,
): AgentPlanSide | AgentToolUnavailableCode {
  const plan = plans.get(correlationId);
  if (plan === undefined) return "UNVERIFIABLE_PLAN";
  const stored = context.artifacts.get(correlationId, (context.clock ?? Date.now)());
  if (stored === undefined) return "PLAN_RESULT_RELEASED";
  return {
    correlationId,
    sql: plan.sql,
    summary: summarisePlan(runPlanReading(context), stored.value.rows),
  };
}

/**
 * The same resolution as a table or nothing, for the two probes that ask only WHETHER a
 * spelling would resolve.
 *
 * Both of them are asking a yes-or-no question about a spelling the caller did not send, so
 * a third outcome would have nothing to say: "would this have resolved without the
 * qualifier?" is answered no by an ambiguity just as it is by an absence.
 */
function inventoriedTable(names: TableNames, schema: string | undefined, table: string): ResolvedProfileTarget | null {
  const resolution = resolveProfileTarget(names, schema, table);
  return resolution.kind === "resolved" ? resolution.target : null;
}

/**
 * Bounded per-table profiling.
 *
 * The one tool here whose statement is composed from the RUN'S OWN inventory rather
 * than from the model's arguments: the model names a table and a depth, and the
 * server decides which columns that means and what to count. Everything the profile
 * records is a count — `table-profile.ts` says why, and it is what makes profiling a
 * table of personal data acceptable at all.
 */
/**
 * Everything the run loop needs to give a profile a durable step identity, decided
 * before anything is executed.
 *
 * Split out of the tool because the step id has to be derived from the RESOLVED
 * target rather than from the model's spelling — two different requests naming the
 * same table are the same profile, and must settle as one step.
 */
export interface AgentProfilePlan {
  readonly sql: string;
  readonly target: ResolvedProfileTarget;
  readonly depth: AgentProfileDepth;
  readonly columns: readonly ColumnSchema[];
  /** Where in the table's column list this batch starts. */
  readonly from: number;
  /** Columns beyond this batch, so nothing silently claims to have covered them. */
  readonly remaining: number;
}

export type AgentProfilePlanOutcome =
  { readonly kind: "planned"; readonly plan: AgentProfilePlan } | AgentToolUnavailable;

/** Resolves and composes, and reaches nothing. */
export function planTableProfile(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "runId" | "events">,
  input: unknown,
): AgentProfilePlanOutcome {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  if (run.runId !== context.runId) {
    throw new Error("agent tool layer: the profile's run record does not belong to this run");
  }

  const parsed = parseToolInput(profileSelectorSchema, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);

  const snapshot = capturedSnapshot(run.events);
  // What a profile may target is the declared ROLE and nothing else (#789). The statement
  // this composes is `SELECT count(*) ...` over the resolved name, and the inventory a run
  // reads carries the schema's views, sequences and functions beside its tables, so
  // resolving over all of them would compose a count over a sequence. `addressableObjects`
  // also refuses a kind whose rows are groupings this server derived, which is the refusal
  // the old flat row menu carried on `tablesAreDerivedGroupings`.
  const profilable = snapshot === null ? [] : addressableObjects(snapshot);
  const profilableNames = snapshot === null ? null : tableNames(snapshot, profilable);
  const resolution: ProfileTargetResolution =
    profilableNames === null
      ? { kind: "absent" }
      : resolveProfileTarget(profilableNames, parsed.value.schema, parsed.value.table);
  // Asked BEFORE the three questions below, because none of them is about this failure: the
  // qualifier is not unknown, the object is not un-profilable and the table is not missing.
  // The run read every candidate and cannot say which the caller meant, and the candidates
  // are the only thing that repairs it, so they are what is said. They are this inventory's
  // own addresses, quoted where they are not plain names, and `resolveProfileTarget` reads
  // that quoting back, so a model can copy one back verbatim, except where one candidate's
  // raw name is another's quoted form (see `resolveProfileTarget`).
  if (resolution.kind === "ambiguous") {
    return unavailable(
      "TABLE_SPELLING_AMBIGUOUS",
      resolution.candidates.map((entry) => nameForPrompt(entry.name)).join(", "),
    );
  }
  const target = resolution.kind === "resolved" ? resolution.target : null;
  if (target === null) {
    /*
      Two different failures used to share one sentence, and the wire recording of a
      `qwen3:8b` run shows what the merged one costs. It called

        profile_table {schema: "ctx_3b6ba24865a80f993576ee1f566c5238", table: "current_dept_emp"}

      putting the SNAPSHOT FINGERPRINT in the schema field — a fair guess from a model
      whose surrounding rules all speak of fingerprints and whose schema field is
      described nowhere. `current_dept_emp` was in the inventory; the qualifier was not.
      It was answered "That table is not in the schema inventory this run captured. Call
      inspect_schema for it first", which is untrue of the table and names a tool the run
      had just been narrowed out of holding. It repeated the identical call three times —
      nothing in the sentence identified anything to change — and then spent the rest of
      its budget failing to report.

      The RESOLUTION is untouched: #345 is why a named schema is never matched against a
      bare entry, and profiling a table the caller did not ask for is worse than refusing.
      This only asks the second question once the first has failed — would this table have
      resolved unqualified? — and, when it would, says so and gives the name to use.
    */
    const unqualified =
      profilableNames !== null && inventoriedTable(profilableNames, undefined, parsed.value.table) !== null;
    if (unqualified) return unavailable("TABLE_QUALIFIER_UNKNOWN");
    // The third question, and it is asked over the WHOLE inventory: a name that resolves
    // there and not among the profilable ones is an object this run has been shown and may
    // not profile, which is a different thing to tell a model than "no such table". The
    // engine's own word for the kind travels as the detail, because the kinds are the
    // provider's and this sentence may not enumerate them.
    const listed =
      snapshot === null ? null : inventoriedTable(tableNames(snapshot), parsed.value.schema, parsed.value.table);
    if (listed !== null) {
      const kind = (snapshot?.kinds ?? []).find((declared) => declared.id === listed.entry.kind);
      return unavailable("OBJECT_NOT_PROFILABLE", kind === undefined ? undefined : `it is listed under ${kind.label}`);
    }
    // The first few names, not all of them: the inventory can hold hundreds, and a refusal
    // that turns into a catalog dump is a wall of its own. Enough to show the spelling
    // convention this database uses, which is what a misspelling needs. Only names this
    // tool would ACCEPT: offering one it would then refuse is the two-dead-refusals
    // sequence the qualifier split was written to end.
    const offer = profilable.slice(0, 6).map((entry) => nameForPrompt(entry.name));
    return unavailable("TABLE_NOT_INVENTORIED", offer.length === 0 ? undefined : `it lists ${offer.join(", ")}`);
  }

  const depth = parsed.value.depth ?? "basic";
  const from = parsed.value.fromColumn ?? 0;
  if (from >= target.entry.columns.length) return unavailable("NO_COLUMNS_AT_OFFSET");
  // Bounded because the composed statement grows with the column count. A wider
  // table is profiled in more than one call, and `fromColumn` is how the model asks
  // for the next batch — without it, columns past the first bound could never be
  // assessed while the run still counted as having profiled the table.
  const columns = target.entry.columns.slice(from, from + MAX_PROFILE_COLUMNS);
  const type = context.connection.type;

  try {
    // Composed from what was RESOLVED, never from what was asked for.
    return {
      kind: "planned",
      plan: {
        sql: composeTableProfile(type, { ...target, depth }, columns),
        target,
        depth,
        columns,
        from,
        remaining: Math.max(0, target.entry.columns.length - (from + columns.length)),
      },
    };
  } catch (error) {
    return composedSqlOutcome(error) as AgentProfilePlanOutcome;
  }
}

export async function profileTableTool(
  context: AgentToolContext,
  plan: AgentProfilePlan,
): Promise<AgentTableProfileOutcome> {
  const { target, depth, columns } = plan;
  const outcome = await executeAgentOperation(context, {
    operationId: "sql.table.profile",
    sql: plan.sql,
    label: `profile of ${nameForPrompt(target.entry.name)}`,
    ...(target.schema === undefined ? {} : { target: { schema: target.schema } }),
  });
  if (outcome.kind !== "completed") return outcome;
  const table = target.entry;

  const stored = context.artifacts.get(outcome.artifact.correlationId, (context.clock ?? Date.now)());
  const profile = stored === undefined ? null : readTableProfile(table.name, depth, columns, stored.value.rows);
  if (profile === null) return unavailable("PROFILE_UNREADABLE");

  // The inventory-derived finding rides along, so one profile is one complete
  // statement about the table rather than two half-statements.
  const findings = [...profile.findings, ...findUnindexedForeignKeys(table)];
  const name = context.handover?.resultId ?? outcome.artifact.correlationId;
  return {
    kind: "profiled",
    artifact: outcome.artifact,
    profile: { ...profile, findings },
    // The result is named because a report has to be able to CITE this:
    // without it the assessment template could profile a table and then be unable
    // to compose a cited claim about it, which its own goal verifier requires.
    // Found by the scenario suite before any model saw it.
    // The table's own name is DATABASE CONTENT, so it is fenced rather than spliced
    // into a sentence the model reads as the server speaking. Found by review on
    // #345: an identifier is exactly as untrusted as a row value.
    modelText: [
      `Profiled a table: ${profile.rowCount} row(s), columns ${plan.from + 1}-${plan.from + columns.length} at ${depth} depth, ${findings.length} finding(s). ${handoverText(name)}`,
      plan.remaining === 0
        ? "Every column of that table is covered."
        : `${plan.remaining} further column(s) are NOT covered by this profile; call profile_table again with fromColumn=${plan.from + columns.length} to reach them.`,
      "Only counts were read; no value was returned from any column.",
      fenceUntrustedContent(`table: ${table.name}`, {
        label: "profiled table name",
        operationId: "sql.table.profile",
        reference: name,
        relayedBy: runAuthor(context),
      }),
      describeFindings(findings, "sql.table.profile", runAuthor(context)),
    ].join(" "),
  };
}

/**
 * What `search_schema` or `describe_tables` answers, from the inventory this run captured. Nothing is sent, so nothing
 * is charged and no step is recorded.
 *
 * @param inventory What the drive shows the model of its schema; the tools are offered only where it holds an object
 *   (`offeredTools`).
 * @param share The most tokens the answer may take.
 */
export function schemaToolAnswer(
  context: AgentToolContext,
  inventory: AgentContextSnapshot | null,
  name: AgentSchemaToolName,
  input: unknown,
  share: number,
): ({ readonly kind: "answered" } & SchemaToolAnswer) | AgentToolUnavailable {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  if (inventory === null) throw new Error(`agent tool layer: ${name} was called in a run that captured no inventory`);
  const options = { share, relayedBy: runAuthor(context), noun: inventoryNoun(context.labels) };
  if (name === "search_schema") {
    const parsed = parseToolInput(searchSchemaInput, input);
    if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
    return { kind: "answered", ...searchSchema(inventory, parsed.value, options) };
  }
  const parsed = parseToolInput(describeTablesInput, input);
  if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
  return { kind: "answered", ...describeTables(inventory, parsed.value, options) };
}

/**
 * The before/after comparison. Reaches no database: both plans were already read,
 * and this is the server stating what it sees in them.
 */
export function comparePlansTool(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "runId" | "events">,
  input: unknown,
): AgentPlanComparisonOutcome {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  if (run.runId !== context.runId) {
    throw new Error("agent tool layer: the comparison's run record does not belong to this run");
  }

  const parsed = parseToolInput(planComparisonSchema, withCorrelationIds(run.events, input));
  if (!parsed.ok) {
    // The last id-bearing tool to get a worked call. One model failed the shape of this one
    // three times in a single run while also failing `recommend_change` four times -- both
    // routes through the plan bar, neither buildable.
    const example = offersRefusalExamples(context.modelId) ? exampleCompareCall(run.events) : undefined;
    return unavailable(
      "INVALID_TOOL_INPUT",
      example === undefined ? parsed.problems : `${parsed.problems}. A call this run could make right now: ${example}`,
    );
  }
  // One plan cited as both sides is not a before and an after. Without this, a
  // comparison of a plan with itself records a valid `plan-comparison` and the goal
  // verifier marks the run answered on a single inspected plan — which defeats the
  // requirement the artifact exists to carry. Found by review on #344.
  if (parsed.value.before === parsed.value.after) return unavailable("IDENTICAL_PLANS");

  const plans = estimatedPlansOf(run.events);
  const before = readPlanSide(context, plans, parsed.value.before);
  if (typeof before === "string") return unavailable(before);
  const after = readPlanSide(context, plans, parsed.value.after);
  if (typeof after === "string") return unavailable(after);

  return {
    kind: "compared",
    before,
    after,
    // The server's own reading, in the server's own words. The plans themselves are
    // not echoed: they carry table and index names, which are untrusted input.
    modelText: `Plans compared: the first reaches its rows by ${before.summary.access}, the second by ${after.summary.access}. Both are estimates — nothing was executed.`,
  };
}

/**
 * A change the run proposes and does not make.
 *
 * Its evidence is checked against the run's own ledger exactly as a report claim's
 * is, and for the same reason: a recommendation nothing backs is one the model
 * invented. The statement itself is never executed by anything here — this tool
 * reaches no database, and no tool in this layer maps onto a write.
 */
export function recommendChangeTool(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "runId" | "events">,
  input: unknown,
): AgentRecommendationOutcome {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  if (run.runId !== context.runId) {
    throw new Error("agent tool layer: the recommendation's run record does not belong to this run");
  }

  /*
    The card the offered definition carries reads the call: the run family's own card where its workflow replaces the
    definition (a language declared as data offers the card its data states, composed by `languages/declared-card.ts`),
    and the reference statement card otherwise, which every SQL run's definition carries. Only the hooks that card
    declares apply, because the statement card's readings and refusal copy are about a statement: the displaced-field
    repair moves SQL between fields, and the shape sentence describes a CREATE INDEX or a SELECT. Neither says anything
    true about another card.
  */
  const { card } = recommendChangeDefinition(context.statementLanguage, context.workflowType);
  /*
    The two evidence readers wrap the CARD's prepared input, not the raw one. The card's `prepare`
    hook is where a displaced field is moved back, and these two answer a different question one
    layer in — which arm a citation belongs under, and whether an optional pointer arrived blank —
    so they have to see what the schema will see. Both are the same readers `compose_report` runs,
    for the same reason: this tool takes the same evidence shape.
  */
  const parsed = parseToolInput(
    card.inputSchema,
    readUndiscriminatedEvidence(
      withCorrelationIds(run.events, withoutBlankLocators(card.prepare === undefined ? input : card.prepare(input))),
      run.events,
      context.workflowType,
    ),
  );
  if (!parsed.ok) {
    const advice = card.refuseParse?.(input, parsed.problems, run.events, context.modelId);
    return invalidEvidenceInput(parsed.problems, advice?.example, advice?.shape);
  }
  const refused = card.refuseBeforeEvidence?.(parsed.value, run.events, context.modelId);
  if (refused !== undefined) return refused;
  if (!parsed.value.evidence.every((reference) => verifiedAgainst(run.events, reference))) {
    // Every card's evidence is checked here, after the card's own early refusal and before it records anything, so
    // every card refuses an unverifiable citation in the same words. Both evidence-bearing tools name what is
    // citable, because a model that guessed an id here will guess the same one at `compose_report` a turn later —
    // and both now name WHICH citation failed, for the same reason.
    return unavailable(
      "UNVERIFIABLE_EVIDENCE",
      unverifiableCitation(context, run.events, [{ evidence: parsed.value.evidence }]),
    );
  }
  return card.record(run.events, parsed.value, runAuthor(context), runEngine(context));
}

/**
 * The event kinds that carry an artifact this run produced. A set rather than comparisons, so a later reading that
 * produces an artifact of its own is added once and is citable everywhere `producedArtifact` is read.
 */
const ARTIFACT_EVENTS: ReadonlySet<string> = new Set(["tool-completed", "table-profiled"]);

/**
 * The artifact this run produced under that id, or null.
 *
 * Both events that carry an artifact this run produced. A profile settles no step, so
 * it writes no `tool-completed`; omitting it here made a profile uncitable and its own
 * workflow's bar unreachable.
 *
 * The reference-checking rule lives HERE rather than being written twice, because
 * `present_answer` needs the artifact itself — its column names are what a chart spec
 * is checked against — while a citation only needs to know it exists. Two loops would
 * be two things to keep equal, and the one that drifted would be the one letting an
 * unproduced id through.
 */
function producedArtifact(events: readonly AgentRunEvent[], correlationId: string): AgentArtifactReference | null {
  for (const event of events) {
    // `?? null`: a kind this set holds always carries its artifact; only a provider package's declared evidence, which
    // the set does not hold, has a member that may be absent.
    const artifact = ARTIFACT_EVENTS.has(event.kind) && "artifact" in event ? (event.artifact ?? null) : null;
    if (artifact !== null && artifact.correlationId === correlationId) return artifact;
  }
  return null;
}

/** Does this reference name something the run actually produced? */
/**
 * The evidence this run CAN cite, named, for a refusal that would otherwise only say no.
 *
 * Measured on one model's data-analysis runs, and it is the clearest instance of a failure
 * class this repository has already paid for three times: a refusal that states the rule and
 * not the fix. That run did the analysis correctly — it profiled a table, drafted
 * `SELECT emp_no, amount FROM salary ORDER BY amount DESC LIMIT 1`, and ran it — then called
 * `compose_report` FIVE times, was refused `UNVERIFIABLE_EVIDENCE` five times with the same
 * sentence, and stopped. It was never told which ids existed, so each retry was a fresh guess.
 *
 * Newest first, because the id a run wants is almost always the read it just took, and the
 * bound is there because a long run holds more ids than a refusal can usefully carry.
 *
 * Only the run's OWN ids and its own snapshot fingerprint: this is the server quoting its
 * ledger back, never the model's arguments, so a refusal cannot become a channel for a model
 * to see anything it did not produce. And it is only ever read by a run that has already
 * failed the citation check, so no passing run's behaviour can change.
 *
 * `ARTIFACT_EVENTS` rather than `tool-completed` alone, so this offer and `producedArtifact` accept
 * the same four kinds — the set exists to be read in both places, and a reading citable under one
 * and unadvertised by the other is the gap it was factored out to prevent.
 *
 * DISTINCT ids, and that is not a tidiness rule: one reading can be carried by two events. A
 * `profile_table` call writes `tool-completed` to settle its step AND `table-profiled` to carry the
 * profile, both bearing the same correlation id, so reading the set without collapsing duplicates
 * spends the five slots below twice over. Captured off the wire 2026-10-19 on `bonsai-2:9b`
 * database-assessment, where a run that had profiled NINE tables was offered
 * `662fd694…, 662fd694…, 02c4e9a5…, 02c4e9a5…, 45d54ac1…` — three distinct ids in five slots. The
 * model picked across them, spliced the front of one onto the tail of another, and was refused four
 * times for the id it had invented.
 */
function citableEvidence(events: readonly AgentRunEvent[]): string | undefined {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const event of events) {
    if (!ARTIFACT_EVENTS.has(event.kind) || !("artifact" in event) || event.artifact === undefined) continue;
    const { correlationId } = event.artifact;
    if (seen.has(correlationId)) continue;
    seen.add(correlationId);
    ids.unshift(resultNameOf(events, correlationId));
  }
  const snapshot = events.find((event) => event.kind === "context-captured");
  const offer = ids.slice(0, 5);
  if (snapshot !== undefined) offer.push(`the schema snapshot ${snapshot.fingerprint}`);
  return offer.length === 0 ? undefined : `this run produced ${offer.join(", ")}`;
}

function verifiedAgainst(events: readonly AgentRunEvent[], reference: AgentEvidenceReference): boolean {
  if (reference.source === "artifact") return producedArtifact(events, reference.correlationId) !== null;
  return events.some((event) => event.kind === "context-captured" && event.fingerprint === reference.fingerprint);
}

/**
 * A citation whose id names something this run holds under the OTHER source, read as what it is.
 *
 * The refusal this case used to get was exact: it named the
 * failing position and hands back the object that would have worked, character for character. It
 * was then measured for thirty hours on `cogito:8b`'s investigate cell - 26 runs, 936 refusals, as
 * many as thirty-six inside a single run, every one identical, every run ending at the turn limit
 * with no report. The cell reads 0/5.
 *
 * A model that re-sends the same bytes thirty-six times against a perfect instruction will not be
 * told its way out. And it does not need to be: the id is this run's own snapshot fingerprint, this
 * function recognises it well enough to rewrite the reference itself, and citing the snapshot is
 * something the run is entitled to do. The only thing wrong is which key the id sits under - which
 * is the fault `readSerializedClaims` reads one field over, at this same boundary.
 *
 * The BAR does not move. A snapshot citation is worth what it was already worth, and
 * `verifyOperationsGoal` still refuses a report resting on one: such a run now earns `no-reading`
 * honestly rather than dying holding a call the server could read. An id that names nothing is
 * untouched - there is nowhere for it to belong - and still meets the refusal.
 */
/**
 * Whether a snapshot citation can satisfy this surface at all, which is what decides whether the
 * reader below should read a misfiled one or leave the refusal in place.
 *
 * Three verdicts require `source === "artifact"`: query-optimization wants a plan, data-analysis
 * wants the read it answered with, operations wants any reading. On those a snapshot citation is a
 * report that CANNOT score, so refusing it is worth more than accepting it - the refusal buys the
 * run another turn, and that turn is the only thing that can still change the outcome.
 *
 * Measured both ways on one day. Reading the citation ended `cogito:8b`'s investigate loop (936
 * refusals, 0/5 to 5/5) and cost `mistral-small3.2:24b` its analyze cell (0/5): there the model
 * reported citing the snapshot, the reader made that valid, the report composed and the run ended
 * `no-answer` - where before it had been refused and had gone back with a turn in hand.
 */
const AGENT_WORKFLOW_ACCEPTS_SNAPSHOT_CITATION: Readonly<Record<AgentRunWorkflowType, boolean>> = Object.freeze({
  investigation: true,
  "query-optimization": false,
  "database-assessment": true,
  operations: false,
  "data-analysis": false,
} satisfies Record<AgentRunWorkflowType, boolean>);

/**
 * An optional `locator` that arrived BLANK, dropped before the schema is asked.
 *
 * Measured 2026-10-18 on `bonsai-2:2b` operations: FORTY `INVALID_TOOL_INPUT` refusals in one
 * five-run cell, every one `claims.0.evidence.0.locator: too small`, the cell at 1/5. The citation
 * beside it was complete and verifiable every time.
 *
 * `locator` is optional on both arms of `evidenceSchema`, and its description — `Add "locator" only
 * to point at a part of it.` — is an invitation to leave it blank. A model with nothing to point at
 * answers that with the empty string, which carries exactly the information omitting the field
 * carries. `.min(1)` then refuses the whole call over it, and `too small` is zod's wording for a
 * string length: it does not say the field is optional, so nothing in the refusal reaches the one
 * move that works. The same call arrived forty times.
 *
 * Dropped rather than allowed through, and never by relaxing `.min(1)`: a locator that IS sent has
 * to point at something, so `locator: ""` must not reach a report as a citation pointing nowhere.
 * A locator of the wrong TYPE is still refused by name — that one is a mistake, not a blank.
 *
 * Outside `readMisfiledEvidence` and ahead of its workflow gate, because this fault has nothing to
 * do with snapshot citations and the cell it was measured on is `operations`, which that gate turns
 * off. Handles both evidence-bearing shapes: `claims[].evidence[]` and a bare `evidence[]`.
 */
function withoutBlankLocators(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  const readReference = (reference: unknown): unknown => {
    if (typeof reference !== "object" || reference === null) return reference;
    const { locator, ...rest } = reference as Record<string, unknown>;
    return typeof locator === "string" && locator.trim() === "" ? rest : reference;
  };
  const readHolder = (holder: Record<string, unknown>): Record<string, unknown> =>
    Array.isArray(holder.evidence) ? { ...holder, evidence: holder.evidence.map(readReference) } : holder;
  const record = input as Record<string, unknown>;
  const claimed = Array.isArray(record.claims)
    ? {
        ...record,
        claims: record.claims.map((claim) =>
          typeof claim === "object" && claim !== null ? readHolder(claim as Record<string, unknown>) : claim,
        ),
      }
    : record;
  return readHolder(claimed);
}

/**
 * The ARM of a citation, settled from the id when the model did not settle it with `source`.
 *
 * Measured 2026-10-18 on `bonsai-2:2b` database-assessment: 68 refusals in one five-run cell, the
 * cell at 0/5, and probing `compose_report` with each candidate input shows every one of them was
 * unanswerable:
 *
 *   - Both ids in one reference. Strict parsing reports the SURPLUS one, so the advice names the
 *     other arm; once the model moves `source` there, the first id is the surplus one and the
 *     advice reverses. Neither sentence ever says to drop one, so the two can be exchanged for as
 *     long as the deadline allows.
 *   - `source` absent, misspelled, or carrying the quotes copied out of that advice. All three
 *     arrive as one issue — `source: invalid union` — which names neither value the discriminator
 *     takes nor the fact that `source` is what decides.
 *
 * And through all of it the reference carried an id this run's own ledger verifies. `source` is
 * therefore redundant where an id is present: an id either matches a read this run completed or a
 * snapshot it captured, so the arm follows from the id and does not have to be asked for twice.
 *
 * The verification rule is untouched. An id matching nothing this run produced settles no arm, the
 * reference is returned exactly as it arrived, and the refusal it earns still fires — so this
 * admits nothing that a correctly-written citation would not have been admitted for. The snapshot
 * arm stays behind the workflow gate for the reason `readMisfiledEvidence` has it: a workflow that
 * refuses snapshot citations would only refuse the recovered one a layer further down.
 */
function readUndiscriminatedEvidence(
  input: unknown,
  events: readonly AgentRunEvent[],
  workflowType: AgentRunWorkflowType,
): unknown {
  if (typeof input !== "object" || input === null) return input;
  const settle = (reference: unknown): unknown => {
    if (typeof reference !== "object" || reference === null) return reference;
    const { source, correlationId, fingerprint, ...rest } = reference as Record<string, unknown>;
    // A reference that named one arm and sent only that arm's id is already well-formed, or is
    // misfiled in the one way `readMisfiledEvidence` resolves. Neither is this fault.
    const ambiguous = typeof correlationId === "string" && typeof fingerprint === "string";
    if ((source === "artifact" || source === "context-snapshot") && !ambiguous) return reference;
    for (const id of [correlationId, fingerprint]) {
      if (typeof id !== "string") continue;
      // `producedArtifact`, never `tool-completed` alone: it is the authority `verifiedAgainst` and
      // `citableEvidence` both read, and a profile is citable under it. Asking for one event kind
      // here would settle a read's id and refuse a profile's — while the refusal beside it offers
      // that very profile id — so a model copying what it was offered would be refused for it.
      if (producedArtifact(events, id) !== null) {
        return { ...rest, source: "artifact", correlationId: id };
      }
      if (
        AGENT_WORKFLOW_ACCEPTS_SNAPSHOT_CITATION[workflowType] &&
        events.some((event) => event.kind === "context-captured" && event.fingerprint === id)
      ) {
        return { ...rest, source: "context-snapshot", fingerprint: id };
      }
    }
    return reference;
  };
  const readHolder = (holder: Record<string, unknown>): Record<string, unknown> =>
    Array.isArray(holder.evidence) ? { ...holder, evidence: holder.evidence.map(settle) } : holder;
  const record = input as Record<string, unknown>;
  const claimed = Array.isArray(record.claims)
    ? {
        ...record,
        claims: record.claims.map((claim) =>
          typeof claim === "object" && claim !== null ? readHolder(claim as Record<string, unknown>) : claim,
        ),
      }
    : record;
  return readHolder(claimed);
}

function readMisfiledEvidence(
  input: unknown,
  events: readonly AgentRunEvent[],
  workflowType: AgentRunWorkflowType,
): unknown {
  if (!AGENT_WORKFLOW_ACCEPTS_SNAPSHOT_CITATION[workflowType]) return input;
  if (typeof input !== "object" || input === null) return input;
  const { claims } = input as { claims?: unknown };
  if (!Array.isArray(claims)) return input;
  const readReference = (reference: unknown): unknown => {
    if (typeof reference !== "object" || reference === null) return reference;
    const { source, correlationId, fingerprint } = reference as Record<string, unknown>;
    if (source === "artifact" && typeof correlationId === "string") {
      const snapshot = events.some((event) => event.kind === "context-captured" && event.fingerprint === correlationId);
      return snapshot ? { source: "context-snapshot", fingerprint: correlationId } : reference;
    }
    if (source === "context-snapshot" && typeof fingerprint === "string") {
      // `producedArtifact` for the same reason the settle above it uses it: the four kinds that
      // carry a citable artifact are one set, and reading a different subset in each of the places
      // that resolve a citation is how a profile became citable, offerable and still refused.
      return producedArtifact(events, fingerprint) !== null
        ? { source: "artifact", correlationId: fingerprint }
        : reference;
    }
    return reference;
  };
  return {
    ...input,
    claims: claims.map((claim) => {
      if (typeof claim !== "object" || claim === null) return claim;
      const { evidence } = claim as { evidence?: unknown };
      if (!Array.isArray(evidence)) return claim;
      return { ...claim, evidence: evidence.map(readReference) };
    }),
  };
}

/**
 * WHICH citation failed, and what to do about it — the two halves a run stuck here needs.
 *
 * `citableEvidence` alone answers neither: it names what the run holds, which a model that
 * has already cited one of those ids reads as agreement. The path is what makes the answer
 * actionable when a report carries several claims, and `readMisfiledEvidence` above is what ends the
 * loop when the id was right all along.
 */
function unverifiableCitation(
  { mayQuery, earlierResults = 0 }: AgentToolContext,
  events: readonly AgentRunEvent[],
  claims: readonly { readonly evidence: readonly AgentEvidenceReference[] }[],
): string | undefined {
  for (const [claimIndex, claim] of claims.entries()) {
    for (const [evidenceIndex, reference] of claim.evidence.entries()) {
      if (verifiedAgainst(events, reference)) continue;
      // One path per refusal, the FIRST that failed: a model fixes one citation per turn,
      // and a list of every fault reads as a wall rather than a next step. Always spelled
      // as a path, even for a single claim — it is the field name the model has to look at,
      // and "the citation" would leave a two-claim report guessing again.
      const path = `claims.${claimIndex}.evidence.${evidenceIndex}`;
      // No "it belongs under the other source" arm any more: `readMisfiledEvidence` resolves that
      // case at the call boundary, so a reference reaching here names nothing this run holds under
      // EITHER source. What is left to offer is what IS citable.
      const offer = citableEvidence(events);
      // The model reads the names of earlier results in its conversation (#3888) and repeats earlier answers as claims.
      // Told only that r1 matches nothing, one sent the same report until its turns ran out.
      const name = reference.source === "artifact" ? reference.correlationId : "";
      const again =
        mayQuery === true ? `. Where the answer needs ${name}, run its query again and cite the new result` : "";
      const fault = isEarlierResult(name, earlierResults)
        ? `cites ${name}, a result of an earlier question, and a report cites only what this question read. Leave out the claims that repeat earlier answers${again}`
        : "does not match anything this run produced";
      return [`${path} ${fault}`, offer].filter((part) => part !== undefined).join(" — ");
    }
  }
  // No return past the loop: both callers ask only after a reference failed `verifiedAgainst`, so the loop always
  // returns at it.
}

/**
 * The statement behind one result, read from the ledger — never from the model.
 *
 * `tool-completed` says which step produced the artifact and `statement-drafted` says
 * what that step asked, which is the same join `compare_plans` makes. A result with no
 * drafted statement is a server-composed read (a catalog inspection, a profile): real
 * evidence, and nothing an answer could hand to an editor, so it is refused rather
 * than answered with someone else's SQL.
 */
function statementBehind(events: readonly AgentRunEvent[], correlationId: string): string | null {
  let stepId: string | null = null;
  for (const event of events) {
    if (event.kind === "tool-completed" && event.artifact.correlationId === correlationId) stepId = event.stepId;
  }
  if (stepId === null) return null;
  for (const event of events) {
    if (event.kind === "statement-drafted" && event.stepId === stepId) return event.sql;
  }
  return null;
}

/**
 * Is this column numeric in the rows that were actually delivered?
 *
 * The rule is `DataCharts.analyzeField`'s, to the letter: more than 80% of the
 * non-null values parse as numbers (`src/components/DataCharts.tsx`). That component
 * is what will draw the chart, so a stricter rule here would refuse specs that render
 * correctly and a looser one would admit the flat line of zeros `Number(value) || 0`
 * draws over a column of text. It is restated rather than imported because the
 * component is a client module that pulls a charting library into whatever imports it.
 */
function isNumericColumn(rows: readonly Record<string, unknown>[], column: string): boolean {
  const values = rows.map((row) => row[column]).filter((value) => value !== null && value !== undefined);
  const numeric = values.filter(
    (value) => typeof value === "number" || (typeof value === "string" && !Number.isNaN(Number(value))),
  ).length;
  return numeric > values.length * 0.8;
}

/** The column-name refusal, listing the real names: engine text, so fenced naming the provider that relayed them. */
function chartColumnRefusal(
  artifact: AgentArtifactReference,
  name: string,
  relayedBy: string,
): AgentAnswerOutcome & { kind: "unavailable" } {
  const names = artifact.summary.columnNames;
  return {
    kind: "unavailable",
    reasonCode: "CHART_COLUMN_NOT_IN_RESULT",
    modelText: `${UNAVAILABLE_TEXT.CHART_COLUMN_NOT_IN_RESULT}\n${fenceUntrustedContent(names.join("\n"), {
      label: `the ${names.length} column name(s) of result ${name}`,
      operationId: artifact.operationId,
      reference: name,
      relayedBy,
    })}`,
  };
}

/**
 * The `verifiedAgainst` posture, one level down: a spec is refused unless every
 * column it names is a column the artifact actually has, and every value column holds
 * numbers in the rows that were delivered.
 *
 * The numeric half needs the ROWS, and the artifact store is process memory that may
 * have dropped them, to make room or with an earlier process. Then the honest answer is
 * `ANSWER_RESULT_RELEASED`, never a spec that passed because there was nothing left to
 * check it against.
 */
function refuseChartSpec(
  context: AgentToolContext,
  artifact: AgentArtifactReference,
  name: string,
  spec: AgentChartSpec,
): (AgentAnswerOutcome & { kind: "unavailable" }) | null {
  const columns = new Set(artifact.summary.columnNames);
  const named = [spec.x, ...spec.y];
  if (named.some((column) => !columns.has(column))) {
    return chartColumnRefusal(artifact, name, runAuthor(context));
  }
  if (artifact.summary.rowCount < 2) return unavailable("CHART_TOO_FEW_ROWS");
  if (spec.type === "pie" && spec.y.length !== 1) return unavailable("CHART_SHAPE_MISMATCH");

  const stored = context.artifacts.get(artifact.correlationId, (context.clock ?? Date.now)());
  if (stored === undefined) return unavailable("ANSWER_RESULT_RELEASED");
  if (!spec.y.every((column) => isNumericColumn(stored.value.rows, column))) {
    return unavailable("CHART_COLUMN_NOT_NUMERIC");
  }
  if (spec.type === "scatter" && !isNumericColumn(stored.value.rows, spec.x))
    return unavailable("CHART_SHAPE_MISMATCH");
  return null;
}

/**
 * The statements this run EXECUTED on its own bounded path, verbatim.
 *
 * Read-class results only, which is the whole of condition 1's content here: an
 * `inspect_plan` step carries a drafted statement too, and that statement was
 * described rather than run. Handing one over as though the run had measured it
 * would be auto-executing a statement whose row count, size and duration nobody has
 * ever seen — the exact case the condition exists for.
 *
 * A profile's statement is composed by the server from the run's own inventory and
 * is not the model's text, so it is not offered here either.
 */
function executedStatements(events: readonly AgentRunEvent[]): readonly string[] {
  const sqlByStep = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "statement-drafted") sqlByStep.set(event.stepId, event.sql);
  }
  const executed: string[] = [];
  for (const event of events) {
    if (event.kind !== "tool-completed" || !isStatementReadOperation(event.artifact.operationId)) continue;
    const sql = sqlByStep.get(event.stepId);
    if (sql !== undefined) executed.push(sql);
  }
  return executed;
}

/**
 * The estimating plan this run holds for that exact statement, or nothing.
 *
 * The join is the ledger's, never the model's, exactly as `compare_plans` makes it:
 * `statement-drafted` says what a step asked and `tool-completed` says what it
 * produced. A plan of some other statement says nothing about this one.
 *
 * Where the run holds no plan — it never inspected one, or the store has released
 * its rows — the answer is nothing, and the gate reads nothing as risky. The run
 * can obtain one at the cost of one statement out of its budget by calling
 * `inspect_plan` before it answers, which is what the workflow's rules tell it to do
 * when the setting is on; a plan obtained HERE would be a statement executed with no
 * `tool-invoked` and no `tool-completed` behind it, and the ledger invariant is that
 * everything a run did is in its ledger.
 */
function heldPlanFor(context: AgentToolContext, events: readonly AgentRunEvent[], sql: string): AgentPlanSide | null {
  const plans = estimatedPlansOf(events);
  /*
    The one comment that is not trivia (#373 review).

    A statement carrying an optimizer directive takes no part in this join, on either
    side. Under `pg_hint_plan` a `+`-marked comment block is not a note about the
    statement, it is an instruction to the planner: the cheap indexed plan taken for
    the unhinted text says nothing about a statement whose hint forces a sequential
    scan, and the canonical form below normalises the difference away. So the gate
    would have passed condition 2 with a plan that is not the plan of the statement
    the editor will run — which is the whole of what condition 2 promises.

    Fixed HERE and deliberately not in `fingerprintStatement`. That function is the
    repair ledger's canonical identity and is consulted before EVERY statement, where
    treating a comment as trivia is not a bug but a bound: a model that re-sent a
    statement the ledger had already refused, with a comment added, would otherwise
    fingerprint differently and be admitted again. Making a directive significant
    there would widen "the same statement" for repair accounting in the one direction
    that layer exists to close. The join is the only place the distinction matters,
    so the distinction lives at the join.

    Refused rather than joined on the hint text. Joining would assert that the plan
    the run holds IS the hinted plan, and `inspect_plan` obtains that plan by sending
    the statement under an `EXPLAIN` prefix — whether `pg_hint_plan` still reads a
    hint from behind one is a property of an extension this repository does not ship,
    does not test against and cannot verify. The cost of refusing is that a hinted
    answer is placed in the editor unrun with the gate's own warning, which is what
    every other unweighable statement already gets.
  */
  if (hasOptimizerHint(sql)) return null;
  // Joined on the canonical form, not on the exact characters. The two statements
  // being compared were drafted INDEPENDENTLY — one as `run_read_query`'s argument
  // and one as `inspect_plan`'s — so a model that formats its aggregate over four
  // lines and then re-emits it on one has written the same statement twice and typed
  // it differently. Exact equality missed those, and the gate then resolved to
  // `plan-risky`: fail-closed and safe, but it made the feature inert far more often
  // than §2.4.0 implies, and a user reads a working gate as a broken one.
  //
  // `fingerprintStatement` is the repair ledger's own canonical form rather than a
  // second normalisation invented here, which matters in both directions: whitespace,
  // comments, unquoted case and a trailing terminator normalise away, while literals
  // and quoted names keep their exact spelling — so this cannot join a plan of
  // `WHERE id = 1` to an answer of `WHERE id = 2`.
  const wanted = fingerprintStatement(sql);
  for (const [correlationId, plan] of plans) {
    if (hasOptimizerHint(plan.sql)) continue;
    if (fingerprintStatement(plan.sql) !== wanted) continue;
    const side = readPlanSide(context, plans, correlationId);
    if (typeof side !== "string") return side;
  }
  return null;
}

/** What the model is told about where its statement went. Total, so a new outcome cannot go unsaid. */
const HANDOVER_MODEL_TEXT: Readonly<Record<AgentComposedAnswer["handover"], string>> = Object.freeze({
  none: "Nothing was executed and nothing was sent to the editor.",
  applied: "The statement is handed to the user's editor, NOT to be run there.",
  "auto-executed": "The statement is handed to the user's editor to be run there.",
});

/**
 * Whether this answer's statement is also handed to the editor to be RUN.
 *
 * The setting comes from the RUN RECORD, decided by the request that opened the run
 * and unwidenable afterwards; the three conditions come from `auto-execute.ts`,
 * which is pure and enumerable. All this does is gather what that gate weighs: the
 * statements the run executed, the plan it holds for this one, and the elapsed time
 * the ledger recorded for this very result.
 */
function decideHandover(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "events" | "autoExecute">,
  sql: string,
  artifact: AgentArtifactReference,
): Pick<AgentComposedAnswer, "handover" | "handoverWarning"> {
  if (!run.autoExecute) return { handover: "none" };
  const plan = heldPlanFor(context, run.events, sql);
  const decision = evaluateAutoExecute({
    sql,
    executedStatements: executedStatements(run.events),
    elapsedMs: artifact.summary.elapsedMs,
    ...(plan === null ? {} : { plan: weighedPlan(runPlanReading(context), plan.summary) }),
  });
  return decision.handover === "auto-executed"
    ? { handover: "auto-executed" }
    : { handover: "applied", handoverWarning: decision.warning };
}

/**
 * Which result IS the answer, and how it should be shown.
 *
 * Reaches no database: the read already happened and is on the ledger. What this adds
 * is the DECISION, which nothing else can express — and it is checked twice over,
 * because both halves have a way of being confidently wrong. The artifact is checked
 * against this run's own ledger the way a citation is, so an answer cannot name a
 * result the run never produced; the chart spec is checked against that artifact's
 * real columns, because `DataCharts` does not fail on a column of text, it draws a
 * flat line of zeros with this application's frame around it.
 *
 * A table needs no chart validation and is accepted for a single scalar, a one-row
 * result or a result with no numeric column at all. That is a first-class outcome,
 * and the refusals say so rather than leaving the model to infer it.
 */
export function presentAnswerTool(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "runId" | "events" | "autoExecute">,
  input: unknown,
): AgentAnswerOutcome {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");
  // A throw, for the reason `composeReportTool` throws: the model cannot cause this
  // and cannot fix it, so a model-visible refusal would loop while the wiring bug
  // stayed invisible.
  if (run.runId !== context.runId) {
    throw new Error("agent tool layer: the answer's run record does not belong to this run");
  }

  /*
    ONE answer per run, decided from the run's own ledger (#373 review).

    The tool is non-terminal — only `compose_report` ends the loop — so nothing stopped
    a model calling it twice, and the second call was as successful as the first: two
    `answer-composed` entries, two statements the rail delivered to the editor, and on
    an auto-execute run BOTH of them run there without a timeout, under a checkbox that
    promised the final answer. The verdict reads the same ledger and is satisfied by
    one entry, so the second was never buying anything either.

    Refused BEFORE the arguments are parsed, and that order is the point: an
    `INVALID_TOOL_INPUT` would invite the model to correct its arguments and call
    again, which is the loop this refusal exists to end. Nothing about the arguments is
    wrong here — the run is.

    It costs no repair attempt, because this tool reaches neither the repair ledger nor
    a database: `runAuditedAgentCall` is where an attempt is spent, and no path from
    here enters it. The run loop settles this as an ordinary `answered` outcome, the
    same way it settles every other refusal a ledger-only tool gives.

    The consequence across a resumed drive is deliberate rather than incidental: the
    entry is durable, so a run resumed after answering is told it has answered rather
    than being allowed to answer again for a second hand-over.
  */
  if (run.events.some((event) => event.kind === "answer-composed")) {
    return unavailable("ANSWER_ALREADY_RECORDED");
  }

  const parsed = parseToolInput(
    presentAnswerSchema,
    withCorrelationIds(
      run.events,
      readMisrenderedPresentation(readNearMissKeys(readSerializedPresentation(input), ["artifact", "presentation"])),
    ),
  );
  if (!parsed.ok) {
    /*
      The same worked example the report refusal carries, for the same measured reason and one
      call earlier in the arc.

      One model showed both halves in a single run. Refused on `compose_report`,
      it took the example and got the report right on its next turn — the loop of twenty-eight
      identical refusals was gone. It was then refused on `present_answer`, which had no
      example, and it never tried again: the run scored `no-answer` having done every piece of
      the work. A contract restated is what a model has already failed to apply; an instance is
      what it can copy.
    */
    const example = offersRefusalExamples(context.modelId) ? exampleAnswerCall(run.events) : undefined;
    return {
      kind: "unavailable",
      reasonCode: "INVALID_TOOL_INPUT",
      /*
        The failing paths, which this refusal alone was assembled without — and the omission cost a
        cell that had already been won.

        `lfm2:24b` on data-analysis: told to present before reporting, it called `present_answer`
        three times in a row and read back the same two sentences each time, the generic refusal
        and the contract. It never learned which field was wrong, stopped trying, and went to
        `compose_report` — whose refusal DID name its field. Same run, same model, same validator:
        the sibling refusal is actionable and this one was not, and the run scored `no-answer`
        holding the answer.

        `invalidEvidenceInput` states the reasoning this now follows and states it about these
        exact paths: "restating a rule the model has read and misapplied is not what it is
        missing. The field that failed is." That was applied to the two evidence tools and this
        one was left behind. `detail` is the same paths again for the LEDGER, which is what makes
        a repeated refusal diagnosable afterwards rather than a bare code three times over.
      */
      detail: parsed.problems,
      modelText: [
        `${UNAVAILABLE_TEXT.INVALID_TOOL_INPUT} (${parsed.problems})`,
        // Before the contract, because a run that misplaced the id has not reached the
        // presentation yet — and the contract answers a question it did not ask.
        ...(isAnswerShapeFailure(parsed.problems) ? [AGENT_ANSWER_SHAPE] : []),
        AGENT_ANSWER_CONTRACT,
        ...(example === undefined ? [] : [`A call this run could make right now: ${example}`]),
      ].join(" "),
    };
  }

  const artifact = producedArtifact(run.events, parsed.value.artifact);
  if (artifact === null) return unavailable("ANSWER_ARTIFACT_UNKNOWN");
  /*
    Only a statement read may be the ANSWER (#373 review): `isStatementReadOperation`, which is
    the language's `readOperation` and nothing else - neither a language's plan nor its profile.

    `producedArtifact` asks "did this run produce that?", which is the right
    question for a CITATION and the wrong one for an answer. A claim may rest on a plan
    the run read (that is what `recommend_change` is built on), so narrowing that path
    would make an honest report uncomposable. An answer is a different act: it nominates
    one result as WHAT THE QUESTION ASKED FOR, hands its statement to the rail, and is
    what `agent-data-analysis.1` counts. Without this, a run could present a
    `sql.explain.estimate` artifact, the engine's DESCRIPTION of a statement, with no
    data read, no rows and no measured duration, and satisfy the workflow's verdict
    without ever having read the data it was opened to analyse.

    **A profile is excluded too, and that is a decision rather than a side effect.** A
    profile IS a real reading of data, so the question is honest. Three things settle it:
    it returns COUNTS the server composed from the run's own inventory rather than rows
    the model asked for, so what would be shown is not an answer to the user's question
    but an aggregate about a table; its statement is the server's, so there is nothing of
    the model's to hand to an editor, which is why it could never have been presented
    anyway (`statementBehind` returns null for it, and today that is the refusal it
    gets); and its single aggregate row fails `CHART_TOO_FEW_ROWS` on every chart. So
    admitting it would only change which refusal it is given, and the refusal it is
    given now is the true one, which is the whole point of moving this check ahead of
    the statement.

    The check goes BEFORE `statementBehind`, because a plan step DOES carry a drafted
    statement: a check placed after it would have accepted the plan outright.

    One consequence, recorded rather than left to be discovered: the auto-execute gate's
    first condition, "this run executed that exact statement", can no longer FAIL from
    this layer, because the only artifact presentable is a read whose own drafted
    statement is by construction among `executedStatements`. Presenting a plan was the
    one way to reach it. The condition stays in `auto-execute.ts` anyway: it is pure and
    enumerated over every combination there, and a gate guarding an unbounded execution
    path must not depend on which artifacts some other layer happens to admit.
  */
  if (!isStatementReadOperation(artifact.operationId)) {
    /*
      And WHICH result would have been taken, when the run is holding one.

      Fifteen `qwen3:1.7b` data-analysis runs were read together and FOURTEEN were refused here on
      their first `present_answer`, every one having cited a plan or a profile. Eight of the
      fifteen held a good read at that moment; four of those eight never found it, and were told
      to run a read they had already run.

      The sentence stays as it is for the seven that had read nothing — "run the read first if you
      have not" is the whole answer there, and naming an id would mean inventing one. What is
      added is for the other eight, and it is a value this layer is already computing:
      `presentableArtifact` is what `exampleAnswerCall` builds its worked call from. That call is
      behind `refusalExamples` because a whole call is long enough to crowd a small model's turn.
      An id is not, so it goes to everyone — the same reasoning the answer notice states one step
      later, that being told to cite something "somewhere" and being handed the characters are
      different instructions.
    */
    const instead = presentableArtifact(run.events);
    // Captured beside the schema failures, because this refusal is reached AFTER the schema and so
    // was invisible to a dump that only fires on a parse failure. `granite4:3b` loses its analyze
    // cell to this code 28 times a sweep, and the two readings it could have - nothing readable
    // existed, or the named alternative was ignored - call for opposite fixes. The cited operation
    // and whether an alternative was offered are what tell them apart.
    const detail =
      instead === undefined ? undefined : `this run already read ${resultNameOf(run.events, instead)}, present that`;
    const reason = runServerPack(context.statementLanguage, context.connection.type).answerNotADataRead;
    return {
      ...unavailable("ANSWER_NOT_A_DATA_READ", detail),
      modelText: detail === undefined ? reason : `${reason} (${detail})`,
    };
  }
  const sql = statementBehind(run.events, artifact.correlationId);
  if (sql === null) return unavailable("ANSWER_STATEMENT_UNKNOWN");

  const name = resultNameOf(run.events, artifact.correlationId);
  const shown = parsed.value.presentation;
  let presentation: AgentAnswerPresentation = { kind: "table" };
  if (shown.kind === "chart") {
    const spec: AgentChartSpec = {
      type: shown.spec.type,
      x: shown.spec.x,
      // The tuple cast is carried by the schema's `.min(1)`, which the type system
      // cannot see; an unreachable emptiness guard would be a line no test can cover.
      y: shown.spec.y as [string, ...string[]],
      caption: shown.spec.caption,
    };
    const refusal = refuseChartSpec(context, artifact, name, spec);
    if (refusal !== null) return refusal;
    presentation = { kind: "chart", spec };
  }

  const handover = decideHandover(context, run, sql, artifact);
  return {
    kind: "answered",
    answer: { sql, artifact, presentation, ...handover },
    // The caption is the model's prose and the columns are the engine's text, so
    // neither is echoed here. What the model is told is what happens next: the chart
    // shows the result, and the claims are what say what it means — and, when the
    // gate declined, why, so the report it writes next is not written beside a
    // statement the user can see was not run.
    //
    // It also names the id to cite, which is the verdict's third arm said at the one
    // moment it is free to satisfy (#350). The model is holding that id; being told to
    // cite it "somewhere" and being handed the characters are different instructions,
    // and the second is the one a confused model can act on.
    modelText: `Answer recorded against result ${name}, shown as a ${presentation.kind}. ${HANDOVER_MODEL_TEXT[handover.handover]}${handover.handoverWarning === undefined ? "" : ` ${handover.handoverWarning}`} Now call compose_report: the presentation shows the result, the claims are the answer. At least one claim must cite ${name}.`,
  };
}

export function composeReportTool(
  context: AgentToolContext,
  run: Pick<AgentRunRecord, "runId" | "events">,
  input: unknown,
): AgentReportOutcome {
  if (context.mode !== "agent") return unavailable("MODE_HAS_NO_TOOLS");

  // The event log has to be THIS run's. Without this the type would promise a check
  // it does not perform: a caller handed another run's record would happily verify
  // that run's correlation ids and compose a report citing evidence this run never
  // produced.
  //
  // A THROW rather than a refusal: the model cannot cause this and cannot fix it, so the only
  // thing a model-visible `UNVERIFIABLE_EVIDENCE` would achieve is an endless loop of
  // correctly-cited reports being rejected while the wiring bug stays invisible.
  if (run.runId !== context.runId) {
    throw new Error("agent tool layer: the report's run record does not belong to this run");
  }

  /*
    Named before the schema is asked, because the schema's own answer here is the one a model
    cannot act on: it reports `claims: expected array, received string`, which a model that
    serialized an array agrees with. Reached only where the read above could not recover the
    value, so a properly serialized array never sees this.
  */
  if (claimsArrivedAsUnparseableText(input)) return unavailable("INVALID_TOOL_INPUT", AGENT_CLAIMS_NOT_JSON);
  const parsed = parseToolInput(
    reportSchema,
    readMisfiledEvidence(
      readUndiscriminatedEvidence(
        withCorrelationIds(run.events, withoutBlankLocators(readSerializedClaims(input))),
        run.events,
        context.workflowType,
      ),
      run.events,
      context.workflowType,
    ),
    // `present_answer` refuses a run holding no data read of its own - `ANSWER_NOT_A_DATA_READ`,
    // 188 of them beside the 382 deliveries of the sentence that sends models there. Naming it as
    // the destination for `presentation` is only an instruction where it could accept the call.
    presentableArtifact(run.events) === undefined ? new Set(["present_answer"]) : undefined,
  );
  if (!parsed.ok) {
    return invalidEvidenceInput(
      parsed.problems,
      offersRefusalExamples(context.modelId) ? exampleReportCall(run.events) : undefined,
    );
  }

  const claims: AgentReportClaim[] = [];
  for (const claim of parsed.value.claims) {
    // One implementation of "does this citation name something the run produced",
    // shared with `recommend_change`: two would be two things to keep equal, and the
    // one that drifted would be the one letting an uncited claim through.
    if (!claim.evidence.every((reference) => verifiedAgainst(run.events, reference))) {
      // Asked of the WHOLE claim list rather than this one claim, so the path it names is
      // the one the model sent — a per-claim reader would say `claims.0` for every claim.
      // Captured for the same reason the schema failures are: this refusal NAMES the citable ids
      // and models go on citing something else - one `granite4.2:3b` optimize run was refused here
      // fourteen times and spent its whole 450-second budget in the loop. The paths cannot say
      // what it cited instead, and that is the only thing that would explain the loop.
      return unavailable("UNVERIFIABLE_EVIDENCE", unverifiableCitation(context, run.events, parsed.value.claims));
    }
    claims.push({
      claim: claim.claim,
      // The tuple cast is carried by the schema's `.min(1)`, which the type system
      // cannot see. An unreachable emptiness guard here would be a line no test
      // could cover, so the guarantee stays where it is enforced.
      evidence: claim.evidence as [AgentEvidenceReference, ...AgentEvidenceReference[]],
    });
  }

  return {
    kind: "composed",
    claims,
    // The claims themselves are the model's own prose and are NOT echoed: they go
    // into the run record, where a reader sees them with their citations attached.
    modelText: `Report composed: ${claims.length} claim(s), each carrying at least one evidence reference this run produced.`,
  };
}
