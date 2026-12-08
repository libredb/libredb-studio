/**
 * Databend's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * Databend explain strategy answered before the move.
 *
 * `tests/fixtures/plan/databend-text.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Databend strategy tests, each on the function that now answers
 * it: a value Studio's reader was handed directly is carried in the one row Databend answers, its `explain` column.
 * The decline sentences are written below as the literal texts Studio's strategy worded, copied at the move, so every
 * sentence a person reads is held word for word.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, PLAN_DETAIL_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/databend-text.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Databend's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "databend-text";
const PREFIX = "EXPLAIN ";
const MODES: PlanMode[] = ["estimate", "analyze"];

interface StatementGolden {
  readonly text: string;
  readonly estimate: { readonly statement: string } | { readonly declined: string | null };
  readonly analyze: { readonly statement: string } | { readonly declined: string | null };
}
interface PlanCase {
  readonly name: string;
  readonly rows?: unknown;
  readonly raw?: unknown;
  readonly plan: { readonly root: PlanNode; readonly raw: unknown } | null;
}
interface Golden {
  readonly format: string;
  readonly statements: readonly StatementGolden[];
  readonly plans: readonly PlanCase[];
}
const GOLDEN = golden as unknown as Golden;

/** The rows a case hands the renderer: its `rows`, or its `raw` where that is a list; undefined where it holds none. */
function caseRows(planCase: PlanCase): Record<string, unknown>[] | undefined {
  if (Array.isArray(planCase.rows)) return planCase.rows;
  if (Array.isArray(planCase.raw)) return planCase.raw;
  return undefined;
}

/** `rows` as their JSON text reads, frozen, each row too, as Studio hands them; a row that is no record stays one. */
function frozen(rows: readonly unknown[]): readonly Record<string, unknown>[] {
  return Object.freeze((asWritten(rows) as Record<string, unknown>[]).map((row) => Object.freeze(row)));
}

/** `value` as JSON reads it back, so an answer is compared as the golden file holds it. */
function asWritten(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** The one row a value is carried in: Databend's `explain` column, one plan line per row. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ explain: raw }];
}

/**
 * How many of the golden's built texts, in both modes, the SDK's plan statement form refuses as more than one
 * statement.
 */
const REFUSED_BUILT_STATEMENTS = 24;

/** The statement `planStatement` builds, or null where it declines. */
function built(statement: string, mode: PlanMode, grammar: SqlGrammar = GRAMMAR): string | null {
  const answer = planStatement(FORMAT, statement, mode, grammar);
  return "statement" in answer ? answer.statement : null;
}

/** The sentence `planStatement` declines with, or null where it builds or declines with none. */
function reason(statement: string, mode: PlanMode): string | null {
  const answer = planStatement(FORMAT, statement, mode, GRAMMAR);
  return "declined" in answer ? answer.declined : null;
}

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(11);
    const lists = GOLDEN.plans.filter((planCase) => caseRows(planCase) !== undefined);
    expect(lists.length).toBe(9);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(7);
    const others = GOLDEN.plans.filter((planCase) => caseRows(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(1);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(0);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans
        .filter((planCase) => caseRows(planCase) === undefined && !("raw" in planCase))
        .map(({ name }) => name),
    ).toEqual(["stores the rows verbatim and an empty array when there are none (2)"]);
    let builtCount = 0;
    let declined = 0;
    let worded = 0;
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        const answer = held[mode];
        if ("statement" in answer) builtCount++;
        else {
          declined++;
          if (answer.declined !== null) worded++;
        }
      }
    }
    expect([builtCount, declined, worded]).toEqual([216, 468, 44]);
  });

  test("builds or declines every text of the golden in both modes", () => {
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        expect(planStatement(FORMAT, held.text, mode, GRAMMAR), `${mode}: ${held.text}`).toEqual(held[mode]);
      }
    }
  });

  test("draws every case of rows as the golden holds", () => {
    for (const planCase of GOLDEN.plans) {
      const rows = caseRows(planCase);
      if (rows === undefined) continue;
      expect(asWritten(renderPlan(FORMAT, frozen(rows))), planCase.name).toEqual(planCase.plan);
    }
  });

  test("draws every case the golden holds as a value from the one row that carries it", () => {
    for (const planCase of GOLDEN.plans) {
      if (caseRows(planCase) !== undefined || !("raw" in planCase)) continue;
      const drawn = renderPlan(FORMAT, frozen(carried(planCase.raw)));
      if (planCase.plan === null) expect(drawn, planCase.name).toBeNull();
      else expect(asWritten(drawn?.root), planCase.name).toEqual(planCase.plan.root);
    }
  });

  test("every answer the SDK's check of its slot reads is the answer, and a built text of more than one statement is refused", () => {
    const refused: string[] = [];
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        const answer = planStatement(FORMAT, held.text, mode, GRAMMAR);
        const check = checkFunctionAnswer("/editor/plan/statement", answer, [FORMAT, held.text, mode, GRAMMAR]);
        if (check.kind === "read") expect(check.answer).toEqual(answer);
        else refused.push(`${check.refusal}: ${mode}: ${held.text}`);
      }
    }
    // Statements Studio's caller never hands a plan function: it hands only a statement it reads as one SELECT or WITH,
    // and the golden's corpus holds texts of several statements to pin the builder's own reading. Studio refuses each
    // such answer before anything is sent, as it refused the strategy's.
    expect(refused.length).toBe(REFUSED_BUILT_STATEMENTS);
    expect(refused.every((line) => line.startsWith("wrong-form: "))).toBe(true);
    for (const planCase of GOLDEN.plans) {
      const rows = caseRows(planCase);
      if (rows === undefined) continue;
      const handed = frozen(rows);
      const answer = renderPlan(FORMAT, handed);
      const check = checkFunctionAnswer("/editor/plan/render", answer, [FORMAT, handed]);
      expect(check.kind, planCase.name).toBe("read");
      if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(planCase.plan);
    }
  });

  test("no estimate statement holds ANALYZE", () => {
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; Databend's
    // `EXPLAIN ANALYZE` drains the pipeline, and plain `EXPLAIN` is built in both modes.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement.startsWith(PREFIX), held.text).toBe(true);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "Databend's plan functions read the explain format databend-text, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("every built statement is the statement behind EXPLAIN", () => {
    // Bound params ride only on a plan statement that is the statement behind a prefix; Databend's execute honours
    // none (./manifest.test.ts), and the statement asked is never cut, trimmed or wrapped.
    let behind = 0;
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        const statement = built(held.text, mode);
        if (statement === null) continue;
        expect(statement, held.text).toBe(`${PREFIX}${held.text}`);
        behind++;
      }
    }
    expect(behind).toBe(216);
  });
});

