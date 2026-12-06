/**
 * What an agent's SNMP read sends and answers: each command of the reader's table (`agent-statement.ts`) run over the
 * agent's client (`agent-client.ts`), its values rendered exactly as the console renders them (`rows.ts`), and the
 * wording of a failure by its category.
 *
 * VALUES ARE ANSWERED. A MIB value is the device's own management reading, so the agent reads it, rendered as the
 * editor renders it: an octet string is text only when it is showable text and hex otherwise, so no control byte
 * reaches an answer, and the result travels to the model inside the untrusted-content fence like every other result.
 *
 * WHAT IS WITHHELD. An identifier inside one of the withheld subtrees (`SNMP_WITHHELD_SUBTREES`) is never sent: a `get`
 * or a `next` naming one answers a row naming the subtree's root, typed `withheld`, with no value, and a warning
 * saying why. A `next` whose answer lands inside one answers the same row, never the identifier the agent sent back,
 * whose instance suffix can encode a community or a user name, and never its value. A `walk` or a `table` steps over
 * every withheld subtree its own subtree contains: the agent's answer is read only up to the first object inside one,
 * the next GetBulk starts past that subtree's root (`resumeAfter`), so no request ever starts inside one, and the
 * answer warns every subtree the walk contains, whether or not this agent holds it, so the warning tells the model
 * nothing about the device. The reader refuses a walk or table that lies inside one before anything is sent.
 *
 * Budgets refuse rather than cut: a walk past the row budget, a table holding more rows than it, a read past the
 * request's time budget and a walk past the console's request and byte bounds are refused, and so is a walk the
 * agent left unfinished (an empty answer, or an answer that did not move forward), since a part of a subtree read as
 * the whole of it is the failure the console's walk names. A refusal of Studio's own budget is worded as Studio's:
 * silence is named only when the agent answered nothing at all. Nothing of one read is kept for the next.
 */
import { ByteBudgetRefusal, QueryError, RowBudgetRefusal, TimeBudgetRefusal } from "./kinds";
import {
  byteBudgetSentence,
  measureResultBytes,
  ROW_BUDGET_PREFIX,
  rowBudgetSentence,
  type SnmpAgentBudget,
  TIME_BUDGET_PREFIX,
} from "./read-only-budget";
import type { SnmpAgentClient } from "./agent-client";
import {
  resumeAfter,
  type SnmpAgentPlan,
  type SnmpWithheldSubtree,
  withheldReason,
  withheldSubtreeOf,
  withheldWithin,
} from "./agent-statement";
import { failureFromStatus, type SnmpFailure } from "./errors";
import type { Response, ResponseVarbind } from "./message";
import { isWithinSubtree } from "./objects";
import { budgetSpent, startWalk, stepWalk, type WalkEnd, type WalkState } from "./read";
import { EXCEPTION_TAGS, syntaxFromTag, tableRows, toWalkVarbind } from "./rows";
import { DEFAULT_WALK_BUDGET, MAX_REPETITIONS_CAP, type WalkBudget } from "./statement";
import { renderValue } from "./values";

/** One row of a `get`, `next` or `walk` answer. `value` is null for an exception or a withheld row. */
export type SnmpAgentRow = Readonly<Record<"object" | "type", string> & Record<"value", string | null>>;

/** What an agent read answers before the budgets are applied to its rows. */
export interface SnmpAgentAnswer {
  readonly fields: readonly string[];
  readonly rows: ReadonlyArray<Record<string, string | null>>;
  readonly withheld: readonly SnmpWithheldSubtree[];
}

const NO_DEVICE_TEXT = "SNMP carries no error text of its own, and Studio quotes nothing the agent sent back.";

