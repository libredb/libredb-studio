/**
 * Every request to the model, built from what a run holds (#3887).
 *
 * One pure function: no input or output, no clock and no model. The run hands over what it holds and gets back what is
 * sent, so the same input gives the same bytes, and a test reads what the model reads.
 *
 * What changes least stands first, because a model server reuses what it computed for an equal beginning: the
 * instructions and tools, the names of the tables, the earlier questions, then what was chosen for this question, what
 * the person attached to it, the question, and its steps. Within one question a request grows at its end only, until it has to be shortened.
 *
 * Shortening starts at the budget's `shortenAt` and goes down to half of what this question may use, so that it is rare:
 * each time it changes the beginning, and the server computes the rest again. No model writes a summary. A result
 * becomes one line that names it, and the oldest steps become the lines Studio's own record of them gives.
 */
import { asSchema, type ModelMessage, type ToolSet } from "ai";
import { fenceUntrustedContent } from "@/lib/ai/untrusted-content";
import { columnNames, COLUMNS_NAMED, resultLine, rowsAgain, type StoredResult } from "../result-ids";
import type { AgentContextSnapshot, RequestPart } from "../types";
import { RequestTooLargeError } from "../window-errors";
import { contextBudget } from "./budget";
import { type ClosedTurn, fitConversation } from "./conversation";
import { budgetTokens, estimateTokens, tokenWeight } from "./estimate";
import type { RankedQuestion } from "./rank";
import { schemaBlock, type SchemaBlockOptions } from "./schema-block";
import type { ModelWindow } from "./window/model-window";

/** The factor on the estimate until the model server has reported a size: 1 / 0.83, the lowest ratio measured. */
export const INITIAL_CALIBRATION = 1.2;
/**
 * The factor is believed between these. A server that counts under the lower one reports only what it had not cached, so
 * a size is never taken to be under it either.
 */
const CALIBRATION_MIN = 0.7;
const CALIBRATION_MAX = 1.5;
/** What the reply of a silent server is not given: the chat template, which no estimate sees. */
const TEMPLATE_RESERVE = 512;
/**
 * The longest reply a silent server is asked for, its thinking included. A large window leaves room for more than some
 * hosted models write, and a server that passes the call on to one is refused for asking.
 */
const REPLY_LIMIT = 32_768;
/** Of a request the server refused without naming its limit, the part that is sent next. */
const RETRY_PERCENT = 75;

/** A sentence of Studio's before the question, such as what could not be read. It is paid from the schema's share. */
export interface ContextNote {
  readonly text: string;
}

/** The answer to one call. */
export interface StepAnswer {
  readonly callId: string;
  readonly tool: string;
  readonly text: string;
  /**
   * What stands in its place once it is old: a line on the result it showed, or on the tables a schema tool found, or
   * these words. What such a line says is written for each request (`shortText`), because the tools a run holds and the
   * rows that are still held change. Absent for an answer that always stays: a refusal, an error, a held call.
   */
  readonly short?: StoredResult | "tables" | { readonly text: string };
  /** The short form stands in its place already. */
  readonly shortened?: true;
}

/** What a step established: a line of Studio's own, or a result with the statement that read it. */
export type ProgressLine = string | { readonly result: StoredResult; readonly statement?: string };

/**
 * One step of the current question: what the model wrote and what its calls were answered. A step with neither was
 * folded, and only its progress is sent.
 */
export interface OpenStep {
  readonly assistant: readonly ModelMessage[];
  readonly answers: readonly StepAnswer[];
  /** What the step established, one line each, from Studio's own record. */
  readonly progress: readonly ProgressLine[];
}

/** A sentence Studio said to the model between two steps. */
export interface StepNotice {
  /** How many steps stand before it. */
  readonly afterStep: number;
  readonly text: string;
  /** It changes what the run may do, so shortening never drops it. */
  readonly standing?: true;
  readonly dropped?: true;
}

