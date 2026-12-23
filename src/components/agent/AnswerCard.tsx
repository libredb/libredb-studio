"use client";

import { memo, type ReactNode } from "react";
import { LoaderCircle, PencilLine, RotateCcw, Square, TriangleAlert } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { type BlockNote, renderProse } from "@/components/rich-text";
import type { AgentChartSpec, AgentRunStatus, AgentSuggestedQuery } from "@/lib/agent/types";
import { nameForPrompt } from "@/lib/ai/untrusted-content";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { editorLanguageOfTabType, languageAccent, tabTypeOf } from "@/lib/catalog/editor-facts";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { cn } from "@/lib/utils";
import {
  applyStatementName,
  guardObjectionLine,
  guardReading,
  type GuardReading,
  guardReadingMarked,
  guardSummaryLine,
  HydrationControls,
  InfoNote,
  OPEN_STATUSES,
  QuotedBlock,
} from "./rail-parts";
import {
  type AgentBudgetGauge,
  type AgentCaptureView,
  type AgentPlanStatementView,
  type AgentRunTimeline,
  type AgentTextAnswerView,
  type AgentTimelineItem,
  describeRunFailure,
  PACKAGE_REFUSAL_LABEL,
} from "./timeline";

/**
 * The run's outcome, at the top of the rail (the agent rail UX redesign of 2026-08-21).
 *
 * It is a SECOND rendering of entries the timeline already holds, and that is the whole
 * shape of it: everything on this card is folded out of the run's ledger, so there is no
 * field here a run did not record and no sentence about a run that is not already the
 * app's own words somewhere else. The transcript below still holds the chronology; this
 * says what came of it, without a scroll.
 *
 * Three properties are correctness rather than layout, and each is pinned by a test:
 *
 *  - **`Open in new tab` keeps the accessible name `applyStatementName` builds.** That
 *    name is WCAG 2.5.3 and it carries the guard's marks — the one thing a control which
 *    can put a `DELETE` in the user's editor may not lose by being moved.
 *  - **On an engine whose statements are not SQL there is no read-only chip.** Nothing
 *    examined the draft, so a chip saying it was read would be a claim no code in this
 *    product made. It gets the amber `not checked` chip and the two existing sentences
 *    instead. Where the engine's own request check read it (#3379), the chip says that
 *    check's verdict, `refused by the request check` or the neutral `not refused by the
 *    request check`, and never a read-only one.
 *  - **A statement is tinted by the engine's language**, the Monaco language its tabs render in, read with
 *    its accent from the served engine's entry in the page's catalog. Where no engine is to hand it reads the
 *    language the LEDGER recorded with the draft, and in a ledger written before that, what the guard could
 *    read, never SQL by default: a document engine's aggregation painted as SQL is the same overstatement #414 removed from
 *    the sentences beside it.
 *
 * What it deliberately does NOT do is offer a control for something this build cannot
 * perform. A refusal names no "capture more schema" button and a failure's retry appears
 * only where the host passed one, the rule the rest of this rail follows: nothing here is
 * a disabled button standing in for a capability that does not exist.
 */

export interface AnswerCardProps {
  /** The run, folded from its ledger. Every claim on this card comes from here. */
  readonly timeline: AgentRunTimeline;
  /**
   * The connection's served engine, whose catalog entry gives the statement block's language. `null` or absent is
   * what the rail hands, and the card then reads the language the LEDGER recorded with the draft (#1089). In a ledger
   * written before that, it reads the guard's reach: "sql" where the SQL guard could read the draft and "unknown"
   * where it could not. It never defaults to SQL.
   */
  readonly engine?: ClientEngine | null;
  /** Puts a statement into the host's editor. Absent hosts are offered no control. */
  readonly onApplyStatement?: (sql: string) => void;
  /** Asks the host to show a stored result: this run's, or that of `runId`, the earlier question an answer opens with. */
  readonly onShowArtifact?: (correlationId: string, chartSpec: AgentChartSpec | undefined, runId?: string) => void;
  readonly onStop?: () => void;
  readonly onRetry?: () => void;
}

/** Which of the run's six outcomes this card is rendering. */
type AnswerState = "failed" | "plan" | "text" | "report" | "refused" | "running";

/**
 * The word above the card. "Answer" only where the run produced one: a refusal and a
 * failure are outcomes and not answers, and calling them answers is the kind of small
 * overstatement this rail spends its comments avoiding.
 */
const EYEBROWS: Readonly<Record<AnswerState, string>> = Object.freeze({
  plan: "Answer",
  text: "Answer",
  report: "Answer",
  running: "Working",
  refused: "Outcome",
  failed: "Outcome",
});

/**
 * The pill's tone per status, as a TOTAL map: a status added to `AgentRunStatus` and not
 * given a tone here fails to compile, which is the only thing that keeps this in step
 * with a union that lives on the server.
 */
const STATUS_TONES: Readonly<Record<AgentRunStatus, string>> = Object.freeze({
  queued: "bg-brand-tint/10 text-brand-bright",
  running: "bg-brand-tint/10 text-brand-bright",
  paused: "bg-brand-tint/10 text-brand-bright",
  succeeded: "bg-success-tint/10 text-success-bright",
  failed: "bg-hue-rose-tint/10 text-hue-rose-alt",
  cancelled: "bg-warning-tint/10 text-warning-bright",
});

/**
 * The language a statement block is tinted in, and the one value that is not a language:
 * `"unknown"` is this surface having nothing to go on, which is a different state from
 * every engine's language and must not collapse into the first of them.
 */
