/**
 * PostgreSQL's plan functions (src/plan/), the three its manifest names under `editor.plan` and
 * `agent.overlay.dialect.planReading`, held to what Studio's own PostgreSQL explain strategies answered before the move.
 *
 * `tests/fixtures/plan/<format>.json` are Studio's goldens of those strategies, tests/fixtures/explain/goldens/ at the
 * parent of the move, one per explain format the manifest states (`postgres-json`, `postgres-text-analyze`,
 * `postgres-text`): every text of Studio's plan statement corpus with what the strategy built or declined for it in both
 * modes, and the plan cases with the plan it drew. `costed-view-plans.json` is Studio's committed costed view plans
 * (tests/fixtures/plan-view/costed-plans.json at the move): the arrays Studio's plan view test draws, each with the plan
 * the costed format's reader drew from it. Each was written by running Studio's strategy, not by hand, and this test only
 * reads them. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled by the SDK's
 * `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own PostgreSQL strategy tests and its render model test's PostgreSQL
 * cases, and those under "the agent's reading" its PostgreSQL cases of the agent's plan summary test, each on the
 * function that now answers it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanCosting, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan, summarisePlan } from "../../src/plan";
import costedViewPlans from "../fixtures/plan/costed-view-plans.json" with { type: "json" };
import jsonGolden from "../fixtures/plan/postgres-json.json" with { type: "json" };
import textAnalyzeGolden from "../fixtures/plan/postgres-text-analyze.json" with { type: "json" };
import textGolden from "../fixtures/plan/postgres-text.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** PostgreSQL's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const JSON_FORMAT = "postgres-json";
const TEXT_ANALYZE_FORMAT = "postgres-text-analyze";
const TEXT_FORMAT = "postgres-text";
const MODES: readonly PlanMode[] = ["estimate", "analyze"];

interface StatementGolden {
  readonly text: string;
  readonly estimate: { readonly statement: string } | { readonly declined: string | null };
  readonly analyze: { readonly statement: string } | { readonly declined: string | null };
}
interface PlanCase {
  readonly name: string;
  readonly rows?: unknown;
  readonly raw?: unknown;
  readonly plan: unknown;
}
interface Golden {
  readonly format: string;
  readonly statements: readonly StatementGolden[];
  readonly plans: readonly PlanCase[];
}

/** Each golden, with the count of its plan cases, those that hand the renderer a list, and the others by name. */
const GOLDENS: readonly { golden: Golden; cases: number; lists: number; others: readonly string[] }[] = [
  {
    golden: jsonGolden as Golden,
    cases: 10,
    lists: 7,
    others: [
      "extractPlan falls back to raw rows (2)",
      "postgres-json rejects foreign shapes",
      "postgres-json rejects foreign shapes (2)",
    ],
  },
  { golden: textAnalyzeGolden as Golden, cases: 1, lists: 1, others: [] },
  {
    golden: textGolden as Golden,
    cases: 8,
    lists: 6,
    others: [
      "a result with no rows at all is an empty plan, not a crash",
      "a line before the first bulleted node stays a node of its own",
    ],
  },
];

/** The rows a case hands the renderer: its `rows`, or its `raw` where that is a list; undefined where it holds none. */
function rowsOf(planCase: PlanCase): Record<string, unknown>[] | undefined {
  if (Array.isArray(planCase.rows)) return planCase.rows;
  if (Array.isArray(planCase.raw)) return planCase.raw;
  return undefined;
}

/** `rows` as their JSON text reads, frozen, each row too, as Studio hands them; a row that is no record stays one. */
function frozen(rows: readonly Record<string, unknown>[]): readonly Record<string, unknown>[] {
  return Object.freeze((asWritten(rows) as Record<string, unknown>[]).map((row) => Object.freeze(row)));
}

