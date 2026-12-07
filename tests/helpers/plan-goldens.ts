/**
 * The plan goldens: what every explain format answers today, written once from the unchanged strategies and held while
 * the plan's building, reading and drawing move out of core (#3255).
 *
 * Each format has two files under tests/fixtures/explain/goldens/:
 *
 * - `<format>.json` holds `plans`, the format's cases, and `statements`, what its builder answers for each text of
 *   {@link STATEMENT_CORPUS} in both modes. A case is either `rows`, the rows a plan request answered as the route
 *   answers them (`null` for an answer with no rows member), with `stored`, the value `extractPlan` stores for them, or
 *   `raw`, a stored value handed straight to the drawing; each case also holds `plan`, the neutral plan `toPlan` answers
 *   for its stored value (`null` where it reads none). A statement answer is `{ statement }`, the text the builder
 *   built, or `{ declined }`, the builder's null with the strategy's decline sentence (null where it has none).
 * - `<format>.dom.json` holds, per case, the markup `VisualExplain` draws for the case's plan: `opens`, the label
 *   of the tab it opens on (the markup itself where it shows no tab strip), `tabs`, each tab of its strip by the tab's
 *   label, and `aiPlan`, the plan the AI tab sends to `/api/ai/explain`. An icon is held by its classes alone.
 *
 * A case's input (its name with its `rows` or `raw`) is the file's own: copied once from the literals each format's
 * unit test under tests/unit/lib/explain/ fed `extractPlan` or the reader that drew a stored value, `toRenderModel` then
 * and `toPlan` now (a value JSON cannot carry, such as `undefined`, is not a case), plus four PostgreSQL plans the costed
 * view reads. Everything else is an answer, and
 * `PLAN_GOLDENS=write` rewrites the answers from the code as it is, keeping every input. Without it the tests compare.
 *
 * The files are written with every character outside printable ASCII as a `\u` escape, so no invisible or
 * bidirectional character is ever written literally into the tree; `JSON.parse` reads the escapes back.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { ExplainFormat } from "@/lib/db/types";
import { getExplainStrategy } from "@/lib/explain";
import type { ExplainMode, ExplainStrategy } from "@/lib/explain/types";
import { shippedEngines } from "./shipped-engines";

/** The folder the goldens live in. */
export const GOLDENS_DIRECTORY = path.resolve(import.meta.dir, "..", "fixtures", "explain", "goldens");

/** True when the run rewrites the goldens' answers instead of comparing them. */
export const WRITING_GOLDENS = process.env.PLAN_GOLDENS === "write";

/** What leads a corpus text: nothing, blanks, each comment form an engine grammar reads, a parenthesis, a byte order mark, a semicolon. */
const HEADS = [
  "",
  "  ",
  "-- c\n",
  "--c\n",
  "# c\n",
  "#c\n",
  "/* a */ ",
  "/* a /* b */ ",
  "/* a /* b */ x */ ",
  "/*+ hint */ ",
  "/*! x */ ",
  "// c\n",
  "--\r",
  "-- c\r",
  "(",
  "﻿",
  ";",
  "/**/",
  "-- c\n# d\n/* e */\n",
] as const;

/** The statements behind each head: reads, writes, a writing WITH, two statements, quoted text and other leading words. */
const BODIES = [
  "SELECT 1",
  "select 1",
  "WITH t AS (SELECT 1) SELECT * FROM t",
  "WITH t AS (INSERT INTO p VALUES (1) RETURNING 1) SELECT * FROM t",
  "DELETE FROM t",
  "INSERT INTO t VALUES (1)",
  "VALUES (1)",
  "EXPLAIN SELECT 1",
  "SELECT 1 FORMAT TSV",
  "SELECT * FROM numbers((SELECT nextval(s)))",
  "SELECT SYSTEM$WAIT(5)",
  "CALL p()",
  "SHOW TABLES",
  "TABLE t",
  "SELECT 1; SELECT 2",
  "SELECT 1;",
  "SELECT 'a;b'",
  "BEGIN SELECT 1; END",
] as const;

/** Every head before every body: the texts each format's builder is asked to explain. */
export const STATEMENT_CORPUS: readonly string[] = Object.freeze(
  HEADS.flatMap((head) => BODIES.map((body) => head + body)),
);

/** What a builder answers for one text in one mode. */
export type StatementAnswer = { readonly statement: string } | { readonly declined: string | null };

/** One text of the corpus and the builder's answer in each mode. */
export interface StatementGolden {
  readonly text: string;
  readonly estimate: StatementAnswer;
  readonly analyze: StatementAnswer;
}

/** One case: rows a plan request answered, or a stored value handed straight to the drawing. */
export type PlanCase =
  | {
      readonly name: string;
      readonly rows: readonly Record<string, unknown>[] | null;
      readonly stored?: unknown;
      readonly plan?: unknown;
    }
  | { readonly name: string; readonly raw: unknown; readonly plan?: unknown };

/** A format's golden. */
export interface FormatGolden {
  readonly format: ExplainFormat;
  readonly plans: readonly PlanCase[];
  readonly statements: readonly StatementGolden[];
}

/** One case's drawing: the tab it opens on (or its markup), each tab by its label, and the plan the AI tab sends. */
export interface DrawnCase {
  readonly name: string;
  readonly opens: string;
  readonly tabs: Readonly<Record<string, string>>;
  readonly aiPlan?: unknown;
}