type StatementLanguage = EditorLanguage | "unknown";

/**
 * Identity, never status. Each language's accent is the one the served engines' catalog entries state for it
 * (`editor.language.accent`), chosen apart from the rail's status hues: amber on "nobody established this", rose on a
 * failure and emerald on a clean verdict, because a tint a reader could mistake for a verdict is worse than no tint at
 * all. `"unknown"` takes the hairline, which says nothing, because nothing is what is known.
 */
function statementAccent(catalog: ClientCatalog, language: StatementLanguage): string | undefined {
  if (language === "unknown") return "border-hairline-strong";
  // A ledger written by a later release can name a language no served engine states: it is drawn untinted.
  return languageAccent(catalog, language);
}

/**
 * The block's language, from the engine's catalog entry where there is an engine and from the LEDGER
 * where there is none.
 *
 * `tabTypeOf` answers `"sql"` with no engine, which is right for a tab (something has to be typed into) and wrong
 * here: it would paint a document engine's aggregation as SQL on every render of a card handed no engine, which is how the rail
 * renders it. What the ledger recorded instead is the language the server resolved
 * from the run's own capabilities when it recorded the draft (#1089), and, in a ledger
 * written before that, whether the SQL guard could read this draft at all. Both are facts
 * about the run rather than about the connection as it stands now, which is the same
 * reason the inventory noun is read off the capture entry.
 */
function statementLanguage(
  catalog: ClientCatalog,
  engine: ClientEngine | null | undefined,
  draft: AgentPlanStatementView,
): StatementLanguage {
  if (engine !== null && engine !== undefined) return editorLanguageOfTabType(catalog, tabTypeOf(engine));
  if (draft.language !== undefined) return draft.language;
  return draft.guardApplicable ? "sql" : "unknown";
}

/**
 * The chip per reading.
 *
 * There is no `Read-only` chip outside `checked`, and that is the point of the map rather
 * than a detail of it: `objected` is the guard having looked and not been satisfied, and
 * `unexamined` is nothing having looked, so neither may be labelled with the verdict the
 * third one earned.
 */
const GUARD_CHIPS: Readonly<Record<GuardReading, { readonly label: string; readonly className: string }>> =
  Object.freeze({
    checked: { label: "Read-only", className: "text-success-bright" },
    // The timeline's own headline for this state, in its own words.
    objected: { label: "not classified as a read", className: "text-warning-bright" },
    unexamined: { label: "not checked", className: "text-warning-bright" },
    // The engine's own request check (#3379). Neutral, not green: green is the Read-only verdict's, and not refused
    // is not that verdict. A refusal is a mark, not a block, like the guard's objection.
    requestAccepted: { label: "not refused by the request check", className: "text-fg-tertiary" },
    requestRefused: { label: "refused by the request check", className: "text-warning-bright" },
  });

/*
  The sentences below are the ones the transcript's plan card already carries, moved here
  as strings rather than as JSX prose: these are claims a user reads at the moment they
  decide whether to run something, a formatter is free to reflow JSX text around an
  interpolated value, and a claim assembled from reflowed fragments is the kind that ends
  up saying what no branch intended. They are reproduced word for word, and each keeps
  the test id it carried as a paragraph on that card — `agent-plan-statement-guard-unread`,
  `agent-plan-statement-unread`, `agent-plan-statement-unchecked`,
  `agent-plan-statement-unknown` and `agent-plan-statement-caveat`. A draft the engine's own
  request check read (#3379) adds its own, under the same rule:
  `agent-plan-statement-request-editor` or `agent-plan-statement-request-agent`,
  `agent-plan-statement-request-accepted` or `agent-plan-statement-request-refused`, and
  `agent-plan-statement-names-unread`.

  The id travels WITH the claim rather than being replaced by one id on the popover,
  which is the pattern `InfoNote`'s own docblock states and `agent-budget-limits` and its
  two siblings follow. It is not bookkeeping: these ids are how a test pins that the
  right sentence for THIS reading is present, and an assertion against one shared blob
  cannot tell that apart from any sentence that happens to contain the phrase — the
  `no-inventory` and `not-applicable` readings differ by exactly which of two sentences
  they may make.
*/

/** One preserved claim, and the id a test finds it by. */
interface GuardNote {
  readonly testId: string;
  readonly text: string;
}

/** Said where the guard reads SQL and the engine's statements are not. */
const GUARD_UNREAD_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-guard-unread",
  text: "The statement guard reads SQL, and this engine's statements are not SQL, so nothing examined this draft. It is drafted, not run: nothing has happened to your data. But nothing here has established anything about it, for or against.",
});

/** The same fact about the NAME check, which is a second SQL reader. */
const NAMES_UNREAD_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-unread",
  text: "The names in this statement were not checked: the check that would do it reads SQL, and this engine's statements are not SQL.",
});

/** A run that captured nothing to check against, which is not the same state. */
const NO_INVENTORY_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-unchecked",
  text: "No schema inventory was read for this run, so the names in this statement were not checked against anything.",
});

/** Names the inventory does not hold. The names themselves are chips, not part of this sentence. */
const UNKNOWN_NAMES_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-unknown",
  text: "These names are not in the inventory this run read, so the statement may not run as written:",
});

/** Which check read a draft the guard cannot read (#3379): the engine's editor reader. */
const REQUEST_EDITOR_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-request-editor",
  text: "The check is the one this engine's provider package states for its editor. The editor runs it on a statement before it sends anything, and does not send a statement it refuses.",
});

