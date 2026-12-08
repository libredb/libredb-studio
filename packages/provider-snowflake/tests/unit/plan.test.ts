/**
 * Snowflake's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * Snowflake explain strategy answered before the move.
 *
 * `tests/fixtures/plan/snowflake-json.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Snowflake strategy tests, each on the function that now answers
 * it: a plan Studio's reader was handed directly is carried in the one row Snowflake answers, its JSON text in the
 * row's one column. The two decline sentences are written below as the literal texts Studio's strategy worded, copied
 * at the move, so every sentence a person reads is held word for word.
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
import golden from "../fixtures/plan/snowflake-json.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Snowflake's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "snowflake-json";
const PREFIX = "EXPLAIN USING JSON ";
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

/** The one row a plan is carried in: `EXPLAIN USING JSON` answers the plan as JSON text in its one column. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ content: JSON.stringify(raw) }];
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

/** The sentence `planStatement` declines with, or null where it builds or declines with none. */
function reason(statement: string, mode: PlanMode): string | null {
  const answer = planStatement(FORMAT, statement, mode, GRAMMAR);
  return "declined" in answer ? answer.declined : null;
}

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(13);
    const lists = GOLDEN.plans.filter((planCase) => caseRows(planCase) !== undefined);
    expect(lists.length).toBe(5);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(2);
    const others = GOLDEN.plans.filter((planCase) => caseRows(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(7);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(4);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans
        .filter((planCase) => caseRows(planCase) === undefined && !("raw" in planCase))
        .map(({ name }) => name),
    ).toEqual(["an unreadable plan is null (4)"]);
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
    expect([builtCount, declined, worded]).toEqual([252, 432, 90]);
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

  test("both modes build the one form", () => {
    // Snowflake has no executing EXPLAIN: the background estimate and the Explain button send the same statement.
    for (const held of GOLDEN.statements) {
      expect(planStatement(FORMAT, held.text, "estimate", GRAMMAR), held.text).toEqual(
        planStatement(FORMAT, held.text, "analyze", GRAMMAR),
      );
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "Snowflake's plan functions read the explain format snowflake-json, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("every built statement is the statement behind EXPLAIN USING JSON", () => {
    // Bound params ride only on a plan statement that is the statement behind a prefix; Snowflake's execute honours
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
    expect(behind).toBe(252);
  });
});

/** The sentences Studio's strategy worded, copied at the move. */
const SENTENCES = {
  query:
    "Snowflake explains a query only; this statement calls a procedure, runs dynamic SQL or opens a Scripting block.",
  gated:
    "Snowflake runs a SYSTEM$ function while it explains a statement, so Studio does not explain one. Run it instead; the confirmation gate asks first.",
} as const;

describe("the decline sentences", () => {
  test("a statement the confirmation forms of the manifest's grammar find is declined with the gate's sentence, and one that calls, runs dynamic SQL or opens a Scripting block with the query sentence", () => {
    for (const mode of MODES) {
      expect(reason("SELECT SYSTEM$WAIT(5)", mode)).toBe(SENTENCES.gated);
      expect(reason("CALL p()", mode)).toBe(SENTENCES.query);
    }
  });
});

describe("the renderer's input", () => {
  test("a row that is no record makes the renderer throw, which Studio's seam reads as no plan and one log line", () => {
    // The body moved as it is: the first row's first column is read with Object.values, which throws for null. No
    // route hands such a row; Studio's seam catches a renderer's throw and answers the rows with no plan.
    expect(() => renderPlan(FORMAT, [null] as unknown as Record<string, unknown>[])).toThrow(TypeError);
  });
});

/**
 * A plan of a result over a table scan of `columns` columns, each name 21 characters, in the shape `EXPLAIN USING JSON`
 * answers: one row whose one column is the plan's JSON text, each operation's `expressions` listing every column. The
 * names are generated here.
 */
function wideScan(columns: number): Record<string, unknown>[] {
  const names = Array.from({ length: columns }, (_, index) => `COLUMN_NAME_${String(index).padStart(9, "0")}`);
  return carried({
    GlobalStats: { partitionsTotal: 1, partitionsAssigned: 1, bytesAssigned: 6656 },
    Operations: [
      [
        { id: 0, operation: "Result", expressions: names.map((name) => `T.${name}`), parentOperators: [-1] },
        {
          id: 1,
          operation: "TableScan",
          objects: ["DB.SCHEMA.T"],
          expressions: names,
          partitionsAssigned: 1,
          partitionsTotal: 1,
          bytesAssigned: 6656,
          parentOperators: [0],
        },
      ],
    ],
  });
}

