/**
 * ClickHouse's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's own
 * ClickHouse explain strategy answered before the move.
 *
 * `tests/fixtures/plan/clickhouse-json.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at
 * the parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it
 * in both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand,
 * and this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts
 * compiled by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own ClickHouse strategy tests, each on the function that now answers
 * it: a value Studio's reader was handed directly is carried in the one row ClickHouse answers, its `explain` cell.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/clickhouse-json.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** ClickHouse's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const FORMAT = "clickhouse-json";
const PREFIX = "EXPLAIN json = 1, indexes = 1 ";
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

/** The one row ClickHouse answers a plan in: one String column named `explain`, the plan's JSON text, a text as it is. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ explain: typeof raw === "string" ? raw : JSON.stringify(raw) }];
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

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(25);
    const lists = GOLDEN.plans.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(lists.length).toBe(17);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(10);
    const others = GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(7);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(3);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && !("raw" in planCase)).map(({ name }) => name),
    ).toEqual(["extractPlan falls back to the raw rows when there is no explain cell (3)"]);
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
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; ClickHouse's EXPLAIN
    // never runs what it explains, and the prefix asks no analyze.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement.startsWith(PREFIX), held.text).toBe(true);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError(
      "ClickHouse's plan functions read the explain format clickhouse-json, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("the built statement is the statement behind the prefix, but for a trailing FORMAT clause it cuts and the white space it trims from the end", () => {
    // Bound params ride only on a plan statement that is the statement behind a prefix; ClickHouse's execute honours
    // none (./manifest.test.ts), so the cut and the trim never move a placeholder that is bound.
    let behind = 0;
    const cut: string[] = [];
    for (const held of GOLDEN.statements) {
      for (const mode of MODES) {
        const statement = built(held.text, mode);
        if (statement === null) continue;
        if (statement === `${PREFIX}${held.text}`) behind++;
        else {
          expect(held.text.endsWith(" FORMAT TSV"), held.text).toBe(true);
          expect(statement).toBe(`${PREFIX}${held.text.slice(0, -" FORMAT TSV".length)}`);
          cut.push(held.text);
        }
      }
    }
    expect(behind).toBe(252);
    expect(cut.length).toBe(28);
    expect(built("SELECT 1 ", "estimate")).toBe(`${PREFIX}SELECT 1`);
    expect(built("SELECT 1\n", "analyze")).toBe(`${PREFIX}SELECT 1`);
  });
});

// Captured verbatim from ClickHouse 26.7.1.1315 for
// `EXPLAIN json = 1, indexes = 1 SELECT id, email FROM users WHERE id > 1 ORDER BY email LIMIT 10`.
// The outer array with a single { Plan } member, the "Plans" child arrays and the
// "Indexes" array on ReadFromMergeTree are all exactly as the server emits them.
const LIVE_PLAN = [
  {
    Plan: {
      "Node Type": "Expression",
      "Node Id": "Expression_7",
      Description: "Project names",
      Plans: [
        {
          "Node Type": "Limit",
          "Node Id": "Limit_6",
          Description: "preliminary LIMIT",
          Plans: [
            {
              "Node Type": "Sorting",
              "Node Id": "Sorting_5",
              Description: "Sorting for ORDER BY",
              Plans: [
                {
                  "Node Type": "Expression",
                  "Node Id": "Expression_9",
                  Description: "(Before ORDER BY + Projection)",
                  Plans: [
                    {
                      "Node Type": "Expression",
                      "Node Id": "Expression_10",
                      Description: "(WHERE + Change column names to column identifiers)",
                      Plans: [
                        {
                          "Node Type": "ReadFromMergeTree",
                          "Node Id": "ReadFromMergeTree_0",
                          Description: "demo.users",
                          Indexes: [
                            {
                              Type: "PrimaryKey",
                              Keys: ["id"],
                              Condition: "(id in [2, +Inf))",
                              "Search Algorithm": "binary search",
                              "Initial Parts": 1,
                              "Selected Parts": 1,
                              "Initial Granules": 1,
                              "Selected Granules": 1,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  },
];

// Also live: `EXPLAIN json = 1, indexes = 1 SELECT count() FROM orders WHERE status = 'paid' GROUP BY user_id`.
// One ReadFromMergeTree carries four Indexes entries, and the data-skipping one adds
// "Name"/"Description" plus the only non-trivial pruning numbers in the payload.
const LIVE_INDEXES = [
  {
    Type: "Min-Max",
    Condition: "true",
    "Initial Parts": 3,
    "Selected Parts": 3,
    "Initial Granules": 3,
    "Selected Granules": 3,
  },
  {
    Type: "Partition",
    Condition: "true",
    "Initial Parts": 3,
    "Selected Parts": 3,
    "Initial Granules": 3,
    "Selected Granules": 3,
  },
  {
    Type: "PrimaryKey",
    Condition: "true",
    "Initial Parts": 3,
    "Selected Parts": 3,
    "Initial Granules": 3,
    "Selected Granules": 3,
  },
  {
    Type: "Skip",
    Name: "idx_status",
    Description: "set GRANULARITY 4",
    Condition: "(status in ['paid', 'paid'])",
    "Initial Parts": 3,
    "Selected Parts": 0,
    "Initial Granules": 3,
    "Selected Granules": 0,
  },
];

// Live shape for an INNER JOIN: "Plans" holds two children, and a node may omit "Description".
const LIVE_JOIN_PLAN = [
  {
    Plan: {
      "Node Type": "Expression",
      "Node Id": "Expression_20",
      Plans: [
        {
          "Node Type": "Join",
          "Node Id": "Join_18",
          Description: "JOIN FillRightFirst",
          Plans: [
            { "Node Type": "Expression", "Node Id": "Expression_16", Description: "Left Pre Join Actions" },
            { "Node Type": "Expression", "Node Id": "Expression_17", Description: "Right Pre Join Actions" },
          ],
        },
      ],
    },
  },
];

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

/** Follows first children down from the root, collecting every label on the way. */
function spineLabels(root: PlanNode): string[] {
  const labels: string[] = [];
  for (let node: PlanNode | undefined = root; node !== undefined; node = node.children[0]) {
    labels.push(node.label);
  }
  return labels;
}