export interface RequestInput {
  readonly window: ModelWindow;
  /** What is filled of the window where a refusal showed that it holds less than it states: a guess, never shown. */
  readonly room?: number;
  /** The reported size of the last request divided by its estimate, `INITIAL_CALIBRATION` before the first report. */
  readonly calibration: number;
  /** The last step as the server counted it, input and output, and the plain estimate of the same messages. */
  readonly measured?: { readonly tokens: number; readonly estimated: number };
  readonly instructions: string;
  /** Empty for a run without tools, and for one whose tools are described in `contract`. */
  readonly tools: ToolSet;
  /** The tools in prose, for a model that cannot be handed them as tools. */
  readonly contract?: string;
  /** The names the run may call now, however it was told of them. */
  readonly offered: ReadonlySet<string>;
  /** The correlation ids of the results whose rows are still held (`storedResults`). */
  readonly held: ReadonlySet<string>;
  /** Who relayed what was read, for the fence around the names of columns. */
  readonly relayedBy: string;
  readonly schema: {
    readonly snapshot: AgentContextSnapshot;
    readonly question: RankedQuestion;
    readonly options: Omit<SchemaBlockOptions, "budget" | "taken">;
  } | null;
  readonly preface: readonly ContextNote[];
  /** The earlier questions, oldest first. They are held to their share here. */
  readonly conversation: readonly ClosedTurn[];
  /** What the person attached to the question, one message each (`attachmentBlock`). Never shortened. */
  readonly attachments: readonly string[];
  /**
   * How this run points at a result, said once above the lines on old steps: `CITE_RESULT` or `POINT_AT_RESULT`. Null
   * where there is nothing to choose, which is an answer in text with fewer than two results.
   */
  readonly citation: string | null;
  readonly question: string;
  readonly openSteps: readonly OpenStep[];
  readonly notices: readonly StepNotice[];
}

/** What a request holds and what it does not, in tokens. The log, the panel and the tests read it. */
export interface ContextAccount {
  /** The tokens the budget was made for: the window, or less after a refusal. */
  readonly window: number;
  /** The most that may be sent. */
  readonly limit: number;
  /** The size of the request, corrected by what the server reported. */
  readonly tokens: number;
  /** The plain estimate of the same request. */
  readonly estimated: number;
  /** Whether `tokens` goes on from a size the server reported. */
  readonly measured: boolean;
  readonly parts: Readonly<Record<RequestPart, number>>;
  /** Whether this call shortened something. */
  readonly shortened: boolean;
  /** What the question holds and this request does not. */
  readonly leftOut: {
    /** Tables that are sent without their columns. */
    readonly tables: number;
    /** Results that are one line. */
    readonly results: number;
    /** Steps that are lines of "Work so far". */
    readonly steps: number;
    readonly notices: number;
    /** Earlier questions that are not sent in full. */
    readonly questions: number;
  };
}

export interface AssembledRequest {
  readonly messages: ModelMessage[];
  readonly maxOutputTokens?: number;
  readonly account: ContextAccount;
  /** The steps and notices as they were sent. The run goes on from them, so what was shortened stays as it is. */
  readonly openSteps: readonly OpenStep[];
  readonly notices: readonly StepNotice[];
}

/** What the server reported of a request against its estimate, within the bounds a report is believed. */
export function calibrationOf(reported: number, estimated: number): number {
  return Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, reported / estimated));
}

/**
 * The size of a request whose plain estimate is `estimated`: what the server counted of the last step and the estimate
 * of what came after it. Where the server reported nothing, the estimate stands.
 *
 * What was counted cannot be more than the window it was counted in. Nothing else bounds it from above: the next request
 * holds everything that was counted, however far that is from the estimate.
 */
function sizeOf({ measured, calibration, window }: RequestInput, estimated: number): number {
  if (measured === undefined) return Math.ceil(calibration * estimated);
  const counted = Math.min(measured.tokens, window.total);
  return Math.ceil(Math.max(CALIBRATION_MIN * estimated, counted + calibration * (estimated - measured.estimated)));
}

/** How many of the newest results stay whole. */
function wholeResults(window: number): number {
  if (window >= 100_000) return 3;
  return window >= 32_768 ? 2 : 1;
}

