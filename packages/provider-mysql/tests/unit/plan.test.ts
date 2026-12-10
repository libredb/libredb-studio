/**
 * MySQL's plan functions (src/plan/), the two its manifest names under `editor.plan`, held to what Studio's own MySQL
 * explain strategies answered before the move.
 *
 * `tests/fixtures/plan/<format>.json` are Studio's goldens of those strategies, tests/fixtures/explain/goldens/ at the
 * parent of the move, one per explain format the manifest states (`mysql-json`, `mysql-text`): every text of Studio's
 * plan statement corpus with what the strategy built or declined for it in both modes, and the plan cases with the plan
 * it drew. Each was written by running Studio's strategy, not by hand, and this test only reads them. Each function is
 * handed the grammar Studio hands it, the manifest's grammar facts compiled by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own MySQL strategy tests and its render model test's MySQL case, each
 * on the function that now answers it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import jsonGolden from "../fixtures/plan/mysql-json.json" with { type: "json" };
import textGolden from "../fixtures/plan/mysql-text.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** MySQL's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
const JSON_FORMAT = "mysql-json";
const TEXT_FORMAT = "mysql-text";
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
    cases: 14,
    lists: 12,
    others: ["extractPlan keeps the rows: the plan is read from them when drawn (2)", "nothing to read is no plan"],
  },
  {
    golden: textGolden as Golden,
    cases: 15,
    lists: 12,
    others: [
      "extractPlan stores the rows verbatim and an empty array when there are none (2)",
      "toRenderModel rejects foreign shapes",
      "toRenderModel rejects foreign shapes (2)",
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
function frozen(rows: readonly unknown[]): readonly Record<string, unknown>[] {
  return Object.freeze((asWritten(rows) as Record<string, unknown>[]).map((row) => Object.freeze(row)));
}

/** `value` as JSON reads it back, so an answer is compared as the golden file holds it. */
function asWritten(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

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
    expect(GOLDENS.map(({ golden }) => golden.format)).toEqual([JSON_FORMAT, TEXT_FORMAT]);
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
  });

  test("no estimate statement of any format holds ANALYZE", () => {
    // The estimate is the plan the editor asks beside every run, so it must plan without executing: MySQL's
    // `EXPLAIN ANALYZE` runs the statement.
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
      "MySQL's plan functions read the explain formats mysql-json and mysql-text, not another-format",
    );
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test.each(MODES)("the statement is read under the SDK's default grammar, whatever grammar is handed (%s)", (mode) => {
    // Under a grammar whose block comments nest this text is a DELETE behind a comment; under the SDK's default, whose
    // block comments are flat, it leads with SELECT. The functions read the leading keyword as Studio's strategies
    // did, under the default, and both formats describe without running.
    const text = "/* a /* b */ SELECT 1 */ DELETE FROM t";
    const nesting: SqlGrammar = Object.freeze({ ...GRAMMAR, blockComment: "nesting" });
    expect(built(JSON_FORMAT, text, mode, nesting)).toBe(`EXPLAIN FORMAT=JSON ${text}`);
    expect(built(TEXT_FORMAT, text, mode, nesting)).toBe(`EXPLAIN ${text}`);
    for (const { golden } of GOLDENS) {
      for (const held of golden.statements) {
        expect(planStatement(golden.format, held.text, mode, nesting), held.text).toEqual(held[mode]);
      }
    }
  });
});

