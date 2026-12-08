/**
 * DuckDB's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * DuckDB explain strategy answered before the move.
 *
 * `tests/fixtures/plan/duckdb-json.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own DuckDB strategy tests, each on the function that now answers it:
 * a value Studio's reader was handed directly is carried in the one row DuckDB answers, its `explain_value` column
 * holding the value's JSON text beside `explain_key`.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, PLAN_LABEL_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/duckdb-json.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** DuckDB's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "duckdb-json";
const PREFIX = "EXPLAIN (FORMAT JSON) ";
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
  readonly plan: { readonly root: PlanNode; readonly raw: unknown } | null;
}
interface Golden {
  readonly format: string;
  readonly statements: readonly StatementGolden[];
  readonly plans: readonly PlanCase[];
}
const GOLDEN = golden as unknown as Golden;

/** The rows a case hands the renderer: its `rows`, or its `raw` where that is a list; undefined where it holds none. */
function rowsOf(planCase: PlanCase): Record<string, unknown>[] | undefined {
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

/**
 * The one row DuckDB answers a plan in: `explain_key`, which names the form, and `explain_value`, the plan's JSON text,
 * a text as it is.
 */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ explain_key: "physical_plan", explain_value: typeof raw === "string" ? raw : JSON.stringify(raw) }];
}

/**
 * How many of the golden's built texts, in both modes, the SDK's plan statement form refuses as more than one
 * statement.
 */
const REFUSED_BUILT_STATEMENTS = 26;

/** The statement `planStatement` builds, or null where it declines. */
function built(statement: string, mode: PlanMode, grammar: SqlGrammar = GRAMMAR): string | null {
  const answer = planStatement(FORMAT, statement, mode, grammar);
  return "statement" in answer ? answer.statement : null;
}

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(22);
    const lists = GOLDEN.plans.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(lists.length).toBe(14);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(10);
    const others = GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(7);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(1);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && !("raw" in planCase)).map(({ name }) => name),
    ).toEqual(["hands the rows through when the cell is not the plan text (2)"]);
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
      const rows = rowsOf(planCase);
      if (rows === undefined) continue;
      expect(asWritten(renderPlan(FORMAT, frozen(rows))), planCase.name).toEqual(planCase.plan);
    }
  });

  test("draws every case the golden holds as a parsed value from the one row that carries it", () => {
    for (const planCase of GOLDEN.plans) {
      if (rowsOf(planCase) !== undefined || !("raw" in planCase)) continue;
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
      const rows = rowsOf(planCase);
      if (rows === undefined) continue;
      const handed = frozen(rows);
      const answer = renderPlan(FORMAT, handed);
      const check = checkFunctionAnswer("/editor/plan/render", answer, [FORMAT, handed]);
      expect(check.kind, planCase.name).toBe("read");
      if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(planCase.plan);
    }
  });

  test("no estimate statement holds ANALYZE", () => {
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; DuckDB's
    // `EXPLAIN (FORMAT JSON)` never runs what it explains, and the prefix asks no analyze, which DuckDB would run.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement.startsWith(PREFIX), held.text).toBe(true);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError("DuckDB's plan functions read the explain format duckdb-json, not another-format");
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("every built statement is the statement behind EXPLAIN (FORMAT JSON)", () => {
    // DuckDB's execute honours bound params, and Studio binds them to a plan statement only where it is the statement
    // asked behind a prefix, so the placeholders keep their places and their order.
    let behind = 0;
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        const statement = built(held.text, mode);
        if (statement === null) continue;
        expect(statement, `${mode}: ${held.text}`).toBe(`${PREFIX}${held.text}`);
        behind++;
      }
    }
    expect(behind).toBe(260);
  });
});

/** The length of the longest label of a step tree. */
function longestLabel(node: PlanNode): number {
  return Math.max(node.label.length, ...node.children.map(longestLabel));
}

