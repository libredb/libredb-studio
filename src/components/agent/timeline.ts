import type { ModelWindow } from "@/lib/agent/context/window/model-window";
import { AGENT_MINIMUM_WINDOW, AGENT_TESTED_WINDOW, windowRangeSentence } from "@/lib/agent/context/window/ranges";
import { PLAN_ESTIMATE_OPERATIONS } from "@/lib/agent/agent-manifest";
import type { AgentContextCharge } from "@/lib/agent/context-snapshot";
import { mergeDisjoint } from "@/lib/agent/disjoint-merge";
import { AGENT_MAX_REPAIR_ATTEMPTS, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import type { AgentGoalShortfall } from "@/lib/agent/goal-verifier";
import { type AgentInventoryNoun, TABLE_INVENTORY_NOUN } from "@/lib/agent/inventory-noun";
import { inventoryGaps, unlistedInventoryReason } from "@/lib/agent/inventory-objects";
import type { AgentPlanAccess, AgentPlanSummary } from "@/lib/agent/plan-summary";
import { AGENT_PACK_READING_REFUSAL_HEADLINES, AGENT_PACK_SHORTFALL_SENTENCES } from "@/lib/agent/languages/client";
import { fillAgentText, readDeclaredCardEvent } from "@/lib/agent/languages/declared-words";
import type { AgentPackReadingDenyCode, AgentPackShortfall } from "@/lib/agent/languages/pack";
import type { ClientAgentEventWords, ClientAgentReadingWords } from "@/lib/catalog/client-catalog";
import { isPlanRefusal } from "@/lib/agent/plan-draft";
import type { PlanDraftRequestCheck } from "@/lib/agent/plan-statement";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import type { AgentInventoryGaps } from "@/lib/agent/types";
import {
  type AgentAnswerFact,
  type AgentChartSpec,
  type AgentEvidenceReference,
  type AgentReadingDenyCode,
  type AgentReportClaim,
  type AgentRunEvent,
  type AgentRunFailureReason,
  type RequestPart,
  type AgentRunMode,
  type AgentRunStatus,
  type AgentRunStopReason,
  type AgentRunWorkflowReading,
  type AgentRunWorkflowSource,
  type AgentRunWorkflowType,
  type AgentSuggestedQuery,
  type AgentToolRefusal,
  DEFAULT_AGENT_WORKFLOW_READING,
  DEFAULT_AGENT_WORKFLOW_SOURCE,
  DEFAULT_AGENT_WORKFLOW_TYPE,
  isStudioRecommendation,
} from "@/lib/agent/types";

/**
 * One run's ledger, turned into the timeline a user reads (#329 T10a).
 *
 * Mostly types from the runtime modules: this file runs in the browser, and the
 * modules that define these contracts reach the durable backend and the database
 * drivers. `import type` erases, so the rail carries the vocabulary without
 * carrying the runtime (the boundary T12 pins mechanically).
 *
 * Two properties of the translation are deliberate and tested:
 *
 *  - **Wording the app chose and text that came from elsewhere never share a
 *    field.** `headline`/`detail` are this repository's own words; `quoted` is
 *    verbatim content from the model, the engine or the user, and the rail renders
 *    it as a quoted block. Database content is untrusted input — the same rule the
 *    prompts follow — so it is never spliced into a sentence the user would read as
 *    the app speaking.
 *  - **A policy denial reads as a denial.** It is reported by its deny code, and
 *    there is no engine text to show because the refusal type carries none (T2).
 *    A database error is the only variant with a message, and that message is
 *    `quoted`, not narrated.
 *
 * The value imports from the runtime modules are each deliberate (#329 T10b, the
 * per-workflow ceilings, #396 and #414): `execution-policy.ts`, because the budget
 * meter's ceilings have to be the numbers the server actually enforces rather than a
 * second copy that can drift from them; `DEFAULT_AGENT_WORKFLOW_TYPE` from `types.ts`,
 * because a header written before the workflow field must fold to the same workflow
 * the server reads it as; `TABLE_INVENTORY_NOUN` from `inventory-noun.ts`, because a
 * ledger written before the noun existed must fold to the word it was written under,
 * and spelling "table"/"tables" a second time here is exactly the drift that default
 * exists to prevent; `isPlanRefusal` from `plan-draft.ts`, because the rail must
 * read a plan run's refusal with the scan the server reads its deliverable with;
 * `PLAN_ESTIMATE_OPERATIONS` from `agent-manifest.ts`, the one record of what a plan is; and
 * `languages/client.ts`, the packs' client tier, for the refusal headlines and shortfall
 * sentences a language pack declares, so the rail names none of their codes.
 *
 * Some of these modules have value imports of their own (a query limit, the SQL
 * splitter, the packs' client facets and their leaves), so "types only" is not what
 * keeps server code out of the browser bundle. What does is measured, not described:
 * the walk in `client-import-boundary.test.ts` follows every value import from
 * `AgentRail.tsx`, this file included, and fails on any server module it reaches;
 * `plan-draft-boundary.test.ts` pins `plan-draft.ts` on its own; and the client tier
 * of `language-boundary.test.ts` keeps every pack's client facet from reaching a
 * server module.
 */

export type AgentTimelineTone = "neutral" | "progress" | "refused" | "done";

type PlanStatementEvent = Extract<AgentRunEvent, { kind: "plan-statement-drafted" }>;

/**
 * What each sentence the drive says is called in the rail, in the reader's terms.
 *
 * A table rather than the notice's own text. This maps an identifier to a label and is not
 * coupled to model tuning at all: the wording lives in `lib/agent/models/notices.ts`, one baseline
 * every model is told, and a rail that printed the paragraph would be handing the user prose
 * written for a model to act on.
 */
const GUIDANCE_HEADLINE: Record<Extract<AgentRunEvent, { kind: "guidance-issued" }>["notice"], string> = {
  "report-reminder": "Asked to file its report",
  "plan-statement": "Asked for a runnable statement",
  // Named for what the reader can see happened rather than for the limit that did it: the turn
  // produced nothing and the run kept going.
  "turn-cut-off": "A turn ran long and was cut; asked again",
  // The same shape and the same wording, for the other limit: this turn produced nothing because
  // the answer itself was too long, and the run kept going.
  "model-output-limit": "An answer was cut at its length limit; asked again",
  "report-reserve": "Told this is its last turn",
  "plan-bar": "Told what the report is judged on",
  "usage-bar": "Told what the report is judged on",
  // The call the model wrote out instead of making: the reader sees a turn that did nothing,
  // and this names what it actually was.
  "tool-call-as-text": "Wrote a tool call as text; asked to make it properly",
  "unread-stop": "Asked to read the database itself",
  "tool-call-unreadable": "Told its tool call could not be read",
  "answer-due": "Asked for its answer",
  "announced-call": "Announced a tool call; asked to make it",
  "query-not-run": "Wrote a query without running it; asked to run it",
  "json-reply": "Replied with JSON only; asked for its answer",
  /*
    The three notices delivered INSTEAD of running a call. They reach a reader through the
    `call-held` entry that records the hold, which is where the rail shows them — one entry
    per delivery, and the tone that says the server did not run the call. Their names are
    here because the vocabulary is one union (B51) and a reader of a ledger written by a
    later build must not meet an id this table has no word for.
  */
  "present-before-report": "Asked to present the result first",
  "cite-what-you-read": "Asked to cite what it read",
  "compare-before-report": "Asked to compare the plans it holds",
};

/**
 * What a surface needs to render the statement a PLAN run drafted, taken from the
 * ledger's own record of it (item 7 of the plan-mode SQL-generator design of
 * 2026-08-15).
 *
 * A `Pick` of the event rather than a shape written out again: every field here is a
 * claim the SERVER made about the statement — the guard's verdict, what the identifier
 * check found — and a second declaration is a place where the rail could come to say
 * something the run never established.
 *
 * It carries the SQL and the findings and no rendering decision at all. How a write is
 * marked, and in what words, is the card's question (`AgentRail`), because that is
 * where the marking has to survive a screen reader as well as a colour.
 *
 * `guardApplicable` is the one field that is NOT picked, and is required here where the
 * event has it optional. Absent on the event means the guard applied — a ledger written
 * before #414 carries no value and every draft in one was SQL the guard did read — and
 * that default belongs in the fold below, decided once. Preserving the absence would
 * leave each consumer to re-derive it, and the obvious spelling of the derivation
 * (`if (!draft.guardApplicable)`) is the WRONG one: it would tell a reader that this
 * engine's statements are not SQL about every SQL draft recorded before #414.
 */
export type AgentPlanStatementView = Pick<
  PlanStatementEvent,
  "sql" | "readOnly" | "guardViolation" | "identifiers" | "language" | "requestCheck"
> & {
  /** Whether the SQL statement guard could read this draft at all. */
  readonly guardApplicable: boolean;
  /**
   * What this run's own inventory called the objects the name check looked in
   * (#414), taken from its `context-captured` entry and defaulted to
   * `TABLE_INVENTORY_NOUN` for a run that captured nothing.
   *
   * Required here where the event's is optional, for the reason `guardApplicable` is:
   * the reading of an absent value belongs in the fold, decided once, rather than in
   * every surface that renders a card.
   */
  readonly noun: AgentInventoryNoun;
};

export interface AgentTimelineItem {
  /** Stable within one render, unique even when two entries share a timestamp. */
  readonly id: string;
  readonly atMs: number;
  readonly tone: AgentTimelineTone;
  /** The app's own words. */
  readonly headline: string;
  /** The app's own words, secondary. */
  readonly detail?: string;
  /** Verbatim content from the model, the engine or the user. Rendered quoted. */
  readonly quoted?: string;
  /**
   * Prose the MODEL wrote, for a surface to render with the structure it wrote it in.
   *
   * A third field beside the two above rather than a use of either, because it is a
   * third thing. `detail` is the application speaking, and the closing statement is
   * not the application; `quoted` is content shown verbatim, which is right for a
   * statement, an engine message or the user's own objective, and wrong for the one
   * entry whose whole content is a model's markdown — measured live, a plan run's
   * output reached the user as hash marks and asterisks (#373 review).
   *
   * It is still untrusted content. What changes is that its headings and bullets are
   * rendered as headings and bullets (`renderProse`, which builds React nodes and
   * reaches no HTML parser); what does not change is that it stays in a block of its
   * own, so a reader can still see where the application stopped speaking.
   */
  readonly prose?: string;
  /**
   * The statement this entry drafted, when it drafted one (#329 T11). Present is
   * what makes the rail offer to open it in a new tab; a user action is still what
   * opens it.
   */
  readonly applySql?: string;
  /**
   * The artifact this entry produced, when it produced one. Its rows are fetched
   * from the run's own artifact route and hydrated into the bottom panel — the rail
   * itself renders no grid.
   */
  readonly artifactId?: string;
  /**
   * How the run said to DRAW the artifact above, when this entry is an answer composed
   * as a chart. Carried here so the surface a shown result opens in comes from what
   * the run RECORDED rather than from what its rows happen to look like — the same
   * rule the explain surface follows. Absent on a table answer and on every other
   * entry, because neither recorded a chart.
   */
  readonly chartSpec?: AgentChartSpec;
  /**
   * Set on the ONE entry that is the run's own answer, and on nothing else.
   *
   * A read the run took along the way and the answer it composed both carry an
   * `artifactId`, and the surface that shows the answer as it arrives (`AgentRail`)
   * must not tell them apart by which optional fields happen to sit beside it: an
   * answer with a table presentation and no hand-over carries exactly what a
   * `statement-drafted` plus `tool-completed` pair carries between them. So the fold
   * names the entry rather than leaving the browser to infer it.
   */
  readonly isAnswer?: true;
  /**
   * The run whose result `artifactId` is, on the ending of a run that answered in text: such an answer can open with a
   * result of an earlier question, which is read under the run that recorded it. Absent on every other entry, whose
   * result is this run's own.
   */
  readonly artifactRunId?: string;
  /**
   * What the RUN already did with this entry's statement, when the entry is an
   * answer the run handed to the editor (see the "Handing the answer to the editor
   * (auto-execute)" section of `docs/AGENT.md`).
   *
   * Present only for a handover that happened: `none` is the setting being off, and
   * carrying it here would ask the rail to act on a decision to do nothing. The
   * statement rides along rather than being read off `applySql`, so the text the host
   * receives is the one THIS decision was recorded with and the field is total —
   * there is no handover here without the statement it handed over.
   *
   * `applySql` stays beside it and means what it always meant: the user may take the
   * statement themselves. This field is the run's own action, and the rail performs
   * it once per entry rather than offering it.
   */
  readonly handover?: {
    readonly kind: Exclude<Extract<AgentRunEvent, { kind: "answer-composed" }>["handover"], "none">;
    readonly sql: string;
  };
  /**
   * The statement a PLAN run drafted, when this entry is the ledger's record of one.
   *
   * Deliberately NOT `applySql`, which is the field the shared hydration control
   * reads: that control's "Open in new tab" carries no mark, and the one thing this
   * entry may not do is put a `DELETE` one unremarkable click from the user's editor.
   * A surface that renders this field renders the mark with it, or it renders neither.
   */
  readonly planStatement?: AgentPlanStatementView;
  /**
   * Set on the closing entry of a plan run that produced no statement and SAID SO —
   * the `NO STATEMENT:` outcome its rules define (item 3 of the design).
   *
   * A flag rather than the words, because the words are the model's and are already in
   * `prose`. What this says is that the entry is that outcome, so a surface can present
   * it as the ending it is instead of as a closing statement that happens to begin
   * oddly. The marker itself is stripped out of `prose` before it gets here: it is a
   * protocol token the model was instructed to emit, not something it wrote for a
   * reader.
   */
  readonly planRefusal?: true;
  /**
   * Set on the closing entry of a plan run whose ledger records a drafted statement:
   * the run's deliverable is already offered, MARKED, from the card below this entry.
   *
   * The prose this flag sits on is the text the statement was read out of, so the same
   * SQL is in both places. #389's per-block "Open in new tab" inside the prose carries
   * no mark, no accessible name and no colour — it was written for a mode that had no
   * ledger record to mark from — so a surface rendering this entry withholds it and
   * lets the card be the hand-off. That is the whole point of item 4 of the design:
   * the user must never be handed a statement unlabelled when the run knows what it
   * found in it.
   *
   * Only the editor control goes. The block still renders and still copies.
   */
  readonly planStatementRecorded?: true;
  /**
   * Set on the entries that are the run's own scaffolding rather than anything it
   * found: the header it opened with, the drive starting, and the schema capture that
   * grounded it.
   *
   * The FOLD names them, for the reason it names `isAnswer` rather than leaving the
   * browser to infer it: a surface that collapsed them by matching their headlines
   * would be reading the app's own copy as a protocol, and the first reworded
   * headline would silently promote a chrome entry to a substantive one. What is
   * chrome is a property of the EVENT KIND, which is a fact this function holds and a
   * rendered string is not, with one fact of the event beside it: a capture that left a
   * part of the inventory unread is not chrome (#3377), because what the run was not
   * given is a fact a reader needs before the answer, not scaffolding.
   *
   * It is a presentation hint and not a claim: every one of these entries is still
   * folded in full, still carries its detail and its quoted objective, and a surface
   * is free to render them exactly as it renders the rest.
   */
  readonly chrome?: true;
}

/**
 * One bound the server enforces, and what the run's ledger says it has spent.
 *
 * `limit` comes from `execution-policy.ts` itself, and `used` is counted from the
 * durable entries the enforcement layer produced — never from a client-side
 * estimate of what a call "probably" cost.
 */
export interface AgentBudgetGauge {
  readonly id: "statements" | "database-time" | "repairs";
  /** The app's own words. */
  readonly label: string;
  readonly used: number;
  readonly limit: number;
  readonly unit: "count" | "ms";
}

/** What one claim in a report rests on, resolved out of the run's own ledger. */
export interface AgentEvidenceCitation {
  readonly id: string;
  /** The app's own words: which artifact or which capture. */
  readonly label: string;
  /**
   * The same words, at the length a chip can carry them.
   *
   * A correlation id is a UUID in a real run — `Artifact
   * 722b2a10-e3f2-4b9c-8177-367359a21500` was measured filling a chip in a 384px
   * panel on 2026-08-21, leaving no room for `detail`, which is the half that says
   * what the read actually returned. So the identifier is cut to the eight characters
   * this rail prints an identifier at everywhere else, `label` keeps the whole one for
   * the surface that has the width for it, and both are written by one author so they
   * cannot come to name different things.
   */
  readonly shortLabel: string;
  /** The app's own words about what the ledger holds for it. */
  readonly detail: string;
  /** False when this timeline holds no entry the reference names. */
  readonly resolved: boolean;
  /** Verbatim: the statement that produced the cited artifact, when there is one. */
  readonly quoted?: string;
  /** Verbatim: where in the evidence the model says the claim is. */
  readonly locator?: string;
  /**
   * The artifact whose rows this citation can be shown from (#329 T11). Set only on
   * a RESOLVED artifact citation: a reference this timeline holds no entry for is
   * also one whose rows there is no point asking the server for, and a snapshot is
   * not an artifact at all.
   */
  readonly artifactId?: string;
}

export interface AgentReportClaimView {
  readonly id: string;
  /** The model's own words. Rendered as quoted content, never as the app speaking. */
  readonly quoted: string;
  readonly citations: readonly AgentEvidenceCitation[];
}

export interface AgentRunReport {
  readonly claims: readonly AgentReportClaimView[];
}

/** One query behind an answer in text, with the facts the server recorded of it. */
export interface AgentAnswerRead {
  readonly id: string;
  /** What the run calls the result, `r3`. */
  readonly resultId: string;
  /** The statement the model wrote. */
  readonly sql: string;
  /** What reading it answered. Null for a plan: its statement was never run, and a plan's lines are no rows. */
  readonly answered: {
    readonly rows: number;
    /** Whether the row count equals the most one read may answer, so there may be more. */
    readonly limitReached: boolean;
  } | null;
}

/** The answer of a run that ended in text (#3889), and the evidence the server recorded beside it. */
export interface AgentTextAnswerView {
  /** The model's own words, with every result marker taken out. */
  readonly text: string;
  /** Studio's sentences about the answer, each present only where it is true. */
  readonly facts: readonly string[];
  /** The queries inside the text, as they stand in it, with what each would do. None was run. */
  readonly suggestions: readonly AgentSuggestedQuery[];
  readonly reads: readonly AgentAnswerRead[];
}

/**
 * What the run's LAST schema capture covered, for the surfaces that state the
 * provenance of an answer rather than the chronology of the run.
 *
 * The last one and not the first: a run can capture more than once, and what grounded
 * the answer is the reading that was in hand when it was composed. The fields are the
 * capture event's own — `tableCount` included, which is the name of a SHAPE rather than
 * a claim about the world, so the WORD a reader sees comes from `noun` (#414).
 *
 * Null for a run that captured nothing, which is a different state from a run that
 * captured an empty schema and must not be rendered as one.
 */
export interface AgentCaptureView {
  readonly fingerprint: string;
  readonly tableCount: number;
  readonly noun: AgentInventoryNoun;
}

export interface AgentRunTimeline {
  readonly items: readonly AgentTimelineItem[];
  /** Folded from the ledger, never from what a request once returned. */
  readonly status: AgentRunStatus;
  /**
   * A stop has been asked for and the run has not reached its checkpoint yet.
   * Read by the rail's stop control, which is why it exists at all (#329 T10b) —
   * T10a left it out precisely because nothing read it then.
   */
  readonly stopRequested: boolean;
  /**
   * The mode the run was OPENED in, folded from whichever of the two entries carries it
   * — the header, or the `run-started` event for a stream joined after the header has
   * gone past. `agent` for a ledger holding neither, which is the wording such a fold
   * has always been described with.
   *
   * It is on the run record because the rail's own `mode` state is a SELECTION: the
   * header toggle is frozen only while a start is held, so it is live again the moment
   * the run opens and decides the NEXT run. A surface describing THIS run — the safety
   * strip's posture, and the workflow-and-mode line under the objective — reads it here,
   * or one click on Plan relabels a run that is executing reads.
   */
  readonly mode: AgentRunMode;
  /**
   * Why the run failed, when the server classified a cause; null otherwise.
   *
   * Folded alongside `status` rather than derived from the last item, so the rail
   * can say why a run ended without walking the timeline it renders.
   */
  readonly failureReason: AgentRunFailureReason | null;
  /**
   * The provider package's own sentence for the profile refusal `failureReason` names, as `run-finished` recorded it
   * (`packageSentence`); null on every other ending and on a ledger written before the member existed.
   *
   * The one text on the ending Studio did not write. The server records it only under the engine's grant of the
   * package's own words and through core's scrub of the run's connection, so a sentence holding a credential arrives
   * as the scrub's withheld marker. Read only beside a reason a package's refusal is recorded under, so every surface
   * that shows it shows the reason's heading beside it (`PACKAGE_REFUSAL_HEADINGS`), and shown quoted, never inside a
   * sentence of Studio's.
   */
  readonly packageRefusal: string | null;
  /**
   * The sentence with the numbers of a run the model's window ended, where the ending recorded them; null on every other
   * run (`windowEndingOf`).
   */
  readonly windowEnding: string | null;
  /** What the last request took of the model's window; null where the ending did not record it (`contextUseOf`). */
  readonly contextUse: string | null;
  /** The ending recorded that earlier questions of the conversation were not sent to the model in full (#3888). */
  readonly earlierShortened: boolean;
  /**
   * How the loop ended, as `run-finished` recorded it; null before the run finishes or for a
   * ledger written before the field existed.
   *
   * Folded beside `failureReason` because a run the loop itself ended as `failed` (a model
   * timeout, a deadline) carries a stop reason and NO failure reason, and a surface that read
   * only the failure reason called that run unclassified (#1461).
   */
  readonly stopReason: AgentRunStopReason | null;
  readonly budget: readonly AgentBudgetGauge[];
  /**
   * How many of this run's CHARGED statements carry no duration on the ledger, so the
   * database-time gauge above is missing whatever they cost (#512).
   *
   * A count rather than a flag, and a fact rather than an estimate: it is the number of
   * settled steps whose entry the tracker charged and which record no `elapsedMs`. That
   * is every refusal written before the field existed, and it is why the gauge does not
   * simply sum a zero for them — a zero would state that a failed statement cost the
   * database no time, and #477's rule is that an unknown measurement may not be
   * presented as a measured one.
   *
   * Zero for a run whose every charged statement carries its duration, which is what a
   * run driven by this build produces — so the rail says nothing about missing durations
   * on such a run. The caveat is per RUN for that reason: a standing claim would keep
   * describing a defect the run in front of the reader does not have.
   */
  readonly statementsWithoutDuration: number;
  /**
   * What the run was opened FOR, folded from its header — and therefore which row of
   * `AGENT_WORKFLOW_BUDGETS` the server is enforcing on it. The gauges above are
   * built from that row, and the rail states the ceilings nothing counts from the
   * same one, so meter and server cannot disagree.
   */
  readonly workflowType: AgentRunWorkflowType;
  /**
   * WHERE that workflow came from, folded from the same header.
   *
   * The surface owes a user who was handed a workflow a sentence it does not owe one
   * who picked it, plus the way out of it. That sentence is read from HERE rather than
   * from the rail's memory of the request it sent, which is the whole reason the field
   * is on the run record: a rail that reloads, or a second surface that joins the
   * stream after the run opened, holds no such memory and would otherwise present an
   * inferred run as one the user chose.
   */
  readonly workflowSource: AgentRunWorkflowSource;
  /**
   * How that reading went, folded from the same header.
   *
   * The surface says a different sentence for a workflow a classifier NAMED and for one
   * it fell back to, and both of those are different again from a run whose record does
   * not say. Folded here rather than remembered by the rail that made the request: the
   * rail's memory dies with the page, and the sentence it leaves behind — a fallback
   * read back as a verdict — is a claim about the run that its own record contradicts.
   */
  readonly workflowReading: AgentRunWorkflowReading;
  /** The run's composed report, or null while it has composed none. */
  readonly report: AgentRunReport | null;
  /** What the run's schema capture covered, or null for a run that captured nothing. */
  readonly capture: AgentCaptureView | null;
  /** The answer in text, for a run that ended in one; null on every other run. */
  readonly textAnswer: AgentTextAnswerView | null;
}

const LEDGER_KINDS: ReadonlySet<string> = new Set<AgentLedgerEntry["kind"]>([
  "run-opened",
  "event",
  "cancellation-requested",
]);

/**
 * Reads one NDJSON line, or answers null for a line this build cannot use.
 *
 * Null rather than throwing, for two reasons that both happen in practice: the last
 * chunk of a stream can be a partial line, and a newer server can write an entry
 * kind this bundle has never heard of. Neither is a reason to tear down a timeline
 * the user is already reading.
 */
export function parseLedgerLine(line: string): AgentLedgerEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const candidate = parsed as { kind?: unknown; event?: unknown };
  if (typeof candidate.kind !== "string" || !LEDGER_KINDS.has(candidate.kind)) return null;
  // An "event" wrapper with nothing in it would reach describeEvent as undefined.
  if (candidate.kind === "event" && (typeof candidate.event !== "object" || candidate.event === null)) return null;

  return parsed as AgentLedgerEntry;
}