/** What every decline sentence ends with: the plan was not asked for. */
const NO_PLAN = "so Studio does not ask Databend for this statement's plan.";
/** The end of the sentences for text Databend reads differently from Studio. */
const UNREADABLE =
  "so Studio cannot check what Databend would run while planning it and does not ask Databend for this statement's plan.";

/** The sentences Studio's strategy worded, copied at the move. */
const SENTENCES = {
  materialized: `This statement names MATERIALIZED, and Databend can run part of a statement with a MATERIALIZED CTE while it plans it, ${NO_PLAN}`,
  pivot: `This statement names PIVOT, and Databend can run part of a statement with a PIVOT while it plans it, ${NO_PLAN}`,
  hint: `This statement has an optimizer hint (/*+ ... */), which Databend reads as code and Studio as a comment, ${UNREADABLE}`,
  stage: `A stage name (@...) in this statement holds a backslash or runs into a comment, a dollar quote or a bracket, which Databend reads as part of the name, ${UNREADABLE}`,
  formFeed: `This statement holds a form feed, which ends a -- comment in Databend but not in Studio's reading, ${UNREADABLE}`,
  taggedDollar: `A dollar-quoted run in this statement is tagged ($name$), which Databend reads as a variable and not a quote, ${UNREADABLE}`,
  unterminated: `A quote or comment in this statement never closes, ${UNREADABLE}`,
  nested: `Databend can run part of a statement with a subquery two or more parentheses deep, where a table function's argument sits while it plans it, ${NO_PLAN}`,
  hintAdvice: "Remove the hint to see the plan.",
  formFeedAdvice: "Remove the form feed to see the plan.",
  taggedDollarAdvice: "Use $$ quoting to see the plan.",
} as const;

/** The sentence for a writer's name, in lower case as the sentence names it. */
function writerSentence(name: string): string {
  return `This statement names ${name}, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, ${NO_PLAN}`;
}

