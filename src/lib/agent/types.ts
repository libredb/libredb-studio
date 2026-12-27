/**
 * Durable domain contracts for one agent run (#329, epic #325).
 *
 * These are the PRODUCT's types, not the runtime's: a run, the semantic events
 * it emits, the schema snapshot it reasons over, and the two kinds of pointer
 * that let a report cite something without carrying it. The workflow SDK's
 * message, tool-call and stream shapes are deliberately NOT re-modeled here —
 * they are the transport, they change with the pinned version, and a durable
 * record that embedded them would have to migrate every time it moved.
 *
 * Everything in this file is inert by construction: identifiers, enumerated
 * strings, numbers, plain records and arrays of the same. No `Date`, no `Map`,
 * no provider handle, no result set. That is what makes a run resumable — the
 * whole record is JSON, so the state a restarted process reads back is exactly
 * the state the previous one wrote (`state-guard.ts` enforces the same rule at
 * runtime for the open-ended fields, and the contract fixtures in
 * `tests/unit/lib/agent/types.test.ts` assert the round trip).
 *
 * Three shapes carry a decision rather than just data:
 *
 *  - `AgentToolRefusal` is a closed union whose POLICY variant declares no field
 *    a consumer can READ engine text from: `refusal.message` does not compile
 *    unless the code has already narrowed to the database-error variant. That is
 *    the structural half of "a policy denial is never fed back to the model as if
 *    it were bad SQL", and the deny code comes from `PolicyDenyCode` itself, so
 *    the two vocabularies cannot drift. The bound is on reads, not on the runtime
 *    object: excess-property checking only fires on a fresh literal, so a widened
 *    object assigned through a variable still carries its extra field at runtime.
 *    Anything that serializes a refusal into a prompt must therefore project the
 *    fields it wants rather than spreading the whole value.
 *  - `AgentReportClaim.evidence` is a non-empty tuple type, so a claim with
 *    nothing backing it is inexpressible rather than merely discouraged.
 *  - `AgentRunActor` records a session and a role, and no execution mode. The
 *    policy layer owns its own mode vocabulary (`policy.ts`) and the server
 *    supplies it when a tool call reaches the pipeline; a persisted run may
 *    never be the thing that names its own privilege.
 *
 * A run's event log is the record's only history: artifacts and evidence are
 * reachable THROUGH the events that produced them rather than duplicated into
 * parallel lists, because two lists of the same facts are two things a resumed
 * run could disagree with itself about.
 */

import type { Role } from "@/lib/auth";
import type { LLMProviderType } from "@/lib/llm/types";

import type { ErrorRecord } from "@/lib/db/error-record";
import type { ExecutionProfileDenyCode } from "@/lib/db/errors";
import type { PolicyDenyCode } from "@/lib/db/operations/policy";
import type { AgentStatementViolation } from "@/lib/db/operations/statement-guard";
import type { AgentChartSpec, ColumnSchema, ForeignKeySchema, IndexSchema } from "@/lib/types";
import type { ObjectRole } from "@/lib/db/types";
import type { EditorLanguage } from "@/lib/db/editor-language";
import type { AgentStatementLanguageId } from "./agent-manifest";
import type { AgentAttachment } from "./attachments";
import type { AgentColumnValuesRequest } from "./column-values-request";
import type { ModelWindow } from "./context/window/model-window";
import type { AgentContextCharge, AgentContextRowBudget, AgentContextUnavailableCode } from "./context-snapshot";
import type { AgentPackReadingDenyCode } from "./languages/pack";
import type { AgentGoalShortfall, AgentGoalVerifierId } from "./goal-verifier";
import type { AgentSchemaToolName } from "./schema-tools";
import type { AgentToolName } from "./tools";
import type { AgentInventoryNoun } from "./inventory-noun";
import type { PlanDraftRequestCheck, PlanStatementIdentifiers } from "./plan-statement";
import type { AgentPlanSummary } from "./plan-summary";
import type { AgentTableProfile } from "./table-profile";

declare const declaredReadingDenyCode: unique symbol;

/**
 * A code a provider package's curated reading is refused with (`refusals[].code` of the reading), stored bare in a
 * `reading-refused` refusal's `reasonCode`: the package's spelling, byte-equal, branded so a bare string is not one.
 * A ledger line holding one is read by the run's language whatever the installed catalog states, so a reader indexes
 * no record of Studio's with it, and resolves it with `Object.hasOwn` first (the timeline's `describeRefusal`).
 */
export type AgentDeclaredReadingDenyCode = string & { readonly [declaredReadingDenyCode]: true };

declare const declaredEvidenceKind: unique symbol;

/**
 * The kind a provider package's curated reading states for an event it writes (`evidence.event`, or a refusal's
 * `event.kind`), stored byte-equal as the `event` of Studio's `declared-evidence` event, branded so a bare string is
 * not one. Only `composeDeclaredReadings` in `languages/declared-readings.ts` brands a spelling it reads from the
 * installed catalog; a stored spelling the run's language no longer states is still read, and said in Studio's
 * sentence.
 */
export type AgentDeclaredEvidenceKind = string & { readonly [declaredEvidenceKind]: true };

declare const declaredCardChange: unique symbol;

/**
 * The change word a provider package's recommendation card states (`statementLanguageData.agent.card.change`), stored
 * byte-equal as the `change` of a `recommendation` event the card records, branded so a bare string is not one. Only
 * `composeDeclaredCard` in `languages/declared-card.ts` brands the word it reads from the installed catalog; a stored
 * word the run's language no longer declares is still read, and said in Studio's sentence.
 */
export type AgentDeclaredCardChange = string & { readonly [declaredCardChange]: true };

/**
 * Where the settings that drove a run came from — for THIS model, not for the server.
 *
 * A named type rather than an inline union because two places need the same shape: the ledger
 * event that records it, and `model-tuning`'s projection from its own status onto it. Spelled
 * twice, the two would drift, and the drift would be invisible — both sides would still compile.
 *
 * `operator` means the operator's document supplied THIS model's entry. A document that was applied
 * but says nothing about the model a run used did not drive that run, and reads `bundled`.
 *
 * NO PATH, and that is a boundary rather than an omission. This event is part of the run record,
 * and `GET /api/agent/runs/[runId]` serves that record — with its events — to the run's OWNER, who
 * is an ordinary user: `agent-run-access.ts` matches on `actor.sessionId` and asks for no role. An
 * absolute server path here would be topology handed to every user who starts a run, and hiding it
 * in the panel would not help, because the API is where it would leak. The digest identifies WHICH
 * version drove the run without saying where the file lives, and which file that is belongs to
 * `GET /api/agent/config`, which is admin-only and says so.
 */
export type AgentRunTuningProvenance =
  | { readonly origin: "bundled" }
  | { readonly origin: "operator"; readonly digest: string }
  | { readonly origin: "operator-ignored" };

/**
 * Which surface a run drives. Planning is TOOLLESS — the model is handed no tool at
 * all — which is why it is not one of the policy layer's execution modes and why no
 * statement of the model's ever reaches the pipeline.
 *
 * It used to say "zero database operations", and the grounding design of 2026-08-15
 * made that false rather than merely imprecise: the SERVER now reads this connection's
 * catalog and its estimated statistics before the first turn, because a plan mode
 * that had seen no schema produced the plan it would have produced for any database
 * in the world. What the mode still promises, unchanged, is the narrower and more
 * useful claim — it runs no statement of the user's, writes nothing, and hands every
 * statement it drafts to the user to run themselves.
 */
export type AgentRunMode = "planning" | "agent";

/**
 * What a person lets a question do: read data, suggest a query and run none, or read what the server reports about
 * itself (#3890). It decides the mode and the workflow (`AGENT_PERMISSIONS` in `permission.ts`).
 */
export type AgentPermission = "read-data" | "suggest-only" | "server-activity";

/**
 * WHAT a run is for, which is a different axis from HOW it executes (#325, #330 T2).
 *
 * The epic pins three independent axes — `executionMode`, `workflowType`,
 * `connectionScope` — and they are deliberately never merged into one `mode` field.
 * Merging them was the obvious economy and it is the wrong one: a planning run of a
 * query optimization and an agent run of one differ in what they may DO, not in what
 * they are FOR, and a single field would have to enumerate the product of the two.
 *
 * Like `mode`, this is decided when the run opens and read from the run's own record
 * thereafter. `selectAgentTools` and `verifyRunGoal` are both functions of it, so a
 * later request cannot widen a run after it opens — not because a filter rejects one,
 * but because there is no parameter through which a workflow could arrive twice.
 */
export type AgentRunWorkflowType =
  "investigation" | "query-optimization" | "database-assessment" | "operations" | "data-analysis";

/**
 * What a run is for when nothing said.
 *
 * Also what a ledger written before the field folds to, and that is a READING rather
 * than a fallback: an investigation is the only thing this runtime could do when
 * those ledgers were written, so answering anything else would be inventing a fact
 * about a run nobody can go back and ask.
 */
export const DEFAULT_AGENT_WORKFLOW_TYPE: AgentRunWorkflowType = "investigation";

/**
 * WHERE a run's workflow came from: the server classified the objective into it, or
 * a person picked it.
 *
 * Not a second way to say what the workflow IS — nothing downstream branches on this,
 * and `selectAgentTools` never sees it. It exists because the surface owes the user a
 * different sentence in each case, which the panel up to #3891 showed. A workflow the user chose needs no explanation; a
 * workflow inferred from their objective needs both the claim ("opened as Optimize")
 * and the way out of it ("change"), and that affordance has to survive a page reload,
 * which is only possible if the provenance is on the run rather than in the panel's
 * memory of the request it sent.
 */
export type AgentRunWorkflowSource = "inferred" | "chosen";

/**
 * Where a workflow came from when nothing said, and — like `DEFAULT_AGENT_WORKFLOW_TYPE`
 * — a READING of history rather than a fallback.
 *
 * A header written before this field folds to `"chosen"` because there was no
 * classifier then: the client sent an explicit `workflowType` on every open request,
 * so those runs genuinely did carry a workflow somebody picked. Folding them to
 * `"inferred"` would offer their readers a "change" affordance against a
 * classification that never ran, and would credit a decision to a model that made
 * none.
 */
export const DEFAULT_AGENT_WORKFLOW_SOURCE: AgentRunWorkflowSource = "chosen";

/**
 * What the READING of the objective produced, as against where the workflow came from.
 *
 * `workflowSource` says who decided; this says how that decision went. They are two
 * facts because a classifier that fell back still produced an inferred workflow: the
 * run genuinely was not asked for by anyone, and it genuinely was not read out of the
 * objective either. Collapsing them would leave the surface stating one of those as
 * the other, which is precisely what it may not do — the fallback must be said as a
 * fallback and never presented as a verdict.
 *
 *  - `"classified"` — a classifier read the objective and named this workflow.
 *  - `"unclassified"` — a classifier was asked and reached its documented fallback: a
 *    model failure, a timeout, an empty reply, or a reply naming no workflow this
 *    build served. Only runs of an earlier Studio carry it: a question names its permission.
 *  - `"unrecorded"` — no classifier outcome is recorded for this run. That is the
 *    truth for every run somebody CHOSE the workflow of, since nothing classified
 *    anything, and it is also the only honest answer for a header written before this
 *    field existed.
 *
 * Nothing downstream branches on it, and no surface shows it today: a question names its
 * permission, so nothing is inferred any more. It is kept for the runs that recorded it.
 */
export type AgentRunWorkflowReading = "classified" | "unclassified" | "unrecorded";

/**
 * What a header that carries no reading means — and the reason it is `"unrecorded"`
 * rather than either of the other two, which is the whole point of there being three.
 *
 * Both alternatives are claims the record cannot support. `"classified"` would present
 * a fallback as a verdict on every run written by a writer that had a classifier and
 * did not record its outcome — the exact defect this field was added to end, since a
 * panel that reloads reads the record and nothing else. `"unclassified"` is the mirror
 * error and is worse where it is visible: it asserts that a reading FAILED, and it can
 * contradict the very workflow beside it, saying "your objective could not be
 * classified, so the run investigates" over a run whose header says `operations`.
 *
 * So the absent case is folded to the one answer that is true of it: nothing here
 * records how the workflow was read. A surface owes such a run a third sentence rather
 * than one of the two it has.
 *
 * Note what this does NOT cost. A ledger written before the classifier existed folds
 * its SOURCE to `"chosen"` (`DEFAULT_AGENT_WORKFLOW_SOURCE`), and a chosen run is owed
 * no sentence at all — so on those runs this default is never read, and its whole
 * reach is the generation of headers that carried a source without a reading.
 */
export const DEFAULT_AGENT_WORKFLOW_READING: AgentRunWorkflowReading = "unrecorded";

/**
 * Which workflows present an answer: `tools.ts` offers `present_answer` to a run of one of these and to no other.
 *
 * A total record of booleans, because the browser reads it too and `tools.ts` is the server's database seam. The
 * binding to the tool set is held by `tools.test.ts`, over every workflow.
 */
export const AGENT_WORKFLOW_PRESENTS_ANSWER: Readonly<Record<AgentRunWorkflowType, boolean>> = Object.freeze({
  investigation: false,
  "query-optimization": false,
  "database-assessment": false,
  operations: false,
  "data-analysis": true,
} satisfies Record<AgentRunWorkflowType, boolean>);

/**
 * Which workflows SEND A STATEMENT the engine has to run under a read-only path — and
 * therefore which ones can be offered at all on an engine whose provider implements no
 * such path.
 *
 * A property of the workflow, stated here beside `AGENT_WORKFLOW_PRESENTS_ANSWER`
 * rather than a list inside the route that refuses, and for the same reason: the set is
 * then explicit, total over the union, and pinned to the tool sets by a test instead of
 * being a claim a reader has to re-derive from each variant's `tools` in `agent-manifest.ts`. A new workflow stops
 * this file compiling until somebody decides whether it drafts SQL, which is the
 * question that decides where it may run.
 *
 * `operations` is the false one, and it is the whole reason this record exists rather
 * than a blanket rule about agent mode. Its tools are the curated provider readings
 * the run's engine offers (Studio's grant of its agent readings, its engine record's `grants.agentReadings`),
 * served on the engine's read-only metadata session, which does not require read-only statements
 * (`getOrCreateReadOnlyMetadataSession` in `src/lib/db/factory.ts`). A refusal that ignored this axis
 * would withhold from most relational, document and key-value engines a workflow
 * that runs on them today (#411). Where it does not open is decided by the other axis,
 * the `agent-readings` requirement in `agent-manifest.ts`: an engine that offers no
 * reading is refused the workflow in agent mode.
 *
 * It says nothing about PLAN mode, which drafts on every engine and executes nothing it
 * drafts: a caller reading this record has to have established the mode first, exactly
 * as `selectAgentTools` does.
 *
 * The binding to the tool set is not left to prose. `tools.test.ts` asserts, over every
 * workflow, that `selectAgentTools` offers a tool whose operation carries a STATEMENT
 * exactly when this record says true — so a workflow that gains such a tool without the
 * flag (it would open on an engine that then refuses its first statement) or the flag
 * without the tools (it would be withheld from an engine it runs on) fails the build
 * rather than shipping the mismatch.
 */
