/**
 * What the driver of measurement protocol 2 (#3893, `agent-model-protocol.ts`) knows without a Studio: which question
 * comes next, the file a person reads, the verdicts in it and the table. Nothing here reads or writes.
 */
import {
  PROTOCOL_2_MOST_RUNS,
  PROTOCOL_2_PASSES_IN_A_ROW,
  PROTOCOL_2_TASKS,
} from "../src/lib/agent/model-tuning/schema";
import { judge, type Judgement, type JudgedRun, type KeyTask } from "./agent-model-judge";

/** A task of the key with what asking it needs. */
export interface AskedTask extends KeyTask {
  readonly question: string;
  readonly permission: string;
  /** The task whose conversation this one continues. */
  readonly follows?: string;
  /** The text of the editor tab that goes with the question. */
  readonly attachment?: string;
}

export interface ProtocolKey {
  readonly protocol: number;
  readonly contextWindow: number;
  /** The connection of Studio that each database is, unless the command line names another. */
  readonly connections: Readonly<Record<string, string>>;
  readonly tasks: readonly AskedTask[];
}

/** One question as it is kept: from the moment it was asked, and whole once its answer ended. */
export interface KeptRun {
  /** Counts the questions of a measurement from 1, in the order they were asked. */
  readonly number: number;
  readonly task: string;
  readonly database: string;
  /** A follow-up has the round of the question it continues. */
  readonly round: number;
  readonly runId: string;
  readonly askedAt: string;
  readonly ended?: {
    /** The answer of `GET /api/agent/runs/[runId]`, as it came. */
    readonly report: { readonly record: JudgedRun };
    readonly seconds: number;
    /** The last model turn that wrote text, where one did. */
    readonly turns?: number;
    /** The rows of every result of the run, which Studio holds for an hour only. */
    readonly results: readonly { readonly correlationId: string; readonly answer: unknown }[];
    /** What its final statement gave when it was executed again. */
    readonly again?: { readonly rows: readonly (readonly unknown[])[] } | { readonly error: string };
  };
}

export type Verdict =
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly why: string }
  /** The rows are right in a form that the key does not foresee. */
  | { readonly kind: "overrule"; readonly why: string };

/** The verdicts of a person, by the number of the run. */
export type Verdicts = ReadonlyMap<number, Verdict>;

export type Outcome = "passed" | "failed" | "not counted";

const pairOf = ({ task, database }: Pick<KeptRun, "task" | "database">): string => `${task} on ${database}`;

export function taskOf(key: ProtocolKey, id: string): AskedTask {
  const task = key.tasks.find((each) => each.id === id);
  if (task === undefined) throw new Error(`The key has no task ${id}.`);
  return task;
}

/** The run whose conversation `run` continues, or none. */
export function baseOf(key: ProtocolKey, runs: readonly KeptRun[], run: Omit<KeptRun, "runId">): KeptRun | undefined {
  const { follows } = taskOf(key, run.task);
  return runs.find(({ task, database, round }) => task === follows && database === run.database && round === run.round);
}

/** What the judge says about a run that ended. */
export function judgementOf(
  key: ProtocolKey,
  contextWindow: number,
  runs: readonly KeptRun[],
  run: KeptRun,
): Judgement {
  if (run.ended === undefined) throw new Error(`Run ${run.number} has not ended.`);
  const base = baseOf(key, runs, run);
  return judge({
    task: taskOf(key, run.task),
    database: run.database,
    contextWindow,
    runs: [...(base?.ended === undefined ? [] : [base.ended.report.record]), run.ended.report.record],
    again: run.ended.again,
  });
}

/** How a run counts. Until a person has read it, the judge alone decides. */
export function outcomeOf(judgement: Judgement, verdict: Verdict | undefined): Outcome {
  if (!judgement.counts.ok) return "not counted";
  const failed = judgement.checks.filter(({ ok }) => !ok);
  if (verdict?.kind === "fail") return "failed";
  if (verdict?.kind === "overrule") return failed.every(({ name }) => name === "rows") ? "passed" : "failed";
  return failed.length === 0 ? "passed" : "failed";
}

/** The runs with their outcomes. A follow-up on a question that failed is not judged. */
export function outcomesOf(
  key: ProtocolKey,
  contextWindow: number,
  runs: readonly KeptRun[],
  verdicts: Verdicts,
): ReadonlyMap<number, Outcome> {
  const outcomes = new Map<number, Outcome>();
  for (const run of runs) {
    if (run.ended === undefined) continue;
    const base = baseOf(key, runs, run);
    const own = outcomeOf(judgementOf(key, contextWindow, runs, run), verdicts.get(run.number));
    const follows = base === undefined || outcomes.get(base.number) === "passed";
    outcomes.set(run.number, follows ? own : "not counted");
  }
  return outcomes;
}

export interface Tally {
  readonly runs: number;
  readonly passed: number;
  readonly inARow: number;
}