/** The eleven writer names, each with the sentence the strategy worded for it. */
const WRITER_SENTENCES: readonly (readonly [string, string])[] = [
  [
    "nextval",
    "This statement names nextval, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "fuse_amend",
    "This statement names fuse_amend, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "set_cache_capacity",
    "This statement names set_cache_capacity, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "fuse_vacuum2",
    "This statement names fuse_vacuum2, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "fuse_vacuum_temporary_table",
    "This statement names fuse_vacuum_temporary_table, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "fuse_vacuum_drop_aggregating_index",
    "This statement names fuse_vacuum_drop_aggregating_index, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "fuse_vacuum_drop_inverted_index",
    "This statement names fuse_vacuum_drop_inverted_index, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "sync_crash_me",
    "This statement names sync_crash_me, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "async_crash_me",
    "This statement names async_crash_me, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "user_task_cancel_ongoing_executions",
    "This statement names user_task_cancel_ongoing_executions, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
  [
    "task_dependents_enable",
    "This statement names task_dependents_enable, which writes or acts when Databend runs it, and Databend can run part of a statement while it plans it, so Studio does not ask Databend for this statement's plan.",
  ],
];

describe("the decline sentences", () => {
  test("every sentence the function declines with is the one a person read before the move", () => {
    for (const mode of MODES) {
      expect(reason("WITH t AS MATERIALIZED (SELECT 1 AS a) SELECT * FROM t", mode)).toBe(SENTENCES.materialized);
      expect(reason("SELECT * FROM t PIVOT(sum(a) FOR b IN (SELECT b FROM u))", mode)).toBe(SENTENCES.pivot);
      for (const [name, sentence] of WRITER_SENTENCES) {
        expect(writerSentence(name)).toBe(sentence);
        expect(reason(`SELECT * FROM ${name.toUpperCase()}()`, mode), name).toBe(sentence);
      }
      expect(reason("SELECT /*+ SET_VAR(timezone='UTC') */ 1 AS one", mode)).toBe(
        `${SENTENCES.hint} ${SENTENCES.hintAdvice}`,
      );
      expect(reason("SELECT /*+ SET_VAR(timezone='UTC') */ nextval(s)", mode)).toBe(SENTENCES.hint);
      expect(reason("SELECT * FROM @s\\' , numbers((SELECT 1)) --'", mode)).toBe(SENTENCES.stage);
      expect(reason("SELECT * FROM t --\f, numbers((SELECT 1))", mode)).toBe(
        `${SENTENCES.formFeed} ${SENTENCES.formFeedAdvice}`,
      );
      expect(reason("SELECT nextval(s) --\f", mode)).toBe(SENTENCES.formFeed);
      expect(reason("SELECT $a$ x $a$", mode)).toBe(`${SENTENCES.taggedDollar} ${SENTENCES.taggedDollarAdvice}`);
      expect(reason("SELECT $a$ x $a$, nextval(s)", mode)).toBe(SENTENCES.taggedDollar);
      expect(reason("SELECT 'x", mode)).toBe(SENTENCES.unterminated);
    }
    expect(reason("SELECT * FROM numbers((SELECT 1))", "estimate")).toBe(SENTENCES.nested);
  });
});

/**
 * A plan of a filter over a scan of `columns` columns, each name 22 characters, in the shape Databend prints: one row
 * per line in its `explain` column, each node's `output columns:` property listing every column. The names are
 * generated here.
 */
function wideScan(columns: number): Record<string, unknown>[] {
  const names = Array.from({ length: columns }, (_, index) => `column_name_${String(index).padStart(9, "0")}`);
  return [
    "Filter",
    `├── output columns: [${names.map((name, index) => `t.${name} (#${index})`).join(", ")}]`,
    "├── filters: [is_true(t.column_name_000000000 (#0) > 1)]",
    "├── estimated rows: 10.00",
    "└── TableScan",
    "    ├── table: default.default.t",
    `    ├── output columns: [${names.map((name, index) => `${name} (#${index})`).join(", ")}]`,
    "    └── estimated rows: 100.00",
  ].map((explain) => ({ explain }));
}

/** The length of the longest detail of a step tree. */
function longestDetail(node: PlanNode): number {
  return Math.max((node.detail ?? "").length, ...node.children.map(longestDetail));
}

describe("the SDK's bounds", () => {
  test("a scan of 500 columns draws its plan, and the SDK's check reads it", () => {
    // Databend's reader writes a node's properties into its detail, so a wide table's scan carries every column there.
    const handed = frozen(wideScan(500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestDetail(plan.root)).toBe(15_960);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
    if (check.kind === "read") expect(asWritten(check.answer)).toEqual(asWritten(plan));
  });

  test("a detail past the SDK's bound is refused by the SDK's check as over-bound", () => {
    const head = "output columns: ";
    const columns = "c".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1 - head.length);
    const handed = frozen([{ explain: "TableScan" }, { explain: `└── ${head}${columns}` }]);
    const plan = renderPlan(FORMAT, handed);
    expect(plan?.root?.detail?.length).toBe(PLAN_DETAIL_MAX_CHARACTERS + 1);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check).toMatchObject({ kind: "refused", refusal: "over-bound" });
  });
});

/**
 * The names whose mere presence in the code declines both modes: the two binder
 * constructs that execute under plain EXPLAIN, the sequence function, the six table
 * functions that write from a SELECT shape (design 5.6 and 5.7, triage X06), and the
 * four more that a release build registers and that act when read: the two that panic
 * the query on purpose, and the two task functions that cancel task runs or enable
 * dependent tasks.
 */
const DECLINED_NAMES = [
  "MATERIALIZED",
  "PIVOT",
  "nextval",
  "fuse_amend",
  "set_cache_capacity",
  "fuse_vacuum2",
  "fuse_vacuum_temporary_table",
  "fuse_vacuum_drop_aggregating_index",
  "fuse_vacuum_drop_inverted_index",
  "sync_crash_me",
  "async_crash_me",
  "user_task_cancel_ongoing_executions",
  "task_dependents_enable",
];

// Databend v1.2.951-nightly, the local fixture, 2026-10-08, as studio_reader over
// POST /v1/query: `EXPLAIN SELECT number % 3 AS k, count(*) FROM numbers(100) WHERE
// number > 10 GROUP BY k`. One column `explain`, one row per plan line; the M24a shape
// (`AggregateFinal` over `├── output columns: ...`) with the full plan below it.
const GROUP_BY_LINES = [
  "EvalScalar",
  "├── output columns: [COUNT(*) (#2), k (#3)]",
  "├── expressions: [group_item (#1)]",
  "├── estimated rows: 16.67",
  "└── AggregateFinal",
  "    ├── output columns: [COUNT(*) (#2), k (#1)]",
  "    ├── group by: [k]",
  "    ├── aggregate functions: [count()]",
  "    ├── estimated rows: 16.67",
  "    └── AggregatePartial",
  "        ├── group by: [k]",
  "        ├── aggregate functions: [count()]",
  "        ├── estimated rows: 16.67",
  "        └── EvalScalar",
  "            ├── output columns: [k (#1)]",
  "            ├── expressions: [numbers.number (#0) % 3]",
  "            ├── estimated rows: 50.00",
  "            └── Filter",
  "                ├── output columns: [numbers.number (#0)]",
  "                ├── filters: [numbers.number (#0) > 10]",
  "                ├── estimated rows: 50.00",
  "                └── TableScan",
  "                    ├── table: default.system.numbers",
  "                    ├── scan id: 0",
  "                    ├── output columns: [number (#0)]",
  "                    ├── read rows: 100",
  "                    ├── read size: < 1 KiB",
  "                    ├── partitions total: 1",
  "                    ├── partitions scanned: 1",
  "                    ├── push downs: [filters: [numbers.number (#0) > 10], limit: NONE]",
  "                    └── estimated rows: 100.00",
];

// Same fixture and day: `EXPLAIN SELECT a.number FROM numbers(10) a JOIN numbers(5) b ON
// a.number = b.number UNION ALL SELECT 1`, cut to the join's first child. A property can
// carry lines of its own (`build join filters:`), and a node label can carry a
// parenthesised role (`TableScan(Build)`).
const JOIN_LINES = [
  "UnionAll",
  "├── output columns: [number (#3)]",
  "├── estimated rows: 51.00",
  "├── HashJoin",
  "│   ├── join type: INNER",
  "│   ├── build join filters:",
  "│   │   └── filter id:0, build key:b.number (#1), probe targets:[a.number (#0)@scan0], filter type:bloom,inlist,min_max",
  "│   ├── estimated rows: 50.00",
  "│   └── TableScan(Build)",
  "│       ├── table: default.system.numbers",
  "│       └── estimated rows: 5.00",
  "└── EvalScalar",
  "    ├── expressions: [1]",
  "    └── DummyTableScan",
];

const rowsOf = (lines: string[]) => lines.map((explain) => ({ explain }));

function renderTree(lines: string[]): { root: PlanNode; raw: unknown } {
  const model = renderPlan(FORMAT, rowsOf(lines));
  if (!model?.root) throw new Error("expected a tree");
  return { root: model.root, raw: model.raw };
}

describe("the moved cases: buildSql", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
  });

  // C22: ANALYZE drains the pipeline, so neither mode may ask for it.
  test.each(MODES)("%s builds plain EXPLAIN for SELECT 1, never ANALYZE", (mode) => {
    const statement = built("SELECT 1", mode);
    expect(statement).toBe("EXPLAIN SELECT 1");
    expect(statement).not.toMatch(/\bANALY[SZ]E\b/i);
  });

  test.each(MODES)("%s plans a CTE whose body sits at depth 1", (mode) => {
    const sql = "WITH a AS (SELECT 1) SELECT * FROM a";
    expect(built(sql, mode)).toBe(`EXPLAIN ${sql}`);
  });

  test.each(MODES)("%s declines a statement that is not a SELECT, and a comment on its own", (mode) => {
    expect(built("INSERT INTO t VALUES (1)", mode)).toBeNull();
    expect(built("CALL system$set_cache_capacity('x', '1')", mode)).toBeNull();
    expect(built("-- SELECT 1", mode)).toBeNull();
  });

  for (const mode of MODES) {
    test.each(DECLINED_NAMES)(`${mode} declines %s as a word, backtick-quoted and double-quoted`, (name) => {
      expect(built(`SELECT * FROM ${name}()`, mode)).toBeNull();
      expect(built(`SELECT * FROM ${name.toLowerCase()}()`, mode)).toBeNull();
      expect(built(`SELECT * FROM \`${name}\`()`, mode)).toBeNull();
      expect(built(`SELECT * FROM "${name}"()`, mode)).toBeNull();
    });
  }

  test.each(MODES)("%s declines a writer nested in a table-function argument subquery", (mode) => {
    expect(built("SELECT * FROM numbers((SELECT count(*) FROM fuse_vacuum2()))", mode)).toBeNull();
    expect(built("SELECT * FROM numbers(( /* c */ SELECT nextval(s)))", mode)).toBeNull();
  });

  test.each(MODES)("%s declines the MATERIALIZED CTE and PIVOT in their real spellings", (mode) => {
    expect(built("WITH t AS MATERIALIZED (SELECT 1 AS a) SELECT * FROM t", mode)).toBeNull();
    expect(built("SELECT * FROM t PIVOT(sum(a) FOR b IN (SELECT b FROM u))", mode)).toBeNull();
  });

  // A subscript is the statement's own code, so a name inside one is still read.
  test.each(MODES)("%s reads a name inside an array literal", (mode) => {
    expect(built("SELECT [nextval(s)]", mode)).toBeNull();
  });

  test.each(MODES)("%s plans a declined name written inside a string or a comment", (mode) => {
    for (const sql of [
      "SELECT 'fuse_vacuum2()' AS note",
      "SELECT 1 -- nextval(s)\n",
      "SELECT /* PIVOT MATERIALIZED */ 1",
      "SELECT 'it\\'s nextval(s)' AS note",
    ]) {
      expect(built(sql, mode)).toBe(`EXPLAIN ${sql}`);
    }
  });

  test.each(MODES)("%s plans a longer word that only starts with a declined name", (mode) => {
    const sql = "SELECT nextval_count, pivoted FROM t";
    expect(built(sql, mode)).toBe(`EXPLAIN ${sql}`);
  });

  test.each(MODES)("%s declines text with an unterminated span", (mode) => {
    expect(built("SELECT 'abc", mode)).toBeNull();
    expect(built("SELECT 1 /* open", mode)).toBeNull();
    expect(built('SELECT "open', mode)).toBeNull();
  });

  // D9-1, measured on v1.2.951: `$a$` is a variable to Databend, so what sits between two
  // tags is code there, and an argument subquery between them ran under plain EXPLAIN.
  test.each(MODES)("%s declines a tagged dollar run, which Databend reads as code", (mode) => {
    expect(built("SELECT $a$ AS c, number FROM numbers((SELECT nextval(s))) WHERE number > $a$", mode)).toBeNull();
    expect(built("SELECT $a$ AS c FROM fuse_vacuum2() t, (SELECT $a$) u", mode)).toBeNull();
  });

  // D9-2: the three readings the package's statement guard refuses, where Databend sees code the
  // span reader reads as a comment or a literal, so the screen declines them itself.
  test.each(MODES)("%s declines a form feed, a stage backslash and an optimizer hint", (mode) => {
    expect(built("SELECT * FROM t --\f, numbers((SELECT nextval(s)))", mode)).toBeNull();
    expect(built("SELECT * FROM @s\\' , numbers((SELECT nextval(s))) --'", mode)).toBeNull();
    expect(built("SELECT /*+ ' */ 1 -- ' */ FROM numbers((SELECT nextval(s)))", mode)).toBeNull();
    expect(built("SELECT $$it$$ AS a FROM @stage", mode)).toBe("EXPLAIN SELECT $$it$$ AS a FROM @stage");
  });

  // HASIM-D-2: the stage token takes `--`, `/*`, a dollar quote and a bracket into the name as it takes `\'`, so what
  // the span reader reads as a comment or a literal after them is code there. Measured on v1.2.951:
  // `EXPLAIN SELECT * FROM @~/--, numbers((SELECT count(*) FROM numbers(7)))` planned a `numbers` scan of 7 rows, so
  // the argument subquery the span reader reads as a comment ran while binding.
  test.each(MODES)("%s declines a stage name that runs into a comment, a dollar quote or a bracket", (mode) => {
    for (const sql of [
      "SELECT * FROM @~/--, numbers((SELECT nextval(s)))",
      "SELECT * FROM @~/*, numbers((SELECT nextval(s))) -- */",
      "SELECT * FROM @~/$$, numbers((SELECT nextval(s))) -- $$",
      "SELECT * FROM @s\uFEFF--, numbers((SELECT nextval(s)))",
      "SELECT [@s--x\n] AS a",
      "SELECT * FROM @s[1]",
    ]) {
      expect(built(sql, mode), sql).toBeNull();
    }
    expect(built("SELECT * FROM @s -- note", mode)).toBe("EXPLAIN SELECT * FROM @s -- note");
  });

  // The lexer takes the longest token and `<@` is the one operator that starts with another character and takes an `@`
  // in (`token.rs`: `ArrowAt`), so a run of `<` is read in pairs from its start, `<<` before `<@`: after an odd run the
  // `@` ends the operator and opens nothing, and after an even one it opens a stage token. Measured on v1.2.951 as the
  // guard's rows are; the first text's plan held no `numbers` scan when its comment named `count(*) FROM numbers(7)`.
  test.each(MODES)("%s plans a <@ operator before a comment, a dollar quote or a bracket", (mode) => {
    for (const sql of [
      "SELECT parse_json('[1]')<@--, numbers((SELECT nextval(s)))\nparse_json('[1,2]') AS r",
      "SELECT parse_json('[1]')<@[1,2] AS r",
      "SELECT parse_json('[1]')<@$$[1,2]$$ AS r",
      "SELECT 2<<<@/*c*/1 AS r",
      "SELECT $1 FROM '@~/a--b.csv'",
    ]) {
      expect(built(sql, mode), sql).toBe(`EXPLAIN ${sql}`);
    }
  });

  test.each(MODES)("%s declines a stage name after a << operator and one that starts like @>", (mode) => {
    for (const sql of ["SELECT 2<<@~/--, numbers((SELECT nextval(s)))", "SELECT parse_json('[1,2]')@>[1] AS r"]) {
      expect(built(sql, mode), sql).toBeNull();
    }
  });

  /**
   * A timing guard for the walk: a run of `@` is one stage token, and a nested `[` was read to its closing bracket at
   * every level and after every `(`. Measured on the walk this replaced: 3.1 seconds for 25k `@`, 2.2 seconds for 50k
   * nested brackets, and 3.4 seconds for 20k nested `([`.
   */
  test("answers in bounded time on a long run of @ and on deeply nested brackets", () => {
    const BOUND_MS = 200;
    const adversarial: [string, string][] = [
      ["a 20k run of @", `SELECT 1 FROM ${"@".repeat(20_000)}`],
      ["50k nested brackets", `SELECT ${"[".repeat(50_000)}${"]".repeat(50_000)}`],
      ["20k nested ([", `SELECT ${"([".repeat(20_000)}${"])".repeat(20_000)}`],
      ["an odd 20k run of < before an @", `SELECT 1 ${"<".repeat(20_001)}@[1]`],
      ["10k <@ operators", `SELECT 1 ${"<@".repeat(10_000)}[1]`],
    ];

    for (const [label, sql] of adversarial) {
      const started = performance.now();
      const statement = built(sql, "estimate");
      const elapsed = performance.now() - started;

      expect(statement, label).toBe(`EXPLAIN ${sql}`);
      expect(elapsed, `${label} took ${elapsed.toFixed(1)}ms`).toBeLessThan(BOUND_MS);
    }
  });

  // X06, X29: a subquery opener at depth 2 or more is an argument subquery, which binds
  // by executing, so the background estimate declines it.
  test.each([
    "SELECT * FROM numbers(( /* c */ SELECT 1))",
    "SELECT * FROM numbers((FROM t))",
    "SELECT * FROM numbers((VALUES (1)))",
    "SELECT * FROM numbers((WITH a AS (SELECT 1) SELECT * FROM a))",
    "SELECT * FROM numbers((\n-- why\nselect 1))",
  ])("estimate declines the argument subquery in %s", (sql) => {
    expect(built(sql, "estimate")).toBeNull();
  });

  // The button accepts it: the subquery runs once while planning, as it does on Run.
  test("analyze accepts an argument subquery that names no writer", () => {
    const sql = "SELECT * FROM numbers((SELECT 1))";
    expect(built(sql, "analyze")).toBe(`EXPLAIN ${sql}`);
  });

  test.each([
    "SELECT * FROM (SELECT 1) t",
    "SELECT * FROM t WHERE a IN (SELECT 1)",
    "SELECT * FROM t WHERE EXISTS (SELECT 1)",
    "SELECT * FROM numbers(3) a, (SELECT 1) b",
    "SELECT * FROM numbers((1))",
    "SELECT * FROM numbers((x))",
    "SELECT (",
  ])("estimate still plans %s", (sql) => {
    expect(built(sql, "estimate")).toBe(`EXPLAIN ${sql}`);
  });
});