export const AGENT_WORKFLOW_SENDS_STATEMENTS: Readonly<Record<AgentRunWorkflowType, boolean>> = Object.freeze({
  investigation: true,
  "query-optimization": true,
  "database-assessment": true,
  operations: false,
  "data-analysis": true,
} satisfies Record<AgentRunWorkflowType, boolean>);

/** A run that has stopped, and why. Terminal states are never re-entered. */
export type AgentRunTerminalStatus = "succeeded" | "failed" | "cancelled";

/**
 * How a run asks its model for a tool call.
 *
 * `native` is the OpenAI tool-call format the SDK speaks. `prompted` is the fallback for
 * a model that cannot speak it: the tools are described in prose and the reply is read
 * back for one action (`prompted-tools.ts`). Both end at the same schema and the same
 * audited pipeline — the protocol decides how the model is ASKED, never what it may do.
 */
export type AgentToolProtocol = "native" | "prompted";

export type AgentRunStatus = "queued" | "running" | "paused" | AgentRunTerminalStatus;

/** A `recommendation` event a card of Studio's own recorded, told apart from a declared card's by its change word. */
export type AgentStudioRecommendation = Exclude<
  Extract<AgentRunEvent, { kind: "recommendation" }>,
  { readonly change: AgentDeclaredCardChange }
>;

/** A `recommendation` event of a word none of Studio's own cards records: a declared card's, read by its word. */
export type AgentDeclaredRecommendation = Exclude<
  Extract<AgentRunEvent, { kind: "recommendation" }>,
  AgentStudioRecommendation
>;

/**
 * The change words Studio's own card records, total over the event's arms, so an arm added to the contract does not
 * compile until it is listed: the statement card's two, the words the provider SDK reserves for Studio's card
 * (`AGENT_STUDIO_CARD_CHANGES`, refused to a declared card as `agent-card-change-studio`), so no declared card shares
 * one. A stored card of any other word, one an earlier Studio's own card recorded included, is read as a declared card.
 */
const STUDIO_RECOMMENDATION_CHANGES: Readonly<Record<AgentStudioRecommendation["change"], true>> = Object.freeze({
  index: true,
  rewrite: true,
});

/**
 * Whether `event`, a stored recommendation, carries a change word of one of Studio's own cards. A reader asks first
 * whether the run's language declares a card of the event's word (`readDeclaredCardEvent` in
 * `languages/declared-words.ts`, with the card the installed catalog's language states on the server and the run's
 * engine's card words in the browser); a word that is neither is a card its provider package no longer declares, said
 * in Studio's sentence.
 */
export function isStudioRecommendation(
  event: Extract<AgentRunEvent, { kind: "recommendation" }>,
): event is AgentStudioRecommendation {
  return Object.hasOwn(STUDIO_RECOMMENDATION_CHANGES, event.change);
}

/**
 * The terminal statuses as a set, EXHAUSTIVE by construction.
 *
 * `satisfies Record<AgentRunTerminalStatus, true>` is the whole point: adding a member
 * to that union stops this file compiling until it is named here. A hand-written
 * `Set<string>` keeps compiling and silently answers "not terminal" for the new one,
 * and on the follow-up path that is a legitimate conversation refused with a message
 * that names nothing — the caller is told only that the run may not be continued.
 *
 * The panel's `OPEN_STATUSES` is deliberately NOT derived from this: `queued |
 * running | paused` is drift-safe on its own, since a new terminal status correctly
 * reads as not open. This one is the direction that needed pinning.
 */
const TERMINAL_STATUS_MEMBERS = {
  succeeded: true,
  failed: true,
  cancelled: true,
} satisfies Record<AgentRunTerminalStatus, true>;

export const AGENT_TERMINAL_STATUSES: ReadonlySet<AgentRunStatus> = new Set(
  Object.keys(TERMINAL_STATUS_MEMBERS) as AgentRunTerminalStatus[],
);

/** The parts of a request to the model, as `context/assemble.ts` counts them (#3887). */
export type RequestPart = "instructions" | "schema" | "conversation" | "notes" | "attachments" | "question" | "steps";

/** What the model's server said of its own failure, each part only where it stated one. */
export interface AgentModelError {
  readonly status?: number;
  /** The server's own name for the error, as `invalid_api_key`. */
  readonly code?: string;
  readonly message: string;
}

/**
 * What is known of the model's context window at the end of a run, in tokens. Each member is present only where it was
 * stated: an absent one is unknown, never zero.
 */
export interface AgentModelWindow {
  /** The window: as the provider's refusal states it, or as Studio read it before a run it did not start. */
  readonly limitTokens?: number;
  /** The size of the refused request, as the provider counted it. */
  readonly requestedTokens?: number;
  /** The largest part of a request that could not be made smaller (#3887), by Studio's estimate. */
  readonly largest?: { readonly part: RequestPart; readonly tokens: number };
}

/** What the last request of a drive took of the model's window (#3887). */
export interface AgentContextUse {
  readonly usedTokens: number;
  /** As the server or the setting states it, or the limit a refusal stated. Absent where nobody did. */
  readonly windowTokens?: number;
  /** Whether the model server counted `usedTokens`. Otherwise it is Studio's estimate. */
  readonly measured: boolean;
  /** How many earlier questions of the conversation were not sent in full (#3888). Absent where all were. */
  readonly earlierShortened?: number;
}

/**
 * Why a drive could not carry a run, in terms a user can act on.
 *
 * A closed union rather than the error's own message, and that is the point: the
 * text of a failure is written by a model provider, a driver or a connection
 * resolver, and none of them promise to keep a credential, a host name or an
 * internal path out of it. What reaches the panel is one of these labels, chosen
 * from the error's TYPE; the message stays in the server log where the operator
 * who can act on it already looks. The one exception is a provider package's own
 * profile refusal sentence, recorded beside the label under the engine's grant of
 * its own words and through core's scrub (`run-finished.packageSentence`).
 *
 * `internal` is the honest default. A reason is added here only when a user could
 * do something different knowing it — collapsing an unrecognised failure into a
 * specific label would be a claim the classifier cannot support.
 */
export type AgentRunFailureReason =
  /** No usable model: unconfigured, or the provider could not be reached. */
  | "model-unavailable"
  /**
   * The provider is there and answering, and is refusing on volume. The only model
   * failure that fixes itself, and the one worth telling apart from the rest: a
   * misconfiguration needs an operator, a quota needs a minute.
   */
  | "model-rate-limited"
  /** The provider rejected the credentials. An operator fixes this; retrying does not. */
  | "model-unauthorized"
  /**
   * The provider answered that the request holds more tokens than the model's context window. The question, or the way
   * the model is served, has to change. `run-finished.modelWindow` holds the numbers the provider stated.
   */
  | "context-overflow"
  /**
   * The model is served with fewer tokens than the agent starts with (`AGENT_MINIMUM_WINDOW`), so the drive sent no
   * turn. `run-finished.modelWindow.limitTokens` holds the window, and the drive's `driver-resolved.window` what
   * decided it.
   */
  | "context-window-too-small"
  /**
   * The connection's engine has no read-only statement path under a declared boundary,
   * or is not on Studio's review record of the engines agent statements run on
   * (its engine record's `agentExecution` grant, `PROFILE_ENGINE_NOT_REVIEWED`), so this run could never
   * have been permitted on it. A property of the connection the
   * user chose, not a fault of the server — which is why it is not `internal`.
   *
   * NARROWER for the `operations` workflow (#325), and narrower is all it is. That
   * workflow's own reads go through the curated provider methods its engine offers to
   * agent mode (Studio's grant of its agent readings, its engine record's `grants.agentReadings`; an engine granted none is
   * refused the workflow by the `agent-readings` requirement, not by this reason),
   * on the read-only metadata session, so it never asks for a read-only
   * STATEMENT path; and since #411 it takes a server-side catalog capture before its
   * first turn, which does acquire a profile. WHICH profile depends on the reading, and
   * that is what keeps this reason out of an operations run (#414): the composed catalog
   * read takes `agent-read-only` and is composed only for the two dialects that HAVE a
   * read-only profile, while every other dialect asks its provider to describe its own
   * schema under `agent-operations`, whose gate does not require `queryReadOnly`. An
   * acquisition IS attempted on all nine — the sentence here used to say none was, which
   * was true only until the second reading existed. What survives is the conclusion: the
   * profile whose acquisition would be refused is never the profile that capture asks for
   * on an engine that would refuse it, while every engine whose overlay supplies a
   * `catalogCapture` is on the review record, which the shipped record is and the language
   * census holds. On such an engine off the record the capture is refused
   * `PROFILE_ENGINE_NOT_REVIEWED` and a plan or operations run begins ungrounded.
   *
   * ONLY the engine's own refusal, since B47: the other causes of the same error type
   * are `agent-credential-unusable`, the three principal and server reasons and
   * `profile-target-unsupported` below.
   */
  | "engine-unsupported"
  /**
   * The engine runs agent mode, and the profile cannot be granted against THIS target:
   * a server on the engine's wire protocol whose read-only enforcement is not measured
   * (a compatible server on a document or a relational engine's wire), or an in-memory database.
   *
   * Split out of `engine-unsupported` because that sentence ("it offers no read-only
   * execution profile") is false of the engine and sends the user away from one that
   * works: the repair is to point the connection at the measured server itself, or at a
   * database file. `PROFILE_UNSUPPORTED_TARGET` is the one code that reaches it.
   */
  | "profile-target-unsupported"
  /**
   * The connection's agent credential could not be applied, so the profile was
   * refused before any provider existed — on ANY engine, including the two the agent
   * executes on.
   *
   * Split out of `engine-unsupported` (B47) because `resolveAgentCredential` raises the
   * same `ExecutionProfileError` for a credential that is half-configured, sealed under
   * a key that no longer decrypts, or set alongside a connection string. Told the engine
   * sentence, an operator who had rotated the secret key read something false about
   * their database and nothing about the one field they could fix. The error's reason
   * codes (`AGENT_CREDENTIAL_UNRESOLVABLE`, `AGENT_CREDENTIAL_WITH_CONNECTION_STRING`)
   * already carried the distinction; this is where it becomes visible.
   */
  | "agent-credential-unusable"
  /**
   * The connection's engine is read by agent mode only beneath read roots its seed entry declares, and it declares
   * none, so the profile was refused before anything was sent. The engine is supported and the credential is not at
   * fault: the repair is the seed entry's `agentReadRoots`. `READ_ROOTS_REQUIRED` is the one code that reaches it, and
   * the runs route refuses a Start under the same name before a run exists.
   */
  | "read-roots-required"
  /**
   * The database principal this run would have executed as holds privileges the
   * read-only boundary cannot contain, so the execution profile refused it. The engine
   * IS supported and the credential WAS applied: what failed is the principal it names,
   * a database user or, on an engine that authenticates by token, the token.
   *
   * Split out of `engine-unsupported` the same way and for the same reason B47 split
   * `agent-credential-unusable` out of it. `PROFILE_PRIVILEGES_TOO_BROAD` is the one code
   * that reaches it: raised by an engine's execution profile for a superuser, for a principal
   * that is unverified or too broad, or for a user whose privileges reach past
   * reads of the connection's own database. Folded into the engine reason, every one of
   * those told the user to investigate a different connection while the fix was one user:
   * measured on one engine's fixture, where the administrator, the only credential this repository's
   * own `database-compose.yml` ships for it, is refused by the profile, and the least-privilege
   * `libredb_agent` principal beside it is accepted.
   *
   * Ledgers written before the two reasons below existed recorded those causes here too,
   * so this reason keeps its meaning for them: a principal the profile would not run as.
   */
  | "agent-principal-refused"
  /**
   * The database principal this run would have executed as LACKS a privilege the
   * read-only path itself needs, so the execution profile refused it rather than run
   * without that layer: one engine's admission step compiles a candidate under a
   * plan privilege, so a plain reader cannot be admitted. It also covers a document engine's connection
   * that authenticated no user at all, which holds no read privilege to run under.
   *
   * Its own reason because the repair is the opposite of `agent-principal-refused`'s:
   * grant the credential one privilege, or connect with one that holds it, never narrow it.
   * `PROFILE_PRIVILEGES_TOO_NARROW` is the one code that reaches it.
   */
  | "agent-principal-underprivileged"
  /**
   * The server does not enforce authorization, so no user is held read-only there and
   * the profile refused the connection whoever its user is. Measured on a document engine started
   * without authorization: a user holding only the `read` role wrote, while its own
   * privileges still read as read-only (issue #1614).
   *
   * Its own reason because neither principal repair helps: narrowing the user changes
   * nothing on such a server, and granting it more is the wrong direction. The repair is
   * the server's configuration. `PROFILE_SERVER_UNENFORCED` is the one code that reaches it.
   */
  | "server-authorization-off"
  /** The run's persisted connection no longer resolves on the server. */
  | "connection-unresolvable"
  /**
   * The run's connection is a user's own stored connection (#3632), and its address, its login or its connection string
   * was changed while the run was open, so the run stopped before reading it: the run's evidence and its statements
   * belong to the database it started on. A new password, name or colour does not reach it, unless the password is
   * inside the connection string, which is compared whole.
   */
  | "connection-changed"
  /**
   * The run's seed entry is still found and open to its actor, but its type names no provider this Studio has
   * (`UnknownProviderError`, FND-1), so resolving the connection refuses it: a seed entry written for a newer Studio,
   * or a type misspelt in it. Named after the API code it mirrors, `PROVIDER_UNKNOWN`. The run has ended `failed`, so
   * the repair is the seed entry's `type`, or starting the question again in a Studio that has that provider.
   */
  | "provider-unknown"
  /** Anything else. Deliberately unspecific; the log carries the detail. */
  | "internal";

/**
 * How the loop ended — a different question from `AgentRunFailureReason`, which says
 * why a drive died before or outside the loop.
 *
 * This is the run's own account of itself, and it is what makes the difference between
 * "succeeded" and "answered" legible. A run that stops because the model composed a
 * cited report and a run that stops because the model simply had nothing more to say
 * are both `succeeded`; only this says which. Recording it is what lets a reader, the
 * panel, or a later verifier, tell a finished investigation from an abandoned one.
 */
