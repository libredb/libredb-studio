/**
 * What the driver of measurement protocol 2 (#3893, `agent-model-protocol.ts`) knows without a Studio: which question
 * comes next, the file a person reads, the verdicts in it and the table. Nothing here reads or writes.
 */
import {
  PROTOCOL_2_MOST_RUNS,
  PROTOCOL_2_QUESTION_OF,
  PROTOCOL_2_TASKS,
  protocol2Result,
} from "../src/lib/agent/model-tuning/schema";
import { judge, type Judgement, type JudgedRun, type KeyTask, type Served } from "./agent-model-judge";

/** A task of the key with what asking it needs. */
export interface AskedTask extends KeyTask {
  readonly question: string;
  readonly permission: string;
  /** The text of the editor tab that goes with the question. */
  readonly attachment?: string;
}

export interface ProtocolKey {
  readonly protocol: number;
  readonly contextWindow: number;
  /** The connection of Studio that each database is, unless the command line names another. */
  readonly connections: Readonly<Record<string, string>>;
  /** The engine of each database, as a connection of Studio names it. */
  readonly engines: Readonly<Record<string, string>>;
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
  /** Why Studio did not hand the first question to this follow-up. It was stopped, has no end here and never counts. */
  readonly refused?: string;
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

/** The conversation up to `run`, which is the last: its question, and every follow-up asked before it on that question. */
export function conversationOf(key: ProtocolKey, runs: readonly KeptRun[], run: KeptRun): KeptRun[] {
  const base = baseOf(key, runs, run);
  if (base === undefined) return [run];
  const before = runs.filter((each) => each.number < run.number && baseOf(key, runs, each) === base);
  return [base, ...before, run];
}

/** What the judge says about a run that ended. */
export function judgementOf(key: ProtocolKey, served: Served, runs: readonly KeptRun[], run: KeptRun): Judgement {
  if (run.ended === undefined) throw new Error(`Run ${run.number} has not ended.`);
  return judge({
    task: taskOf(key, run.task),
    database: run.database,
    served,
    runs: conversationOf(key, runs, run).flatMap(({ ended }) => (ended === undefined ? [] : [ended.report.record])),
    again: run.ended.again,
  });
}

/**
 * How a run counts. Until a person has read it, the judge alone decides. A `fail` also counts a run that the judge
 * leaves out, because not every fault of a model is recorded as one.
 */
export function outcomeOf(judgement: Judgement, verdict: Verdict | undefined): Outcome {
  if (verdict?.kind === "fail") return "failed";
  if (!judgement.counts.ok) return "not counted";
  const failed = judgement.checks.filter(({ ok }) => !ok);
  if (verdict?.kind === "overrule") return failed.every(({ name }) => name === "rows") ? "passed" : "failed";
  return failed.length === 0 ? "passed" : "failed";
}

/**
 * The runs with their outcomes. A follow-up on a question that failed is not judged. One that did not count is asked
 * again, and when a person counts it after all, it is the one that counts: a question has one follow-up. In the same
 * way a question has its first ten runs: one that a person counts late puts the last of them out, with its follow-up.
 */
export function outcomesOf(
  key: ProtocolKey,
  served: Served,
  runs: readonly KeptRun[],
  verdicts: Verdicts,
): ReadonlyMap<number, Outcome> {
  const outcomes = new Map<number, Outcome>();
  const continued = new Set<number>();
  const made = new Map<string, number>();
  for (const run of runs) {
    if (run.refused !== undefined) outcomes.set(run.number, "not counted");
    if (run.ended === undefined) continue;
    const base = baseOf(key, runs, run);
    const own = outcomeOf(judgementOf(key, served, runs, run), verdicts.get(run.number));
    const before = made.get(pairOf(run)) ?? 0;
    const isJudged =
      base === undefined
        ? before < PROTOCOL_2_MOST_RUNS
        : outcomes.get(base.number) === "passed" && !continued.has(base.number);
    outcomes.set(run.number, isJudged ? own : "not counted");
    if (!isJudged || own === "not counted") continue;
    made.set(pairOf(run), before + 1);
    if (base !== undefined) continued.add(base.number);
  }
  return outcomes;
}

export interface Tally {
  readonly runs: number;
  readonly passed: number;
  readonly inARow: number;
  readonly rowAtEnd: number;
}

/** The numbers of one task, as a profile states them. */
export function tallyOf(pair: string, runs: readonly KeptRun[], outcomes: ReadonlyMap<number, Outcome>): Tally {
  const counted = runs
    .filter((run) => pairOf(run) === pair)
    .map(({ number }) => outcomes.get(number))
    .filter((outcome) => outcome === "passed" || outcome === "failed");
  let rowAtEnd = 0;
  let inARow = 0;
  for (const outcome of counted) {
    rowAtEnd = outcome === "passed" ? rowAtEnd + 1 : 0;
    inARow = Math.max(inARow, rowAtEnd);
  }
  return { runs: counted.length, passed: counted.filter((outcome) => outcome === "passed").length, inARow, rowAtEnd };
}

export interface NextQuestion {
  readonly number: number;
  readonly task: string;
  readonly database: string;
  readonly round: number;
  /** The run this one continues. */
  readonly base?: KeptRun;
}

type Tallies = Readonly<Record<(typeof PROTOCOL_2_TASKS)[number], Tally>>;

/** What was asked and counted so far, as the next question and the table both read it. */
interface Standing {
  readonly tallies: Tallies;
  /** The run that its follow-up would continue now: the newest question, also where its follow-up did not count. */
  readonly waiting?: KeptRun;
}

function standingOf(key: ProtocolKey, runs: readonly KeptRun[], outcomes: ReadonlyMap<number, Outcome>): Standing {
  const tallies = Object.fromEntries(
    PROTOCOL_2_TASKS.map((pair) => [pair, tallyOf(pair, runs, outcomes)]),
  ) as unknown as Tallies;
  const newest = runs.at(-1);
  if (newest === undefined) return { tallies };
  const isCounted = ({ number }: KeptRun): boolean => outcomes.get(number) !== "not counted";
  const base = baseOf(key, runs, newest);
  if (base === undefined) return isCounted(newest) ? { tallies, waiting: newest } : { tallies };
  // A follow-up is owed while its question stands as passed, none of its follow-ups counts, and Studio still hands the
  // question over in that conversation.
  const isOwed =
    outcomes.get(base.number) === "passed" &&
    !conversationOf(key, runs, newest)
      .slice(1)
      .some((each) => isCounted(each) || each.refused !== undefined);
  return isOwed ? { tallies, waiting: base } : { tallies };
}

/** Whether the task passed, did not, or is still open. */
function resultOf(pair: (typeof PROTOCOL_2_TASKS)[number], { tallies, waiting }: Standing): "yes" | "no" | "open" {
  const question = PROTOCOL_2_QUESTION_OF[pair];
  return protocol2Result(pair, tallies, waiting !== undefined && question === pairOf(waiting));
}

/**
 * The next question of a measurement, or null when every task has five passes in a row or cannot reach them any more.
 *
 * A question with a follow-up is asked for both: while either of the two can still reach its five it is asked again, up
 * to its own ten runs. The follow-up is asked after each one that counts, also one the judge fails: a person may
 * overrule that, and by then it is too late to ask. A follow-up that did not count is asked again on the same question,
 * which passed: those ten runs are all it has, and a fault of a server must not take one of them. Only where Studio
 * no longer hands that question over is it given up, and a new round is asked.
 */
export function nextQuestion(
  key: ProtocolKey,
  runs: readonly KeptRun[],
  outcomes: ReadonlyMap<number, Outcome>,
): NextQuestion | null {
  const number = runs.length + 1;
  const standing = standingOf(key, runs, outcomes);
  const { waiting } = standing;
  for (const pair of PROTOCOL_2_TASKS) {
    if (PROTOCOL_2_QUESTION_OF[pair] !== undefined) continue;
    const [task, database] = pair.split(" on ");
    const last = runs.findLast((run) => pairOf(run) === pair);
    const further = PROTOCOL_2_TASKS.find((each) => PROTOCOL_2_QUESTION_OF[each] === pair);
    const furtherOpen = further !== undefined && resultOf(further, standing) === "open";
    if (furtherOpen && waiting !== undefined && pairOf(waiting) === pair) {
      return {
        number,
        task: further.split(" on ")[0],
        database,
        round: waiting.round,
        base: waiting,
      };
    }
    if (resultOf(pair, standing) !== "open" && !furtherOpen) continue;
    return { number, task, database, round: (last?.round ?? 0) + 1 };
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
    "`fail` also counts a run that the judge left out, where the fault was the model's.",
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
export function readingOf(key: ProtocolKey, served: Served, runs: readonly KeptRun[], run: KeptRun): string {
  const { ended } = run;
  if (ended === undefined) throw new Error(`Run ${run.number} has not ended.`);
  const { counts, checks, toRead } = judgementOf(key, served, runs, run);
  const { question, attachment, databases } = taskOf(key, run.task);
  const [text, ...points] = toRead;
  const said = [counts, ...checks].map(({ name, ok, detail }) => `${name} ${ok ? "ok" : "NOT OK"}: ${detail}`);
  const { again } = ended;
  // An answer that read nothing itself rests on what was read before it in the conversation.
  const earlier = again === undefined ? conversationOf(key, runs, run).slice(0, -1) : [];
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
    ...earlier.flatMap(({ number, ended: before }, index) => {
      if (before?.again === undefined || !("rows" in before.again)) return [];
      const whose = index === 0 ? "The first result:" : `The result of run ${number}, which was asked before it:`;
      return [whose, "", ...rowsToRead(before.again.rows)];
    }),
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
  served: Served,
  runs: readonly KeptRun[],
  run: KeptRun,
  outcome: Outcome,
  verdict: Verdict | undefined,
): string {
  const head = `${run.number}. ${pairOf(run)}, round ${run.round}: ${outcome}`;
  if (run.refused !== undefined) return `${head}; Studio opened it without the question before it (${run.refused})`;
  const judgement = judgementOf(key, served, runs, run);
  const { counts, checks } = judgement;
  const { seconds, turns } = run.ended ?? {};
  const failed = counts.ok ? checks.filter(({ ok }) => !ok) : [counts];
  const why = [
    ...failed.map(({ name, detail }) => `${name}: ${detail}`),
    ...(verdict === undefined ? [] : [verdict.kind === "pass" ? "read" : `${verdict.kind}: ${verdict.why}`]),
  ];
  const base = baseOf(key, runs, run);
  if (outcome === "not counted" && outcomeOf(judgement, verdict) !== outcome) {
    why.push(
      base === undefined
        ? `the question has its ${PROTOCOL_2_MOST_RUNS} runs without it`
        : `run ${base.number}, which it follows, is not a pass that counts, or has another follow-up that counts`,
    );
  }
  const words = [head, `${seconds} s${turns === undefined ? "" : `, ${turns} turns`}`, ...why];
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
  measured: Served & { readonly server: string },
  key: ProtocolKey,
  runs: readonly KeptRun[],
  verdicts: Verdicts,
): string {
  const { model, contextWindow, server } = measured;
  const outcomes = outcomesOf(key, measured, runs, verdicts);
  const settled = runs.filter((run) => run.ended !== undefined || run.refused !== undefined);
  const standing = standingOf(key, runs, outcomes);
  const counts = (run: KeptRun): boolean => outcomes.get(run.number) !== "not counted";
  const unread = settled.filter((run) => counts(run) && !verdicts.has(run.number)).length;
  const row = (pair: (typeof PROTOCOL_2_TASKS)[number]): string => {
    const tally = standing.tallies[pair];
    const own = settled.filter((run) => pairOf(run) === pair);
    const result = tally.runs === 0 ? "not judged" : resultOf(pair, standing);
    const seconds = median(own.filter(counts).flatMap((run) => (run.ended === undefined ? [] : [run.ended.seconds])));
    const { runs: made, passed, inARow } = tally;
    return `| ${pair} | ${result} | ${passed} of ${made} | ${inARow} | ${own.length - made} | ${seconds} |`;
  };
  return [
    `# ${model} at ${contextWindow.toLocaleString("en-US")} tokens on ${server}`,
    "",
    unread === 0
      ? "A person has read every run that counts."
      : `${unread} runs were not read by a person yet. Until then the judge alone decides them.`,
    "",
    "| Task | Five in a row | Passed | Longest row | Not counted | Median seconds |",
    "| --- | --- | --- | --- | --- | --- |",
    ...PROTOCOL_2_TASKS.map(row),
    "",
    ...settled.map(
      (run) => `- ${lineOf(key, measured, runs, run, outcomes.get(run.number) as Outcome, verdicts.get(run.number))}`,
    ),
    "",
    "The `tasks` of its profile:",
    "",
    "```json",
    JSON.stringify(standing.tallies, null, 2),
    "```",
    "",
  ].join("\n");
}
