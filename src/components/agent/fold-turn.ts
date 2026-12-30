/**
 * One question of a conversation, folded from the entries its run recorded (#3891).
 *
 * The same function reads a question that is being answered, one that was read again after a reload, and one an earlier
 * release answered: a report's claims are its text, a plan's statement is a query card. It adds nothing that was not
 * recorded, and it builds on `timeline.ts`, which knows how each entry of every release is worded.
 */
import { type AgentAttachment, attachmentPlace } from "@/lib/agent/attachments";
import { readTextSoFar } from "@/lib/agent/answer-markers";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { type AgentInventoryNoun, TABLE_INVENTORY_NOUN } from "@/lib/agent/inventory-noun";
import { type AgentQuestionState, stateOfEnding } from "@/lib/agent/run-state";
import type {
  AgentAnswerFact,
  AgentArtifactReference,
  AgentPermission,
  AgentRunEvent,
  AgentRunNote,
} from "@/lib/agent/types";
import type { ClientAgentContainers, ClientAgentReadingWords } from "@/lib/catalog/client-catalog";
import type { ContainerChoice } from "./chosen-containers";
import { type AgentRunTimeline, foldLedgerEntries } from "./timeline";
import type {
  AgentFailureCause,
  AgentTurn,
  AgentTurnFact,
  AgentTurnFailure,
  AgentTurnModel,
  AgentTurnQuery,
  AgentTurnResult,
  EndedWithoutAnswer,
} from "./turn-types";
import { inTheirPlace, isNote, type TurnEntry } from "./turn-notes";
import { plannedQuery, recommendedQuery, sameQuery, suggestedQuery } from "./turn-queries";
import { isFailedQuery, resultOf, TurnSteps } from "./turn-steps";

type EventOf<K extends AgentRunEvent["kind"]> = Extract<AgentRunEvent, { kind: K }>;
type Ending = EventOf<"run-finished">;

export interface TurnSource {
  readonly runId: string;
  readonly question: string;
  readonly attachments: readonly AgentAttachment[];
  readonly containers?: ContainerChoice;
  readonly permission: AgentPermission | null;
  readonly askedAtMs: number;
  /** The state the server gave the question, which only entries that say more can change. */
  readonly state?: AgentQuestionState;
  readonly stateReason?: string;
  readonly entries: readonly TurnEntry[];
}

/** What reading a turn needs of its engine. */
export interface TurnReading {
  /** The words of the readings the engine's package declares. */
  readonly words?: ClientAgentReadingWords;
  /** The levels a question can be limited by, the outer one first. Left out where it cannot be. */
  readonly levels?: ClientAgentContainers["levels"];
  /** Reads the tables of a query. Left out where nothing reads the engine's language, and then no table is named. */
  readonly tablesOf?: (statement: string) => readonly string[];
}

/** The most rows one reading returns, the same for every kind of question. */
const ROW_LIMIT = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxResultRows;

/** What the walk over the entries gathers. */
interface Gathered {
  readonly steps: TurnSteps;
  readonly queries: AgentTurnQuery[];
  ending: Ending | null;
  answer: EventOf<"answer-composed"> | null;
  report: EventOf<"report-composed"> | null;
  /** The newest closing words, without the marker of a refusal. */
  closing: string | null;
  lastWords: string | null;
  /** Text that nothing has said is no answer, by the model's turn. */
  readonly writing: Map<number, string>;
  modelId: string | null;
  lastNewsAtMs: number;
}

function takeNote(found: Gathered, note: AgentRunNote): void {
  const { steps } = found;
  switch (note.kind) {
    case "schema-looked-up":
      steps.lookedUp(note);
      break;
    case "text-before-call":
      steps.list.push({ kind: "text", text: note.text });
      break;
    case "request-shortened":
      steps.working = { kind: "shortening" };
      break;
    case "column-values-unread":
      steps.list.push({ kind: "column-values-unread" });
      break;
  }
}

const nounOf = ({ capture }: AgentRunTimeline): AgentInventoryNoun => capture?.noun ?? TABLE_INVENTORY_NOUN;

/** Why there is no schema, for the reader of the answer. */
const unreadSchema = (
  { tooLarge }: EventOf<"context-unavailable">,
  { containers }: TurnSource,
  { levels = [] }: TurnReading,
): AgentTurnFact =>
  tooLarge === true
    ? { kind: "schema-too-large", levels, ...(containers ? { onlyIn: containers } : {}) }
    : { kind: "schema-incomplete", part: "the schema" };