export type AgentRunStopReason =
  /** The model called `compose_report`; the run answered with citations. */
  | "report-composed"
  /** The model answered in text and called no tool: how a run under `agent-investigation.2` ends (#3889). */
  | "answered-in-text"
  /** The model stopped calling tools. A planning run's normal end; an agent run's silence. */
  | "model-stopped"
  /** A cancellation was requested and observed between turns. */
  | "cancelled"
  /** The agent's switch was off when the run came to its next request or statement, or when a drive took it up. */
  | "agent-switched-off"
  /** The same of the switch for AI on people's own connections, on a run that reads one. */
  | "own-connections-switched-off"
  /** The wall-clock budget ran out. */
  | "deadline-exceeded"
  /** One model call did not return within its own ceiling. Retrying is reasonable. */
  | "model-timeout"
  /** The model-turn ceiling was reached with work still in flight. */
  | "turn-limit"
  /**
   * The model's own answer was stopped at the endpoint's output limit, and the run ended there.
   *
   * A different bound from every other entry here, which is why it is its own reason: the run had
   * turns and seconds left, and the model was still talking. Nothing about the run's budget was
   * exhausted. The provider stopped ONE answer part way through because it had grown past what a
   * single response may be.
   *
   * The loop asks once when it sees this (see `AGENT_MODEL_OUTPUT_LIMIT_ASKS`); a run that is cut a
   * second time ends here, because the sentence it was given had already told it to write less and
   * it did not. Ending as `model-stopped` instead, as the loop did before the finish reason was
   * read at all, told the user the model had nothing more to say about a turn the server had cut.
   */
  | "model-output-limit";

/**
 * Who started the run, persisted at start and the sole authority for authorizing
 * every later tool call — never the callback that woke the run up, never the
 * request body.
 */
export interface AgentRunActor {
  /** The principal of the session that started it (src/lib/session-principal.ts): whose run this is. */
  readonly sessionId: string;
  /** That session's display name, for log lines, written only where it is not the principal itself. */
  readonly username?: string;
  readonly role: Role;
}

/** Shape of a result, never the result: what a summary may say about rows. */
export interface AgentResultSummary {
  readonly rowCount: number;
  readonly columnNames: readonly string[];
  readonly elapsedMs: number;
}

/**
 * A pointer to a result the run produced. The rows themselves stay in the
 * artifact store (`src/lib/db/operations/artifacts.ts`, process memory, for up to
 * an hour after the run); `correlationId` is the same audit join key the
 * execution layer minted, so a reference is also how an operator finds the audit
 * line for the statement that produced it.
 */
export interface AgentArtifactReference {
  readonly correlationId: string;
  readonly runId: string;
  /** Registry-resolved operation id, never a caller-supplied string. */
  readonly operationId: string;
  readonly summary: AgentResultSummary;
}

/**
 * What backs one claim in a report. Two sources and no third: something the run
 * actually ran, or the schema it captured. A claim that can cite neither is a
 * claim the run invented.
 */
export type AgentEvidenceReference =
  | { readonly source: "artifact"; readonly correlationId: string; readonly locator?: string }
  | { readonly source: "context-snapshot"; readonly fingerprint: string; readonly locator?: string };

/**
 * One side of a before/after plan comparison (#330 T3).
 *
 * `summary` is derived on the SERVER from the artifact the run actually produced,
 * never supplied by the model: a comparison the model describes about its own work
 * is a claim, and this has to be a fact. It carries no engine text for the reason
 * `plan-summary.ts` states — a plan names tables and indexes, and those names are
 * untrusted input. What names the objects is `sql`, which the model wrote and
 * therefore already knows.
 */
export interface AgentPlanSide {
  /** The artifact this side was read from, produced under a plan-estimate operation (`PLAN_ESTIMATE_OPERATIONS`). */
  readonly correlationId: string;
  /** The statement that was explained. */
  readonly sql: string;
  readonly summary: AgentPlanSummary;
}

export interface AgentReportClaim {
  readonly claim: string;
  /** Non-empty by type: at least one reference, or the claim cannot be built. */
  readonly evidence: readonly [AgentEvidenceReference, ...AgentEvidenceReference[]];
}

/**
 * How one result is to be DRAWN — declared in `src/lib/types.ts`, and re-exported
 * here under the name the run's own contract uses.
 *
 * It is declared OUTSIDE the agent tree for a mechanical reason: the component that
 * draws it (`DataCharts`) ships in the published package, and no agent module may be
 * reachable from that package's declarations (`tests/unit/agent-package-boundary.test.ts`).
 * One declaration two trees can name beats two declarations that can disagree.
 */
export type { AgentChartSpec } from "@/lib/types";

/**
 * One entry of the inventory a run reasons over (#789).
 *
 * It was declared for a while as the old flat schema element widened with the facts that
 * shape could not carry, which is what let the agent consumers move one at a time; they
 * have all moved, so it declares its own fields and nothing in this tree names the flat
 * type any more. The fields are the same ones, spelled `readonly`: an inventory is a
 * READING, and a consumer that sorted or spliced an entry's columns in place was rewriting
 * what the model had already been shown.
 *
 * `kind` is the whole point of the widening. An entry with no kind was handed to a model
 * under whatever noun the engine's labels supplied, so a view arrived under the word
 * "table" and a run drafted an `INSERT` against it, which is the class #414 measured on
 * a key-value engine. Absent means the object surface did not answer for this entry, and absent is
 * rendered as nothing at all rather than as "table": a missing fact must not be filled in
 * with the most common value.
 *
 * `path` ADDRESSES the object and `name` LABELS it, the same split `DatabaseObject`
 * records. It is optional for exactly one reason: an entry read through the flat schema
 * surface has a qualified NAME and no segments, and no reader may split that name to
 * invent them. A table literally called `a.b` in `public` is why.
 */
export interface AgentInventoryObject {
  /** The ADDRESS a statement can be written against, qualified wherever segments were read. */
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly indexes: readonly IndexSchema[] | { readonly unavailable: string };
  /** Absent where the reading carries no relations at all, which is not the same as none. */
  readonly foreignKeys?: readonly ForeignKeySchema[];
  /** Only where the engine counts, and never a number this server derived. */
  readonly rowCount?: number;
  /** The engine's own rendering of the object's size, where it publishes one. */
  readonly size?: string;
  /** The object's segments, when the object surface supplied it. Never split from `name`. */
  readonly path?: readonly string[];
  /** The declared kind id this object was listed under, when one is known. */
  readonly kind?: string;
  /**
   * The engine's own display label, present only where it differs from `name`.
   *
   * `name` is the ADDRESS a statement can be written against, qualified wherever the
   * object surface supplied segments, because four consumers resolve a model's spelling
   * against it: `planTableProfile` reads a bare name as an unqualified target and lets the
   * engine's search path choose the relation (#345), and `context/tables.ts` compares it to
   * still-qualified foreign key targets. Ruling 2 of #789 lets the two differ - an
   * overloaded routine's last path segment carries its overload form while its label is
   * the bare name - so the label is carried beside the address rather than instead of it.
   */
  readonly label?: string;
  /**
   * Present where this connection may read only part of the object, so a read of the whole object
   * is refused: a listed object that carried `DatabaseObject.readRanges` (#1089 4.7), which is an
   * key group the user's grants do not cover. Absent means only that the listing carried no
   * `readRanges`: on an engine that declares partial reads, the user's grants cover the group. On an engine
   * that declares none, absence does not state that a read is granted.
   *
   * A mark and never the ranges: they are the connection's grants and a piece may name a key, so
   * the walk derives this from them and copies none of them (E13).
   */
  readonly partlyReadable?: true;
  /**
   * Its kind may have columns and no description of it was kept, so the empty `columns`, `indexes` and `foreignKeys`
   * say nothing about it. Absent on an object that was described and has none.
   */
  readonly columnsUnread?: true;
}

/**
 * A container above the deepest level whose children a scoped walk could not list, where the scope reads nothing
 * below it (`scopeReadsUnder` in `src/lib/db/container-walk.ts`), so the walk went on without it. A parent the walk
 * would have read below is an `AgentUnreadPart` instead.
 */
export interface AgentUnlistedParent {
  /** Its path, dotted as `unreadContainers.read` is. */
  readonly path: string;
  /** Its level's own word, singular: "Catalog", "Database". */
  readonly label: string;
  /**
   * The provider's sentence for the failed listing, on one line, a control character read as a space and a lone
   * surrogate as U+FFFD, and cut at 200 code points, the cut marked "...".
   */
  readonly reason: string;
}

/**
 * One read of the grounding walk that its provider package raised a refusal or a failure of the read for, so what it
 * would have answered is not in the inventory, while the walk went on with the rest (`readObjectInventoryForGrounding`
 * in tools.ts). A failure that says the connection or the configuration is gone, and Studio's own refusals, end the
 * walk instead.
 */
export type AgentUnreadPart = AgentUnreadPartRead & AgentUnreadPartAddress;

/**
 * Where an unread part was: a container with its level's word, or neither, for the one container of an engine with no
 * container level.
 */
export type AgentUnreadPartAddress =
  | {
      /**
       * The address the read was of, dotted as `unreadContainers.read` is: the parent of `containers`, the container
       * of the others.
       */
      readonly container: string;
      /** That container's level's own word, singular: "Catalog", "Database". */
      readonly containerLabel: string;
    }
  | { readonly container?: undefined; readonly containerLabel?: undefined };

/** What an unread part was, besides its address (`AgentUnreadPart`). */
export interface AgentUnreadPartRead {
  /** The tree read that failed, by the SDK's name of its action. */
  readonly read: "containers" | "count" | "list" | "describeMany";
  /** The declared kind id the read was of: `list` and `describeMany` only. */
  readonly kind?: string;
  /** How many objects of the folder were described before its description failed. Absent where none was. */
  readonly described?: number;
  /**
   * Studio's answer of the failure: the package's sentence through core's scrub where the engine's record grants it
   * its own words, and Studio's sentence naming the code where it does not; on one line and cut as
   * `AgentUnlistedParent.reason` is.
   */
  readonly reason: string;
}

/** One kind of a container a walk left something out of (`AgentLeftOutContainer`), by its declared words. */
export interface AgentLeftOutKind {
  /** "Table" and "Tables". */
  readonly label: string;
  readonly labelPlural: string;
  /** How many the container has. Absent where the engine gave no count and the walk did not get to list them. */
  readonly count?: number;
  /** The count is a floor, because the provider counted from a bounded read. */
  readonly atLeast?: true;
  /** How many of them the inventory holds: none, a part, or all of a kind that stands beside one that was left out. */
  readonly held: number;
}

/** A container a walk reached and did not read whole, with every kind it holds. */
export interface AgentLeftOutContainer {
  /** Its dotted path. Absent where the engine has no container level. */
  readonly container?: string;
  readonly kinds: readonly AgentLeftOutKind[];
}

/** Containers of one level a walk only counted, by the level's own words: "Schema" and "Schemas". */
export interface AgentLeftOutCount {
  readonly count: number;
  readonly label: string;
  readonly labelPlural: string;
}

/**
 * What a walk left out because an inventory holds no more (`src/lib/db/inventory-bounds.ts`) or because its time ended.
 * Names, numbers and declared words only, never a sentence of a provider.
 */
export interface AgentInventoryLeftOut {
  /** The time the walk was granted, present where it ended before the walk did. */
  readonly endedAfterMs?: number;
  /** The words of the containers' level. Absent where the engine has none, and `containers` then holds one at most. */
  readonly level?: { readonly label: string; readonly labelPlural: string };
  /**
   * The first `AGENT_LEFT_OUT_NAMED_MAX` containers that were reached and whose names are not all in the inventory:
   * those that miss relations, then those that miss only other kinds, each group in reading order.
   */
  readonly containers: readonly AgentLeftOutContainer[];
  /** How many more of them there are of which the inventory holds nothing. */
  readonly notNamed?: number;
  /** How many more of them there are of which it holds a part. */
  readonly notNamedInPart?: number;
  /** The containers the walk never came to, by level: those it did not count and those whose children it did not list. */
  readonly notReached?: readonly AgentLeftOutCount[];
  /**
   * How many objects of the inventory stand by name only (`AgentInventoryObject.columnsUnread`) because the bound or the
   * time left no room for their columns. Those of a failed description are an unread part and not counted here.
   */
  readonly columnsOf?: number;
}

/**
 * One part of an inventory its reading did not read, in Studio's words (`inventoryGaps` in inventory-objects.ts): a kind
 * whose count was refused, a parent a scoped walk could not list, a read the walk could not make (`AgentUnreadPart`), or
 * the foreign keys or the indexes of a composed catalog reading (`AgentUnreadCatalogPart`).
 */
export interface AgentInventoryGap {
  /** The part, named from the declared labels with a container's path quoted: `the Function Libraries of the Database "0"`. */
  readonly part: string;
  /** The sentence the part was not read with, as the inventory carries it. */
  readonly reason: string;
}

/**
 * One part of a composed catalog reading that was not read while its tables were (#3878): the statement that reads
 * every foreign key, or every index, of the database did not complete.
 */
export interface AgentUnreadCatalogPart {
  readonly part: "foreign-keys" | "indexes";
  /** Why, on one line and cut as `AgentUnlistedParent.reason` is, with no full stop at its end. */
  readonly reason: string;
}

/** What an inventory's reading did not read: the parts it names and how many more it only counted. */
export interface AgentInventoryGaps {
  readonly named: readonly AgentInventoryGap[];
  readonly notNamed: number;
}

/**
 * The parents a scoped walk could not list past the ones it names (`AgentUnlistedParent`), counted and not named, so
 * that however many fail their notes leave a packing room for its rows.
 */
export interface AgentUnlistedParentsNotNamed {
  readonly count: number;
  /** Their level's own words, singular and plural: "Catalog" and "Catalogs". */
  readonly label: string;
  readonly labelPlural: string;
}