describe("the moved cases: mysql-json", () => {
  test("the formats the functions read are the ones the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(JSON_FORMAT);
    expect(engine?.editor.explainFormatAlternatives).toEqual([TEXT_FORMAT]);
  });

  test("buildSql wraps SELECT with FORMAT=JSON explain in both modes", () => {
    expect(built(JSON_FORMAT, "SELECT * FROM t", "analyze")).toBe("EXPLAIN FORMAT=JSON SELECT * FROM t");
    expect(built(JSON_FORMAT, "SELECT * FROM t", "estimate")).toBe("EXPLAIN FORMAT=JSON SELECT * FROM t");
  });

  test("buildSql returns null for non-SELECT", () => {
    expect(planStatement(JSON_FORMAT, "SHOW TABLES", "analyze", GRAMMAR)).toEqual({ declined: null });
  });

  test("extractPlan keeps the rows: the plan is read from them when drawn", () => {
    const rows = [{ EXPLAIN: '{"query_block":{}}' }];
    expect(renderPlan(JSON_FORMAT, rows)?.raw).toEqual({ query_block: {} });
    expect(renderPlan(JSON_FORMAT, [])).toBeNull();
  });

  // Both live-verified accepted through this exact prefix, and MySQL's EXPLAIN FORMAT=JSON describes without running,
  // so a CTE is safe to explain here - no write can hide inside one.
  test("buildSql explains a CTE and a commented SELECT", () => {
    const cte = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    expect(built(JSON_FORMAT, cte, "analyze")).toBe(`EXPLAIN FORMAT=JSON ${cte}`);
    expect(built(JSON_FORMAT, "-- note\nSELECT 1", "estimate")).toBe("EXPLAIN FORMAT=JSON -- note\nSELECT 1");
    expect(built(JSON_FORMAT, "/* note */ SELECT 1", "estimate")).toBe("EXPLAIN FORMAT=JSON /* note */ SELECT 1");
  });

  test("buildSql still declines a comment with no statement behind it", () => {
    expect(built(JSON_FORMAT, "-- only a comment", "analyze")).toBeNull();
    expect(built(JSON_FORMAT, "/* only a comment */", "analyze")).toBeNull();
  });
});

/**
 * The plans below are what the servers answered on 2026-10-04 for
 * `SELECT c.city, SUM(o.amount) FROM customers c JOIN orders o ON o.customer_id = c.id
 * WHERE c.city = 'x' GROUP BY c.city`, trimmed of keys these tests do not read (#1389).
 * Until then every one of them drew an empty plan under "Query looks good".
 */
