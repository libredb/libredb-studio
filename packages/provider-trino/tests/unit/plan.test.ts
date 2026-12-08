/**
 * Trino's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * Trino explain strategy answered before the move.
 *
 * `tests/fixtures/plan/trino-json.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Trino strategy tests, each on the function that now answers it:
 * a value Studio's reader was handed directly is carried in the one row Trino answers, its `Query Plan` column holding
 * the value's JSON text.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, PLAN_LABEL_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/trino-json.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Trino's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "trino-json";
const PREFIX = "EXPLAIN (FORMAT JSON) ";
const MODES: readonly PlanMode[] = ["estimate", "analyze"];
/** The one column of the one row Trino answers an EXPLAIN in, named exactly this on the wire (measured). */
const COLUMN = "Query Plan";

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

/** The one row Trino answers a plan in: its `Query Plan` column, the plan's JSON text, a text as it is. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ [COLUMN]: typeof raw === "string" ? raw : JSON.stringify(raw) }];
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
    expect(GOLDEN.plans.length).toBe(14);
    const lists = GOLDEN.plans.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(lists.length).toBe(5);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(2);
    const others = GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(8);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(4);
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
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; Trino's
    // `EXPLAIN (FORMAT JSON)` never runs what it explains, and `EXPLAIN ANALYZE`, which runs it, is never built.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement.startsWith(PREFIX), held.text).toBe(true);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError("Trino's plan functions read the explain format trino-json, not another-format");
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });
});

/** The length of the longest label of a step tree. */
function longestLabel(node: PlanNode): number {
  return Math.max(node.label.length, ...node.children.map(longestLabel));
}

/**
 * A plan of `SELECT * FROM wide` over a table of `columns` INTEGER columns, each name 22 characters, in the shape of
 * the plans Trino 476 answers in the golden: one fragment, an `Output` whose `columnNames` descriptor lists every column,
 * over a `TableScan` whose details assign each. The names are generated here.
 */
function wideOutput(columns: number): Record<string, unknown>[] {
  const names = Array.from({ length: columns }, (_, index) => `customer_attribute_${String(index).padStart(3, "0")}`);
  return carried({
    "0": {
      id: "6",
      name: "Output",
      descriptor: { columnNames: `[${names.join(", ")}]` },
      outputs: [],
      details: [],
      estimates: [],
      children: [
        {
          id: "0",
          name: "TableScan",
          descriptor: { table: "memory:default.wide" },
          details: names.map((name) => `${name} := ${name}:integer:REGULAR`),
          estimates: [{ outputRowCount: 10, cpuCost: 500 }],
          children: [],
        },
      ],
    },
  });
}

