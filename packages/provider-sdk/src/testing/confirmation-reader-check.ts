/**
 * The author-time check of a package's confirmation reader, the function a statement language stated as data names at
 * `/statementLanguageData/confirmation/function`. Studio calls that reader synchronously in its own process, with no
 * worker and no timeout, for every statement a run or an analysis reads, handing it a text of at most the language's
 * `confirmation.maxTextBytes` and never more than `CONFIRMATION_TEXT_MAX_BYTES` UTF-8 bytes: a reader that throws,
 * answers outside its form, names an operation its language does not declare, or takes long misleads or blocks every
 * statement of the language. So a package's tests hold its reader to this check before it ships, as they hold its
 * request reader to `checkRequestReader`.
 *
 * `confirmationReaderCorpus` builds the statements the check reads with the request reader check's generator, from
 * the author's seeds and tokens, with the bound in UTF-8 bytes: each token and seed is pumped to the language's own
 * bound, the largest text Studio hands the reader, and every text is cut at a code point boundary. The pumped texts
 * hold about (tokens + seeds) x 1.5 x the bound of text, more than a child's heap at a bound of 1 MiB, so
 * `checkConfirmationReader` never holds them together: it builds each pumped text when it reads it and keeps only its
 * verdict.
 *
 * The check reads each statement twice, forward and then in reverse order, reading each answer as Studio's host does:
 * a throw, a throw inside the answer's check, which only a Proxy's trap can raise, is `threw`; a Proxy, a promise, its
 * rejection handled so it never ends the process, and any answer off the `confirmation-reading` form
 * (`checkFunctionAnswer`) are `wrong-form`; an operation outside the language's declared `confirmation.operations` is
 * `undeclared-operation`; one statement answered two ways is `changed`; and a call that stays over its budget on each
 * of five more calls is `over-budget`. The check is a corpus, not a proof: a statement outside it can still take longer.
 *
 * The budget is linear in the text: `CONFIRMATION_READER_BUDGET_MS_PER_KIB` milliseconds for each KiB of its UTF-8
 * bytes, and never less than `CONFIRMATION_READER_BUDGET_FLOOR_MS`. The rate holds the slowest reader Studio's own
 * engines hold, measured on 2026-12-03 under Node 24 at 0.52 ms per KiB on a 1 MiB statement (534 ms, 0.23 s under
 * Bun) and growing with the text from 0.18 ms per KiB at 64 KiB, with a margin of about four for slower runners, while
 * a reader that is quadratic in its text, loops or allocates without bound fails it by far.
 *
 * A reader that never returns makes `checkConfirmationReader` never return, and one that allocates without bound makes
 * it grow without bound, so the check is run in a bounded child: `runConfirmationReaderCheck` spawns Node under a heap
 * limit and a time limit on a module the caller bundled, as `runRequestReaderCheck` does, with the same runner. A
 * package runs it in its own tests: one bundles, with `Bun.build({ target: "node" })`, a module that imports
 * `checkConfirmationReader` and the package's reader and prints the report as its last line of standard output, and
 * runs it with a heap above the reader's working set at the bound and a time limit above the check's time. Measured on
 * 2026-12-03 at a 1 MiB bound: the heaviest reader Studio's own engines hold needs more than 320 MiB of heap (it
 * passed at 384) and its corpus about a minute, a lighter one fits 256 MiB in under half a minute.
 */
import { types } from "node:util";
import { CONFIRMATION_TEXT_MAX_BYTES, type ConfirmationReading, checkFunctionAnswer } from "../calls/functions";
import { utf8Length } from "../calls/results";
import {
  type CorpusEntry,
  type CorpusMeasure,
  corpusText,
  type ReaderCheckRun,
  type RequestReaderCorpusOptions,
  type RequestReaderRunOptions,
  readerCorpusEntries,
  runReaderCheckChild,
} from "./request-reader-check";

/** The milliseconds one reading may take for each KiB of its text's UTF-8 bytes, settled over five more calls. */
export const CONFIRMATION_READER_BUDGET_MS_PER_KIB = 2;

/** The fewest milliseconds a reading may take whatever its length: the request reader's budget. */
export const CONFIRMATION_READER_BUDGET_FLOOR_MS = 5;

/** The slot of a confirmation reader in the function table. */
const READER_SLOT = "/statementLanguageData/confirmation/function";

/** How many more times a call over its budget is timed before the least of those times is read as its own. */
const RETIMES = 5;

/** What the corpus is built from. */
export interface ConfirmationReaderCorpusOptions extends Omit<RequestReaderCorpusOptions, "maxCharacters"> {
  /**
   * The language's declared `confirmation.maxTextBytes`, null where it declares none: the corpus is bound by it, and
   * never past `CONFIRMATION_TEXT_MAX_BYTES`, as Studio bounds what it hands the reader.
   */
  readonly maxTextBytes: number | null;
}