function toolText([name, { description, inputSchema }]: [string, ToolSet[string]]): string {
  const parameters = asSchema(inputSchema).jsonSchema;
  if ("then" in parameters) throw new TypeError(`the input schema of ${name} is not known without waiting for it`);
  return JSON.stringify({ name, description, parameters });
}

/** What the model reads of a message, without the JSON around it. */
function messageText({ content }: ModelMessage): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => {
      if (part.type === "text" || part.type === "reasoning") return part.text;
      if (part.type === "tool-call") return `${part.toolName}${JSON.stringify(part.input)}`;
      if (part.type === "tool-result" && part.output.type === "text") return part.output.value;
      // A server counts whatever else a message holds, so it is never counted as nothing.
      return JSON.stringify(part);
    })
    .join("");
}

/** The plain estimate of messages, as an account counts them. */
export const estimateMessages = (messages: readonly ModelMessage[]): number =>
  messages.reduce((sum, message) => sum + estimateTokens(messageText(message)), 0);

const user = (content: string): ModelMessage => ({ role: "user", content });

const isFolded = (step: OpenStep): boolean => step.assistant.length === 0 && step.answers.length === 0;

/** What the lines on old steps are written with. */
type Now = Pick<RequestInput, "offered" | "held" | "relayedBy" | "citation">;

function howAgain({ correlationId, tool }: StoredResult, { offered, held }: Now): string {
  const again = rowsAgain({
    held: held.has(correlationId),
    read: offered.has("read_result"),
    repeat: offered.has(tool),
  });
  return again === "" ? "" : ` ${again}`;
}

const fencedNames = (names: string, operationId: string, reference: string, { relayedBy }: Now): string =>
  fenceUntrustedContent(names, { label: "column names", operationId, reference, relayedBy });

/** What stands in place of an old answer. */
function shortText(tool: string, short: NonNullable<StepAnswer["short"]>, now: Now): string {
  if (short === "tables") {
    const again = now.offered.has(tool) ? ` ${tool} shows them again.` : "";
    return `The tables this call answered with are left out here.${again}`;
  }
  if ("text" in short) return short.text;
  const line = `${resultLine(short.name, short.summary)}${howAgain(short, now)}`;
  const { length } = short.summary.columnNames;
  if (length === 0) return line;
  const which = length > COLUMNS_NAMED ? `The first ${COLUMNS_NAMED} columns` : "Its columns";
  return `${line} ${which}:\n${fencedNames(columnNames(short.summary), "agent/stored-result", short.name, now)}`;
}

const answerText = ({ tool, text, short, shortened }: StepAnswer, now: Now): string =>
  shortened === true ? shortText(tool, short!, now) : text;

/**
 * An answer stands in a `tool` message only for a call the model's own message declares: a server refuses a result for a
 * call it was not sent. A call that was written as text is answered the way it was made.
 */
export function stepMessages(
  { assistant, answers }: Pick<OpenStep, "assistant" | "answers">,
  now: Now,
): readonly ModelMessage[] {
  const declared = new Set(
    assistant.flatMap(({ content }) =>
      typeof content === "string"
        ? []
        : content.flatMap((part) => (part.type === "tool-call" ? [part.toolCallId] : [])),
    ),
  );
  return [
    ...assistant,
    ...answers.map((answer): ModelMessage => {
      const { callId, tool } = answer;
      const text = answerText(answer, now);
      if (!declared.has(callId)) return user(`The server ran ${tool} and answers: ${text}`);
      return {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: callId, toolName: tool, output: { type: "text", value: text } }],
      };
    }),
  ];
}

/** What a result came from: its tool where the run still holds it, and its statement. */
function originOf({ result, statement }: Exclude<ProgressLine, string>, { offered }: Now): string {
  const from = [
    ...(offered.has(result.tool) ? [` ${result.tool}`] : []),
    ...(statement === undefined ? [] : [`: ${statement}`]),
  ];
  return from.length === 0 ? "" : ` It came from${from.join("")}.`;
}

