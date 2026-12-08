/**
 * Couchbase's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * Couchbase explain strategy answered before the move.
 *
 * `tests/fixtures/plan/couchbase-json.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at
 * the parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it
 * in both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand,
 * and this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts
 * compiled by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Couchbase strategy tests, each on the function that now answers
 * it: a value Studio's reader was handed directly is carried in the one row Couchbase answers, its `plan` member.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix, grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/couchbase-json.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Couchbase's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
/** A grammar no engine of the package states: Couchbase's own facts with block comments that nest. */
const NESTING_GRAMMAR: SqlGrammar = grammarFromFacts({ ...facts, blockComment: "nesting" });
const FORMAT = "couchbase-json";
const PREFIX = "EXPLAIN ";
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

/**
 * The one list case whose golden plan was drawn from a raw value other than the one its rows store: Studio's strategy
 * was handed the EXPLAIN rows themselves as the stored value, while the rows, handed to the renderer, store the plan
 * their one row carries. Its step tree is the same; its raw value is the plan, not the rows.
 */
const ROWS_STORE_THE_PLAN = "toRenderModel unwraps the EXPLAIN row shapes extractPlan may have stored (2)";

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

/** The one row Couchbase answers a plan in: its `plan` member holding the plan itself, beside the statement's text. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ plan: raw }];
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
    expect(GOLDEN.plans.length).toBe(21);
    const lists = GOLDEN.plans.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(lists.length).toBe(5);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(2);
    const others = GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(15);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(10);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && !("raw" in planCase)).map(({ name }) => name),
    ).toEqual(["extractPlan falls back to the raw rows when no plan field is present (3)"]);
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
      const drawn = asWritten(renderPlan(FORMAT, frozen(rows)));
      if (planCase.name === ROWS_STORE_THE_PLAN) {
        // The step tree the golden holds, drawn from the plan the one row carries, which is the raw value.
        const [row] = rows;
        expect(drawn).toEqual({ root: planCase.plan?.root, raw: row?.plan });
      } else expect(drawn, planCase.name).toEqual(planCase.plan);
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
      if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(asWritten(answer));
    }
  });

  test("no estimate statement holds ANALYZE", () => {
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; Couchbase's EXPLAIN
    // never runs what it explains, and the prefix asks no analyze.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement, held.text).toBe(`${PREFIX}${held.text}`);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "Couchbase's plan functions read the explain format couchbase-json, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  // Couchbase's grammar ends a line comment at a lone carriage return, the SDK's default grammar does not: the function
  // reads the leading keyword under the default one, as Studio's strategy did, so the SELECT behind such a comment is
  // declined. Studio's route refuses that text before the function is called, as more than one statement under the
  // engine's grammar, so no request's answer depends on it.
  test.each([
    ["the manifest's own", GRAMMAR],
    ["one whose block comments nest", NESTING_GRAMMAR],
  ])("the statement is read under the SDK's default grammar, whatever grammar is handed (%s)", (_label, grammar) => {
    const behindCarriageReturn = "-- c\rSELECT 1";
    expect(classifySelectPrefix(behindCarriageReturn, grammar)).not.toBeNull();
    for (const mode of MODES) {
      expect(planStatement(FORMAT, behindCarriageReturn, mode, grammar)).toEqual({ declined: null });
      for (const held of GOLDEN.statements) {
        expect(planStatement(FORMAT, held.text, mode, grammar), `${mode}: ${held.text}`).toEqual(held[mode]);
      }
    }
  });
});

// Shape verified against a live Couchbase Server 8.0.2 node: the plan tree nests
// under both "~children" (array) and "~child" (single operator).
const PLAN = {
  "#operator": "Sequence",
  "~children": [
    {
      "#operator": "IndexScan3",
      index: "idx_hotel_city",
      keyspace: "hotel",
      scope: "inventory",
      bucket: "travel",
      using: "gsi",
    },
    { "#operator": "Fetch", keyspace: "hotel", scope: "inventory", bucket: "travel" },
    {
      "#operator": "Parallel",
      "~child": {
        "#operator": "Sequence",
        "~children": [{ "#operator": "InitialProject", result_terms: [{ expr: "self", star: true }] }],
      },
    },
  ],
};

/** The plan drawn from `rows`, which must draw one. */
function drawn(rows: readonly Record<string, unknown>[]): Plan {
  const plan = renderPlan(FORMAT, rows);
  if (plan === null) throw new Error(`expected a plan, got none for ${JSON.stringify(rows)}`);
  return plan;
}