/** Which check read a draft the guard cannot read (#3379): agent mode's request rules, the engine stating no editor reader. */
const REQUEST_AGENT_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-request-agent",
  text: "The check is the request rules this engine's provider package states for agent mode, which read a request before it is sent. The package states no check its editor runs first, so the engine reads this draft itself only when you run it, and it may answer differently.",
});

/** What a request check that did not refuse a draft established, and what it did not. */
const REQUEST_ACCEPTED_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-request-accepted",
  text: "Not refused is all that check established. It does not say what the draft does, that it only reads, or that the engine will answer it.",
});

/** What a request check's refusal of a draft is, and whose sentence is shown under the statement. */
const REQUEST_REFUSED_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-request-refused",
  text: "It is drafted, not run: nothing has happened to your data. The sentence under the statement is the check's own.",
});

/** The names of a request-checked draft whose language reads no names: the check that read it is not a name check. */
const REQUEST_NAMES_UNREAD_NOTE: GuardNote = Object.freeze({
  testId: "agent-plan-statement-names-unread",
  text: "The names in this draft were not looked for in the inventory this run read: the request check reads how a request is written, not whether what it names exists.",
});

/** What a checked statement is still not: permission to run. */
const EXECUTION_CAVEAT: GuardNote = Object.freeze({
  testId: "agent-plan-statement-caveat",
  text: "The run executed nothing. What was checked is what this run read of the schema, which records what exists rather than what your role is permitted to read.",
});

/**
 * The guard's own objection, with the reason it recorded — the shared first sentence,
 * continued with what the objection does and does not establish.
 */
const guardObjectionNote = (violation: string | undefined): string =>
  `${guardObjectionLine(violation)} It is drafted, not run, and nothing has happened to your data, but nothing here establishes that running it would only read.`;

/** The rail's sentence for the ending a plan run reaches when it drafts nothing. */
const REFUSAL_NOTE =
  "This run drafted no statement. What it says is missing, and what it needs from you, are in its own words below.";

/**
 * The floor claim, in the words the meter's caveat paragraph already makes it in
 * (`agent-budget-caveats`). The paragraph itself stays where the ceilings are; what a
 * live figure needs beside it is the half that says the figure is not the spend.
 */
const SPEND_FLOOR_NOTE =
  "What is counted comes from the run's ledger, which records less than the server charges, so a spend shown here is a floor, never a ceiling.";

/** A failure the server carried without classifying. There is a cause; this is not it. */
const UNCLASSIFIED_FAILURE_NOTE =
  "This run ended as failed and its own record names no reason for it. The server log is where the cause is.";

/** What the names the check could not find, or could not read, add to the popover. */
function identifierNote(draft: AgentPlanStatementView): GuardNote | null {
  if (draft.identifiers.kind === "not-applicable") {
    return draft.requestCheck === undefined ? NAMES_UNREAD_NOTE : REQUEST_NAMES_UNREAD_NOTE;
  }
  if (draft.identifiers.kind === "no-inventory") return NO_INVENTORY_NOTE;
  return draft.identifiers.unknownTables.length > 0 ? UNKNOWN_NAMES_NOTE : null;
}

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/**
 * One gauge, read in the unit it is bounded in and named by its own label.
 *
 * The formatter is the rail's, spelled again rather than imported: `AgentRail` imports
 * this file, so nothing here can import that one, and a two-line number formatter is a
 * cheaper duplicate than moving the meter out of the rail that owns it.
 */
const readGauge = (gauge: AgentBudgetGauge): string =>
  gauge.unit === "ms"
    ? `${seconds(gauge.used)} / ${seconds(gauge.limit)} s ${gauge.label.toLowerCase()}`
    : `${gauge.used} / ${gauge.limit} ${gauge.label.toLowerCase()}`;

/**
 * How far through its budget the run is, as the FULLEST of its bounds.
 *
 * Not progress toward an answer: nothing the ledger holds measures that, and a bar
 * claiming to would be this surface inventing a number. What it honestly shows is how
 * much of the allowance is gone, and a run ends when any one bound is reached — so the
 * fullest gauge is the one that says how near the end it is. Clamped, because a bound can
 * be overrun by up to one statement and a bar past its own track reads as a larger
 * allowance than exists.
 */
const budgetFraction = (gauges: readonly AgentBudgetGauge[]): number =>
  Math.min(100, Math.max(0, ...gauges.map((gauge) => (gauge.used / gauge.limit) * 100)));

/** A chip: one fact off the ledger, small enough to scan. */
function Chip({
  testId,
  className,
  resolved,
  children,
}: {
  readonly testId: string;
  readonly className?: string;
  /**
   * Whether what this chip names was found in the run's own ledger, for the chips where
   * that is a question. Carried as data rather than only as a colour, the rule
   * `data-read-only` follows on the transcript's card: a verdict a test can assert beats
   * one a test has to infer from styling. Absent where the chip makes no such claim.
   */
  readonly resolved?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span
      data-testid={testId}
      data-resolved={resolved === undefined ? undefined : String(resolved)}
      className={cn("rounded bg-fill px-1 py-0.5 text-[0.625rem] text-fg-tertiary whitespace-nowrap", className)}
    >
      {children}
    </span>
  );
}

/**
 * The statement, quoted as it arrived and tinted by the language it is in.
 *
 * `data-language` carries the reading as DATA and not only as a class, for the reason
 * `data-read-only` does on the transcript's card: a claim a test can assert beats one a
 * test has to infer from styling.
 */