/** The folded steps, which are always the oldest ones, as one message; nothing where they established nothing. */
function workSoFar(steps: readonly OpenStep[], now: Now): readonly ModelMessage[] {
  const progress = steps.filter(isFolded).flatMap((step) => step.progress);
  if (progress.length === 0) return [];
  const results = progress.flatMap((line) => (typeof line === "string" ? [] : [line.result]));
  const readable = now.offered.has("read_result") && results.some(({ correlationId }) => now.held.has(correlationId));
  const named = results.filter(({ summary }) => summary.columnNames.length > 0);
  const lines = [
    `Work so far in this question. None of it will be done again.${now.citation === null ? "" : ` ${now.citation}`}${readable ? " read_result shows the rows of a result again." : ""}`,
    ...progress.map((line) => {
      if (typeof line === "string") return line;
      const { result, statement } = line;
      // Said once above for all of them, so a line speaks only of rows that are gone.
      const gone = now.held.has(result.correlationId) ? "" : howAgain(result, now);
      return `${resultLine(result.name, result.summary)}${originOf(line, now)}${gone}`;
    }),
    ...(named.length === 0
      ? []
      : [
          `The columns of these results, at most ${COLUMNS_NAMED} of each:`,
          fencedNames(
            named.map(({ name, summary }) => `${name}: ${columnNames(summary)}`).join("\n"),
            "agent/work-so-far",
            named[0].name,
            now,
          ),
        ]),
  ];
  return [user(lines.join("\n"))];
}

/** Every stored result the lines of these steps can name, so the caller can say which of them still hold their rows. */
export const storedResults = (steps: readonly OpenStep[]): readonly StoredResult[] =>
  steps.flatMap(({ answers, progress }) => [
    ...answers.flatMap(({ short }) => (typeof short === "object" && "name" in short ? [short] : [])),
    ...progress.flatMap((line) => (typeof line === "string" ? [] : [line.result])),
  ]);

interface Steps {
  readonly openSteps: readonly OpenStep[];
  readonly notices: readonly StepNotice[];
}

function questionSteps({ openSteps, notices }: Steps, now: Now): readonly ModelMessage[] {
  const said = (from: number, to: number): readonly ModelMessage[] =>
    notices.flatMap(({ afterStep, text, dropped }) =>
      afterStep >= from && afterStep <= to && dropped === undefined ? [user(text)] : [],
    );
  const folded = openSteps.filter(isFolded).length;
  return [
    ...workSoFar(openSteps, now),
    ...said(0, folded),
    ...openSteps.slice(folded).flatMap((step, at) => {
      const number = folded + at + 1;
      return [...stepMessages(step, now), ...said(number, number)];
    }),
  ];
}

/**
 * The steps once shortened: at first the notices, then the oldest results until `fits`.
 *
 * The oldest steps are folded, until `fits` too, only where the short results are not `enough` to go on. The room that
 * `fits` asks for may be out of reach while the last answers stay whole, and a fold takes the model's own account of
 * its plan away: a run that was folded for that reason alone read the same pages again and again.
 *
 * `keep` of the newest results stay whole, and with `lastWhole` every answer of the last step, which the model has not
 * read yet. A step that holds one of them is not folded, nor is the last one.
 */
function shorten(
  steps: Steps,
  now: Now,
  rule: { readonly keep: number; readonly lastWhole: boolean },
  fits: (steps: Steps) => boolean,
  enough: (steps: Steps) => boolean = fits,
): Steps {
  const last = steps.openSteps.length - 1;
  const openSteps = [...steps.openSteps];
  const results = openSteps.flatMap((step, at) =>
    step.answers.flatMap((answer, index) => (answer.short === undefined ? [] : [{ at, index }])),
  );
  const old = results.slice(0, -rule.keep).filter(({ at }) => !(rule.lastWhole && at === last));

  /*
    A notice was said about one turn, so an old one is dropped. The last one stays, and so does one that answers a step
    without a call: without it two messages of the model would follow each other.
  */
  const lastNotice = steps.notices.findLastIndex((notice) => notice.standing === undefined);
  const current = (): Steps => ({
    openSteps,
    notices: steps.notices.map((notice, index) => {
      const step = openSteps[notice.afterStep - 1];
      const answersStep = step !== undefined && step.assistant.length > 0 && step.answers.length === 0;
      return notice.standing === true || index === lastNotice || answersStep || notice.dropped === true
        ? notice
        : { ...notice, dropped: true };
    }),
  });

  for (const { at, index } of old) {
    if (fits(current())) return current();
    const step = openSteps[at];
    openSteps[at] = {
      ...step,
      answers: step.answers.map((answer, place) => (place === index ? shortened(answer, now) : answer)),
    };
  }
  if (enough(current())) return current();
  const newest = results.at(-rule.keep) ?? results[0];
  const until = Math.min(last, newest?.at ?? last);
  for (let at = 0; at < until && !fits(current()); at += 1) {
    if (!isFolded(openSteps[at])) openSteps[at] = { assistant: [], answers: [], progress: openSteps[at].progress };
  }
  return current();
}

