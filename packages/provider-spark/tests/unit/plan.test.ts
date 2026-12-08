/**
 * Apache Spark's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * Spark explain strategy answered before the move.
 *
 * `tests/fixtures/plan/spark-text.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Spark strategy tests, each on the function that now answers it: a
 * plan Studio's reader was handed directly is carried in the one row Spark answers, its text in the row's `plan`
 * column. `tests/fixtures/plan/spark-explain-formatted.txt` is Studio's frozen copy of the plan text Apache Spark 4.2.0
 * answered in this package's capture, copied at the move; the integration test holds that the capture still decodes to
 * it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkFunctionAnswer, PLAN_DETAIL_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/spark-text.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Apache Spark's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "spark-text";
const PREFIX = "EXPLAIN FORMATTED ";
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

/** `rows` as their JSON text reads, frozen, each row too, as Studio hands them. */
function frozen(rows: readonly unknown[]): readonly Record<string, unknown>[] {
  return Object.freeze((asWritten(rows) as Record<string, unknown>[]).map((row) => Object.freeze(row)));
}

/** `value` as JSON reads it back, so an answer is compared as the golden file holds it. */
function asWritten(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** The one row a plan is carried in: `EXPLAIN FORMATTED` answers the plan text in its one column, `plan`. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ plan: raw }];
}

/**
 * How many of the golden's built texts, in both modes, the SDK's plan statement form refuses as more than one
 * statement.
 */
const REFUSED_BUILT_STATEMENTS = 28;

/** The statement `planStatement` builds, or null where it declines. */
function built(statement: string, mode: PlanMode, grammar: SqlGrammar = GRAMMAR): string | null {
  const answer = planStatement(FORMAT, statement, mode, grammar);
  return "statement" in answer ? answer.statement : null;
}

/** The plan drawn from the one row that carries `text`. */
function model(text: string) {
  return renderPlan(FORMAT, frozen(carried(text)));
}

function flatten(node: PlanNode): PlanNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(10);
    const lists = GOLDEN.plans.filter((planCase) => caseRows(planCase) !== undefined);
    expect(lists.length).toBe(8);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(4);
    const others = GOLDEN.plans.filter(
      (planCase) => caseRows(planCase) === undefined && "raw" in planCase && planCase.raw !== undefined,
    );
    expect(others.length).toBe(1);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(0);
    // The one case that holds neither a list nor a value: Studio's strategy was handed a result with no rows at all,
    // which a renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans
        .filter((planCase) => caseRows(planCase) === undefined && !("raw" in planCase))
        .map(({ name }) => name),
    ).toEqual(["extractPlan hands over the rows (2)"]);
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
    expect([builtCount, declined, worded]).toEqual([280, 404, 0]);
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
      expect(asWritten(renderPlan(FORMAT, frozen(carried(planCase.raw)))), planCase.name).toEqual(planCase.plan);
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
      const rows = caseRows(planCase) ?? ("raw" in planCase ? carried(planCase.raw) : undefined);
      if (rows === undefined) continue;
      const handed = frozen(rows);
      const answer = renderPlan(FORMAT, handed);
      const check = checkFunctionAnswer("/editor/plan/render", answer, [FORMAT, handed]);
      expect(check.kind, planCase.name).toBe("read");
      if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(planCase.plan);
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "Apache Spark's plan functions read the explain format spark-text, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("every built statement is the statement behind EXPLAIN FORMATTED", () => {
    // Bound params ride only on a plan statement that is the statement behind a prefix; Apache Spark's execute honours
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
    expect(behind).toBe(280);
  });
});

/** Generated column names, each 21 characters. */
function columnNames(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `column_name_${String(index).padStart(9, "0")}`);
}

/**
 * A scan of a parquet table of `columns` columns in the shape `EXPLAIN FORMATTED` answers, a numbered section below the
 * tree for each node: `fields` is what the section prints of the columns, the names generated here.
 */
function wideScan(columns: number, fields: string, schema: string): Record<string, unknown>[] {
  return carried(
    [
      "== Physical Plan ==",
      "* ColumnarToRow (2)",
      "+- Scan parquet spark_catalog.studio.wide (1)",
      "",
      "",
      "(1) Scan parquet spark_catalog.studio.wide",
      `Output [${columns}]: [${fields}]`,
      "Batched: true",
      "Location: InMemoryFileIndex [file:/warehouse/studio.db/wide]",
      `ReadSchema: struct<${schema}>`,
      "",
      "(2) ColumnarToRow [codegen id : 1]",
      `Input [${columns}]: [${fields}]`,
      "",
      "",
    ].join("\n"),
  );
}

