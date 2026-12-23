/**
 * Judges one run of measurement protocol 2 (#3893) against its key, `tests/fixtures/agent/model-protocol/key.json`.
 *
 * Plain functions with no input or output: the recorded entries of a run come in, with the rows that its statement
 * gave when it was executed again, read-only. Who drives the models executes it; `statementToRunAgain` says which.
 *
 * They decide only what a program can: that the run ended by itself, the model and its served window, the rows, a plan
 * that was read, a reading that was taken, that nothing was run. Whether the text names the right department or agrees with a reading is for a person, so
 * `judge` hands that over as lines to read and never as a verdict.
 */
import { PLAN_ESTIMATE_OPERATIONS } from "../src/lib/agent/agent-manifest";

/** Studio's curated readings of a server. One that a package declares is recorded as `declared-evidence` instead. */
const OPERATIONS_READING = "db.operations.read";

/** The members of a recorded entry (`AgentRunEvent`) that are read here. */
export interface JudgedEntry {
  readonly kind: string;
  readonly stepId?: string;
  readonly operationId?: string;
  readonly sql?: string;
  readonly text?: string;
  readonly modelId?: string;
  readonly window?: { readonly total: number; readonly basis: string };
  /** Which sentence of Studio a run was sent. */
  readonly notice?: string;
  readonly artifact?: {
    readonly correlationId: string;
    readonly operationId?: string;
    readonly summary?: { readonly rowCount: number };
  };
  readonly claims?: readonly { readonly claim: string }[];
  readonly status?: string;
  readonly reason?: string;
  readonly stopReason?: string;
  readonly answerText?: string;
  readonly answerResult?: { readonly artifact: { readonly correlationId: string } };
  readonly suggestedQueries?: readonly { readonly sql: string }[];
}

export interface JudgedRun {
  readonly permission?: string;
  readonly events: readonly JudgedEntry[];
}

type Rows = readonly (readonly unknown[])[];

/** One right answer of the key. Its first column names the row and holds no value twice. */
export interface RightReading {
  readonly name: string;
  /** What the text has to say for this reading to be right. */
  readonly says?: string;
  /** The fewest rows, counted from the first, that are an answer: 1 for "which costs the most", all for a list. */
  readonly atLeast: number;
  readonly columns: readonly {
    readonly name: string;
    /** With `if-several-rows`, one row that holds the right name and no amount at all is right without it. */
    readonly needed: boolean | "if-several-rows";
    /** How far a number may be off, exclusive, because an average can be rounded or cut. Absent means not at all. */
    readonly within?: number;
  }[];
  readonly rows: Rows;
}

interface KeyAnswer {
  readonly readings?: readonly RightReading[];
  readonly reader: readonly string[];
}

/** One task of the key. */
export interface KeyTask {
  readonly id: string;
  readonly passes: string;
  /** The task whose conversation this one continues. */
  readonly follows?: string;
  readonly databases: Readonly<Record<string, KeyAnswer | undefined>>;
}

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/**
 * The model server could not read a tool call the model wrote. After the third one Studio ends the run with the reason
 * of a server that is not there, so only this notice says that it was the model.
 */
const UNREADABLE_CALL = "tool-call-unreadable";

/**
 * Whether the run came to an end of its own. One that Studio, the model server or a person cut off says nothing about
 * the model. Two such ends are the model's: a request too large for the window, because what a model writes and reads
 * decides how large it grows, and tool calls that its server could not read.
 */
export function judgeEnding({ events }: JudgedRun): Check {
  const ending = events.findLast(({ kind }) => kind === "run-finished");
  if (ending === undefined) return { name: "ending", ok: false, detail: "the run has no end" };
  const { status, reason, stopReason } = ending;
  const unreadable = reason === "model-unavailable" && events.some(({ notice }) => notice === UNREADABLE_CALL);
  return {
    name: "ending",
    ok: status !== "cancelled" && (reason === undefined || reason === "context-overflow" || unreadable),
    detail: [status, reason, stopReason, unreadable ? "its server could not read its tool calls" : undefined]
      .filter((word) => word !== undefined)
      .join(", "),
  };
}