const TERMINAL_TONES = {
  succeeded: "done",
  failed: "refused",
  cancelled: "refused",
} as const satisfies Record<string, AgentTimelineTone>;

const tokenFigure = (tokens: number): string => tokens.toLocaleString("en-US");

const OVERFLOW_FACT = "This question and its data did not fit the model's context window";
const LARGER_WINDOW = "or serve the model with a larger window.";
const OVERFLOW_REPAIR = `Ask for fewer rows or columns, ${LARGER_WINDOW}`;

/** What each part of a request is called where it was the largest of one that did not fit (`context/assemble.ts`). */
const LARGEST_PART = {
  question: "The question itself is",
  instructions: "The agent's instructions and tools are",
  schema: "What the agent is told of the schema is",
  conversation: "The earlier questions are",
  notes: "The notes about the database are",
  attachments: "The text attached to the question is",
  steps: "What this question has read is",
} as const satisfies Record<RequestPart, string>;

/** What a person can do about a part that is theirs. */
const OVERFLOW_REPAIR_OF: Readonly<Partial<Record<RequestPart, string>>> = {
  question: `Ask a shorter question, ${LARGER_WINDOW}`,
  attachments: `Remove the attached text or attach less of it, ${LARGER_WINDOW}`,
};

/**
 * The app's own words for each reason the server may record.
 *
 * A total map rather than a lookup with a fallback: a reason added to
 * `AgentRunFailureReason` and not given a sentence here fails to compile, which is
 * the only way this stays in step with a union that lives on the server. The
 * failure's own message is absent from these sentences: it is written by a model provider
 * or a driver, and the server keeps it in the log for exactly that reason. The one
 * provider text an ending carries, a provider package's own profile refusal sentence, is
 * shown quoted beside the reason's heading instead (`PACKAGE_REFUSAL_HEADINGS`), never here.
 */