describe("the moved cases: mysql-json's plan (#1389)", () => {
  const tree = (rows: readonly Record<string, unknown>[]): PlanNode => {
    const model = renderPlan(JSON_FORMAT, rows);
    if (!model?.root) throw new Error(`expected a tree, got ${JSON.stringify(model)}`);
    return model.root;
  };
  const labels = (node: PlanNode): string[] => [node.label, ...node.children.flatMap(labels)];

  // MySQL 26.7.0 (`mysql:latest`), JSON format version 2.
  const FORMAT_2 = {
    query: "/* select#1 */ select ...",
    query_plan: {
      inputs: [
        {
          inputs: [
            {
              inputs: [
                {
                  alias: "c",
                  operation: "Table scan on c",
                  table_name: "customers",
                  access_type: "table",
                  used_columns: ["id", "city"],
                  estimated_rows: 3.0,
                  estimated_total_cost: 0.55,
                },
              ],
              condition: "(c.city = 'x')",
              operation: "Filter: (c.city = 'x')",
              access_type: "filter",
              estimated_rows: 1.0000000298023224,
              estimated_total_cost: 0.55,
            },
            {
              alias: "o",
              operation: "Index lookup on o using idx_c (customer_id = c.id)",
              index_name: "idx_c",
              table_name: "orders",
              access_type: "index",
              estimated_rows: 1.3333333730697632,
              estimated_total_cost: 0.4666666766007741,
            },
          ],
          join_type: "inner join",
          operation: "Nested loop inner join",
          access_type: "join",
          estimated_rows: 1.3333334128061942,
          estimated_total_cost: 1.016666694482168,
        },
      ],
      group_by: true,
      functions: ["sum(o.amount)"],
      operation: "Group aggregate: sum(o.amount)",
      access_type: "aggregate",
      estimated_rows: 1.0,
      estimated_total_cost: 1.323886374852259,
    },
    query_type: "select",
    json_schema_version: "2.0",
  };

  test("MySQL 26.7 format 2: the operations nest by their inputs, with estimates", () => {
    const root = tree([{ EXPLAIN: JSON.stringify(FORMAT_2) }]);

    expect(labels(root)).toEqual([
      "Group aggregate: sum(o.amount)",
      "Nested loop inner join",
      "Filter: (c.city = 'x')",
      "Table scan on c",
      "Index lookup on o using idx_c (customer_id = c.id)",
    ]);
    expect(root.metrics).toEqual({ estRows: 1, estCost: 1.323886374852259 });
    const lookup = root.children[0].children[1];
    expect(lookup.metrics?.estRows).toBeCloseTo(1.333, 3);
    expect(lookup.detail).toContain("index_name: idx_c");
    // The operation names the alias, so the table it reads stays in the detail.
    expect(lookup.detail).toContain("table_name: orders");
    expect(root.children[0].children[0].children[0].detail).toContain("used_columns: id, city");
    // The statement text is not plan detail.
    expect(root.detail).not.toContain("select#1");
  });

  test("a cell the driver already parsed reads the same as its JSON text", () => {
    expect(tree([{ EXPLAIN: FORMAT_2 }])).toEqual(tree([{ EXPLAIN: JSON.stringify(FORMAT_2) }]));
  });

  test("classic MySQL query_block: tables by name, figures from cost_info", () => {
    const classic = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: "1.02" },
        grouping_operation: {
          using_filesort: false,
          nested_loop: [
            {
              table: {
                table_name: "c",
                access_type: "ALL",
                rows_examined_per_scan: 3,
                filtered: "33.33",
                cost_info: { read_cost: "0.45", prefix_cost: "0.55" },
              },
            },
            {
              table: {
                table_name: "o",
                access_type: "ref",
                key: "idx_c",
                rows_examined_per_scan: 1,
                cost_info: { prefix_cost: "1.02" },
              },
            },
          ],
        },
      },
    };
    const root = tree([{ EXPLAIN: JSON.stringify(classic) }]);

    expect(labels(root)).toEqual(["query block #1", "grouping operation", "table c", "table o"]);
    expect(root.metrics).toEqual({ estCost: 1.02 });
    const scan = root.children[0].children[0];
    expect(scan.metrics).toEqual({ estRows: 3, estCost: 0.55 });
    expect(scan.detail).toContain("access_type: ALL");
    // The label already says the table and the select number.
    expect(scan.detail).not.toContain("table_name");
    expect(root.detail).toBeUndefined();
    expect(root.children[0].detail).toBe("using_filesort: false");
  });

  test("MariaDB 13.0.2 query_block: rows and cost, wrappers nested", () => {
    const mariadb = {
      query_block: {
        select_id: 1,
        cost: 0.020341354,
        nested_loop: [
          {
            read_sorted_file: {
              filesort: {
                sort_key: "customers.`name`",
                table: { table_name: "customers", access_type: "ALL", rows: 3, cost: 0.0113438, filtered: 100 },
              },
            },
          },
          { table: { table_name: "orders", access_type: "ref", key: "idx_c", rows: 1, cost: 0.00709888 } },
        ],
      },
    };
    const root = tree([{ EXPLAIN: JSON.stringify(mariadb) }]);

    expect(labels(root)).toEqual(["query block #1", "read sorted file", "filesort", "table customers", "table orders"]);
    expect(root.children[0].children[0].children[0].metrics).toEqual({ estRows: 3, estCost: 0.0113438 });
  });

  test("OceanBase's text plan is shown as text, one line per node", () => {
    const text = "=====\n|ID|OPERATOR   |NAME|\n-----\n|0 |HASH JOIN  |    |\n=====";
    const model = renderPlan(JSON_FORMAT, [{ "Query Plan": text }]);

    expect(model?.root).toBeTruthy();
    if (!model?.root) return;
    expect(model.raw).toBe(text);
    expect(labels(model.root)).toContain("|0 |HASH JOIN  |    |");
  });

  test("a JSON document of an unknown shape is shown as text, never as an empty plan", () => {
    const model = renderPlan(JSON_FORMAT, [{ EXPLAIN: '{"steps":[]}' }]);
    expect(model?.root).toBeTruthy();
    if (!model?.root) return;
    expect(model.raw).toBe('{"steps":[]}');
  });

  test("nothing to read is no plan", () => {
    // Studio hands the renderer the rows a plan request answered, always a list of rows.
    expect(renderPlan(JSON_FORMAT, [])).toBeNull();
    expect(renderPlan(JSON_FORMAT, frozen([{ EXPLAIN: 7 }, "x"]))).toBeNull();
    expect(renderPlan(JSON_FORMAT, [{ EXPLAIN: null }])).toBeNull();
  });

  test("a figure that is blank, non-numeric or infinite is no figure", () => {
    const root = tree([
      {
        EXPLAIN: {
          query_block: { select_id: 1, cost_info: { query_cost: "" }, rows: "many", cost: Number.POSITIVE_INFINITY },
        },
      },
    ]);
    expect(root.metrics).toBeUndefined();
  });

  test("a plan nested past any optimizer's depth is cut, visibly", () => {
    let plan: Record<string, unknown> = { operation: "leaf" };
    for (let i = 0; i < 100; i++) plan = { operation: `level ${i}`, inputs: [plan] };
    let node = tree([{ EXPLAIN: { query_plan: plan } }]);
    while (node.children.length > 0) node = node.children[0];
    expect(node.label).toBe("plan truncated: nesting limit reached");
  });

  test("an array of objects that are not single-key wrappers is one child per element", () => {
    const root = tree([
      {
        EXPLAIN: {
          query_block: {
            select_id: 1,
            attached_subqueries: [{ dependent: true, query_block: { select_id: 2 } }],
          },
        },
      },
    ]);
    expect(labels(root)).toEqual(["query block #1", "attached subqueries", "query block #2"]);
    expect(root.children[0].detail).toBe("dependent: true");
  });

  // The B4 passthrough is gone (#1389): a MySQL plan is a tree of its own, never the PostgreSQL plan.
  test("mysql-json draws its plan as a tree, with no costing", () => {
    const plan = renderPlan(JSON_FORMAT, [{ EXPLAIN: '{"query_block":{"select_id":1}}' }]);
    expect(plan?.root).not.toBeNull();
    expect(plan?.costing).toBeUndefined();
  });
});