/** The numbers of one task, as a profile states them. */
export function tallyOf(pair: string, runs: readonly KeptRun[], outcomes: ReadonlyMap<number, Outcome>): Tally {
  const counted = runs
    .filter((run) => pairOf(run) === pair)
    .map(({ number }) => outcomes.get(number))
    .filter((outcome) => outcome === "passed" || outcome === "failed");
  let row = 0;
  let inARow = 0;
  for (const outcome of counted) {
    row = outcome === "passed" ? row + 1 : 0;
    inARow = Math.max(inARow, row);
  }
  return { runs: counted.length, passed: counted.filter((outcome) => outcome === "passed").length, inARow };
}

const isFinished = ({ runs, inARow }: Tally): boolean =>
  inARow >= PROTOCOL_2_PASSES_IN_A_ROW || runs >= PROTOCOL_2_MOST_RUNS;

export interface NextQuestion {
  readonly number: number;
  readonly task: string;
  readonly database: string;
  readonly round: number;
  /** The run this one continues. */
  readonly base?: KeptRun;
}

/**
 * The next question of a measurement, or null when every task has five passes in a row or ten runs.
 *
 * A question with a follow-up is asked for both: while either of the two is open it is asked again, up to its own ten
 * runs, and the follow-up only after one that passed.
 */
export function nextQuestion(
  key: ProtocolKey,
  runs: readonly KeptRun[],
  outcomes: ReadonlyMap<number, Outcome>,
  verdicts: Verdicts,
): NextQuestion | null {
  const number = runs.length + 1;
  for (const pair of PROTOCOL_2_TASKS) {
    const [id, database] = pair.split(" on ");
    if (taskOf(key, id).follows !== undefined) continue;
    const further = key.tasks.find((task) => task.follows === id && task.databases[database] !== undefined);
    const own = tallyOf(pair, runs, outcomes);
    const furtherOpen = further !== undefined && !isFinished(tallyOf(`${further.id} on ${database}`, runs, outcomes));

    const last = runs.findLast((run) => pairOf(run) === pair);
    // One that a person has read belongs to an earlier measurement day, and Studio may not hold its conversation.
    const isFresh = last !== undefined && outcomes.get(last.number) === "passed" && !verdicts.has(last.number);
    if (furtherOpen && isFresh && runs.at(-1) === last) {
      return { number, task: further.id, database, round: last.round, base: last };
    }
    if (isFinished(own) && (!furtherOpen || own.runs >= PROTOCOL_2_MOST_RUNS)) continue;
    return { number, task: id, database, round: (last?.round ?? 0) + 1 };
  }
  return null;
}

const ROWS_TO_READ = 40;

const VERDICT_WORDS = "`pass`, `fail: <why>` or `overrule: <why>`";

/** The head of the file a person reads. */
export function readingHead(model: string, contextWindow: number): string {
  return [
    `# ${model} at ${contextWindow.toLocaleString("en-US")} tokens`,
    "",
    `Read each run and write one of ${VERDICT_WORDS} behind its "Verdict:".`,
    "`overrule` is for rows alone: they are right in a form the key does not foresee. Quote the statement in the reason.",
    "Lines that begin with > are the model's or the database's.",
    "",
  ].join("\n");
}

/** Text that is not the driver's own. Quoted, no line of it can be read as a heading or a verdict. */
const quoted = (text: string): string[] => text.split(/\r\n|[\n\r\u2028\u2029]/).map((line) => `> ${line}`.trimEnd());

const cells = (row: readonly unknown[]): string =>
  row.map((cell) => (typeof cell === "string" ? cell : JSON.stringify(cell))).join(" | ");

function rowsToRead(rows: readonly (readonly unknown[])[]): string[] {
  return [
    `${rows.length} rows${rows.length > ROWS_TO_READ ? `, the first ${ROWS_TO_READ} of them` : ""}:`,
    "",
    ...quoted(rows.slice(0, ROWS_TO_READ).map(cells).join("\n")),
    "",
  ];
}

/** What a person reads about one run, with an empty place for the verdict. */
export function readingOf(key: ProtocolKey, contextWindow: number, runs: readonly KeptRun[], run: KeptRun): string {
  const { ended } = run;
  if (ended === undefined) throw new Error(`Run ${run.number} has not ended.`);
  const { counts, checks, toRead } = judgementOf(key, contextWindow, runs, run);
  const { question, attachment, databases } = taskOf(key, run.task);
  const [text, ...points] = toRead;
  const said = [counts, ...checks].map(({ name, ok, detail }) => `${name} ${ok ? "ok" : "NOT OK"}: ${detail}`);
  const { again } = ended;
  // The rows behind a plan or a reading are the only thing its text can be compared with.
  const results = databases[run.database]?.readings === undefined ? ended.results : [];
  return [
    `## ${run.number}. ${pairOf(run)}, round ${run.round}`,
    "",
    "Verdict:",
    "",
    `Question: ${question}${attachment === undefined ? "" : " (with the attached statement of the key)"}`,
    "",
    "The judge:",
    "",
    ...quoted(said.join("\n")),
    "",
    "The answer:",
    "",
    ...quoted(text),
    "",
    ...(again !== undefined && "rows" in again ? rowsToRead(again.rows) : []),
    ...results.flatMap(({ correlationId, answer }) => [
      `Result ${correlationId}:`,
      "",
      ...quoted(JSON.stringify(answer)),
      "",
    ]),
    "To look for:",
    "",
    ...quoted(points.join("\n")),
    "",
    "",
  ].join("\n");
}

