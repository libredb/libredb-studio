/**
 * The earlier questions of a conversation as what happened (#3888): the question, the reads its answer rests on as real
 * tool calls with their answers, and the answer. What the person attached stands before the question, as it first did.
 *
 * They are built from the runs' own ledgers when a question starts, so they are the same after a restart. Of a result
 * the model gets a short digest. While the rows are held it has all of them where they fit, or else the first ones, which
 * the person sees too: told the columns and not the values, a model made up a key for the next query. Nothing Studio
 * says stands inside a text of the assistant's role: a model that reads a note there takes it for its own words and
 * repeats it.
 */
import type { ModelMessage } from "ai";
import { fenceUntrustedContent, neutraliseToolInput, neutraliseUntrustedMarkers } from "@/lib/ai/untrusted-content";
import type { AgentLanguageCopy, AgentStatementArgument } from "../agent-manifest";
import { promptedCall } from "../prompted-tools";
import { columnNames, COLUMNS_NAMED, resultLine, rowsAgain } from "../result-ids";
import { answerTextOf, CARD_ROWS, type CompletedRead, NO_RATIONALE, readsOfAnswer } from "../run-answer";
import { coveredNames } from "../statement-containers";
import type { AgentArtifactReference, AgentRunRecord } from "../types";
import { type OpenStep, stepMessages } from "./assemble";
import { attachmentBlock, attachmentLine } from "./attachment-blocks";
import { beginningOf, type ClosedTurn } from "./conversation";
import { firstRowsTable, NO_ROWS_SENTENCE, rangesLine, type StoredRows, wholeTable } from "./digest";

/** How an earlier read is written: as the calls this run makes, or as a block of text where it makes none. */
export type ReadForm =
  | {
      readonly kind: "calls";
      /** The protocol the run's model calls tools by. */
      readonly protocol: "native" | "prompted";
      readonly argument: AgentStatementArgument;
      /** The provider that relayed the results. */
      readonly relayedBy: string;
      /** The rows of a stored result, undefined where they are no longer held. */
      readonly rowsOf: (artifact: AgentArtifactReference) => StoredRows | undefined;
      /** Whether the run holds `read_result`. */
      readonly readsMore: boolean;
    }
  | { readonly kind: "blocks"; readonly tag: string };

/**
 * Said to every run that may query, on a first question too, so that the instructions stay the same through a
 * conversation. Without the second sentence a model counts in the digest or repeats an earlier answer.
 * `defect` is the language's own phrase for what the model wrote: "your SQL".
 */
export const earlierResultsRule = ({ defect }: Pick<AgentLanguageCopy, "defect">): string =>
  `To count, sum, average or filter an earlier result, run a new query built on ${defect} for that result. Run a query for every question about the data, also when an earlier answer looks close.`;

/**
 * Said right before a later question of a run that files its answer with `tool`: such a run sees its earlier answers as
 * text, and without this Qwen3.6 answered in text too and then cited their results, two turns more for each question.
 */
export const filingRule = (tool: string): string =>
  `Earlier answers are shown as text. Record this question's answer with ${tool}, and cite only what this question read.`;

/** What an answer keeps where its question is not sent in full. */
const SHORT_ANSWER_CHARACTERS = 300;
/** The rows of a result, and the ranges of one that does not fit whole, are held to this each. */
const VALUES_TOKENS = 200;
/** Nine letters and digits: the only form every model server takes as the id of a call. */
const CALL_ID_DIGITS = 5;

const user = (content: string): ModelMessage => ({ role: "user", content });
const assistant = (content: string): ModelMessage => ({ role: "assistant", content });

/** The shape of an earlier result. The names of its columns are data, so the line stands inside the fence. */
function shapeOf({ resultId, artifact: { summary } }: CompletedRead): string {
  const { rowCount, columnNames: names } = summary;
  const more = names.length > COLUMNS_NAMED ? ` and ${names.length - COLUMNS_NAMED} more` : "";
  const columns = names.length === 0 ? "" : `, columns ${columnNames(summary)}${more}`;
  return `${resultId}: ${rowCount} ${rowCount === 1 ? "row" : "rows"}${columns}.`;
}

/**
 * An earlier result while its rows are held: all of them where they fit, or else its shape, the ranges of its numbers and
 * dates, the rows its card shows and where the others are. Of rows that are gone the shape is left.
 */