// TiDB v8.5.1, 2026-09-06, mysql2 text protocol: `EXPLAIN SELECT c.country,
// SUM(o.amount) ... JOIN ... GROUP BY c.country ORDER BY total DESC` answered five
// columns (id, estRows, task, access object, operator info) and ten rows, the tree
// carried in the `id` column as box glyphs plus two-space indents.
const TIDB_JOIN_ROWS = [
  { id: "Sort_10", estRows: "4162.50", task: "root", "access object": "", "operator info": "Column#6:desc" },
  {
    id: "└─Projection_12",
    estRows: "4162.50",
    task: "root",
    "access object": "",
    "operator info": "test.probe_wire_customers.country, Column#6",
  },
  {
    id: "  └─HashAgg_13",
    estRows: "4162.50",
    task: "root",
    "access object": "",
    "operator info": "group by:Column#8, funcs:sum(Column#7)->Column#6",
  },
  {
    id: "    └─Projection_31",
    estRows: "4162.50",
    task: "root",
    "access object": "",
    "operator info": "cast(test.probe_wire_orders.amount, decimal(10,0) BINARY)->Column#7",
  },
  {
    id: "      └─HashJoin_24",
    estRows: "4162.50",
    task: "root",
    "access object": "",
    "operator info": "inner join, equal:[eq(test.probe_wire_orders.customer_id, test.probe_wire_customers.id)]",
  },
  {
    id: "        ├─TableReader_27(Build)",
    estRows: "3330.00",
    task: "root",
    "access object": "",
    "operator info": "data:Selection_26",
  },
  {
    id: "        │ └─Selection_26",
    estRows: "3330.00",
    task: "cop[tikv]",
    "access object": "",
    "operator info": "gt(test.probe_wire_orders.amount, 5)",
  },
  {
    id: "        │   └─TableFullScan_25",
    estRows: "10000.00",
    task: "cop[tikv]",
    "access object": "table:o",
    "operator info": "keep order:false, stats:pseudo",
  },
  {
    id: "        └─TableReader_29(Probe)",
    estRows: "10000.00",
    task: "root",
    "access object": "",
    "operator info": "data:TableFullScan_28",
  },
  {
    id: "          └─TableFullScan_28",
    estRows: "10000.00",
    task: "cop[tikv]",
    "access object": "table:c",
    "operator info": "keep order:false, stats:pseudo",
  },
];