/** What the check reads besides the corpus's options. */
export interface ConfirmationReaderCheckOptions extends ConfirmationReaderCorpusOptions {
  /** The operations the language declares its reader names, `confirmation.operations`. */
  readonly operations: readonly string[];
  /**
   * The milliseconds a reading may take for each KiB of its text, a finite positive number;
   * `CONFIRMATION_READER_BUDGET_MS_PER_KIB` where absent.
   */
  readonly budgetMsPerKiB?: number;
}

/**
 * Why a reader fails the check: it threw; it answered outside the slot's form; it named an operation its language does
 * not declare; it answered one statement two ways; or a call stayed over its budget on each of five more calls.
 */
export type ConfirmationReaderFindingKind = "threw" | "wrong-form" | "undeclared-operation" | "changed" | "over-budget";

/** One finding, and the statement it was found on. */
export interface ConfirmationReaderFinding {
  readonly kind: ConfirmationReaderFindingKind;
  readonly text: string;
}

/** What the check found, at most one finding of each kind, on the first statement that showed it. */
export interface ConfirmationReaderReport {
  readonly findings: readonly ConfirmationReaderFinding[];
  /** How many statements the corpus held. */
  readonly inputs: number;
  /** The longest settled time of any reading, in milliseconds. */
  readonly worstSettledMs: number;
  /** The largest share of its own budget any reading's settled time took: under 1 where every reading is in budget. */
  readonly worstBudgetShare: number;
}

/** A statement's measure: its UTF-8 bytes, a lone surrogate as three, cut at a code point boundary. */
const UTF8_BYTES: CorpusMeasure = Object.freeze({
  bound: "bound in UTF-8 bytes",
  size: utf8Length,
  cut: (text: string, bound: number): string => {
    let bytes = 0;
    let index = 0;
    while (index < text.length) {
      const unit = text.charCodeAt(index);
      const pair = unit >= 0xd800 && unit <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00;
      const size = unit < 0x80 ? 1 : unit < 0x800 ? 2 : pair ? 4 : 3;
      if (bytes + size > bound) break;
      bytes += size;
      index += pair ? 2 : 1;
    }
    return text.slice(0, index);
  },
});

/** The corpus's entries and their bound, `maxTextBytes` refused by a `RangeError` where it is neither null nor a positive integer. */
function entriesOf(options: ConfirmationReaderCorpusOptions): readonly CorpusEntry[] {
  const declared = options.maxTextBytes;
  if (declared !== null && (!Number.isInteger(declared) || declared < 1)) {
    throw new RangeError("The corpus's maxTextBytes is neither null nor a positive integer");
  }
  const bound = Math.min(declared ?? CONFIRMATION_TEXT_MAX_BYTES, CONFIRMATION_TEXT_MAX_BYTES);
  return readerCorpusEntries(options, bound, UTF8_BYTES);
}

/**
 * The corpus `options` builds, every text built: the seeds; each token and each seed pumped to the bound and to half
 * of it; `randomTexts` statements of one to eight random tokens joined by nothing or a space; and `mutatedSeeds` seeds
 * each changed by one to three inserts, deletes or swaps of neighbours; each at most the bound in UTF-8 bytes, cut at a
 * code point boundary. The bound is `maxTextBytes`, and `CONFIRMATION_TEXT_MAX_BYTES` where it is null or larger. The
 * pumped texts alone hold about (tokens + seeds) x 1.5 x the bound of text, so this list is for a small bound;
 * `checkConfirmationReader` builds them one at a time. The same options build the same corpus. `maxTextBytes` neither
 * null nor a positive integer, an empty token or seed, or a seed longer than the bound, is refused by a `RangeError`.
 */
export function confirmationReaderCorpus(options: ConfirmationReaderCorpusOptions): readonly string[] {
  return entriesOf(options).map((entry) => corpusText(entry, UTF8_BYTES));
}

/** One reading as the check compares it: what the reader answered, held to the slot's form, or that it threw. */
type Verdict =
  | { readonly kind: "threw" }
  | { readonly kind: "wrong-form" }
  | { readonly kind: "read"; readonly reading: ConfirmationReading };

/**
 * Gives a native promise a rejection handler that does nothing, so a rejection never ends the check's process, as
 * Studio's host does; a promise of another kind is left as it is, since attaching a handler would run its own code.
 */
function settleIgnored(answer: unknown): void {
  if (!(answer instanceof Promise)) return;
  if (Object.getPrototypeOf(answer) !== Promise.prototype || Object.hasOwn(answer, "constructor")) return;
  // The promise `then` answers settles by the handler, so nothing is left to await.
  void Reflect.apply(Promise.prototype.then, answer, [undefined, () => undefined]);
}