/** A format's markup golden. */
export interface FormatDomGolden {
  readonly format: ExplainFormat;
  readonly cases: readonly DrawnCase[];
}

/** The path of `format`'s golden. */
export function goldenPath(format: ExplainFormat): string {
  return path.join(GOLDENS_DIRECTORY, `${format}.json`);
}

/** The path of `format`'s markup golden. */
export function domGoldenPath(format: ExplainFormat): string {
  return path.join(GOLDENS_DIRECTORY, `${format}.dom.json`);
}

/** `value` as indented JSON with every character outside printable ASCII escaped, and a final newline. */
export function goldenText(value: unknown): string {
  const text = JSON.stringify(value, null, 2).replace(
    /[^\n\x20-\x7e]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${text}\n`;
}

/** The parsed JSON of `file`, or an error naming it. */
export function readGoldenFile<T>(file: string): T {
  if (!existsSync(file)) throw new Error(`${file} is missing: run the golden test with PLAN_GOLDENS=write to write it`);
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** Writes `value` to `file` in the goldens' text form. */
export function writeGoldenFile(file: string, value: unknown): void {
  writeFileSync(file, goldenText(value));
}

/** The strategy of `format`, or an error naming it. */
export function strategyOf(format: ExplainFormat): ExplainStrategy {
  const strategy = getExplainStrategy(format);
  if (strategy === null) throw new Error(`the registry holds no strategy for ${format}`);
  return strategy;
}

/**
 * The statement grammar of the shipped engines that declare `format`, as their primary explain format or as an
 * alternative their session may state, composed by `grammarFromFacts` as the server catalog composes it. Thrown by name:
 * a format no shipped engine declares, a declaring engine with no SQL text, and two declaring engines whose grammar
 * facts differ.
 */
export function grammarOfFormat(format: ExplainFormat): SqlGrammar {
  const declaring = shippedEngines().filter((engine) => {
    const editor = engine.declaration.editor as
      | { explainFormat?: string | null; explainFormatAlternatives?: readonly string[] }
      | undefined;
    return editor?.explainFormat === format || (editor?.explainFormatAlternatives ?? []).includes(format);
  });
  if (declaring.length === 0) throw new Error(`no shipped engine declares the explain format ${format}`);
  const facts = declaring.map((engine) => {
    const sqlText = engine.declaration.sqlText as SqlTextEntry | null | undefined;
    if (!sqlText) throw new Error(`${engine.id} declares the explain format ${format} and states no SQL text`);
    return { id: engine.id, grammar: sqlText.grammar };
  });
  const [first, ...rest] = facts;
  for (const other of rest) {
    if (JSON.stringify(other.grammar) !== JSON.stringify(first.grammar)) {
      throw new Error(`${first.id} and ${other.id} declare the explain format ${format} under different grammars`);
    }
  }
  return grammarFromFacts(first.grammar);
}

/** What `strategy` answers for `text` in `mode` under `grammar`. */
function answerOf(strategy: ExplainStrategy, text: string, mode: ExplainMode, grammar: SqlGrammar): StatementAnswer {
  const built = strategy.buildSql(text, mode, grammar);
  if (built !== null) return { statement: built };
  return { declined: strategy.declineReason?.(text, mode, grammar) ?? null };
}

/** What `format`'s builder answers today for every corpus text, in both modes, under its engines' grammar. */
export function statementGoldens(format: ExplainFormat): StatementGolden[] {
  const strategy = strategyOf(format);
  const grammar = grammarOfFormat(format);
  return STATEMENT_CORPUS.map((text) => ({
    text,
    estimate: answerOf(strategy, text, "estimate", grammar),
    analyze: answerOf(strategy, text, "analyze", grammar),
  }));
}

/** The value `format` stores for `planCase`: what `extractPlan` stores for its rows, or its raw value as handed. */
export function storedValueOf(format: ExplainFormat, planCase: PlanCase): unknown {
  if ("raw" in planCase) return planCase.raw;
  const result = planCase.rows === null ? {} : { rows: [...planCase.rows] };
  return strategyOf(format).extractPlan(result);
}

/** The neutral plan `format`'s strategy answers for `planCase`'s stored value, or null where it reads none. */
export function planValueOf(format: ExplainFormat, planCase: PlanCase): unknown {
  return strategyOf(format).toPlan(storedValueOf(format, planCase));
}

/** `plans` with each rows case's `stored` and every case's `plan` answered by the code as it is, every input kept. */
export function answeredPlans(format: ExplainFormat, plans: readonly PlanCase[]): PlanCase[] {
  return plans.map((planCase) =>
    "raw" in planCase
      ? { name: planCase.name, raw: planCase.raw, plan: planValueOf(format, planCase) }
      : {
          name: planCase.name,
          rows: planCase.rows,
          stored: storedValueOf(format, planCase),
          plan: planValueOf(format, planCase),
        },
  );
}

/** `planCase` without its `plan`: the input and the stored value alone. */
export function withoutPlan(planCase: PlanCase): PlanCase {
  return Object.fromEntries(Object.entries(planCase).filter(([key]) => key !== "plan")) as PlanCase;
}