describe("the SDK's bounds", () => {
  test("an output of 500 columns draws its plan, and the SDK's check reads it", () => {
    // Trino's reader writes the descriptor into the label, as Trino's own text plan does, since the plan view draws a
    // step by its label, so a wide table's Output carries every column there: 12,022 code units for 500 columns, past
    // the 4,096 the SDK once held a label to.
    const handed = frozen(wideOutput(500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide output");
    expect(longestLabel(plan.root)).toBe(12_022);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
    if (check.kind === "read") expect(asWritten(check.answer)).toEqual(asWritten(plan));
  });

  test("a label past the SDK's bound is refused by the SDK's check as over-bound", () => {
    const head = "Output[columnNames = ";
    const columnNames = "c".repeat(PLAN_LABEL_MAX_CHARACTERS + 1 - head.length - "]".length);
    const handed = frozen(carried({ "0": { name: "Output", descriptor: { columnNames }, children: [] } }));
    const plan = renderPlan(FORMAT, handed);
    const output = plan?.root?.children[0];
    expect(output?.label.length).toBe(PLAN_LABEL_MAX_CHARACTERS + 1);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check).toMatchObject({ kind: "refused", refusal: "over-bound" });
  });
});

/**
 * The exact bytes of the one result cell, captured from Trino 476 for
 * `EXPLAIN (FORMAT JSON) SELECT count(*) FROM tpch.sf1.nation`.
 *
 * Kept as TEXT rather than as an object literal because text is what the cell holds:
 * the envelope parse leaves this as a String and the plan needs a second parse, which
 * is the thing the renderer's reading of the cell exists to do. The shape is also the
 * one that settled the plan tree - TWO fragments, linked by a `RemoteSource` naming
 * fragment 1, with the scan in the second - and it carries the two hazards a
 * hand-written fixture would have missed: descriptor entries whose value is `""` or
 * `"[]"` (Trino's own text renderer drops those), and a cost that is the STRING "NaN"
 * rather than a number.
 */
const LIVE_COUNT_PLAN = `{
  "0" : {
    "id" : "9",
    "name" : "Output",
    "descriptor" : {
      "columnNames" : "[_col0]"
    },
    "outputs" : [ {
      "type" : "bigint",
      "name" : "count"
    } ],
    "details" : [ "_col0 := count" ],
    "estimates" : [ {
      "outputRowCount" : 1.0,
      "outputSizeInBytes" : 9.0,
      "cpuCost" : 0.0,
      "memoryCost" : 0.0,
      "networkCost" : 0.0
    } ],
    "children" : [ {
      "id" : "4",
      "name" : "Aggregate",
      "descriptor" : {
        "type" : "FINAL",
        "keys" : "",
        "hash" : "[]"
      },
      "outputs" : [ {
        "type" : "bigint",
        "name" : "count"
      } ],
      "details" : [ "count := count(count_0)" ],
      "estimates" : [ {
        "outputRowCount" : 1.0,
        "outputSizeInBytes" : 9.0,
        "cpuCost" : 225.0,
        "memoryCost" : 9.0,
        "networkCost" : 0.0
      } ],
      "children" : [ {
        "id" : "183",
        "name" : "LocalExchange",
        "descriptor" : {
          "partitioning" : "SINGLE",
          "isReplicateNullsAndAny" : "",
          "hashColumn" : "[]",
          "arguments" : "[]"
        },
        "outputs" : [ {
          "type" : "bigint",
          "name" : "count_0"
        } ],
        "details" : [ ],
        "estimates" : [ {
          "outputRowCount" : 25.0,
          "outputSizeInBytes" : 225.0,
          "cpuCost" : 0.0,
          "memoryCost" : 0.0,
          "networkCost" : 0.0
        } ],
        "children" : [ {
          "id" : "189",
          "name" : "RemoteSource",
          "descriptor" : {
            "sourceFragmentIds" : "[1]"
          },
          "outputs" : [ {
            "type" : "bigint",
            "name" : "count_0"
          } ],
          "details" : [ ],
          "estimates" : [ ],
          "children" : [ ]
        } ]
      } ]
    } ]
  },
  "1" : {
    "id" : "187",
    "name" : "Aggregate",
    "descriptor" : {
      "type" : "PARTIAL",
      "keys" : "",
      "hash" : "[]"
    },
    "outputs" : [ {
      "type" : "bigint",
      "name" : "count_0"
    } ],
    "details" : [ "count_0 := count(*)" ],
    "estimates" : [ {
      "outputRowCount" : 25.0,
      "outputSizeInBytes" : 225.0,
      "cpuCost" : "NaN",
      "memoryCost" : "NaN",
      "networkCost" : "NaN"
    } ],
    "children" : [ {
      "id" : "0",
      "name" : "TableScan",
      "descriptor" : {
        "table" : "tpch:sf1:nation"
      },
      "outputs" : [ ],
      "details" : [ ],
      "estimates" : [ {
        "outputRowCount" : 25.0,
        "outputSizeInBytes" : 0.0,
        "cpuCost" : 0.0,
        "memoryCost" : 0.0,
        "networkCost" : 0.0
      } ],
      "children" : [ ]
    } ]
  }
}`;

/**
 * Captured from Trino 476 for `EXPLAIN (FORMAT JSON) SELECT 1 AS a` - the
 * single-fragment shape, and the one whose descriptor is an EMPTY object (`Values`).
 */
const LIVE_SINGLE_FRAGMENT_PLAN = `{
  "0" : {
    "id" : "5",
    "name" : "Output",
    "descriptor" : {
      "columnNames" : "[a]"
    },
    "outputs" : [ {
      "type" : "integer",
      "name" : "expr"
    } ],
    "details" : [ "a := expr" ],
    "estimates" : [ {
      "outputRowCount" : 1.0,
      "outputSizeInBytes" : 5.0,
      "cpuCost" : 0.0,
      "memoryCost" : 0.0,
      "networkCost" : 0.0
    } ],
    "children" : [ {
      "id" : "0",
      "name" : "Values",
      "descriptor" : { },
      "outputs" : [ {
        "type" : "integer",
        "name" : "expr"
      } ],
      "details" : [ "(integer '1')" ],
      "estimates" : [ {
        "outputRowCount" : 1.0,
        "outputSizeInBytes" : 5.0,
        "cpuCost" : 0.0,
        "memoryCost" : 0.0,
        "networkCost" : 0.0
      } ],
      "children" : [ ]
    } ]
  }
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

  test("builds the same statement for analyze, because Trino's EXPLAIN never executes", () => {
    // Measured on 476, and this is the whole reason `EXPLAIN ANALYZE` is not emitted
    // here: `EXPLAIN (FORMAT JSON) INSERT INTO memory.default.probe VALUES (42)`
    // FINISHED and the table still held 0 rows, while `EXPLAIN ANALYZE INSERT INTO
    // memory.default.probe VALUES (7)` took the row count from 0 to 1. The direct
    // Explain action always builds with mode "analyze" (use-query-execution.ts), so
    // declining there would disable the feature, and emitting EXPLAIN ANALYZE
    // would run the statement the user only asked to see.
    expect(planStatement(FORMAT, "SELECT 1", "analyze", GRAMMAR)).toEqual(
      planStatement(FORMAT, "SELECT 1", "estimate", GRAMMAR),
    );
    expect(built("SELECT 1", "analyze")).toBe("EXPLAIN (FORMAT JSON) SELECT 1");
  });

  test("explains a CTE, which Trino plans without running", () => {
    expect(built("WITH t AS (SELECT 1 AS a) SELECT * FROM t", "analyze")).toBe(
      "EXPLAIN (FORMAT JSON) WITH t AS (SELECT 1 AS a) SELECT * FROM t",
    );
  });

  test("explains a statement behind a leading comment", () => {
    expect(built("-- note\nSELECT 1", "analyze")).toBe("EXPLAIN (FORMAT JSON) -- note\nSELECT 1");
  });

  test("reads a block comment FLAT, the way Trino does", () => {
    // The dialect fact the function reads the handed grammar for. Measured on 476:
    // `SELECT /* a /* b */ 1 AS a` returns the column, so the first `*/` closed the
    // run and what follows is the statement. A nesting reader would see the whole
    // rest as comment text and refuse to classify - hiding the Explain button on a
    // statement Trino explains perfectly well.
    expect(built("/* a /* b */ SELECT 1", "analyze")).toBe("EXPLAIN (FORMAT JSON) /* a /* b */ SELECT 1");
  });

  test("declines a statement that is not a query", () => {
    expect(planStatement(FORMAT, "INSERT INTO t VALUES (1)", "analyze", GRAMMAR)).toEqual({ declined: null });
    expect(built("SHOW CATALOGS", "analyze")).toBeNull();
    expect(built("-- just a comment", "analyze")).toBeNull();
    expect(built("", "analyze")).toBeNull();
  });
});