/**
 * The plan DuckDB 1.5.5 answers for `SELECT * FROM wide` over a table of `columns` INTEGER columns, each name 22
 * characters: one `SEQ_SCAN` whose `Projections` lists every column. The shape was read off a real in-process DuckDB
 * (`@duckdb/node-api`), the names generated here.
 */
function wideScan(columns: number): Record<string, unknown>[] {
  const names = Array.from({ length: columns }, (_, index) => `customer_attribute_${String(index).padStart(3, "0")}`);
  return carried([
    {
      name: "SEQ_SCAN",
      children: [],
      extra_info: {
        Table: "memory.main.wide",
        Type: "Sequential Scan",
        Projections: names,
        "Estimated Cardinality": "10",
      },
    },
  ]);
}

describe("the SDK's bounds", () => {
  test("a scan of 500 columns draws its plan, and the SDK's check reads it", () => {
    // DuckDB's reader writes what distinguishes a step into its label, since the plan view draws a step by its label,
    // so a wide table's scan carries every column there: 12,072 code units for 500 columns, past the 4,096 the SDK
    // once held a label to.
    const handed = frozen(wideScan(500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestLabel(plan.root)).toBe(12_072);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
    if (check.kind === "read") expect(asWritten(check.answer)).toEqual(asWritten(plan));
  });

  test("a label past the SDK's bound is refused by the SDK's check as over-bound", () => {
    const head = "SEQ_SCAN (Projections: ";
    const projections = "c".repeat(PLAN_LABEL_MAX_CHARACTERS + 1 - head.length - ")".length);
    const handed = frozen(carried([{ name: "SEQ_SCAN", children: [], extra_info: { Projections: projections } }]));
    const plan = renderPlan(FORMAT, handed);
    expect(plan?.root?.label.length).toBe(PLAN_LABEL_MAX_CHARACTERS + 1);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check).toMatchObject({ kind: "refused", refusal: "over-bound" });
  });
});

/**
 * The exact bytes of the one result cell, captured from DuckDB v1.5.5 (@duckdb/node-api
 * 1.5.5-r.4) for
 * `EXPLAIN (FORMAT JSON) SELECT c.name, o.total FROM customers c JOIN orders o
 *  ON o.customer_id = c.id WHERE o.total > 10 ORDER BY o.total LIMIT 3`.
 *
 * Kept as TEXT rather than as an object literal because text is what the cell holds:
 * the envelope parse leaves this as a String and the plan needs a second parse, which
 * is the thing the renderer's reading of the cell exists to do.
 *
 * This statement was chosen over a simpler one because its plan carries, in one
 * payload, every hazard a hand-written fixture would have missed: an `extra_info`
 * value that is an ARRAY of strings (`Projections`) beside values that are plain
 * strings, a node (`TOP_N`) that publishes NO `Estimated Cardinality` at all, and
 * leaf nodes whose `children` is an empty array.
 */
const LIVE_JOIN_PLAN = `[
    {
        "name": "TOP_N",
        "children": [
            {
                "name": "HASH_JOIN",
                "children": [
                    {
                        "name": "SEQ_SCAN",
                        "children": [],
                        "extra_info": {
                            "Table": "warehouse.main.customers",
                            "Type": "Sequential Scan",
                            "Projections": [
                                "id",
                                "name"
                            ],
                            "Estimated Cardinality": "5"
                        }
                    },
                    {
                        "name": "SEQ_SCAN",
                        "children": [],
                        "extra_info": {
                            "Table": "warehouse.main.orders",
                            "Type": "Sequential Scan",
                            "Projections": [
                                "customer_id",
                                "total"
                            ],
                            "Estimated Cardinality": "1"
                        }
                    }
                ],
                "extra_info": {
                    "Join Type": "INNER",
                    "Conditions": "id = customer_id",
                    "Estimated Cardinality": "1"
                }
            }
        ],
        "extra_info": {
            "Top": "3",
            "Order By": "o.total ASC"
        }
    }
]`;

/**
 * The same cell for `EXPLAIN (FORMAT JSON) SELECT 1`, captured from the same build.
 * The `DUMMY_SCAN` leaf carries an `extra_info` that is present but EMPTY, which is
 * the shape that decides whether a node with nothing to say is still named.
 */