export const SNMP_AGENT_FAILURE_SENTENCES = {
  silence: (ms: number): string =>
    `${TIME_BUDGET_PREFIX}: no answer within ${ms}ms. Over SNMPv2c silence is also how an agent answers a community it does not accept, an object too large for one message, or a request a filter dropped, so the read was not answered.`,
  tooBig: `The agent answered that the reply would not fit one message (tooBig), so it sent none of it: ask for fewer objects in one get or next. ${NO_DEVICE_TEXT}`,
  requestTooLarge: `The request did not fit one datagram, so it was never sent: ask for fewer objects in one get or next. ${NO_DEVICE_TEXT}`,
  answerTooLarge: `The agent answered with more objects than one request asks for, so Studio refused the answer as too large rather than read it: ask for fewer objects in one get or next. ${NO_DEVICE_TEXT}`,
  refused: (status: number): string => `The agent refused the read with SNMP error-status ${status}. ${NO_DEVICE_TEXT}`,
  credential: `The agent refused this connection's credential for the read. ${NO_DEVICE_TEXT}`,
  unreachable: `The agent could not be reached for the read. ${NO_DEVICE_TEXT}`,
  report: `The agent answered the read with a report rather than a response, so it was not answered. ${NO_DEVICE_TEXT}`,
  walkIncomplete: (command: string, why: string): string =>
    `The ${command} was not answered: ${why}, so the agent's answer is part of the subtree at most, and Studio refuses it rather than answering a part as the whole.`,
  walkBound: (command: string, bound: string): string =>
    `Read-only execution exceeded the ${command}'s ${bound} bound before the subtree ended, so the ${command} was refused rather than answered in part; walk a narrower subtree.`,
  /** Studio's time budget ran out on a walk or table whose every step the agent answered. */
  walkTime: (command: string, ms: number): string =>
    `${TIME_BUDGET_PREFIX}: the agent was still answering the ${command} after ${ms}ms, Studio's time budget for one read, so the ${command} was refused rather than answered in part; walk a narrower subtree.`,
  /** Studio's time budget ran out on a read the agent had answered at least once. */
  deadline: (ms: number): string =>
    `${TIME_BUDGET_PREFIX}: the read did not finish within ${ms}ms, Studio's time budget for one read, while the agent was still answering, so it was refused rather than answered in part; ask for less in one read, such as a narrower subtree.`,
  tableOverRows: (rows: number, allowed: number): string =>
    `${ROW_BUDGET_PREFIX}: the table holds at least ${rows} rows and the row budget is ${allowed}, so it is refused rather than cut; read one column with walk, or name instances with get.`,
} as const;

const F = SNMP_AGENT_FAILURE_SENTENCES;

/** A refusal or failure worded by Studio. The class tells a caller that nothing in it came from the agent's bytes. */
class SnmpAgentError extends QueryError {
  constructor(message: string) {
    super(message);
    this.name = "SnmpAgentError";
  }
}

const fail = (sentence: string): never => {
  throw new SnmpAgentError(sentence);
};

/**
 * A failed exchange, worded by its category alone; never the failure's own reason, which may name an identifier.
 * Silence is the time budget's refusal, since the exchange waits for the read's time budget; every other category is
 * a `SnmpAgentError`.
 */
function failureError(failure: SnmpFailure, timeoutMs: number): SnmpAgentError | TimeBudgetRefusal {
  switch (failure.kind) {
    case "silence":
      return new TimeBudgetRefusal(F.silence(timeoutMs));
    case "tooLarge":
      return new SnmpAgentError(F.tooBig);
    case "requestTooLarge":
      return new SnmpAgentError(F.requestTooLarge);
    case "answerTooLarge":
      return new SnmpAgentError(F.answerTooLarge);
    case "credential":
      return new SnmpAgentError(F.credential);
    case "transport":
      return new SnmpAgentError(F.unreachable);
    case "refused":
      return new SnmpAgentError(F.report);
  }
}

/** The answer of one exchange, or the read's refusal: a failure by its category, a non-zero error-status by its number. */
function answered(answer: Response | SnmpFailure, timeoutMs: number): Response {
  if (!("varbinds" in answer)) throw failureError(answer, timeoutMs);
  const status = failureFromStatus(answer.errorStatus);
  if (status === undefined) return answer;
  return fail(status.kind === "tooLarge" ? F.tooBig : F.refused(answer.errorStatus));
}

/** One varbind as the console renders it, or its exception as the type with no value. */
function rendered(varbind: ResponseVarbind): SnmpAgentRow {
  const object = varbind.oid.join(".");
  const exception = EXCEPTION_TAGS[varbind.tag];
  if (exception !== undefined) return { object, value: null, type: exception };
  const value = renderValue(syntaxFromTag(varbind.tag, varbind.value), varbind.value);
  return { object, value: value.display, type: value.as };
}

const withheldRow = (entry: SnmpWithheldSubtree): SnmpAgentRow => ({
  object: entry.root.join("."),
  value: null,
  type: "withheld",
});

/**
 * A `get` or a `next`: every identifier inside a withheld subtree answered withheld and never sent, the rest sent in
 * one request, and every answer that lands inside a withheld subtree answered withheld, in the order the statement
 * wrote them.
 */
async function readNamed(
  client: SnmpAgentClient,
  command: "get" | "next",
  oids: readonly (readonly number[])[],
  timeoutMs: number,
): Promise<SnmpAgentAnswer> {
  const sent = oids.filter((oid) => withheldSubtreeOf(oid) === undefined);
  const answer =
    sent.length === 0
      ? undefined
      : answered(await (command === "get" ? client.get(sent) : client.getNext(sent)), timeoutMs);
  const withheld: SnmpWithheldSubtree[] = [];
  const rows: SnmpAgentRow[] = [];
  let index = 0;
  for (const oid of oids) {
    const asked = withheldSubtreeOf(oid);
    // The answer to the n-th identifier sent is the n-th varbind; an agent that answers fewer leaves the rest unanswered.
    const varbind = asked === undefined ? answer?.varbinds[index++] : undefined;
    const landed = asked ?? (varbind === undefined ? undefined : withheldSubtreeOf(varbind.oid));
    if (landed !== undefined) {
      if (!withheld.includes(landed)) withheld.push(landed);
      rows.push(withheldRow(landed));
    } else if (varbind !== undefined) {
      rows.push(rendered(varbind));
    }
  }
  return { fields: ["object", "value", "type"], rows, withheld };
}