describe("the moved cases: extractPlan", () => {
  test("parses the plan out of the Query Plan cell", () => {
    const plan = drawn(carried(LIVE_COUNT_PLAN)).raw as Record<string, { name: string }>;
    expect(Object.keys(plan)).toEqual(["0", "1"]);
    expect(plan["0"]?.name).toBe("Output");
    expect(plan["1"]?.name).toBe("Aggregate");
  });

  test("hands the rows through when the cell is not the plan text: no plan is drawn of them", () => {
    // Nothing recognisable: the rows are the stored value, and they hold no Trino plan.
    expect(renderPlan(FORMAT, [{ other: 1 }])).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("keeps the text when it will not parse: no plan is drawn of it", () => {
    expect(renderPlan(FORMAT, carried("not json"))).toBeNull();
  });
});

describe("the moved cases: toPlan", () => {
  test("builds one subtree per fragment, in numeric order under a synthetic root", () => {
    const root = treeOf(carried(LIVE_COUNT_PLAN));

    expect(root.label).toBe("2 fragments");
    expect(root.children.map((child) => child.label)).toEqual(["Fragment 0", "Fragment 1"]);
  });

  test("renders a node the way Trino's own text plan names it", () => {
    const root = treeOf(carried(LIVE_COUNT_PLAN));

    // Trino's text EXPLAIN of the same statement writes `Output[columnNames =
    // [_col0]]`, `Aggregate[type = FINAL]` and `TableScan[table = tpch:sf1:nation]`,
    // and the descriptor entries it drops there (`keys` is `""`, `hash` is `"[]"`) are
    // dropped here too - an empty value describes nothing and would crowd out the one
    // that does.
    const labels = labelsOf(root);
    expect(labels).toContain("Output[columnNames = [_col0]]");
    expect(labels).toContain("Aggregate[type = FINAL]");
    expect(labels).toContain("TableScan[table = tpch:sf1:nation]");
    expect(labels).toContain("LocalExchange[partitioning = SINGLE]");
    expect(labels).toContain("RemoteSource[sourceFragmentIds = [1]]");
  });

  test("a node with an empty descriptor is named by itself alone", () => {
    expect(labelsOf(treeOf(carried(LIVE_SINGLE_FRAGMENT_PLAN)))).toContain("Values");
  });

  test("keeps the single fragment's own subtree when there is only one", () => {
    const root = treeOf(carried(LIVE_SINGLE_FRAGMENT_PLAN));

    expect(root.label).toBe("Fragment 0");
    expect(root.children).toHaveLength(1);
  });

  test("carries the planner's own estimates as metrics", () => {
    const root = treeOf(carried(LIVE_COUNT_PLAN));

    expect(findNode(root, "Aggregate[type = FINAL]")?.metrics).toEqual({ estRows: 1, estCost: 225 });
    expect(findNode(root, "TableScan[table = tpch:sf1:nation]")?.metrics).toEqual({ estRows: 25, estCost: 0 });
  });

  test("drops a cost the planner could not compute instead of reading NaN as a number", () => {
    // Measured: the PARTIAL aggregate's estimates carry `"cpuCost" : "NaN"` - a JSON
    // STRING, not a number - because the fragment's inputs are not known when it is
    // costed. Row count is still real, so the node keeps that and loses only the cost.
    const root = treeOf(carried(LIVE_COUNT_PLAN));

    expect(findNode(root, "Aggregate[type = PARTIAL]")?.metrics).toEqual({ estRows: 25 });
  });

  test("carries the node's own details line as its detail", () => {
    const root = treeOf(carried(LIVE_COUNT_PLAN));

    expect(findNode(root, "Aggregate[type = FINAL]")?.detail).toBe("count := count(count_0)");
    expect(findNode(root, "LocalExchange[partitioning = SINGLE]")?.detail).toBeUndefined();
  });

  test("keeps the raw value beside the tree, for the raw JSON and AI tabs", () => {
    expect(drawn(carried(LIVE_SINGLE_FRAGMENT_PLAN))).toMatchObject({ raw: JSON.parse(LIVE_SINGLE_FRAGMENT_PLAN) });
  });

  test("accepts the plan still unparsed, because an older tab may hold the cell text", () => {
    // The cell holds the plan's JSON text encoded once more, so the reader is left with the text and parses it.
    expect(treeOf(carried(JSON.stringify(LIVE_SINGLE_FRAGMENT_PLAN))).label).toBe("Fragment 0");
  });

  test("returns null for a shape that is not a Trino plan", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, carried("not json"))).toBeNull();
    expect(renderPlan(FORMAT, carried({}))).toBeNull();
    expect(renderPlan(FORMAT, [{ name: "Output" }])).toBeNull();
    expect(renderPlan(FORMAT, carried([{ name: "Output" }]))).toBeNull();
    expect(renderPlan(FORMAT, carried({ "0": { id: "1" } }))).toBeNull();
  });

  test("gives up rather than unwrapping text forever", () => {
    // The ceiling on the unwrap loop. One hop is the only legitimate one - the result
    // cell holds the plan as JSON text - so a value that stays a string past the
    // ceiling is not a plan, and answering null hides the Explain tab instead of
    // looping over a payload that never resolves to an object. The cell holds the nested
    // text encoded once more, so the reader is left with the nested text itself.
    const nested = JSON.stringify(JSON.stringify(JSON.stringify(LIVE_SINGLE_FRAGMENT_PLAN)));

    expect(renderPlan(FORMAT, carried(JSON.stringify(nested)))).toBeNull();
  });

  test("orders fragments numerically, not lexicographically", () => {
    // `Object.keys` hands them back in insertion order and a string sort would put
    // fragment 10 between 1 and 2. A ten-fragment plan is ordinary on a join-heavy
    // statement, so this is a real ordering and not a synthetic one.
    const many: Record<string, unknown> = {};
    for (const id of ["2", "10", "1"]) many[id] = { id, name: "Output", children: [] };
    const root = treeOf(carried(many));

    expect(root.children.map((child) => child.label)).toEqual(["Fragment 1", "Fragment 2", "Fragment 10"]);
  });

  test("orders fragments textually once any id is not a number", () => {
    // No Trino release measured here keys a fragment by anything but a number; this is the
    // fallback a future one would meet, and it still has to give a stable order.
    const many: Record<string, unknown> = {};
    for (const id of ["stage-b", "2", "stage-a"]) many[id] = { id, name: "Output", children: [] };
    const root = treeOf(carried(many));

    expect(root.children.map((child) => child.label)).toEqual(["Fragment 2", "Fragment stage-a", "Fragment stage-b"]);
  });

  test("stops at a nesting ceiling rather than following a plan that never ends", () => {
    // Not a shape Trino emits - the deepest live plan here is four nodes - but the
    // walk is recursive over server data, so the ceiling makes truncation visible
    // instead of letting a pathological payload run the stack out.
    let node: Record<string, unknown> = { name: "TableScan", children: [] };
    for (let depth = 0; depth < 80; depth++) node = { name: "Project", children: [node] };
    const labels = labelsOf(treeOf(carried({ "0": node })));

    expect(labels).toContain("plan truncated: nesting limit reached");
    expect(labels).not.toContain("TableScan");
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