/**
 * A kind the engine declared, as the run's prose needs it.
 *
 * The `ObjectKindSpec` fields a renderer needs, plus the three facts that decide whether
 * what the model is told about this kind is TRUE, none of which lives on the spec:
 *
 *  - `sampledFrom` is the provider's own sentence from `KindCount`'s fourth state, and its
 *    presence means every count and every listing of this kind is a FLOOR. A key-value engine counts
 *    its key groupings from a bounded `SCAN` or its keyspaces from a bounded key
 *    walk; a run told "17 key patterns" over either has been handed a sample as a
 *    population, which is #414 in one number.
 *  - `derivedGroupings` says the rows of this kind are prefix groupings this SERVER
 *    derived, not objects anybody named, so no command can be given such a name. It is
 *    `ProviderCapabilities.tablesAreDerivedGroupings`, which is still the flag that
 *    carries the refusal (`src/components/object-tree/row-actions.ts` reads the same one),
 *    resolved to a boolean at the edge and attached to the relation kinds it is about.
 *  - `unavailable` is the provider's own sentence for a kind the walk could not read at all: a
 *    kind that declares `countIsListing` and whose count was refused, so its listing was never
 *    sent (#1089 4.7). Its presence means none of the kind is among the objects, and that
 *    absence is no absence in the database; it is what lets plan mode ground a key-value engine's user who
 *    is not root without a listing that would only meet the same refusal. It is also every
 *    kind's sentence where the provider declared through `inventoryNeedsConfiguration` that
 *    nothing can be listed without configuration the connection lacks (U189), and the packing
 *    then says nothing was listed rather than that the database reported none.
 */
export interface AgentInventoryKind {
  readonly id: string;
  readonly role: ObjectRole;
  /** The engine's own word, singular, rendered as-is: "Table", "Key Pattern". */
  readonly label: string;
  readonly labelPlural: string;
  /** What a bounded read of this kind was counted from. Present means every number is a floor. */
  readonly sampledFrom?: string;
  /** These rows are groupings this server derived; nothing can be addressed by such a name. */
  readonly derivedGroupings?: boolean;
  /** The provider's sentence for a kind that could not be read. Present means none of it is listed. */
  readonly unavailable?: string;
  /**
   * How many objects of a kind whose names are withheld from machine surfaces (`ObjectKindSpec.machineNames`) the
   * walk counted. Present means none of the kind is listed, by design rather than by a refusal.
   */
  readonly withheldCount?: number;
  /**
   * A kind whose names are withheld that some container read gave no count for, so the walk skipped it there
   * uncounted: `withheldCount`, where present, is then a floor, and where absent nothing of the kind was counted.
   */
  readonly withheldUncounted?: true;
}

/**
 * Why the values of columns could not be read: the statement did not complete, its rows are gone, or the provider
 * package's own function failed or answered what Studio refuses.
 */
export type AgentColumnValuesUnread = "READ_REFUSED" | "RESULT_UNAVAILABLE" | "PACKAGE_ANSWER_REFUSED";

/**
 * The inventory itself: what was read, what the kinds MEAN, and whether it is all of it.
 *
 * `leftOut`, `truncated` and the unread fields stop an absence being read as an absence in the
 * database: a part of a schema handed over as the whole makes its reader treat a missing table
 * as one that does not exist.
 */
export interface AgentInventory {
  readonly objects: readonly AgentInventoryObject[];
  /**
   * The kinds the objects were listed under.
   *
   * Optional, and absent means the same thing an empty list does: nothing here is kinded,
   * so no renderer may name a kind. It is optional because a snapshot recorded in a run's
   * ledger before this field existed still has to be READABLE: `reusableSnapshot` re-reads
   * such an entry rather than trusting it, and it must be able to parse it to decide that.
   */
  readonly kinds?: readonly AgentInventoryKind[];
  /**
   * The first bound a provider package reported on a description of its own. A record of a release up to 2.7.0 also
   * says here where the walk itself stopped, which is `leftOut` now.
   */
  readonly truncated?: { readonly limit: number; readonly reason: string };
  /** What the walk left out. Absent where it read everything it was to read. */
  readonly leftOut?: AgentInventoryLeftOut;
  /**
   * The chosen containers the reading was limited to (`AgentChosenContainers.containers`). Then a name it does not hold
   * may exist in another one. Absent where the reading was of everything.
   */
  readonly onlyIn?: readonly (readonly string[])[];
  /**
   * The containers a scoped walk did not read (`ProviderCapabilities.agentWalkScope`), counted and named by the
   * deepest container level's own words, beside the dotted paths of the ones it did read: a read that lists no
   * object names no container through its entries. Absent means the scope left no container out.
   */
  readonly unreadContainers?: {
    readonly count: number;
    readonly label: string;
    readonly labelPlural: string;
    readonly read: readonly string[];
    /**
     * Each parent the walk could not list and that the scope reads nothing below, in walk order, the first
     * `UNLISTED_PARENTS_NAMED_MAX` (inventory-walk.ts) it met. Its children were never listed, so none of them is in `count`,
     * which is 0 where they are all the walk left out. Absent where every listing answered.
     */
    readonly unlistedParents?: readonly AgentUnlistedParent[];
    /**
     * The parents past the first `UNLISTED_PARENTS_NAMED_MAX` that the walk could not list either, counted. Absent
     * where it named every one.
     */
    readonly unlistedParentsNotNamed?: AgentUnlistedParentsNotNamed;
  };
  /**
   * The reads of the walk its provider package refused or failed, in walk order, the first `UNREAD_PARTS_NAMED_MAX`
   * (inventory-walk.ts) it met: what each would have answered is not among the objects, and that absence is no absence in the
   * database. Absent where every read answered.
   */
  readonly unreadParts?: readonly AgentUnreadPart[];
  /** How many reads past the first `UNREAD_PARTS_NAMED_MAX` failed as well, counted. Absent where it named every one. */
  readonly unreadPartsNotNamed?: number;
  /**
   * The parts of a composed catalog reading that were not read, in the order they were asked for. Absent where every
   * one was, and on an inventory the provider described itself. Where the indexes are here, every object's `indexes`
   * says it is unavailable; where the foreign keys are here, no object carries one, which states nothing about the
   * database.
   *
   * A field of its own and not a value of `unreadParts`, whose `read` is a closed list an older release throws on.
   */
  readonly unreadCatalogParts?: readonly AgentUnreadCatalogPart[];
  /**
   * The container the session is IN, where the reading that produced this knew it (#789).
   *
   * It is the tie-breaker for every consumer of the address rule, and it is carried on the
   * inventory because the fact is read once, by the container walk, and needed later by a
   * tool: `profile_table` resolved with no preferred container and refused a spelling the
   * object browser resolves, in the same run, off the same two objects. Absent where the
   * engine has no containers or marked no level `isSessionDefault`, and absent is not a
   * default to invent: a tie with nothing to break it is refused, not guessed.
   */
  readonly defaultContainer?: readonly string[];
}

/**
 * The schema inventory a run reasons over, plus the fingerprint that decides
 * whether a refresh has to read anything at all.
 */
export interface AgentContextSnapshot extends AgentInventory {
  readonly connectionId: string;
  /** Stable across two identical inventories; changes when the inventory does. */
  readonly fingerprint: string;
  readonly capturedAtMs: number;
  /**
   * WHICH of the two readings produced this inventory (#414).
   *
   * `"composed-catalog"` is a statement per catalog kind, written by the server for
   * the dialect and audited line by line; `"provider-inventory"` is the engine's own
   * schema inspection — one audited call, on the engines for which no catalog
   * statement is composed. What a reader does with it is say how the inventory was
   * obtained without claiming the wrong one, which the packing preface has to.
   *
   * Optional, and absent reads as `"composed-catalog"`: every snapshot written before
   * this field existed came from that path, so a ledger recorded then stays readable
   * and stays right. A required field would have made those ledgers say nothing where
   * they can honestly say the one thing that was true.
   *
   * It is deliberately NOT in the fingerprint. The fingerprint is the INVENTORY's
   * identity, and two runs that read the same tables two ways are looking at the same
   * schema — folding the route into it would make a resumed run refuse its own
   * recorded capture over a fact about how it was taken.
   */
  readonly readVia?: "composed-catalog" | "provider-inventory";
}

/** The objects of an inventory in one text: a JSON line for each, deflated without a header, in base64. */
export interface AgentPackedObjects {
  readonly count: number;
  readonly deflated: string;
}

/**
 * A snapshot as a run's record and the process hold keep it: everything about the reading as it is, and its objects
 * packed, because a schema of 5,000 wide tables is over 30 MB as JSON and every step of a run reads its record again
 * (`packed-snapshot.ts`).
 */
export type AgentPackedSnapshot = Omit<AgentContextSnapshot, "objects"> & { readonly objects: AgentPackedObjects };

/**
 * Why a curated reading that sends no statement was refused. Each is decided INSIDE
 * the call, after the pipeline allowed it and the provider was acquired, which is
 * exactly why they are refusals rather than "the run decided not to ask": a statement
 * of the run's budget was charged and the execution was audited, so a settlement that
 * said nothing happened would contradict the ledger.
 *
 * The grounding schema read (#414) adds no code of its own. A provider that cannot describe
 * itself is not a state that exists — the four object-surface methods are required on
 * `DatabaseProvider` (#789) — and the reachable failure, one of them rejecting, is a
 * database error the reading path already reports as one. The declaration-shaped
 * absence, an engine with no `objectKinds`, is answered before anything is charged, so
 * it never reaches a settlement either.
 *
 * A code only one language's readings raise is that pack's own (`AgentPackReadingDenyCode`), declared beside the words
 * it is said in; the ledger persists it like the core's. A code a provider package's curated reading states is the
 * package's own (`AgentDeclaredReadingDenyCode`), stored bare and read by the run's language.
 */
export type AgentReadingDenyCode =
  "KIND_UNSUPPORTED_BY_PROVIDER" | "READING_OVER_BUDGET" | AgentPackReadingDenyCode | AgentDeclaredReadingDenyCode;

/**
 * Why a tool call produced no result. The four variants are distinct in TYPE,
 * not merely in a string field, so the run loop cannot hand a policy denial to
 * the model as if the statement were malformed.
 *
 * `message` exists only on the database-error variant. It is the engine's own
 * text — untrusted input, exactly like public issue text — and any prompt it
 * re-enters has to label and quote it. `statementFingerprint` is what a resumed
 * run reads to know it has already failed on that exact statement.
 *
 * `reading-refused` carries no message at all: nothing an engine wrote is in it. It
 * is the server's own decision about a curated reading it will not deliver, and its
 * reason code is a code rather than prose for the same reason the policy variant's
 * is: one of Studio's or a language pack's closed union, or a code a provider
 * package's curated reading states (`AgentDeclaredReadingDenyCode`), its own spelling.
 *
 * `elapsedMs` is on exactly the two variants that COST the run database time, and the
 * split is the accounting's and not a style choice (#512). Both are decided inside the
 * invoke callback, so `tracker.beginExecution` has run and `endExecution` charges the
 * span against `maxTotalRunMs` on the failure path exactly as it does on the success
 * one; a policy denial and an approval requirement return before `beginExecution` and
 * are charged nothing at all, so a duration on either would be a spend nobody made.
 * It was absent, and the consequence was concrete: the panel folds its database-time
 * meter out of this ledger, so a run whose statement failed reported LESS than the
 * tracker had already charged it — and under-reporting a spend a bound has taken is
 * the direction that misleads, since it reads as room the run does not have.
 *
 * It sits beside the engine's `message` under a different rule, and the difference is
 * the point. A duration is a MEASUREMENT this server took with its own clock, so it is
 * recorded as data and read as data; the message is text the engine wrote, so it stays
 * untrusted input that any prompt re-entering it has to label and quote.
 *
 * Optional, and the absence is a reading rather than a hedge: every refusal recorded
 * before this field existed carries none, and a fold that read one as `0` would state
 * that a failed statement cost the database no time — which is exactly what #477
 * forbids. A reader therefore counts such an entry as unmeasured and says so, instead
 * of folding a fabricated zero into a total it then presents as measured.
 */
export type AgentToolRefusal =
  | { readonly class: "policy-denied"; readonly reasonCode: PolicyDenyCode }
  | { readonly class: "approval-required"; readonly operationId: string }
  | {
      readonly class: "database-error";
      readonly statementFingerprint: string;
      readonly message: string;
      readonly elapsedMs?: number;
      /**
       * Whether this server ANSWERED the failure — and therefore whether it consumed one of the
       * three repair attempts. `true` means it did not.
       *
       * Here because the gauge it explains is on screen, and a reader of the ledger could only
       * derive it by unpacking the run's inventory and looking the column up again. A `used / 3`
       * sitting still through three failures is otherwise unexplained.
       *
       * Optional, like `elapsedMs` and for the same reason: every refusal written before this
       * field existed carries none, and absent means unrecorded rather than `false`.
       */
      readonly answered?: boolean;
      /**
       * `false` when the statement was refused before it was sent (`RefusedBeforeSendError`: a provider's own fence,
       * or the run's read allowance), so the database never saw the statement and `message` is not the database's:
       * `refusedBy` says whose sentence it is. It is still a statement the run spent and a repair attempt, because the
       * rewrite is the model's to author. Absent for a failure the database raised, and on every refusal recorded
       * before this field existed.
       */
      readonly sent?: false;
      /**
       * Whose sentence `message` is, where it is not the database's. `"studio"` for this server's own refusal, said in
       * this server's voice: before sending (the run's read allowance, with `sent: false`) or after (core's row, byte or
       * time refusal of the statement's answer, with `sent` absent). `"provider"` only before sending, for the
       * provider's own refusal, which a prompt carries fenced as the provider's text naming it. Absent on a sent
       * statement: the database's text, relayed by the provider and fenced naming it. Absent with `sent: false`: a
       * refusal recorded before this field existed, read as the provider's, the conservative reading.
       */
      readonly refusedBy?: "studio" | "provider";
      /**
       * The failure's error record (src/lib/db/error-record.ts): its kind, code, outcome and, where its text was not
       * withheld, its SQLSTATE and the engine code a provider package's raised kind carries, as fields with no message
       * text of the error. Built by `errorRecord` with the call's own scrub, and what the tool layer decides a failure
       * by; `message` stays beside it for the model's repair and decides nothing. Absent on every refusal recorded
       * before this field existed, which a reader treats as an unknown class, never as any kind.
       */
      readonly record?: ErrorRecord;
    }
  | { readonly class: "reading-refused"; readonly reasonCode: AgentReadingDenyCode; readonly elapsedMs?: number }
  /**
   * Refused by the tool itself before anything was sent: arguments that do not parse, a command the language's reader
   * or the run's inventory refuses, a spent deadline, a repair ledger declining a fingerprint. `reasonCode` is the
   * tool's own code (`AgentToolUnavailableCode`) and `detail` its sentence: the reason it named, or where it named
   * none, the whole sentence the model was told. Required, because no ledger written before this class carries it.
   *
   * These used to settle nothing, which left a lone `tool-invoked` on the timeline with no outcome and no reason: the
   * model was told why and the user was not. Measured 2026-10-17, runs on a document engine met 19 of their 21
   * refusals here (a command envelope is checked before the engine), against 2 on a relational engine. Nothing
   * reached a database, so no statement and no repair attempt is counted for it.
   */
  | { readonly class: "not-sent"; readonly reasonCode: string; readonly detail: string };