/**
 * Why a walk ended, as its refusal, or undefined when it ended at its subtree's end: the row budget a
 * `RowBudgetRefusal`, the wall time a `TimeBudgetRefusal`, and the request and inbound byte bounds and an unfinished
 * walk a `SnmpAgentError`.
 */
function walkEndRefusal(
  command: string,
  end: WalkEnd,
  rows: number,
  budget: SnmpAgentBudget,
): SnmpAgentError | RowBudgetRefusal | TimeBudgetRefusal | undefined {
  if (end.reason === "subtree") return undefined;
  if (end.reason === "budget") {
    if (end.budget === "rows") return new RowBudgetRefusal(rowBudgetSentence(rows, budget.maxResultRows));
    if (end.budget === "wallMs") {
      return new TimeBudgetRefusal(F.walkTime(command, budget.statementTimeoutMs));
    }
    return new SnmpAgentError(F.walkBound(command, end.budget === "requests" ? "request" : "inbound byte"));
  }
  if (end.reason === "notForward") {
    return new SnmpAgentError(F.walkIncomplete(command, "the agent's answers did not move forward"));
  }
  // A silent step is refused by the exchange before the walk reads it, so only an empty answer arrives here; the two
  // share the sentence, since both leave the subtree unfinished.
  return new SnmpAgentError(F.walkIncomplete(command, "the agent answered a step with no objects"));
}

/** The walk's state after one more request that read nothing it keeps. */
const chargedStep = (state: WalkState): WalkState => ({ ...state, requests: state.requests + 1 });

/** A table row's index, as `tableRows` keys it, or undefined for a varbind that is no table cell. */
function tableIndexOf(subtree: readonly number[], varbind: ResponseVarbind): string | undefined {
  const rest = varbind.oid.slice(subtree.length);
  return EXCEPTION_TAGS[varbind.tag] === undefined && rest.length >= 2 ? rest.slice(1).join(".") : undefined;
}

/**
 * A `walk` or a `table`: GetBulk steps under the console's walk state machine (`stepWalk`), every answered varbind
 * past the subtree dropped as the console drops it. A walk's row bound is one past the row budget, so a subtree of
 * exactly the budget is answered and one row more is refused. A table is bounded by its rows, the indexes it has
 * read, refused as soon as it holds one more than the row budget, so a wide table of few rows is answered; the
 * console's request, byte and time bounds hold both.
 *
 * Each answer is read up to the first object inside a withheld subtree; nothing of that object or after it is kept,
 * the step is charged to the budgets like any other, and the next GetBulk starts past the subtree's root.
 */
