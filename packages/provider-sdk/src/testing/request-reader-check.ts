/**
 * The author-time check of a package's request reader, the function a statement language's declared request form names
 * at `/statementLanguageData/agent/request/reader`. Studio calls that reader synchronously in its own process, with no
 * worker and no timeout, for every request its form admits: a reader that throws, answers by anything but the request,
 * or takes long blocks or misleads every agent and MCP read of the language. So a package's tests hold its reader to
 * this check before it ships.
 *
 * `requestReaderCorpus` builds the requests the check reads, from the author's seeds and tokens and a fixed-seed
 * generator written here, so one set of options builds one corpus on every platform. `checkRequestReader` reads each
 * request twice, forward and then in reverse order, and reports a finding where the reader throws, answers outside the
 * slot's form (`checkFunctionAnswer`), refuses by a code its language does not declare, answers one request two ways,
 * or stays over its budget on both readings and on each of five more calls after both passes (`settleReadings`). The
 * check is a corpus, not a proof: a request outside it can still take longer.
 *
 * The budget is linear in the request, as the confirmation reader check's is: `REQUEST_READER_BUDGET_MS_PER_KIB`
 * milliseconds for each KiB of its UTF-8 bytes, and never less than `REQUEST_READER_BUDGET_FLOOR_MS`. A fixed budget
 * failed a reader that is linear in its request on a loaded runner: the slowest package reader measured on 2026-12-03
 * under Node 24 reads its worst request of 4,096 code units in about 1.3 ms, settled (about 0.29 ms per KiB at every
 * length), which the rate's 8 ms holds with a margin of about six for slower runners, while a reader that is quadratic
 * in its request fails it by far.
 *
 * A reader that never returns makes `checkRequestReader` never return, and one that allocates without bound makes it
 * grow without bound, so the check is run in a bounded child: `runRequestReaderCheck` spawns Node under a heap limit and
 * a time limit on a module the caller bundled, which runs `checkRequestReader` and prints its report as its last line
 * of standard output, and answers that report or how the child ended. The SDK reads no `process` and bundles nothing,
 * so the caller names its Node and bundles the module (Node loads no TypeScript source, and Bun's runtime honours no
 * heap limit, measured with Bun 1.4.4).
 *
 * The confirmation reader check (`confirmation-reader-check.ts`) builds its corpus with this generator,
 * `readerCorpusEntries`, settles its times with `settleReadings` and runs its child with this runner,
 * `runReaderCheckChild`.
 */
import { spawnSync } from "node:child_process";
import { checkFunctionAnswer, type RequestReading } from "../calls/functions";
import { utf8Length } from "../calls/results";

/**
 * The milliseconds one reading may take for each KiB of its request's UTF-8 bytes, as `settleReadings` settles it. Twice
 * the confirmation reader check's rate: a request reader runs on a loaded CI runner at three or more times its local
 * cost, and a reader that loops or is quadratic still fails this rate by orders of magnitude.
 */
export const REQUEST_READER_BUDGET_MS_PER_KIB = 4;

/** The fewest milliseconds a reading may take whatever its length. */
export const REQUEST_READER_BUDGET_FLOOR_MS = 5;

/** The slot of a request reader in the function table. */
const READER_SLOT = "/statementLanguageData/agent/request/reader";

/** What the corpus is built from. */
export interface RequestReaderCorpusOptions {
  /** Requests the reader is written for, each one to `maxCharacters` code units, read as written and mutated. */
  readonly seeds: readonly string[];
  /** Pieces of a request, each at least one code unit: pumped alone and joined into random requests. */
  readonly tokens: readonly string[];
  /** The bound of the language's request form, so no request is longer than the reader is ever handed. */
  readonly maxCharacters: number;
  /** The generator's seed; 1 where absent. */
  readonly seed?: number;
  /** How many requests are joined from random tokens; 3,000 where absent. */
  readonly randomTexts?: number;
  /** How many requests are seeds mutated by inserts, deletes and swaps; 3,000 where absent. */
  readonly mutatedSeeds?: number;
}