const LIVE_TRIVIAL_PLAN = `[
    {
        "name": "PROJECTION",
        "children": [
            {
                "name": "DUMMY_SCAN",
                "children": [],
                "extra_info": {}
            }
        ],
        "extra_info": {
            "Projections": "1",
            "Estimated Cardinality": "1"
        }
    }
]`;

/**
 * What `EXPLAIN (ANALYZE, FORMAT JSON)` answers on the runs where the profiler
 * declines to serialise its tree - measured verbatim on 1.5.5 for
 * `EXPLAIN (ANALYZE, FORMAT JSON) INSERT INTO probe VALUES (42)` and for
 * `EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM customers` on a read-only
 * connection.
 *
 * The plan statement function never BUILDS that statement, so this payload can only
 * reach the renderer from a stored tab or an agent hydration. It is a record with
 * no `name`, so it must answer null rather than render a one-node tree labelled after
 * an error.
 */
const LIVE_ANALYZE_ERROR = `{
    "result": "error"
}`;

/** The plan drawn from `rows`, which must draw one. */
function drawn(rows: readonly Record<string, unknown>[]): Plan {
  const plan = renderPlan(FORMAT, rows);
  if (plan === null) throw new Error(`expected a plan, got none for ${JSON.stringify(rows)}`);
  return plan;
}

/** The root step drawn from `rows`. */
function treeOf(rows: readonly Record<string, unknown>[]): PlanNode {
  const { root } = drawn(rows);
  if (root === null) throw new Error(`expected a step tree, got none for ${JSON.stringify(rows)}`);
  return root;
}

function labelsOf(node: PlanNode): string[] {
  return [node.label, ...node.children.flatMap(labelsOf)];
}