async function readSubtree(
  client: SnmpAgentClient,
  command: "walk" | "table",
  subtree: readonly number[],
  maxRepetitions: number,
  budget: SnmpAgentBudget,
  now: () => number,
): Promise<SnmpAgentAnswer> {
  const bounds: WalkBudget = {
    ...DEFAULT_WALK_BUDGET,
    rows: command === "walk" ? budget.maxResultRows + 1 : Number.POSITIVE_INFINITY,
    wallMs: budget.statementTimeoutMs,
  };
  const scoped: ResponseVarbind[] = [];
  const indexes = new Set<string>();
  let state: WalkState = startWalk(now());
  let from: readonly number[] = subtree;
  let repetitions = maxRepetitions;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each step asks from where the one before it ended.
    const answer = answered(await client.getBulk(from, repetitions), budget.statementTimeoutMs);
    // The first object past the subtree ends the walk, and the first inside a withheld subtree ends what is read.
    const cut = answer.varbinds.findIndex(
      (varbind) => !isWithinSubtree(subtree, varbind.oid) || withheldSubtreeOf(varbind.oid) !== undefined,
    );
    // An object past the subtree ends the walk even when it lies inside a withheld subtree: it is dropped either way.
    const at = cut === -1 ? undefined : answer.varbinds[cut].oid;
    const landed = at === undefined || !isWithinSubtree(subtree, at) ? undefined : withheldSubtreeOf(at);
    const read = cut === -1 ? answer.varbinds : answer.varbinds.slice(0, landed === undefined ? cut + 1 : cut);
    for (const varbind of read) {
      if (!isWithinSubtree(subtree, varbind.oid)) break;
      scoped.push(varbind);
      const index = command === "table" ? tableIndexOf(subtree, varbind) : undefined;
      if (index !== undefined) indexes.add(index);
      if (indexes.size > budget.maxResultRows) {
        throw new RowBudgetRefusal(F.tableOverRows(indexes.size, budget.maxResultRows));
      }
    }
    if (landed !== undefined && read.length === 0) {
      // An answer that opens inside a withheld subtree is read as nothing, and the step is charged all the same.
      state = chargedStep(state);
      const spent = budgetSpent(state, bounds, now());
      const refusal =
        spent === undefined
          ? undefined
          : walkEndRefusal(command, { reason: "budget", complete: false, budget: spent }, state.rows, budget);
      if (refusal !== undefined) throw refusal;
    } else {
      const step = stepWalk(subtree, bounds, state, read.map(toWalkVarbind), now());
      state = step.state;
      if (step.kind === "stop") {
        const refusal = walkEndRefusal(command, step.end, state.rows, budget);
        if (refusal !== undefined) throw refusal;
        break;
      }
      from = step.request.oids[0];
      repetitions = step.request.maxRepetitions as number;
    }
    if (landed !== undefined) {
      from = resumeAfter(landed);
      repetitions = MAX_REPETITIONS_CAP;
    }
  }
  const withheld = withheldWithin(subtree);
  if (command === "table") {
    const rows = tableRows(subtree, scoped);
    return { fields: rows.length === 0 ? ["index"] : Object.keys(rows[0]), rows, withheld };
  }
  const rows = scoped.filter((varbind) => EXCEPTION_TAGS[varbind.tag] === undefined).map(rendered);
  return { fields: ["object", "value", "type"], rows, withheld };
}

/** The answer of one admitted read, through the agent's client alone. */
export async function runSnmpAgentRead(
  client: SnmpAgentClient,
  plan: SnmpAgentPlan,
  budget: SnmpAgentBudget,
  now: () => number = Date.now,
): Promise<SnmpAgentAnswer> {
  switch (plan.command) {
    case "get":
    case "next":
      return readNamed(client, plan.command, plan.oids, budget.statementTimeoutMs);
    case "walk":
      return readSubtree(client, "walk", plan.subtree, plan.maxRepetitions, budget, now);
    case "table":
      return readSubtree(client, "table", plan.table, plan.maxRepetitions, budget, now);
  }
}

/**
 * The answer of one admitted read, raced against the request's time budget as a whole. When the budget runs out, the
 * refusal is silence only if the agent answered nothing at all in this read; once it has answered, the refusal is
 * Studio's own time budget, since the agent was answering when Studio stopped asking.
 */
export async function runSnmpAgentReadWithin(
  client: SnmpAgentClient,
  plan: SnmpAgentPlan,
  budget: SnmpAgentBudget,
  now: () => number = Date.now,
): Promise<SnmpAgentAnswer> {
  const ms = budget.statementTimeoutMs;
  let heard = false;
  const note = (answer: Response | SnmpFailure): Response | SnmpFailure => {
    if ("varbinds" in answer) heard = true;
    return answer;
  };
  const tracked: SnmpAgentClient = {
    get: async (oids) => note(await client.get(oids)),
    getNext: async (oids) => note(await client.getNext(oids)),
    getBulk: async (oid, maxRepetitions) => note(await client.getBulk(oid, maxRepetitions)),
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeBudgetRefusal(heard ? F.deadline(ms) : F.silence(ms))), ms);
  });
  try {
    return await Promise.race([runSnmpAgentRead(tracked, plan, budget, now), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** One answered agent read: its fields, its rows keyed by field, its time and the withheld subtrees' warnings. */
export interface SnmpAgentResult {
  readonly fields: string[];
  readonly rows: Array<Record<string, string | null>>;
  readonly rowCount: number;
  readonly executionTime: number;
  readonly warnings?: Array<{ readonly message: string }>;
}

/** The answer of one read as a result: refused past the row or byte budget rather than cut. */
export function snmpAgentResult(
  answer: SnmpAgentAnswer,
  budget: SnmpAgentBudget,
  executionTime: number,
): SnmpAgentResult {
  const rows = answer.rows.map((row) => ({ ...row }));
  if (rows.length > budget.maxResultRows) {
    throw new RowBudgetRefusal(rowBudgetSentence(rows.length, budget.maxResultRows));
  }
  const bytes = measureResultBytes(rows);
  if (bytes > budget.maxResultBytes) {
    throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes));
  }
  const warnings = answer.withheld.map((entry) => ({ message: withheldReason(entry) }));
  return {
    fields: [...answer.fields],
    rows,
    rowCount: rows.length,
    executionTime,
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}
