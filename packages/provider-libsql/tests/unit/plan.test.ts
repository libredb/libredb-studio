/**
 * libSQL's plan functions (src/plan.ts), the three its manifest names under `editor.plan` and
 * `agent.overlay.dialect.planReading`, held to what Studio's own SQLite explain strategy, which read libSQL's plans,
 * answered before the move.
 *
 * `tests/fixtures/plan/sqlite-queryplan.json` is Studio's golden of that strategy,
 * tests/fixtures/explain/goldens/sqlite-queryplan.json at the parent of the move: every text of Studio's plan statement
 * corpus with what the strategy built or declined for it in both modes, and seven plan cases with the plan it drew. It
 * was written by running the strategy, not by hand, and this test only reads it. Each function is handed the grammar
 * Studio hands it, the manifest's grammar facts compiled by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own SQLite strategy test, and those under "the agent's reading" its
 * SQLite cases of the agent's plan summary test, each on the function that now answers it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan, summarisePlan } from "../../src/plan";
import golden from "../fixtures/plan/sqlite-queryplan.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** SQLite's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "sqlite-queryplan";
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
const statements = golden.statements as readonly StatementGolden[];
const planCases = golden.plans as readonly PlanCase[];

/** The rows a case hands the renderer: its `rows`, or its `raw` where that is a list; undefined where it holds none. */
function rowsOf(planCase: PlanCase): Record<string, unknown>[] | undefined {
  if (Array.isArray(planCase.rows)) return planCase.rows;
  if (Array.isArray(planCase.raw)) return planCase.raw;
  return undefined;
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

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its 7 plan cases, 5 of which hand the renderer a list of rows", () => {
    expect(golden.format).toBe(FORMAT);
    expect(statements.length).toBe(342);
    expect(planCases.length).toBe(7);
    // The two others hand Studio's strategy no list at all, which a renderer is never handed: Studio hands it the rows
    // the plan request answered.
    expect(planCases.filter((planCase) => rowsOf(planCase) === undefined).map(({ name }) => name)).toEqual([
      "extractPlan stores the raw rows (2)",
      "toRenderModel rejects foreign shapes",
    ]);
  });

  test("builds or declines every text of the golden in both modes", () => {
    for (const held of statements) {
      for (const mode of MODES) {
        expect(planStatement(FORMAT, held.text, mode, GRAMMAR), `${mode}: ${held.text}`).toEqual(held[mode]);
      }
    }
  });

  test("draws every case of rows as the golden holds", () => {
    const drawn = planCases.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(drawn.length).toBe(5);
    for (const planCase of drawn) {
      const rows = Object.freeze((rowsOf(planCase) ?? []).map((row) => Object.freeze({ ...row })));
      expect(asWritten(renderPlan(FORMAT, rows)), planCase.name).toEqual(planCase.plan);
    }
  });

  test("every answer the SDK's check of its slot reads is the answer, and a built text of more than one statement is refused", () => {
    const refused: string[] = [];
    for (const held of statements) {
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
    for (const planCase of planCases) {
      const rows = rowsOf(planCase);
      if (rows === undefined) continue;
      const answer = renderPlan(FORMAT, Object.freeze(rows));
      const check = checkFunctionAnswer("/editor/plan/render", answer, [FORMAT, rows]);
      expect(check.kind, planCase.name).toBe("read");
      if (check.kind === "read") expect(asWritten(check.answer), planCase.name).toEqual(planCase.plan);
    }
    for (const rows of [[step("SCAN t")], [step("SEARCH t USING INDEX ix (a=?)"), step("USE TEMP B-TREE")], []]) {
      const answer = summarisePlan(rows);
      expect(checkFunctionAnswer("/agent/overlay/dialect/planReading/summarise", answer, [rows])).toEqual({
        kind: "read",
        answer,
      });
    }
  });

  test("throws for a format the package does not declare", () => {
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(
      new TypeError("libSQL's plan functions read the explain format sqlite-queryplan, not another-format"),
    );
    expect(() => renderPlan("another-format", [step("SCAN t")])).toThrow(
      new TypeError("libSQL's plan functions read the explain format sqlite-queryplan, not another-format"),
    );
  });
});

/**
 * How many of the golden's built texts, in both modes, the SDK's plan statement form refuses as more than one
 * statement.
 */
const REFUSED_BUILT_STATEMENTS = 26;

const ROWS = [
  { id: 3, parent: 0, notused: 0, detail: "SCAN employee" },
  { id: 8, parent: 3, notused: 0, detail: "USING INDEX idx_dept" },
  { id: 12, parent: 0, notused: 0, detail: "USE TEMP B-TREE FOR ORDER BY" },
];

