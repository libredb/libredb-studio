/**
 * What a run answered in words, and which of its reads that answer rests on (#3888).
 *
 * Two facts about a run, read from its events alone, so that a later question, the conversation on the screen and a
 * history list say the same about it. The events are a run's as `AgentRunService` answers them, with every result named.
 */
import type { AgentArtifactReference, AgentRunEvent } from "./types";

/** A completed read of a run: the statement the model wrote and the result it stored. */
export interface CompletedRead {
  readonly resultId: string;
  /** The statement as the model wrote it, in whatever language the run spoke. */
  readonly statement: string;
  /** The model's reason, or `NO_RATIONALE`. */
  readonly rationale: string;
  readonly artifact: AgentArtifactReference;
}

/** What the ledger holds as the reason of a statement whose model gave none. Studio's word, never the model's. */
export const NO_RATIONALE = "(none given)";

/** How many rows of a result the card under an answer shows: what a person means by "the first two of them". */
export const CARD_ROWS = 5;

/** How many reads stand for an answer that names none. */
const READS_WITHOUT_CITATION = 2;

/** The answer in text, else the claims of the report the run filed, else what the model wrote at the end, else null. */
export function answerTextOf(events: readonly AgentRunEvent[]): string | null {
  const ended = events.findLast((event) => event.kind === "run-finished");
  if (ended?.kind === "run-finished" && ended.answerText !== undefined) return ended.answerText;
  const report = events.findLast((event) => event.kind === "report-composed");
  if (report?.kind === "report-composed") return report.claims.map(({ claim }) => claim).join("\n\n");
  const closing = events.findLast((event) => event.kind === "closing-statement");
  return closing?.kind === "closing-statement" ? closing.text : null;
}

function completedReads(events: readonly AgentRunEvent[]): readonly CompletedRead[] {
  const tools = new Map<string, string>();
  const drafts = new Map<string, { readonly statement: string; readonly rationale: string }>();
  const reads: CompletedRead[] = [];
  for (const event of events) {
    if (event.kind === "tool-invoked") tools.set(event.stepId, event.tool);
    if (event.kind === "statement-drafted") {
      drafts.set(event.stepId, { statement: event.sql, rationale: event.rationale });
    }
    if (event.kind !== "tool-completed" || event.resultId === undefined) continue;
    const draft = drafts.get(event.stepId);
    if (tools.get(event.stepId) !== "run_read_query" || draft === undefined) continue;
    reads.push({ resultId: event.resultId, ...draft, artifact: event.artifact });
  }
  return reads;
}

/** The results the run itself named: in the evidence of its claims, and as the answer it presented. */
function namedResults(events: readonly AgentRunEvent[]): ReadonlySet<string> {
  return new Set(
    events.flatMap((event) => {
      if (event.kind === "answer-composed") return [event.artifact.correlationId];
      if (event.kind !== "report-composed") return [];
      return event.claims.flatMap(({ evidence }) =>
        evidence.flatMap((reference) => (reference.source === "artifact" ? [reference.correlationId] : [])),
      );
    }),
  );
}

/**
 * The completed reads the answer rests on, in their order: those the run named, else its last two. An answer in text
 * opens with one result, which stands beside its last two: the ending does not say whether the model named it.
 */
export function readsOfAnswer(events: readonly AgentRunEvent[]): readonly CompletedRead[] {
  const reads = completedReads(events);
  const named = namedResults(events);
  const cited = reads.filter(({ artifact }) => named.has(artifact.correlationId));
  if (cited.length > 0) return cited;
  const opened = events.flatMap((event) =>
    event.kind === "run-finished" && event.answerResult !== undefined
      ? [event.answerResult.artifact.correlationId]
      : [],
  );
  return reads.filter(
    ({ artifact }, at) => at >= reads.length - READS_WITHOUT_CITATION || opened.includes(artifact.correlationId),
  );
}