const FAILURE_SENTENCES = {
  "model-unavailable": "The model provider is not configured or could not be reached.",
  // Says what to do, because for this one there is something to do and it is not
  // opening the settings: the provider answered, and asked for less traffic.
  "model-rate-limited": "The model provider is limiting this key's requests. Waiting a minute usually clears it.",
  "model-unauthorized": "The model provider rejected the configured credentials.",
  // Where the ending holds the numbers of either, `windowEndingOf` puts them in.
  "context-overflow": `${OVERFLOW_FACT}. ${OVERFLOW_REPAIR}`,
  "context-window-too-small": `The model server gives this model fewer tokens than the agent needs. The agent starts at ${tokenFigure(AGENT_MINIMUM_WINDOW)} and is tested from ${tokenFigure(AGENT_TESTED_WINDOW)}.`,
  "engine-unsupported": "The agent cannot run on this database engine: it offers no read-only execution profile.",
  // Names the credential, because that is the only thing to fix and the engine is
  // not at fault: this refusal reaches SQL engines too (B47).
  // Names the seed entry's field, because that is the only thing to fix: the engine and the credential are not at fault.
  "read-roots-required":
    "This connection declares no read roots, so agent mode cannot read it: an operator adds agentReadRoots to its seed entry. Plan mode still drafts requests for the editor.",
  "agent-credential-unusable":
    "This connection's agent credential cannot be used: check that it has the form its database takes (an agent user and password; an agent token or service-account key alone where the database takes one; an agent user other than the connection's own where it asks for one; none where it takes none), that the password still decrypts under the current secret key, and that no connection string is set beside it.",
  // Names the principal, because the engine is supported and the credential was
  // applied: the profile refused the principal it opened as. Folded into the engine
  // sentence, an operator connected as `sa` was told to change engines. The principal
  // is a database user or a token depending on the engine, so the sentence names both
  // and the repair is a narrower credential: the connection's own, or the agent credential
  // its seed sets, which the run signs in as whenever there is one.
  "agent-principal-refused":
    "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain, so the profile refused it. Connect with a credential that holds only read privileges.",
  // The opposite repair to the sentence above: one more privilege, never a narrower credential.
  "agent-principal-underprivileged":
    "The credential this run would execute as, a database user or a token, lacks a privilege the read-only path needs, so the profile refused it. Grant it that privilege, or connect with a credential that holds it.",
  // Neither user repair helps on a server that holds no user read-only, so this names the
  // server setting, in words true of every engine that can refuse a run for it.
  "server-authorization-off":
    "This database server does not enforce authorization, so no user's read-only boundary holds there and agent mode cannot run. Turn on the server's authorization and connect as a read-only user.",
  // One code for several targets on several engines, so it names each kind of target
  // and claims nothing about the engine itself, which does run agent mode.
  "profile-target-unsupported":
    "Agent mode runs on this engine, but not against this server or target: a compatible server whose read-only enforcement is not measured, or an in-memory database. Plan mode and the operations workflow still work.",
  "connection-unresolvable": "This run's database connection no longer resolves on the server.",
  "connection-changed":
    "This run's database connection was changed while the run was open: its address, its login or its connection string is not the one the run started on, so the run stopped before reading it. Start a new run to read the connection as it is now.",
  "provider-unknown": "No provider for this run's connection type is installed in this LibreDB Studio.",
  internal: "The server could not carry this run. The reason is in the server log.",
} as const satisfies Record<AgentRunFailureReason, string>;

/** The reasons a provider package's own profile refusal is recorded under, one per deny code the SDK lets it raise. */
type PackageRefusalReason =
  | "engine-unsupported"
  | "profile-target-unsupported"
  | "agent-principal-refused"
  | "agent-principal-underprivileged"
  | "server-authorization-off";

/**
 * The heading each of those reasons is shown with where the ending records the package's own sentence.
 *
 * It states what the reason code states and nothing else: no repair and no example, because the package's sentence
 * beside it names the repair for its engine, and a repair of Studio's next to it could only contradict it (measured
 * 2026-12-09: the full sentence named a compatible server or an in-memory database to an operator whose package said
 * the server needed another edition). Total over the reasons, so a reason added there fails to compile until it has one.
 */
const PACKAGE_REFUSAL_HEADINGS = {
  "engine-unsupported":
    "This connection's provider package grants no read-only execution profile here, so agent mode cannot run on it.",
  "profile-target-unsupported":
    "Agent mode runs on this engine, but its provider package does not grant the read-only profile against this server or target.",
  "agent-principal-refused":
    "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain, so the profile refused it.",
  "agent-principal-underprivileged":
    "The credential this run would execute as, a database user or a token, lacks a privilege the read-only path needs, so the profile refused it.",
  "server-authorization-off":
    "This database server does not enforce what a read-only boundary needs, so no user is held read-only there and agent mode cannot run.",
} as const satisfies Record<PackageRefusalReason, string>;

/** Studio's label over the package's quoted sentence, so the reader sees where Studio stopped speaking. */
export const PACKAGE_REFUSAL_LABEL = "The provider package's reason, in its own words:";

const isPackageRefusalReason = (reason: string): reason is PackageRefusalReason =>
  Object.hasOwn(PACKAGE_REFUSAL_HEADINGS, reason);

/**
 * The package's sentence a `run-finished` event carries, or null.
 *
 * A wire value, so narrowed as the fold narrows the rest: a non-empty string, and only beside a reason a package's
 * refusal is recorded under, so a surface that quotes it always has the reason's heading to show beside it.
 */
function packageSentenceOf(event: Extract<AgentRunEvent, { kind: "run-finished" }>): string | null {
  const sentence: unknown = event.packageSentence;
  if (typeof sentence !== "string" || sentence === "") return null;
  return event.reason !== undefined && isPackageRefusalReason(event.reason) ? sentence : null;
}

const isTokenCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/**
 * The sentence of an ending the model's window caused, with its numbers, or null where the ending does not hold them.
 *
 * A pair of numbers or none: "40,012 of" an unknown window says nothing to a reader. Wire values, narrowed like the
 * package's sentence above. `driverWindow` is the window the drive recorded before it, read for one fact: whether
 * `LLM_CONTEXT_WINDOW` is what made it small.
 */
function windowEndingOf(
  event: Extract<AgentRunEvent, { kind: "run-finished" }>,
  driverWindow: ModelWindow | undefined,
): string | null {
  const limit: unknown = event.modelWindow?.limitTokens;
  if (event.reason === "context-window-too-small") {
    const basis = driverWindow?.basis === "setting" ? "setting" : "served";
    return isTokenCount(limit) ? windowRangeSentence({ total: limit, basis }) : null;
  }
  if (event.reason !== "context-overflow") return null;

  const requested: unknown = event.modelWindow?.requestedTokens;
  if (!isTokenCount(requested)) return null;
  const part: unknown = event.modelWindow?.largest?.part;
  const tokens: unknown = event.modelWindow?.largest?.tokens;
  if (typeof part === "string" && Object.hasOwn(LARGEST_PART, part) && isTokenCount(tokens)) {
    const repair = OVERFLOW_REPAIR_OF[part as RequestPart] ?? OVERFLOW_REPAIR;
    // The window is named only where the server or the setting stated it.
    const window = isTokenCount(limit) ? ` of ${tokenFigure(limit)} tokens` : "";
    return `${OVERFLOW_FACT}${window}, which also holds the reply. ${LARGEST_PART[part as RequestPart]} ${tokenFigure(tokens)} tokens. ${repair}`;
  }
  if (!isTokenCount(limit)) return null;
  return `${OVERFLOW_FACT} (${tokenFigure(requested)} of ${tokenFigure(limit)} tokens). ${OVERFLOW_REPAIR}`;
}

/** What the last request took of the model's window, or null where the ending does not hold it. */
function contextUseOf(event: Extract<AgentRunEvent, { kind: "run-finished" }>): string | null {
  const used: unknown = event.contextUse?.usedTokens;
  const window: unknown = event.contextUse?.windowTokens;
  if (!isTokenCount(used)) return null;
  const share = `${tokenFigure(used)}${isTokenCount(window) ? ` of ${tokenFigure(window)}` : ""} tokens`;
  return event.contextUse?.measured === true ? `Used ${share}.` : `Used about ${share}, by Studio's estimate.`;
}

/**
 * The sentence a failure reason is described with: the reason's heading where the provider package's own sentence is
 * shown beside it, the sentence with the numbers where the model's window ended the run, the full sentence otherwise. The one
 * reader of both maps, so the card, the status line, the strip and the timeline entry cannot drift.
 */
function failureSentence(reason: AgentRunFailureReason, packageSpoke: boolean, windowEnding: string | null): string {
  if (windowEnding !== null) return windowEnding;
  return packageSpoke && isPackageRefusalReason(reason) ? PACKAGE_REFUSAL_HEADINGS[reason] : FAILURE_SENTENCES[reason];
}

/**
 * The honesty a plan comparison owes its reader, written by the app rather than
 * left to the model to remember.
 *
 * Every plan the agent can obtain is an ESTIMATE. The executing form of EXPLAIN is
 * default-denied because it runs the statement, and no tool reaches it — so a
 * comparison that read as a measurement would be describing something this runtime
 * is not permitted to do.
 */
const PLAN_ESTIMATE_CAVEAT =
  "Estimates only: these plans were described, not executed. EXPLAIN ANALYZE is policy-denied because it would run the statement.";

/** Said on every recommendation, because the run does not make the change. */
const NOT_APPLIED_CAVEAT = "Not applied: nothing here runs this statement.";

/**
 * A recommendation's entry, told apart by its `change`: each card offers the user something different. A card the run's
 * language declares is read first, by `words`, the run's engine's reading words (`readDeclaredCardEvent`): its declared
 * headline, the rationale and its declared caveat as detail, and its declared quoted line, offered to the clipboard and
 * never to an editor, since a declared card states its change as data. A word that is neither a declared card's the
 * card reads nor one of Studio's own cards is a card its provider package no longer declares (or whose words the
 * browser does not hold), said in Studio's sentence naming the word.
 */
function describeRecommendation(
  event: Extract<AgentRunEvent, { kind: "recommendation" }>,
  words: ClientAgentReadingWords | undefined,
): Omit<AgentTimelineItem, "id" | "atMs"> {
  const card = words?.card;
  const declared = readDeclaredCardEvent(card, event);
  if (declared !== null && declared.kind === "declared" && card !== undefined) {
    return {
      tone: "progress",
      headline: fillAgentText(card.headline, {}),
      detail: `${event.rationale} ${fillAgentText(card.caveat, {})}`,
      quoted: fillAgentText(card.quoted, declared.fills),
    };
  }
  if (declared !== null || !isStudioRecommendation(event)) {
    return {
      tone: "progress",
      headline: "Change recommended",
      detail: `A change was recommended under the card ${event.change}, which its provider package no longer declares. The run made no change.`,
    };
  }
  switch (event.change) {
    case "index":
    case "rewrite":
      return {
        tone: "progress",
        headline: event.change === "index" ? "Index recommended" : "Rewrite recommended",
        detail: `${event.rationale} ${NOT_APPLIED_CAVEAT}`,
        quoted: event.statement,
        // The whole affordance: the statement is handed to the editor and to nobody else. Nothing in this runtime
        // executes it.
        applySql: event.statement,
      };
  }
}

/**
 * What an answer's `handover` means, in the app's own words.
 *
 * A total record over the field rather than a sentence written beside it: a widened
 * union stops this file compiling until somebody words the new outcome, which is
 * what stops a sentence outliving its truth.
 *
 * The `auto-executed` wording is the distinction §2.3 says must be stated rather
 * than glossed. The run handed the statement over; whether the editor took it, and
 * what it did with it on the user's own connection, is the editor's (#3881). The
 * ledger has no entry for that, so both hand-over sentences say only what the run
 * did, which stays true when the editor declined and after a reload.
 */
const HANDOVER_SENTENCES: Readonly<Record<Extract<AgentRunEvent, { kind: "answer-composed" }>["handover"], string>> =
  Object.freeze({
    none: "Nothing was sent to the editor; opening the statement is the user's own action.",
    applied: "This run handed the statement to your editor, not to be run there.",
    "auto-executed":
      "This run handed the statement to your editor to run on your connection, under the editor's own limits. What the editor did with it is visible there rather than here.",
  });

/**
 * The refusal marker a plan run's rules give the model, as this layer has to spell it.
 *
 * Deliberately a second spelling of `PLAN_NO_STATEMENT_MARKER`, and not an import.
 * That module reads the shared SQL grammar and the statement guard to do its other
 * job, and this file is browser code whose stated rule is that it takes TYPES from the
 * runtime modules and values from two frozen constant modules only. The duplication is
 * the same trade `plan-statement.ts` itself records for the fence pattern it shares
 * with `rich-text.tsx`, and it is pinned rather than trusted:
 * `tests/unit/components/agent-timeline.test.ts` builds its text out of the exported
 * constant, so a marker changed on the server and not here fails that test.
 *
 * Case-insensitive for the same reason the server's reader is: the rules ask for
 * capitals, and a run that refused correctly in every other respect should not lose
 * its refusal to a lower-case letter.
 */
const PLAN_REFUSAL_MARKER = /^[ \t]*NO STATEMENT:[ \t]*/im;

/**
 * The model's own words with the marker taken off, or `null` when the run did not
 * refuse.
 *
 * Whether this IS a refusal is asked of `isPlanRefusal`, the refusal half of the same
 * fence-aware scan `readPlanStatement` reads, the reader the server records the ledger
 * with, and not of the regex below (#396 review).
 * An earlier version decided it here and argued the two could not disagree because this
 * one is consulted only when the ledger holds no statement. The argument had a hole:
 * a closing ` ```text ` block containing the marker records no statement either, so the
 * regex called it a refusal, the browser showed a successful ending, and the verdict
 * called the same run `no-statement`. One reader cannot disagree with itself.
 *
 * The regex survives for the DISPLAY step only. Once the shared reader has ruled, this
 * strips the token so the user reads the run's own words rather than a protocol marker;
 * everything else — what is missing, the question asked back — is left exactly as it
 * arrived, because that is the whole content of this outcome. In the one case where a
 * fenced marker precedes a real one it strips the wrong occurrence, which is a cosmetic
 * slip in text still shown in full, not a run reported as something it was not.
 */
