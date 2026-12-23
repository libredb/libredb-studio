/**
 * Every request to the model, built from what a run holds (#3887).
 *
 * One pure function: no input or output, no clock and no model. The run hands over what it holds and gets back what is
 * sent, so the same input gives the same bytes, and a test reads what the model reads.
 *
 * What changes least stands first, because a model server reuses what it computed for an equal beginning: the
 * instructions and tools, the names of the tables, the earlier questions, then what was chosen for this question, the
 * question, and its steps. Within one question a request grows at its end only, until it has to be shortened.
 *
 * Shortening starts at the budget's `shortenAt` and goes down to half of what this question may use, so that it is rare:
 * each time it changes the beginning, and the server computes the rest again. No model writes a summary. A result
 * becomes one line that names it, and the oldest steps become the lines Studio's own record of them gives.
 */
import { asSchema, type ModelMessage, type ToolSet } from "ai";
import { citeArtifact } from "../tool-contracts";
import type { AgentContextSnapshot, RequestPart } from "../types";
import { RequestTooLargeError } from "../window-errors";
import { contextBudget } from "./budget";
import { budgetTokens, estimateTokens } from "./estimate";
import type { RankedQuestion } from "./rank";
import { schemaBlock, type SchemaBlockOptions } from "./schema-block";
import type { ModelWindow } from "./window/model-window";

/** The factor on the estimate until the model server has reported a size: 1 / 0.83, the lowest ratio measured. */
export const INITIAL_CALIBRATION = 1.2;
/** A report outside of these says more about the report than about the tokenizer. */
const CALIBRATION_MIN = 0.7;
const CALIBRATION_MAX = 1.5;
/** What the reply of a silent server is not given: the chat template, which no estimate sees. */
const TEMPLATE_RESERVE = 512;
/** Of a request the server refused without naming its limit, the part that is sent next. */
const RETRY_PERCENT = 75;

/** A sentence of Studio's about the database, such as what could not be read. It is paid from the schema's share. */
export interface ContextNote {
  readonly text: string;
}

/** An earlier question of the conversation, as it is sent. */
export interface ClosedTurn {
  readonly messages: readonly ModelMessage[];
}

/** The answer to one call. */
export interface StepAnswer {
  readonly callId: string;
  readonly tool: string;
  readonly text: string;
  /**
   * What stands in its place once it is old, and the tool that shows it again where there is one. Absent for an answer
   * that always stays: a refusal, an error, a sentence that holds a call.
   */
  readonly short?: { readonly text: string; readonly again?: string };
  /** `text` is the short form already. */
  readonly shortened?: true;
}

/**
 * One step of the current question: what the model wrote and what its calls were answered. A step with neither was
 * folded, and only its progress is sent.
 */
export interface OpenStep {
  readonly assistant: readonly ModelMessage[];
  readonly answers: readonly StepAnswer[];
  /** What the step established, one line each, from Studio's own record. */
  readonly progress: readonly string[];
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
  readonly schema: {
    readonly snapshot: AgentContextSnapshot;
    readonly question: RankedQuestion;
    readonly options: Omit<SchemaBlockOptions, "budget" | "taken">;
  } | null;
  readonly preface: readonly ContextNote[];
  /** The earlier questions, oldest first. */
  readonly conversation: readonly ClosedTurn[];
  readonly question: string;
  readonly openSteps: readonly OpenStep[];
  readonly notices: readonly StepNotice[];
}