describe("the moved cases", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
  });

  test("a SELECT is wrapped identically in both modes (EXPLAIN QUERY PLAN never executes)", () => {
    expect(planStatement(FORMAT, "SELECT * FROM employee", "estimate", GRAMMAR)).toEqual({
      statement: "EXPLAIN QUERY PLAN SELECT * FROM employee",
    });
    expect(planStatement(FORMAT, "SELECT * FROM employee", "analyze", GRAMMAR)).toEqual({
      statement: "EXPLAIN QUERY PLAN SELECT * FROM employee",
    });
  });

  test("a statement that is no SELECT is declined with no sentence", () => {
    expect(planStatement(FORMAT, "PRAGMA table_info(t)", "estimate", GRAMMAR)).toEqual({ declined: null });
    expect(planStatement(FORMAT, "EXPLAIN QUERY PLAN SELECT 1", "estimate", GRAMMAR)).toEqual({ declined: null });
  });

  test("the plan's raw value is the rows handed", () => {
    expect(renderPlan(FORMAT, ROWS)?.raw).toEqual(ROWS);
  });

  test("the plan is a parent-pointer tree under a synthetic root", () => {
    const model = renderPlan(FORMAT, ROWS);
    expect(model?.root).toBeTruthy();
    const root = (model as { root: PlanNode }).root;
    expect(root.label).toBe("Query Plan");
    expect(root.children.map((c) => c.label)).toEqual(["SCAN employee", "USE TEMP B-TREE FOR ORDER BY"]);
    expect(root.children[0]?.children[0]?.label).toBe("USING INDEX idx_dept");
    expect(root.children[0]?.children[0]?.metrics).toBeUndefined();
  });

  test("orphaned parents are attached to the root and a cycle is survived", () => {
    const orphan = [{ id: 5, parent: 99, notused: 0, detail: "ORPHAN" }];
    expect(renderPlan(FORMAT, orphan)?.root).toBeTruthy();
    const cyc = [
      { id: 1, parent: 2, notused: 0, detail: "A" },
      { id: 2, parent: 1, notused: 0, detail: "B" },
    ];
    expect(renderPlan(FORMAT, cyc)?.root).toBeTruthy(); // must terminate, not recurse forever
  });

  test("rows of a foreign shape draw no plan", () => {
    expect(renderPlan(FORMAT, [])).toBeNull();
    expect(renderPlan(FORMAT, [{ nope: 1 }])).toBeNull();
  });

  // Both live-verified accepted through this exact prefix, and EXPLAIN QUERY PLAN describes without running,
  // so a CTE is safe to explain here: no write can hide inside one.
  test("a CTE and a commented SELECT are explained", () => {
    const cte = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    expect(planStatement(FORMAT, cte, "analyze", GRAMMAR)).toEqual({ statement: `EXPLAIN QUERY PLAN ${cte}` });
    expect(planStatement(FORMAT, "-- note\nSELECT 1", "estimate", GRAMMAR)).toEqual({
      statement: "EXPLAIN QUERY PLAN -- note\nSELECT 1",
    });
    expect(planStatement(FORMAT, "/* note */ SELECT 1", "estimate", GRAMMAR)).toEqual({
      statement: "EXPLAIN QUERY PLAN /* note */ SELECT 1",
    });
  });

  test("a comment with no statement behind it is still declined", () => {
    expect(planStatement(FORMAT, "-- only a comment", "analyze", GRAMMAR)).toEqual({ declined: null });
    expect(planStatement(FORMAT, "/* only a comment */", "analyze", GRAMMAR)).toEqual({ declined: null });
  });

  test.each(MODES)(
    "the statement is read under the grammar it is handed, not under one its module resolves (%s)",
    (mode) => {
      const nesting = withBlockComment(GRAMMAR, "nesting");
      const flat = withBlockComment(GRAMMAR, "flat");
      expect(planStatement(FORMAT, WRITE_BEHIND_A_NESTED_COMMENT, mode, nesting)).toEqual({ declined: null });
      expect(planStatement(FORMAT, SELECT_BEHIND_A_FLAT_COMMENT, mode, flat)).toEqual({
        statement: `EXPLAIN QUERY PLAN ${SELECT_BEHIND_A_FLAT_COMMENT}`,
      });
    },
  );
});

function step(detail: string, id = 2): Record<string, unknown> {
  return { id, parent: 0, notused: 0, detail };
}

/**
 * The agent's reading of an estimating plan. SQLite's query plan carries no cost and no row estimate at all, so the
 * summary carries none: a zero would read as "free" and a guess would read as a measurement.
 */