function readPlanRefusal(prose: string | undefined): string | null {
  if (prose === undefined || !isPlanRefusal(prose)) return null;
  return prose.replace(PLAN_REFUSAL_MARKER, "");
}

/**
 * What the shared statement guard said about a plan run's draft, in the app's words.
 *
 * Neither half claims more than the server established. "No objection" is exactly
 * that — the guard's own contract says a clean reading means only that THAT layer
 * found nothing — and an objection is a MARK rather than a refusal, because the owner
 * ruled that a plan run's statement stays the user's to run.
 *
 * A THIRD sentence since #414, read first and blaming the guard's reach rather than
 * the draft. The guard reads every string as SQL, so a correct document aggregation or
 * key-value reading came back `NON_READ_STATEMENT` on its leading word alone - and the
 * sentence a reader then saw, "did not read this as a bounded read", is an accusation
 * against a statement that was never examined. `guardApplicable` is the server saying
 * which of those two happened, so this says it too. A plain boolean: the caller has
 * already resolved the event's optional field against its documented default.
 *
 * Its unexamined sentence is for a draft nothing read: a draft the engine's own request
 * check read (#3379) is told by `requestCheckSentence` instead and never reaches this.
 */
function guardSentence(
  readOnly: boolean,
  violation: PlanStatementEvent["guardViolation"],
  guardApplicable: boolean,
): string {
  if (!guardApplicable) {
    return "The statement guard reads SQL, and this engine's statements are not SQL, so nothing here examined this draft at all. Nothing about it was established, for or against.";
  }
  return readOnly
    ? "The statement guard read this as a bounded read and had no objection, which is not a promise about what it does."
    : `The statement guard did not read this as a bounded read (${violation}). It is marked, not blocked: running it is your decision.`;
}

/**
 * What could be checked about the names the statement used — and, as carefully, what
 * that check does not amount to.
 *
 * The names themselves are model and engine text, so they are counted rather than
 * spoken here: this is the app's own sentence, and untrusted content belongs in a
 * quoted block. The last clause is the design's item 6 said where the claim is made —
 * an inventory records what EXISTS, not what a role may select from — so no reader
 * takes "everything it names exists" for "this will run".
 *
 * The objects are named in the engine's own word (#414) and not in this product's
 * storage shape: the check reads the same inventory the prompt was written from, and on
 * some engines that inventory's rows are datasources whatever the shape recording them is called.
 *
 * WHAT IT CHECKED NARROWED with the object model (#789), and the sentences below are worded
 * the way they are because of it. The inventory a run reads carries the schema's views,
 * sequences and functions beside its tables, and `validatePlanStatement` answers only for
 * the kinds whose declared role says a statement can name one - so a name reported here may
 * be an object the run WAS shown, under a kind nothing can be selected from. The claim the
 * sentence makes is still exactly true: the statement may not run as written.
 *
 * `not-applicable` is the third branch and, like the guard's, it is about the CHECK
 * and not about the draft (#414). It is deliberately not worded as `no-inventory` is:
 * that one says nothing was read, and on this path an inventory usually was — what is
 * missing is a reader that can find a collection name in an aggregation pipeline. A
 * reader told "no inventory was read" when one was would go looking for a grounding
 * failure that did not happen. A request-checked draft (#3379) words that branch without
 * naming SQL (`requestCheckedIdentifierSentence`), and reads the other two from here.
 */
function identifierSentence(identifiers: PlanStatementEvent["identifiers"], noun: AgentInventoryNoun): string {
  if (identifiers.kind === "not-applicable") {
    return "The name check reads SQL too, so the objects this draft names were not looked for in anything.";
  }
  if (identifiers.kind === "no-inventory") {
    return "No schema inventory was read for this run, so the names it used were not checked at all.";
  }
  const unknown = identifiers.unknownTables.length;
  return unknown === 0
    ? `Every ${noun.singular} it names is in the inventory this run read, which records what exists, not what your role is permitted to read.`
    : `${unknown} name(s) it uses are not in the inventory this run read, so it may not run as written.`;
}

/**
 * What the engine's request check said of a draft the guard cannot read, in the app's words (#3379): which check
 * it was, the editor's reader or agent mode's request rules, and its verdict, claiming no more than that check proves.
 * Not refused is never a promise about what the draft does, and a refusal is a mark, not a block. The refusal's own
 * sentence is the check's text, so it is quoted by the caller and never spliced in here.
 */
function requestCheckSentence(check: PlanDraftRequestCheck): string {
  const refused = check.verdict === "refused";
  if (check.rules === "editor") {
    return refused
      ? "The check this engine's editor runs before it sends a statement refuses this draft, in the sentence quoted below. It is marked, not blocked: nothing was run."
      : "The check this engine's editor runs before it sends a statement read this draft and did not refuse it, which is not a promise about what it does.";
  }
  return refused
    ? "This engine's request rules refuse this draft, in the sentence quoted below. It is marked, not blocked: nothing was run."
    : "This engine's request rules read this draft and did not refuse it, which is not a promise about what it does.";
}

/**
 * What the name check found of a request-checked draft: `identifierSentence`'s finding, except where no reader looked
 * for the names, which is said without naming SQL, since the check that read the draft is the engine's own.
 */
function requestCheckedIdentifierSentence(
  identifiers: PlanStatementEvent["identifiers"],
  noun: AgentInventoryNoun,
): string {
  return identifiers.kind === "not-applicable"
    ? "The objects this draft names were not looked for in the inventory: the request check reads how a request is written, not whether what it names exists."
    : identifierSentence(identifiers, noun);
}

/**
 * The entry of a draft the engine's request check read (#3379). The headline carries a refusal, as it carries the
 * guard's objection, because it is what a reader skims; the refusal's sentence is quoted, verbatim content from the
 * provider package, scrubbed of the connection's secrets before the ledger recorded it. The card is handed the same
 * view fields as any draft, plus the check.
 */
function requestCheckedDraft(
  event: PlanStatementEvent,
  check: PlanDraftRequestCheck,
  noun: AgentInventoryNoun,
): Omit<AgentTimelineItem, "id" | "atMs"> {
  return {
    tone: "progress",
    headline:
      check.verdict === "refused" ? "Statement drafted, refused by the engine's request check" : "Statement drafted",
    detail: `${requestCheckSentence(check)} ${requestCheckedIdentifierSentence(event.identifiers, noun)}`,
    ...(check.verdict === "refused" ? { quoted: check.sentence } : {}),
    planStatement: {
      sql: event.sql,
      readOnly: event.readOnly,
      guardApplicable: event.guardApplicable ?? true,
      ...(event.guardViolation === undefined ? {} : { guardViolation: event.guardViolation }),
      identifiers: event.identifiers,
      ...(event.language === undefined ? {} : { language: event.language }),
      noun,
      requestCheck: check,
    },
  };
}

/**
 * The honesty an operational reading owes its reader, for the same reason the plan
 * caveat exists: the app says it, rather than trusting the model to remember.
 *
 * A curated reading settles as an ordinary `tool-completed`, which renders "Result
 * stored" and nothing about WHAT kind of result it is — so without this the timeline
 * would show a session list exactly as it shows a table read, and a reader would have
 * no way to tell that the rows describe an instant that has already passed. Attached
 * on the operation id, which is the only thing on the event that identifies the
 * reading.
 */
const POINT_IN_TIME_CAVEAT = "A moment, not a history: this reading says what the engine reported as it was taken.";

/** The operation a curated operational reading is stored under. */
const OPERATIONS_OPERATION_ID = "db.operations.read";

/** How an engine reaches the rows, in words. Total, so a new access kind cannot render blank. */
const ACCESS_WORDS: Readonly<Record<AgentPlanAccess, string>> = {
  "full-scan": "a full scan",
  index: "an index",
  mixed: "a mix of index and full scan",
  unknown: "an access path this reading could not interpret",
};

/** One side of a comparison, with the engine's own estimate when it reported one. */
function describeAccess(summary: AgentPlanSummary): string {
  const estimates = [
    summary.estimatedRows === undefined ? null : `${summary.estimatedRows} row(s)`,
    summary.estimatedCost === undefined ? null : `cost ${summary.estimatedCost}`,
  ].filter((part) => part !== null);
  return estimates.length === 0
    ? ACCESS_WORDS[summary.access]
    : `${ACCESS_WORDS[summary.access]} (${estimates.join(", ")})`;
}

/**
 * What a run is FOR, in words rather than in the contract's identifiers. Total over
 * the union, so a workflow type added to the contract cannot reach a user as a raw
 * kebab-case token.
 */
const WORKFLOW_WORDS: Readonly<Record<AgentRunWorkflowType, string>> = {
  investigation: "an investigation",
  "query-optimization": "query optimization",
  "database-assessment": "a database assessment",
  operations: "an operations reading",
  "data-analysis": "a data analysis",
};

/** The step-limit sentence, shared by the timeline entry and the off-timeline wording below. */
const TURN_LIMIT_SENTENCE = "The run reached its step limit before it finished.";

/**
 * How the loop ended, said plainly. Total over the union, so a stop reason added to
 * the durable contract cannot reach a user as an unlabelled ending.
 *
 * `report-composed` has no sentence: the report itself is already in the timeline
 * above, and a line repeating that it exists would be noise.
 *
 * **What an ending MEANS depends on the mode**, which is why this is keyed on it
 * (#350). The wording below was written for agent mode, where a run that stops with
 * no report has fallen short. In planning mode the same exit is the SUCCESSFUL one:
 * planning is toolless by contract, `compose_report` does not exist there, and
 * stopping once the plan is written is exactly how a good planning run ends. A live
 * planning run on 2026-08-12 was recorded `answered` by its own verifier and the
 * rail rendered "Run answered" above "The model stopped without composing a cited
 * report." — a headline and a sentence about the same run that contradicted each
 * other. The earlier docblock here asserted the assumption that broke ("the rest are
 * all cases where the run stopped WITHOUT answering"); it held for one mode and was
 * stated for both.
 *
 * Only `model-stopped` differs. Every other ending is a shortfall in either mode: a
 * planning run that ran out of time or was cancelled produced no plan either.
 */
const AGENT_STOP_SENTENCES = {
  "report-composed": null,
  // The answer itself is what is shown.
  "answered-in-text": null,
  "model-stopped": "The model stopped without composing a cited report.",
  cancelled: "Stopped because it was cancelled.",
  "deadline-exceeded": "The run reached its time limit before it finished.",
  "model-timeout": "The model did not answer in time. Starting the run again is reasonable.",
  "turn-limit": `${TURN_LIMIT_SENTENCE} What it had gathered is above.`,
  // Names the limit that did it, because the reader's next question is why an answer stopped
  // mid-sentence, and says it is the answer's LENGTH rather than the run's clock: a run read as
  // out of time would be restarted for the wrong reason.
  "model-output-limit": "The model's answer was cut at the model server's length limit for one reply.",
} as const satisfies Record<AgentRunStopReason, string | null>;

/**
 * The endings whose timeline sentence points at the entries above it, said without
 * that clause for a surface that sits ABOVE the timeline: the answer card and the
 * rail's status line. Read by `describeRunFailure` before `STOP_SENTENCES`, so the
 * base wording lives once and only the position changes.
 */
const OFF_TIMELINE_STOP_SENTENCES: Readonly<Partial<Record<AgentRunStopReason, string>>> = {
  "turn-limit": TURN_LIMIT_SENTENCE,
};

const STOP_SENTENCES: Readonly<Record<AgentRunMode, Record<AgentRunStopReason, string | null>>> = {
  agent: AGENT_STOP_SENTENCES,
  planning: {
    ...AGENT_STOP_SENTENCES,
    "model-stopped": "The model finished its plan and stopped. Planning mode has no tools, so it composed no report.",
  },
};

/**
 * The one sentence an ending gets, from at most one of its two accounts.
 *
 * `reason` wins: it means the drive died before or outside the loop, which is a more
 * specific thing to have happened than any way the loop can exit. Neither present is
 * the normal case for a ledger written before these fields existed, and it yields no
 * detail rather than an invented one.
 *
 * The verdict's shortfall still wins over the stop reason in BOTH modes, so a
 * planning run that produced no plan is told that rather than told it stopped.
 */
function endingSentence(
  reason: AgentRunFailureReason | undefined,
  packageSpoke: boolean,
  windowEnding: string | null,
  stopReason: AgentRunStopReason | undefined,
  verdict: AgentGoalVerdictRecord | undefined,
  mode: AgentRunMode,
  withdrawn: string | undefined,
  words: ClientAgentReadingWords | undefined,
): { detail?: string } {
  if (reason !== undefined) return { detail: failureSentence(reason, packageSpoke, windowEnding) };
  // No rule judged the run, because its provider package no longer states the one its header names: said in the
  // verdict's place, since a reader would otherwise find no verdict and no reason for its absence.
  if (withdrawn !== undefined) {
    return {
      detail: `This run is judged by the goal rule "${withdrawn}", which its provider package no longer states, so it has no goal verdict.`,
    };
  }
  // What the run was missing, when a verifier said. More specific than the stop
  // reason: "the model stopped" says how the loop ended, and this says what the run
  // did not produce — which is the thing a user can act on.
  const shortfall = verdict?.unmet?.map((code) => shortfallSentence(code, words)).join(" ");
  if (shortfall !== undefined && shortfall.length > 0) return { detail: shortfall };
  if (stopReason === undefined) return {};
  // BOTH indexes are optional, and for the same reason. `parseLedgerLine` checks the
  // entry kind and deliberately nothing else, so a mode and a stop reason alike are
  // whatever a possibly-newer server wrote — the unions describe what this bundle
  // knows, not what the line holds. An unrecognised value in either position yields
  // no sentence, which is a run read without a line under it rather than a rail torn
  // down mid-read.
  const sentence = STOP_SENTENCES[mode]?.[stopReason];
  return sentence === null || sentence === undefined ? {} : { detail: sentence };
}