interface AgentRunEventBase {
  /** Epoch milliseconds. A number, not a Date: a Date does not round-trip. */
  readonly atMs: number;
}

/**
 * Every sentence the drive says to a run, named — and the ONE place a new one has to
 * state itself (B51).
 *
 * Each notice is one-shot or count-bounded per DRIVE, and the flags that bound them are
 * `let`s inside `runInvestigation` — which is also what RESUMES a run a dead process left
 * running. So "once" meant once per drive, and a resumed drive could say again what the
 * previous drive already said. The flags are now SEEDED from the deliveries the ledger
 * already holds (`guidanceDelivered`), which is why every notice needs an id here: a
 * delivery nothing records cannot bound anything.
 *
 * Two kinds of entry carry these ids, and which one a notice lands on follows from HOW it
 * is delivered rather than from a second decision:
 *
 *  - a notice delivered as a `user` message, on a turn where nothing was refused, is a
 *    `guidance-issued` entry — the drive said something and the model acts on it next
 *    turn;
 *  - a notice delivered as a TOOL RESULT, instead of running the call, is the `notice`
 *    field of the `call-held` entry that already records the hold. A second entry for one
 *    delivery would be the only place in this ledger where one thing writes twice, and the
 *    panel would render both.
 *
 * The panel's own reading of these ids is `GUIDANCE_HEADLINE`; the wording lives in
 * `models/notices.ts` and in `investigation.ts` for the two that name artifact ids.
 */
export type AgentGuidanceNotice =
  /**
   * A prose turn after a tool this run holds was called. Delivered as a `user` message,
   * and the turn is taken again. Bounded by the model's own `reportReminderLimit`.
   */
  | "report-reminder"
  /**
   * A plan run whose prose named neither statement nor refusal. Delivered as a `user`
   * message; bounded by the model's own `planStatementRetries` where it has a profile, and by
   * one ask where it has none — absence is not a measurement, so an unmeasured model is asked.
   */
  | "plan-statement"
  /**
   * A turn the per-call ceiling cut off, on a run whose own clock still has room. Delivered as a
   * `user` message and the turn is taken again; once per drive, so a resumed run is granted one
   * again.
   *
   * The ceiling is documented as bounding one call and it ended the run instead. Measured on
   * `qwen3.6:35b`, query-optimization: nine losses, all `model-timeout` with `no-report`, all
   * near 100s of a 450s deadline with 34 of 36 turns unspent, while the same cell's longest
   * PASSING run took 183s.
   */
  | "turn-cut-off"
  /**
   * A reply this server stopped because it wrote in circles (`writesInCircles`). Delivered as a
   * `user` message and the turn is taken again; once per drive, and only where there is a turn and
   * the time for that, so a reply that only looked like it is taken when it comes again.
   */
  | "reply-repeats"
  /**
   * A turn the ENDPOINT stopped at its output limit, on a run that still has turns and time.
   * Delivered as a `user` message and the turn is taken again, with the sentence naming the reason
   * it was cut: the answer was too long for one turn. Bounded by `AGENT_MODEL_OUTPUT_LIMIT_ASKS`, counted
   * off the ledger, so the sentence is said once per RUN rather than once per process.
   *
   * The sibling of `turn-cut-off` and not the same thing: that one is this server's per-call clock,
   * this one is the provider's per-response length. A run can meet either, and what it is told has
   * to say which, because the repair is the opposite: wait less, or write less.
   */
  | "model-output-limit"
  /**
   * A run within the turn or time reserve of a ceiling. Delivered as a `user` message
   * riding the turn about to be taken; once per run.
   */
  | "report-reserve"
  /**
   * An optimization run that has just READ a plan, told what its report will be judged on.
   * Delivered as a `user` message riding on the turn that was about to be taken, so it spends
   * no turn of its own; once per run, and bounded across a resume by the ledger.
   *
   * Every other sentence about this bar is delivered by holding `compose_report`, and a hold
   * inside the report reserve is suppressed - a run held with no turn left files no report at
   * all. So a run that spends its turns reading is never told: `laguna-xs-2.1` lost this cell
   * five times out of five holding THREE plans, everything a comparison needs, having heard
   * nothing about what one was for.
   */
  | "plan-bar"
  /**
   * A run that has just taken a curated reading's evidence, told what its report will be judged on in the reading's
   * declared held notice (`evidence.heldNotice` of a reading its language states as data). The `plan-bar` pattern:
   * delivered as a `user` message riding on the turn about to be taken, once per run, and bounded across a resume by the
   * ledger. Named for a command-line language's usage reading, the first to say it, so a ledger written then reads as
   * it did.
   */
  | "usage-bar"
  /**
   * A run that stopped having read nothing, on a set holding both reading tools.
   * Delivered as a `user` message; once per run, and only where the model's profile
   * says the retry earned its turn.
   */
  | "unread-stop"
  /**
   * A tool call the model endpoint could not parse, answered rather than re-sent.
   * Delivered as a `user` message; once per run, because a model that cannot comply
   * with it should still fail fast.
   */
  | "tool-call-unreadable"
  /**
   * A `compose_report` on an answering workflow with a presentable read and no
   * presentation. Delivered as a TOOL RESULT instead of running the call, so it rides
   * the `call-held` entry; bounded by the model's own `presentReminderLimit`.
   */
  | "present-before-report"
  /**
   * A `compose_report` resting on no citation, or on nothing but empty readings.
   * Delivered as a TOOL RESULT instead of running the call; once per run.
   */
  | "cite-what-you-read"
  /**
   * A `compose_report` from a run holding the two plans a comparison would use.
   * Delivered as a TOOL RESULT instead of running the call; once per run.
   */
  | "compare-before-report"
  | "tool-call-as-text"
  /**
   * A run that ends in text, asked for its answer (#3889): after a turn that held neither a text nor a call, or because
   * it has made as many calls as its model is given. Delivered as a `user` message; what is left of its bound is
   * counted off the ledger.
   */
  | "answer-due"
  /**
   * The three replies of such a run that hold a text and are no answer yet: one that only announces a call, one that
   * writes a read query out in a run that read nothing, and one that is only JSON or a pair of brackets. Each is asked
   * about once per run, with a count of its own, so no other ask uses it up.
   */
  | "announced-call"
  | "query-not-run"
  | "json-reply";

/**
 * The billed reads the whole run had spent when a step settled (`RunReadAllowance` in `src/lib/db/read-allowance.ts`),
 * earlier drives included, so the figure only grows and the latest settled step holds the run's total. Absent while
 * the run has spent none, which on every engine that does not bill its reads is always. A resumed drive opens its
 * allowance with the largest figure the ledger holds (`billedReadsSpent` in `drive-budget.ts`).
 */
export type AgentRunReadsSpent = number;

/**
 * What a person who waits is told beside the calls (#3890): a line of the run's text stream (`answer-text.ts`), not of
 * its ledger, because an older release refuses a ledger with a kind it does not know. None of them goes into a request
 * to the model or counts as evidence.
 *
 * Its place among the ledger's entries is its time: a note stands after a step that ended at that very time
 * (`tool-completed`, `tool-refused`), and before every other entry of that time and every entry of a later one.
 */
export type AgentRunNote = AgentRunEventBase &
  (
    | {
        /** A look into the inventory the run holds. It reaches no database, so it settles no step. */
        readonly kind: "schema-looked-up";
        readonly tool: AgentSchemaToolName;
        /** The tables that were described, spelled as the inventory has them. */
        readonly tables: readonly string[];
        /** How many tables were found, the described ones included. */
        readonly found: number;
      }
    /** What the model wrote before the tools it called in the same turn, scrubbed as the answer's text is. */
    | { readonly kind: "text-before-call"; readonly text: string }
    | {
        /** Older messages are sent short. Written before the request that is the first to send more of them so. */
        readonly kind: "request-shortened";
        /** How many results are one line now, and how many steps are lines of the work so far. */
        readonly results: number;
        readonly steps: number;
      }
    /** A drive that went on could not read the values of columns again, so the model worked without them from here. */
    | { readonly kind: "column-values-unread"; readonly reason: AgentColumnValuesUnread }
  );

/**
 * The semantic events one run emits, in the vocabulary a user reads in the panel
 * and a resumed run replays. Deliberately coarse: one entry per thing that
 * HAPPENED, not per token or per SDK stream chunk.
 *
 * `stepId` ties a draft, its invocation and its outcome together. It is what
 * makes replay idempotent — a resumed run that finds a settled step re-derives
 * its result instead of performing the call again.
 *
 * Consumers name a single variant with `Extract<AgentRunEvent, { kind: "..." }>`,
 * the way `execution.ts` names one policy decision.
 */