/** What the check reads besides the corpus's options. */
export interface RequestReaderCheckOptions extends RequestReaderCorpusOptions {
  /** The codes of the refusals the language declares its reader answers, `readerRefusals.answered`. */
  readonly refusalCodes: readonly string[];
  /**
   * The milliseconds a reading may take for each KiB of its request's UTF-8 bytes, a finite positive number;
   * `REQUEST_READER_BUDGET_MS_PER_KIB` where absent.
   */
  readonly budgetMsPerKiB?: number;
}

/**
 * Why a reader fails the check: it threw; it answered outside the slot's form; it refused by a code its language does
 * not declare; it answered one request two ways; or a request stayed over its budget on every reading, as
 * `settleReadings` times it.
 */
export type RequestReaderFindingKind = "threw" | "wrong-form" | "undeclared-refusal" | "changed" | "over-budget";

/** One finding, and the request it was found on. */
export interface RequestReaderFinding {
  readonly kind: RequestReaderFindingKind;
  readonly text: string;
}

/** What the check found, at most one finding of each kind, on the first request that showed it. */
export interface RequestReaderReport {
  readonly findings: readonly RequestReaderFinding[];
  /** How many requests the corpus held. */
  readonly inputs: number;
  /** The longest settled time of any reading, in milliseconds. */
  readonly worstSettledMs: number;
  /** The largest share of its own budget any reading's settled time took: under 1 where every reading is in budget. */
  readonly worstBudgetShare: number;
}

/**
 * A reader check's budget for one text: `rate` milliseconds for each KiB of its UTF-8 bytes, and never less than
 * `floor`. A rate that is not a finite positive number, which would turn the budget off, is refused by a `RangeError`
 * here, before any text is read. The request and the confirmation reader checks both read their budgets through it.
 */
export function readingBudget(rate: number, floor: number): (text: string) => number {
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError("The check's budgetMsPerKiB is not a finite positive number");
  }
  return (text) => Math.max(floor, (rate * utf8Length(text)) / 1024);
}

/**
 * How many rounds `settleReadings` times again every text still over its budget after a check's two passes, before
 * the least of its times is read as its own.
 */
const RETIMES = 5;

/** What `settleReadings` found: the first text whose settled time stays over its budget, and the worst of them all. */
export interface SettledReadings {
  /** The index of the first text in corpus order over its budget on every reading, or -1 where none is. */
  readonly overAt: number;
  /** The longest settled time of any text, in milliseconds. */
  readonly worstSettledMs: number;
  /** The largest share of its own budget any text's settled time took. */
  readonly worstBudgetShare: number;
}

/**
 * The settled time of each text of a reader check's corpus: `least` holds, for each text, the least time of its
 * readings in the check's forward and reverse passes, and `budgets` its budget. After both passes, every text still
 * over its budget is read again by `retime`, which answers the milliseconds of one more reading of the text at that
 * index, in `RETIMES` rounds, each round over every such text in corpus order, and the least of all its times is its
 * settled time. The readings of one text are so spread over the check: a runner stalled for a moment, by other processes
 * on its CPUs or a pause of the runtime, covers the readings of that moment and none of a text's others, where five
 * retimes back to back were covered by one stall together. Measured on 2026-12-11 under Node 24 on one CPU shared with
 * busy loops that ran 0.3 s of each 1.5 s: back to back, 5 of 40 checks of a reader spinning 1.5 ms per KiB, and 10
 * of 20 checks of a shipped package's request reader under `--jitless`, a slower runner's stand-in, found a request
 * over budget that was in it; spread, none of 40 and none of 20 did. A runner loaded for the whole check, as three busy processes
 * on one CPU are, still slows every reading, so no order of readings by a wall clock settles it. A reader over its
 * budget on every reading is still over it. `least` is updated in place.
 */
export function settleReadings(
  least: number[],
  budgets: readonly number[],
  retime: (index: number) => number,
): SettledReadings {
  for (let round = 0; round < RETIMES; round += 1) {
    let over = false;
    for (const [index, budget] of budgets.entries()) {
      const ms = least[index] as number;
      if (ms <= budget) continue;
      over = true;
      least[index] = Math.min(ms, retime(index));
    }
    if (!over) break;
  }
  let overAt = -1;
  let worstSettledMs = 0;
  let worstBudgetShare = 0;
  for (const [index, budget] of budgets.entries()) {
    const ms = least[index] as number;
    if (overAt < 0 && ms > budget) overAt = index;
    worstSettledMs = Math.max(worstSettledMs, ms);
    worstBudgetShare = Math.max(worstBudgetShare, ms / budget);
  }
  return { overAt, worstSettledMs, worstBudgetShare };
}