/**
 * What a run that was asked to stop and ended anyway owes the reader (#356).
 *
 * A run that is asked to stop ends as stopped now, whatever arrives after it (#3890). Until then a report that was
 * being composed ended the run as answered, and such runs stay on their ledgers: the ending says that a stop had been
 * asked for, and does not call an answered run cancelled.
 */
const STOP_ARRIVED_LATE =
  "A stop was requested before this ending: the run took no further database step, and finished what it already had in hand.";

/**
 * The ending's sentence, plus the stop that did not change it.
 *
 * `stopUnhonoured` is false for a run that ended `cancelled`, where the stop IS the
 * ending and `STOP_SENTENCES` already says so — repeating it there would tell a
 * reader twice about one event.
 */
function describeEnding(
  reason: AgentRunFailureReason | undefined,
  stopReason: AgentRunStopReason | undefined,
  verdict: AgentGoalVerdictRecord | undefined,
  mode: AgentRunMode,
  stopUnhonoured: boolean,
  withdrawn: string | undefined,
  words: ClientAgentReadingWords | undefined,
  packageSentence: string | null,
  windowEnding: string | null,
): { detail?: string; quoted?: string } {
  const ending = endingSentence(
    reason,
    packageSentence !== null,
    windowEnding,
    stopReason,
    verdict,
    mode,
    withdrawn,
    words,
  );
  let detail = ending.detail;
  if (stopUnhonoured) detail = detail === undefined ? STOP_ARRIVED_LATE : `${detail} ${STOP_ARRIVED_LATE}`;
  // The package's sentence is quoted under Studio's label, the label last, so the reader sees where Studio stopped
  // speaking. `packageSentenceOf` reads one only beside a reason, so `detail` holds that reason's heading here.
  if (packageSentence !== null) return { detail: `${detail} ${PACKAGE_REFUSAL_LABEL}`, quoted: packageSentence };
  return detail === undefined ? {} : { detail };
}

/** The verdict as the ledger carries it. Optional everywhere, like the fields beside it. */
type AgentGoalVerdictRecord = NonNullable<Extract<AgentRunEvent, { kind: "run-finished" }>["goalVerdict"]>;

/**
 * What a run's own goal says about it, in the app's words.
 *
 * Not the status word: a run can end `succeeded` having answered nothing, and
 * `failed` having answered nothing, and only this tells the two apart from a run
 * that did answer.
 */
const answeredHeadline = (verdict: AgentGoalVerdictRecord): string =>
  verdict.outcome === "answered" ? "Run answered" : "Run did not answer";

/** The shortfalls whose sentence the timeline says itself; a language pack says the rest. */
type CoreShortfall = Exclude<AgentGoalShortfall, AgentPackShortfall>;

/**
 * What each shortfall the core reports means, in the app's own words. Total over the core's shortfalls, and merged
 * below with the sentences the packs declare, so a shortfall added to the contract cannot reach a user as a raw code.
 */
const CORE_SHORTFALL_SENTENCES: Readonly<Record<CoreShortfall, string>> = {
  "no-report": "The run finished without composing a cited report, so nothing it found was written down.",
  "empty-evidence": "Every result the report cited came back empty, so the answer rests on nothing.",
  "no-plan": "The run produced no plan at all.",
  "no-statement":
    "The run described how it would approach the question and never wrote the statement, and it did not say what was missing either.",
  "no-plan-comparison":
    "No before-and-after plan comparison was recorded, and no index was recommended: a query optimization rests on one or the other.",
  "no-plan-evidence":
    "The index was recommended without citing a plan this run read, so nothing the engine said backs it.",
  "no-plan-cited":
    "No index was recommended and the report cites no plan this run read: a query optimization rests on how the engine reaches its documents.",
  // Stays "table" (#414): the profile is `sql.table.profile`, an SQL-only operation
  // offered on engines whose rows really are tables, so the engine's own word and this
  // one are the same word wherever this verdict can be reached.
  "no-table-profile": "No table was profiled, so the state of the data was never established.",
  // "the schema inventory this run read" rather than "this database's list of tables"
  // (#414). This is an OPERATIONS verdict and that workflow reaches key-value engines, where
  // the inventory's rows are key prefixes this server grouped - and a verdict is the last
  // sentence that may put a noun the engine does not use in front of a reader. It
  // takes no noun of its own because it needs none: the inventory can be named without
  // naming what is in it. `no-table-profile` below keeps its word on purpose.
  "no-reading":
    "The report rests only on the schema inventory this run read, and on no reading of what the engine is doing, so nothing it says was measured on this server.",
  "no-answer": "The run never produced an answer to show, so there is nothing to put in front of you.",
  "answer-uncited":
    "The run presented one result as the answer and its report rests on other evidence entirely, so the claims and the picture are not about the same thing.",
  cancelled: "The run was stopped before it could finish.",
};

/** Every shortfall's sentence: the core's and each pack's, where a shortfall said twice fails at load. */
const SHORTFALL_SENTENCES: Readonly<Record<AgentGoalShortfall, string>> = mergeDisjoint(
  [CORE_SHORTFALL_SENTENCES, AGENT_PACK_SHORTFALL_SENTENCES],
  "SHORTFALL_SENTENCES",
);

/**
 * A shortfall's sentence: the core's or a pack's; for a shortfall a provider package's curated reading states, its
 * declared sentence where `words`, the run's engine's reading words, state it; and Studio's own sentence naming its id
 * where they do not (the browser holds no words for the run's engine, or its language no longer states the id).
 * `Object.hasOwn`, because such an id is typed as a key of the record and is absent from it at run time.
 */
function shortfallSentence(code: AgentGoalShortfall, words: ClientAgentReadingWords | undefined): string {
  if (Object.hasOwn(SHORTFALL_SENTENCES, code)) return SHORTFALL_SENTENCES[code];
  if (words !== undefined && Object.hasOwn(words.shortfalls, code)) {
    return fillAgentText(words.shortfalls[code] as NonNullable<ClientAgentReadingWords["shortfalls"][string]>, {});
  }
  return `The run fell short of its provider package's goal rule (${code}).`;
}

/**
 * What the timeline says of a declared event `event`, in `stated`, the words its language states for it: each text
 * filled with the event's stored values by the reading's field names, a field the model left out as the empty string,
 * and `rows` where `rows` is handed.
 */
function declaredEventWords(
  stated: ClientAgentEventWords,
  values: Readonly<Record<string, string>>,
  rows?: number,
): { readonly headline: string; readonly detail: string } {
  const filled: Record<string, string> = Object.fromEntries(
    stated.fields.map((field) => [field, Object.hasOwn(values, field) ? (values[field] as string) : ""]),
  );
  if (rows !== undefined) filled.rows = String(rows);
  return { headline: fillAgentText(stated.headline, filled), detail: fillAgentText(stated.detail, filled) };
}

/**
 * What a refused reading is called in the rail. The reason code is shown as the
 * detail, so the headline says which one happened in the reader's own terms rather
 * than repeating the constant.
 *
 */
const CORE_READING_REFUSAL_HEADLINES: Readonly<
  Record<Exclude<AgentReadingDenyCode, AgentPackReadingDenyCode>, string>
> = {
  KIND_UNSUPPORTED_BY_PROVIDER: "This engine serves no reading of that kind",
  READING_OVER_BUDGET: "The reading was larger than the run may carry",
};

/** Every refusal's headline: the core's and those of the codes a pack raises. */
const READING_REFUSAL_HEADLINES: Readonly<Record<AgentReadingDenyCode, string>> = mergeDisjoint(
  [CORE_READING_REFUSAL_HEADLINES, AGENT_PACK_READING_REFUSAL_HEADLINES],
  "READING_REFUSAL_HEADLINES",
);

/**
 * The sentence for a reason, for a surface that shows it outside the timeline: the reason's
 * heading where the run's ending recorded the provider package's own sentence beside it.
 *
 * Read through `describeRunFailure` below, so the rail's status line, the answer card and
 * the timeline entry cannot drift into two wordings of the same failure.
 */
function describeFailureReason(reason: AgentRunFailureReason, timeline: AgentRunTimeline): string {
  return failureSentence(reason, timeline.packageRefusal !== null, timeline.windowEnding);
}

/**
 * The failures that are a refusal of the CONNECTION as it is configured, before the run read anything: its user, its
 * credential, or the server behind it. Any run on that connection meets the same refusal until it is changed.
 */
const CONNECTION_REFUSALS: ReadonlySet<AgentRunFailureReason> = new Set<AgentRunFailureReason>([
  "agent-credential-unusable",
  "read-roots-required",
  "agent-principal-refused",
  "agent-principal-underprivileged",
  "server-authorization-off",
  "profile-target-unsupported",
]);

/** The sentence a run that failed for its connection was refused with, or null for every other run. */
export function connectionRefusalSentence(timeline: AgentRunTimeline): string | null {
  const reason = timeline.failureReason;
  return reason !== null && CONNECTION_REFUSALS.has(reason) ? describeFailureReason(reason, timeline) : null;
}

/**
 * The sentence a FAILED run is described with outside the timeline, or null when its record
 * names no cause at all (#1461).
 *
 * The failure reason wins, as it does in `endingSentence`. Without one, a run the loop ended as
 * `failed` still says how: `model-timeout` and `deadline-exceeded` are on the record, and the
 * sentence is the one the timeline entry shows for the run's mode, from the same map, so the
 * card, the rail and the timeline cannot disagree. `turn-limit` reads its off-timeline
 * wording, because "is above" is true of the timeline entry and false of the card and the
 * rail, which sit above the timeline. A run that did not fail never gets a stop
 * sentence here, because the surfaces that read this are failure lines.
 */
export function describeRunFailure(timeline: AgentRunTimeline): string | null {
  if (timeline.failureReason !== null) return describeFailureReason(timeline.failureReason, timeline);
  if (timeline.status !== "failed" || timeline.stopReason === null) return null;
  return (
    OFF_TIMELINE_STOP_SENTENCES[timeline.stopReason] ?? STOP_SENTENCES[timeline.mode]?.[timeline.stopReason] ?? null
  );
}

function describeRefusal(
  refusal: AgentToolRefusal,
  words: ClientAgentReadingWords | undefined,
): Omit<AgentTimelineItem, "id" | "atMs" | "tone"> {
  // Narrowed by class, which is what makes the engine's text unreachable on the two
  // variants that have none: `refusal.message` does not compile before this switch.
  switch (refusal.class) {
    case "policy-denied":
      return { headline: "Refused by policy", detail: refusal.reasonCode };
    case "approval-required":
      return { headline: "Approval required", detail: refusal.operationId };
    case "reading-refused":
      return {
        // A code a provider package's curated reading states is typed as a key of the record and is absent from it at
        // run time, so it reads in its declared headline where the run's engine's words state it, and in Studio's own
        // sentence where they do not; its code is the detail as every refusal's is.
        headline: Object.hasOwn(READING_REFUSAL_HEADLINES, refusal.reasonCode)
          ? READING_REFUSAL_HEADLINES[refusal.reasonCode]
          : words !== undefined && Object.hasOwn(words.refusalHeadlines, refusal.reasonCode)
            ? fillAgentText(
                words.refusalHeadlines[refusal.reasonCode] as NonNullable<
                  ClientAgentReadingWords["refusalHeadlines"][string]
                >,
                {},
              )
            : "The engine's provider package refused the reading",
        detail: refusal.reasonCode,
      };
    case "not-sent":
      // The tool's own sentence, which is the server's voice (a reader's or the inventory's refusal, never the
      // engine's), so it is the detail rather than a quote.
      return { headline: "Refused before the database", detail: refusal.detail };
    default:
      // A statement this server refused before sending it carries this server's sentence, so it is the detail rather
      // than a quote attributed to the engine.
      if (refusal.sent === false) return { headline: "Refused before the database", detail: refusal.message };
      return { headline: "The database refused the statement", quoted: refusal.message };
  }
}

/**
 * What a capture covered, in the engine's word. A capture its provider could not list without configuration the
 * connection lacks says so with the provider's reason (U189): "0 tables" there read as a database holding none,
 * although nothing was asked of it. An entry with no inventory on it is counted as it always was.
 */
function capturedCount(event: Extract<AgentRunEvent, { kind: "context-captured" }>, noun: AgentInventoryNoun): string {
  const unlisted = event.snapshot === undefined ? undefined : unlistedInventoryReason(event.snapshot);
  if (unlisted !== undefined) return `no ${noun.plural} listed (${unlisted})`;
  return `${event.tableCount} ${event.tableCount === 1 ? noun.singular : noun.plural}`;
}

/**
 * A capture's or a reuse's entry where its inventory was read in part (#3377): its headline says so, its detail says
 * which parts the run was not given, the named ones then how many more, and each distinct reason is quoted on a line of
 * its own as the inventory carries it. `undefined` where every part was read, so that entry folds as it always did.
 */