function StatementBlock({ sql, language }: { readonly sql: string; readonly language: StatementLanguage }) {
  const engineCatalog = useEngineCatalog();
  return (
    <div
      data-testid="agent-answer-statement"
      data-language={language}
      className={cn("border-l-2 pl-1.5", statementAccent(engineCatalog, language))}
    >
      <QuotedBlock text={sql} testId="agent-answer-statement-copy" tone="loud" />
    </div>
  );
}

/** What the guard did, said in one line with the full claim behind the ⓘ. */
function GuardLine({ draft }: { readonly draft: AgentPlanStatementView }) {
  const reading = guardReading(draft);
  const identifier = identifierNote(draft);
  const notes: GuardNote[] = [];
  // The unexamined reading's visible line is the short form of this one, so the full
  // sentence goes in the popover. The objection's visible line IS its full sentence,
  // and repeating it below itself would say the same thing twice.
  if (reading === "unexamined") notes.push(GUARD_UNREAD_NOTE);
  // A draft the engine's request check read (#3379): which check it was, then what its verdict does and does not say.
  if (draft.requestCheck !== undefined) {
    notes.push(draft.requestCheck.rules === "editor" ? REQUEST_EDITOR_NOTE : REQUEST_AGENT_NOTE);
    notes.push(draft.requestCheck.verdict === "refused" ? REQUEST_REFUSED_NOTE : REQUEST_ACCEPTED_NOTE);
  }
  if (identifier !== null) notes.push(identifier);
  notes.push(EXECUTION_CAVEAT);
  const marked = guardReadingMarked(reading);

  return (
    <p className={cn("mt-1 flex items-start gap-1 text-[0.625rem]", marked ? "text-warning-bright" : "text-fg-muted")}>
      {marked && <TriangleAlert strokeWidth={1.5} className="mt-px w-3 h-3 shrink-0" aria-hidden="true" />}
      {/* The testid is on the SENTENCE and not on the paragraph: the popover's own text
          is a node inside it, and a reader asserting this line must not be handed the
          line plus everything folded behind it. */}
      <span data-testid="agent-answer-guard">
        {reading === "objected" ? guardObjectionNote(draft.guardViolation) : guardSummaryLine(draft)}
      </span>
      <InfoNote
        title={
          draft.requestCheck !== undefined
            ? "What read this draft"
            : reading === "unexamined"
              ? "Why nothing examined this draft"
              : "What the statement guard checked"
        }
        testId="agent-answer-guard-note"
      >
        {notes.map((note) => (
          <span key={note.testId} data-testid={note.testId} className="block">
            {note.text}
          </span>
        ))}
      </InfoNote>
    </p>
  );
}

/**
 * The provenance of a plan answer, as chips: every one off the ledger, none invented.
 *
 * The guard's reading and the run's grounding are TWO facts, and keeping them so is the
 * whole point of the shape here (L4, measured against a live document engine on 2026-08-21). The
 * inventory and the fingerprint come from the run's capture — from `AgentRunTimeline`,
 * which every caller of this card already holds — so they are stated on every engine,
 * including the ones where the SQL guard could examine nothing. That is the case they
 * matter most in: where nothing read the draft, the inventory it was drafted against is
 * the only grounding claim left, and it was exactly the one that disappeared.
 */
function PlanChips({
  draft,
  capture,
}: {
  readonly draft: AgentPlanStatementView;
  readonly capture: AgentCaptureView | null;
}) {
  const reading = guardReading(draft);
  const unknown = draft.identifiers.kind === "checked" ? draft.identifiers.unknownTables : [];

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <Chip testId="agent-answer-chip-guard" className={GUARD_CHIPS[reading].className}>
        {GUARD_CHIPS[reading].label}
      </Chip>
      {unknown.length > 0 && (
        /* Model and engine text, listed as the content it is rather than spliced into a
           sentence of ours. The list is named for a reader who cannot see the ⓘ beside
           the guard line, because a bare name says nothing on its own. Each name is
           written as Studio writes an identifier for the prompt (`nameForPrompt`): a
           plain one as it is, any other quoted on one line, so a name holding a line
           break, a quote or a format character shows where it starts and ends. */
        <ul
          data-testid="agent-answer-chip-names"
          aria-label={UNKNOWN_NAMES_NOTE.text}
          className="flex flex-wrap items-center gap-1"
        >
          {unknown.map((name) => (
            <li key={name}>
              <Chip testId="agent-answer-chip-name" className="font-mono text-warning-bright">
                {nameForPrompt(name)}
              </Chip>
            </li>
          ))}
        </ul>
      )}
      {capture !== null && (
        <>
          <Chip testId="agent-answer-chip-inventory">
            {capture.tableCount} {capture.tableCount === 1 ? capture.noun.singular : capture.noun.plural} read
          </Chip>
          {/* Eight characters, the length every other surface prints a fingerprint at. */}
          <Chip testId="agent-answer-chip-fingerprint" className="font-mono">
            {capture.fingerprint.slice(0, 8)}
          </Chip>
        </>
      )}
    </div>
  );
}