/** A generator of numbers in [0, 1) from one 32-bit seed (mulberry32), the same sequence on every platform. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `text` repeated until it is `length` code units long, cut there. */
function pumped(text: string, length: number): string {
  return text.repeat(Math.ceil(length / text.length)).slice(0, length);
}

/** Characters a mutation inserts besides those of the seeds and tokens: JSON's own, a NUL, and wide characters. */
const INSERTED = ' {}[]":,\\\u0000é\u{1F600}';

/**
 * One text of a reader check's corpus: the text itself, or a source pumped to `length` units of the corpus's bound,
 * which `corpusText` builds only when it is read, so a check need never hold every pumped text at once.
 */
export type CorpusEntry = string | { readonly source: string; readonly length: number };

/** How a corpus measures its texts against its bound and cuts a text to it. */
export interface CorpusMeasure {
  /** The bound's name in the caller's options, as a refusal names it. */
  readonly bound: string;
  /** The size of `text` in the bound's unit. */
  readonly size: (text: string) => number;
  /** `text` cut to its longest prefix of at most `bound` units of the bound. */
  readonly cut: (text: string, bound: number) => string;
}

/** The text `entry` stands for: itself, or its source pumped to its length in code units and cut by `measure` there. */
export function corpusText(entry: CorpusEntry, measure: CorpusMeasure): string {
  return typeof entry === "string" ? entry : measure.cut(pumped(entry.source, entry.length), entry.length);
}

/**
 * The corpus a reader check builds, its pumped texts as entries `corpusText` builds: the seeds; each token and each
 * seed pumped to `bound` and to half of it; `randomTexts` texts of one to eight random tokens joined by nothing or a
 * space; and `mutatedSeeds` seeds each changed by one to three inserts, deletes or swaps of neighbours; each cut by
 * `measure` to at most `bound`. The same options build the same corpus. A bound that is no positive integer, an empty
 * token or seed, or a seed longer than `bound`, is refused by a `RangeError`: none can be pumped, and the reader is
 * never handed a text past the bound.
 */
export function readerCorpusEntries(
  options: Omit<RequestReaderCorpusOptions, "maxCharacters">,
  bound: number,
  measure: CorpusMeasure,
): readonly CorpusEntry[] {
  const { seeds, tokens } = options;
  if (!Number.isInteger(bound) || bound < 1) {
    throw new RangeError(`The corpus's ${measure.bound} is not a positive integer`);
  }
  for (const [name, list] of [
    ["token", tokens],
    ["seed", seeds],
  ] as const) {
    if (list.some((text) => text.length === 0)) throw new RangeError(`A ${name} of the corpus is empty`);
  }
  if (seeds.some((seed) => measure.size(seed) > bound)) {
    throw new RangeError(`A seed of the corpus is longer than its ${measure.bound}`);
  }
  const random = generator(options.seed ?? 1);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const half = Math.max(1, Math.floor(bound / 2));
  const corpus: CorpusEntry[] = [...seeds];
  for (const source of [...tokens, ...seeds]) corpus.push({ source, length: bound }, { source, length: half });
  if (tokens.length > 0) {
    for (let index = 0; index < (options.randomTexts ?? 3_000); index += 1) {
      const count = 1 + Math.floor(random() * 8);
      const parts = Array.from({ length: count }, () => pick(tokens));
      corpus.push(measure.cut(parts.join(random() < 0.5 ? "" : " "), bound));
    }
  }
  const characters = [...new Set([...seeds.join(""), ...tokens.join(""), ...INSERTED])];
  if (seeds.length > 0) {
    for (let index = 0; index < (options.mutatedSeeds ?? 3_000); index += 1) {
      const text = [...pick(seeds)];
      const mutations = 1 + Math.floor(random() * 3);
      for (let step = 0; step < mutations; step += 1) {
        const at = Math.floor(random() * (text.length + 1));
        const kind = Math.floor(random() * 3);
        if (kind === 0) text.splice(at, 0, pick(characters));
        else if (kind === 1 && text.length > 1) text.splice(Math.min(at, text.length - 1), 1);
        else if (at + 1 < text.length) [text[at], text[at + 1]] = [text[at + 1] as string, text[at] as string];
      }
      corpus.push(measure.cut(text.join(""), bound));
    }
  }
  return corpus;
}

