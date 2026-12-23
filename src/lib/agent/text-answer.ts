/**
 * What the server makes of the text a run answered with (#3889): the text without its result markers, the result it
 * opens with, the facts the text cannot show, and the queries it suggests.
 *
 * The model points at a result by writing `[r3]` after a sentence. Everything else here is read from the run's own
 * events, so the model neither lists its evidence nor says how complete it is. A number in the text is not checked
 * against the rows, and nothing here says that it is.
 */
import { isStatementReadOperation } from "@/lib/db/operations/descriptors";
import { PLAN_ESTIMATE_OPERATIONS } from "./agent-manifest";
import { readAnswerText, readLines } from "./answer-markers";
import type { AgentTextAnswer } from "./run-service";
import { isOnlyJson } from "./text-ending";
import type { AgentAnswerFact, AgentAnswerResult, AgentRunEvent, AgentSuggestedQuery } from "./types";

/** Rows of a result the model was shown together: `rows` of them, from row `from` on. */
export interface ShownRows {
  readonly from: number;
  readonly rows: number;
}

/** How many different rows these parts hold. */
function rowsIn(parts: readonly ShownRows[]): number {
  let count = 0;
  let next = 1;
  for (const { from, rows } of parts.toSorted((left, right) => left.from - right.from)) {
    const end = from + rows;
    count += Math.max(0, end - Math.max(from, next));
    next = Math.max(next, end);
  }
  return count;
}

/** The result an answer opens with, with what the ledger says the model was shown of it. */
type NamedResult = AgentAnswerResult & { readonly rowsShown?: number };

type CompletedRead = Extract<AgentRunEvent, { kind: "tool-completed" }>;

/** `event` as a result of the conversation, or null for a step no result name was recorded for. */
const resultOf = ({ resultId, artifact, rowsShown }: CompletedRead): NamedResult | null =>
  resultId === undefined ? null : { resultId, artifact, ...(rowsShown === undefined ? {} : { rowsShown }) };

export interface TextAnswerInput {
  /** The model's last turn, as it wrote it. */
  readonly text: string;
  /** The run's own events. */
  readonly events: readonly AgentRunEvent[];
  /** The most rows one read of this run may answer. */
  readonly rowLimit: number;
  /** Whether the model server ended the reply at its length limit. */
  readonly cut: boolean;
  /** A result of the whole conversation by its name (`AgentRunService.findResult`), null where it holds none. */
  readonly find: (name: string) => Promise<NamedResult | null>;
  /** The further parts of a result the model was shown when it asked for them, by the result's name, the one looked at last at the end. */
  readonly readAgain: ReadonlyMap<string, readonly ShownRows[]>;
  /** Whether a fence with this tag holds a query. */
  readonly isQuery?: (tag: string | undefined) => boolean;
  /** What the engine's own classifier says of a query. */
  readonly classify: (sql: string, tag: string | undefined) => AgentSuggestedQuery["effect"];
}

/** A text that is one pair of brackets on one line with a single value in it. */
const ONE_VALUE_IN_BRACKETS = /^\[[^\],\n]*\]$/;

/**
 * Whether a text without its markers is one the model got wrong: it wrote a value of the result, `[2026-11-01]`, where
 * the result's name belongs, and no word beside it. A list and JSON are left alone, because the person may have asked
 * for them.
 */
const isBrokenMarker = (text: string): boolean => ONE_VALUE_IN_BRACKETS.test(text) && !isOnlyJson(text);

/** The members `run-finished` carries for a run that ends in text. */
export async function composeTextAnswer(input: TextAnswerInput): Promise<AgentTextAnswer> {
  const { events, rowLimit, cut, readAgain, classify, isQuery = () => true } = input;
  const { text: written, named } = readAnswerText(input.text);
  const text = isBrokenMarker(written) ? "" : written;
  const completed = events.filter((event): event is CompletedRead => event.kind === "tool-completed");

  let opened: NamedResult | null = null;
  let unknown = false;
  for (const name of new Set(named)) {
    const own = completed.find((event) => event.resultId === name);
    // oxlint-disable-next-line no-await-in-loop -- the first name the conversation holds opens the answer.
    const result = own === undefined ? await input.find(name) : resultOf(own);
    if (result === null) unknown = true;
    else opened ??= result;
  }
  const reads = completed.filter(({ artifact }) => isStatementReadOperation(artifact.operationId));
  if (opened === null && reads.length === 0) {
    // The rows the model looked at again are those of an earlier question. Those of a plan are none to open.
    for (const name of [...readAgain.keys()].toReversed()) {
      // oxlint-disable-next-line no-await-in-loop -- the last one that has rows opens the answer.
      const looked = await input.find(name);
      if (looked === null || !isStatementReadOperation(looked.artifact.operationId)) continue;
      opened = looked;
      break;
    }
  } else if (opened === null) {
    const last = reads.findLast(({ artifact }) => artifact.summary.rowCount > 0) ?? reads.at(-1);
    opened = last === undefined ? null : resultOf(last);
  }

  const facts: AgentAnswerFact[] = [];
  // A profile or a reading of the server is no statement of the model's, but it was run. Only a plan was not.
  if (completed.every(({ artifact }) => PLAN_ESTIMATE_OPERATIONS.has(artifact.operationId))) {
    facts.push({ kind: "no-query" });
  }
  // The rows of a plan are the lines of the plan, so nothing is said of their number.
  if (opened !== null && isStatementReadOperation(opened.artifact.operationId)) {
    const { artifact, resultId, rowsShown } = opened;
    const { rowCount } = artifact.summary;
    if (rowCount >= rowLimit) facts.push({ kind: "row-limit", rowCount });
    if (rowsShown !== undefined) {
      // A read shown in part shows its first rows and its last one, and the ledger holds only their number, so they are
      // counted as if they all stood at the start. Beside a further part that can be one row too few, or one too many
      // where the model passed over the first row it was not shown. It is right once it read on to the end.
      const shown = rowsIn([{ from: 1, rows: rowsShown }, ...(readAgain.get(resultId) ?? [])]);
      if (shown < rowCount) facts.push({ kind: "part-read", shown, rowCount });
    }
  }
  if (unknown) facts.push({ kind: "unknown-result" });
  if (cut) facts.push({ kind: "reply-cut" });

  const suggestedQueries = readLines(text, (line) => line).fences.flatMap(({ tag, lines, closed }) => {
    const sql = lines.join("\n").trim();
    if (sql === "" || !isQuery(tag)) return [];
    // Where a block never closes, nobody knows where its query ends.
    return [{ sql, effect: closed ? classify(sql, tag) : ("unknown" as const) }];
  });

  return {
    answerText: text,
    ...(opened === null ? {} : { answerResult: { resultId: opened.resultId, artifact: opened.artifact } }),
    ...(facts.length === 0 ? {} : { answerFacts: facts }),
    ...(suggestedQueries.length === 0 ? {} : { suggestedQueries }),
  };
}