function gather(source: TurnSource, timeline: AgentRunTimeline, reading: TurnReading) {
  const { entries, askedAtMs } = source;
  const steps = new TurnSteps(nounOf(timeline), reading.levels ?? []);
  const found: Gathered = {
    steps,
    queries: [],
    ending: null,
    answer: null,
    report: null,
    closing: null,
    lastWords: null,
    writing: new Map(),
    modelId: null,
    lastNewsAtMs: askedAtMs,
  };
  let recorded = 0;
  for (const entry of entries) {
    if (entry.kind === "answer-text") {
      found.writing.set(entry.turn, `${found.writing.get(entry.turn) ?? ""}${entry.text}`);
      steps.working = { kind: "answer" };
      continue;
    }
    if (entry.kind === "answer-text-end") {
      // Where it was said before a tool, the run records it, and the step comes from there also after a reload.
      found.writing.delete(entry.turn);
      steps.working = { kind: "waiting" };
      continue;
    }
    if (isNote(entry)) {
      found.lastNewsAtMs = Math.max(found.lastNewsAtMs, entry.atMs);
      takeNote(found, entry);
      continue;
    }
    const item = timeline.items[recorded++];
    if (entry.kind !== "event") continue;
    const { event } = entry;
    found.lastNewsAtMs = Math.max(found.lastNewsAtMs, event.atMs);
    switch (event.kind) {
      case "driver-resolved":
        found.modelId = event.modelId;
        steps.driver();
        break;
      case "run-resumed":
        steps.working = { kind: "window" };
        break;
      case "context-captured":
        steps.captured(event);
        break;
      case "context-reused":
        steps.schema(event.tableCount, event.unread ?? { named: [], notNamed: 0 }, event);
        break;
      case "context-unavailable":
        steps.schemaUnread(unreadSchema(event, source, reading));
        break;
      case "statement-drafted":
        steps.drafted(event);
        break;
      case "tool-invoked":
        steps.invoked(event);
        break;
      case "tool-completed":
        steps.completed(event);
        break;
      case "tool-refused":
        steps.refused(event, item);
        break;
      case "table-profiled":
        steps.profiled(event);
        break;
      case "declared-evidence":
        steps.declared(event, item, reading.words);
        break;
      case "plan-comparison":
        steps.list.push({ kind: "plans-compared", statement: event.after.sql });
        break;
      case "recommendation": {
        const tried = steps.results.flatMap(({ statement }) => (statement === null ? [] : [statement]));
        const query = recommendedQuery(event, item, tried);
        if (query === null) steps.list.push({ kind: "noted", headline: item.headline, detail: event.rationale });
        else found.queries.push(query);
        break;
      }
      case "plan-statement-drafted":
        found.queries.push(plannedQuery(event, steps.schemaInPart));
        break;
      case "answer-composed":
        found.answer = event;
        break;
      case "report-composed":
        found.report = event;
        break;
      case "closing-statement":
        found.closing = item.prose ?? event.text;
        break;
      case "model-stopped-saying":
        found.lastWords = event.text;
        break;
      case "run-finished":
        found.ending = event;
        break;
      // What Studio and the model said to each other on the way is no part of the answer.
      case "run-started":
      case "run-paused":
      case "call-held":
      case "call-declined":
      case "guidance-issued":
        break;
    }
  }
  return found;
}

function stateOf(source: TurnSource, timeline: AgentRunTimeline, ending: Ending | null): AgentQuestionState {
  if (ending !== null) {
    const verdict = ending.goalVerdict;
    return stateOfEnding(ending.status, verdict === undefined ? null : verdict.outcome === "answered");
  }
  if (timeline.status === "paused" || timeline.stopRequested) return "stopped";
  return source.state ?? "working";
}

function textOf({ ending, report, closing, writing, lastWords }: Gathered): string | null {
  const claims = report?.claims.map(({ claim }) => claim).join("\n\n");
  const written = [...writing.values()].at(-1);
  return ending?.answerText ?? claims ?? closing ?? (written === undefined ? lastWords : readTextSoFar(written));
}