function partialInventory(
  gaps: AgentInventoryGaps | undefined,
  headline: string,
  detail: string,
): Omit<AgentTimelineItem, "id" | "atMs"> | undefined {
  if (gaps === undefined || (gaps.named.length === 0 && gaps.notNamed === 0)) return undefined;
  const parts = [...gaps.named.map((gap) => gap.part), ...(gaps.notNamed > 0 ? [`${gaps.notNamed} more`] : [])];
  const which = parts.length === 1 ? `it: ${parts[0]}` : `them: ${parts.slice(0, -1).join("; ")}; and ${parts.at(-1)}`;
  return {
    tone: "progress",
    headline: `${headline} in part`,
    detail: `${detail}. Not given to this run, because the server could not read ${which}.`,
    ...(gaps.named.length === 0 ? {} : { quoted: [...new Set(gaps.named.map((gap) => gap.reason))].join("\n") }),
  };
}

/**
 * How old a reused inventory was, in the coarsest unit that is still true (B56).
 *
 * Coarse on purpose. What a reader has to decide is whether the reading predates a
 * change they made, and "3 hours old" answers that where "11,437,208 ms" does not.
 * Every step rounds DOWN, so the line never claims the reading is older than it is.
 *
 * Under a minute is said in words rather than as "0 minutes old": a capture taken in
 * this same drive is not a stale one, and a zero would read as a measurement that
 * failed.
 */
function ageText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute old";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} old`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} old`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} old`;
}

/**
 * `stopRequested` is the fold's state at THIS entry, not the run's final state, and
 * it can only be true for an entry that follows the request — which is the only
 * ordering that makes the sentence it produces true. `windowEnding` is the fold's too: null
 * at every entry but the ending of a run its model's window ended.
 */
function describeEvent(
  event: AgentRunEvent,
  mode: AgentRunMode,
  stopRequested: boolean,
  noun: AgentInventoryNoun,
  words: ClientAgentReadingWords | undefined,
  windowEnding: string | null,
): Omit<AgentTimelineItem, "id" | "atMs"> {
  switch (event.kind) {
    case "run-started":
      return { tone: "neutral", chrome: true, headline: `Run started in ${event.mode} mode` };
    case "driver-resolved":
      /*
        The model, and ONLY the model.

        Worth showing: which model produced a run was not visible anywhere in this interface, and
        for somebody running several local models that is the first thing they want to know about
        a run they are reading back.

        Not shown: the tuning provenance this event also carries. A mounted document's path and
        digest are operator diagnostics — they answer "which settings drove this" for whoever
        deploys the server, not for whoever asked the question — and a filesystem path in a user's
        timeline is server topology leaking into a place it has no business being. It stays on the
        ledger, where `GET /api/agent/config`'s audience reads it.

        A resume writes a second one of these, so a run whose model changed mid-flight shows both
        lines rather than one. That is the fact, not a duplicate.
      */
      return { tone: "neutral", chrome: true, headline: `Driven by ${event.modelId}` };
    case "context-captured": {
      // Counted in the engine's own word (#414). The rail said "17 tables" over a
      // key-value keyspace while the sidebar beside it said Key Patterns and the model
      // had been told key patterns: the same defect the prompt half of #414 fixed,
      // in the half a user actually reads.
      const detail = `${capturedCount(event, noun)}, fingerprint ${event.fingerprint.slice(0, 8)}`;
      const gaps = event.snapshot === undefined ? undefined : inventoryGaps(event.snapshot);
      return (
        partialInventory(gaps, "Schema captured", detail) ?? {
          tone: "progress",
          chrome: true,
          headline: "Schema captured",
          detail,
        }
      );
    }
    case "context-reused": {
      const detail = `${event.tableCount} ${event.tableCount === 1 ? noun.singular : noun.plural}, fingerprint ${event.fingerprint.slice(0, 8)}, read by an earlier run and ${ageText(event.ageMs)}`;
      const partial = partialInventory(event.unread, "Schema reused", detail);
      if (partial !== undefined) return partial;
      return {
        /*
          The inventory this run did NOT read (B56). `progress` for the same reason a
          capture is: the run is grounded and got there, and the entry exists so a reader
          can see WHERE the ground came from.

          The age is the whole point of the line. `heldSnapshotForConnection` has no
          expiry, so on a long-lived server a plan run can be grounded on a reading taken
          before the user added the collection they are now asking about — and until this
          entry the ledger held nothing at all about such a run's grounding, which reads as
          a run that needed none.
        */
        tone: "progress",
        headline: "Schema reused",
        detail,
      };
    }
    case "context-unavailable":
      /*
        The capture that did not happen (B54). `progress` would claim the run got
        somewhere and a failure tone would claim the run is broken; it is neither — an
        ungrounded run continues, and on several engines that is its ordinary state.

        The row budget is named where there is one, because "refused" and "refused at
        536 rows against a bound of 200" ask the reader for different things. The
        `detail` sentence itself is NOT rendered here: on the composed path it carries
        the engine's own fenced text, which belongs in the ledger a reader can fetch
        rather than in a one-line timeline entry.
      */
      return {
        tone: "neutral",
        chrome: true,
        headline: "Schema not captured",
        detail:
          event.rowBudget === undefined
            ? event.reasonCode
            : `${event.reasonCode}: ${event.rowBudget.projected} rows read against a bound of ${event.rowBudget.allowed}`,
      };
    case "statement-drafted":
      return {
        tone: "neutral",
        headline: "Statement drafted",
        detail: event.rationale,
        quoted: event.sql,
        applySql: event.sql,
      };
    case "tool-invoked":
      return {
        tone: "neutral",
        headline: "Tool invoked",
        detail: event.operationId === undefined ? event.tool : `${event.tool} via ${event.operationId}`,
      };
    case "tool-completed": {
      const stored = `${event.artifact.summary.rowCount} ${event.artifact.summary.rowCount === 1 ? "row" : "rows"}, ${event.artifact.summary.columnNames.length} ${event.artifact.summary.columnNames.length === 1 ? "column" : "columns"}, ${event.artifact.summary.elapsedMs} ms (${event.artifact.correlationId})`;
      return {
        tone: "progress",
        headline: "Result stored",
        detail: event.artifact.operationId === OPERATIONS_OPERATION_ID ? `${stored} ${POINT_IN_TIME_CAVEAT}` : stored,
        artifactId: event.artifact.correlationId,
      };
    }
    case "tool-refused":
      return { tone: "refused", ...describeRefusal(event.refusal, words) };
    case "report-composed":
      return {
        tone: "progress",
        headline: "Report composed",
        detail: `${event.claims.length} ${event.claims.length === 1 ? "claim" : "claims"}, each citing evidence`,
      };
    case "plan-comparison":
      return {
        tone: "progress",
        headline: "Plans compared",
        // The server's own reading of two plans the run asked for, plus the sentence
        // a reader is owed about what those plans are: nothing here was executed, and
        // the executing form of EXPLAIN is default-denied precisely because it would
        // have been. Stated by the app rather than left to the model to remember.
        detail: `${describeAccess(event.before.summary)} to ${describeAccess(event.after.summary)}. ${PLAN_ESTIMATE_CAVEAT}`,
        // The proposed statement, so the user can take it — the model's own SQL,
        // which is why it is quoted rather than narrated.
        quoted: event.after.sql,
        applySql: event.after.sql,
      };
    case "recommendation":
      return describeRecommendation(event, words);
    case "declared-evidence": {
      // What a provider package's curated reading wrote: in the words its language states for the spelling in that
      // role, a reading's evidence with its artifact and a refusal's event without one, read from `words`, the run's
      // engine's reading words; and in Studio's own sentence naming the spelling where they state none for it (the
      // browser holds no words for the run's engine, or its language no longer states the spelling).
      if (event.artifact !== undefined && words !== undefined && Object.hasOwn(words.evidence, event.event)) {
        const stated = words.evidence[event.event] as ClientAgentEventWords;
        return {
          tone: "progress",
          ...declaredEventWords(stated, event.values, event.artifact.summary.rowCount),
          artifactId: event.artifact.correlationId,
        };
      }
      if (event.artifact === undefined && words !== undefined && Object.hasOwn(words.refusalEvents, event.event)) {
        return {
          tone: "neutral",
          ...declaredEventWords(words.refusalEvents[event.event] as ClientAgentEventWords, event.values),
        };
      }
      return event.artifact === undefined
        ? {
            tone: "neutral",
            headline: "The provider package recorded a fact about the engine",
            detail: event.event,
          }
        : {
            tone: "progress",
            headline: "Recorded a reading its provider package declares",
            detail: `${event.event}: ${event.artifact.summary.rowCount} row(s).`,
            artifactId: event.artifact.correlationId,
          };
    }
    case "table-profiled":
      return {
        tone: "progress",
        headline: `Profiled ${event.profile.table}`,
        // Counts and the app's own words for what they mean. No value from the
        // column is here, because none was read — see `table-profile.ts`.
        detail:
          event.profile.findings.length === 0
            ? `${event.profile.rowCount} row(s), ${event.profile.columns.length} column(s) at ${event.profile.depth} depth. Nothing stood out.`
            : `${event.profile.rowCount} row(s) at ${event.profile.depth} depth. ${event.profile.findings
                .map((finding) => `${finding.column}: ${finding.code}, ${finding.detail}`)
                .join(" ")}`,
      };
    case "answer-composed":
      return {
        tone: "progress",
        // The app's own words for the app's own decision. The chart TYPE is one of
        // this repository's own vocabulary, so it may be spoken here; the columns
        // are the engine's text and may not, which is why none of them appear.
        headline: "Answer composed",
        // The gate's warning is the SERVER's own sentence, not model prose and not
        // engine text, so it is spoken in this line rather than quoted. A refusal
        // that says nothing is indistinguishable from the feature being broken.
        detail: `Shown as a ${event.presentation.kind === "chart" ? `${event.presentation.spec.type} chart` : "table"}, from ${event.artifact.summary.rowCount} row(s). ${HANDOVER_SENTENCES[event.handover]}${event.handoverWarning === undefined ? "" : ` ${event.handoverWarning}`}`,
        // The model's own prose about what the chart shows, quoted as model prose. A
        // table answer has no caption, so there is nothing to quote — and it carries
        // no spec either, so showing it opens the surface a table belongs in.
        ...(event.presentation.kind === "chart"
          ? { quoted: event.presentation.spec.caption, chartSpec: event.presentation.spec }
          : {}),
        // The statement the answer rests on, offered to the editor. A user action is
        // still what applies it, and the run itself sent it nowhere.
        applySql: event.sql,
        artifactId: event.artifact.correlationId,
        // This entry IS the answer, said rather than inferred: the rail shows an
        // answer as it arrives and shows no other stored result on its own.
        isAnswer: true,
        // What the run itself did with the statement, for the host to carry out. The
        // gate's outcome is the ledger's, so the rail acts on what was RECORDED
        // rather than deciding again in the browser what may be run.
        ...(event.handover === "none" ? {} : { handover: { kind: event.handover, sql: event.sql } }),
      };
    case "call-held":
      return {
        /*
          Not a failure and not progress: the server turned a call back and said what it
          wanted instead. Rendered because a reader who cannot see it reads the run as
          having reported once, when what happened is that it tried, was asked for
          something, and tried again — and on the runs where the model declines the offer,
          this entry is the only place the offer exists at all.
        */
        // `refused` is the existing tone for "the server did not run this", which is
        // exactly what happened here; a new tone would be a second colour for one fact.
        tone: "refused",
        headline: `Held back ${event.tool}`,
        detail: event.reason,
      };
    case "call-declined":
      return {
        /*
          The tool said no. Same tone as a held call, because the user-visible fact is the
          same — this server did not run it — and a second colour for one fact would make the
          rail harder to read rather than more precise.

          The reason CODE is shown rather than a translation of it. A reader looking at a run
          that produced no answer needs the word the server used, because that word is what a
          search of this repository finds; a friendlier paraphrase would be a third name for
          something that already has two.
        */
        tone: "refused",
        headline: `Declined ${event.tool}`,
        detail: event.reasonCode,
      };
    case "guidance-issued":
      return {
        /*
          Something this server said, on a turn where it refused nothing. Neutral, because
          nothing was turned back — a held call gets the `refused` tone and says so — and named
          rather than quoted: the wording is one baseline in `lib/agent/models/notices.ts`, and a
          rail that printed the whole sentence would be repeating a paragraph the user did not ask
          to read.
        */
        tone: "neutral",
        headline: GUIDANCE_HEADLINE[event.notice],
      };
    case "model-stopped-saying":
      return {
        /*
          What the model said as it stopped without filing anything. Neutral rather than
          refused: nothing was turned back and nothing failed — the run simply ended, and the
          entry exists so a reader can see WHY rather than staring at a run that trails off.

          Carried as `prose`, because these are the model's own words: `detail` is the field
          for this application's sentences, and putting a model's paragraph there once rendered
          an entire markdown answer as one run of literal characters.
        */
        tone: "neutral",
        headline: "Stopped after saying",
        prose: event.text,
      };
    case "closing-statement":
      return {
        // Content the run produced, so it reads like the report entry rather than
        // like an ending — but under its own name, because it cites nothing.
        tone: "progress",
        headline: "Closing statement",
        // The model's own words, and carried as such: this used to be a `detail`,
        // which is the field for the application's sentences, and the surface rendered
        // a plan run's entire markdown answer into one paragraph of literal characters.
        prose: event.text,
      };
    case "plan-statement-drafted": {
      // The one place the optional field's default is decided (#414). A ledger written
      // before the field existed carries no value and every draft in one was SQL the
      // guard did read, so absence means the guard applied — said once here rather than
      // re-derived by the headline, the detail and the card.
      const guardApplicable = event.guardApplicable ?? true;
      if (event.requestCheck !== undefined) return requestCheckedDraft(event, event.requestCheck, noun);
      return {
        tone: "progress",
        // The mark rides in the HEADLINE, not only in the detail: a statement the
        // guard would not pass reaching the editor unnoticed is the one failure this
        // entry exists to prevent.
        //
        // "not CLASSIFIED as a read" and never "not a read", because `readOnly` is
        // `inspectAgentStatement(sql) === null` and four of that guard's six
        // objections say only that it could not read the text — an unclosed span, a
        // run two dialects disagree about, a second statement, no statement at all —
        // while its own header records that it over-refuses legitimate reads on
        // purpose (`#>`/`#>>`, dollar quotes, a bare non-reserved keyword). Announcing
        // a jsonb read as a write would be this surface claiming a precision the
        // server never established, about the one statement a user is most likely to
        // act on. The reason travels in the detail, where a reader can weigh it.
        //
        // The third headline is #414's, and it is here rather than only in the detail
        // because this line is what a reader skims. On an engine the guard cannot read
        // `readOnly` is `false` for a reason that has nothing to do with the draft, so
        // the two-way headline announced every correct document aggregation as one the
        // guard had objected to — the same overstatement the paragraph above refuses,
        // arrived at from the other side.
        headline: !guardApplicable
          ? "Statement drafted, not examined by the statement guard"
          : event.readOnly
            ? "Statement drafted"
            : "Statement drafted, not classified as a read",
        // The app's own words about the app's own checks, and only the app's: the
        // guard's reason is this repository's own closed vocabulary, while the table
        // names are model and engine text and are therefore COUNTED rather than
        // spoken. The statement itself is in the closing prose beside this entry.
        detail: `${guardSentence(event.readOnly, event.guardViolation, guardApplicable)} ${identifierSentence(event.identifiers, noun)}`,
        // The ledger's own record, carried whole so the card can show the statement
        // AND what was found about it in one place (item 7). Still no `applySql`: that
        // field drives the shared hydration control, whose "Open in new tab" says
        // nothing about what it is applying, and a write reaching the editor unmarked
        // is the one failure this entry exists to prevent. The card offers the
        // statement through a control whose accessible name carries the mark.
        planStatement: {
          sql: event.sql,
          readOnly: event.readOnly,
          // Normalised rather than copied through: the card reads a plain boolean.
          guardApplicable,
          ...(event.guardViolation === undefined ? {} : { guardViolation: event.guardViolation }),
          identifiers: event.identifiers,
          // Copied where the server recorded it, and left absent where it did not: the card reads
          // an absent language the way it always has (#1089).
          ...(event.language === undefined ? {} : { language: event.language }),
          // The word this run's own capture used, so the card's marks and this
          // entry's detail cannot describe one inventory in two vocabularies.
          noun,
        },
      };
    }
    case "run-paused":
      return {
        tone: "progress",
        headline: "Paused",
        detail: "The run is paused; resume it to continue from where it stopped.",
      };
    case "run-resumed":
      return {
        tone: "progress",
        headline: "Resumed",
      };
    default:
      return {
        tone: TERMINAL_TONES[event.status],
        // The headline answers the question a user actually has. `succeeded` and
        // `answered` are different facts (B24) and the status word alone has been
        // observed saying the wrong one: a run that stopped without reporting ends
        // `succeeded`, and one that ran out of turns ends `failed`, while both
        // answered nothing. An older ledger carries no verdict and keeps the status
        // it always had.
        headline: event.goalVerdict === undefined ? `Run ${event.status}` : answeredHeadline(event.goalVerdict),
        // Absent unless the ledger recorded one. A sentence supplied by default
        // would be this component inventing a cause for every ending that had none.
        // `reason` wins when both are present: a drive that died outside the loop is
        // a more specific account of the ending than the loop's own exit.
        ...describeEnding(
          event.reason,
          event.stopReason,
          event.goalVerdict,
          mode,
          stopRequested && event.status !== "cancelled",
          event.goalRuleWithdrawn,
          words,
          packageSentenceOf(event),
          windowEnding,
        ),
        // The result an answer in text opens with, shown as it arrives like the answer of every other run.
        ...(event.answerResult === undefined
          ? {}
          : {
              isAnswer: true,
              artifactId: event.answerResult.artifact.correlationId,
              artifactRunId: event.answerResult.artifact.runId,
            }),
      };
  }
}