/** The length of the longest detail of a step tree. */
function longestDetail(node: PlanNode): number {
  return Math.max((node.detail ?? "").length, ...node.children.map(longestDetail));
}

describe("the SDK's bounds", () => {
  test("a table scan of 500 columns draws its plan, and the SDK's check reads it", () => {
    // Snowflake's reader writes an operation's expressions into its detail, so a wide table's scan carries every column
    // there.
    const handed = frozen(wideScan(500));
    const plan = renderPlan(FORMAT, handed);
    if (plan === null || plan.root === null) throw new Error("expected a step tree of the wide scan");
    expect(longestDetail(plan.root)).toBe(12_997);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check.kind).toBe("read");
    if (check.kind === "read") expect(asWritten(check.answer)).toEqual(asWritten(plan));
  });

  test("a detail past the SDK's bound is refused by the SDK's check as over-bound", () => {
    const handed = frozen(
      carried({
        Operations: [[{ id: 0, operation: "TableScan", expressions: ["C".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1)] }]],
      }),
    );
    const plan = renderPlan(FORMAT, handed);
    expect(plan?.root?.children[0]?.detail?.length).toBe(PLAN_DETAIL_MAX_CHARACTERS + 1);
    const check = checkFunctionAnswer("/editor/plan/render", plan, [FORMAT, handed]);
    expect(check).toMatchObject({ kind: "refused", refusal: "over-bound" });
  });
});

/**
 * A plan in the shape of `EXPLAIN USING JSON`: `GlobalStats` and `Operations`, an array of steps, each an array of
 * operations linked by `parentOperators`.
 * Its root names no parent, the documented form; the trial's roots name parent -1 (M26, and the cases below).
 */
const PLAN = {
  GlobalStats: { partitionsTotal: 12, partitionsAssigned: 3, bytesAssigned: 4096 },
  Operations: [
    [
      { id: 0, operation: "Result", expressions: ["T.A", "T.B"] },
      { id: 1, parentOperators: [0], operation: "Filter", expressions: ["T.A > 1"] },
      {
        id: 2,
        parentOperators: [1],
        operation: "TableScan",
        objects: ["DB.PUBLIC.T"],
        expressions: ["A", "B"],
        partitionsAssigned: 3,
        partitionsTotal: 12,
        bytesAssigned: 4096,
      },
    ],
  ],
};

/** The plan drawn from the one row that carries `raw`. */
function drawn(raw: unknown) {
  return renderPlan(FORMAT, frozen(carried(raw)));
}

