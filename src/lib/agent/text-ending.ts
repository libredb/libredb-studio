/**
 * What a run that ends in text is told (#3889), in place of the sentences that lead every other agent run to its report.
 *
 * The four instructions are the ones the ending was measured with, word for word. The rest says that a turn did not
 * end the question or that it has to end now, once each, and how to point at a result.
 *
 * That last is said only where the run holds two results or more. With one there is nothing to choose, the server opens
 * it anyway, and a model that was told of the marker wrote it into its sentence, which was broken once it was out.
 */
import type { AgentDeadlineDenyCode } from "./deadline";

export const TEXT_ANSWER_RULES = [
  "Answer in one to four short sentences, the answer first. No tables and no lists of rows: Studio shows the rows itself.",
  "Answer in the language of the question.",
  "Every number you state must be in a result of this conversation.",
  "For a change to data, write the statement in a fenced block and say that the person has to run it.",
  "The question ends with the first reply that is text and calls no tool, so call the tools you need before you answer.",
].join(" ");

/** The name of a result and nothing else, for one whose rows never stand below an answer. */
export const resultNameText = (name: string): string => `This is result ${name}.`;

const NOTHING = /^-?0+(?:\.0+)?$/;

/** Whether a result can say that there is none: no row, or one row of only nulls, zeros and falses, as a count gives. */
export function holdsNothing(rows: readonly Readonly<Record<string, unknown>>[]): boolean {
  if (rows.length !== 1) return rows.length === 0;
  return Object.values(rows[0]).every(
    (value) => value == null || value === false || (typeof value !== "object" && NOTHING.test(String(value))),
  );
}

/**
 * Said with a result that holds nothing. The model answered one at once with "there are 0", where the column holds
 * another word than the one it had taken from the question or from another table. The one row can also be a row that was
 * found and holds a zero, so nothing is claimed about the query.
 */
export const LOOK_AT_THE_VALUES =
  "This result is empty, zero, false or null. A text column can hold other words than the ones the query compares it with, so before you say that there is none, select the distinct values of that column and run the query again with the right one.";

/**
 * Said beside it where the question covers only a part of the database. The same rule stands before the schema, and a
 * local model kept to neither of them alone: it wrote that there are none in the database, of what another schema holds.
 */
export const lookedOnlyInText = (covered: string): string =>
  `If your answer is that there is none, say that you looked only in ${covered} and that another part of the database can hold it.`;

/** The most rows a result may have for its values to belong in the answer's own sentences. */
const FEW_ROWS = 10;

/**
 * What a stored result says about itself to a run that ends in text, by how many rows it has (`rowCount`). A model
 * wants to say where the rows are, and a long result gives it the words: without them it wrote a marker into its
 * sentence, or all of the rows into the answer. At a short result the same words made it leave the values out, so they
 * are not said there. A long one says that the person sees all of its rows: the model itself is shown a part, and it told
 * the person that the table holds that part. How to point is said from the second result on.
 */
export function markerText(name: string, amongOthers: boolean, rowCount: number): string {
  const long = rowCount > FEW_ROWS;
  const below = `in a table below your answer${long ? ': call them "the rows below" and do not write them out.' : "."}`;
  if (amongOthers) {
    return `This is result ${name}. The person sees ${long ? "all" : "the"} rows of one result ${below} If it is this result, end the answer with [${name}] alone on a last line.`;
  }
  return rowCount === 0
    ? resultNameText(name)
    : `This is result ${name}. The person sees ${long ? `all ${rowCount} of its rows` : "its rows"} ${below}`;
}

/** The same where several results are named at once, as `CITE_RESULT` says it to a run that files a report. */
export const POINT_AT_RESULT =
  "If your answer rests on one of these results, end it with the name of that result alone on a last line, [r1] for example.";

/** Said about a reply that is only JSON where the same JSON can be the answer, because the person may have asked for it. */
export const JSON_AGAIN = "If the person asked for JSON, give it again in a fenced block.";