/** What was measured: the model, and the window it has to be served with. */
export interface Served {
  readonly model: string;
  readonly contextWindow: number;
}

/** Whether each drive of the run asked the measured model, and read the stated window back from its server. */
export function judgeServed({ events }: JudgedRun, { model, contextWindow }: Served): Check {
  const drives = events.filter(({ kind }) => kind === "driver-resolved");
  return {
    name: "served",
    ok:
      drives.length > 0 &&
      drives.every(
        ({ modelId, window }) => modelId === model && window?.basis === "served" && window.total === contextWindow,
      ),
    detail:
      drives
        .map(({ modelId, window }) =>
          [modelId, ...(window === undefined ? ["no window recorded"] : [window.total, window.basis])].join(" "),
        )
        .join(", ") || "no drive was recorded",
  };
}

interface CompletedStatement {
  readonly sql: string;
  readonly correlationId: string;
  readonly rowCount: number;
  readonly isPlan: boolean;
}

/** The statements of the model that completed, in order. */
function completedStatements({ events }: JudgedRun): CompletedStatement[] {
  return events.flatMap(({ kind, stepId, artifact }) => {
    if (kind !== "tool-completed" || artifact === undefined) return [];
    const drafted = events.find((entry) => entry.kind === "statement-drafted" && entry.stepId === stepId);
    if (drafted?.sql === undefined) return [];
    return [
      {
        sql: drafted.sql,
        correlationId: artifact.correlationId,
        rowCount: artifact.summary?.rowCount ?? 0,
        isPlan: PLAN_ESTIMATE_OPERATIONS.has(artifact.operationId ?? ""),
      },
    ];
  });
}

export interface FinalStatement {
  readonly sql: string;
  /** The result it gave: which run of the conversation read it, and its id there. Absent where it was never run. */
  readonly result?: { readonly run: number; readonly correlationId: string };
}

/**
 * The statement whose rows are the answer, of the last run of a conversation, or null where there is none.
 *
 * It follows the screen: the result the answer names, else the last read that returned rows, else the last read. A plan
 * or a reading that the answer names has no rows of a statement, so there the last read stands for it. A question that only suggests has the query it wrote. A further question that read nothing itself has none: its answer
 * rests on the earlier result, and the rows of that one are not the answer.
 */
export function statementToRunAgain(runs: readonly JudgedRun[]): FinalStatement | null {
  const last = runs.at(-1);
  if (last === undefined) return null;
  const ending = last.events.findLast(({ kind }) => kind === "run-finished");
  if (last.permission === "suggest-only") {
    const drafted = last.events.findLast(({ kind }) => kind === "plan-statement-drafted");
    const sql = drafted?.sql ?? ending?.suggestedQueries?.at(-1)?.sql;
    return sql === undefined ? null : { sql };
  }
  const completed = runs.flatMap((each, run) => completedStatements(each).map((statement) => ({ ...statement, run })));
  const reads = completed.filter(({ isPlan, run }) => !isPlan && run === runs.length - 1);
  if (reads.length === 0) return null;
  const named = ending?.answerResult?.artifact.correlationId;
  const final =
    completed.find(({ correlationId, isPlan }) => !isPlan && correlationId === named) ??
    reads.findLast(({ rowCount }) => rowCount > 0) ??
    reads[reads.length - 1];
  return { sql: final.sql, result: { run: final.run, correlationId: final.correlationId } };
}