function digestOf(read: CompletedRead, form: Extract<ReadForm, { kind: "calls" }>): string {
  const { resultId, artifact } = read;
  const fence = (body: string): string =>
    fenceUntrustedContent(body, {
      label: "read result",
      operationId: artifact.operationId,
      reference: resultId,
      relayedBy: form.relayedBy,
    });
  const rows = form.rowsOf(artifact);
  const table = rows === undefined ? "" : wholeTable(rows, VALUES_TOKENS);
  if (table !== "") return fence(`${resultLine(resultId, artifact.summary)} All rows are shown.\n${table}`);
  const ranges = rows === undefined ? "" : rangesLine(rows, VALUES_TOKENS);
  const shape = ranges === "" ? shapeOf(read) : `${shapeOf(read)} ${ranges}`;
  const first = rows === undefined ? "" : firstRowsTable(rows, CARD_ROWS, VALUES_TOKENS);
  const fenced = fence(first === "" ? shape : `${shape}\n${first}`);
  if (artifact.summary.rowCount === 0) return `${fenced}\n${NO_ROWS_SENTENCE}`;
  // Only a run that may call `run_read_query` is given calls, so a statement can always be run again.
  const again = rowsAgain({ held: rows !== undefined, read: form.readsMore, repeat: true });
  return again === "" ? fenced : `${fenced}\n${again}`;
}

function callMessages(read: CompletedRead, form: Extract<ReadForm, { kind: "calls" }>): readonly ModelMessage[] {
  const input = neutraliseToolInput({
    [form.argument]: read.statement,
    ...(read.rationale === NO_RATIONALE ? {} : { rationale: read.rationale }),
  });
  const callId = `call${read.resultId.slice(1).padStart(CALL_ID_DIGITS, "0")}`;
  const toolName = "run_read_query";
  const step = {
    assistant: [
      form.protocol === "prompted"
        ? assistant(promptedCall(toolName, input))
        : { role: "assistant", content: [{ type: "tool-call", toolCallId: callId, toolName, input }] },
    ],
    answers: [{ callId, tool: toolName, text: digestOf(read, form) }],
  } satisfies Pick<OpenStep, "assistant" | "answers">;
  return stepMessages(step, { offered: new Set(), held: new Set(), relayedBy: form.relayedBy, citation: null });
}

const blockOf = ({ statement }: CompletedRead, tag: string): string =>
  `\`\`\`${tag}\n${neutraliseUntrustedMarkers(statement)}\n\`\`\``;

/** What an earlier question was limited to, or nothing. Without it its answer reads as one about the whole database. */
const limitLines = ({ chosen }: AgentRunRecord): readonly ModelMessage[] =>
  chosen === undefined ? [] : [user(`The person limited the next question to ${coveredNames(chosen.containers)}.`)];

/** An ended run as an earlier question of the conversation. Its events carry the name of every result. */
export function closedTurn(run: AgentRunRecord, form: ReadForm): ClosedTurn {
  const { objective, status, events, attachments = [] } = run;
  const question = neutraliseUntrustedMarkers(objective);
  const written = answerTextOf(events);
  const answer = written === null ? null : neutraliseUntrustedMarkers(written);
  const reads = readsOfAnswer(events);

  const calls = form.kind === "calls" ? reads.flatMap((read) => callMessages(read, form)) : [];
  const blocks = form.kind === "blocks" ? reads.map((read) => blockOf(read, form.tag)) : [];
  const said = [...blocks, ...(answer === null ? [] : [answer])].join("\n\n");
  const unanswered =
    answer !== null
      ? []
      : [
          user(
            status === "cancelled"
              ? "This question was stopped before it was answered."
              : "This question ended without an answer in words.",
          ),
        ];

  const beginning = answer === null ? null : beginningOf(answer, SHORT_ANSWER_CHARACTERS);
  const notes = [
    ...(form.kind === "blocks" || reads.length === 0
      ? []
      : [`Its results: ${reads.map(({ resultId }) => resultId).join(", ")}.`]),
    ...(beginning === answer ? [] : ["Only the beginning of its answer follows."]),
  ];
  return {
    question,
    messages: [
      ...attachments.map((attachment, at) => user(attachmentBlock(attachment, at + 1))),
      ...limitLines(run),
      user(question),
      ...calls,
      ...(said === "" ? [] : [assistant(said)]),
      ...unanswered,
    ],
    short: [
      ...(attachments.length === 0
        ? []
        : [user(attachments.map((attachment) => attachmentLine(attachment)).join("\n"))]),
      ...limitLines(run),
      user(question),
      ...(notes.length === 0 ? [] : [user(notes.join(" "))]),
      ...(beginning === null ? [] : [assistant(beginning)]),
      ...unanswered,
    ],
  };
}