// StarRocks 3.3.22, 2026-09-06: `EXPLAIN SELECT 1` answered one column named
// `Explain String` and thirteen rows, two of them empty strings.
const STARROCKS_SELECT1_ROWS = [
  { "Explain String": "EXECUTE IN FE" },
  { "Explain String": "PLAN FRAGMENT 0" },
  { "Explain String": " OUTPUT EXPRS:2: expr" },
  { "Explain String": "  PARTITION: UNPARTITIONED" },
  { "Explain String": "" },
  { "Explain String": "  RESULT SINK" },
  { "Explain String": "" },
  { "Explain String": "  1:Project" },
  { "Explain String": "  |  <slot 2> : 1" },
  { "Explain String": "  |  " },
  { "Explain String": "  0:UNION" },
  { "Explain String": "     constant exprs: " },
  { "Explain String": "         NULL" },
];

/** The text plan drawn from `rows`, which must have a root. */
function textPlan(rows: readonly Record<string, unknown>[]): Plan & { readonly root: PlanNode } {
  const model = renderPlan(TEXT_FORMAT, rows);
  if (model === null || model.root === null) throw new Error("expected a tree plan");
  return model as Plan & { readonly root: PlanNode };
}

describe("the moved cases: mysql-text", () => {
  test("buildSql prefixes SELECT and WITH identically in both modes", () => {
    expect(built(TEXT_FORMAT, "SELECT 1", "estimate")).toBe("EXPLAIN SELECT 1");
    expect(built(TEXT_FORMAT, "SELECT 1", "analyze")).toBe("EXPLAIN SELECT 1");
    expect(built(TEXT_FORMAT, "WITH t AS (SELECT 1) SELECT * FROM t", "estimate")).toBe(
      "EXPLAIN WITH t AS (SELECT 1) SELECT * FROM t",
    );
    expect(built(TEXT_FORMAT, "-- a comment\nSELECT 1", "estimate")).toBe("EXPLAIN -- a comment\nSELECT 1");
  });

  test("buildSql returns null for a non-SELECT and for a comment on its own", () => {
    expect(built(TEXT_FORMAT, "SHOW STATUS", "estimate")).toBeNull();
    expect(built(TEXT_FORMAT, "UPDATE t SET a = 1", "analyze")).toBeNull();
    expect(built(TEXT_FORMAT, "-- nothing here", "estimate")).toBeNull();
  });

  test("extractPlan stores the rows verbatim and an empty array when there are none", () => {
    // The renderer reads the rows as they are: the raw tab is every column of every printed row.
    expect(textPlan(STARROCKS_SELECT1_ROWS).raw).toBe(
      STARROCKS_SELECT1_ROWS.map((row) => row["Explain String"])
        .filter((line) => line !== "")
        .join("\n"),
    );
    expect(renderPlan(TEXT_FORMAT, [])).toBeNull();
  });

  test("toPlan rejects foreign shapes", () => {
    // Studio hands the renderer the rows a plan request answered, always a list: an empty list, a row that is no
    // record, and a row with no column draw no plan.
    expect(renderPlan(TEXT_FORMAT, [])).toBeNull();
    expect(renderPlan(TEXT_FORMAT, frozen(["a line"]))).toBeNull();
    expect(renderPlan(TEXT_FORMAT, [{}])).toBeNull();
  });

  test("TiDB join fixture nests by indentation and reads estRows", () => {
    const { root } = textPlan(TIDB_JOIN_ROWS);
    expect(root.label).toBe("Sort_10");
    expect(root.metrics).toEqual({ estRows: 4162.5 });
    expect(root.detail).toBe("estRows: 4162.50, task: root, operator info: Column#6:desc");
    const hashJoin = root.children[0].children[0].children[0].children[0];
    expect(hashJoin.label).toBe("HashJoin_24");
    expect(hashJoin.children.map((child) => child.label)).toEqual(["TableReader_27(Build)", "TableReader_29(Probe)"]);
    expect(hashJoin.children[0].children[0].label).toBe("Selection_26");
    expect(hashJoin.children[1].children[0].label).toBe("TableFullScan_28");
  });

  test("TiDB raw text joins every column with two spaces, one line per row", () => {
    const lines = (textPlan(TIDB_JOIN_ROWS).raw as string).split("\n");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe("Sort_10  4162.50  root    Column#6:desc");
  });

  test("StarRocks fixture drops blank rows and synthesises an EXPLAIN root", () => {
    const model = textPlan(STARROCKS_SELECT1_ROWS);
    const { root } = model;
    // Two lines sit at indent 0 (EXECUTE IN FE, PLAN FRAGMENT 0), so neither can be
    // the root of the other.
    expect(root.label).toBe("EXPLAIN");
    expect(root.children.map((child) => child.label)).toEqual(["EXECUTE IN FE", "PLAN FRAGMENT 0"]);
    expect(root.children[1].children[0].label).toBe("OUTPUT EXPRS:2: expr");
    const raw = model.raw as string;
    expect(raw.split("\n")).toHaveLength(11);
    expect(raw.split("\n")[0]).toBe("EXECUTE IN FE");
    expect(raw).not.toContain("\n\n");
    expect(root.children[0].metrics).toBeUndefined();
    expect(root.children[0].detail).toBeUndefined();
  });

  test("a non-numeric estRows column produces no metrics", () => {
    const { root } = textPlan([{ id: "Sort_1", estRows: "n/a" }]);
    expect(root.metrics).toBeUndefined();
    expect(root.detail).toBe("estRows: n/a");
  });

  test("an empty or null estRows cell is an absent reading, never a fabricated 0", () => {
    // Number("") is 0 and Number.isFinite(0) is true, so a row whose estRows cell the
    // engine left blank used to render as "~0 rows": a figure nobody measured, which is
    // the class the absence rule (#477) exists to keep off the screen.
    expect(textPlan([{ id: "Sort_1", estRows: "" }]).root.metrics).toBeUndefined();
    expect(textPlan([{ id: "Sort_1", estRows: null }]).root.metrics).toBeUndefined();
    expect(textPlan([{ id: "Sort_1", estRows: "   " }]).root.metrics).toBeUndefined();
  });

  test("a null cell is neither detail nor a line break", () => {
    const { root } = textPlan([{ "Explain String(Nereids Planner)": "PLAN FRAGMENT 0", extra: null }]);
    expect(root.label).toBe("PLAN FRAGMENT 0");
    expect(root.detail).toBeUndefined();
  });
});