/** A request's measure: its length in UTF-16 code units, as `String.length` counts it, cut there. */
const CODE_UNITS: CorpusMeasure = Object.freeze({
  bound: "maxCharacters",
  size: (text: string) => text.length,
  cut: (text: string, bound: number) => text.slice(0, bound),
});

/**
 * The corpus `options` builds: the seeds; each token and each seed pumped to `maxCharacters` and to half of it;
 * `randomTexts` requests of one to eight random tokens joined by nothing or a space; and `mutatedSeeds` seeds each
 * changed by one to three inserts, deletes or swaps of neighbours; each at most `maxCharacters` code units. The same
 * options build the same corpus. An empty token or seed, or a seed longer than `maxCharacters`, is refused by a
 * `RangeError`: none can be pumped, and the reader is never handed a request past the bound.
 */
export function requestReaderCorpus(options: RequestReaderCorpusOptions): readonly string[] {
  return readerCorpusEntries(options, options.maxCharacters, CODE_UNITS).map((entry) => corpusText(entry, CODE_UNITS));
}

/** One reading as the check compares it: what the reader answered, held to the slot's form, or that it threw. */
type Verdict =
  | { readonly kind: "threw" }
  | { readonly kind: "wrong-form" }
  | { readonly kind: "read"; readonly reading: RequestReading };

/** `reader`'s verdict on `text`, and how many milliseconds the call took. */
function read(reader: (text: string) => unknown, text: string): { verdict: Verdict; ms: number } {
  const start = performance.now();
  let answer: unknown;
  try {
    answer = Reflect.apply(reader, undefined, [text]);
  } catch {
    return { verdict: { kind: "threw" }, ms: performance.now() - start };
  }
  const ms = performance.now() - start;
  const held = checkFunctionAnswer(READER_SLOT, answer, [text]);
  return { verdict: held.kind === "read" ? { kind: "read", reading: held.answer } : { kind: "wrong-form" }, ms };
}

/** Whether two verdicts are one answer. */
function sameVerdict(a: Verdict, b: Verdict): boolean {
  if (a.kind !== "read" || b.kind !== "read") return a.kind === b.kind;
  return JSON.stringify(a.reading) === JSON.stringify(b.reading);
}

/**
 * `reader` checked over the corpus `options` builds: each request read forward and then in reverse order, a finding for
 * each kind on the first request that shows it, the longest settled time and the largest share of its budget any
 * reading took. A reading's budget is `budgetMsPerKiB` for each KiB of its request's UTF-8 bytes, and never less than
 * `REQUEST_READER_BUDGET_FLOOR_MS`. A request over its budget on both its readings is timed five more times after both
 * passes, spread as `settleReadings` spreads them, and the least of its times is its settled time, so a stall of the
 * runner is not a finding. A `budgetMsPerKiB` that is not a finite positive
 * number is refused by a `RangeError` before the corpus is built or any request read. Synchronous, and it never returns
 * where the reader never does: run it in a bounded child (`runRequestReaderCheck`).
 */
export function checkRequestReader(
  reader: (text: string) => unknown,
  options: RequestReaderCheckOptions,
): RequestReaderReport {
  const budgetOf = readingBudget(
    options.budgetMsPerKiB ?? REQUEST_READER_BUDGET_MS_PER_KIB,
    REQUEST_READER_BUDGET_FLOOR_MS,
  );
  const corpus = requestReaderCorpus(options);
  const findings = new Map<RequestReaderFindingKind, string>();
  const find = (kind: RequestReaderFindingKind, text: string): void => {
    if (!findings.has(kind)) findings.set(kind, text);
  };
  const least: number[] = [];
  const forward = corpus.map((text) => {
    const first = read(reader, text);
    least.push(first.ms);
    return first.verdict;
  });
  for (let index = corpus.length - 1; index >= 0; index -= 1) {
    const text = corpus[index] as string;
    const first = forward[index] as Verdict;
    const again = read(reader, text);
    least[index] = Math.min(least[index] as number, again.ms);
    if (!sameVerdict(first, again.verdict)) find("changed", text);
    if (first.kind === "threw") find("threw", text);
    else if (first.kind === "wrong-form") find("wrong-form", text);
    else if (!first.reading.admitted && !options.refusalCodes.includes(first.reading.refusal)) {
      find("undeclared-refusal", text);
    }
  }
  const settled = settleReadings(least, corpus.map(budgetOf), (index) => read(reader, corpus[index] as string).ms);
  if (settled.overAt >= 0) find("over-budget", corpus[settled.overAt] as string);
  return {
    findings: [...findings].map(([kind, text]) => ({ kind, text })),
    inputs: corpus.length,
    worstSettledMs: settled.worstSettledMs,
    worstBudgetShare: settled.worstBudgetShare,
  };
}