/** What a request holds and what it does not, in tokens. The log, the panel and the tests read it. */
export interface ContextAccount {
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
 */
function sizeOf({ measured, calibration }: RequestInput, estimated: number): number {
  const tokens =
    measured === undefined
      ? calibration * estimated
      : calibrationOf(measured.tokens + calibration * (estimated - measured.estimated), estimated) * estimated;
  return Math.ceil(tokens);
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

/**
 * An answer stands in a `tool` message only for a call the model's own message declares: a server refuses a result for a
 * call it was not sent. A call that was written as text is answered the way it was made.
 */
function stepMessages({ assistant, answers }: OpenStep): readonly ModelMessage[] {
  const declared = new Set(
    assistant.flatMap(({ content }) =>
      typeof content === "string"
        ? []
        : content.flatMap((part) => (part.type === "tool-call" ? [part.toolCallId] : [])),
    ),
  );
  return [
    ...assistant,
    ...answers.map(({ callId, tool, text }): ModelMessage => {
      if (!declared.has(callId)) return user(`The server ran ${tool} and answers: ${text}`);
      return {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: callId, toolName: tool, output: { type: "text", value: text } }],
      };
    }),
  ];
}

/** The folded steps, which are always the oldest ones, as one message; nothing where they established nothing. */
function workSoFar(steps: readonly OpenStep[], offered: ReadonlySet<string>): readonly ModelMessage[] {
  const lines = steps.filter(isFolded).flatMap((step) => step.progress);
  if (lines.length === 0) return [];
  const again = offered.has("read_result") ? " read_result shows the rows of a result again." : "";
  return [
    user(
      `Work so far in this question. None of it will be done again. Cite a result by its name, r1 for example as ${citeArtifact("r1")}.${again}\n${lines.join("\n")}`,
    ),
  ];
}

interface Steps {
  readonly openSteps: readonly OpenStep[];
  readonly notices: readonly StepNotice[];
}