export type AgentRunEvent =
  | (AgentRunEventBase & { readonly kind: "run-started"; readonly mode: AgentRunMode })
  | (AgentRunEventBase & { readonly kind: "run-paused" })
  | (AgentRunEventBase & { readonly kind: "run-resumed" })
  | (AgentRunEventBase & {
      /**
       * What drove this stretch of the run: the model, and where its settings came from.
       *
       * Written because a finished run said neither. The record carries no model id and no event
       * did either, so "these settings were measured" — the product's whole claim about a model —
       * was not checkable from the run that used them. Once a tuning document can arrive from an
       * operator's disk, neither was "which settings", and `GET /api/agent/config` answers only
       * for the server at the moment somebody asks rather than for a run read afterwards.
       *
       * Per DRIVE rather than per run: a resume can pick up a different model, so a resumed run
       * carries one of these per stretch and each says what that stretch ran on. A reader takes
       * the last, or notices they disagree, which is the fact worth noticing.
       */
      readonly kind: "driver-resolved";
      readonly modelId: string;
      readonly provider: LLMProviderType;
      /**
       * `bundled` is written rather than left out: a ledger silent about provenance and one that
       * says "the shipped measurements" are different claims, and only the second is checkable.
       *
       * `operator-ignored` is its own case because the fail-open policy rests on the distinction.
       * A run driven by the shipped settings because nobody configured a document, and one driven
       * by them because the operator's could not be read, behave identically and mean opposite
       * things — the second is a misconfiguration nobody has noticed yet.
       *
       * Per MODEL: see `AgentRunTuningProvenance` for why a document that was applied can still
       * read `bundled` here, and for why no path is carried.
       */
      readonly tuning: AgentRunTuningProvenance;
      /**
       * How many tokens the model was served with when this stretch started, and what decided it (#3883).
       * An absent field means that it was not recorded; a window nobody stated is recorded as `assumed`.
       */
      readonly window?: ModelWindow;
    })
  | (AgentRunEventBase & {
      readonly kind: "context-captured";
      readonly fingerprint: string;
      readonly tableCount: number;
      /**
       * The inventory itself, so a resumed run can reason over the schema its
       * earlier claims were made about WITHOUT reading a catalog again (#329 T8).
       *
       * Optional, and that is a reading rather than a hedge: an entry without one
       * records only that a capture happened, which is what a hand-written fixture
       * and any ledger written before this field carry, and a drive that finds none
       * re-reads. `fingerprint` and `tableCount` stay as they are rather than
       * becoming derived accessors — they are the entry's own summary, and a reader
       * that disagrees with the inventory it sits next to is how the two lists T2
       * warns about drift. The reuse path therefore RE-DERIVES both from `snapshot`
       * and refuses the entry if either disagrees, so the duplication is a checked
       * invariant instead of a second source of truth.
       *
       * Releases up to 2.7.0 wrote it and it is still read. A later release writes `packedSnapshot` in its place.
       */
      readonly snapshot?: AgentContextSnapshot;
      /**
       * The same inventory with its objects packed, written by every release after 2.7.0. A field of its own, so that a
       * release up to 2.7.0 finds an entry without `snapshot`, which it already reads as "read the schema again",
       * instead of a `snapshot` whose objects are no list.
       */
      readonly packedSnapshot?: AgentPackedSnapshot;
      /**
       * What this engine called the rows of that inventory when they were READ
       * (#414). Two plain strings, so the entry stays as inert as everything else
       * here.
       *
       * On the ledger rather than re-derived by whatever renders the run later,
       * because the two candidates are not the same fact. A surface that asks the
       * connection for its labels answers with what the connection is called NOW —
       * and the connection can be edited, retyped or deleted between a run and the
       * reading of its history, while `useProviderMetadata` answers `null` for the
       * whole of an in-flight fetch and for every failed one, which would render the
       * default noun and then change it under the reader. The prompt this same
       * capture produced already carries the word (`schemaBlock`), so
       * recording it is what keeps the sentence the model was given and the sentence
       * the user reads one decision instead of two that can disagree.
       *
       * Optional, and the absence is a reading rather than a hedge: every ledger
       * written before #414 was rendered as "tables" whatever the engine, so folding
       * one to `TABLE_INVENTORY_NOUN` shows exactly what it always showed instead of
       * claiming a vocabulary nobody recorded.
       */
      readonly noun?: AgentInventoryNoun;
      /**
       * What the reading COST this run, measured off the tracker around the capture
       * (B13).
       *
       * The capture's catalog reads are charged against exactly the ceilings the panel
       * shows and go through `executeAuditedOperation` rather than the run loop's
       * `runStep`, which is the only writer of `tool-completed` — so a run that had
       * spent three statements before its first model turn folded to a meter reading
       * zero. This is what the fold adds instead of itemising reads it never saw.
       *
       * The tracker's own delta and not a count of the catalog kinds this dialect has:
       * a denied read charges nothing while an acquisition failure charges a statement
       * for a call that never ran, so a derived figure would state the reads the server
       * INTENDED rather than the ones the run paid for.
       *
       * Optional, and the absence is the honest reading rather than a hedge: a ledger
       * written before this field records a capture whose spend nobody measured, and a
       * `{ statements: 0, elapsedMs: 0 }` there would state that the reading was free
       * (#477). A reader folds an entry without one exactly as it always folded it.
       */
      readonly charged?: AgentContextCharge;
      /**
       * How many columns had values the model could be shown, or why they could not be read; never a value. Absent where
       * none were asked for (`column-values.ts`).
       */
      readonly columnValues?: { readonly columns: number } | { readonly unread: AgentColumnValuesUnread };
    })
  | (AgentRunEventBase & {
      /**
       * An inventory this run did not read, because the PROCESS already held one for
       * its connection, and how old that reading was when this run took it (B56).
       *
       * `heldSnapshotForConnection` is consulted before any capture and has no expiry:
       * newest reading wins, eviction is by use, nothing re-reads. Measured 2026-08-22,
       * twice in one session - a document engine's schema inference was changed, the schema tree
       * showed the new dotted paths immediately, and two plan runs afterwards still
       * grouped by the old field. Their ledgers carried NO context event at all, so the
       * record could not distinguish "held, hours old" from "captured just now", and the
       * only diagnosis available was restarting the process.
       *
       * Its own kind rather than a `context-captured`, for the reason
       * `context-unavailable` is one: every reader that asks `kind === "context-captured"`
       * treats the entry as this run's own reading — `reusableSnapshot` re-derives a
       * snapshot from it and would hand a later drive an inventory this run never read,
       * and the timeline would say "Schema captured" of a capture that did not happen.
       *
       * `ageMs` is what the entry exists for. The fingerprint says WHICH reading, and a
       * user who has just added a collection needs to know it was taken before they did.
       * It is the age at the moment of REUSE and not a timestamp difference a reader has
       * to compute: the reading's own `capturedAtMs` belongs to whichever run captured it,
       * and that run may not be in this ledger at all.
       *
       * No snapshot on the entry, deliberately. The inventory is not this run's reading,
       * and recording it here would make `reusableSnapshot` reachable from a reuse — which
       * is the reading that ages, so a resumed drive would keep re-deriving it for as long
       * as the run lived.
       */
      readonly kind: "context-reused";
      readonly fingerprint: string;
      readonly tableCount: number;
      /** How old the reading was when this run took it, in milliseconds. */
      readonly ageMs: number;
      /**
       * What that inventory's reading did not read (#3377), since the entry carries no snapshot: the reused reading's
       * gaps through core's scrub, so the panel can say which parts the run was not given. Absent where it read every
       * part.
       */
      readonly unread?: AgentInventoryGaps;
      /** What that reading left out (`AgentInventory.leftOut`), for the same reason. */
      readonly leftOut?: AgentInventoryLeftOut;
      /** What that reading was limited to (`AgentInventory.onlyIn`), for the same reason. */
      readonly onlyIn?: AgentInventory["onlyIn"];
      /**
       * What this engine calls the rows of that inventory, from the same source the
       * capture entry takes it from (#414) and optional for the same reason.
       */
      readonly noun?: AgentInventoryNoun;
    })
  | (AgentRunEventBase & {
      /**
       * A capture that was REFUSED, and why (B54).
       *
       * Its own kind rather than a `context-captured` carrying an absence, for two
       * reasons that point the same way. A refused capture read nothing, so it has no
       * fingerprint and no table count, and the absence rule this repository already
       * enforces (#477) says a refusal must be representable AS a refusal rather than
       * as a zero or a fabricated measurement — `tableCount: 0` here would state that
       * this database has no tables. And every reader that asks
       * `kind === "context-captured"` — `reusableSnapshot`, the grounding check in
       * `tools.ts`, the timeline — treats the entry as PROOF that an inventory exists,
       * so a variant of it carrying a refusal would make all three claim grounding a
       * run never had. `call-declined` beside `call-held` is the same decision one
       * layer down: what did NOT happen gets its own entry.
       *
       * Written because the ledger is supposed to be the authority on what a run did
       * (`docs/llms/setup.md`) and, for exactly the case an operator has to diagnose, it
       * was not: the refusal branch pushed a sentence into the prompt and returned, so a
       * plan run whose capture was refused left four events and nothing between the
       * second and the third. The measured cost at the time was the grounding refusal
       * B52 later fixed - 536 rows against a 200-row budget on a live wire-compatible server -
       * where the reason code, the numbers and the catalog read were all computed, handed to the model, and then
       * dropped. And a missing event is worse here than missing telemetry: it reads as work that was
       * not needed rather than knowledge that was lost.
       *
       * `detail` is the capture's OWN sentence — the same one the model was given — so
       * the ledger and the prompt cannot disagree about why this run had no inventory.
       * It is needed rather than redundant: `CATALOG_READ_REFUSED` covers four causes
       * (a denied read, an over-budget one, an unreachable host, a refused execution
       * profile) and this is what tells them apart. On the composed path it arrives
       * fenced, because part of it is text the engine wrote, exactly as `tool-refused`
       * carries an engine's message.
       *
       * NOT recorded: the statements the capture composed, and no noun. The first
       * belongs to the audit stream — what those reads COST is a different question and
       * `charged` answers it; the second describes rows, and there are none to describe.
       */
      readonly kind: "context-unavailable";
      readonly reasonCode: AgentContextUnavailableCode;
      readonly detail: string;
      /** Present only when the row budget is what refused it. */
      readonly rowBudget?: AgentContextRowBudget;
      /**
       * The reading was refused for its size, in rows or in bytes, so a question about a smaller part can be read. Absent
       * on every other refusal, and on one that an earlier release recorded.
       */
      readonly tooLarge?: true;
      /**
       * The execution profile's own deny code, present only when the profile is what
       * refused the capture. `reasonCode` stays `CATALOG_READ_REFUSED` for it, as it was
       * written before this field existed, and `detail` carries the code's advice; this is
       * the code itself, so a reader can tell a user holding too much from a server that
       * enforces nothing without parsing a sentence.
       */
      readonly profileReasonCode?: ExecutionProfileDenyCode;
      /**
       * What the refused reading cost this run, measured off the tracker (B13).
       *
       * A refusal is not a free capture: the pipeline admitted the call, charged the
       * statement and only then answered, and on the row-budget case the engine had
       * already produced the rows. Same reading as the captured entry's, same reason for
       * being optional there.
       */
      readonly charged?: AgentContextCharge;
    })
  | (AgentRunEventBase & {
      readonly kind: "statement-drafted";
      readonly stepId: string;
      readonly sql: string;
      readonly rationale: string;
    })
  | (AgentRunEventBase & {
      readonly kind: "tool-invoked";
      readonly stepId: string;
      readonly tool: string;
      /** Present only for a tool that reaches the canonical operation layer. */
      readonly operationId?: string;
    })
  | (AgentRunEventBase & {
      readonly kind: "tool-completed";
      readonly stepId: string;
      readonly artifact: AgentArtifactReference;
      readonly readsSpent?: AgentRunReadsSpent;
      /**
       * What the model calls this result, `r7` (#3886). Absent in a ledger written before the field, where the name
       * follows from the order of the events (`result-ids.ts`).
       */
      readonly resultId?: string;
      /**
       * How many of the stored rows the model was shown whole by this step's own answer. What it read later with
       * `read_result` is not counted here. Absent where the rows are not what the model was shown, as for a profile,
       * and in a ledger written before the field.
       */
      readonly rowsShown?: number;
    })
  | (AgentRunEventBase & {
      readonly kind: "tool-refused";
      readonly stepId: string;
      readonly refusal: AgentToolRefusal;
      readonly readsSpent?: AgentRunReadsSpent;
    })
  | (AgentRunEventBase & { readonly kind: "report-composed"; readonly claims: readonly AgentReportClaim[] })
  | (AgentRunEventBase & {
      /**
       * A call the server held back, and what it asked for instead.
       *
       * The drive can refuse to RUN a `compose_report` and answer the model with a notice —
       * cite a reading you took, compare the two plans you hold, profile a table before you
       * report. Every one of those decisions was invisible: a held call performs no effect,
       * so it settles no step and wrote nothing at all. A reader of the ledger saw a run
       * that reported once, when what happened was that it tried, was turned back, and
       * tried again.
       *
       * That is a gap in the thing this ledger exists to be. It also cost real time: a
       * notice measured as having no effect on `qwen3.5:9b` and `qwen3:8b` could not be
       * told apart from a notice that never fired, because neither leaves a trace.
       *
       * `shortfall` is the verifier's own name for what was missing where the notice came
       * from the verdict preview, and absent for the purpose-written ones, which answer
       * conditions the verifier has no vocabulary for.
       */
      readonly kind: "call-held";
      readonly tool: AgentToolName;
      readonly reason: string;
      readonly shortfall?: AgentGoalShortfall;
      /**
       * WHICH sentence the hold answered with, from the one vocabulary every delivery is
       * named in (`AgentGuidanceNotice`, B51).
       *
       * `reason` is the prose the model was sent and names artifact ids in two of the
       * three cases, so it cannot be matched against: a resumed drive reading it back to
       * decide whether a notice had already been delivered would be pattern-matching a
       * paragraph. This is the id that reading uses.
       *
       * Absent on the verdict-preview holds, which speak for a `shortfall` rather than for
       * a notice, and on every entry written before the field existed — where the absence
       * says "this delivery was not recorded under a name", not "no notice was sent".
       */
      readonly notice?: AgentGuidanceNotice;
    })
  | (AgentRunEventBase & {
      /**
       * A ledger-only tool that DECLINED the call, and the code it declined under.
       *
       * The sibling of `call-held`, written for the same reason and against the same gap:
       * `present_answer`, `compose_report`, `compare_plans`, `recommend_change` and
       * `profile_table` perform no effect, so a refusal from one of them settles no step and
       * used to write nothing at all. A database tool that declines writes `tool-refused`; a
       * ledger tool that declines wrote silence.
       *
       * Measured cost of that silence, twice in one evening. One evaluated model loses
       * data-analysis on `no-answer`, and its ledger holds no hold and no answer — because
       * `present_answer` was called and refused, which sets `answerAttempted` and disables
       * the hold that would have asked again, invisibly. Five different refusals produce that
       * same trace, each implying a different fix, and the ledger could not say which.
       *
       * The CODE only, never the model's arguments and never the prose sent back: the codes
       * are this server's own vocabulary, so an entry cannot carry a model's text into the
       * record under the server's name. `stepId` is absent because no step exists — that is
       * what makes these tools ledger-only.
       */
      readonly kind: "call-declined";
      readonly tool: AgentToolName;
      readonly reasonCode: string;
      /**
       * Which FIELDS failed, when the refusal was about the shape of the call.
       *
       * The code alone turned out not to be diagnosable. `INVALID_TOOL_INPUT` is the largest
       * refusal family on record — a hundred and fifty across every model measured — and
       * One model produced eight of them in one run, holding the same tool, without
       * the record saying which part of the object was wrong even once.
       *
       * Still the server's own vocabulary and nothing else: these are the schema's field
       * paths and the types it expected, written by the validator. The model's arguments stay
       * out, as the code-only rule above intends — what is added is what THIS server said no
       * about, not what it was sent.
       */
      readonly detail?: string;
    })
  | (AgentRunEventBase & {
      /**
       * What the model said on the turn it stopped, when it called nothing and reported nothing.
       *
       * The largest unexplained group in this whole effort. Of 277 runs that scored
       * `no-report`, 190 ended `model-stopped` — not out of time, not out of turns, not refused
       * — and 122 of those had USED their tools first. The work was done and unfiled, and what
       * the model said as it stopped was nowhere: `closing-statement` is only written when the
       * drive concludes with prose it keeps, and these runs are exactly the ones whose prose the
       * verdict then discards.
       *
       * So a reader could not tell apart the three things this shape can be, each needing a
       * different fix: a model that wrote its report as prose and thought it had filed it, a
       * model that said it was finished, and a model that asked a question and waited for an
       * answer that was never coming.
       *
       * Bounded, because a stopping turn can carry a whole essay and this is a diagnostic and
       * not a transcript. Written at the moment of stopping rather than derived afterwards: the
       * turn's messages do not survive the drive.
       */
      readonly kind: "model-stopped-saying";
      readonly text: string;
    })
  | (AgentRunEventBase & {
      /**
       * A sentence the drive told the run, on a turn it did not refuse anything.
       *
       * The last invisible thing in the loop. `call-held` covers the notices attached to a
       * REFUSED call, and every other one — the report reminder, the plan-statement ask, the
       * reserve warning — was pushed into the conversation and left no trace, so a ledger could
       * not distinguish a run that ignored a reminder from a run that never got one.
       *
       * It cost a diagnosis to lack. One model was held on one plan, did exactly what
       * the hold asked (an index recommendation citing that plan), then stopped without
       * reporting — and whether the drive had told it to report was unanswerable from the
       * record, which is the difference between a model that declines and a mechanism that
       * never fired.
       *
       * `notice` names WHICH sentence rather than carrying it. The wording lives in
       * `models/notices.ts` — one baseline every model is told, since the per-model copies went
       * with the settings that became data — and a ledger repeating a paragraph in full would age
       * badly and read as this server's own prose.
       */
      readonly kind: "guidance-issued";
      readonly notice: AgentGuidanceNotice;
      /**
       * What the run had DONE when the sentence arrived (B51).
       *
       * The question `docs/llms/` exists to answer is "did this model do that by itself?",
       * and after #416 and #417 a ledger could say a notice was delivered without saying
       * where in the run it landed — a reminder on the second turn and one on the last are
       * different facts about a model. Both figures are the drive's own counters at the
       * moment of delivery.
       *
       * Optional, because a ledger written before they were recorded holds neither, and a
       * zero would say the notice arrived before the run did anything.
       */
      readonly atTurn?: number;
      /** Tool calls this run had made when it arrived. */
      readonly toolCalls?: number;
    })
  | (AgentRunEventBase & {
      /**
       * The model's closing prose, recorded because it is otherwise lost.
       *
       * Deliberately NOT a report: it carries no citations and claims none, which is
       * exactly why it has its own kind rather than a lenient `report-composed`. A
       * planning run's whole output is one of these — that mode has no tools, so it
       * can never produce evidence and could never have composed a report. An agent
       * run's is an aside, and when it is the only thing a run left behind, that is
       * itself worth seeing.
       *
       * Written only when the prose is non-empty: an empty entry would record that
       * the model spoke when it did not.
       */
      readonly kind: "closing-statement";
      readonly text: string;
    })
  | (AgentRunEventBase & {
      /**
       * The one statement a PLAN run drafted, and what could be checked about it
       * without running it (the plan-mode SQL-generator design of 2026-08-15, item 5).
       *
       * Not `statement-drafted`, and the difference is not cosmetic. That entry
       * belongs to a STEP: an agent run drafts through a tool, so its statement
       * arrives with a `stepId` that ties it to the invocation and the outcome that
       * followed, and a resumed run replays it. A plan run is toolless — its whole
       * output is prose — so its statement has no step, was never invoked, and never
       * will be by this runtime. Recording it under a kind that promises a step would
       * make every reader of the ledger look for an invocation that cannot exist.
       *
       * It exists at all because the ledger is the only thing that outlives the drive.
       * Until this kind, plan mode's deliverable was read out of a markdown fence in
       * the BROWSER (#389): it worked when the model fenced its SQL, offered nothing
       * when it did not, and left the verdict with nothing to tell a statement and a
       * four-paragraph lecture apart.
       *
       * Everything here is what the SERVER established, never what the model said
       * about its own work — the same rule `plan-comparison` and `answer-composed`
       * follow. And two of the fields are deliberately narrow claims:
       *
       *  - `readOnly` is the shared statement guard's verdict, nothing more. A `false`
       *    is a MARK and not a block — the owner ruled that the user is the one who
       *    runs the statement — and a `true` is not a safety claim: that guard's own
       *    docblock says it means only that that layer found nothing.
       *  - `identifiers` distinguishes "checked, and these names are not in the
       *    inventory" from "there was no inventory to check against" and, since #414,
       *    from "no reader here can find a name in this engine's language", because an
       *    empty unknown list is a claim. Even the checked form is not permission to
       *    run: an inventory records what EXISTS, not what the user's role may select
       *    from.
       */
      readonly kind: "plan-statement-drafted";
      /** The statement as the model wrote it, verbatim, fence removed. */
      readonly sql: string;
      /** The engine it was written for, the connection this drive was given, by its id in the server catalog. */
      readonly dialect: string;
      /**
       * The editor language this connection's statements render in: the Monaco id the served
       * records state for the tab type the engine's record states (`servedEditorLanguageOf`, #1089).
       *
       * Recorded because the panel renders the answer card with no engine, so without it the
       * card had only `guardApplicable` to go on and drew every key-value command or metrics query draft as "unknown".
       * OPTIONAL for the reason `guardApplicable` is: a ledger recorded before it carries none.
       */
      readonly language?: EditorLanguage;
      readonly readOnly: boolean;
      /**
       * Whether the guard could read this draft's language at all (#414).
       *
       * OPTIONAL on the event and required on `PlanStatementValidation`, which is not
       * an inconsistency: the validation is written now and always carries it, while
       * the event is also read back out of `.workflow-data` ledgers recorded before
       * #414. An absent value reads as `true` there, and truthfully — plan mode was
       * grounded on two SQL engines alone, so every draft those runs recorded
       * was SQL and every one of them was examined. Widening `readOnly` or renaming
       * anything here was the alternative, and it breaks those ledgers: the store's
       * `parseEntry` establishes only that a line is JSON, is an object and carries a
       * known event kind, then trusts the contract — so a field that changed meaning
       * would be re-read under its new one with no tripwire between.
       */
      readonly guardApplicable?: boolean;
      /** The guard's own reason, present exactly when `readOnly` is false AND the guard applied. */
      readonly guardViolation?: AgentStatementViolation;
      readonly identifiers: PlanStatementIdentifiers;
      /**
       * What the engine's request check said of a draft the guard cannot read (#3379): which check read it (the
       * editor's reader or agent mode's request rules, `planDraftRequestReader`), and its verdict, with the check's
       * own sentence for a refusal, scrubbed of the connection's secrets before it was recorded.
       *
       * No verdict is a safety claim: not refused says only that the check refused nothing, never what the draft does.
       * Absent means no request check read the draft: a SQL draft, an engine that states none, or a ledger recorded
       * before #3379. No reader may default it to anything else.
       */
      readonly requestCheck?: PlanDraftRequestCheck;
    })
  | (AgentRunEventBase & {
      /**
       * Two estimated plans of the same question, and what changed between them.
       *
       * The query-optimization template's own artifact, and the thing its goal
       * verifier requires: a run that recommends a rewrite without having compared
       * the plans has recommended it on the strength of its own opinion.
       *
       * Both sides cite an artifact THIS run produced under a plan-estimate operation
       * (`PLAN_ESTIMATE_OPERATIONS`), checked against the ledger the way a report's citations
       * are, so a comparison of two plans the run never asked for is inexpressible.
       */
      readonly kind: "plan-comparison";
      readonly before: AgentPlanSide;
      readonly after: AgentPlanSide;
    })
  | (AgentRunEventBase & {
      /**
       * A change the run proposes and DOES NOT make.
       *
       * `statement` is DDL or SQL that is never executed by anything in this
       * runtime — no tool maps onto a write, and this event reaches no database at
       * all. It exists so the panel can offer it to the user, who owns the decision;
       * "Open in new tab" hands them the statement, and nothing else happens.
       *
       * `evidence` is non-empty by type for the same reason a claim's is: a
       * recommendation nothing backs is a recommendation the run invented.
       */
      readonly kind: "recommendation";
      readonly change: "index" | "rewrite";
      readonly statement: string;
      readonly rationale: string;
      readonly evidence: readonly [AgentEvidenceReference, ...AgentEvidenceReference[]];
    })
  | (AgentRunEventBase & {
      /**
       * A change a provider package's recommendation card proposes, proposed and NOT made: the card its statement
       * language states as data (`declared-card.ts`).
       *
       * Flat, as every other card's event: the card's own fields are own members of this object beside these, each
       * named as the card states it, and are read only through the SDK's reader of a card's values
       * (`readAgentCardValues`), never by a typed member, since only the card knows them. Every reader of `change` asks
       * first whether the run's language declares a card of that word, so a word that equals another card's is read
       * as the declared card in that language's run. It carries no `statement`: nothing is handed to an editor. A
       * stored card of a word an earlier Studio's own card recorded is read as this arm: by an installed package's card
       * of the word, else in Studio's sentence for a card no installed package declares.
       */
      readonly kind: "recommendation";
      readonly change: AgentDeclaredCardChange;
      readonly rationale: string;
      readonly evidence: readonly [AgentEvidenceReference, ...AgentEvidenceReference[]];
    })
  | (AgentRunEventBase & {
      /**
       * One table profiled, as COUNTS and the findings derived from them.
       *
       * The database-assessment template's own artifact. Nothing here is a value
       * read out of a column — `table-profile.ts` states why, and it is the reason
       * profiling a table of personal data is acceptable at all: the run records
       * how many, never which.
       *
       * The findings are the SERVER's, derived from the numbers by predicates with
       * stated thresholds. A model may interpret them; it cannot invent one.
       */
      readonly kind: "table-profiled";
      /**
       * The read that produced the counts, so a report can CITE the profile.
       *
       * Present because its absence was a defect: profiling does not settle a step,
       * so it writes no `tool-completed`, and a claim about a profile was therefore
       * uncitable — which made the assessment template's own goal verifier, which
       * requires both a profile and a cited report, impossible to satisfy. Found by
       * the scenario suite before any model met it.
       */
      readonly artifact: AgentArtifactReference;
      readonly profile: AgentTableProfile;
    })
  | (AgentRunEventBase & {
      /**
       * An event a provider package's curated reading wrote, under Studio's own tag: the reading's evidence, written
       * with the artifact a report cites, or the event a refusal of the reading states, written with none. One kind of
       * Studio's rather than the package's spelling as the kind, so the union stays narrowed by `kind` and a line
       * reads with no catalog at hand; the SDK refuses a reading that spells its event as this tag
       * (`AGENT_STUDIO_EVENT_KINDS`).
       *
       * Read by the run's language (`languages/declared-readings.ts` on the server): what a resumed run is told and
       * what the declared goal rule counts. A spelling the language no longer states is still a readable line, which
       * the timeline and a resumed run state in Studio's own sentence naming it.
       */
      readonly kind: "declared-evidence";
      /** The package's spelling of the event, byte-equal. */
      readonly event: AgentDeclaredEvidenceKind;
      /** The reading's result, present exactly on a reading's evidence. */
      readonly artifact?: AgentArtifactReference;
      /** The input fields the model wrote for the reading, by field name, as written. */
      readonly values: Readonly<Record<string, string>>;
    })
  | (AgentRunEventBase & {
      /**
       * This artifact IS the answer, and this is how it should be shown.
       *
       * The READ is already on the ledger — `tool-invoked` before it, `tool-completed`
       * after — but the DECISION is not: "this result is the answer, and it should be
       * drawn as a bar chart of region against net_total" is a fact about the run that
       * no other event can express.
       *
       * `artifact` is required, not optional. An answer that names no artifact is a
       * claim, and a claim belongs in the report with its citations attached.
       *
       * And a chart is never a substitute for a claim. The presentation SHOWS an
       * artifact, the artifact is the evidence, and the claim is the answer; a run
       * that drew a picture and reported nothing has drawn a picture.
       */
      readonly kind: "answer-composed";
      /**
       * The statement the answer rests on, which the surface offers to open in the editor.
       *
       * Read from this run's own ledger, never supplied by the model: a statement the
       * model described about its own work could name a read that produced something
       * else, which is the mislabelling `plan-comparison` also refuses to allow.
       */
      readonly sql: string;
      /** The artifact this answer IS. Verified against this run's own ledger. */
      readonly artifact: AgentArtifactReference;
      /**
       * How to render it. A table is a first-class outcome, not a fallback: a single
       * scalar, a one-row result and a result with no numeric column are all answers,
       * and a chart of any of them would render an empty state.
       */
      readonly presentation: { readonly kind: "table" } | { readonly kind: "chart"; readonly spec: AgentChartSpec };
      /**
       * Whether the run also sent the statement to the editor, and how far. A run sends nothing since #3891 and
       * records `none`; a run opened before with the setting ticked recorded `applied` where the statement was only put
       * in the editor and `auto-executed` where it was run there, and those entries still read.
       */
      readonly handover: "none" | "applied" | "auto-executed";
      /** Why an earlier run only put its statement in the editor. Present exactly when `handover` is `applied`. */
      readonly handoverWarning?: string;
    })
  | (AgentRunEventBase & {
      readonly kind: "run-finished";
      readonly status: AgentRunTerminalStatus;
      /**
       * Why, for a run that failed before it could do its own work.
       *
       * Optional because most endings do not need one: a run that succeeded, one a
       * user cancelled, and one the loop ended on its own terms are all fully
       * described by `status`. It is set when a drive died before or outside the
       * loop — the case that used to leave a run sitting at `queued` with the
       * reason visible only in the server log.
       */
      readonly reason?: AgentRunFailureReason;
      /**
       * The provider package's own sentence for the execution profile refusal `reason` names, the one member of this
       * event Studio did not write. Written only by the drive's failure record (`recordDriveFailure` in runtime.ts),
       * only beside `reason`, only for a refusal the package raised itself (never a `StudioProfileRefusal`) after the
       * run's connection resolved, only where the engine's record grants the package's own words
       * (`grants.ownWords` `"scrubbed"`), and only through core's scrub of every secret of the run's connection, so a
       * sentence holding one is recorded as `PROVIDER_TEXT_WITHHELD`. Never carried into a prompt. Where it is
       * present, the package's sentence states the repair, and the sentence a `reason` member's docblock says names
       * the repair is shown only as a heading beside it. Absent on every other ending, and on every ledger written
       * before it existed.
       */
      readonly packageSentence?: string;
      /**
       * The model's context window at a `context-overflow` or `context-window-too-small` ending. Absent on every other,
       * and when nothing was stated.
       */
      readonly modelWindow?: AgentModelWindow;
      /**
       * What the model's server said when it ended the run by failing, scrubbed and bounded (`modelErrorOf`). For an
       * administrator: the routes leave it out for anyone else (`readerEvent`). Absent on every other ending and on
       * every ledger written before it existed.
       */
      readonly modelError?: AgentModelError;
      /**
       * What the last request took of the model's window. Written where the drive itself ended the run after a request
       * was answered, and absent on every other ending and on every ledger written before it existed.
       */
      readonly contextUse?: AgentContextUse;
      /**
       * Whether the run met the goal its workflow was opened for (ratified 2026-08-13
       * in #347).
       *
       * A field beside the status rather than a fourth status word, and the reason is
       * an observation rather than a preference: the two axes are genuinely
       * independent. A run can end `succeeded` having answered nothing (the model
       * stopped), `failed` having answered nothing (the turn ceiling), or `failed`
       * with no verdict meaningful at all (the drive died before the loop, so the run
       * never got to try). One word cannot carry both how a run ended and whether it
       * answered — both of the first two were observed on live runs on 2026-08-13.
       *
       * Optional, like `reason` and `stopReason` before it, and for the same reason:
       * a ledger written before this field folds unchanged, and its ABSENCE means
       * exactly what is true of it — no verifier ran. That absence is written on
       * purpose for the third shape above: a run still `queued` at its ending never
       * entered the loop, and calling it "did not answer" would judge a run that was
       * never given the chance to. Adding a fourth status instead
       * would have split `succeeded` by ledger generation, with nothing in an older
       * record to say which meaning applied.
       *
       * `unmet` is omitted when the run answered, so the two halves cannot disagree.
       */
      readonly goalVerdict?: {
        readonly outcome: "answered" | "unanswered";
        readonly verifier: AgentGoalVerifierId;
        readonly unmet?: readonly AgentGoalShortfall[];
      };
      /**
       * The goal rule this run's header names, where it is a rule a provider package's curated reading stated and the
       * run's language no longer states (`withheldGoalRule` in `goal-verifier.ts`): the run is judged by no rule, so
       * no `goalVerdict` is written, and the timeline says why in Studio's sentence. Absent on every other ending.
       */
      readonly goalRuleWithdrawn?: AgentGoalVerifierId;
      /**
       * How the loop itself ended, when the loop is what ended it. Absent on a run
       * the drive failed out of — those carry `reason` instead, and the two are
       * mutually exclusive by construction rather than by convention.
       */
      readonly stopReason?: AgentRunStopReason;
      /**
       * What the model answered, on a run that ends in text (#3889): its last turn, without the result markers it
       * wrote. It is what is shown, what the next question is told, and what the goal rule reads. Absent on every other
       * run, and on one that ended without an answer.
       *
       * What the answer rests on is not written here: every completed read is on its own `tool-completed` event.
       */
      readonly answerText?: string;
      /** The result the answer opens with, which can be one of an earlier question. Absent where there is none. */
      readonly answerResult?: AgentAnswerResult;
      /** What the server knows about the answer and its text does not say. Absent where there is nothing to say. */
      readonly answerFacts?: readonly AgentAnswerFact[];
      /** The queries the answer's text holds in fenced blocks, in order. None of them was run. */
      readonly suggestedQueries?: readonly AgentSuggestedQuery[];
    });