export const TEXT_ANSWER_NOTICES = Object.freeze({
  reserve:
    "There is almost no room left for this question: treat this as your last turn. Answer now, in text, with what you have established, and say what you could not find out.",
  turnCutOff:
    "Your last turn was cut off at this server's time limit for one reply, and nothing from it was kept. Do not work it out again. If you can answer already, answer now in one to four short sentences. Otherwise make one tool call and nothing else.",
  replyRepeats:
    "Your last turn wrote the same passage over and over, so it was stopped, and nothing from it was kept. Do not work it out again. If you can answer already, answer now, in few words: where many lines are alike, write one of them and say how many there are, and say what could not be found out. Otherwise make one tool call and nothing else.",
  outputLimit:
    "Your last turn was stopped at the model server's length limit for one reply, and nothing from it was kept. Write less this time. If you can answer already, answer now in one to four short sentences. Otherwise make one tool call and nothing else.",
  emptyTurn:
    "Your last turn was empty: it holds no text and no tool call. If you can answer the question, answer it now in text. Otherwise make the tool call you need.",
  announcedCall:
    "Your last turn says what you will do next and calls no tool, so nothing was done. Make that tool call now. If there is nothing left to do, answer the question in text.",
  writtenQuery:
    "Your last turn holds a query that reads data, and it was not run: writing a query in your answer does not run it. Run it now with your tool and answer the question with what it returns. If the person asked for the query itself, give your answer again.",
  onlyArguments:
    "Your last turn holds only JSON, and no tool was called with it. If you meant to call a tool, call it now. Otherwise answer the question in text, in one to four short sentences.",
  jsonReply: `Your last turn holds only JSON, and no tool was called with it. If you meant to call a tool, call it now. ${JSON_AGAIN} Otherwise answer the question in text, in one to four short sentences.`,
  onlyBrackets:
    "Your last turn holds only a text in brackets. If you can answer the question, answer it now in text, in one to four short sentences. Otherwise make the tool call you need.",
  enoughRead:
    "You have read enough for this question, and no further query will be run for it. Answer it now, in text, with what the results say.",
});

/** The refusals of a call there is no time for, which send every other run to its report. */
export const OUT_OF_TIME: Readonly<Record<AgentDeadlineDenyCode, string>> = Object.freeze({
  RUN_DEADLINE_EXCEEDED:
    "The time for this question is used up, so nothing more can be read. Answer now, in text, with what has been established.",
  INSUFFICIENT_TIME_REMAINING:
    "Too little time is left for a call of this size. Ask for something cheaper, or answer now, in text, with what you have.",
});

/** A reply that is one fenced block and nothing else, with what the block holds. */
const ONLY_FENCED = /^```[^\n`]*\n([\s\S]*?)\n?```$/;

/** Whether a text is a JSON object or array and nothing else, bare or fenced. */
export function isOnlyJson(text: string): boolean {
  const reply = text.trim();
  try {
    const value: unknown = JSON.parse(ONLY_FENCED.exec(reply)?.[1] ?? reply);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

/**
 * Whether a text is one pair of brackets on one line and nothing else. Asked for the name of a result, `[r2]`, Qwen3.6
 * once wrote a value of the result there, `[2026-11-01]`, and no word beside it.
 */
export const isOnlyBrackets = (text: string): boolean => /^\[[^\]\n]*\]$/.test(text.trim());

/** A last sentence that begins with what the model is about to do. "Let me know" ends an answer and announces nothing. */
const INTENTION =
  /^(?:(?:now|next|first|then|so),?\s+)?(?:let me(?! know)|let's|i will|i'll|i'm going to|i am going to|i need to)\b/i;

/**
 * Whether an answer's text only announces a call: its last sentence ends in a colon, names a tool the run holds, or
 * says in English what the model will do next. A text that ends with a query announces nothing: the query is its point.
 *
 * It costs one turn where it is wrong, and it is asked once, so it is kept to the last sentence.
 */
export function announcesACall(text: string, holdsTool: (name: string) => boolean): boolean {
  const lastLine = text.trim().split("\n").at(-1) ?? "";
  if (lastLine.startsWith("```")) return false;
  const lastSentence = lastLine.split(/(?<=[.!?])\s+/).at(-1) ?? "";
  if (lastSentence.endsWith("?")) return false;
  const words = lastSentence.match(/[a-z]+(?:_[a-z]+)+/g) ?? [];
  return lastSentence.endsWith(":") || words.some(holdsTool) || INTENTION.test(lastSentence.replace(/\u2019/g, "'"));
}