/** The root step drawn from `rows`. */
function treeRoot(rows: readonly Record<string, unknown>[]): PlanNode {
  const { root } = drawn(rows);
  if (root === null) throw new Error(`expected a step tree, got none for ${JSON.stringify(rows)}`);
  return root;
}

describe("the moved cases", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
  });

  test("buildSql prefixes EXPLAIN in estimate mode", () => {
    expect(built("SELECT * FROM hotel", "estimate")).toBe("EXPLAIN SELECT * FROM hotel");
    expect(built("  SELECT 1", "estimate")).toBe("EXPLAIN   SELECT 1");
  });

  // SQL++ has no EXPLAIN ANALYZE, and a plan function writes a statement only, so it cannot
  // reach the request-level profile parameter that would carry real timings. The
  // estimate is therefore returned for both modes, exactly as SQLite's package (its
  // src/plan.ts) does for EXPLAIN QUERY PLAN. Declining analyze instead would kill the
  // direct Explain action outright: `useQueryExecution` in Studio's use-query-execution.ts builds that action
  // with mode "analyze" and refuses the run when the function declines it.
  test("buildSql returns the estimate plan in analyze mode, matching SQLite's package", () => {
    expect(built("SELECT * FROM hotel", "analyze")).toBe("EXPLAIN SELECT * FROM hotel");
  });

  test("buildSql declines a non-SELECT in analyze mode too", () => {
    expect(built("UPDATE hotel SET city = 'Bursa'", "analyze")).toBeNull();
  });

  test("buildSql returns null for non-SELECT statements", () => {
    expect(planStatement(FORMAT, "UPDATE hotel SET city = 'Bursa'", "estimate", GRAMMAR)).toEqual({ declined: null });
    expect(built("EXPLAIN SELECT 1", "estimate")).toBeNull();
    expect(built("INFER `travel`", "estimate")).toBeNull();
  });

  test("extractPlan stores the plan carried by the EXPLAIN result row", () => {
    expect(drawn([{ plan: PLAN, text: "SELECT * FROM hotel" }]).raw).toEqual(PLAN);
  });

  test("extractPlan falls back to the raw rows when no plan field is present: no plan is drawn of them", () => {
    expect(renderPlan(FORMAT, [{ nope: 1 }])).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("toPlan walks the operator tree, keeping the raw plan alongside it", () => {
    const plan = drawn(carried(PLAN));
    expect(plan).toEqual({ root: expect.anything(), raw: PLAN });
    const root = treeRoot(carried(PLAN));
    expect(root.label).toBe("Sequence");
    expect(root.children.map((child) => child.label)).toEqual(["IndexScan3", "Fetch", "Parallel"]);
  });

  test("toPlan follows the single-operator ~child key, not just ~children", () => {
    const parallel = treeRoot(carried(PLAN)).children[2];
    expect(parallel?.children.map((child) => child.label)).toEqual(["Sequence"]);
    expect(parallel?.children[0]?.children.map((child) => child.label)).toEqual(["InitialProject"]);
  });

  test("toPlan puts keyspace path and index name in detail", () => {
    const children = treeRoot(carried(PLAN)).children;
    expect(children[0]?.detail).toBe("travel.inventory.hotel index: idx_hotel_city");
    expect(children[1]?.detail).toBe("travel.inventory.hotel");
    expect(children[2]?.detail).toBeUndefined();
    expect(treeRoot(carried({ "#operator": "IndexScan3", index: "idx_city" })).detail).toBe("index: idx_city");
  });

  test("toPlan ignores tilde keys that do not carry operators", () => {
    const root = treeRoot(
      carried({
        "#operator": "Sequence",
        "~versions": ["8.0.2"],
        "~children": [{ notAnOperator: true }, { "#operator": "Fetch" }],
      }),
    );
    expect(root.children.map((child) => child.label)).toEqual(["Fetch"]);
  });

  test("toPlan maps cost-based optimizer estimates onto estCost and estRows", () => {
    expect(treeRoot(carried({ "#operator": "PrimaryScan3", cost: 12.5, cardinality: 3 })).metrics).toEqual({
      estCost: 12.5,
      estRows: 3,
    });
    expect(
      treeRoot(
        carried({
          "#operator": "IndexScan3",
          optimizer_estimates: { cardinality: 187, cost: 20.32, fr_cost: 10.6, size: 25 },
        }),
      ).metrics,
    ).toEqual({ estCost: 20.32, estRows: 187 });
    expect(treeRoot(carried({ "#operator": "Fetch", cost: 4 })).metrics).toEqual({ estCost: 4 });
  });

  test("toPlan omits metrics when estimates are absent, sentinel or non-numeric", () => {
    expect(treeRoot(carried({ "#operator": "Fetch" })).metrics).toBeUndefined();
    // -1 is what Couchbase writes when the optimizer produced no estimate.
    expect(treeRoot(carried({ "#operator": "Fetch", cost: -1, cardinality: -1 })).metrics).toBeUndefined();
    expect(treeRoot(carried({ "#operator": "Fetch", cost: "cheap", cardinality: Number.NaN })).metrics).toBeUndefined();
    expect(
      treeRoot(carried({ "#operator": "Fetch", optimizer_estimates: { cost: -1, cardinality: null } })).metrics,
    ).toBeUndefined();
    expect(treeRoot(carried({ "#operator": "Fetch", optimizer_estimates: "none" })).metrics).toBeUndefined();
  });

  test("toPlan unwraps the EXPLAIN row shapes extractPlan may have stored", () => {
    expect(treeRoot(carried({ plan: PLAN })).label).toBe("Sequence");
    expect(treeRoot(carried([{ plan: PLAN }])).label).toBe("Sequence");
  });

  test("toPlan rejects shapes that are not Couchbase plans", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, carried("EXPLAIN"))).toBeNull();
    expect(renderPlan(FORMAT, carried({}))).toBeNull();
    expect(renderPlan(FORMAT, carried([]))).toBeNull();
    expect(renderPlan(FORMAT, [{ id: 3, parent: 0, detail: "SCAN employee" }])).toBeNull();
    expect(renderPlan(FORMAT, carried({ "#operator": 7 }))).toBeNull();
    // Unwrapping is depth-bounded so a pathological wrapper chain cannot loop.
    expect(renderPlan(FORMAT, carried({ plan: { plan: { plan: { plan: PLAN } } } }))).toBeNull();
  });

  // SQL++ spells a CTE differently - `WITH alias AS (<expression>)` binds a value
  // rather than a subquery - and both forms were live-verified accepted behind
  // `EXPLAIN` on Couchbase 8.0.2. Couchbase's EXPLAIN describes without running, so
  // there is no write that could hide in a binding.
  test("buildSql explains a WITH binding and a commented SELECT", () => {
    const withBinding = "WITH t AS ([{'x':1}]) SELECT * FROM t";
    expect(built(withBinding, "analyze")).toBe(`EXPLAIN ${withBinding}`);
    expect(built("-- note\nSELECT RAW 1", "estimate")).toBe("EXPLAIN -- note\nSELECT RAW 1");
    expect(built("/* note */ SELECT RAW 1", "estimate")).toBe("EXPLAIN /* note */ SELECT RAW 1");
  });

  test("buildSql still declines a comment with no statement behind it", () => {
    expect(built("-- only a comment", "analyze")).toBeNull();
    expect(built("/* only a comment */", "analyze")).toBeNull();
  });
});