function spineNode(root: PlanNode, depth: number): PlanNode {
  let node = root;
  for (let step = 0; step < depth; step++) {
    const child = node.children[0];
    if (child === undefined) throw new Error(`the spine ends above depth ${depth}`);
    node = child;
  }
  return node;
}

function readFromMergeTree(rows: readonly Record<string, unknown>[]): PlanNode {
  const node = spineNode(treeRoot(rows), 5);
  expect(node.label).toBe("ReadFromMergeTree: demo.users");
  return node;
}

/** A plan whose single ReadFromMergeTree node carries the given Indexes payload, as the rows Studio hands. */
function planWithIndexes(indexes: unknown): Record<string, unknown>[] {
  return [{ Plan: { "Node Type": "ReadFromMergeTree", Description: "demo.orders", Indexes: indexes } }];
}

describe("the moved cases", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
  });

  // actions = 1 is deliberately absent: it inflated a two-table join plan roughly
  // tenfold on the live server and adds only expression internals the tree model
  // cannot render.
  test("buildSql asks for the JSON plan with index details and nothing else", () => {
    expect(built("SELECT id FROM users", "estimate")).toBe("EXPLAIN json = 1, indexes = 1 SELECT id FROM users");
    expect(built("  SELECT 1", "estimate")).toBe("EXPLAIN json = 1, indexes = 1   SELECT 1");
  });

  // ClickHouse EXPLAIN never executes the statement, so there is no analyze
  // equivalent to build. Declining instead would kill the Explain button
  // outright: the direct action always builds with mode "analyze"
  // (`useQueryExecution` in Studio's use-query-execution.ts) and refuses the run on a decline.
  test("buildSql returns the estimate plan in analyze mode", () => {
    expect(built("SELECT id FROM users", "analyze")).toBe("EXPLAIN json = 1, indexes = 1 SELECT id FROM users");
  });

  // Live-verified: `EXPLAIN json = 1, indexes = 1 SELECT id FROM users FORMAT TSV`
  // answers with X-ClickHouse-Format: TSV and the plan as escaped TSV text, so the
  // tree can never be built. The FORMAT belongs to the statement's own result, not to
  // the plan, so it is dropped rather than honoured.
  test("buildSql drops a trailing FORMAT clause, which would otherwise reformat the plan itself", () => {
    expect(built("SELECT id FROM users FORMAT TSV", "estimate")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM users",
    );
    expect(built("SELECT id FROM users format JSONEachRow  ", "analyze")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM users",
    );
  });

  // Both of these carry a trailing FORMAT, so the plan statement has to recognise the same shapes or the plan comes
  // back as TSV and no tree can be built.
  test("buildSql drops a trailing FORMAT that is followed by a semicolon", () => {
    expect(built("SELECT id FROM users FORMAT TSV;", "estimate")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM users;",
    );
  });

  // The SETTINGS clause is kept: it applies to the inner statement and is
  // semantically meaningful (max_execution_time and friends). Only FORMAT changes
  // the shape of the EXPLAIN output itself.
  test("buildSql drops a trailing FORMAT but keeps a SETTINGS clause after it", () => {
    expect(built("SELECT id FROM users FORMAT TSV SETTINGS max_threads = 1", "estimate")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM users SETTINGS max_threads = 1",
    );
  });

  test("buildSql drops a trailing FORMAT before SETTINGS and a semicolon together", () => {
    expect(built("SELECT id FROM users FORMAT JSONEachRow SETTINGS max_threads=2;", "analyze")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM users SETTINGS max_threads=2;",
    );
  });

  test("buildSql keeps a statement whose FORMAT is not a trailing clause intact", () => {
    expect(built("SELECT formatDateTime(d, '%Y') FROM t", "estimate")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT formatDateTime(d, '%Y') FROM t",
    );
    expect(built("SELECT id FROM t WHERE note = 'FORMAT TSV'", "estimate")).toBe(
      "EXPLAIN json = 1, indexes = 1 SELECT id FROM t WHERE note = 'FORMAT TSV'",
    );
  });

  // Block comments nest in ClickHouse too (#300), so the statement is read under
  // ClickHouse's grammar. Nothing here executes - ClickHouse's EXPLAIN describes
  // without running, unlike PostgreSQL's ANALYZE - so what this buys is an honest
  // classification rather than a write prevented: a statement whose real keyword is a
  // write no longer gets an Explain built for it, and a read hidden behind a nested
  // comment does.
  test("buildSql reads a nested comment the way ClickHouse does", () => {
    expect(built("/* a /* b */ SELECT 1 */ ALTER TABLE users DELETE WHERE id = 1", "estimate")).toBeNull();

    const read = "/* a /* b */ x */ SELECT 1";
    expect(built(read, "estimate")).toBe(`EXPLAIN json = 1, indexes = 1 ${read}`);
  });

  test("buildSql returns null for non-SELECT statements in both modes", () => {
    expect(planStatement(FORMAT, "INSERT INTO users FORMAT Values (1)", "estimate", GRAMMAR)).toEqual({
      declined: null,
    });
    expect(built("ALTER TABLE users UPDATE country = 'TR' WHERE id = 1", "estimate")).toBeNull();
    expect(built("EXPLAIN json = 1 SELECT 1", "estimate")).toBeNull();
    expect(built("OPTIMIZE TABLE users FINAL", "analyze")).toBeNull();
  });

  // The single cell is a String whose value is JSON, so the envelope parse leaves a
  // string behind and a second parse is mandatory. Storing the parsed array keeps the
  // raw JSON tab and the AI tab readable instead of showing one escaped blob.
  test("extractPlan parses the JSON string carried by the single explain cell", () => {
    expect(drawn(carried(LIVE_PLAN)).raw).toEqual(LIVE_PLAN);
  });

  test("extractPlan keeps the cell text when the inner JSON cannot be parsed: no plan is drawn of it", () => {
    expect(renderPlan(FORMAT, [{ explain: "[{ oops" }])).toBeNull();
    expect(renderPlan(FORMAT, [{ explain: "" }])).toBeNull();
  });

  test("extractPlan falls back to the raw rows when there is no explain cell: no plan is drawn of them", () => {
    expect(renderPlan(FORMAT, [{ nope: 1 }])).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  test("toPlan walks the nested Plans arrays down to the table read", () => {
    const plan = drawn(carried(LIVE_PLAN));
    expect(plan).toEqual({ root: expect.anything(), raw: LIVE_PLAN });
    expect(spineLabels(treeRoot(carried(LIVE_PLAN)))).toEqual([
      "Expression: Project names",
      "Limit: preliminary LIMIT",
      "Sorting: Sorting for ORDER BY",
      "Expression: (Before ORDER BY + Projection)",
      "Expression: (WHERE + Change column names to column identifiers)",
      "ReadFromMergeTree: demo.users",
      "Index PrimaryKey (id): parts 1/1, granules 1/1",
    ]);
  });

  test("toPlan renders end to end from what extractPlan stored", () => {
    expect(treeRoot(carried(LIVE_PLAN)).label).toBe("Expression: Project names");
  });

  // A plan whose cell holds its JSON text encoded once more, or rows that are the parsed plan itself, are drawn too:
  // the reader parses the text it is left with, and reads a list as the plan.
  test("toPlan accepts the unparsed cell text as well as the parsed array", () => {
    expect(treeRoot(carried(JSON.stringify(JSON.stringify(LIVE_PLAN)))).label).toBe("Expression: Project names");
    expect(treeRoot(LIVE_PLAN).label).toBe("Expression: Project names");
  });

  test("toPlan surfaces every Indexes entry as a child of the read node", () => {
    const children = treeRoot(planWithIndexes(LIVE_INDEXES)).children;
    expect(children.map((child) => child.label)).toEqual([
      "Index Min-Max: parts 3/3, granules 3/3",
      "Index Partition: parts 3/3, granules 3/3",
      "Index PrimaryKey: parts 3/3, granules 3/3",
      "Index Skip idx_status: parts 0/3, granules 0/3",
    ]);
    expect(children[3]?.detail).toBe("condition: (status in ['paid', 'paid']) | definition: set GRANULARITY 4");
    expect(children[3]?.children).toEqual([]);
  });

  test("toPlan puts the index condition and search algorithm in detail", () => {
    expect(readFromMergeTree(carried(LIVE_PLAN)).children[0]?.detail).toBe(
      "condition: (id in [2, +Inf)) | search: binary search",
    );
  });

  test("toPlan keeps plan children ahead of index children", () => {
    const root = treeRoot([
      {
        Plan: {
          "Node Type": "ReadFromMergeTree",
          Plans: [{ "Node Type": "ReadFromSystemNumbers" }],
          Indexes: [{ Type: "PrimaryKey" }],
        },
      },
    ]);
    expect(root.children.map((child) => child.label)).toEqual(["ReadFromSystemNumbers", "Index PrimaryKey"]);
  });

  test("toPlan degrades an index entry that omits type, keys or counts", () => {
    const children = treeRoot(
      planWithIndexes([
        {},
        { Type: "Skip", Keys: ["status", 7, ""], "Selected Parts": 1 },
        { Type: "MinMax", "Selected Granules": 0, "Initial Granules": 4, "Initial Parts": "3" },
      ]),
    ).children;
    expect(children.map((child) => child.label)).toEqual([
      "Index",
      "Index Skip (status)",
      "Index MinMax: granules 0/4",
    ]);
    expect(children.map((child) => child.detail)).toEqual([undefined, undefined, undefined]);
  });

  test("toPlan treats a node without Plans as a leaf", () => {
    const root = treeRoot([{ Plan: { "Node Type": "ReadFromStorage", Description: "SystemOne" } }]);
    expect(root).toEqual({ label: "ReadFromStorage: SystemOne", children: [] });
  });

  test("toPlan ignores Plans and Indexes values that are not the expected shape", () => {
    expect(treeRoot([{ Plan: { "Node Type": "Union", Plans: "none", Indexes: "none" } }]).children).toEqual([]);
    expect(
      treeRoot([{ Plan: { "Node Type": "Union", Plans: [{ nope: 1 }, { "Node Type": "Limit" }], Indexes: [7] } }])
        .children,
    ).toEqual([{ label: "Limit", children: [] }]);
  });

  test("toPlan omits the description suffix when the node has none", () => {
    const root = treeRoot(LIVE_JOIN_PLAN);
    expect(root.label).toBe("Expression");
    expect(root.children[0]?.label).toBe("Join: JOIN FillRightFirst");
    expect(root.children[0]?.children.map((child) => child.label)).toEqual([
      "Expression: Left Pre Join Actions",
      "Expression: Right Pre Join Actions",
    ]);
    expect(treeRoot([{ Plan: { "Node Type": "Limit", Description: "" } }]).label).toBe("Limit");
  });

  test("toPlan accepts the plan node at every wrapper depth the server or storage may present", () => {
    const node = { "Node Type": "Limit" };
    expect(treeRoot(carried(node)).label).toBe("Limit");
    expect(treeRoot(carried({ Plan: node })).label).toBe("Limit");
    expect(treeRoot([{ Plan: node }]).label).toBe("Limit");
  });

  test("toPlan rejects shapes that are not ClickHouse plans", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, carried(7))).toBeNull();
    expect(renderPlan(FORMAT, carried([]))).toBeNull();
    expect(renderPlan(FORMAT, carried({}))).toBeNull();
    expect(renderPlan(FORMAT, [{ Plan: {} }])).toBeNull();
    expect(renderPlan(FORMAT, carried({ "Node Type": 7 }))).toBeNull();
    expect(renderPlan(FORMAT, [{ id: 3, parent: 0, detail: "SCAN users" }])).toBeNull();
  });

  test("toPlan rejects cell text that is not JSON", () => {
    expect(renderPlan(FORMAT, carried("[{ oops"))).toBeNull();
    expect(renderPlan(FORMAT, carried(""))).toBeNull();
    // Unwrapping is depth-bounded so a pathological wrapper chain cannot loop.
    expect(renderPlan(FORMAT, [{ Plan: [{ Plan: [{ Plan: { "Node Type": "Limit" } }] }] }])).toBeNull();
  });

  // Both live-verified accepted through this exact prefix, and ClickHouse's EXPLAIN describes without running,
  // so a CTE is safe to explain here - no write can hide inside one.
  test("buildSql explains a CTE and a commented SELECT", () => {
    const cte = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    expect(built(cte, "analyze")).toBe(`EXPLAIN json = 1, indexes = 1 ${cte}`);
    expect(built("-- note\nSELECT 1", "estimate")).toBe("EXPLAIN json = 1, indexes = 1 -- note\nSELECT 1");
    expect(built("/* note */ SELECT 1", "estimate")).toBe("EXPLAIN json = 1, indexes = 1 /* note */ SELECT 1");
  });

  test("buildSql still declines a comment with no statement behind it", () => {
    expect(built("-- only a comment", "analyze")).toBeNull();
    expect(built("/* only a comment */", "analyze")).toBeNull();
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
