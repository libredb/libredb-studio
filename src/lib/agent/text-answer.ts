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
import type { AgentTextAnswer } from "./run-service";
import type { AgentAnswerFact, AgentAnswerResult, AgentRunEvent, AgentSuggestedQuery } from "./types";

/** A fence line, read as `plan-draft.ts` and `rich-text.tsx` read it: an info string holds no backtick. */
const FENCE_LINE = /^\s*```([^`]*)$/;

/**
 * `[r3]`, or several names in one pair of brackets. In lower case only, as the model is told it, and not before `(`,
 * where it is the text of a link.
 */
const NAMES = String.raw`\[r[1-9]\d*(?:\s*,\s*r[1-9]\d*)*\](?!\()`;

/** Several of them in a row. */
const MARKERS = String.raw`${NAMES}(?:[ \t]*,?[ \t]*${NAMES})*`;

/** The same between stars that open there, which would be left with nothing in them. */
const STARRED = String.raw`(?<![^\s(])(\*{1,3})${MARKERS}\1`;

/**
 * What is taken out of a sentence: the markers with the space before them, and the round brackets or stars that hold
 * nothing else. Straight after a letter or a digit it is a subscript, `arr[r3]`, and stays.
 */
const MARKER = new RegExp(
  String.raw`[ \t]*(?:\((?:${STARRED}|${MARKERS})\)|${STARRED.replace(String.raw`\1`, String.raw`\2`)}|(?<![\p{L}\p{N}_])${MARKERS})`,
  "gu",
);

/** An inline code span, whose text is a query's and not the sentence's. */
const CODE_SPAN = /(`[^`]*`)/;

interface Fence {
  readonly tag: string | undefined;
  readonly lines: string[];
  closed: boolean;
}

/** The text's lines outside every fence through `prose`, and its fences in order. */
function readLines(text: string, prose: (line: string) => string): { readonly text: string; readonly fences: Fence[] } {
  const fences: Fence[] = [];
  let open: Fence | null = null;
  const lines = text.split("\n").map((line) => {
    const marker = FENCE_LINE.exec(line);
    if (open !== null) {
      if (marker === null) open.lines.push(line);
      else {
        open.closed = true;
        open = null;
      }
      return line;
    }
    if (marker === null) return prose(line);
    const tag = marker[1].trim().toLowerCase();
    open = { tag: tag === "" ? undefined : tag, lines: [], closed: false };
    fences.push(open);
    return line;
  });
  return { text: lines.join("\n").trim(), fences };
}

/**
 * The text a person is shown, and the results it names in the order it names them. A marker inside a fenced block or
 * an inline code span is a part of a query and stays.
 */
export function readAnswerText(text: string): { readonly text: string; readonly named: readonly string[] } {
  const named: string[] = [];
  const withoutMarkers = (line: string): string => {
    const read = line
      .split(CODE_SPAN)
      .map((part, index) =>
        index % 2 === 1
          ? part
          : part.replace(MARKER, (taken: string) => {
              named.push(...(taken.match(/r\d+/g) ?? []));
              return "";
            }),
      )
      .join("");
    // A marker that opened the line leaves the space that followed it.
    return read !== line && /^\S/.test(line) ? read.trimStart() : read;
  };
  return { text: readLines(text, withoutMarkers).text, named };
}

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

/** The members `run-finished` carries for a run that ends in text. */
export async function composeTextAnswer(input: TextAnswerInput): Promise<AgentTextAnswer> {
  const { events, rowLimit, cut, readAgain, classify, isQuery = () => true } = input;
  const { text, named } = readAnswerText(input.text);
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