function questionSteps({ openSteps, notices }: Steps, offered: ReadonlySet<string>): readonly ModelMessage[] {
  const said = (from: number, to: number): readonly ModelMessage[] =>
    notices.flatMap(({ afterStep, text, dropped }) =>
      afterStep >= from && afterStep <= to && dropped === undefined ? [user(text)] : [],
    );
  const folded = openSteps.filter(isFolded).length;
  return [
    ...workSoFar(openSteps, offered),
    ...said(0, folded),
    ...openSteps.slice(folded).flatMap((step, at) => {
      const number = folded + at + 1;
      return [...stepMessages(step), ...said(number, number)];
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
  offered: ReadonlySet<string>,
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
  const now = (): Steps => ({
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
    if (fits(now())) return now();
    const step = openSteps[at];
    openSteps[at] = {
      ...step,
      answers: step.answers.map((answer, place) => (place === index ? shortAnswer(answer, offered) : answer)),
    };
  }
  if (enough(now())) return now();
  const newest = results.at(-rule.keep) ?? results[0];
  const until = Math.min(last, newest?.at ?? last);
  for (let at = 0; at < until && !fits(now()); at += 1) {
    if (!isFolded(openSteps[at])) openSteps[at] = { assistant: [], answers: [], progress: openSteps[at].progress };
  }
  return now();
}

function shortAnswer({ callId, tool, short }: StepAnswer, offered: ReadonlySet<string>): StepAnswer {
  const { text, again } = short!;
  return {
    callId,
    tool,
    text: again !== undefined && offered.has(again) ? `${text} ${again} shows them again.` : text,
    shortened: true,
  };
}

/**
 * One request, from what the run holds.
 *
 * @throws {RequestTooLargeError} When what cannot be shortened is larger than the most that may be sent.
 */
export function assembleRequest(input: RequestInput): AssembledRequest {
  const { window, offered } = input;
  const budget = contextBudget(window.total, window.input);
  const taken = input.preface.reduce((sum, note) => sum + budgetTokens(note.text), 0);
  const schema =
    input.schema === null
      ? null
      : schemaBlock(input.schema.snapshot, input.schema.question, { ...input.schema.options, budget, taken });

  const contract = input.contract === undefined ? [] : [user(input.contract)];
  const names = schema === null ? [] : [user(schema.names)];
  const conversation = input.conversation.flatMap((turn) => turn.messages);
  const tables = schema === null || schema.tables === null ? [] : [user(schema.tables)];
  const notes = input.preface.map(({ text }) => user(text));
  const question = [user(input.question)];

  const outside = [input.instructions, ...Object.entries(input.tools).map(toolText)];
  const fixed = {
    instructions: outside.reduce((sum, text) => sum + estimateTokens(text), 0) + estimateMessages(contract),
    schema: estimateMessages([...names, ...tables]),
    conversation: estimateMessages(conversation),
    notes: estimateMessages(notes),
  };
  const beside = fixed.instructions + fixed.schema + fixed.conversation + fixed.notes;
  const asked = estimateMessages(question);
  const estimateOf = (steps: Steps): number => beside + asked + estimateMessages(questionSteps(steps, offered));

  const given: Steps = { openSteps: input.openSteps, notices: input.notices };
  let steps = given;
  let estimated = estimateOf(steps);
  let tokens = sizeOf(input, estimated);
  if (tokens > budget.shortenAt) {
    // What is left is estimated again, with the ratio between the size that did not fit and its estimate.
    const factor = tokens / estimated;
    const size = (state: Steps): number => Math.ceil(factor * estimateOf(state));
    const aim = factor * beside + Math.max(0, budget.shortenAt - factor * beside) / 2;
    const keep = wholeResults(window.total);
    steps = shorten(
      steps,
      offered,
      { keep, lastWhole: true },
      (state) => size(state) <= aim,
      (state) => size(state) <= budget.shortenAt,
    );
    for (const fewer of [keep, 1]) {
      if (size(steps) <= budget.input) break;
      steps = shorten(steps, offered, { keep: fewer, lastWhole: false }, (state) => size(state) <= budget.input);
    }
    estimated = estimateOf(steps);
    tokens = size(steps);
  }
  const shortened =
    steps.openSteps.some((step, at) => step !== given.openSteps[at]) ||
    steps.notices.some((notice, at) => notice !== given.notices[at]);

  const parts = { ...fixed, question: asked, steps: estimated - beside - asked };
  if (tokens > budget.input) throw new RequestTooLargeError(window.total, tokens, largestOf(parts, tokens / estimated));

  return {
    messages: [
      ...contract,
      ...names,
      ...conversation,
      ...tables,
      ...notes,
      ...question,
      ...questionSteps(steps, offered),
    ],
    // A server that cuts silently would cut the beginning of the request to make room for a long reply.
    ...(window.overflow === "silent" ? { maxOutputTokens: window.total - tokens - TEMPLATE_RESERVE } : {}),
    account: {
      window: window.total,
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
 * The one request that follows a refusal of `sent`, with the window and the calibration the run goes on with; null where
 * nothing smaller can be sent.
 *
 * The limit the server stated becomes the window, and without one three quarters of what was sent. The second is also
 * what follows where the stated limit changes nothing, because a request that was refused is never sent again.
 */
export function assembleAfterOverflow(
  input: RequestInput,
  sent: AssembledRequest,
  stated: { readonly limit?: number; readonly requested?: number },
): { readonly request: AssembledRequest; readonly window: ModelWindow; readonly calibration: number } | null {
  const calibration =
    stated.requested === undefined ? input.calibration : calibrationOf(stated.requested, sent.account.estimated);
  const refused = JSON.stringify(sent.messages);
  const totals = [
    ...(stated.limit === undefined ? [] : [Math.min(stated.limit, input.window.total)]),
    Math.floor((sent.account.tokens * RETRY_PERCENT) / 100),
  ];
  for (const total of totals) {
    const window = { ...input.window, total };
    const request = assembledOrNull({
      ...input,
      window,
      calibration,
      measured: undefined,
      openSteps: sent.openSteps,
      notices: sent.notices,
    });
    if (request !== null && JSON.stringify(request.messages) !== refused) return { request, window, calibration };
  }
  return null;
}

function assembledOrNull(input: RequestInput): AssembledRequest | null {
  try {
    return assembleRequest(input);
  } catch (error) {
    if (error instanceof RequestTooLargeError) return null;
    throw error;
  }
}