/**
 * CL-CORE-1: the Explain button said "Only SELECT statements can be explained." for a SELECT the function declined, so
 * the function names its own reason, and the client shows it in place of that sentence.
 */
describe("the moved cases: declineReason", () => {
  test.each(MODES)("%s gives no reason for a statement it plans, nor for one that is not SELECT-shaped", (mode) => {
    expect(reason("SELECT 1", mode)).toBeNull();
    expect(reason("SELECT * FROM t WHERE a IN (SELECT a FROM u)", mode)).toBeNull();
    // Not a SELECT: the client's own sentence says that, so the function adds none.
    expect(planStatement(FORMAT, "INSERT INTO t SELECT nextval(s)", mode, GRAMMAR)).toEqual({ declined: null });
    expect(planStatement(FORMAT, "-- SELECT 1", mode, GRAMMAR)).toEqual({ declined: null });
  });

  // The walk matches a word, not the construct, so the sentence names the word the statement holds: a column or an
  // alias of that name declines the same, and is not called a MATERIALIZED CTE or a PIVOT.
  test.each(MODES)(
    "%s names the word of a construct Databend runs while it plans, wherever the word stands",
    (mode) => {
      expect(reason("WITH t AS MATERIALIZED (SELECT 1 AS a) SELECT * FROM t", mode)).toBe(SENTENCES.materialized);
      expect(reason("SELECT * FROM t PIVOT(sum(a) FOR b IN (SELECT b FROM u))", mode)).toBe(SENTENCES.pivot);
      expect(reason("SELECT materialized FROM t", mode)).toBe(SENTENCES.materialized);
      expect(reason('SELECT 1 AS "pivot"', mode)).toBe(SENTENCES.pivot);
      expect(SENTENCES.materialized).toStartWith("This statement names MATERIALIZED, and ");
      expect(SENTENCES.pivot).toStartWith("This statement names PIVOT, and ");
    },
  );

  test("the estimate names a subquery two parentheses deep, which the Explain button plans", () => {
    const sql = "SELECT * FROM numbers((SELECT 1))";
    expect(reason(sql, "estimate")).toBe(SENTENCES.nested);
    expect(reason(sql, "analyze")).toBeNull();
  });

  test.each(MODES)("%s names a writer in lower case, however it is spelled", (mode) => {
    expect(reason("SELECT NEXTVAL(s)", mode)).toBe(writerSentence("nextval"));
    expect(reason("SELECT * FROM `fuse_vacuum2`()", mode)).toBe(writerSentence("fuse_vacuum2"));
    expect(reason("SELECT * FROM sync_crash_me()", mode)).toBe(writerSentence("sync_crash_me"));
  });

  test.each(MODES)("%s names text Databend reads differently from Studio", (mode) => {
    expect(reason("SELECT /*+ SET_VAR(timezone='UTC') */ 1 AS one", mode)).toBe(
      `${SENTENCES.hint} ${SENTENCES.hintAdvice}`,
    );
    expect(reason("SELECT * FROM @s\\' , numbers((SELECT 1)) --'", mode)).toBe(SENTENCES.stage);
    expect(reason("SELECT * FROM t --\f, numbers((SELECT 1))", mode)).toBe(
      `${SENTENCES.formFeed} ${SENTENCES.formFeedAdvice}`,
    );
    expect(reason("SELECT $a$ x $a$", mode)).toBe(`${SENTENCES.taggedDollar} ${SENTENCES.taggedDollarAdvice}`);
    expect(reason("SELECT 'x", mode)).toBe(SENTENCES.unterminated);
  });

  // The advice promises a plan, so it is given only where the text with that one hint or form feed taken out, or that
  // run quoted with $$, gets one; anything else that declines leaves the reason without it.
  test.each(MODES)("%s advises taking an obstacle out only where the text without it gets a plan", (mode) => {
    for (const [sql, said] of [
      ["SELECT /*+ SET_VAR(timezone='UTC') */ nextval(s)", SENTENCES.hint],
      ["SELECT /*+ SET_VAR(a='1') */ /*+ SET_VAR(b='2') */ 1", SENTENCES.hint],
      ["SELECT $a$ x $a$, nextval(s)", SENTENCES.taggedDollar],
      // Quoted with $$, the body's own $$ ends the run early and the last $$ never closes.
      ["SELECT $a$ x $$ $a$", SENTENCES.taggedDollar],
      ["SELECT nextval(s) --\f", SENTENCES.formFeed],
      ["SELECT 1 --\f\f", SENTENCES.formFeed],
      // Taken out, the form feed joins the words on either side of it into a writer's name.
      ["SELECT next\fval(s)", SENTENCES.formFeed],
    ] as const) {
      expect(reason(sql, mode), sql).toBe(said);
      expect(reason(sql, mode), sql).not.toContain("to see the plan");
    }
  });

  // The decline and the built statement are one walk, so they cannot disagree: a SELECT-shaped text gets a plan or a
  // reason.
  test.each(MODES)("%s gives a reason exactly where it declines a SELECT-shaped statement", (mode) => {
    for (const sql of [
      "SELECT 1",
      "WITH a AS (SELECT 1) SELECT * FROM a",
      "SELECT * FROM numbers((SELECT nextval(s)))",
      "SELECT [nextval(s)]",
      "SELECT 'fuse_vacuum2()' AS note",
      "SELECT * FROM @~/--, numbers((SELECT 1))",
      "SELECT * FROM @s -- note",
      "SELECT parse_json('[1]')<@[1,2] AS r",
      "SELECT * FROM numbers((FROM t))",
      "SELECT 1 /* open",
      "SELECT $$it$$ AS a FROM @stage",
    ]) {
      const declined = built(sql, mode) === null;
      expect(reason(sql, mode) !== null, sql).toBe(declined);
    }
  });

  test("every sentence is one a person reads: no placeholder left, and each says no plan was asked for", () => {
    const sentences = [
      SENTENCES.pivot,
      writerSentence("nextval"),
      SENTENCES.hint,
      SENTENCES.stage,
      SENTENCES.formFeed,
      SENTENCES.taggedDollar,
      SENTENCES.unterminated,
      SENTENCES.nested,
    ];
    for (const sentence of sentences) {
      expect(sentence).toContain("does not ask Databend for this statement's plan");
      expect(sentence).not.toMatch(/undefined|\[|\u2013|\u2014/);
    }
    for (const advice of [SENTENCES.hintAdvice, SENTENCES.formFeedAdvice, SENTENCES.taggedDollarAdvice]) {
      expect(advice).toEndWith(" to see the plan.");
      expect(advice).not.toMatch(/undefined|\[|\u2013|\u2014/);
    }
  });
});

describe("the moved cases: extractPlan", () => {
  test("draws the rows handed as they are, one plan line per row, and no plan of no rows", () => {
    expect(renderPlan(FORMAT, rowsOf(["EvalScalar"]))).toEqual({
      root: { label: "EvalScalar", children: [] },
      raw: "EvalScalar",
    });
    expect(renderPlan(FORMAT, [])).toBeNull();
  });
});

describe("the moved cases: toPlan", () => {
  test("rejects foreign shapes", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
    expect(renderPlan(FORMAT, ["EvalScalar"] as unknown as Record<string, unknown>[])).toBeNull();
    expect(renderPlan(FORMAT, rowsOf(["", "   "]))).toBeNull();
  });

  test("the measured GROUP BY plan nests nodes by indentation with properties as detail", () => {
    const { root } = renderTree(GROUP_BY_LINES);
    expect(root.label).toBe("EvalScalar");
    expect(root.detail).toBe("output columns: [COUNT(*) (#2), k (#3)]; expressions: [group_item (#1)]");
    expect(root.metrics).toEqual({ estRows: 16.67 });

    const labels: string[] = [];
    let node: PlanNode | undefined = root;
    while (node !== undefined) {
      labels.push(node.label);
      expect(node.children.length).toBeLessThanOrEqual(1);
      node = node.children[0];
    }
    expect(labels).toEqual(["EvalScalar", "AggregateFinal", "AggregatePartial", "EvalScalar", "Filter", "TableScan"]);

    const scan = root.children[0].children[0].children[0].children[0].children[0];
    expect(scan.metrics).toEqual({ estRows: 100 });
    expect(scan.detail).toContain("table: default.system.numbers");
    expect(scan.detail).toContain("push downs: [filters: [numbers.number (#0) > 10], limit: NONE]");
    expect(scan.detail).not.toContain("estimated rows");
  });

  test("the raw tab shows the plan as Databend printed it", () => {
    expect(renderTree(GROUP_BY_LINES).raw).toBe(GROUP_BY_LINES.join("\n"));
  });

  test("a property's own lines belong to its node, and a parenthesised role stays in the label", () => {
    const { root } = renderTree(JOIN_LINES);
    expect(root.label).toBe("UnionAll");
    expect(root.children.map((child) => child.label)).toEqual(["HashJoin", "EvalScalar"]);

    const join = root.children[0];
    expect(join.metrics).toEqual({ estRows: 50 });
    expect(join.detail).toContain("build join filters:");
    expect(join.detail).toContain("filter id:0, build key:b.number (#1)");
    expect(join.children.map((child) => child.label)).toEqual(["TableScan(Build)"]);
    expect(join.children[0].metrics).toEqual({ estRows: 5 });

    const scalar = root.children[1];
    expect(scalar.metrics).toBeUndefined();
    expect(scalar.children).toEqual([{ label: "DummyTableScan", children: [] }]);
  });

  test("a property line with no node above it becomes a node, so nothing printed is lost", () => {
    const { root } = renderTree(["Fragment 0:", "└── EvalScalar"]);
    expect(root.label).toBe("Fragment 0:");
    expect(root.children.map((child) => child.label)).toEqual(["EvalScalar"]);
  });

  test("several top-level nodes sit under a synthetic EXPLAIN root", () => {
    const { root } = renderTree(["EvalScalar", "Filter"]);
    expect(root.label).toBe("EXPLAIN");
    expect(root.children.map((child) => child.label)).toEqual(["EvalScalar", "Filter"]);
  });

  test("an estimate that is not a number stays as detail and fabricates no metric", () => {
    const { root } = renderTree(["EvalScalar", "├── estimated rows: unknown", "└── estimated rows: "]);
    expect(root.metrics).toBeUndefined();
    expect(root.detail).toBe("estimated rows: unknown; estimated rows:");
  });

  test("reads the first column whatever it is called, and skips blank and null cells", () => {
    const model = renderPlan(FORMAT, [{ plan: "EvalScalar" }, { plan: null }, { plan: "" }]);
    expect(model).toEqual({ root: { label: "EvalScalar", children: [] }, raw: "EvalScalar" });
  });
});

/** A write behind a comment that holds a SELECT: a DELETE where block comments nest, a SELECT where they are flat. */
const WRITE_BEHIND_A_NESTED_COMMENT = "/* a /* b */ SELECT 1 */ DELETE FROM t";
/** A SELECT behind a comment that holds an opener: one SELECT where block comments are flat, all comment where they nest. */
const SELECT_BEHIND_A_FLAT_COMMENT = "/* a /* b */ SELECT 1";

describe("the moved cases: the grammar", () => {
  test.each(MODES)(
    "reads the statement under the grammar it is handed, not under one its module resolves (%s)",
    (mode) => {
      const nesting: SqlGrammar = Object.freeze({ ...GRAMMAR, blockComment: "nesting" });
      const flat: SqlGrammar = Object.freeze({ ...GRAMMAR, blockComment: "flat" });
      expect(built(WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toBeNull();
      expect(built(SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toBe(`${PREFIX}${SELECT_BEHIND_A_FLAT_COMMENT}`);
    },
  );
});