/** `reader`'s verdict on `text`, read as Studio's host reads it, and how many milliseconds the call took. */
function read(reader: (text: string) => unknown, text: string): { verdict: Verdict; ms: number } {
  const start = performance.now();
  let answer: unknown;
  try {
    answer = Reflect.apply(reader, undefined, [text]);
  } catch {
    return { verdict: { kind: "threw" }, ms: performance.now() - start };
  }
  const ms = performance.now() - start;
  if (typeof answer === "object" && answer !== null && types.isProxy(answer)) {
    return { verdict: { kind: "wrong-form" }, ms };
  }
  settleIgnored(answer);
  try {
    const held = checkFunctionAnswer(READER_SLOT, answer, [text]);
    return { verdict: held.kind === "read" ? { kind: "read", reading: held.answer } : { kind: "wrong-form" }, ms };
  } catch {
    // The check throws only where a Proxy inside the answer runs the reader's own trap.
    return { verdict: { kind: "threw" }, ms };
  }
}

/** Whether two verdicts are one answer. */
function sameVerdict(a: Verdict, b: Verdict): boolean {
  if (a.kind !== "read" || b.kind !== "read") return a.kind === b.kind;
  return JSON.stringify(a.reading) === JSON.stringify(b.reading);
}

/**
 * `reader` checked over the corpus `options` builds, each pumped text built when it is read and dropped after: each
 * statement read forward and then in reverse order, a finding for each kind on the first statement that shows it, the
 * longest settled time and the largest share of its budget any reading took. A reading's budget is `budgetMsPerKiB`
 * for each KiB of its text's UTF-8 bytes, and never less than `CONFIRMATION_READER_BUDGET_FLOOR_MS`. A call over its
 * budget is timed five more times and the least of the six times is its settled time, so one pause of the runtime is
 * not a finding. A `budgetMsPerKiB` that is not a finite positive number, which would turn the budget off, is refused
 * by a `RangeError`, as the corpus's options are. Synchronous, and it never returns where the reader never does: run
 * it in a bounded child (`runConfirmationReaderCheck`).
 */
export function checkConfirmationReader(
  reader: (text: string) => unknown,
  options: ConfirmationReaderCheckOptions,
): ConfirmationReaderReport {
  const entries = entriesOf(options);
  const rate = options.budgetMsPerKiB ?? CONFIRMATION_READER_BUDGET_MS_PER_KIB;
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError("The check's budgetMsPerKiB is not a finite positive number");
  }
  const findings = new Map<ConfirmationReaderFindingKind, string>();
  const find = (kind: ConfirmationReaderFindingKind, text: string): void => {
    if (!findings.has(kind)) findings.set(kind, text);
  };
  let worstSettledMs = 0;
  let worstBudgetShare = 0;
  const settled = (text: string): Verdict => {
    const budget = Math.max(CONFIRMATION_READER_BUDGET_FLOOR_MS, (rate * utf8Length(text)) / 1024);
    const first = read(reader, text);
    let least = first.ms;
    for (let retime = 0; least > budget && retime < RETIMES; retime += 1)
      least = Math.min(least, read(reader, text).ms);
    if (least > budget) find("over-budget", text);
    worstSettledMs = Math.max(worstSettledMs, least);
    worstBudgetShare = Math.max(worstBudgetShare, least / budget);
    return first.verdict;
  };
  const forward = entries.map((entry) => settled(corpusText(entry, UTF8_BYTES)));
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const text = corpusText(entries[index] as CorpusEntry, UTF8_BYTES);
    const first = forward[index] as Verdict;
    if (!sameVerdict(first, settled(text))) find("changed", text);
    if (first.kind === "threw") find("threw", text);
    else if (first.kind === "wrong-form") find("wrong-form", text);
    else if (
      first.reading.kind === "operations" &&
      !first.reading.operations.every((name) => options.operations.includes(name))
    ) {
      find("undeclared-operation", text);
    }
  }
  return {
    findings: [...findings].map(([kind, text]) => ({ kind, text })),
    inputs: entries.length,
    worstSettledMs,
    worstBudgetShare,
  };
}

/**
 * How the check's child is run: the request reader check's options, its module running `checkConfirmationReader` and
 * printing its report as JSON on the last line of its standard output.
 */
export type ConfirmationReaderRunOptions = RequestReaderRunOptions;

/** How the check's child ended: with its report, or killed by its time limit or ended otherwise. */
export type ConfirmationReaderRun = ReaderCheckRun<ConfirmationReaderReport>;

/**
 * Runs the confirmation reader check's module in a Node child under `--max-old-space-size` and a time limit, with the
 * request reader check's runner (`runRequestReaderCheck`): the report on the child's last line of standard output, or
 * `timeout` where the time limit killed it and `exit` where it ended otherwise, its heap limit among them.
 */
export function runConfirmationReaderCheck(options: ConfirmationReaderRunOptions): ConfirmationReaderRun {
  return runReaderCheckChild<ConfirmationReaderReport>(options);
}