describe("the moved cases: the statement", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
    expect(engine?.editor.plan?.statement).toBe("planStatement");
    expect(engine?.editor.plan?.render).toBe("renderPlan");
  });

  // On the trial (Snowflake 10.37.100, 2026-10-12) EXPLAIN USING JSON left a suspended warehouse suspended.
  test("builds the background estimate as the same EXPLAIN USING JSON the Explain button sends", () => {
    expect(built("SELECT 1", "estimate")).toBe("EXPLAIN USING JSON SELECT 1");
    expect(built("WITH a AS (SELECT 1) SELECT * FROM a", "estimate")).toBe(
      built("WITH a AS (SELECT 1) SELECT * FROM a", "analyze"),
    );
    expect(reason("SELECT 1", "estimate")).toBeNull();
  });

  test("builds EXPLAIN USING JSON for the Explain button, never an executing form", () => {
    expect(built("SELECT 1", "analyze")).toBe("EXPLAIN USING JSON SELECT 1");
    expect(built("WITH a AS (SELECT 1) SELECT * FROM a", "analyze")).toBe(
      "EXPLAIN USING JSON WITH a AS (SELECT 1) SELECT * FROM a",
    );
    expect(reason("SELECT 1", "analyze")).toBeNull();
  });

  test("reads a // comment as Snowflake does, so a //-led SELECT builds", () => {
    expect(built("// c\nSELECT 1", "analyze")).toBe("EXPLAIN USING JSON // c\nSELECT 1");
  });

  test.each([
    ["CALL p()"],
    ["EXECUTE IMMEDIATE 'x'"],
    ["BEGIN SELECT 1; END"],
    ["DECLARE x INT; BEGIN RETURN 1; END"],
    ["WITH p AS PROCEDURE () RETURNS INT LANGUAGE SQL AS $$ BEGIN RETURN 1; END $$ CALL p()"],
    ["-- x\ncall p()"],
  ])("declines %s in both modes with the decline sentence", (sql) => {
    for (const mode of MODES) {
      expect(built(sql, mode)).toBeNull();
      expect(reason(sql, mode)).toBe(SENTENCES.query);
    }
  });

  // SF-001: Snowflake's compiler evaluates a SYSTEM$ function while it explains the statement. Measured on the trial
  // (Snowflake 10.37.100): `EXPLAIN USING JSON SELECT SYSTEM$WAIT(5)` took 6.5 s, and the Explain button's
  // `EXPLAIN USING JSON SELECT SYSTEM$CANCEL_QUERY('<id>')` really cancelled the other statement. RUN asks first for any
  // statement naming one, so neither the button nor the background estimate may send it.
  test.each([
    ["SELECT SYSTEM$CANCEL_QUERY('01b2') AS E_EXPLBTN_1"],
    ["select system$cancel_query('01b2')"],
    ["SELECT SYSTEM$WAIT(5)"],
    ['SELECT "SYSTEM$WAIT"(5)'],
    ["WITH a AS (SELECT SYSTEM$WAIT(1) AS w) SELECT * FROM a"],
    ["SELECT a FROM t WHERE b = SYSTEM$TYPEOF(a)"],
  ])("declines %s in both modes, because Snowflake evaluates it while explaining", (sql) => {
    for (const mode of MODES) {
      expect(built(sql, mode)).toBeNull();
      expect(reason(sql, mode)).toBe(SENTENCES.gated);
    }
  });

  test.each([
    ["SELECT 'SYSTEM$WAIT(5)' AS s"],
    ["SELECT 1 -- SYSTEM$WAIT(5)"],
    ["SELECT 1 // SYSTEM$WAIT(5)"],
    ['SELECT "system$wait"(5)'],
    ["SELECT MY_SYSTEM$X FROM t"],
  ])("still explains %s, which names no SYSTEM$ function in its code", (sql) => {
    for (const mode of MODES) {
      expect(built(sql, mode)).toBe(`EXPLAIN USING JSON ${sql}`);
      expect(reason(sql, mode)).toBeNull();
    }
  });

  test("a statement that is not a query declines without a sentence of its own", () => {
    for (const mode of MODES) {
      expect(planStatement(FORMAT, "INSERT INTO t VALUES (1)", mode, GRAMMAR)).toEqual({ declined: null });
    }
  });
});