/**
 * Which outcome this card renders, in the order the readings EXCLUDE each other — and
 * the ONE place that reading is made.
 *
 * Exported because `AgentRail` needs the same answer: the transcript withholds its copy
 * of a hand-off precisely BECAUSE this card offers it, so a suppression derived from the
 * ledger instead of from this function is a second, independent reading of the same
 * question — and two readings of one question is how the rail came to withhold the only
 * `Open in new tab` a run had while the card was showing something else entirely.
 *
 * The run's PRODUCT decides, and the status does not:
 *
 *  - whatever the ledger holds as the deliverable comes first, before the status,
 *    deliberately. A stream chunk can carry `answer-composed` and `run-finished`
 *    together, and it can also carry an answer while the run is still finishing; an
 *    answer gated on a terminal status would not be rendered in the first case at all,
 *    which is the trap the rail's own artifact delivery already records.
 *  - and `failed` is a status, not the absence of a product. `conclude` in
 *    `src/lib/agent/investigation.ts` records the closing prose and then the drafted
 *    statement BEFORE `service.finish`, and it is called with `"failed"` for a model
 *    timeout, an exhausted deadline and the turn ceiling — so a plan run that fenced a
 *    statement and then ran out of turns ends `failed` HOLDING its deliverable, and
 *    `run-finished`'s own documentation names the combination. Reading the status first
 *    replaced the statement, the marked hand-off, the guard's claims and the chips with
 *    a banner, on the one surface the marking rules exist for. The failure is stated
 *    beside the product instead (`FailureNote`), which loses nothing: the pill already
 *    prints `failed`.
 *
 * `"running"` is what is left when the ledger holds no product yet, and `null` is a run
 * with nothing recorded, or one that ended having produced nothing. Neither gets a card:
 * the transcript says what happened, and a card would have to invent a headline for it.
 */
export function answerCardState(timeline: AgentRunTimeline): AnswerState | null {
  if (timeline.items.length === 0) return null;
  // A paused run is not finished: it holds its resources and will be driven again,
  // so whatever it has composed so far is not yet "the answer".
  if (timeline.status === "paused") return "running";
  if (timeline.items.some((item) => item.planStatement !== undefined)) return "plan";
  if (timeline.textAnswer !== null) return "text";
  if (timeline.report !== null) return "report";
  if (timeline.items.some((item) => item.planRefusal === true)) return "refused";
  if (timeline.status === "failed") return "failed";
  return OPEN_STATUSES.has(timeline.status) ? "running" : null;
}

export const AnswerCard = memo(function AnswerCard({
  timeline,
  engine,
  onApplyStatement,
  onShowArtifact,
  onStop,
  onRetry,
}: AnswerCardProps) {
  const engineCatalog = useEngineCatalog();
  const drafted = timeline.items.find((item) => item.planStatement !== undefined)?.planStatement;
  const refusalProse = timeline.items.find((item) => item.planRefusal === true)?.prose;
  const state = answerCardState(timeline);

  if (state === null) return null;

  return (
    <section data-testid="agent-answer" className="border-b border-hairline p-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[0.625rem] font-medium tracking-wide text-fg-subtle uppercase">{EYEBROWS[state]}</span>
        <span
          data-testid="agent-answer-status"
          className={cn("rounded px-1.5 py-0.5 text-[0.625rem]", STATUS_TONES[timeline.status])}
        >
          {timeline.status}
        </span>
      </div>

      {state === "plan" && drafted !== undefined && (
        <PlanAnswer
          draft={drafted}
          rationale={timeline.items.find((item) => item.planStatementRecorded === true)?.prose}
          language={statementLanguage(engineCatalog, engine, drafted)}
          capture={timeline.capture}
          onApplyStatement={onApplyStatement}
        />
      )}
      {state === "text" && timeline.textAnswer !== null && (
        <TextAnswer
          answer={timeline.textAnswer}
          opened={timeline.items.find((item) => item.isAnswer === true)}
          onApplyStatement={onApplyStatement}
          onShowArtifact={onShowArtifact}
        />
      )}
      {state === "report" && timeline.report !== null && (
        <ReportAnswer
          report={timeline.report}
          answer={timeline.items.find((item) => item.isAnswer === true)}
          onApplyStatement={onApplyStatement}
          onShowArtifact={onShowArtifact}
        />
      )}
      {state === "refused" && refusalProse !== undefined && <RefusedAnswer prose={refusalProse} />}
      {/*
        Keyed on the STATUS and not on the state, which is the whole point of splitting it
        out: a run can end `failed` holding a statement or a report, and the reader needs
        both facts. So the product above says what the run produced and this says how it
        ended, on the same card — where the state IS `failed` it is the only thing there
        is, which is exactly what it used to be.
      */}
      {timeline.status === "failed" && <FailureNote timeline={timeline} onRetry={onRetry} />}
      {state === "running" && <RunningAnswer timeline={timeline} onStop={onStop} />}
    </section>
  );
});

/** How the run ended, for the endings the server calls failures. */
function FailureNote({
  timeline,
  onRetry,
}: {
  readonly timeline: AgentRunTimeline;
  readonly onRetry: (() => void) | undefined;
}) {
  return (
    <div
      data-testid="agent-answer-failed"
      className="mt-1.5 rounded border border-hue-rose-tint/40 bg-hue-rose-tint/5 p-2"
    >
      <p className="flex items-center gap-1 text-xs text-hue-rose-alt">
        <TriangleAlert strokeWidth={1.5} className="w-3 h-3 shrink-0" aria-hidden="true" />
        Run failed
      </p>
      {/* The same reader the timeline entry reads through, so the two cannot disagree. */}
      <p data-testid="agent-answer-failure" className="mt-1 text-[0.625rem] text-fg-tertiary">
        {describeRunFailure(timeline) ?? UNCLASSIFIED_FAILURE_NOTE}
      </p>
      {/*
        A provider package's own sentence for the profile refusal, quoted under Studio's label: the line above is
        then the reason's heading, and the repair is the package's, in its words. Absent on every other ending.
      */}
      {timeline.packageRefusal !== null && (
        <div data-testid="agent-answer-failure-package" className="mt-1">
          <p className="text-[0.625rem] text-fg-tertiary">{PACKAGE_REFUSAL_LABEL}</p>
          <QuotedBlock text={timeline.packageRefusal} testId="agent-answer-failure-package-copy" className="mt-0.5" />
        </div>
      )}
      {onRetry !== undefined && (
        <button
          type="button"
          data-testid="agent-answer-retry"
          onClick={onRetry}
          className="mt-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.625rem] text-brand-bright hover:bg-fill transition-colors"
        >
          <RotateCcw strokeWidth={1.5} className="w-3 h-3" />
          Retry
        </button>
      )}
    </div>
  );
}