/** A stored result of the conversation: its short name, and where its rows are. */
export interface AgentAnswerResult {
  readonly resultId: string;
  readonly artifact: AgentArtifactReference;
}

/** One fact the server states beside an answer in text (#3889). Each is written only where it is true. */
export type AgentAnswerFact =
  /** No query was run: the text rests on the schema, on a plan or on what the conversation already held. */
  | { readonly kind: "no-query" }
  /** The opened result holds as many rows as one read may answer, so there may be more. */
  | { readonly kind: "row-limit"; readonly rowCount: number }
  /** The model was shown `shown` different rows of the opened result, in all the parts it asked for. */
  | { readonly kind: "part-read"; readonly shown: number; readonly rowCount: number }
  /** The text named a result this conversation does not hold. */
  | { readonly kind: "unknown-result" }
  /** The model server ended the reply at its length limit, so the text stops early. */
  | { readonly kind: "reply-cut" };

/**
 * A query the model wrote into its answer, which nothing ran. `effect` is what the engine's own classifier says: `read`
 * and `change` are what it recognised, and `unknown` is everything else, a block that was cut off included.
 */
export interface AgentSuggestedQuery {
  readonly sql: string;
  readonly effect: "read" | "change" | "unknown";
}

/**
 * One step of the conversation a run belongs to, as the SURFACE needs it.
 *
 * The objective is capped for carrying. A thread of twenty steps would otherwise
 * put twenty full objectives on every header after it, and the full text is one
 * `GET /api/agent/runs/{runId}` away on the run that owns it.
 */