describe("the moved cases: reading the plan", () => {
  test("parses the first row's first column", () => {
    expect(renderPlan(FORMAT, frozen([{ content: JSON.stringify(PLAN) }]))?.raw).toEqual(PLAN);
  });

  test("an unreadable plan is null", () => {
    expect(renderPlan(FORMAT, frozen([{ content: "not json" }]))).toBeNull();
    expect(renderPlan(FORMAT, frozen([{ content: 1 }]))).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("renders the root with the three stats and the operations tree (a root naming no parent)", () => {
    expect(drawn(PLAN)).toEqual({
      raw: PLAN,
      root: {
        label: "Snowflake plan",
        detail: "3 of 12 partitions assigned, 4,096 bytes assigned",
        children: [
          {
            label: "Result",
            detail: "T.A | T.B",
            children: [
              {
                label: "Filter",
                detail: "T.A > 1",
                children: [
                  {
                    label: "TableScan DB.PUBLIC.T",
                    detail: "A | B | 3 of 12 partitions, 4,096 bytes",
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  });

  test("a root that names parent -1, as a live plan does, is drawn with the operations under it", () => {
    // The shape Snowflake 10.37 answered for a two-table join on the sample data, 2026-10-12.
    const raw = {
      GlobalStats: { partitionsTotal: 4, partitionsAssigned: 4, bytesAssigned: 10752000 },
      Operations: [
        [
          { id: 0, operation: "Sort", expressions: ["COUNT(*) DESC NULLS FIRST"], parentOperators: [-1] },
          {
            id: 1,
            operation: "Aggregate",
            expressions: ["aggExprs: [COUNT(*)]", "groupKeys: [N.N_NAME]"],
            parentOperators: [0],
          },
          {
            id: 2,
            operation: "InnerJoin",
            expressions: ["joinKey: (N.N_NATIONKEY = C.C_NATIONKEY)"],
            parentOperators: [1],
          },
          {
            id: 3,
            operation: "TableScan",
            objects: ["SNOWFLAKE_SAMPLE_DATA.TPCH_SF1.NATION"],
            expressions: ["N_NATIONKEY", "N_NAME"],
            alias: "N",
            partitionsAssigned: 1,
            partitionsTotal: 1,
            bytesAssigned: 4096,
            parentOperators: [2],
          },
          {
            id: 4,
            operation: "JoinFilter",
            expressions: ["joinKey: (N.N_NATIONKEY = C.C_NATIONKEY)"],
            parentOperators: [2],
          },
          {
            id: 5,
            operation: "TableScan",
            objects: ["SNOWFLAKE_SAMPLE_DATA.TPCH_SF1.CUSTOMER"],
            expressions: ["C_NATIONKEY"],
            alias: "C",
            partitionsAssigned: 3,
            partitionsTotal: 3,
            bytesAssigned: 10747904,
            parentOperators: [4],
          },
        ],
      ],
    };
    const model = drawn(raw);
    expect(model?.root).toBeTruthy();
    const root = model?.root ?? null;
    expect(root?.children.map((node) => node.label)).toEqual(["Sort"]);
    const join = root?.children[0].children[0].children[0];
    expect(join?.label).toBe("InnerJoin");
    expect(join?.children.map((node) => node.label)).toEqual([
      "TableScan SNOWFLAKE_SAMPLE_DATA.TPCH_SF1.NATION",
      "JoinFilter",
    ]);
    expect(join?.children[1].children[0].label).toBe("TableScan SNOWFLAKE_SAMPLE_DATA.TPCH_SF1.CUSTOMER");
  });

  test("the plan the trial captured for M26 is drawn whole", () => {
    // EXPLAIN USING JSON SELECT * FROM every_type, Snowflake 10.37.100, 2026-10-12: the one row the statement's result
    // answered, its plan as the text of the row's one column, read from the trial capture
    // tests/fixtures/snowflake/trial-2026-10-12-v10.37.100/M26.json (its second exchange, the first row).
    const capture = JSON.parse(
      readFileSync(
        join(import.meta.dir, "..", "fixtures", "snowflake", "trial-2026-10-12-v10.37.100", "M26.json"),
        "utf8",
      ),
    ) as { exchanges: { response: { rows: { firstRow: unknown[] } } }[] };
    const content = capture.exchanges[1]?.response.rows.firstRow[0];
    if (typeof content !== "string") throw new Error("expected the plan text in the capture's first row");
    const model = renderPlan(FORMAT, frozen([{ content }]));
    const root = model?.root ?? null;
    expect(root?.detail).toBe("1 of 1 partitions assigned, 6,656 bytes assigned");
    expect(root?.children.map((node) => [node.label, node.detail])).toEqual([["Limit", "rowCount: 100001"]]);
    const scan = root?.children[0].children[0];
    expect(scan?.label).toBe("TableScan STUDIO_DEMO.PROBE.EVERY_TYPE");
    expect(scan?.detail).toEndWith("FL | 1 of 1 partitions, 6,656 bytes");
    expect(scan?.children).toEqual([]);
    const check = checkFunctionAnswer("/editor/plan/render", model, [FORMAT, frozen([{ content }])]);
    expect(check.kind).toBe("read");
  });

  test("several steps are each named under the root", () => {
    const model = drawn({
      GlobalStats: { partitionsTotal: 1, partitionsAssigned: 1, bytesAssigned: 10 },
      Operations: [[{ id: 0, operation: "Result" }], [{ id: 0, operation: "Insert" }]],
    });
    expect(model?.root ? model.root.children.map((child) => child.label) : null).toEqual(["Step 1", "Step 2"]);
  });

  test("a cycle in parentOperators is drawn once and never loops", () => {
    const model = drawn({
      Operations: [
        [
          { id: 0, operation: "Result" },
          { id: 1, parentOperators: [0, 2], operation: "A" },
          { id: 2, parentOperators: [1], operation: "B" },
        ],
      ],
    });
    expect(model?.root).toBeTruthy();
    expect(JSON.stringify(model).match(/"label":"B"/g)?.length).toBe(1);
  });

  test("a foreign shape renders nothing", () => {
    expect(drawn(null)).toBeNull();
    expect(drawn({})).toBeNull();
    expect(drawn({ Operations: "x" })).toBeNull();
    expect(drawn({ Operations: [[{ id: 0 }]] })).toBeNull();
  });

  test("stats missing from GlobalStats are left out of the root", () => {
    const model = drawn({ Operations: [[{ id: 0, operation: "Result" }]] });
    expect(model?.root ? model.root.detail : "x").toBeUndefined();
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