/** How the check's child is run. */
export interface RequestReaderRunOptions {
  /** The path of the Node binary the child runs under, which the caller finds: the SDK reads no PATH. */
  readonly node: string;
  /**
   * The path of a module Node loads, which the caller bundled: it runs `checkRequestReader` and prints its report as
   * JSON on the last line of its standard output.
   */
  readonly module: string;
  /** The old space the child's heap may use, in MiB. */
  readonly heapLimitMiB: number;
  /** How many milliseconds the child may run before it is killed. */
  readonly timeoutMs: number;
}

/** How a reader check's child ended: with its report, or killed by its time limit or ended otherwise. */
export type ReaderCheckRun<Report> =
  | { readonly kind: "checked"; readonly report: Report }
  | {
      readonly kind: "ended";
      readonly reason: "timeout" | "exit";
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly firstErrorLine: string;
    };

/** How the request reader check's child ended: with its report, or killed by its time limit or ended otherwise. */
export type RequestReaderRun = ReaderCheckRun<RequestReaderReport>;

/**
 * The most bytes the child's standard output and error may each hold: a report quotes at most one text for each kind
 * of finding, a request of 65,536 units or a statement of 1 MiB, each at most six bytes a unit as JSON.
 */
const CHILD_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Runs the check's module in a Node child under `--max-old-space-size` and a time limit, killed by SIGKILL at the limit,
 * and answers the report on its last line of standard output, read with a trailing carriage return removed (Node on
 * Windows ends lines with CRLF), or how it ended: `timeout` where the time limit killed it, reported as `ETIMEDOUT` on
 * every platform, and `exit` where it exited other than 0 or by a signal, its heap limit among them, with the first line
 * of its standard error that names a fatal error, or else its first. A child that cannot be spawned throws its error,
 * and a last line that is no JSON throws a `SyntaxError`. The report is the module's to print, read as `Report` unchecked.
 */
export function runReaderCheckChild<Report>(options: RequestReaderRunOptions): ReaderCheckRun<Report> {
  const child = spawnSync(options.node, [`--max-old-space-size=${options.heapLimitMiB}`, options.module], {
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
    encoding: "utf8",
    maxBuffer: CHILD_OUTPUT_MAX_BYTES,
  });
  const stderr = child.stderr ?? "";
  const lines = stderr.split("\n").map((line) => line.replace(/\r$/, ""));
  const firstErrorLine = lines.find((line) => line.includes("FATAL")) ?? lines.find((line) => line.trim() !== "") ?? "";
  const error = child.error as NodeJS.ErrnoException | undefined;
  if (error?.code === "ETIMEDOUT") {
    return { kind: "ended", reason: "timeout", exitCode: child.status, signal: child.signal, firstErrorLine };
  }
  if (error !== undefined) throw error;
  if (child.status !== 0 || child.signal !== null) {
    return { kind: "ended", reason: "exit", exitCode: child.status, signal: child.signal, firstErrorLine };
  }
  const last =
    (child.stdout ?? "")
      .replace(/\r?\n$/, "")
      .split("\n")
      .at(-1)
      ?.replace(/\r$/, "") ?? "";
  return { kind: "checked", report: JSON.parse(last) as Report };
}

/** Runs the request reader check's module in a bounded Node child, as `runReaderCheckChild` does. */
export function runRequestReaderCheck(options: RequestReaderRunOptions): RequestReaderRun {
  return runReaderCheckChild<RequestReaderReport>(options);
}