function findNode(node: PlanNode, label: string): PlanNode | undefined {
  if (node.label === label) return node;
  for (const child of node.children) {
    const hit = findNode(child, label);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

describe("the moved cases: buildSql", () => {
  test("wraps a SELECT in the JSON explain form", () => {
    expect(built("SELECT 1", "estimate")).toBe("EXPLAIN (FORMAT JSON) SELECT 1");
  });

  test("builds the planning form for analyze too, because DuckDB's ANALYZE really runs the statement", () => {
    // Measured on 1.5.5, in the only way that settles it: after
    // `EXPLAIN (ANALYZE, FORMAT JSON) INSERT INTO probe VALUES (42)` the table held
    // one row, and after `EXPLAIN (ANALYZE, FORMAT JSON) UPDATE t SET x = 2` the row
    // really was 2. The plain form is the opposite - `EXPLAIN (FORMAT JSON) INSERT
    // INTO probe VALUES (7)` left the count where it was.
    //
    // The mode is therefore ignored rather than declined: the direct Explain action
    // always builds with mode "analyze" and refuses the run when the function declines,
    // so declining would switch the feature off instead of narrowing it, while
    // emitting the analyze form would run a statement the user only asked to see.
    expect(planStatement(FORMAT, "SELECT 1", "analyze", GRAMMAR)).toEqual(
      planStatement(FORMAT, "SELECT 1", "estimate", GRAMMAR),
    );
    expect(built("SELECT 1", "analyze")).toBe("EXPLAIN (FORMAT JSON) SELECT 1");
  });

  test("explains a CTE, which DuckDB plans without running", () => {
    expect(built("WITH t AS (SELECT 1 AS a) SELECT * FROM t", "analyze")).toBe(
      "EXPLAIN (FORMAT JSON) WITH t AS (SELECT 1 AS a) SELECT * FROM t",
    );
  });

  test("explains a statement behind a leading comment", () => {
    expect(built("-- note\nSELECT 1", "analyze")).toBe("EXPLAIN (FORMAT JSON) -- note\nSELECT 1");
  });

  test("declines a statement that is not a query", () => {
    expect(planStatement(FORMAT, "INSERT INTO t VALUES (1)", "analyze", GRAMMAR)).toEqual({ declined: null });
    expect(built("CHECKPOINT", "analyze")).toBeNull();
    expect(built("-- just a comment", "analyze")).toBeNull();
    expect(built("", "analyze")).toBeNull();
  });
});

describe("the moved cases: extractPlan", () => {
  test("parses the plan out of the explain_value cell", () => {
    const plan = drawn(carried(LIVE_JOIN_PLAN)).raw as Array<{ name: string }>;

    expect(Array.isArray(plan)).toBe(true);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.name).toBe("TOP_N");
  });

  test("hands the rows through when the cell is not the plan text: no plan is drawn of them", () => {
    // Nothing recognisable: the rows are the stored value, and they hold no DuckDB plan.
    expect(renderPlan(FORMAT, [{ other: 1 }])).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("keeps the text when it will not parse: no plan is drawn of it", () => {
    expect(renderPlan(FORMAT, carried("not json"))).toBeNull();
  });
});

describe("the moved cases: toPlan", () => {
  test("takes the single root out of the array DuckDB wraps the plan in", () => {
    // Measured: the parsed cell is an ARRAY, and it held exactly one node on all six
    // statements probed - a bare SELECT, a UNION ALL, two scalar subqueries, a
    // RECURSIVE CTE, a two-table join and a GROUP BY ... HAVING ... ORDER BY.
    const root = treeOf(carried(LIVE_JOIN_PLAN));

    expect(root.label).toBe("TOP_N (Top: 3 | Order By: o.total ASC)");
    expect(root.children).toHaveLength(1);
  });

  test("names a node by its operator and the extra_info that distinguishes it", () => {
    const labels = labelsOf(treeOf(carried(LIVE_JOIN_PLAN)));

    // An array value is joined, the way DuckDB's own box renderer lists projections.
    expect(labels).toContain(
      "SEQ_SCAN (Table: warehouse.main.customers | Type: Sequential Scan | Projections: id, name)",
    );
    expect(labels).toContain("HASH_JOIN (Join Type: INNER | Conditions: id = customer_id)");
  });

  test("names a node with nothing to say by its operator alone", () => {
    // DUMMY_SCAN's extra_info is present and empty; a node may also carry none at all.
    expect(labelsOf(treeOf(carried(LIVE_TRIVIAL_PLAN)))).toContain("DUMMY_SCAN");
    expect(treeOf([{ name: "SEQ_SCAN" }]).label).toBe("SEQ_SCAN");
  });

  test("drops an extra_info entry that describes nothing", () => {
    const root = treeOf([
      { name: "FILTER", extra_info: { Expression: "", Projections: [], Table: "t", "Table Index": 7 } },
    ]);

    // The empty string, the empty list and the non-textual value are all dropped -
    // keeping them would push the one entry that identifies the node off the row.
    expect(root.label).toBe("FILTER (Table: t)");
  });

  test("carries the planner's estimated cardinality as the row estimate", () => {
    // extra_info values are STRINGS on the wire ("5", not 5), so the number has to be
    // read out rather than assigned across.
    const root = treeOf(carried(LIVE_JOIN_PLAN));

    expect(findNode(root, "HASH_JOIN (Join Type: INNER | Conditions: id = customer_id)")?.metrics).toEqual({
      estRows: 1,
    });
    expect(
      findNode(root, "SEQ_SCAN (Table: warehouse.main.customers | Type: Sequential Scan | Projections: id, name)")
        ?.metrics,
    ).toEqual({ estRows: 5 });
  });

  test("reports no metrics for a node that publishes no estimate", () => {
    // TOP_N really carries only `Top` and `Order By` in the measured plan. A zero here
    // would be a fabricated measurement, and there are never actual rows or timings to
    // show at all: the analyze form is never emitted.
    const root = treeOf(carried(LIVE_JOIN_PLAN));

    expect(root.metrics).toBeUndefined();
    expect(treeOf([{ name: "SEQ_SCAN", extra_info: { "Estimated Cardinality": "many" } }]).metrics).toBeUndefined();
  });

  test("keeps the raw value beside the tree, for the raw JSON and AI tabs", () => {
    expect(drawn(carried(LIVE_TRIVIAL_PLAN))).toMatchObject({ raw: JSON.parse(LIVE_TRIVIAL_PLAN) });
  });

  test("accepts the plan still unparsed, because an older tab may hold the cell text", () => {
    // The cell holds the plan's JSON text encoded once more, so the reader is left with the text and parses it.
    expect(labelsOf(treeOf(carried(JSON.stringify(LIVE_TRIVIAL_PLAN))))).toContain("DUMMY_SCAN");
  });

  test("shows every root when the array carries more than one", () => {
    // Not a shape measured on 1.5.5 - every probed statement planned to a single root
    // - but the wire type is an array, and dropping siblings silently would be worse
    // than naming a parent the engine did not send.
    const root = treeOf([{ name: "PROJECTION" }, { name: "DUMMY_SCAN" }]);

    expect(root.label).toBe("2 plans");
    expect(root.children.map((child) => child.label)).toEqual(["PROJECTION", "DUMMY_SCAN"]);
  });

  test("ignores an array entry that is not a plan node", () => {
    expect(treeOf(carried([null, { name: "PROJECTION" }])).label).toBe("PROJECTION");
  });

  test("ignores a child that is not a plan node, and a children field that is not a list", () => {
    expect(treeOf([{ name: "PROJECTION", children: ["nope", { name: "SEQ_SCAN" }] }]).children.map((c) => c.label)) //
      .toEqual(["SEQ_SCAN"]);
    expect(treeOf([{ name: "PROJECTION", children: "nope" }]).children).toEqual([]);
  });

  test("returns null for the analyze payload DuckDB answers when profiling fails", () => {
    // `{"result":"error"}` is a real measured response of
    // `EXPLAIN (ANALYZE, FORMAT JSON)`. It is a record with no `name`, so it is not a
    // plan, and the honest answer is no tree rather than a node labelled after it.
    expect(renderPlan(FORMAT, carried(LIVE_ANALYZE_ERROR))).toBeNull();
    expect(renderPlan(FORMAT, [JSON.parse(LIVE_ANALYZE_ERROR)])).toBeNull();
  });

  test("returns null for a shape that is not a DuckDB plan", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, carried("not json"))).toBeNull();
    expect(renderPlan(FORMAT, carried({}))).toBeNull();
    expect(renderPlan(FORMAT, carried([]))).toBeNull();
    expect(renderPlan(FORMAT, [{ operator: "SEQ_SCAN" }])).toBeNull();
    expect(renderPlan(FORMAT, carried(42))).toBeNull();
  });

  test("gives up rather than unwrapping text forever", () => {
    // The ceiling on the unwrap loop. One hop is the only legitimate one - the result
    // cell holds the plan as JSON text - so a value that stays a string past the
    // ceiling is not a plan, and answering null hides the Explain tab instead of
    // looping over a payload that never resolves. The cell holds the nested text encoded
    // once more, so the reader is left with the nested text itself.
    const nested = JSON.stringify(JSON.stringify(JSON.stringify(LIVE_TRIVIAL_PLAN)));

    expect(renderPlan(FORMAT, carried(JSON.stringify(nested)))).toBeNull();
  });

  test("stops at a nesting ceiling rather than following a plan that never ends", () => {
    // Not a shape DuckDB emits - the deepest live plan measured here is nine nodes -
    // but the walk is recursive over server data, so the ceiling makes truncation
    // visible instead of letting a pathological payload run the stack out.
    let node: Record<string, unknown> = { name: "SEQ_SCAN", children: [] };
    for (let depth = 0; depth < 80; depth++) node = { name: "PROJECTION", children: [node] };
    const labels = labelsOf(treeOf([node]));

    expect(labels).toContain("plan truncated: nesting limit reached");
    expect(labels).not.toContain("SEQ_SCAN");
  });

  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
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