/** The answer with its short form in its place, or as it is where that would be no shorter. */
function shortened(answer: StepAnswer, now: Now): StepAnswer {
  const short: StepAnswer = { ...answer, shortened: true };
  return tokenWeight(answerText(short, now)) < tokenWeight(answerText(answer, now)) ? short : answer;
}

/**
 * One request, from what the run holds.
 *
 * @param blockOf `schemaBlock`, or the same function with a memory (`rememberedSchemaBlock`).
 * @throws {RequestTooLargeError} When what cannot be shortened is larger than the most that may be sent.
 */
export function assembleRequest(input: RequestInput, blockOf: typeof schemaBlock = schemaBlock): AssembledRequest {
  const { window, offered } = input;
  const total = input.room ?? window.total;
  const budget = contextBudget(total, window.input);
  const taken = input.preface.reduce((sum, note) => sum + budgetTokens(note.text), 0);
  const schema =
    input.schema === null
      ? null
      : blockOf(input.schema.snapshot, input.schema.question, {
          ...input.schema.options,
          tools: input.schema.options.tools && offered.has("search_schema") && offered.has("describe_tables"),
          budget,
          taken,
        });

  const contract = input.contract === undefined ? [] : [user(input.contract)];
  const names = schema === null ? [] : [user(schema.names)];
  const { messages: conversation, shortened: questions } = fitConversation(
    input.conversation,
    budget.history,
    estimateMessages,
  );
  const tables = schema === null || schema.tables === null ? [] : [user(schema.tables)];
  const notes = input.preface.map(({ text }) => user(text));
  const attachments = input.attachments.map(user);
  const question = [user(input.question)];

  const outside = [input.instructions, ...Object.entries(input.tools).map(toolText)];
  const fixed = {
    instructions: outside.reduce((sum, text) => sum + estimateTokens(text), 0) + estimateMessages(contract),
    schema: estimateMessages([...names, ...tables]),
    conversation: estimateMessages(conversation),
    notes: estimateMessages(notes),
    attachments: estimateMessages(attachments),
  };
  const beside = Object.values(fixed).reduce((sum, tokens) => sum + tokens, 0);
  const asked = estimateMessages(question);
  const estimateOf = (steps: Steps): number => beside + asked + estimateMessages(questionSteps(steps, input));

  const given: Steps = { openSteps: input.openSteps, notices: input.notices };
  let steps = given;
  let estimated = estimateOf(steps);
  let tokens = sizeOf(input, estimated);
  if (tokens > budget.shortenAt) {
    // What is left is estimated again, with the ratio between the size that did not fit and its estimate.
    const factor = tokens / estimated;
    const size = (state: Steps): number => Math.ceil(factor * estimateOf(state));
    const aim = factor * beside + Math.max(0, budget.shortenAt - factor * beside) / 2;
    const keep = wholeResults(total);
    steps = shorten(
      steps,
      input,
      { keep, lastWhole: true },
      (state) => size(state) <= aim,
      (state) => size(state) <= budget.shortenAt,
    );
    for (const fewer of [keep, 1]) {
      if (size(steps) <= budget.input) break;
      steps = shorten(steps, input, { keep: fewer, lastWhole: false }, (state) => size(state) <= budget.input);
    }
    estimated = estimateOf(steps);
    tokens = size(steps);
  }
  const shortened =
    steps.openSteps.some((step, at) => step !== given.openSteps[at]) ||
    steps.notices.some((notice, at) => notice !== given.notices[at]);

  const parts = { ...fixed, question: asked, steps: estimated - beside - asked };
  if (tokens > budget.input) {
    // A figure nobody stated is not named as the model's window.
    const stated = input.room === undefined && window.basis !== "assumed" ? window.total : undefined;
    throw new RequestTooLargeError(stated, tokens, largestOf(parts, tokens / estimated));
  }

  return {
    messages: [
      ...contract,
      ...names,
      ...conversation,
      ...tables,
      ...notes,
      ...attachments,
      ...question,
      ...questionSteps(steps, input),
    ],
    // A server that cuts silently would cut the beginning of the request to make room for a long reply.
    ...(window.overflow === "silent"
      ? { maxOutputTokens: Math.min(total - tokens - TEMPLATE_RESERVE, REPLY_LIMIT) }
      : {}),
    account: {
      window: total,
      limit: budget.input,
      tokens,
      estimated,
      measured: input.measured !== undefined && !shortened,
      parts,
      shortened,
      leftOut: {
        tables: input.schema === null ? 0 : input.schema.snapshot.objects.length - schema!.described.length,
        results: steps.openSteps.flatMap((step) => step.answers).filter((answer) => answer.shortened === true).length,
        steps: steps.openSteps.filter(isFolded).length,
        notices: steps.notices.filter((notice) => notice.dropped === true).length,
        questions,
      },
    },
    ...steps,
  };
}