export interface AgentThreadStep {
  readonly runId: string;
  readonly objective: string;
}

/**
 * The conversation a run belongs to, as its header names it.
 *
 * `steps` is what the panel draws the conversation from with no further request, and where the runs are found again when
 * the model is told of them: that is read from their own ledgers when the run is driven (`context/history.ts`, #3888).
 * `text` is empty since then. A release before it wrote a note for the model there, which nothing reads any more.
 *
 * `declined` is set only when continuing a conversation was ASKED for and did not
 * happen. It is persisted rather than answered once, so a reload still shows the
 * notice rather than leaving the user to wonder.
 *
 * Inert by construction, like every other contract here: strings and ids. The
 * state guard therefore admits it exactly as it admits the objective.
 */
export interface AgentThreadContext {
  readonly threadId: string;
  /** Prior steps, oldest first. Empty for a thread's first run. */
  readonly steps: readonly AgentThreadStep[];
  readonly text: string;
  /**
   * How many steps have fallen off the FRONT of this conversation, across its whole
   * length rather than at this link.
   *
   * Cumulative because each header carries at most `AGENT_THREAD_MAX_STEPS`, so the
   * per-derivation figure is 1 forever once the cap is reached: a thirty-step
   * conversation would keep reporting that one step was dropped. Absent means none.
   */
  readonly droppedSteps?: number;
  /**
   * Why continuing did not happen, in codes a surface can say something specific about.
   *
   * `"disabled"` is the switch (`LIBREDB_AGENT_THREAD_CONTEXT`), off or not known, `"error"` an
   * unreadable ledger, and `"repointed"` a predecessor established against another
   * database than this connection now addresses.
   *
   * `"repointed"` is split out and the rest are not, and the line between them is NOT a
   * remedy. It was written as one — the decline was said to persist until the connection
   * is pointed back — and that was false: the route writes the CURRENT identity onto the
   * run this question opens (`route.ts`, the `connectionIdentity` field of its `start`
   * call), and the next question of the conversation continues THAT run, so it matches and
   * carries. The decline is exactly one question long, and pointing the connection back afterwards does not restore the
   * old conversation either — it declines once more, in the other direction.
   *
   * What earns the split is that this is the only code here that does not report a
   * failure. It is reached only after every check in `route.ts` has PASSED: the
   * predecessor exists, is this session's, is on this connection, has ended, and its
   * ledger read. The server then refuses the carry on purpose, because the earlier steps'
   * claims are about a database this run is not reading — carrying them would have been
   * WRONG, not merely impossible. Two consequences a shared sentence cannot deliver: the
   * user must not go hunting for a fault that does not exist, and they must learn that
   * their own saved connection has moved, which nothing else tells them. That last is
   * mechanical, not a guess: no client module computes `connectionIdentity` at all, and
   * the panel compares the connection's ID, which re-pointing a saved record does not change.
   * This code is the only channel the operator has for learning it moved.
   *
   * The five left under `"unavailable"` are failures and are alike as failures — the
   * predecessor does not exist, is not this session's, is on another connection, has not
   * ended, or is named by an id the ledger refuses. Two are the caller's own bug (no such
   * run, malformed id), one is transient and resolves by itself (not ended yet), one is
   * session-scoped and cannot be fixed from this session at all (another session's run),
   * and the last is a case the panel never reaches, because it sends no question to a
   * conversation of another connection. Splitting them would also start telling a caller guessing ids
   * which of its guesses were wrong, which is the leak `"repointed"` does not have
   * (#512).
   */
  readonly declined?: "unavailable" | "disabled" | "error" | "repointed";
}

/**
 * The thread as a LEDGER HEADER carries it.
 *
 * `threadId` is absent when the run starts a conversation of its own, and the fold
 * supplies the run's own id — the same rule that lets a header with no thread at all
 * fold to a thread of one. It matters for a DECLINED continuation: naming that thread
 * after the run it was refused would make a later follow-up inherit a root that was
 * never part of the conversation.
 */
export type AgentThreadHeader = Omit<AgentThreadContext, "threadId"> & { readonly threadId?: string };

/**
 * What a question was limited to, as the listing before the run answered it.
 *
 * A browser is told `containers` alone (`readerRecord`): the panel has no use for the others, and a large server has
 * thousands of them.
 */
export interface AgentChosenContainers {
  /** The chosen containers, each path 1 to the engine's depth long. */
  readonly containers: readonly (readonly string[])[];
  /** The containers listed beside them and not chosen. Absent where no listing was read. */
  readonly others?: readonly (readonly string[])[];
  /** How many more there are than `others` names. */
  readonly othersNotNamed?: number;
  /** The container the session is in, as deep as a listing marked one. */
  readonly session?: readonly string[];
}

/**
 * One run, whole. Everything a restarted process needs to continue, and nothing
 * a restarted process could not read: no client, no credential, no result set.
 */
export interface AgentRunRecord {
  readonly runId: string;
  readonly mode: AgentRunMode;
  /** The permission the run was opened with; absent on a run that was opened by mode and workflow. */
  readonly permission?: AgentPermission;
  /**
   * Required HERE and optional on the ledger header, which is the whole
   * compatibility story in one sentence: the fold always produces a workflow type,
   * and an older header simply does not carry one. Every reader therefore has a
   * value, and no reader has to know which generation of writer produced its run.
   */
  readonly workflowType: AgentRunWorkflowType;
  /**
   * Whether the workflow above was inferred from the objective or picked by a person.
   *
   * On the record for the reason `mode` and `workflowType` are — a reader that
   * rehydrates after a reload must see what the run was opened with — though the
   * consequence is narrower: nothing the run DOES depends on it, only what the
   * surface says about it.
   *
   * Required here and optional on the ledger header, the same compatibility story the
   * two fields above have. A header written before the field folds to `"chosen"`;
   * `DEFAULT_AGENT_WORKFLOW_SOURCE` carries the reasoning.
   */
  readonly workflowSource: AgentRunWorkflowSource;
  /**
   * How the reading that produced that workflow went, when one was made.
   *
   * On the record for the reason `workflowSource` is, and it is the same reason twice:
   * the sentence the surface owes has to survive a reload, and a panel that rehydrates
   * from the ledger holds no memory of the classify request it never made. Without it
   * the provenance was durable and its OUTCOME was not, so a reloaded panel read a
   * fallback back to the user as a verdict.
   *
   * Required here and optional on the ledger header, the same compatibility story the
   * three fields above have. A header written before the field folds to
   * `"unrecorded"`; `DEFAULT_AGENT_WORKFLOW_READING` carries the reasoning.
   */
  readonly workflowReading: AgentRunWorkflowReading;
  /**
   * How this run asks its model for a tool call.
   *
   * Decided once, by the capability gate on the start path, and carried here for the
   * reason `mode` is: a resumed drive must ask the same way the drive that died
   * asked, and a model's answer to "can you call tools" is not something a later turn
   * should re-decide mid-run.
   *
   * Optional, and absent folds to `native` — what was true of every run written before
   * the prose path existed, and of every model that can call a tool.
   */
  readonly toolProtocol?: AgentToolProtocol;
  /**
   * The statement language this run writes in, which picks its workflow variant in `agent-manifest.ts`.
   *
   * Decided once at open from the manifest and carried here for the reason `toolProtocol` is: tool
   * selection, narrowing, the prompt, the verifier and a resumed drive all read it from the record, never
   * from the live connection, so a run is the same run in a process that cannot reach its database.
   *
   * Optional, and absent reads as `sql`: every ledger written before this field was an SQL run. A header
   * naming a language this build does not hold is refused when the ledger is read (`runHeaderRefusal`),
   * so a folded record only ever carries an id this build holds. An agent-mode run that sends statements on a
   * provider package's engine whose record now grants another language is refused by name at its drive
   * (`driveAgentRunOutcome` in runtime.ts).
   */
  readonly statementLanguage?: AgentStatementLanguageId;
  /**
   * The engine id of the run's connection when it opened, a provider package's engine's, which picks
   * the curated `inspect_operations` readings the run is offered (Studio's grant of its agent readings, its engine
   * record's `grants.agentReadings`).
   *
   * Decided once at open and read by tool selection and the curated reading, never from the live connection,
   * for the reason `statementLanguage` gives.
   *
   * Optional, because a header written before this field records none, and such a run is offered the six
   * curated readings it was opened with. A header naming an engine the installed catalog does not serve, or an
   * agent-mode operations run on an engine that offers agent mode no reading, is refused when the ledger is read
   * (`runHeaderRefusal`).
   */
  readonly engine?: string;
  /**
   * The rule this run is judged against, decided once at open from its workflow variant.
   *
   * On the record for the same reason as `statementLanguage`: the verdict a resumed drive records must be
   * measured against the bar the run was opened under, read from the ledger rather than re-derived from a
   * manifest that may have changed since.
   *
   * Written on every agent run. Absent on a plan, and on an agent run opened while the rule was left out where it was
   * the SQL workflow's, which `UNWRITTEN_GOAL_RULES` reads. The run's tools follow the rule too (`selectAgentTools`),
   * so an unfinished run still holds what its rule asks for. An agent-mode header naming a
   * verifier with no rule, or a retired one, or a workflow with no variant on its language, is refused when the
   * ledger is read (`runHeaderRefusal`), so a folded agent-mode record only ever resolves to a rule `goalOf`
   * judges, with one exception: a rule a provider package's curated reading stated and no longer states is read
   * with its verdict withheld (`withheldGoalRule` in `goal-verifier.ts`), and with no variant where the package
   * dropped the reading, whose variant goes with it. A plan is judged by the planning rule whatever this field holds, so it is not checked on a plan.
   */
  readonly verifier?: AgentGoalVerifierId;
  /**
   * The conversation this run belongs to.
   *
   * Required HERE and optional on the ledger header, which is the whole
   * compatibility story in one sentence: the fold always produces a thread. A run
   * whose thread was not recorded is a thread of ONE, named after itself — which
   * is what was true of it, since no run belonged to a conversation then, and it
   * is equally true of a run that starts a conversation today.
   *
   * It is on the record for the reason every other header field is: a resumed
   * drive must be told the same thing the drive that died was told, so the context
   * has to live in the ledger rather than in a request body only the opener saw.
   */
  readonly thread: AgentThreadContext;
  readonly status: AgentRunStatus;
  readonly actor: AgentRunActor;
  /** The single connection this run may reach; the server builds the scope from it. */
  readonly connectionId: string;
  /**
   * WHICH DATABASE that connection addressed when this run opened, as
   * `connectionIdentity` fingerprints it: engine, host, port, database, service,
   * instance, role, the declared location and the SSH tunnel it is reached through, and deliberately not the
   * password.
   *
   * The id above names the RECORD; this names the database behind it, and the two
   * are not the same fact. A saved connection edited to address another server keeps
   * its id, so a conversation checked only on the id carried one database's
   * established claims into a run reading another — nothing refused, nothing wrong to
   * look at, and a report about production resting on staging (#509).
   *
   * Optional because a header written before this field records nothing about the
   * database it read, and a mismatch must not be invented out of that silence: absent
   * is carried, a recorded identity that DISAGREES is what declines. Excluding the
   * password is the point of reusing that function rather than hashing the record —
   * rotating a credential does not change which database this is, and must not cost a
   * user the conversation they were having.
   */
  readonly connectionIdentity?: string;
  /** The database a run on a server-level connection reads, fixed when it opens (#1530). */
  readonly catalog?: string;
  /** What the person limited the question to; absent, it is about everything the connection reads. */
  readonly chosen?: AgentChosenContainers;
  /** The user's own question, in their words. */
  readonly objective: string;
  /** What the person attached to the question, as it was when it was sent (#3890); absent where nothing was. */
  readonly attachments?: readonly AgentAttachment[];
  /** What the question said of the columns whose values may not go to the model; absent, no values are read for it. */
  readonly columnValues?: AgentColumnValuesRequest;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  /** The run's ledger, in order. The only history there is. */
  readonly events: readonly AgentRunEvent[];
}

/**
 * One step of a finished conversation, as the history surface needs it.
 *
 * Carried by `AgentConversationSummary` rather than by the run record itself: a
 * conversation's steps are separate runs, each with its own ledger, and the history
 * surface needs one projection of them it can list without reading N ledgers.
 *
 * Inert by construction, like every contract here: identifiers, enumerated strings
 * and numbers. It is what `src/lib/agent/history.ts` folds out of the history index
 * stream, and the route returns it to the owner verbatim.
 */
export interface AgentConversationStep {
  readonly runId: string;
  readonly objective: string;
  readonly workflowType: AgentRunWorkflowType;
  readonly mode: AgentRunMode;
  readonly status: AgentRunTerminalStatus;
  /**
   * Whether the run ANSWERED, in the verifier's own verdict — `null` when no verdict
   * exists, which is the case for a run that never entered the loop (it ended before
   * it began, so there is nothing to judge).
   */
  readonly answered: boolean | null;
  /** The connection the step was opened on; single-connection by thread induction. */
  readonly connectionId: string;
  /** Its database where the connection reaches a whole server, absent on a step an earlier Studio recorded. */
  readonly catalog?: string;
  readonly createdAtMs: number;
  /** When the step finished, not when it was opened. */
  readonly updatedAtMs: number;
}

/**
 * One finished conversation, whole: every step that belongs to it, oldest first.
 *
 * The steps are the conversation — the thread is a linked list in the run headers,
 * and the history index records the same links as a flat, append-only stream. This
 * shape carries no derived "latest" fields, because a derived figure beside the
 * components it was derived from is two answers to one question and they can
 * disagree; the latest step is `steps.at(-1)`.
 */
export interface AgentConversationSummary {
  readonly threadId: string;
  readonly steps: readonly AgentConversationStep[];
}