/** `value` as JSON reads it back, so an answer is compared as the golden file holds it. */
function asWritten(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** `grammar` with its block comments read by `rule`, every other fact as it states it. */
function withBlockComment(grammar: SqlGrammar, rule: SqlGrammar["blockComment"]): SqlGrammar {
  return Object.freeze({ ...grammar, blockComment: rule });
}

/** A write behind a comment that holds a SELECT: a DELETE where block comments nest, a SELECT where they are flat. */
const WRITE_BEHIND_A_NESTED_COMMENT = "/* a /* b */ SELECT 1 */ DELETE FROM t";
/**
 * A SELECT behind a comment that holds an opener: one SELECT where block comments are flat, all comment where they
 * nest.
 */
const SELECT_BEHIND_A_FLAT_COMMENT = "/* a /* b */ SELECT 1";

/**
 * How many of each golden's built texts, in both modes, the SDK's plan statement form refuses as more than one
 * statement.
 */
const REFUSED_BUILT_STATEMENTS = 26;

/** The statement `planStatement` builds, or null where it declines. */
function built(format: string, statement: string, mode: PlanMode, grammar: SqlGrammar = GRAMMAR): string | null {
  const answer = planStatement(format, statement, mode, grammar);
  return "statement" in answer ? answer.statement : null;
}

describe("the goldens", () => {
  test("each fixture holds its format's 342 texts and its plan cases", () => {
    expect(GOLDENS.map(({ golden }) => golden.format)).toEqual([JSON_FORMAT, TEXT_ANALYZE_FORMAT, TEXT_FORMAT]);
    for (const { golden, cases, lists, others } of GOLDENS) {
      expect(golden.statements.length, golden.format).toBe(342);
      expect(golden.plans.length, golden.format).toBe(cases);
      expect(golden.plans.filter((planCase) => rowsOf(planCase) !== undefined).length, golden.format).toBe(lists);
      // The others hand Studio's strategy no list at all, which a renderer is never handed: Studio hands it the rows
      // the plan request answered.
      expect(
        golden.plans.filter((planCase) => rowsOf(planCase) === undefined).map(({ name }) => name),
        golden.format,
      ).toEqual([...others]);
    }
  });

  test("builds or declines every text of each golden in both modes", () => {
    for (const { golden } of GOLDENS) {
      for (const held of golden.statements) {
        for (const mode of MODES) {
          expect(
            planStatement(golden.format, held.text, mode, GRAMMAR),
            `${golden.format} ${mode}: ${held.text}`,
          ).toEqual(held[mode]);
        }
      }
    }
  });

  test("draws every case of rows as its golden holds", () => {
    for (const { golden } of GOLDENS) {
      for (const planCase of golden.plans) {
        const rows = rowsOf(planCase);
        if (rows === undefined) continue;
        expect(asWritten(renderPlan(golden.format, frozen(rows))), `${golden.format}: ${planCase.name}`).toEqual(
          planCase.plan,
        );
      }
    }
  });

  test("every answer the SDK's check of its slot reads is the answer, and a built text of more than one statement is refused", () => {
    for (const { golden } of GOLDENS) {
      const refused: string[] = [];
      for (const held of golden.statements) {
        for (const mode of MODES) {
          const answer = planStatement(golden.format, held.text, mode, GRAMMAR);
          const check = checkFunctionAnswer("/editor/plan/statement", answer, [
            golden.format,
            held.text,
            mode,
            GRAMMAR,
          ]);
          if (check.kind === "read") expect(check.answer).toEqual(answer);
          else refused.push(`${check.refusal}: ${mode}: ${held.text}`);
        }
      }
      // Statements Studio's caller never hands a plan function: it hands only a statement it reads as one SELECT or
      // WITH, and the golden's corpus holds texts of several statements to pin the builder's own reading. Studio
      // refuses each such answer before anything is sent, as it refused the strategy's.
      expect(refused.length, golden.format).toBe(REFUSED_BUILT_STATEMENTS);
      expect(
        refused.every((line) => line.startsWith("wrong-form: ")),
        golden.format,
      ).toBe(true);
      for (const planCase of golden.plans) {
        const rows = rowsOf(planCase);
        if (rows === undefined) continue;
        const handed = frozen(rows);
        const answer = renderPlan(golden.format, handed);
        const check = checkFunctionAnswer("/editor/plan/render", answer, [golden.format, handed]);
        expect(check.kind, `${golden.format}: ${planCase.name}`).toBe("read");
        if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(planCase.plan);
      }
    }
    for (const rows of [
      pgPlan({ "Node Type": "Seq Scan", "Total Cost": 210.5, "Plan Rows": 1000 }),
      pgPlan({ "Node Type": "Result" }),
      [],
    ]) {
      const answer = summarisePlan(frozen(rows));
      expect(checkFunctionAnswer("/agent/overlay/dialect/planReading/summarise", answer, [rows])).toEqual({
        kind: "read",
        answer,
      });
    }
  });

  test("no estimate statement of any format holds ANALYZE", () => {
    // The estimate is the plan the editor asks beside every run, so it must plan without executing: `EXPLAIN` runs the
    // statement only with ANALYZE.
    for (const { golden } of GOLDENS) {
      for (const held of golden.statements) {
        const statement = built(golden.format, held.text, "estimate");
        if (statement === null) continue;
        expect(statement.endsWith(held.text), held.text).toBe(true);
        expect(statement.slice(0, statement.length - held.text.length), held.text).not.toContain("ANALYZE");
      }
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "PostgreSQL's plan functions read the explain formats postgres-json, postgres-text-analyze and postgres-text, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("draws every committed costed view plan as held", () => {
    // Each case's `rows` is the array the `QUERY PLAN` cell holds, as the view's test handed the reader.
    expect(costedViewPlans.cases.length).toBeGreaterThan(0);
    for (const costedCase of costedViewPlans.cases) {
      const drawn = renderPlan(JSON_FORMAT, frozen([{ "QUERY PLAN": costedCase.rows }]));
      expect(asWritten(drawn), costedCase.name).toEqual(costedCase.plan);
    }
  });
});

const pgPlan = (node: Record<string, unknown>) => [{ "QUERY PLAN": [{ Plan: node }] }];

/** The plan `EXPLAIN (FORMAT JSON)` answered as `plan`, drawn. */
function drawnJson(plan: readonly unknown[]): Plan | null {
  return renderPlan(JSON_FORMAT, [{ "QUERY PLAN": plan }]);
}

/** The costing of the plan whose root node is `root`, beside the statement's times in `times`. */
function costingOf(root: Record<string, unknown>, times: Record<string, unknown> = {}): PlanCosting {
  const costing = drawnJson([{ Plan: root, ...times }])?.costing;
  if (costing === undefined) throw new Error("expected a costed plan");
  return costing;
}

/** The findings of `costing` titled `title`, by severity. */
function findings(costing: PlanCosting, title: string): string[] {
  return costing.findings.filter((finding) => finding.title === title).map(({ severity }) => severity);
}

describe("the costed plan's analysis", () => {
  test("a sequential scan of more than 10,000 rows is a warning finding, by the planner's count where nothing ran", () => {
    expect(findings(costingOf({ "Node Type": "Seq Scan", "Plan Rows": 10001 }), "Sequential Scan")).toEqual([
      "warning",
    ]);
    expect(findings(costingOf({ "Node Type": "Seq Scan", "Plan Rows": 10000 }), "Sequential Scan")).toEqual([]);
    // A plan that ran reads the rows it read, not the planner's count.
    const ran = { "Node Type": "Seq Scan", "Plan Rows": 20000 };
    expect(findings(costingOf({ ...ran, "Actual Rows": 10001 }), "Sequential Scan")).toEqual(["warning"]);
    expect(findings(costingOf({ ...ran, "Actual Rows": 10000 }), "Sequential Scan")).toEqual([]);
    const [finding] = costingOf({ "Node Type": "Seq Scan", "Relation Name": "users", "Plan Rows": 25000 }).findings;
    expect(finding?.description).toBe('Full table scan on "users" (25.0K rows). Consider adding an index.');
  });

  test("an estimate off by more than ten times is an info finding", () => {
    const node = (planRows: number, actualRows: number) => ({
      "Node Type": "Index Scan",
      "Plan Rows": planRows,
      "Actual Rows": actualRows,
    });
    expect(findings(costingOf(node(10, 101)), "Estimate Mismatch")).toEqual(["info"]);
    expect(findings(costingOf(node(10, 100)), "Estimate Mismatch")).toEqual([]);
    expect(findings(costingOf(node(1000, 99)), "Estimate Mismatch")).toEqual(["info"]);
    expect(findings(costingOf(node(1000, 100)), "Estimate Mismatch")).toEqual([]);
  });

  test("a Limit that stops a streaming child raises no downward estimate mismatch, and a blocking node below it does", () => {
    const scan = { "Node Type": "Seq Scan", "Plan Rows": 1000, "Actual Rows": 5 };
    const limit = (child: Record<string, unknown>) => ({
      "Node Type": "Limit",
      "Plan Rows": 5,
      "Actual Rows": 5,
      Plans: [child],
    });
    expect(findings(costingOf(limit(scan)), "Estimate Mismatch")).toEqual([]);
    // A Sort consumes its whole input whatever the Limit above it reads, so the scan below it was not stopped early.
    const sort = { "Node Type": "Sort", "Plan Rows": 1000, "Actual Rows": 5, Plans: [scan] };
    expect(findings(costingOf(limit(sort)), "Estimate Mismatch")).toEqual(["info"]);
  });

  test("a sort that took more than 100 ms is a warning finding", () => {
    expect(findings(costingOf({ "Node Type": "Sort", "Actual Total Time": 101 }), "Expensive Sort")).toEqual([
      "warning",
    ]);
    expect(findings(costingOf({ "Node Type": "Sort", "Actual Total Time": 100 }), "Expensive Sort")).toEqual([]);
  });

  test("a nested loop of more than 1,000 loops is a critical finding", () => {
    expect(findings(costingOf({ "Node Type": "Nested Loop", "Actual Loops": 1001 }), "High Loop Count")).toEqual([
      "critical",
    ]);
    expect(findings(costingOf({ "Node Type": "Nested Loop", "Actual Loops": 1000 }), "High Loop Count")).toEqual([]);
  });

  test("the insights are the cache hit rate, the operation count and the execution time, each with its status", () => {
    const insights = (root: Record<string, unknown>, times: Record<string, unknown> = {}) =>
      Object.fromEntries(costingOf(root, times).insights.map(({ label, value, status }) => [label, { value, status }]));
    const ran = { "Node Type": "Result", "Actual Rows": 1 };

    expect(Object.keys(insights(ran))).toEqual(["Cache Hit Rate", "Operations", "Execution"]);
    expect(insights(ran)["Cache Hit Rate"]).toEqual({ value: "N/A", status: "warning" });
    expect(insights({ ...ran, "Shared Hit Blocks": 96, "Shared Read Blocks": 4 })["Cache Hit Rate"]).toEqual({
      value: "96.0%",
      status: "good",
    });
    expect(insights({ ...ran, "Shared Hit Blocks": 95, "Shared Read Blocks": 5 })["Cache Hit Rate"]).toEqual({
      value: "95.0%",
      status: "warning",
    });

    const chain = (length: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { "Node Type": "Result" };
      for (let depth = 1; depth < length; depth++) node = { "Node Type": "Result", Plans: [node] };
      return node;
    };
    expect(insights(chain(20)).Operations).toEqual({ value: "20", status: "good" });
    expect(insights(chain(21)).Operations).toEqual({ value: "21", status: "warning" });

    expect(insights({ "Node Type": "Result" }).Execution).toEqual({ value: "Not executed", status: "good" });
    expect(insights(ran, { "Execution Time": 100 }).Execution?.status).toBe("good");
    expect(insights(ran, { "Execution Time": 101 }).Execution?.status).toBe("warning");
    expect(insights(ran, { "Execution Time": 1001 }).Execution).toEqual({ value: "1.00s", status: "critical" });
  });

  test("a step's role follows its node type in the reader's order", () => {
    const roleOf = (nodeType: string) => drawnJson([{ Plan: { "Node Type": nodeType } }])?.root?.role;
    expect(
      Object.fromEntries(
        [
          "Seq Scan",
          "Parallel Seq Scan",
          "Index Scan",
          "Index Only Scan",
          "Bitmap Index Scan",
          "Bitmap Heap Scan",
          "Hash Join",
          "Nested Loop Join",
          "Incremental Sort",
          "Sort",
          "Limit",
          "Aggregate",
          "Group",
          "Hash",
          "Result",
        ].map((nodeType) => [nodeType, roleOf(nodeType) ?? "none"]),
      ),
    ).toEqual({
      "Seq Scan": "full-scan",
      "Parallel Seq Scan": "full-scan",
      "Index Scan": "index-scan",
      "Index Only Scan": "index-scan",
      "Bitmap Index Scan": "index-scan",
      "Bitmap Heap Scan": "scan",
      "Hash Join": "join",
      "Nested Loop Join": "join",
      "Incremental Sort": "sort",
      Sort: "sort",
      Limit: "limit",
      Aggregate: "aggregate",
      Group: "aggregate",
      Hash: "hash",
      Result: "none",
    });
  });

  // PostgreSQL's JSON plan names the join method in "Node Type" and the join type in "Join Type"; its text plan joins
  // the two (explain.c): "Hash Anti Join", "Nested Loop Left Join", "Merge Semi Join", and an inner join is the method
  // alone, "Hash Join" or "Nested Loop". Read from "Node Type" alone, the anti join of a NOT IN was drawn as "Hash Join".
  test("a join's label names its join type as the text plan does, and an inner join keeps its node type", () => {
    const stepOf = (nodeType: string, joinType?: unknown) =>
      drawnJson([{ Plan: { "Node Type": nodeType, ...(joinType === undefined ? {} : { "Join Type": joinType }) } }])
        ?.root;
    const joins: readonly (readonly [string, string, string])[] = [
      ["Hash Join", "Anti", "Hash Anti Join"],
      ["Hash Join", "Semi", "Hash Semi Join"],
      ["Hash Join", "Left", "Hash Left Join"],
      ["Hash Join", "Right", "Hash Right Join"],
      ["Hash Join", "Full", "Hash Full Join"],
      ["Hash Join", "Right Semi", "Hash Right Semi Join"],
      ["Hash Join", "Right Anti", "Hash Right Anti Join"],
      ["Merge Join", "Semi", "Merge Semi Join"],
      ["Merge Join", "Full", "Merge Full Join"],
      ["Nested Loop", "Left", "Nested Loop Left Join"],
      ["Nested Loop", "Anti", "Nested Loop Anti Join"],
      ["Hash Join", "Inner", "Hash Join"],
      ["Merge Join", "Inner", "Merge Join"],
      ["Nested Loop", "Inner", "Nested Loop"],
    ];
    expect(joins.map(([nodeType, joinType]) => [nodeType, joinType, stepOf(nodeType, joinType)?.label])).toEqual(
      joins.map(([nodeType, joinType, label]) => [nodeType, joinType, label]),
    );

    // A node with no join type, or one that is no text, is labelled by its node type.
    expect(stepOf("Hash Join")?.label).toBe("Hash Join");
    expect(stepOf("Seq Scan")?.label).toBe("Seq Scan");
    expect(stepOf("Hash Join", "")?.label).toBe("Hash Join");
    expect(stepOf("Hash Join", 7)?.label).toBe("Hash Join");
    // The role is still read from the node type, so the step keeps its icon.
    expect(stepOf("Hash Join", "Anti")?.role).toBe("join");
    expect(stepOf("Merge Join", "Semi")?.role).toBe("join");
  });

  test("a join below the root is labelled the same way", () => {
    const drawn = drawnJson([
      {
        Plan: {
          "Node Type": "Aggregate",
          Plans: [
            {
              "Node Type": "Hash Join",
              "Join Type": "Anti",
              Plans: [{ "Node Type": "Seq Scan", "Relation Name": "a" }, { "Node Type": "Hash" }],
            },
          ],
        },
      },
    ]);
    expect(drawn?.root?.children.map((child) => child.label)).toEqual(["Hash Anti Join"]);
    expect(drawn?.root?.children[0]?.children.map((child) => child.label)).toEqual(["Seq Scan", "Hash"]);
  });

  test("an array whose first element holds no Plan is a costed plan with no root", () => {
    const drawn = drawnJson([{ "Planning Time": 0.1 }]);
    expect(drawn?.root).toBeNull();
    expect(drawn?.raw).toEqual([{ "Planning Time": 0.1 }]);
    expect(drawn?.costing?.executed).toBe(false);
  });

  test("a figure that is no finite number is refused by the SDK's check, and a child that is no record makes the renderer throw", () => {
    // No server answers these rows; Studio answers the rows and no plan for each, and logs one line.
    const textCost = pgPlan({ "Node Type": "Seq Scan", "Total Cost": "12" });
    const answer = renderPlan(JSON_FORMAT, textCost);
    expect(answer?.root?.metrics as unknown).toEqual({ estCost: "12" });
    expect(checkFunctionAnswer("/editor/plan/render", answer, [JSON_FORMAT, textCost])).toMatchObject({
      kind: "refused",
      refusal: "wrong-form",
    });
    expect(() => renderPlan(JSON_FORMAT, pgPlan({ "Node Type": "Hash Join", Plans: [null] }))).toThrow(TypeError);
    expect(() => renderPlan(JSON_FORMAT, pgPlan({ "Node Type": 5 }))).toThrow(TypeError);
  });
});

/**
 * Measured 2026-09-06 on Materialize v26.40.0 (`materialize/materialized:v26.40.0`), one row whose single cell carries
 * the whole plan as newline-separated text.
 */
const MATERIALIZE_ROWS = [
  {
    "Physical Plan": [
      "Explained Query:",
      "  →Accumulable GroupAggregate",
      "    Simple aggregates: sum(#0{amount})",
      "    →Differential Join %0:orders[#0{cust}] » %1:customers[#0{id}]",
      "      →Arrange (#0{cust})",
      "        →Read materialize.public.orders",
      "",
      "Target cluster: quickstart",
      "",
    ].join("\n"),
  },
];

/**
 * Measured 2026-09-06 on CockroachDB v26.2.5 (`cockroachdb/cockroach:v26.2.5`), one row per plan line in a column
 * called `info`, the tree drawn with box glyphs and every plan node marked with a bullet.
 */
const COCKROACH_ROWS = [
  { info: "distribution: local" },
  { info: "" },
  { info: "• group (hash)" },
  { info: "│ group by: name" },
  { info: "│" },
  { info: "└── • hash join" },
  { info: "    │ equality: (id) = (cust)" },
  { info: "    │" },
  { info: "    ├── • scan" },
  { info: "    │     table: customers@customers_pkey" },
  { info: "    │" },
  { info: "    └── • filter" },
  { info: "        │ filter: amount > 10" },
];

function asTree(rows: readonly Record<string, unknown>[]): PlanNode {
  const model = renderPlan(TEXT_FORMAT, rows);
  if (model === null || model.root === null) throw new Error("expected a tree plan");
  return model.root;
}

function labels(node: PlanNode): string[] {
  return [node.label, ...node.children.flatMap(labels)];
}

describe("the moved cases: postgres-json", () => {
  test("the formats the functions read are the ones the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(JSON_FORMAT);
    expect(engine?.editor.explainFormatAlternatives).toEqual([TEXT_ANALYZE_FORMAT, TEXT_FORMAT]);
  });

  test("buildSql wraps SELECT with ANALYZE JSON explain", () => {
    expect(built(JSON_FORMAT, "SELECT * FROM users", "analyze")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users",
    );
  });

  test("buildSql is case-insensitive and whitespace-tolerant", () => {
    expect(built(JSON_FORMAT, "  select 1", "analyze")).toBe("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)   select 1");
  });

  /**
   * The estimate is the background plan request the editor sends beside EVERY run of a SELECT, so it must plan without
   * executing. It used to build the ANALYZE form too, which ran the user's statement a second time: measured on
   * PostgreSQL 18.6, one RUN of `SELECT nextval('my_seq')` left `last_value` at 2, and on Citus and TimescaleDB
   * `create_distributed_table` / `create_hypertable` did their work in the hidden request before the user's own call
   * failed with "already distributed" (#1311).
   */
  test("buildSql estimate mode plans without ANALYZE, so nothing executes", () => {
    expect(built(JSON_FORMAT, "SELECT nextval('s')", "estimate")).toBe("EXPLAIN (FORMAT JSON) SELECT nextval('s')");
  });

  test("buildSql returns null for non-SELECT", () => {
    expect(planStatement(JSON_FORMAT, "UPDATE users SET a = 1", "analyze", GRAMMAR)).toEqual({ declined: null });
    expect(planStatement(JSON_FORMAT, "EXPLAIN SELECT 1", "analyze", GRAMMAR)).toEqual({ declined: null });
  });

  test("buildSql explains a read-only CTE and a commented SELECT", () => {
    const cte = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    expect(built(JSON_FORMAT, cte, "analyze")).toBe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cte}`);
    expect(built(JSON_FORMAT, "-- note\nSELECT 1", "analyze")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) -- note\nSELECT 1",
    );
  });

  /**
   * The reason this format screens more than the shared classification does.
   *
   * `EXPLAIN (ANALYZE, ...)` RUNS the statement, and a data-modifying CTE is a write wearing a `WITH`. Live-verified on
   * PostgreSQL 18: explaining `WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t` left the row
   * really inserted - 0 rows before, 1 row after. Declining costs an Explain button; accepting performs a write the user
   * only asked to see.
   */
  test.each<[string, string]>([
    ["an INSERT CTE", "WITH t AS (INSERT INTO probe(id) VALUES (42) RETURNING id) SELECT * FROM t"],
    ["an UPDATE CTE", "WITH t AS (UPDATE probe SET id = 1 RETURNING id) SELECT * FROM t"],
    ["a DELETE CTE", "WITH t AS (DELETE FROM probe RETURNING id) SELECT * FROM t"],
  ])("buildSql refuses %s, because ANALYZE would execute it", (_label, sql) => {
    expect(built(JSON_FORMAT, sql, "analyze")).toBeNull();
    expect(built(JSON_FORMAT, sql, "estimate")).toBeNull();
  });

  /**
   * The nested-comment shape, and the reason this format has to read the statement under PostgreSQL's own grammar
   * rather than the shared default (#300).
   *
   * Block comments NEST here, so `/* a /* b *\/ SELECT 1 *\/ DELETE FROM users` is a comment followed by a DELETE -
   * while a flat reading sees the comment end at the inner `*\/` and reports `SELECT` as the leading keyword. This path
   * skips the confirmation gate entirely (an explain run is not a dangerous-query check), and `ANALYZE` executes what it
   * explains, so the flat reading really did delete the rows: live-verified on PostgreSQL 18,
   * `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` over that statement against a 3-row table left 0 rows behind. Refusing to
   * build is the only honest answer - the statement is a DELETE, and this format explains reads.
   */
  test.each<[string, string]>([
    ["a DELETE", "/* a /* b */ SELECT 1 */ DELETE FROM users"],
    ["an UPDATE", "/* a /* b */ SELECT 1 */ UPDATE users SET x = 1"],
    ["a TRUNCATE", "/* a /* b */ SELECT 1 */ TRUNCATE users"],
  ])("buildSql refuses %s that a nested comment made look like a SELECT", (_label, sql) => {
    expect(built(JSON_FORMAT, sql, "analyze")).toBeNull();
    expect(built(JSON_FORMAT, sql, "estimate")).toBeNull();
  });

  test("buildSql still explains a read behind a nested comment", () => {
    const sql = "/* a /* b */ x */ SELECT 1";
    expect(built(JSON_FORMAT, sql, "analyze")).toBe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
  });

  test("buildSql refuses a statement whose nested comment never closes", () => {
    // Undeterminable text: the comment never returns to depth zero, so there is no leading keyword to classify and
    // nothing to wrap.
    expect(built(JSON_FORMAT, "/* a /* b */ SELECT 1", "analyze")).toBeNull();
  });

  // The over-reach, pinned at the function's boundary rather than only on the screen. The screen is textual, so a
  // keyword inside a string literal counts and this harmless read-only CTE loses its Explain button. That is the
  // direction this has to err in - the other one performs a write the user only asked to see - and it is the documented
  // behaviour, so it belongs in a test rather than in prose alone.
  test("buildSql refuses a read-only CTE that merely mentions a writing keyword", () => {
    expect(built(JSON_FORMAT, "WITH t AS (SELECT 'insert' AS x) SELECT * FROM t", "analyze")).toBeNull();
  });

  // And the limit of that over-reach: the word boundary is what keeps it from swallowing every CTE that touches an
  // `updated_at` column, which would be most of them.
  test("buildSql still explains a CTE over a column whose name merely contains a keyword", () => {
    const cte = "WITH t AS (SELECT updated_at FROM u) SELECT * FROM t";
    expect(built(JSON_FORMAT, cte, "estimate")).toBe(`EXPLAIN (FORMAT JSON) ${cte}`);
    expect(built(JSON_FORMAT, cte, "analyze")).toBe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cte}`);
  });

  // The screen is scoped to the WITH form on purpose. A statement leading with SELECT cannot carry a data-modifying CTE
  // (PostgreSQL allows one only at the top level), so screening those too would only strip the button off queries that
  // mention a keyword.
  test("buildSql still explains a SELECT that merely mentions a writing keyword", () => {
    expect(built(JSON_FORMAT, "SELECT 'insert' AS word", "analyze")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 'insert' AS word",
    );
    expect(built(JSON_FORMAT, "SELECT updated_at FROM t", "analyze")).toBe(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT updated_at FROM t",
    );
  });

  test("extractPlan prefers the QUERY PLAN column", () => {
    const plan = [{ Plan: { "Node Type": "Seq Scan" } }];
    expect(renderPlan(JSON_FORMAT, [{ "QUERY PLAN": plan }])?.raw).toEqual(plan);
  });

  test("extractPlan falls back to raw rows", () => {
    const rows = [{ id: 1 }];
    expect(renderPlan(JSON_FORMAT, rows)?.raw).toEqual(rows);
    expect(renderPlan(JSON_FORMAT, [])).toBeNull();
  });

  test.each(MODES)(
    "reads the statement under the grammar it is handed, not under one its module resolves (%s)",
    (mode) => {
      const nesting = withBlockComment(GRAMMAR, "nesting");
      const flat = withBlockComment(GRAMMAR, "flat");
      expect(built(JSON_FORMAT, WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toBeNull();
      expect(built(JSON_FORMAT, SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toBe(
        `${mode === "estimate" ? "EXPLAIN (FORMAT JSON) " : "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "}${SELECT_BEHIND_A_FLAT_COMMENT}`,
      );
    },
  );

  test("draws a non-empty array as a costed plan", () => {
    const plan = [{ Plan: { "Node Type": "Seq Scan" } }];
    expect(drawnJson(plan)).toMatchObject({
      root: { label: "Seq Scan", role: "full-scan", children: [] },
      raw: plan,
      costing: { executed: false, plannedRows: 0, executionTimeMs: 0, totalRows: 0, totalCost: 0, findings: [] },
    });
  });

  test("rejects foreign shapes", () => {
    // Studio hands the renderer the rows a plan request answered, always a list: an empty list, and a QUERY PLAN cell
    // that holds no array, draw no plan.
    expect(renderPlan(JSON_FORMAT, [])).toBeNull();
    expect(renderPlan(JSON_FORMAT, [{ "QUERY PLAN": {} }])).toBeNull();
    expect(renderPlan(JSON_FORMAT, [{ "QUERY PLAN": [] }])).toBeNull();
  });
});

describe("the moved cases: postgres-text", () => {
  test("asks for a plain EXPLAIN in both modes, because the engine that needs this grammar has no ANALYZE", () => {
    expect(built(TEXT_FORMAT, "SELECT 1", "estimate")).toBe("EXPLAIN SELECT 1");
    expect(built(TEXT_FORMAT, "SELECT 1", "analyze")).toBe("EXPLAIN SELECT 1");
  });

  test("refuses a statement PostgreSQL's grammar does not explain", () => {
    expect(built(TEXT_FORMAT, "UPDATE t SET a = 1", "analyze")).toBeNull();
  });

  test("refuses a data-modifying CTE, the screen postgres-json applies for the same reason", () => {
    expect(
      built(TEXT_FORMAT, "WITH x AS (INSERT INTO t VALUES (1) RETURNING id) SELECT * FROM x", "analyze"),
    ).toBeNull();
  });

  test("keeps the rows as the engine printed them", () => {
    expect(renderPlan(TEXT_FORMAT, COCKROACH_ROWS)?.raw).toBe(
      [
        "distribution: local",
        "• group (hash)",
        "│ group by: name",
        "└── • hash join",
        "    │ equality: (id) = (cust)",
        "    ├── • scan",
        "    │     table: customers@customers_pkey",
        "    └── • filter",
        "        │ filter: amount > 10",
      ].join("\n"),
    );
  });

  test("a result with no rows at all is an empty plan, not a crash", () => {
    expect(renderPlan(TEXT_FORMAT, [])).toBeNull();
  });

  test("splits the cell into a tree, so a plan Materialize prints whole still nests", () => {
    const root = asTree(MATERIALIZE_ROWS);
    expect(root.label).toBe("EXPLAIN");
    expect(root.children.map((c) => c.label)).toEqual(["Explained Query:", "Target cluster: quickstart"]);
    const query = root.children[0];
    expect(query?.children.map((c) => c.label)).toEqual(["→Accumulable GroupAggregate"]);
    expect(query?.children[0]?.children.map((c) => c.label)).toEqual([
      "Simple aggregates: sum(#0{amount})",
      "→Differential Join %0:orders[#0{cust}] » %1:customers[#0{id}]",
    ]);
  });

  test("the raw tab shows the plan text the engine printed, blank padding dropped", () => {
    const model = renderPlan(TEXT_FORMAT, MATERIALIZE_ROWS);
    if (model === null || model.root === null) throw new Error("expected a tree plan");
    expect(model.raw).toBe(
      [
        "Explained Query:",
        "  →Accumulable GroupAggregate",
        "    Simple aggregates: sum(#0{amount})",
        "    →Differential Join %0:orders[#0{cust}] » %1:customers[#0{id}]",
        "      →Arrange (#0{cust})",
        "        →Read materialize.public.orders",
        "Target cluster: quickstart",
      ].join("\n"),
    );
  });

  test("a bulleted node's attribute lines become its detail, not children under it", () => {
    const root = asTree(COCKROACH_ROWS);
    const group = root.children.find((c) => c.label === "• group (hash)");
    expect(group?.detail).toBe("group by: name");
    expect(group?.children.map((c) => c.label)).toEqual(["• hash join"]);
  });

  test("a connector's width is the depth, so the two scans are siblings under the join", () => {
    expect(labels(asTree(COCKROACH_ROWS))).toEqual([
      "EXPLAIN",
      "distribution: local",
      "• group (hash)",
      "• hash join",
      "• scan",
      "• filter",
    ]);
  });

  test("every attribute of a node is kept, joined", () => {
    const rows = [{ info: "• scan" }, { info: "│ table: orders@orders_pkey" }, { info: "│ spans: FULL SCAN" }];
    expect(asTree(rows).detail).toBe("table: orders@orders_pkey, spans: FULL SCAN");
  });

  test("a line before the first bulleted node stays a node of its own", () => {
    expect(asTree(COCKROACH_ROWS).children[0]).toEqual({ label: "distribution: local", children: [] });
  });

  // Studio hands the renderer the rows a plan request answered, always a list of records, so a value that is no list
  // never reaches it.
  test.each<[string, Record<string, unknown>[]]>([
    ["no rows", []],
    ["a postgres-json plan", [{ Plan: { "Node Type": "Seq Scan" } }]],
    ["rows whose cells are not text", [{ info: ["• scan"] }]],
    ["rows whose cells are all blank", [{ info: "" }, { info: "   " }]],
  ])("%s reads as no plan", (_name, rows) => {
    expect(renderPlan(TEXT_FORMAT, rows)).toBeNull();
  });
});

describe("the moved cases: postgres-text-analyze", () => {
  test("asks for real timings only when the caller asked to analyze", () => {
    expect(built(TEXT_ANALYZE_FORMAT, "SELECT 1", "analyze")).toBe("EXPLAIN ANALYZE SELECT 1");
    expect(built(TEXT_ANALYZE_FORMAT, "SELECT 1", "estimate")).toBe("EXPLAIN SELECT 1");
  });

  test("applies the same screen, because EXPLAIN ANALYZE runs what it explains", () => {
    expect(built(TEXT_ANALYZE_FORMAT, "DELETE FROM t", "analyze")).toBeNull();
  });

  test("reads a plan the same way as the plain-EXPLAIN format", () => {
    expect(renderPlan(TEXT_ANALYZE_FORMAT, COCKROACH_ROWS)).toEqual(renderPlan(TEXT_FORMAT, COCKROACH_ROWS));
  });

  test.each(MODES)(
    "both text formats read the statement under the grammar they are handed, not under one their module resolves (%s)",
    (mode) => {
      const nesting = withBlockComment(GRAMMAR, "nesting");
      const flat = withBlockComment(GRAMMAR, "flat");
      expect(built(TEXT_FORMAT, WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toBeNull();
      expect(built(TEXT_FORMAT, SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toBe(
        `EXPLAIN ${SELECT_BEHIND_A_FLAT_COMMENT}`,
      );
      expect(built(TEXT_ANALYZE_FORMAT, WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toBeNull();
      expect(built(TEXT_ANALYZE_FORMAT, SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toBe(
        `${mode === "estimate" ? "EXPLAIN " : "EXPLAIN ANALYZE "}${SELECT_BEHIND_A_FLAT_COMMENT}`,
      );
    },
  );
});

/**
 * The agent's reading of an estimating plan, which only `postgres-json` is read by: Studio reads an overlay's reading
 * only on the explain format its engine declares.
 */
describe("the agent's reading", () => {
  test("a sequential scan is read as a full scan, with the engine's own estimates", () => {
    expect(summarisePlan(pgPlan({ "Node Type": "Seq Scan", "Total Cost": 210.5, "Plan Rows": 1000 }))).toEqual({
      access: "full-scan",
      estimatedRows: 1000,
      estimatedCost: 210.5,
    });
  });

  test("an index scan is read as an index access", () => {
    const summary = summarisePlan(pgPlan({ "Node Type": "Index Scan", "Total Cost": 8.3, "Plan Rows": 3 }));
    expect(summary.access).toBe("index");
    expect(summary.estimatedRows).toBe(3);
  });

  test("an index-only scan and a bitmap index scan are index access too", () => {
    for (const nodeType of ["Index Only Scan", "Bitmap Index Scan"]) {
      expect(summarisePlan(pgPlan({ "Node Type": nodeType })).access, nodeType).toBe("index");
    }
  });

  test("a plan that scans one relation and indexes another is mixed", () => {
    const summary = summarisePlan(
      pgPlan({
        "Node Type": "Hash Join",
        "Total Cost": 300,
        "Plan Rows": 50,
        Plans: [{ "Node Type": "Seq Scan" }, { "Node Type": "Index Scan" }],
      }),
    );
    expect(summary.access).toBe("mixed");
    // The ROOT's estimates, which are the whole plan's, not a child's.
    expect(summary.estimatedCost).toBe(300);
  });

  test("a plan whose nodes say nothing about access is unknown, not guessed", () => {
    expect(summarisePlan(pgPlan({ "Node Type": "Result" })).access).toBe("unknown");
  });

  test("a shape that is not a plan at all yields an unknown summary rather than throwing", () => {
    // The rows are an unchecked cast upstream, so this reading has to survive anything the engine or a driver produced.
    for (const rows of [[], [{ "QUERY PLAN": [] }], [{ "QUERY PLAN": "not a plan" }], [{ other: 1 }]]) {
      expect(summarisePlan(rows).access).toBe("unknown");
    }
  });

  test("a missing estimate is absent, never zero", () => {
    const summary = summarisePlan(pgPlan({ "Node Type": "Seq Scan" }));
    expect(summary.estimatedRows).toBeUndefined();
    expect(summary.estimatedCost).toBeUndefined();
  });

  test("PostgreSQL sets no uninterpreted step signal: its cost is weighed and its engine preempts", () => {
    // Deliberate, and argued in the summary's docblock rather than assumed here. A PG plan is full of nodes this reading
    // does not tally, `Sort`, `Hash Join`, `Aggregate`, none of which is a relation access, and flagging them would
    // close the gate on every plan the engine can produce while removing no hazard the numeric `Total Cost` ceiling and
    // the engine's own statement timeout do not already bound.
    const summary = summarisePlan(
      pgPlan({ "Node Type": "Sort", "Total Cost": 12, Plans: [{ "Node Type": "Index Scan" }] }),
    );
    expect(summary.access).toBe("index");
    expect(summary.uninterpretedStep).toBeUndefined();
  });
});