/** What a plan run produced, with what the server established about it. */
function PlanAnswer({
  draft,
  rationale,
  language,
  capture,
  onApplyStatement,
}: {
  readonly draft: AgentPlanStatementView;
  readonly rationale: string | undefined;
  readonly language: StatementLanguage;
  readonly capture: AgentCaptureView | null;
  readonly onApplyStatement: ((sql: string) => void) | undefined;
}) {
  return (
    <div
      data-testid="agent-answer-plan"
      /*
        THREE values, not two, the reading #414 settled on the transcript's card: a
        consumer that tests for `"false"` must not be able to reach an objection the
        guard never made, so an unexamined draft is neither `"true"` nor `"false"`.
      */
      data-read-only={!draft.guardApplicable ? "unexamined" : draft.readOnly ? "true" : "false"}
      // What the engine's request check said of a draft the guard cannot read (#3379), absent where none read it.
      data-request-check={draft.requestCheck?.verdict}
      className="mt-1.5"
    >
      <StatementBlock sql={draft.sql} language={language} />
      {onApplyStatement !== undefined && (
        <div className="mt-1 flex items-center gap-1">
          <button
            type="button"
            data-testid="agent-answer-plan-apply"
            /*
              The name the rail already builds, never a label written again here: it
              carries the guard's marks, and the whole risk of moving this control up to
              the card is that the marks stay behind. `applyStatementName` lives in
              `rail-parts.tsx` precisely so both surfaces name the act the same way.
            */
            aria-label={applyStatementName(draft)}
            onClick={() => onApplyStatement(draft.sql)}
            className={cn(
              "flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.625rem] transition-colors hover:bg-fill",
              guardReadingMarked(guardReading(draft))
                ? "bg-warning-tint/15 text-warning-bright"
                : "bg-brand-tint/15 text-brand-bright",
            )}
          >
            <PencilLine strokeWidth={1.5} className="w-3 h-3" />
            Open in new tab
          </button>
        </div>
      )}
      <PlanChips draft={draft} capture={capture} />
      {rationale !== undefined && (
        <details data-testid="agent-answer-why" className="mt-1.5 group">
          <summary className="cursor-pointer text-[0.625rem] text-fg-muted hover:text-fg-secondary">
            Why this statement
          </summary>
          {/*
            The model's prose, in the structure it wrote it in, with the per-block
            editor control withheld AND the statement's own block not printed a second
            time: this is the text the statement was read out of, so the same statement
            is in both places, `renderProse`'s own control cannot say what it is
            applying, and the block itself is a duplicate of what is displayed two lines
            above (L5, measured 2026-08-21 — the card showed the statement, then the same
            statement again in here, each with its own `Copy`).

            `cardedStatement` is the same shape as that withheld control rather than a
            second mechanism: the caller says what the surface beside the prose is
            already showing. Nothing is edited — every other block still renders, the
            words are untouched, and `Copy all` below carries the whole prose, fence
            included, because it takes the string the model wrote and not this rendering
            of it.
          */}
          <div
            data-testid="agent-answer-why-prose"
            className="mt-1 space-y-1 border-l border-hairline-strong pl-2 text-[0.625rem] text-fg-tertiary"
          >
            {renderProse(rationale, { cardedStatement: draft.sql })}
            <CopyButton text={rationale} testId="agent-answer-why-copy" label="Copy all" />
          </div>
        </details>
      )}
      <GuardLine draft={draft} />
      {/*
        The request check's own sentence (#3379): content from the engine's provider package,
        scrubbed of the connection's secrets when it was recorded, shown verbatim and never folded
        away or spliced into a sentence of Studio's.
      */}
      {draft.requestCheck?.verdict === "refused" && (
        <div data-testid="agent-answer-request-refusal" className="mt-1">
          <QuotedBlock text={draft.requestCheck.sentence} testId="agent-answer-request-refusal-copy" />
        </div>
      )}
    </div>
  );
}

/** What Studio says of a query inside an answer. None of them was run. */
const SUGGESTION_NOTES: Readonly<Record<AgentSuggestedQuery["effect"], BlockNote>> = Object.freeze({
  read: { text: "Not run.", warns: false },
  change: { text: "Changes data. Not run.", warns: true },
  unknown: { text: "May change data. Not run.", warns: true },
});

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** "2 reads, 1 plan": a plan is counted apart, because its query was never run. */
function evidenceCount(evidence: AgentTextAnswerView["reads"]): string {
  const plans = evidence.filter(({ answered }) => answered === null).length;
  const reads = evidence.length - plans;
  return [...(reads === 0 ? [] : [counted(reads, "read")]), ...(plans === 0 ? [] : [counted(plans, "plan")])].join(
    ", ",
  );
}

/**
 * What a run answered in text (#3889): the model's words, then Studio's facts about them and the reads behind them.
 *
 * Nothing here says that a number in the text was checked against the rows, because nothing checks it.
 */