function describeEntry(
  entry: AgentLedgerEntry,
  mode: AgentRunMode,
  stopRequested: boolean,
  noun: AgentInventoryNoun,
  words: ClientAgentReadingWords | undefined,
  windowEnding: string | null,
): Omit<AgentTimelineItem, "id"> {
  switch (entry.kind) {
    case "run-opened":
      return {
        atMs: entry.atMs,
        tone: "neutral",
        chrome: true,
        // The workflow is named only when the header carries one. A ledger written
        // before the field says exactly what it always said, rather than being
        // narrated as an investigation it never declared itself to be.
        headline:
          entry.workflowType === undefined
            ? `Run opened in ${entry.mode} mode`
            : `Run opened in ${entry.mode} mode for ${WORKFLOW_WORDS[entry.workflowType]}`,
        quoted: entry.objective,
      };
    case "event":
      return { atMs: entry.event.atMs, ...describeEvent(entry.event, mode, stopRequested, noun, words, windowEnding) };
    default:
      return {
        atMs: entry.atMs,
        tone: "neutral",
        headline: "Stop requested",
        // Deliberately not "cancelled": the run holds its budget and whatever it has
        // in flight until its own loop reaches a checkpoint (T7a).
        //
        // What the checkpoint IS, rather than that there is one (#356). "The run
        // ends at its next checkpoint" was read as a promise the run ends, and twice
        // it then composed a report and answered — because the checkpoint sits in
        // the step that reaches a database, and composing a report reaches none.
        detail: "the run takes no further step and ends as stopped; what it had read stays",
      };
  }
}

/**
 * What the ledger holds about one artifact, so a citation can be resolved to the
 * read that produced it — and, when the run drafted one, to its statement.
 */
interface CitedArtifact {
  readonly operationId: string;
  readonly rowCount: number;
  readonly stepId: string;
}

/**
 * What one capture covered, and what its engine calls those rows.
 *
 * The noun is held PER CAPTURE rather than once for the run, because a citation is
 * resolved by fingerprint: it points at one particular reading, and it is that
 * reading's own vocabulary the detail should be written in.
 */
interface CitedCapture {
  readonly tableCount: number;
  readonly noun: AgentInventoryNoun;
}

interface LedgerIndex {
  readonly artifacts: ReadonlyMap<string, CitedArtifact>;
  /** step id → the statement the model drafted for it. */
  readonly statements: ReadonlyMap<string, string>;
  /** snapshot fingerprint → what that capture covered. */
  readonly captures: ReadonlyMap<string, CitedCapture>;
}

/**
 * How much of an identifier a surface too narrow for the whole one shows.
 *
 * Not a new convention: the schema-snapshot label below has been written at this
 * length since it was added, and the answer card prints a capture's fingerprint at it.
 * Named once so the artifact label cut to the same length is visibly the same rule
 * rather than a second guess at what fits.
 */
const SHORT_IDENTIFIER_CHARS = 8;

function citationOf(reference: AgentEvidenceReference, id: string, index: LedgerIndex): AgentEvidenceCitation {
  const locator = reference.locator === undefined ? {} : { locator: reference.locator };

  if (reference.source === "artifact") {
    const artifact = index.artifacts.get(reference.correlationId);
    /*
      One author for the word, so the whole identifier and the chip-length one cannot
      drift into naming different things — the reason `shortLabel` is derived here at
      all rather than by whoever renders the chip.
    */
    const name = (identifier: string): string => `Artifact ${identifier}`;
    const label = name(reference.correlationId);
    const shortLabel = name(reference.correlationId.slice(0, SHORT_IDENTIFIER_CHARS));
    if (artifact === undefined)
      return { id, label, shortLabel, detail: UNRESOLVED_DETAIL, resolved: false, ...locator };
    const sql = index.statements.get(artifact.stepId);
    return {
      id,
      label,
      shortLabel,
      detail: `${artifact.rowCount} ${artifact.rowCount === 1 ? "row" : "rows"} via ${artifact.operationId}`,
      resolved: true,
      artifactId: reference.correlationId,
      ...(sql === undefined ? {} : { quoted: sql }),
      ...locator,
    };
  }

  const capture = index.captures.get(reference.fingerprint);
  // Already written at chip length, so the two labels are the same string: a
  // fingerprint is this product's own value and nothing reads more of it than this.
  const label = `Schema snapshot ${reference.fingerprint.slice(0, SHORT_IDENTIFIER_CHARS)}`;
  if (capture === undefined)
    return { id, label, shortLabel: label, detail: UNRESOLVED_DETAIL, resolved: false, ...locator };
  return {
    id,
    label,
    shortLabel: label,
    detail: `${capture.tableCount} ${capture.tableCount === 1 ? capture.noun.singular : capture.noun.plural}`,
    resolved: true,
    ...locator,
  };
}

/*
 * The server verified every reference against the run's own log before recording
 * the report (`composeReportTool` refuses a claim it cannot verify), so a citation
 * that does not resolve HERE means this timeline is missing the entry — a line the
 * reader skipped, or a stream joined after it. Saying that is honest; rendering the
 * reference as if the rail had checked it would not be.
 */
const UNRESOLVED_DETAIL = "not in the part of this run's timeline the rail has read";

function reportOf(claims: readonly AgentReportClaim[], index: LedgerIndex): AgentRunReport {
  return {
    claims: claims.map((claim, claimIndex) => ({
      id: `claim-${claimIndex}`,
      quoted: claim.claim,
      citations: claim.evidence.map((reference, evidenceIndex) =>
        citationOf(reference, `claim-${claimIndex}-evidence-${evidenceIndex}`, index),
      ),
    })),
  };
}

/** The answer in text a run's ending holds, with every statement the run read, or read the plan of, as its evidence. */
function textAnswerOf(
  ending: Extract<AgentRunEvent, { kind: "run-finished" }> | null,
  reads: readonly Extract<AgentRunEvent, { kind: "tool-completed" }>[],
  statements: ReadonlyMap<string, string>,
  rowLimit: number,
): AgentTextAnswerView | null {
  if (ending?.answerText === undefined) return null;
  return {
    text: ending.answerText,
    facts: (ending.answerFacts ?? []).map(answerFactSentence),
    suggestions: ending.suggestedQueries ?? [],
    reads: reads.flatMap(({ stepId, resultId, artifact }) => {
      const sql = statements.get(stepId);
      if (sql === undefined) return [];
      const rows = artifact.summary.rowCount;
      const answered = PLAN_ESTIMATE_OPERATIONS.has(artifact.operationId)
        ? null
        : { rows, limitReached: rows >= rowLimit };
      return [{ id: stepId, resultId: resultId ?? artifact.correlationId, sql, answered }];
    }),
  };
}

/** What a fact beside an answer in text says. */
function answerFactSentence(fact: AgentAnswerFact): string {
  switch (fact.kind) {
    case "no-query":
      return "No query was run for this answer.";
    case "row-limit":
      return `${fact.rowCount} rows is the most the agent reads at once. There may be more.`;
    case "part-read":
      return `The model read ${fact.shown} of these ${fact.rowCount} rows.`;
    case "unknown-result":
      return "The answer names a result that does not exist.";
    case "reply-cut":
      return "The answer was cut at the model's limit.";
  }
}

/**
 * Folds a ledger into what the rail renders. The status comes from the ledger and
 * nowhere else — the same rule the routes follow, so a run reported here says the
 * same thing as a run reported to the process that resumes it.
 *
 * The budget is counted the same way, and the counting rules are the enforcement
 * layer's rather than this file's inventions:
 *
 *  - A statement is charged once per execution the pipeline ALLOWED and invoked.
 *    `execution.ts` charges `statements: 1` on the success path and on the failure
 *    path alike, so a completed read and an engine error each cost one. Note that
 *    this is wider than "reached the database": `tools.ts` acquires the provider
 *    inside the allowed callback on purpose, so an acquisition failure is accounted
 *    as a spent statement although nothing ran — and it settles no step, so this
 *    fold cannot see it either.
 *  - A policy denial and an approval requirement charge nothing at all:
 *    `execution.ts` returns before `tracker.beginExecution` on any non-allow, and
 *    `AgentRepairLedger` consumes a repair attempt only for a database error.
 *  - A refused operational reading charges a STATEMENT and no repair. It is decided
 *    inside the invoke callback, after the pipeline allowed the call and
 *    `beginExecution` ran, so the tracker has already counted it; and no rewording
 *    could have changed the answer, so the repair ledger does not.
 *  - A schema capture contributes the statements and the span the TRACKER charged it,
 *    read off its own entry (B13). Its reads settle no step and write no
 *    `tool-completed`, so before that measurement was recorded a run whose first two or
 *    three statements were catalog reads folded to zero.
 *  - Database time is the elapsed time each CHARGED statement recorded: a completed
 *    read's own `summary.elapsedMs`, and, for the two refusal classes the tracker
 *    charged, the span it charged them (#512). An entry carrying no
 *    duration — every refusal written before that field existed — contributes nothing
 *    rather than a zero, and is counted into `statementsWithoutDuration` so the rail
 *    can name what the figure is missing instead of presenting an invented one (#477).
 *
 * Every figure this produces is therefore a FLOOR on what the run has spent, and
 * the rail says so rather than presenting it as exact. Two of the three ways B13
 * recorded the ledger as narrower than the tracker remain: an acquisition failure is
 * charged a statement and settles no step, so nothing here can see it; and a completed
 * read reports the engine's own elapsed time while the tracker charges the span around
 * the whole call. The third — the schema capture's charged reads — is folded above from
 * the measurement the capture now records, which leaves a ledger written before that
 * field as the case where a capture still contributes nothing. The list is what is
 * KNOWN, not a proof that nothing else is missing.
 *
 * `words` are the reading words of the run's engine, as its catalog entry carries them (`ClientAgentRail.readings`):
 * the declared evidence events, refusals and shortfalls of a provider package's curated readings are shown in them, and
 * in Studio's own sentence where they state none for a spelling. Absent where the caller holds none: the run's engine is
 * granted no language that states a reading, or the page's catalog no longer serves it.
 */