function largestOf(parts: ContextAccount["parts"], factor: number): { part: RequestPart; tokens: number } {
  const [part, estimated] = (Object.entries(parts) as [RequestPart, number][]).reduce((largest, next) =>
    next[1] > largest[1] ? next : largest,
  );
  return { part, tokens: Math.ceil(estimated * factor) };
}

/**
 * The one request that follows a refusal of `sent`, with the window, the room in it and the calibration the drive goes
 * on with; null where nothing smaller can be sent.
 *
 * A limit the server stated becomes the window, and nothing larger is sent. It is filled only where the server also
 * stated the size it counted: without that nobody knows how far the estimate was off, so three quarters of what was
 * sent are filled, or the limit where that is less. That is also what follows where the limit changes nothing, because a
 * request that was refused is never sent again.
 */
export function assembleAfterOverflow(
  input: RequestInput,
  sent: AssembledRequest,
  stated: { readonly limit?: number; readonly requested?: number },
  blockOf: typeof schemaBlock = schemaBlock,
): {
  readonly request: AssembledRequest;
  readonly window: ModelWindow;
  readonly room: number | undefined;
  readonly calibration: number;
} | null {
  const { limit, requested } = stated;
  const calibration = requested === undefined ? input.calibration : calibrationOf(requested, sent.account.estimated);
  const refused = JSON.stringify(sent.messages);
  const window: ModelWindow =
    limit === undefined
      ? input.window
      : { ...input.window, total: Math.min(limit, input.window.total), basis: "served" };
  const part = Math.min(window.total, Math.floor((sent.account.tokens * RETRY_PERCENT) / 100));
  const rooms = limit !== undefined && requested !== undefined ? [undefined, part] : [part];
  for (const room of rooms) {
    const { measured: _measured, room: _room, ...given } = input;
    const next = {
      ...given,
      window,
      ...(room === undefined ? {} : { room }),
      calibration,
      openSteps: sent.openSteps,
      notices: sent.notices,
    };
    const request = assembledOrNull(next, blockOf);
    if (request !== null && JSON.stringify(request.messages) !== refused) return { request, window, room, calibration };
  }
  return null;
}

function assembledOrNull(input: RequestInput, blockOf: typeof schemaBlock): AssembledRequest | null {
  try {
    return assembleRequest(input, blockOf);
  } catch (error) {
    if (error instanceof RequestTooLargeError) return null;
    throw error;
  }
}