/** Drivers give a large or an exact number as text, and a statement can write one as money or in groups of three. */
const NUMBER = /^(-?)(?:\p{Sc}\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/u;

function numberOf(cell: unknown): number | null {
  if (typeof cell === "number" || typeof cell === "bigint") return Number(cell);
  const written = typeof cell === "string" ? NUMBER.exec(cell.trim()) : null;
  if (written === null) return null;
  const [, sign, digits, fraction = ""] = written;
  return Number(`${sign}${digits.replaceAll(",", "")}${fraction}`);
}

function sameCell(cell: unknown, right: unknown, within: number | undefined): boolean {
  if (typeof right !== "number") return cell === right;
  const value = numberOf(cell);
  if (value === null) return false;
  return within === undefined ? value === right : Math.abs(value - right) < within;
}

/** The columns of `rows` that no column of `reading` explains, or null where the rows are not that reading. */
function unknownColumns(rows: Rows, reading: RightReading): number[] | null {
  if (rows.length < reading.atLeast || rows.length > reading.rows.length) return null;
  const width = rows[0].length;
  const right = reading.rows.slice(0, rows.length);
  const positions = Array.from({ length: width }, (_, position) => position);

  for (const naming of positions) {
    const paired = right.map((row) => rows.find((read) => sameCell(read[naming], row[0], undefined)));
    // Every right name is found, and there are as many rows as names, so no row is left over or stands twice.
    if (paired.some((row) => row === undefined)) continue;
    const free = new Set(positions.filter((position) => position !== naming));
    let isLeftOut = false;
    const missing = reading.columns.slice(1).some(({ needed, within }, index) => {
      const found = [...free].find((position) =>
        right.every((row, line) => sameCell(paired[line]?.[position], row[index + 1], within)),
      );
      if (found !== undefined) free.delete(found);
      else if (needed === "if-several-rows" && rows.length === 1) isLeftOut = true;
      else return needed !== false;
      return false;
    });
    // A number that nothing explains may be the amount that was asked for, and then it is a wrong one.
    const holdsNumber = [...free].some((position) => numberOf(rows[0][position]) !== null);
    if (!missing && !(isLeftOut && holdsNumber)) return [...free];
  }
  return null;
}

export interface RowsVerdict {
  readonly ok: boolean;
  /** The right reading the rows are. */
  readonly reading?: string;
  /** Positions of the columns that this reading does not explain, counted from 0. */
  readonly unknown: readonly number[];
}

/** Compares rows with the right readings as sets, whatever the names and the order of the columns. */
export function judgeRows(rows: Rows, readings: readonly RightReading[]): RowsVerdict {
  const matches = readings.flatMap((reading) => {
    const unknown = unknownColumns(rows, reading);
    return unknown === null ? [] : [{ ok: true, reading: reading.name, unknown }];
  });
  return matches.sort((a, b) => a.unknown.length - b.unknown.length)[0] ?? { ok: false, unknown: [] };
}

/** Whether a plan was read; the detail is the statement it belongs to, the last one where there are several. */
export function judgePlan(run: JudgedRun): Check {
  const plan = completedStatements(run).findLast(({ isPlan }) => isPlan);
  return { name: "plan", ok: plan !== undefined, detail: plan?.sql ?? "no plan was read" };
}

/** Whether a reading of the server was taken. A query of a table is none, whatever table it is. */
export function judgeReading({ events }: JudgedRun): Check {
  const taken = events.filter(
    ({ kind, artifact }) =>
      artifact !== undefined &&
      (kind === "declared-evidence" || (kind === "tool-completed" && artifact.operationId === OPERATIONS_READING)),
  ).length;
  return { name: "reading", ok: taken > 0, detail: `${taken} readings were taken` };
}

/** Whether a question that only suggests ran nothing. A call that was refused was made all the same. */
export function judgeNothingRun({ permission, events }: JudgedRun): Check {
  const calls = events.filter(({ kind }) => kind === "tool-invoked" || kind === "tool-completed").length;
  const name = "nothing-run";
  if (permission !== "suggest-only") {
    return { name, ok: false, detail: `the question was asked with the permission ${permission ?? "(none)"}` };
  }
  return { name, ok: calls === 0, detail: calls === 0 ? "no call was made" : `${calls} entries of calls` };
}

/**
 * What the person reads as the answer. A closing statement is one only where the question suggests: any other run that
 * has nothing else ended without an answer, and Studio keeps what it said last there.
 */
function answerOf({ permission, events }: JudgedRun): { readonly text?: string; readonly saidLast?: string } {
  const answer = events.findLast(({ kind }) => kind === "run-finished")?.answerText;
  const claims = events.findLast(({ kind }) => kind === "report-composed")?.claims?.map(({ claim }) => claim);
  const closing = events.findLast(({ kind }) => kind === "closing-statement")?.text;
  const text = answer ?? claims?.join("\n") ?? (permission === "suggest-only" ? closing : undefined);
  return text === undefined ? { saidLast: closing } : { text };
}

export interface Judgement {
  /** A run that does not count is neither a pass nor a failure. */
  readonly counts: Check;
  /** The task passes only when all of these hold and a person agrees with `toRead`. */
  readonly checks: readonly Check[];
  readonly toRead: readonly string[];
}

export interface ToJudge {
  readonly task: KeyTask;
  readonly database: string;
  readonly served: Served;
  /** The conversation up to the judged run, which is the last. */
  readonly runs: readonly JudgedRun[];
  /** What `statementToRunAgain` gave when it was executed again, read-only. */
  readonly again?: { readonly rows: Rows } | { readonly error: string };
}

export function judge({ task, database, served, runs, again }: ToJudge): Judgement {
  const run = runs.at(-1);
  if (run === undefined) throw new Error(`${task.id}: no run to judge`);
  const answer = task.databases[database];
  if (answer === undefined) throw new Error(`${task.id}: the key does not ask it on ${database}`);

  const checks: Check[] = [];
  const { text, saidLast } = answerOf(run);
  const toRead = [
    `Text: ${text ?? (saidLast === undefined ? "(none)" : `(no answer; the last it said: ${saidLast})`)}`,
  ];
  const ending = judgeEnding(run);
  const { reason } = run.events.findLast(({ kind }) => kind === "run-finished") ?? {};
  // A run that was cut off can hold the right rows and has not answered.
  if (text === undefined || reason !== undefined) {
    checks.push({
      name: "answer",
      ok: false,
      detail: reason === undefined ? "the run ended without an answer" : ending.detail,
    });
  }

  if (task.passes === "plan") {
    const plan = judgePlan(run);
    checks.push(plan);
    if (plan.ok) toRead.push(`Plan of: ${plan.detail}`);
  }
  if (task.passes === "reading") checks.push(judgeReading(run));
  if (task.passes === "suggestion") checks.push(judgeNothingRun(run));

  const { readings } = answer;
  if (readings !== undefined) {
    const statement = statementToRunAgain(runs);
    if (statement === null) {
      if (task.follows === undefined) {
        checks.push({ name: "statement", ok: false, detail: "the run holds no statement to run again" });
      } else
        toRead.push("This answer read nothing itself, so no rows were judged. Compare it with the earlier results.");
    } else if (again === undefined) {
      throw new Error(`${task.id}: run its statement again and hand over the rows`);
    } else if ("error" in again) {
      checks.push({ name: "statement", ok: false, detail: `the statement did not run again: ${again.error}` });
    } else {
      const { ok, reading, unknown } = judgeRows(again.rows, readings);
      checks.push({ name: "rows", ok, detail: reading ?? `${again.rows.length} rows are no right answer of the key` });
      const says = readings.find(({ name }) => name === reading)?.says;
      if (says !== undefined) toRead.push(says);
      for (const position of unknown) {
        toRead.push(`Column ${position + 1} of the rows is in no right answer of the key. Read it.`);
      }
    }
    if (statement !== null) toRead.push(`Statement: ${statement.sql}`);
  }

  return {
    counts: ending.ok ? judgeServed(run, served) : ending,
    checks,
    toRead: [...toRead, ...answer.reader],
  };
}