const citedIn = (report: EventOf<"report-composed"> | null): readonly string[] =>
  (report?.claims ?? []).flatMap(({ evidence }) =>
    evidence.flatMap((reference) => (reference.source === "artifact" ? [reference.correlationId] : [])),
  );

/** The result the answer names, else the last read that returned rows, else the last read. The schema is none. */
function openedResult({ ending, answer, report, steps }: Gathered): AgentTurnResult | null {
  const held = (artifact: AgentArtifactReference, statement: string | null, id: string | null): AgentTurnResult =>
    steps.results.find(({ correlationId }) => correlationId === artifact.correlationId) ??
    resultOf(artifact, "query", statement, id);
  if (ending?.answerResult !== undefined) {
    const { artifact, resultId } = ending.answerResult;
    return held(artifact, null, resultId);
  }
  if (answer !== null) {
    const { presentation, artifact, sql } = answer;
    return { ...held(artifact, sql, null), chart: presentation.kind === "chart" ? presentation.spec : null };
  }
  const cited = citedIn(report);
  const named = cited
    .map((id) => steps.results.find(({ correlationId }) => correlationId === id))
    .find((result) => result !== undefined);
  if (named !== undefined) return named;
  const shown = steps.results.filter(({ kind }) => kind !== "schema");
  const queries = shown.filter(({ kind }) => kind === "query");
  return queries.findLast(({ rowCount }) => rowCount > 0) ?? queries.at(-1) ?? shown.at(-1) ?? null;
}

/** What an answer without one query that ran says of it: how many the database refused, else that none was run. */
function noQuery({ steps }: Gathered): AgentTurnFact {
  const count = steps.list.filter(isFailedQuery).length;
  return count > 0 ? { kind: "query-failed", count } : { kind: "no-query" };
}

/** What the server stated beside an answer in text. A fact that is not there is not true. */
const statedFacts = (found: Gathered, facts: readonly AgentAnswerFact[]): readonly AgentTurnFact[] =>
  facts.map((fact) => (fact.kind === "no-query" ? noQuery(found) : fact));

/** The facts beside a result of an earlier question, whose rows must not read as this one's. */
const besideEarlierRows = (facts: readonly AgentTurnFact[]): readonly AgentTurnFact[] => [
  { kind: "earlier-rows", queried: facts.every(({ kind }) => kind !== "no-query") },
  ...facts.filter(({ kind }) => kind !== "no-query"),
];

/** What the entries say of an answer whose ending does not state its facts itself. */
function derivedFacts(found: Gathered, opened: AgentTurnResult | null, answers: boolean): readonly AgentTurnFact[] {
  const { report, ending, steps } = found;
  const facts: AgentTurnFact[] = [];
  const held = new Set(steps.results.map(({ correlationId }) => correlationId));
  if (citedIn(report).some((id) => !held.has(id))) facts.push({ kind: "unknown-result" });
  else if (answers && held.size === 0) facts.push(noQuery(found));
  if (opened?.kind === "query") {
    const { rowCount, correlationId } = opened;
    if (rowCount >= ROW_LIMIT) facts.push({ kind: "row-limit", rowCount });
    const shown = steps.rowsShown.get(correlationId);
    if (shown !== undefined && shown < rowCount) facts.push({ kind: "part-read", shown, rowCount });
  }
  if (ending?.stopReason === "model-output-limit") facts.push({ kind: "reply-cut" });
  return facts;
}

/** The endings of the loop that say themselves why there is no answer. A new one does not compile until it is here. */
const SAYS_WHY: Readonly<Record<EndedWithoutAnswer, true>> = {
  "agent-switched-off": true,
  "own-connections-switched-off": true,
  "deadline-exceeded": true,
  "model-timeout": true,
  "turn-limit": true,
  "model-output-limit": true,
};
const saysWhy = (stopReason: string): stopReason is EndedWithoutAnswer => Object.hasOwn(SAYS_WHY, stopReason);

/** Why a question that ended has no whole answer, or null where it has one or the person stopped it. */
function causeOf(
  state: AgentQuestionState,
  { ending, modelId }: Gathered,
  answered: boolean,
): AgentFailureCause | null {
  const stopReason = ending?.stopReason;
  const why = stopReason !== undefined && saysWhy(stopReason) ? stopReason : null;
  if (state === "failed") {
    const reason = ending?.reason;
    if (reason === "model-unavailable") return modelId === null ? "model-not-set-up" : "model-unreachable";
    return reason ?? why ?? "unexplained";
  }
  if (state !== "not-answered") return null;
  if (answered && (why === null || why === "model-output-limit")) return null;
  return why ?? "no-answer";
}