/** Every field of a scan of `columns` columns printed, as Spark prints them with `spark.sql.debug.maxToStringFields` raised. */
function everyFieldPrinted(columns: number): Record<string, unknown>[] {
  const names = columnNames(columns);
  return wideScan(
    columns,
    names.map((name, index) => `${name}#${index}`).join(", "),
    names.map((name) => `${name}:int`).join(","),
  );
}

/** The length of the longest detail of a step tree. */
function longestDetail(node: PlanNode): number {
  return Math.max((node.detail ?? "").length, ...node.children.map(longestDetail));
}

describe("the SDK's bounds", () => {
  test("a scan of 3,000 columns as Spark prints it draws its plan, and the SDK's check reads it", () => {
    // Spark prints at most `spark.sql.debug.maxToStringFields` fields of a list (25 by default) and the count of the
    // rest, so a wide scan's detail stays short however many columns the table has.
    const shown = columnNames(24);
    const handed = frozen(
      wideScan(
        3000,
        `${shown.map((name, index) => `${name}#${index}`).join(", ")}, ... 2976 more fields`,
        `${shown.map((name) => `${name}:int`).join(",")},... 2976 more fields`,
      ),
    );
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestDetail(plan.root)).toBe(1_391);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
    if (check.kind === "read") expect(asWritten(check.answer)).toEqual(asWritten(plan));
  });

  test("a scan of 500 columns with every field printed draws its plan, and the SDK's check reads it", () => {
    const handed = frozen(everyFieldPrinted(500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestDetail(plan.root)).toBe(26_499);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
  });

  test("a detail past the SDK's bound is refused by the SDK's check as over-bound: a scan of 1,500 columns with every field printed", () => {
    const handed = frozen(everyFieldPrinted(1500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestDetail(plan.root)).toBe(80_000);
    expect(PLAN_DETAIL_MAX_CHARACTERS).toBeLessThan(80_000);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check).toMatchObject({ kind: "refused", refusal: "over-bound" });
  });
});

// Spark's answer to EXPLAIN FORMATTED for a grouped, sorted read of one parquet table, as measured.
const MEASURED = [
  "== Physical Plan ==",
  "AdaptiveSparkPlan (9)",
  "+- Sort (8)",
  "   +- Exchange (7)",
  "      +- HashAggregate (6)",
  "         +- Exchange (5)",
  "            +- HashAggregate (4)",
  "               +- Project (3)",
  "                  +- Filter (2)",
  "                     +- Scan parquet spark_catalog.p01db.t1 (1)",
  "",
  "",
  "(1) Scan parquet spark_catalog.p01db.t1",
  "Output [3]: [id#1481L, name#1482, day#1487]",
  "Batched: true",
  "ReadSchema: struct<id:bigint,name:string>",
  "",
  "(2) Filter",
  "Input [3]: [id#1481L, name#1482, day#1487]",
  "Condition : (isnotnull(id#1481L) AND (id#1481L > 0))",
  "",
  "(9) AdaptiveSparkPlan",
  "Output [2]: [name#1482, n#1523L]",
  "Arguments: isFinalPlan=false",
  "",
].join("\n");

// A join, in the form Spark draws every tree: `:-` before a child with a later sibling, `+-` before the last one, and
// `:` carrying the earlier sibling's column down.
const JOIN = [
  "== Physical Plan ==",
  "AdaptiveSparkPlan (6)",
  "+- BroadcastHashJoin Inner BuildRight (5)",
  "   :- Filter (2)",
  "   :  +- Scan parquet spark_catalog.studio.orders (1)",
  "   +- BroadcastExchange (4)",
  "      +- Scan parquet spark_catalog.studio.customers (3)",
  "",
  "",
  "(1) Scan parquet spark_catalog.studio.orders",
  "Output [2]: [id#1L, customer_id#2L]",
  "",
].join("\n");

/**
 * The plan text Apache Spark 4.2.0 answered to EXPLAIN FORMATTED in its capture, frozen once from that capture's
 * `local_relation` Arrow column by the provider's reader, copied from Studio's tree at the move.
 */
const CAPTURED_PLAN = readFileSync(
  join(import.meta.dir, "..", "fixtures", "plan", "spark-explain-formatted.txt"),
  "utf8",
);