export function foldLedgerEntries(
  entries: readonly AgentLedgerEntry[],
  words?: ClientAgentReadingWords,
): AgentRunTimeline {
  const items: AgentTimelineItem[] = [];
  let status: AgentRunStatus = "queued";
  let stopRequested = false;
  let failureReason: AgentRunFailureReason | null = null;
  let packageRefusal: string | null = null;
  let windowEnding: string | null = null;
  let contextUse: string | null = null;
  let earlierShortened = false;
  /** The window of the latest drive, as it recorded it. */
  let driverWindow: ModelWindow | undefined;
  let stopReason: AgentRunStopReason | null = null;
  let statements = 0;
  let databaseMs = 0;
  /** Charged statements whose entry records no duration (#512). See the field's doc. */
  let statementsWithoutDuration = 0;
  let repairs = 0;
  let claims: readonly AgentReportClaim[] | null = null;

  /**
   * What a schema capture spent, folded from the entry's own measurement (B13).
   *
   * The capture's catalog reads never wrote a `tool-completed` entry — they reach the
   * execution layer through `captureContextSnapshot` rather than through `runStep` —
   * so a run that had spent two or three statements before its first model turn read
   * "0 statements" here. There is one figure per capture and not one per read, because
   * the tracker charges the run and not the statement, and an itemised list would be
   * this fold inventing reads it never saw.
   *
   * An entry carrying NO charge contributes nothing, which is the same rule the missing
   * durations follow: a ledger written before the field measured no spend, and folding a
   * zero would state that its reading was free (#477).
   *
   * A refused capture is folded too. It was admitted and charged before it was answered,
   * so leaving it out would put the meter below the ceiling being enforced.
   */
  const chargeCapture = (charged: AgentContextCharge | undefined): void => {
    if (charged === undefined) return;
    statements += charged.statements;
    databaseMs += charged.elapsedMs;
  };

  /** The answer in text the run ended with, and the reads behind it, gathered as they settle. */
  let ending: Extract<AgentRunEvent, { kind: "run-finished" }> | null = null;
  const settled: Extract<AgentRunEvent, { kind: "tool-completed" }>[] = [];

  const artifacts = new Map<string, CitedArtifact>();
  const statementsByStep = new Map<string, string>();
  const captures = new Map<string, CitedCapture>();
  /** The run's grounding, for the surfaces that state where an answer came from. */
  let capture: AgentCaptureView | null = null;

  /*
    What this run's engine calls the rows of its inventory (#414), carried through the
    walk so that every sentence written ABOUT that inventory uses the engine's own
    word: the capture line itself, the citations resolved out of it, and the name
    check on a plan run's draft.

    Read off the capture entry and from nowhere else. The alternative was for the rail
    to ask the connection for its labels and pass them in, and it is a worse answer for
    reasons this function's own shape makes plain: it is pure over entries, and it
    renders a run resumed long after it ran. A connection can be retyped, edited or
    deleted between a run and the reading of its history, and `useProviderMetadata`
    answers `null` for the whole of its fetch and for every failure of it — so the
    labels route would have rendered the default word first and swapped it under the
    reader, and would have described an old run in a new connection's vocabulary. What
    the objects were called when they were READ is a fact about the run, and the ledger
    is where this product keeps facts about runs.

    `TABLE_INVENTORY_NOUN` until a capture says otherwise: a ledger written before the
    field, and a run that never captured anything, both read exactly as they always
    did.
  */
  let noun: AgentInventoryNoun = TABLE_INVENTORY_NOUN;

  /*
    The two facts the closing pass below needs, gathered in the same walk rather than
    by scanning the items again: which entries are closing statements, and whether the
    SERVER read a statement out of this run at all. Both of that pass's decisions turn
    on the second one. A run that has a statement is not a run that refused, whatever
    its prose happens to contain — and it is a run whose closing prose HOLDS the
    statement, which is what the card below that entry is already offering.
  */
  const closings: { readonly index: number; readonly mode: AgentRunMode }[] = [];
  let drafted = false;

  /*
    What an ending MEANS depends on this (#350), so it is folded like the status is
    and read from whichever of the two entries carries it — the header a run is
    opened with, or the `run-started` event, since a stream can be joined after the
    header has gone past.

    `agent` is the default rather than an absence, and deliberately so: a fold that
    never saw either has always shown the agent wording, and this must not change
    what such a ledger reads as. The default is only reachable for a ledger whose
    beginning the rail does not hold.

    It is also what the rail describes an OPEN run with, on the strip and on the line
    under the objective — see `AgentRunTimeline.mode` for why a selection cannot answer
    that question.
  */
  let mode: AgentRunMode = "agent";

  /*
    What the run may SPEND depends on this, so the gauges below cannot be built from
    a module-level constant: the server enforces the run's own workflow row, and a
    meter stating another row's numbers would be stating a ceiling nothing enforces.

    It is read from the header alone, unlike `mode`, because the header is the only
    entry that carries it — `run-started` names the mode and not the workflow. A
    ledger whose beginning the rail has not read therefore shows the default, which
    is the same reading `run-store.ts` takes: an investigation is the only thing the
    runtime could do when a header without the field was written.
  */
  let workflowType: AgentRunWorkflowType = DEFAULT_AGENT_WORKFLOW_TYPE;

  /*
    And where it came from, off the same entry and defaulted the same way
    (`DEFAULT_AGENT_WORKFLOW_SOURCE`): a header written before the field, or a ledger
    whose beginning this reader never saw, describes a workflow nobody can show was
    inferred. `"chosen"` is the reading that claims the least — it costs such a run the
    "opened as" sentence and the way out of it, where the opposite default would offer
    a user the way out of a classification that never happened.
  */
  let workflowSource: AgentRunWorkflowSource = DEFAULT_AGENT_WORKFLOW_SOURCE;

  /*
    And how the reading went, off the same entry and defaulted to
    `DEFAULT_AGENT_WORKFLOW_READING`: a header that records no outcome is one nothing
    can be read out of, so it folds to `"unrecorded"` rather than to either of the
    answers a reader would then state as fact. The rail has a sentence for it.
  */
  let workflowReading: AgentRunWorkflowReading = DEFAULT_AGENT_WORKFLOW_READING;

  entries.forEach((entry, index) => {
    if (entry.kind === "cancellation-requested") stopRequested = true;
    if (entry.kind === "run-opened") {
      mode = entry.mode;
      workflowType = entry.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE;
      workflowSource = entry.workflowSource ?? DEFAULT_AGENT_WORKFLOW_SOURCE;
      workflowReading = entry.workflowReading ?? DEFAULT_AGENT_WORKFLOW_READING;
    }
    if (entry.kind === "event") {
      const { event } = entry;
      if (event.kind === "run-started") {
        status = "running";
        mode = event.mode;
      } else if (event.kind === "run-paused") {
        status = "paused";
      } else if (event.kind === "run-resumed") {
        status = "running";
      } else if (event.kind === "driver-resolved") {
        driverWindow = event.window;
      } else if (event.kind === "run-finished") {
        status = event.status;
        failureReason = event.reason ?? null;
        packageRefusal = packageSentenceOf(event);
        windowEnding = windowEndingOf(event, driverWindow);
        contextUse = contextUseOf(event);
        earlierShortened = (event.contextUse?.earlierShortened ?? 0) > 0;
        stopReason = event.stopReason ?? null;
        ending = event;
      } else if (event.kind === "closing-statement") closings.push({ index: items.length, mode });
      else if (event.kind === "plan-statement-drafted") drafted = true;
      else if (event.kind === "context-captured") {
        // Before the entry is described, so the capture line is written in the word it
        // itself recorded rather than in the one the entry before it was written with.
        noun = event.noun ?? TABLE_INVENTORY_NOUN;
        captures.set(event.fingerprint, { tableCount: event.tableCount, noun });
        // Overwritten rather than kept, so a run that captured twice reports the
        // reading that was in hand when it finished. See `AgentCaptureView`.
        capture = { fingerprint: event.fingerprint, tableCount: event.tableCount, noun };
        chargeCapture(event.charged);
      } else if (event.kind === "context-reused") {
        /*
          A reused inventory grounds the run exactly as a captured one does, so the
          provenance surfaces read it the same way (B56): the fingerprint a claim cites
          resolves, and the word the later entries are written in is this reading's own.

          It charges NOTHING, and that is the fact rather than an omission — the reuse is
          why the run performed no catalog read at all.
        */
        noun = event.noun ?? TABLE_INVENTORY_NOUN;
        captures.set(event.fingerprint, { tableCount: event.tableCount, noun });
        capture = { fingerprint: event.fingerprint, tableCount: event.tableCount, noun };
      } else if (event.kind === "context-unavailable") chargeCapture(event.charged);
      else if (event.kind === "statement-drafted") statementsByStep.set(event.stepId, event.sql);
      else if (event.kind === "report-composed") claims = event.claims;
      else if (event.kind === "tool-completed") {
        statements += 1;
        databaseMs += event.artifact.summary.elapsedMs;
        settled.push(event);
        artifacts.set(event.artifact.correlationId, {
          operationId: event.artifact.operationId,
          rowCount: event.artifact.summary.rowCount,
          stepId: event.stepId,
        });
      } else if (event.kind === "tool-refused" && event.refusal.class === "database-error") {
        statements += 1;
        repairs += 1;
        // The span the tracker charged this failed execution (#512), which it charges
        // exactly as it charges a completed one's. An entry from before the refusal
        // carried it adds nothing and is counted as unmeasured instead: a zero here
        // would claim the statement cost the database no time.
        if (event.refusal.elapsedMs === undefined) statementsWithoutDuration += 1;
        else databaseMs += event.refusal.elapsedMs;
      } else if (event.kind === "tool-refused" && event.refusal.class === "reading-refused") {
        // Counted as a statement and NOT as a repair, which is what actually happened:
        // the call was admitted and executed against the run's budget, and no repair
        // attempt was spent because no rewording could have changed the answer.
        statements += 1;
        // And charged the same time, read the same way and absent for the same reason.
        if (event.refusal.elapsedMs === undefined) statementsWithoutDuration += 1;
        else databaseMs += event.refusal.elapsedMs;
      }
    }
    // Indexed, because two entries can legitimately be identical in content and
    // timestamp (a resumed run replaying a step), and React needs distinct keys.
    items.push({ id: `entry-${index}`, ...describeEntry(entry, mode, stopRequested, noun, words, windowEnding) });
  });

  /*
    What a plan run's closing entry IS, decided after the walk rather than during it
    (item 7 of the plan-mode SQL-generator design of 2026-08-15). Two outcomes, and
    the ledger's statement event settles which:

     - it recorded one, so this prose is the text that statement was read out of. The
       entry is flagged, and the surface stops offering the blocks inside it through a
       control that cannot say what it is applying — the card below does that with the
       mark on it.
     - it recorded none, so the run may have taken its other legitimate ending and
       said `NO STATEMENT:`.

    Afterwards because both decisions need the whole ledger: the statement event is
    written immediately AFTER the closing statement it was read out of, so neither is
    knowable at the moment that entry is folded. And they need the run's MODE, because
    only a plan run's contract gives either fact any meaning — an agent run's closing
    prose was never asked for the token and never has a card beneath it.

    The ledger decides, and this pass only presents: where the server recorded a
    statement nothing is re-read, so the fence-aware reader on the server and the
    line-wise one here cannot end up describing the same run differently.
  */
  for (const { index, mode: at } of closings) {
    // The mode as it stood at THAT entry, which is the same reading the entry's own
    // wording was folded with, rather than the mode a later line might have set.
    if (at !== "planning") continue;
    const item = items[index];
    if (drafted) {
      // The prose the statement was read OUT of, so the deliverable is in this text
      // as well as on the card below it. The surface is told, because the per-block
      // control inside prose cannot say what it is applying.
      items[index] = { ...item, planStatementRecorded: true };
      continue;
    }
    const refused = readPlanRefusal(item.prose);
    if (refused === null) continue;
    // The headline is the app's own account of the ending, and it is a different
    // ending: "Closing statement" over a run that says it could not answer reads as
    // an answer the reader has to find in the text.
    items[index] = { ...item, headline: "No statement drafted", prose: refused, planRefusal: true };
  }

  const budgets = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
  return {
    textAnswer: textAnswerOf(ending, settled, statementsByStep, budgets.maxResultRows),
    items,
    status,
    stopRequested,
    mode,
    failureReason,
    packageRefusal,
    windowEnding,
    contextUse,
    earlierShortened,
    stopReason,
    workflowType,
    workflowSource,
    workflowReading,
    budget: [
      { id: "statements", label: "Statements", used: statements, limit: budgets.maxStatementsPerRun, unit: "count" },
      { id: "database-time", label: "Database time", used: databaseMs, limit: budgets.maxTotalRunMs, unit: "ms" },
      { id: "repairs", label: "Repair attempts", used: repairs, limit: AGENT_MAX_REPAIR_ATTEMPTS, unit: "count" },
    ],
    statementsWithoutDuration,
    report: claims === null ? null : reportOf(claims, { artifacts, statements: statementsByStep, captures }),
    capture,
  };
}