describe("the agent's reading", () => {
  test("a SCAN row is a full scan", () => {
    expect(summarisePlan([step("SCAN employee")])).toEqual({ access: "full-scan" });
  });

  test("a SEARCH ... USING INDEX row is an index access", () => {
    expect(summarisePlan([step("SEARCH dept_emp USING INDEX idx_dept (dept_no=?)")]).access).toBe("index");
  });

  test("a covering index is still an index access", () => {
    expect(summarisePlan([step("SEARCH t USING COVERING INDEX idx (a=?)")]).access).toBe("index");
  });

  test("scanning one table and searching another by index is mixed", () => {
    const summary = summarisePlan([step("SCAN employee"), step("SEARCH dept_emp USING INDEX idx_dept (dept_no=?)", 4)]);
    expect(summary.access).toBe("mixed");
  });

  test("SQLite reports no cost and no row estimate, so the summary carries none", () => {
    // Fabricating one would contradict what the engine actually said.
    const summary = summarisePlan([step("SCAN employee")]);
    expect(summary.estimatedRows).toBeUndefined();
    expect(summary.estimatedCost).toBeUndefined();
  });

  test("a plan of only temporary-structure notes says nothing about access", () => {
    expect(summarisePlan([step("USE TEMP B-TREE FOR ORDER BY")]).access).toBe("unknown");
  });

  test("rows that are not query-plan rows yield an unknown summary", () => {
    expect(summarisePlan([{ nothing: true }]).access).toBe("unknown");
  });
});

/**
 * The step this reading did not weigh has to survive into the summary, found by review on #373. `access` is a reading
 * of the steps that WERE recognised, so a plan of `SEARCH ...` plus a step nothing here interprets reported `index`:
 * an unqualified "every relation is reached through an index" about a plan half of which had not been read. The signal
 * is carried separately from `access` rather than folded into `unknown`, because a comparison still wants to know that
 * the recognised steps were indexed, and only the gate refuses on the part that was not read.
 */
describe("a step this reading cannot interpret is preserved, never silently dropped", () => {
  test("a plan whose every step was read carries no uninterpreted signal at all", () => {
    expect(summarisePlan([step("SEARCH t USING INDEX ix (a=?)")])).toEqual({ access: "index" });
    expect(summarisePlan([step("SCAN employee")])).toEqual({ access: "full-scan" });
  });

  test("a sort beside an indexed seek is still an indexed access, and is flagged as not fully read", () => {
    const summary = summarisePlan([step("SEARCH t USING INDEX ix (a=?)"), step("USE TEMP B-TREE FOR ORDER BY")]);
    expect(summary.access).toBe("index");
    expect(summary.uninterpretedStep).toBe(true);
  });

  test("a row carrying no detail at all is a step that was not read", () => {
    const summary = summarisePlan([step("SCAN employee"), { id: 4, parent: 0, notused: 0 }]);
    expect(summary.access).toBe("full-scan");
    expect(summary.uninterpretedStep).toBe(true);
  });

  test("a plan of nothing but uninterpreted steps is unknown AND flagged", () => {
    expect(summarisePlan([step("USE TEMP B-TREE FOR ORDER BY")])).toEqual({
      access: "unknown",
      uninterpretedStep: true,
    });
  });
});

describe("the stable distinction is SEARCH versus SCAN, not the word INDEX", () => {
  // Found by review on #344. SQLite reports several indexed seeks that never say "USING INDEX": a rowid lookup, a
  // WITHOUT ROWID primary key, and the transient index it builds itself. Reading only "USING [COVERING] INDEX" filed
  // every one of them as `unknown`, which is the summary saying it could not tell, about a plan that had told it
  // plainly.
  test.each([
    "SEARCH employee USING INTEGER PRIMARY KEY (rowid=?)",
    "SEARCH t USING AUTOMATIC COVERING INDEX (a=?)",
    "SEARCH t USING PRIMARY KEY (id=?)",
    "SEARCH t USING INDEX ix (a=?)",
    "SEARCH t USING COVERING INDEX ix (a=?)",
  ])("%s is an indexed access", (detail) => {
    expect(summarisePlan([step(detail)]).access).toBe("index");
  });

  test("SCAN is still the only thing that reads a table whole", () => {
    expect(summarisePlan([step("SCAN employee")]).access).toBe("full-scan");
  });

  test("a SEARCH beside a SCAN is still mixed", () => {
    expect(
      summarisePlan([step("SCAN employee"), step("SEARCH dept USING INTEGER PRIMARY KEY (rowid=?)", 4)]).access,
    ).toBe("mixed");
  });
});