describe("the moved cases: the statement", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
    expect(engine?.editor.plan?.statement).toBe("planStatement");
    expect(engine?.editor.plan?.render).toBe("renderPlan");
  });

  test("both modes send EXPLAIN FORMATTED for a statement led by SELECT or WITH", () => {
    for (const mode of MODES) {
      expect(built("SELECT 1", mode)).toBe("EXPLAIN FORMATTED SELECT 1");
      expect(built("WITH x AS (SELECT 1) SELECT * FROM x", mode)).toBe(
        "EXPLAIN FORMATTED WITH x AS (SELECT 1) SELECT * FROM x",
      );
      expect(built("/* note */ SELECT 1", mode)).toBe("EXPLAIN FORMATTED /* note */ SELECT 1");
    }
  });

  test.each(["INSERT INTO t VALUES (1)", "SHOW TABLES", "DROP TABLE t", "BEGIN SELECT 1; END"])(
    "%j is not explained",
    (sql) => {
      for (const mode of MODES) expect(planStatement(FORMAT, sql, mode, GRAMMAR)).toEqual({ declined: null });
    },
  );
});

describe("the moved cases: reading the plan", () => {
  test("reads the rows handed as they are: the first row's first column is the plan text, and no rows draw no plan", () => {
    expect(model(MEASURED)?.raw).toBe(MEASURED);
    expect(model("x")).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("the measured text becomes the tree, each node with its numbered details, and the raw text as printed", () => {
    const result = model(MEASURED);
    if (!result?.root) throw new Error("expected a tree");
    const labels = flatten(result.root).map((node) => node.label);
    expect(labels).toEqual([
      "AdaptiveSparkPlan (9)",
      "Sort (8)",
      "Exchange (7)",
      "HashAggregate (6)",
      "Exchange (5)",
      "HashAggregate (4)",
      "Project (3)",
      "Filter (2)",
      "Scan parquet spark_catalog.p01db.t1 (1)",
    ]);
    const byLabel = new Map(flatten(result.root).map((node) => [node.label, node]));
    expect(byLabel.get("Scan parquet spark_catalog.p01db.t1 (1)")?.detail).toBe(
      "Output [3]: [id#1481L, name#1482, day#1487]\nBatched: true\nReadSchema: struct<id:bigint,name:string>",
    );
    expect(byLabel.get("Filter (2)")?.detail).toBe(
      "Input [3]: [id#1481L, name#1482, day#1487]\nCondition : (isnotnull(id#1481L) AND (id#1481L > 0))",
    );
    expect(byLabel.get("Sort (8)")?.detail).toBeUndefined();
    expect(result.raw).toBe(MEASURED);
  });

  test("`:-` and `:` place a join's two inputs side by side", () => {
    const result = model(JOIN);
    if (!result?.root) throw new Error("expected a tree");
    const join = result.root.children[0];
    expect(join.label).toBe("BroadcastHashJoin Inner BuildRight (5)");
    expect(join.children.map((node) => node.label)).toEqual(["Filter (2)", "BroadcastExchange (4)"]);
    expect(join.children[0].children.map((node) => node.label)).toEqual([
      "Scan parquet spark_catalog.studio.orders (1)",
    ]);
    expect(join.children[1].children.map((node) => node.label)).toEqual([
      "Scan parquet spark_catalog.studio.customers (3)",
    ]);
  });

  test("a line with no number keeps no detail", () => {
    const result = model("== Physical Plan ==\nLocalTableScan [a#1]\n");
    if (!result?.root) throw new Error("expected a tree");
    expect(result.root).toEqual({ label: "LocalTableScan [a#1]", children: [] });
  });

  test.each<[string, readonly unknown[]]>([
    ["no rows", []],
    ["not rows", carried("== Physical Plan ==")],
    ["a row that is not a record", [42]],
    ["text with no physical plan", carried("== Parsed Logical Plan ==\nProject")],
    ["a physical plan with no tree line", carried("== Physical Plan ==\n\n(1) Scan")],
  ])("%s is a foreign shape and gives null", (_label, rows) => {
    expect(renderPlan(FORMAT, frozen(rows))).toBeNull();
  });

  test("the captured EXPLAIN FORMATTED text of 4.2.0 becomes its tree", () => {
    const text = CAPTURED_PLAN;
    const lines = text.split("\n");
    const start = lines.indexOf("== Physical Plan ==");
    const treeLines = lines.slice(start + 1, lines.indexOf("", start + 1));
    const result = model(text);
    if (!result?.root) throw new Error("expected a tree");
    const nodes = flatten(result.root);
    expect(nodes).toHaveLength(treeLines.length);
    for (const node of nodes) {
      expect(node.label).toMatch(/\(\d+\)$/);
      expect(node.detail ?? "").not.toBe("");
    }
    expect(result.raw).toBe(text);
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