/** The numbers of the runs that `text`, the file a person reads, holds a place for. */
export const runsIn = (text: string): number[] =>
  [...text.matchAll(/^## (\d+)\. /gm)].map(([, number]) => Number(number));

/** The verdicts a person wrote. A place left empty is none, and any other word is refused. */
export function verdictsIn(text: string): Verdicts {
  const verdicts = new Map<number, Verdict>();
  let number = 0;
  for (const line of text.split("\n")) {
    const heading = /^## (\d+)\. /.exec(line);
    if (heading !== null) number = Number(heading[1]);
    const written = /^Verdict:(.*)$/.exec(line)?.[1].trim();
    if (written === undefined || written === "") continue;
    const [, kind, why] = /^(pass|fail|overrule)(?::\s*(.+))?$/.exec(written) ?? [];
    if (kind === "pass" && why === undefined) verdicts.set(number, { kind });
    else if ((kind === "fail" || kind === "overrule") && why !== undefined) verdicts.set(number, { kind, why });
    else throw new Error(`Run ${number}: the verdict is one of ${VERDICT_WORDS}, and not "${written}".`);
  }
  return verdicts;
}

/** One run in one line. */
export function lineOf(
  key: ProtocolKey,
  contextWindow: number,
  runs: readonly KeptRun[],
  run: KeptRun,
  outcome: Outcome,
  verdict: Verdict | undefined,
): string {
  const { counts, checks } = judgementOf(key, contextWindow, runs, run);
  const { seconds, turns } = run.ended ?? {};
  const failed = counts.ok ? checks.filter(({ ok }) => !ok) : [counts];
  const why = [
    ...failed.map(({ name, detail }) => `${name}: ${detail}`),
    ...(verdict === undefined ? [] : [verdict.kind === "pass" ? "read" : `${verdict.kind}: ${verdict.why}`]),
  ];
  const base = baseOf(key, runs, run);
  if (outcome === "not counted" && counts.ok) why.push(`run ${base?.number}, which it follows, did not pass`);
  const words = [
    `${run.number}. ${pairOf(run)}, round ${run.round}: ${outcome}`,
    `${seconds} s${turns === undefined ? "" : `, ${turns} turns`}`,
    ...why,
  ];
  return words.join("; ").replace(/\s+/g, " ");
}

/** The middle value, in seconds. */
function median(values: readonly number[]): string {
  if (values.length === 0) return "";
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return String(Math.round((sorted[Math.floor(middle)] + sorted[Math.ceil(middle) - 1]) / 2));
}

/** The table of one model, one line for each of its runs, and the `tasks` of its profile. */
export function tableOf(
  model: { readonly id: string; readonly contextWindow: number; readonly server: string },
  key: ProtocolKey,
  runs: readonly KeptRun[],
  verdicts: Verdicts,
): string {
  const { id, contextWindow, server } = model;
  const outcomes = outcomesOf(key, contextWindow, runs, verdicts);
  const ended = runs.filter((run) => run.ended !== undefined);
  const tallies = PROTOCOL_2_TASKS.map((pair) => [pair, tallyOf(pair, runs, outcomes)] as const);
  const counts = (run: KeptRun): boolean => outcomes.get(run.number) !== "not counted";
  const unread = ended.filter((run) => counts(run) && !verdicts.has(run.number)).length;
  const row = ([pair, tally]: (typeof tallies)[number]): string => {
    const own = ended.filter((run) => pairOf(run) === pair);
    const yes = tally.inARow >= PROTOCOL_2_PASSES_IN_A_ROW;
    const result = yes ? "yes" : tally.runs >= PROTOCOL_2_MOST_RUNS ? "no" : "open";
    const seconds = median(own.filter(counts).flatMap((run) => (run.ended === undefined ? [] : [run.ended.seconds])));
    const { runs: made, passed, inARow } = tally;
    return `| ${pair} | ${result} | ${passed} of ${made} | ${inARow} | ${own.length - made} | ${seconds} |`;
  };
  return [
    `# ${id} at ${contextWindow.toLocaleString("en-US")} tokens on ${server}`,
    "",
    unread === 0
      ? "A person has read every run that counts."
      : `${unread} runs were not read by a person yet. Until then the judge alone decides them.`,
    "",
    "| Task | Five in a row | Passed | Longest row | Not counted | Median seconds |",
    "| --- | --- | --- | --- | --- | --- |",
    ...tallies.map(row),
    "",
    ...ended.map(
      (run) =>
        `- ${lineOf(key, contextWindow, runs, run, outcomes.get(run.number) as Outcome, verdicts.get(run.number))}`,
    ),
    "",
    "The `tasks` of its profile:",
    "",
    "```json",
    JSON.stringify(Object.fromEntries(tallies), null, 2),
    "```",
    "",
  ].join("\n");
}