function failureOf(
  cause: AgentFailureCause,
  { ending }: Gathered,
  { windowEnding, packageRefusal }: AgentRunTimeline,
  stateReason: string | undefined,
): AgentTurnFailure {
  const requested = ending?.modelWindow?.requestedTokens;
  const limit = ending?.modelWindow?.limitTokens;
  // Where the run recorded which part was too large, the sentence with the numbers names it and what to do about it.
  const saysWindow =
    cause === "context-window-too-small" ||
    (cause === "context-overflow" && ending?.modelWindow?.largest !== undefined);
  return {
    cause,
    tokens:
      cause === "context-overflow" && requested !== undefined && limit !== undefined ? { requested, limit } : null,
    sentence: saysWindow ? windowEnding : cause === "unexplained" ? (stateReason ?? null) : null,
    packageSentence: packageRefusal,
    modelError: ending?.modelError ?? null,
  };
}

function modelOf({ modelId, ending }: Gathered): AgentTurnModel | null {
  if (modelId === null) return null;
  return { id: modelId, used: ending?.contextUse ?? null };
}

/** The tables the queries name, in the order they were first named. */
function tablesIn(statements: readonly string[], tablesOf: (statement: string) => readonly string[]): string[] {
  const tables = new Map<string, string>();
  for (const table of statements.flatMap((statement) => tablesOf(statement))) {
    if (!tables.has(table.toLowerCase())) tables.set(table.toLowerCase(), table);
  }
  return [...tables.values()];
}

export function foldTurn(asked: TurnSource, reading: TurnReading = {}): AgentTurn {
  const { words, tablesOf } = reading;
  const source = { ...asked, entries: inTheirPlace(asked.entries) };
  const recorded = source.entries.flatMap((entry) =>
    isNote(entry) || entry.kind === "answer-text" || entry.kind === "answer-text-end" ? [] : [entry],
  );
  const timeline = foldLedgerEntries(recorded, words);
  const found = gather(source, timeline, reading);
  const { steps, ending } = found;
  const state = stateOf(source, timeline, ending);
  const ended = state !== "working";
  if (ended) steps.end();

  const text = textOf(found);
  const queries = [...found.queries];
  for (const suggested of ending?.suggestedQueries ?? []) {
    if (!queries.some(({ statement }) => sameQuery(statement, suggested.sql))) queries.push(suggestedQuery(suggested));
  }
  const cause = causeOf(state, found, text !== null || queries.length > 0 || found.answer !== null);
  const opened = ended ? openedResult(found) : null;
  // A question that was only to suggest a query ran none, and says so on the query's own card.
  const answers =
    text !== null &&
    cause === null &&
    state !== "stopped" &&
    source.permission !== "suggest-only" &&
    timeline.mode === "agent";
  const own =
    ending?.answerText === undefined
      ? derivedFacts(found, opened, answers)
      : statedFacts(found, ending.answerFacts ?? []);
  const facts = opened !== null && opened.runId !== source.runId ? besideEarlierRows(own) : own;
  const ran = steps.results.filter(({ kind }) => kind === "query");

  return {
    runId: source.runId,
    question: source.question,
    attachments: source.attachments.map((attachment) => attachmentPlace(attachment)),
    containers: source.containers ?? null,
    permission: source.permission,
    state,
    text,
    opened,
    queries,
    facts: ended ? [...facts, ...steps.schemaFacts] : [],
    steps: steps.list,
    working: ended ? null : steps.working,
    failure: cause === null ? null : failureOf(cause, found, timeline, source.stateReason),
    queryCount: ran.length,
    tables:
      tablesOf === undefined
        ? null
        : tablesIn(
            ran.flatMap(({ statement }) => (statement === null ? [] : [statement])),
            tablesOf,
          ),
    durationMs: ending === null ? null : Math.max(0, ending.atMs - source.askedAtMs),
    lastNewsAtMs: found.lastNewsAtMs,
    model: modelOf(found),
    earlierShortened: (ending?.contextUse?.earlierShortened ?? 0) > 0,
    noun: nounOf(timeline),
  };
}