function TextAnswer({
  answer,
  opened,
  onApplyStatement,
  onShowArtifact,
}: {
  readonly answer: AgentTextAnswerView;
  readonly opened: AgentTimelineItem | undefined;
  readonly onApplyStatement: ((sql: string) => void) | undefined;
  readonly onShowArtifact: AnswerCardProps["onShowArtifact"];
}) {
  return (
    <div data-testid="agent-answer-text" className="mt-1.5">
      {/* The model's own words, behind the rule every quoted text of the rail stands behind. */}
      <div data-testid="agent-answer-text-prose" className="space-y-1 border-l border-hairline-strong pl-2">
        {renderProse(answer.text, {
          onApplySql: onApplyStatement,
          blockNote: (statement) => {
            const query = answer.suggestions.find(({ sql }) => sql === statement);
            return query === undefined ? undefined : SUGGESTION_NOTES[query.effect];
          },
        })}
        <CopyButton text={answer.text} testId="agent-answer-text-copy" label="Copy all" />
      </div>
      {answer.facts.length > 0 && (
        <ul data-testid="agent-answer-facts" className="mt-1 space-y-0.5 text-[0.625rem] text-fg-muted">
          {answer.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      )}
      <HydrationControls
        sql={undefined}
        artifactId={opened?.artifactId}
        chartSpec={undefined}
        testIdPrefix="agent-answer-"
        onApply={undefined}
        onShow={
          onShowArtifact === undefined
            ? undefined
            : (correlationId, chartSpec) => onShowArtifact(correlationId, chartSpec, opened?.artifactRunId)
        }
      />
      {answer.reads.length > 0 && (
        <details data-testid="agent-answer-evidence" className="mt-1.5">
          <summary className="cursor-pointer text-[0.625rem] text-fg-muted hover:text-fg-secondary">
            Evidence · {evidenceCount(answer.reads)}
          </summary>
          <div className="mt-1 space-y-1.5">
            {answer.reads.map((read) => (
              <div key={read.id} data-testid="agent-answer-read" className="text-[0.625rem] text-fg-tertiary">
                {read.answered === null
                  ? `${read.resultId} · plan only, the query was not run`
                  : `${read.resultId} · ${counted(read.answered.rows, "row")}`}
                {read.answered?.limitReached === true && " · the most the agent reads at once"}
                <QuotedBlock text={read.sql} testId="agent-answer-read-copy" className="mt-0.5" />
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** What an agent run concluded, and the evidence it rests on. */
function ReportAnswer({
  report,
  answer,
  onApplyStatement,
  onShowArtifact,
}: {
  readonly report: NonNullable<AgentRunTimeline["report"]>;
  readonly answer: AgentTimelineItem | undefined;
  readonly onApplyStatement: ((sql: string) => void) | undefined;
  readonly onShowArtifact: ((correlationId: string, chartSpec: AgentChartSpec | undefined) => void) | undefined;
}) {
  const citations = report.claims.flatMap((claim) => claim.citations);

  return (
    <div data-testid="agent-answer-report" className="mt-1.5">
      {report.claims.map((claim) => (
        <div key={claim.id} data-testid="agent-answer-claim" className="mb-1.5">
          {/* The model's own words, quoted — never narrated as the app speaking. */}
          <QuotedBlock text={claim.quoted} testId="agent-answer-claim-copy" tone="loud" />
          <ul
            data-testid="agent-answer-citation-chips"
            aria-label="What this claim cites"
            className="mt-1 flex flex-wrap items-center gap-1"
          >
            {claim.citations.map((citation) => (
              <li key={citation.id}>
                {/*
                  A citation this timeline holds no entry for is marked as unresolved
                  rather than dropped: the server refused a claim it could not verify, so
                  a gap here is a gap in what the rail has READ, and saying so is honest
                  where rendering it as checked would not be.
                */}
                <Chip
                  testId="agent-answer-citation-chip"
                  resolved={citation.resolved}
                  /*
                    Wrapping on BOTH readings now, not only on the long one: every chip
                    here carries a sentence, and a chip that cannot wrap in a 384px panel
                    takes the panel sideways instead — which is the failure the statement
                    blocks in this same card were changed to avoid.
                  */
                  className={cn("font-mono whitespace-normal", citation.resolved ? undefined : "text-warning-bright")}
                >
                  {/*
                    The identifier at chip length, never the whole one: a correlation id
                    is a UUID in a real run, and `Artifact
                    722b2a10-e3f2-4b9c-8177-367359a21500` was measured filling this chip
                    in a 384px panel on 2026-08-21 (L8), leaving no room for what the
                    ledger knows about that read. The whole identifier is `label`, and it
                    is printed in the `Evidence` fold below — which is the surface a
                    reader chasing a correlation id through a server log opens anyway.
                  */}
                  {citation.shortLabel}
                  {citation.locator === undefined ? "" : ` · ${citation.locator}`}
                  {/*
                    The ledger's own detail, on both readings, IN TEXT — and not only in
                    amber (WCAG 1.4.1). Hue alone used to carry the whole distinction
                    between a checked citation and one this timeline holds no entry for:
                    a screen-reader user, and anyone who cannot separate amber from a
                    neutral chip, read the two as the same fact. `detail` says which it
                    is in the app's own words either way — the rows a read returned, or
                    the sentence saying the rail has not read the entry — which is how
                    the surface this replaced said it, visibly, beside the label.

                    Two test ids for one node, by reading, because the id travels with
                    the CLAIM here as it does with the guard's sentences above: one
                    shared id would pass a test on either sentence, and these two states
                    differ by exactly which sentence is right.
                  */}
                  <span
                    data-testid={
                      citation.resolved ? "agent-answer-citation-chip-detail" : "agent-answer-citation-chip-unresolved"
                    }
                    className="font-sans"
                  >
                    {` · ${citation.detail}`}
                  </span>
                </Chip>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {/* Whatever the LEDGER offers on the answer entry, and nothing more. */}
      <HydrationControls
        sql={answer?.applySql}
        artifactId={answer?.artifactId}
        chartSpec={answer?.chartSpec}
        testIdPrefix="agent-answer-"
        /*
          Named by the rail's own name-builder, which is what all three of the hand-offs
          this path used to offer were missing (L6). `null` because there is no draft
          view to read: the run wrote this statement, ran it on the read-only session the
          engine enforced and answered from the rows, so no guard reading about it exists
          to carry — and one invented here would be a claim no code in this product made.
        */
        applyName={applyStatementName(null)}
        onApply={onApplyStatement}
        onShow={onShowArtifact}
      />
      <details data-testid="agent-answer-evidence" className="mt-1.5">
        <summary className="cursor-pointer text-[0.625rem] text-fg-muted hover:text-fg-secondary">
          Evidence · {citations.length} {citations.length === 1 ? "citation" : "citations"}
        </summary>
        <div className="mt-1 space-y-1.5">
          {citations.map((citation) => (
            <div key={citation.id} data-testid="agent-answer-evidence-citation" className="text-[0.625rem]">
              <span className={citation.resolved ? "text-fg-tertiary" : "text-warning-bright"}>{citation.label}</span>
              <span className="ml-1 text-fg-subtle">{citation.detail}</span>
              {citation.quoted !== undefined && (
                <QuotedBlock text={citation.quoted} testId="agent-answer-citation-quoted-copy" className="mt-0.5" />
              )}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

/**
 * The other legitimate ending of a plan run: it says the schema does not answer the
 * question.
 *
 * The card states that it drafted nothing and hands the reader the run's own words. It
 * offers no next step of its own — the mockup's "capture more schema" is not a thing this
 * build can do from here, and a button that does nothing is worse than the sentence that
 * points at what the run actually said.
 */
function RefusedAnswer({ prose }: { readonly prose: string }) {
  return (
    <div data-testid="agent-answer-refused" className="mt-1.5 rounded border border-warning/40 bg-warning-tint/5 p-2">
      <p className="flex items-center gap-1 text-xs text-warning-bright">
        <TriangleAlert strokeWidth={1.5} className="w-3 h-3 shrink-0" aria-hidden="true" />
        No statement drafted
      </p>
      <p data-testid="agent-answer-refusal-note" className="mt-1 text-[0.625rem] text-warning-bright/90">
        {REFUSAL_NOTE}
      </p>
      {/* The marker it was read by is already stripped: it is a protocol token the model
          was told to emit, not something it wrote for a reader. */}
      <div
        data-testid="agent-answer-refusal-prose"
        className="mt-1 space-y-1 border-l border-hairline-strong pl-2 text-[0.625rem] text-fg-tertiary"
      >
        {renderProse(prose)}
        <CopyButton text={prose} testId="agent-answer-refusal-copy" label="Copy all" />
      </div>
    </div>
  );
}

/** Where the run has got to, and what it has spent getting there. */
function RunningAnswer({
  timeline,
  onStop,
}: {
  readonly timeline: AgentRunTimeline;
  readonly onStop: (() => void) | undefined;
}) {
  const items = timeline.items;
  const current = items[items.length - 1];
  /*
    The span the LEDGER covers, not a clock. A ticking elapsed time would run past what
    the run recorded, and a rail that reloads would start it again from zero — so what is
    shown is the distance between the first entry this rail has read and the newest one,
    which is a fact about the run rather than about this page's uptime.
  */
  const span = (current?.atMs ?? 0) - (items[0]?.atMs ?? 0);

  return (
    <div data-testid="agent-answer-running" className="mt-1.5">
      <p data-testid="agent-answer-step" className="flex items-center gap-1.5 text-xs text-fg-secondary">
        <LoaderCircle strokeWidth={1.5} className="w-3 h-3 shrink-0 animate-spin" aria-hidden="true" />
        {current?.headline}
      </p>
      {current?.detail !== undefined && <p className="mt-0.5 pl-4.5 text-[0.625rem] text-fg-muted">{current.detail}</p>}
      <p data-testid="agent-answer-elapsed" className="mt-1 text-[0.625rem] text-fg-subtle">
        {seconds(span)} s since this run&apos;s first recorded entry
      </p>
      <div className="mt-1 h-0.5 rounded-full bg-fill">
        <div
          data-testid="agent-answer-progress"
          className="h-full rounded-full bg-brand/60"
          style={{ width: `${budgetFraction(timeline.budget)}%` }}
        />
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <span
          data-testid="agent-answer-spend"
          className="flex items-start gap-1 font-mono text-[0.625rem] text-fg-tertiary"
        >
          {timeline.budget.map(readGauge).join(" · ")}
          <InfoNote title="Figures are a floor, not the spend" testId="agent-answer-spend-note">
            {SPEND_FLOOR_NOTE}
          </InfoNote>
        </span>
        {onStop !== undefined && (
          <button
            type="button"
            data-testid="agent-answer-stop"
            onClick={onStop}
            className="flex items-center gap-1 rounded bg-warning-tint/15 px-1.5 py-0.5 text-[0.625rem] text-warning-bright hover:bg-warning-tint/25 transition-colors"
          >
            <Square strokeWidth={1.5} className="w-3 h-3" />
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
