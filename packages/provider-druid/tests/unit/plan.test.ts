/**
 * Apache Druid's plan functions (src/plan.ts), the two its manifest names under `editor.plan`, held to what Studio's
 * own Druid explain strategy answered before the move.
 *
 * `tests/fixtures/plan/druid-native.json` is Studio's golden of that strategy, tests/fixtures/explain/goldens/ at the
 * parent of the move: every text of Studio's plan statement corpus with what the strategy built or declined for it in
 * both modes, and the plan cases with the plan it drew. It was written by running Studio's strategy, not by hand, and
 * this test only reads it. Each function is handed the grammar Studio hands it, the manifest's grammar facts compiled
 * by the SDK's `grammarFromFacts`.
 *
 * The cases under "the moved cases" are Studio's own Druid strategy tests, each on the function that now answers it: a
 * value Studio's reader was handed directly is carried in the one row Druid answers, its `PLAN` column holding the
 * value's JSON text, and a stored value of the three columns is the row that holds the three.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode, PlanNode } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix, grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { planStatement, renderPlan } from "../../src/plan";
import golden from "../fixtures/plan/druid-native.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** Druid's grammar, compiled from its manifest's facts as Studio compiles the grammar it hands a plan function. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);
/** A grammar no engine of the package states: Druid's own facts with block comments that nest. */
const NESTING_GRAMMAR: SqlGrammar = grammarFromFacts({ ...facts, blockComment: "nesting" });
const FORMAT = "druid-native";
const PREFIX = "EXPLAIN PLAN FOR ";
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

/** The one row Druid answers a plan in, holding only its `PLAN` column: the plan's JSON text, a text as it is. */
function carried(raw: unknown): Record<string, unknown>[] {
  return [{ PLAN: typeof raw === "string" ? raw : JSON.stringify(raw) }];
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

/** A plan of one scan over a table, as Druid's PLAN column holds it. */
const SCAN_TEXT = JSON.stringify([{ query: { queryType: "scan", dataSource: { type: "table", name: "t" } } }]);

describe("the golden", () => {
  test("the fixture holds the format's 342 texts and its plan cases", () => {
    expect(GOLDEN.format).toBe(FORMAT);
    expect(GOLDEN.statements.length).toBe(342);
    expect(GOLDEN.plans.length).toBe(77);
    const lists = GOLDEN.plans.filter((planCase) => rowsOf(planCase) !== undefined);
    expect(lists.length).toBe(60);
    expect(lists.filter((planCase) => planCase.plan !== null).length).toBe(52);
    const others = GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && "raw" in planCase);
    expect(others.length).toBe(16);
    expect(others.filter((planCase) => planCase.plan !== null).length).toBe(10);
    // The one case that holds neither a list nor a value: Studio's strategy was handed no rows at all, which a
    // renderer is never handed, since Studio hands it the rows the plan request answered.
    expect(
      GOLDEN.plans.filter((planCase) => rowsOf(planCase) === undefined && !("raw" in planCase)).map(({ name }) => name),
    ).toEqual(["extractPlan falls back to the raw rows when none of the three columns is present (3)"]);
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
    // The estimate is the plan the editor asks beside every run, so it must plan without executing; Druid's EXPLAIN
    // never runs what it explains, and the prefix asks no analyze.
    for (const held of GOLDEN.statements) {
      const statement = built(held.text, "estimate");
      if (statement === null) continue;
      expect(statement.startsWith(PREFIX), held.text).toBe(true);
      expect(PREFIX, held.text).not.toContain("ANALYZE");
    }
  });

  test("throws for a format the package does not declare", () => {
    const refusal = new TypeError("Druid's plan functions read the explain format druid-native, not another-format");
    expect(() => planStatement("another-format", "SELECT 1", "estimate", GRAMMAR)).toThrow(refusal);
    expect(() => renderPlan("another-format", [])).toThrow(refusal);
  });

  test("every built statement is the statement behind EXPLAIN PLAN FOR", () => {
    // Druid's execute honours bound params, and Studio binds them to a plan statement only where it is the statement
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

  // Druid's grammar reads `//` as a line comment and a hint as code, the SDK's default grammar reads neither so: the
  // function reads the leading keyword under the default one, as Studio's strategy did, so the SELECT behind such a
  // comment is declined, and a SELECT behind a hint, a block comment to the default grammar, is built. Studio's route
  // cuts the hinted text first, by its own reading under Druid's grammar.
  test.each([
    ["the manifest's own", GRAMMAR],
    ["one whose block comments nest", NESTING_GRAMMAR],
  ])("the statement is read under the SDK's default grammar, whatever grammar is handed (%s)", (_label, grammar) => {
    const behindDoubleSlash = "// c\nSELECT 1";
    expect(classifySelectPrefix(behindDoubleSlash, grammar)).not.toBeNull();
    const behindHint = "/*+ x */ SELECT 1";
    expect(classifySelectPrefix(behindHint, grammar)).toBeNull();
    for (const mode of MODES) {
      expect(planStatement(FORMAT, behindDoubleSlash, mode, grammar)).toEqual({ declined: null });
      expect(planStatement(FORMAT, behindHint, mode, grammar)).toEqual({ statement: `${PREFIX}${behindHint}` });
      for (const held of GOLDEN.statements) {
        expect(planStatement(FORMAT, held.text, mode, grammar), `${mode}: ${held.text}`).toEqual(held[mode]);
      }
    }
  });

  test("a column the row lacks, or whose cell is no text, is left out of the plan's raw value, and the SDK's check reads the plan", () => {
    const cases: readonly [readonly Record<string, unknown>[], unknown][] = [
      [[{ PLAN: SCAN_TEXT }], { plan: JSON.parse(SCAN_TEXT) }],
      [[{ PLAN: SCAN_TEXT, RESOURCES: "[]" }], { plan: JSON.parse(SCAN_TEXT), resources: [] }],
      [
        [{ PLAN: SCAN_TEXT, RESOURCES: 7, ATTRIBUTES: '{"statementType":"SELECT"}' }],
        { plan: JSON.parse(SCAN_TEXT), attributes: { statementType: "SELECT" } },
      ],
    ];
    for (const [rows, raw] of cases) {
      const handed = frozen(rows);
      const answer = renderPlan(FORMAT, handed);
      const check = checkFunctionAnswer("/editor/plan/render", answer, [FORMAT, handed]);
      expect(check, JSON.stringify(rows)).toEqual({ kind: "read", answer: answer as Plan });
      expect(answer?.raw, JSON.stringify(rows)).toEqual(raw);
      expect(Object.keys(answer?.raw as object), JSON.stringify(rows)).toEqual(Object.keys(raw as object));
    }
  });
});

/**
 * Druid stamps every plan with the same all-of-time interval; it is noise in a
 * fixture but it is what the server emits, so it stays.
 */
const ETERNITY = "-146136543-09-08T08:23:32.096Z/146140482-04-24T15:36:27.903Z";
const INTERVALS = { type: "intervals", intervals: [ETERNITY] };

/**
 * Captured from Apache Druid 37.0.0 for
 * `EXPLAIN PLAN FOR SELECT a.region, COUNT(*) AS c FROM libredb_demo a
 *   INNER JOIN (SELECT region, MAX(qty) AS mq FROM libredb_rollup GROUP BY region) b
 *   ON a.region = b.region WHERE a.qty > 5 GROUP BY a.region`.
 *
 * This is the shape that settled the plan tree: a table under a join under a
 * groupBy, with the right leg wrapped in a `query` dataSource. The recursion
 * through `dataSource` is the operator tree. Only the per-request `context`
 * ({queryId, sqlQueryId}) is dropped - it is a fresh UUID on every call and
 * describes the request, not the plan.
 */
const LIVE_JOIN_PLAN = [
  {
    query: {
      queryType: "groupBy",
      dataSource: {
        type: "join",
        left: { type: "table", name: "libredb_demo" },
        right: {
          type: "query",
          query: {
            queryType: "groupBy",
            dataSource: { type: "table", name: "libredb_rollup" },
            intervals: INTERVALS,
            granularity: { type: "all" },
            dimensions: [{ type: "default", dimension: "region", outputName: "d0", outputType: "STRING" }],
            limitSpec: { type: "NoopLimitSpec" },
          },
        },
        rightPrefix: "j0.",
        condition: '("region" == "j0.d0")',
        joinType: "INNER",
      },
      intervals: INTERVALS,
      filter: { type: "range", column: "qty", matchValueType: "LONG", lower: 5, lowerOpen: true },
      granularity: { type: "all" },
      dimensions: [{ type: "default", dimension: "region", outputName: "d0", outputType: "STRING" }],
      aggregations: [{ type: "count", name: "a0" }],
      limitSpec: { type: "NoopLimitSpec" },
    },
    signature: [
      { name: "d0", type: "STRING" },
      { name: "a0", type: "LONG" },
    ],
    columnMappings: [
      { queryColumn: "d0", outputColumn: "region" },
      { queryColumn: "a0", outputColumn: "c" },
    ],
  },
];

/** Live for the same query: RESOURCES lists what the statement reads. */
const LIVE_RESOURCES = [
  { name: "libredb_demo", type: "DATASOURCE" },
  { name: "libredb_rollup", type: "DATASOURCE" },
];

/** Live: ATTRIBUTES is an object, not an array. */
const LIVE_ATTRIBUTES = { statementType: "SELECT" };

/**
 * Live for `EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 5` - the simplest
 * single-query plan there is: a scan straight off a table, no filter and no
 * aggregation. `columns`/`columnTypes` are trimmed for length; nothing the tree
 * reads is affected.
 */
const LIVE_SCAN_PLAN = [
  {
    query: {
      queryType: "scan",
      dataSource: { type: "table", name: "libredb_demo" },
      intervals: INTERVALS,
      resultFormat: "compactedList",
      limit: 5,
      columns: ["__time", "id", "region"],
      columnTypes: ["LONG", "LONG", "STRING"],
      granularity: { type: "all" },
      legacy: false,
    },
    signature: [{ name: "id", type: "LONG" }],
    columnMappings: [{ queryColumn: "id", outputColumn: "id" }],
  },
];

/**
 * Live for `EXPLAIN PLAN FOR SELECT COUNT(*) AS n FROM (SELECT region FROM libredb_demo GROUP BY region)`.
 * The subquery becomes a `query` dataSource, and the outer groupBy reports
 * `dimensions: []` - an empty array, which must not produce an empty row.
 */
const LIVE_SUBQUERY_PLAN = [
  {
    query: {
      queryType: "groupBy",
      dataSource: {
        type: "query",
        query: {
          queryType: "groupBy",
          dataSource: { type: "table", name: "libredb_demo" },
          intervals: INTERVALS,
          granularity: { type: "all" },
          dimensions: [{ type: "default", dimension: "region", outputName: "d0", outputType: "STRING" }],
          limitSpec: { type: "NoopLimitSpec" },
        },
      },
      intervals: INTERVALS,
      granularity: { type: "all" },
      dimensions: [],
      aggregations: [{ type: "count", name: "a0" }],
      limitSpec: { type: "NoopLimitSpec" },
    },
  },
];

/** Live for `... SELECT region FROM libredb_demo UNION ALL SELECT region FROM libredb_rollup`. */
const LIVE_UNION_PLAN = [
  {
    query: {
      queryType: "scan",
      dataSource: {
        type: "union",
        dataSources: [
          { type: "table", name: "libredb_demo" },
          { type: "table", name: "libredb_rollup" },
        ],
      },
      intervals: INTERVALS,
      granularity: { type: "all" },
    },
  },
];

/**
 * Live for `... SELECT region, COUNT(*) AS c FROM libredb_demo GROUP BY region ORDER BY 2 DESC LIMIT 3`.
 * topN names its single grouping key `dimension` (singular), so the dimensions
 * row has to accept both spellings.
 */
const LIVE_TOPN_PLAN = [
  {
    query: {
      queryType: "topN",
      dataSource: { type: "table", name: "libredb_demo" },
      dimension: { type: "default", dimension: "region", outputName: "d0", outputType: "STRING" },
      metric: { type: "numeric", metric: "a0" },
      threshold: 3,
      granularity: { type: "all" },
      aggregations: [{ type: "count", name: "a0" }],
    },
  },
];

/**
 * Live for `... SELECT TIME_FLOOR(__time, 'P1D') AS d, COUNT(*) AS c FROM libredb_demo GROUP BY 1`.
 * Two shapes only this plan reveals: `granularity` is a bare string ("DAY", and
 * "SIX_HOUR" for PT6H) rather than the usual {type:"all"} object, and
 * `dimensions` is explicit null.
 */
const LIVE_TIMESERIES_PLAN = [
  {
    query: {
      queryType: "timeseries",
      dataSource: { type: "table", name: "libredb_demo" },
      intervals: INTERVALS,
      granularity: "DAY",
      dimensions: null,
      virtualColumns: null,
      aggregations: [{ type: "count", name: "a0" }],
    },
  },
];

/**
 * Live for
 * `... SELECT region, SUM(qty) AS s FROM libredb_demo GROUP BY region
 *  UNION ALL SELECT name, COUNT(*) FROM libredb_rollup GROUP BY name`.
 *
 * PLAN is an array and it is NOT always length 1: two aggregating branches of a
 * UNION ALL come back as two independent native queries. Rendering only the first
 * would silently hide half the plan.
 */
const LIVE_TWO_QUERY_PLAN = [
  {
    query: {
      queryType: "groupBy",
      dataSource: { type: "table", name: "libredb_demo" },
      granularity: { type: "all" },
      dimensions: [{ type: "default", dimension: "region", outputName: "d0", outputType: "STRING" }],
      aggregations: [{ type: "longSum", name: "a0", fieldName: "qty" }],
    },
  },
  {
    query: {
      queryType: "groupBy",
      dataSource: { type: "table", name: "libredb_rollup" },
      granularity: { type: "all" },
      dimensions: [{ type: "default", dimension: "name", outputName: "d0", outputType: "STRING" }],
      aggregations: [{ type: "count", name: "a0" }],
    },
  },
];

/** Live for `... SELECT * FROM (VALUES (1),(2)) AS t(x)` - the only inline dataSource SQL can produce. */
const LIVE_INLINE_PLAN = [
  {
    query: {
      queryType: "scan",
      dataSource: { type: "inline", columnNames: ["x"], columnTypes: ["LONG"], rows: [[1], [2]] },
      intervals: INTERVALS,
      granularity: { type: "all" },
    },
  },
];

/** The wire shape: one row, three columns, each holding JSON text. */
function explainRows(
  plan: unknown,
  resources: unknown = LIVE_RESOURCES,
  attributes: unknown = LIVE_ATTRIBUTES,
): Record<string, unknown>[] {
  return [{ PLAN: JSON.stringify(plan), RESOURCES: JSON.stringify(resources), ATTRIBUTES: JSON.stringify(attributes) }];
}

/** The raw value the renderer keeps of the three columns `explainRows` answers. */
function stored(plan: unknown): unknown {
  return { plan, resources: LIVE_RESOURCES, attributes: LIVE_ATTRIBUTES };
}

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

/** The child of `node` at `index`, which must be there. */
function child(node: PlanNode, index: number): PlanNode {
  const found = node.children[index];
  if (found === undefined) throw new Error(`no child ${index} under ${node.label}`);
  return found;
}

/** Builds a one-entry plan around a single native query. */
function planOf(query: unknown): unknown {
  return [{ query }];
}

/** Builds a one-entry plan whose root scan reads the given dataSource. */
function planWithDataSource(dataSource: unknown): unknown {
  return planOf({ queryType: "scan", dataSource });
}

function labels(nodes: readonly PlanNode[]): string[] {
  return nodes.map((node) => node.label);
}

/** Follows first children down from the root, collecting every label on the way. */
function spineLabels(root: PlanNode): string[] {
  const collected: string[] = [];
  for (let node: PlanNode | undefined = root; node !== undefined; node = node.children[0]) {
    collected.push(node.label);
  }
  return collected;
}

/** The dataSource node of a plan built by planWithDataSource. */
function dataSourceNode(dataSource: unknown): PlanNode {
  return child(treeRoot(carried(planWithDataSource(dataSource))), 0);
}

/** A `query` dataSource chain `levels` deep, to exercise the recursion bound. */
function nestedQueryChain(levels: number): unknown {
  let dataSource: unknown = { type: "table", name: "libredb_demo" };
  for (let level = 0; level < levels; level++) {
    dataSource = { type: "query", query: { queryType: "groupBy", dataSource } };
  }
  return planWithDataSource(dataSource);
}

describe("the moved cases", () => {
  test("the format the functions read is the one the manifest states", () => {
    expect(engine?.editor.explainFormat).toBe(FORMAT);
  });

  test("buildSql wraps a SELECT in EXPLAIN PLAN FOR", () => {
    expect(built("SELECT id FROM libredb_demo", "estimate")).toBe("EXPLAIN PLAN FOR SELECT id FROM libredb_demo");
    expect(built("  select 1", "estimate")).toBe("EXPLAIN PLAN FOR   select 1");
  });

  // Druid's EXPLAIN never executes the statement, so analyze has no separate form
  // to build. Declining it would kill the Explain button outright: the
  // direct action always builds with mode "analyze" (`useQueryExecution` in Studio's use-query-execution.ts)
  // and refuses the run when the function declines. SQLite's and Couchbase's packages (their src/plan.ts)
  // return the estimate for both modes for the same reason.
  test("buildSql returns the same plan in analyze mode, matching SQLite's and Couchbase's packages", () => {
    expect(built("SELECT id FROM libredb_demo", "analyze")).toBe("EXPLAIN PLAN FOR SELECT id FROM libredb_demo");
  });

  // Live-verified: `EXPLAIN PLAN FOR SELECT 1 AS c1;` is accepted, so the
  // semicolon needs no special handling and must not be stripped.
  test("buildSql leaves a trailing semicolon in place, which Druid accepts", () => {
    expect(built("SELECT 1 AS c1;", "analyze")).toBe("EXPLAIN PLAN FOR SELECT 1 AS c1;");
  });

  // Live-verified accepted by Druid 37.0.0, and Studio reads `WITH ... SELECT` as a
  // SELECT, so declining it here would leave the Explain button dead on any CTE.
  test("buildSql accepts CTEs that lead to SELECT", () => {
    expect(built("WITH t AS (SELECT 1) SELECT * FROM t", "estimate")).toBe(
      "EXPLAIN PLAN FOR WITH t AS (SELECT 1) SELECT * FROM t",
    );
  });

  test("buildSql accepts SELECT preceded by SQL comments", () => {
    expect(built("-- note\nSELECT 1", "estimate")).toBe("EXPLAIN PLAN FOR -- note\nSELECT 1");
    expect(built("/* multi\nline */ SELECT 1", "analyze")).toBe("EXPLAIN PLAN FOR /* multi\nline */ SELECT 1");
  });

  test("buildSql accepts comments and whitespace interleaved, and stacked ahead of a CTE", () => {
    expect(built("/*a*//*b*/SELECT 1", "estimate")).toBe("EXPLAIN PLAN FOR /*a*//*b*/SELECT 1");
    expect(built("--\nSELECT 1", "estimate")).toBe("EXPLAIN PLAN FOR --\nSELECT 1");
    const stacked = "-- a\n-- b\n  /* c */ WITH t AS (SELECT 1) SELECT * FROM t";
    expect(built(stacked, "analyze")).toBe(`EXPLAIN PLAN FOR ${stacked}`);
  });

  // The near misses. Broadening the prefix must not turn it into "starts with
  // anything": a comment is not a statement, and the word boundary is what keeps
  // SELECTED and WITHER out.
  test("buildSql still declines comment-only input, empty input and words that merely start with the keywords", () => {
    expect(built("-- only a comment", "estimate")).toBeNull();
    expect(built("/* only a comment */", "analyze")).toBeNull();
    expect(built("", "estimate")).toBeNull();
    expect(built("   ", "analyze")).toBeNull();
    expect(built("SELECTED 1", "estimate")).toBeNull();
    expect(built("WITHER", "analyze")).toBeNull();
    // An unterminated block comment never closes, so nothing after it is reached.
    expect(built("/* unterminated SELECT 1", "estimate")).toBeNull();
  });

  // The prefix check lives in the SDK's `classifySelectPrefix`, and so does its
  // backtracking guard - the ReDoS property belongs to the reader, not to this
  // dialect. What stays here is that Druid ROUTES through it: a statement it
  // cannot explain still declines, cheaply.
  test("buildSql declines a long comment run that never reaches a SELECT, without backtracking", () => {
    const started = performance.now();

    expect(built(`${"--".repeat(2000)}UPDATE t SET a = 1`, "analyze")).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
  });

  // Druid rejects UPDATE and DELETE outright and routes INSERT/REPLACE to the MSQ
  // task engine, so none of them is explainable through this endpoint.
  test("buildSql returns null for non-SELECT statements in both modes", () => {
    expect(planStatement(FORMAT, "INSERT INTO t SELECT 1", "estimate", GRAMMAR)).toEqual({ declined: null });
    expect(built("REPLACE INTO t OVERWRITE ALL SELECT 1", "analyze")).toBeNull();
    expect(built("UPDATE t SET a = 1", "estimate")).toBeNull();
    expect(built("DELETE FROM t WHERE a = 1", "analyze")).toBeNull();
    expect(built("EXPLAIN PLAN FOR SELECT 1", "estimate")).toBeNull();
  });

  // All three columns arrive as JSON text, so the envelope parse leaves three
  // escaped blobs behind. Parsing them into the raw value is what gives the raw JSON
  // tab and the AI tab a structure to read instead of one long escaped string.
  test("extractPlan parses all three JSON-string columns into one structure", () => {
    expect(drawn(explainRows(LIVE_JOIN_PLAN)).raw).toEqual({
      plan: LIVE_JOIN_PLAN,
      resources: LIVE_RESOURCES,
      attributes: LIVE_ATTRIBUTES,
    });
  });

  // Live: a statement reading no datasource (SELECT 1) reports RESOURCES "[]".
  test("extractPlan keeps an empty RESOURCES array", () => {
    expect(drawn(explainRows(LIVE_SCAN_PLAN, [], { statementType: "SELECT" })).raw).toEqual({
      plan: LIVE_SCAN_PLAN,
      resources: [],
      attributes: { statementType: "SELECT" },
    });
  });

  // Regression guard. The plan columns are JSON TEXT inside an already-parsed body,
  // so the transport's pass over the outer body correctly leaves their digits alone -
  // relative to that body they sit inside a string literal. This is a SECOND,
  // independent parse and therefore a second chance to round the same value. Live,
  // a native filter's `"matchValue": 9007199254740993` became ...992 in the stored
  // plan, which is what the raw-JSON tab and the AI analyzer then read.
  test("extractPlan keeps a 64-bit filter value exact through the inner parse", () => {
    const exact = "9007199254740993";
    const plan = `[{"query":{"queryType":"scan","dataSource":{"type":"table","name":"libredb_demo"},"filter":{"type":"equals","column":"snowflake_id","matchValueType":"LONG","matchValue":${exact}}}}]`;

    // The premise: a plain parse of this same text really does corrupt the value.
    const naive = JSON.stringify(JSON.parse(plan));
    expect(naive).not.toContain(exact);

    const raw = JSON.stringify(drawn([{ PLAN: plan }]).raw);
    expect(raw).toContain(exact);
    expect(raw).not.toContain("9007199254740992");
  });

  // A plan text that will not parse draws no plan; a column's text that will not parse is kept as text in the raw value
  // of a plan that does, so nothing is lost.
  test("extractPlan keeps a column's text when its JSON cannot be parsed", () => {
    expect(renderPlan(FORMAT, [{ PLAN: "[{ oops", RESOURCES: "", ATTRIBUTES: "{" }])).toBeNull();
    expect(drawn([{ PLAN: JSON.stringify(LIVE_SCAN_PLAN), RESOURCES: "", ATTRIBUTES: "{" }]).raw).toEqual({
      plan: LIVE_SCAN_PLAN,
      resources: "",
      attributes: "{",
    });
  });

  // A column the row lacks is left out of the raw value, whose JSON text is the same as a member stated as undefined
  // read.
  test("extractPlan tolerates any of the three columns being absent", () => {
    expect(renderPlan(FORMAT, [{ PLAN: "[]" }])).toBeNull();
    expect(renderPlan(FORMAT, [{ ATTRIBUTES: '{"statementType":"SELECT"}' }])).toBeNull();
    expect(drawn([{ PLAN: JSON.stringify(LIVE_SCAN_PLAN) }]).raw).toEqual({ plan: LIVE_SCAN_PLAN });
  });

  // A non-string cell cannot be JSON text; it is not a column this reader owns.
  test("extractPlan ignores a column whose cell is not text", () => {
    expect(renderPlan(FORMAT, [{ PLAN: 7, RESOURCES: null, ATTRIBUTES: "[]" }])).toBeNull();
    expect(drawn([{ PLAN: JSON.stringify(LIVE_SCAN_PLAN), RESOURCES: null, ATTRIBUTES: 7 }]).raw).toEqual({
      plan: LIVE_SCAN_PLAN,
    });
  });

  // Nothing recognisable to unwrap: the rows are read as the plan itself, and rows that hold none draw none.
  test("extractPlan falls back to the raw rows when none of the three columns is present: no plan is drawn of them", () => {
    expect(renderPlan(FORMAT, [{ nope: 1 }])).toBeNull();
    expect(renderPlan(FORMAT, [])).toBeNull();
  });

  // The tree carries no metrics anywhere: Druid's planner emits no cost and no row
  // estimate, and PlanNode.metrics is optional, so leaving it out is what
  // keeps the render honest rather than showing fabricated zeros.
  test("toPlan builds the join tree and puts no metrics on any node", () => {
    const model = drawn(explainRows(LIVE_JOIN_PLAN));
    expect(model).toEqual({ root: expect.anything(), raw: stored(LIVE_JOIN_PLAN) });
    const root = treeRoot(explainRows(LIVE_JOIN_PLAN));
    expect(spineLabels(root)).toEqual(["groupBy", 'join INNER on ("region" == "j0.d0")', "table libredb_demo"]);
    const nodes: PlanNode[] = [];
    const walk = (node: PlanNode) => {
      nodes.push(node);
      node.children.forEach(walk);
    };
    walk(root);
    expect(nodes.every((node) => node.metrics === undefined)).toBe(true);
  });

  test("toPlan names the query type at the root and hangs the dataSource off it", () => {
    const root = treeRoot(explainRows(LIVE_JOIN_PLAN));
    expect(labels(root.children)).toEqual([
      'join INNER on ("region" == "j0.d0")',
      "granularity: all",
      "filter: range on qty",
      "dimensions: region AS d0",
      "aggregations: count AS a0",
    ]);
  });

  // rightPrefix is what disambiguates the right leg's columns in the join
  // condition; it is secondary to the condition itself, so it goes in detail.
  test("toPlan walks both legs of a join and keeps rightPrefix as detail", () => {
    const join = child(treeRoot(explainRows(LIVE_JOIN_PLAN)), 0);
    expect(join.detail).toBe("rightPrefix: j0.");
    expect(labels(join.children)).toEqual(["table libredb_demo", "query"]);
    const subquery = child(join, 1);
    expect(labels(subquery.children)).toEqual(["groupBy"]);
    expect(labels(child(subquery, 0).children)).toEqual([
      "table libredb_rollup",
      "granularity: all",
      "dimensions: region AS d0",
    ]);
  });

  test("toPlan renders end to end from what extractPlan stored", () => {
    expect(treeRoot(explainRows(LIVE_JOIN_PLAN)).label).toBe("groupBy");
  });

  test("toPlan renders the simplest scan plan as a query over one table", () => {
    const root = treeRoot(explainRows(LIVE_SCAN_PLAN));
    expect(root.label).toBe("scan");
    expect(labels(root.children)).toEqual(["table libredb_demo", "granularity: all"]);
    expect(child(root, 0).children).toEqual([]);
  });

  // dimensions: [] is live on the outer groupBy here, and an empty row would say
  // nothing, so it is omitted rather than rendered blank.
  test("toPlan renders a subquery dataSource and omits an empty dimensions list", () => {
    const root = treeRoot(explainRows(LIVE_SUBQUERY_PLAN));
    expect(spineLabels(root)).toEqual(["groupBy", "query", "groupBy", "table libredb_demo"]);
    expect(labels(root.children)).toEqual(["query", "granularity: all", "aggregations: count AS a0"]);
  });

  test("toPlan renders every branch of a union dataSource", () => {
    const union = child(treeRoot(explainRows(LIVE_UNION_PLAN)), 0);
    expect(union.label).toBe("union (2 sources)");
    expect(labels(union.children)).toEqual(["table libredb_demo", "table libredb_rollup"]);
  });

  test("toPlan reads topN's singular dimension as well as groupBy's array", () => {
    const root = treeRoot(explainRows(LIVE_TOPN_PLAN));
    expect(root.label).toBe("topN");
    expect(labels(root.children)).toEqual([
      "table libredb_demo",
      "granularity: all",
      "dimensions: region AS d0",
      "aggregations: count AS a0",
    ]);
  });

  // Live: TIME_FLOOR turns granularity into a bare string and dimensions into
  // explicit null, which no other plan shape shows.
  test("toPlan reads a bare-string granularity and tolerates a null dimensions field", () => {
    const root = treeRoot(explainRows(LIVE_TIMESERIES_PLAN));
    expect(root.label).toBe("timeseries");
    expect(labels(root.children)).toEqual(["table libredb_demo", "granularity: DAY", "aggregations: count AS a0"]);
  });

  // PLAN holds two independent native queries here, so a synthetic root is the
  // only way to show both without pretending one is the parent of the other.
  test("toPlan groups a multi-query plan under a synthetic root", () => {
    const root = treeRoot(explainRows(LIVE_TWO_QUERY_PLAN));
    expect(root).toMatchObject({ label: "2 native queries" });
    expect(labels(root.children)).toEqual(["groupBy", "groupBy"]);
    expect(labels(child(root, 0).children)).toEqual([
      "table libredb_demo",
      "granularity: all",
      "dimensions: region AS d0",
      "aggregations: longSum(qty) AS a0",
    ]);
    expect(labels(child(root, 1).children)).toEqual([
      "table libredb_rollup",
      "granularity: all",
      "dimensions: name AS d0",
      "aggregations: count AS a0",
    ]);
  });

  test("toPlan counts the rows of an inline dataSource and names its columns in detail", () => {
    const inline = child(treeRoot(explainRows(LIVE_INLINE_PLAN)), 0);
    expect(inline).toEqual({ label: "inline (2 rows)", detail: "columns: x", children: [] });
  });

  // The rows themselves as the plan, the `PLAN` column holding the plan's text, holding the text of a `{ plan }`
  // wrapper, and holding that text again as a JSON string.
  test("toPlan accepts the plan at every wrapper depth storage may present", () => {
    expect(treeRoot(LIVE_SCAN_PLAN).label).toBe("scan");
    expect(treeRoot(carried(LIVE_SCAN_PLAN)).label).toBe("scan");
    expect(treeRoot(carried({ plan: LIVE_SCAN_PLAN })).label).toBe("scan");
    expect(treeRoot(carried(JSON.stringify(JSON.stringify(LIVE_SCAN_PLAN)))).label).toBe("scan");
    expect(treeRoot(carried(JSON.stringify(JSON.stringify({ plan: LIVE_SCAN_PLAN })))).label).toBe("scan");
  });

  test("toPlan skips a plan entry that carries no native query", () => {
    expect(treeRoot(carried([{ signature: [] }, LIVE_SCAN_PLAN[0]])).label).toBe("scan");
    expect(treeRoot(carried([7, { query: { queryType: 7 } }, LIVE_SCAN_PLAN[0]])).label).toBe("scan");
  });

  describe("dataSource types", () => {
    test("table without a name degrades to the bare type", () => {
      expect(dataSourceNode({ type: "table" })).toEqual({ label: "table", children: [] });
    });

    test("a query dataSource whose inner query is foreign renders as a leaf", () => {
      expect(dataSourceNode({ type: "query", query: { nope: 1 } })).toEqual({ label: "query", children: [] });
      expect(dataSourceNode({ type: "query" })).toEqual({ label: "query", children: [] });
    });

    test("join degrades when joinType or condition is missing", () => {
      expect(dataSourceNode({ type: "join", joinType: "LEFT" }).label).toBe("join LEFT");
      expect(dataSourceNode({ type: "join", condition: '("a" == "b")' }).label).toBe('join on ("a" == "b")');
      expect(dataSourceNode({ type: "join" })).toEqual({ label: "join", children: [] });
    });

    test("join drops a leg that is not a dataSource rather than rendering an empty node", () => {
      const join = dataSourceNode({ type: "join", left: { type: "table", name: "t" }, right: "nope" });
      expect(labels(join.children)).toEqual(["table t"]);
    });

    test("union tolerates a missing or foreign dataSources list", () => {
      expect(dataSourceNode({ type: "union" })).toEqual({ label: "union (0 sources)", children: [] });
      expect(dataSourceNode({ type: "union", dataSources: "nope" })).toEqual({
        label: "union (0 sources)",
        children: [],
      });
      const union = dataSourceNode({ type: "union", dataSources: [7, { type: "table", name: "t" }] });
      expect(union.label).toBe("union (2 sources)");
      expect(labels(union.children)).toEqual(["table t"]);
    });

    // Lookups are not listed in the sidebar but stay queryable by typing SQL, so a
    // plan can still reach one.
    test("lookup names the lookup it reads", () => {
      expect(dataSourceNode({ type: "lookup", lookup: "region_names" })).toEqual({
        label: "lookup region_names",
        children: [],
      });
      expect(dataSourceNode({ type: "lookup" })).toEqual({ label: "lookup", children: [] });
    });

    test("inline tolerates a missing or foreign rows list and column names", () => {
      expect(dataSourceNode({ type: "inline" })).toEqual({ label: "inline (0 rows)", children: [] });
      expect(dataSourceNode({ type: "inline", rows: "nope", columnNames: "nope" })).toEqual({
        label: "inline (0 rows)",
        children: [],
      });
      expect(dataSourceNode({ type: "inline", rows: [[1]], columnNames: ["a", 7, ""] }).detail).toBe("columns: a");
    });

    // Live: `EXPLAIN PLAN FOR SELECT 1 AS c1` plans a one-row inline dataSource, and
    // the count is part of the only text the tree renderer shows.
    test("a count of one reads as singular", () => {
      expect(dataSourceNode({ type: "inline", rows: [[1]] }).label).toBe("inline (1 row)");
      expect(dataSourceNode({ type: "union", dataSources: [{ type: "table", name: "t" }] }).label).toBe(
        "union (1 source)",
      );
    });

    // EXTERN is rejected by the native engine ("Cannot use [EXTERN] with SQL engine
    // [native]"), so an external dataSource can only reach here from the MSQ task
    // engine. It is handled rather than left to the unknown-type leaf because the
    // shape is stable and naming the input source is what makes the node readable.
    test("external names its input source", () => {
      expect(dataSourceNode({ type: "external", inputSource: { type: "inline" } })).toEqual({
        label: "external inline",
        children: [],
      });
      expect(dataSourceNode({ type: "external", inputSource: 7 })).toEqual({ label: "external", children: [] });
      expect(dataSourceNode({ type: "external" })).toEqual({ label: "external", children: [] });
    });

    // Druid adds dataSource types between releases. Dropping one would make the
    // tree quietly lie about what runs, so an unrecognised type becomes a leaf
    // labelled with the type Druid actually sent.
    test("an unrecognised type renders as a leaf labelled with that type", () => {
      expect(dataSourceNode({ type: "unnest", base: { type: "table", name: "t" } })).toEqual({
        label: "unnest",
        children: [],
      });
    });

    test("a dataSource with no type at all still renders a leaf", () => {
      expect(dataSourceNode({ type: 7 })).toEqual({ label: "unknown", children: [] });
      expect(dataSourceNode({})).toEqual({ label: "unknown", children: [] });
    });

    test("a query with no dataSource renders its attribute rows only", () => {
      expect(labels(treeRoot(carried(planOf({ queryType: "scan", granularity: { type: "all" } }))).children)).toEqual([
        "granularity: all",
      ]);
      expect(treeRoot(carried(planWithDataSource("libredb_demo")))).toEqual({ label: "scan", children: [] });
    });
  });

  describe("attribute rows", () => {
    test("granularity reads a period spec, falls back to the type and skips anything else", () => {
      const granularityRow = (granularity: unknown) =>
        labels(treeRoot(carried(planOf({ queryType: "scan", granularity }))).children);
      expect(granularityRow({ type: "period", period: "P1D", timeZone: "UTC" })).toEqual(["granularity: P1D"]);
      expect(granularityRow({ type: "all" })).toEqual(["granularity: all"]);
      expect(granularityRow({ period: 7 })).toEqual([]);
      expect(granularityRow(7)).toEqual([]);
      expect(granularityRow("")).toEqual([]);
    });

    test("filter names the column it restricts, or the number of clauses it combines", () => {
      const filterRow = (filter: unknown) => labels(treeRoot(carried(planOf({ queryType: "scan", filter }))).children);
      expect(filterRow({ type: "equals", column: "region", matchValue: "emea" })).toEqual(["filter: equals on region"]);
      expect(filterRow({ type: "and", fields: [{ type: "equals" }, { type: "range" }] })).toEqual([
        "filter: and (2 clauses)",
      ]);
      expect(filterRow({ type: "true" })).toEqual(["filter: true"]);
      expect(filterRow({ fields: [] })).toEqual(["filter: unknown (0 clauses)"]);
      expect(filterRow("qty > 5")).toEqual([]);
    });

    test("dimensions fall back to the output name and drop entries that name nothing", () => {
      const dimensionRow = (dimensions: unknown) =>
        labels(treeRoot(carried(planOf({ queryType: "groupBy", dimensions }))).children);
      expect(dimensionRow([{ type: "default", outputName: "d0" }])).toEqual(["dimensions: d0"]);
      expect(dimensionRow([{ type: "default", dimension: "region", outputName: "region" }])).toEqual([
        "dimensions: region",
      ]);
      expect(dimensionRow([{ type: "default", dimension: "region" }])).toEqual(["dimensions: region"]);
      expect(dimensionRow([7, {}, { dimension: "qty", outputName: "d1" }])).toEqual(["dimensions: qty AS d1"]);
      expect(dimensionRow([7])).toEqual([]);
    });

    test("aggregations name the aggregated column and drop entries with no type", () => {
      const aggregationRow = (aggregations: unknown) =>
        labels(treeRoot(carried(planOf({ queryType: "groupBy", aggregations }))).children);
      expect(aggregationRow([{ type: "longMax", name: "a0", fieldName: "qty" }])).toEqual([
        "aggregations: longMax(qty) AS a0",
      ]);
      expect(aggregationRow([{ type: "count" }])).toEqual(["aggregations: count"]);
      expect(aggregationRow([{ type: "count", name: "a0" }, 7, { name: "a1" }])).toEqual(["aggregations: count AS a0"]);
      expect(aggregationRow("count")).toEqual([]);
    });
  });

  // Depth is bounded so a plan that somehow nests without end cannot recurse away
  // the stack. The bound is far past any real plan - the deepest live one is three
  // dataSource hops - so it only ever fires on a pathological shape.
  test("toPlan bounds the dataSource recursion depth", () => {
    const deep = spineLabels(treeRoot(carried(nestedQueryChain(40))));
    expect(deep.at(-1)).toBe("plan truncated: nesting limit reached");
    expect(deep.length).toBeLessThan(70);
    // A chain that stays inside the bound still reaches its table.
    expect(spineLabels(treeRoot(carried(nestedQueryChain(3)))).at(-1)).toBe("table libredb_demo");
  });

  // Studio's reader was also handed undefined and `{ plan: undefined }`, which no JSON text carries; `{}` stands for
  // both as a row holds them.
  test("toPlan rejects shapes that are not Druid plans", () => {
    expect(renderPlan(FORMAT, carried(null))).toBeNull();
    expect(renderPlan(FORMAT, carried(7))).toBeNull();
    expect(renderPlan(FORMAT, carried([]))).toBeNull();
    expect(renderPlan(FORMAT, carried({}))).toBeNull();
    expect(renderPlan(FORMAT, carried([{ signature: [] }]))).toBeNull();
    expect(renderPlan(FORMAT, carried([{ id: 3, parent: 0, detail: "SCAN users" }]))).toBeNull();
    expect(renderPlan(FORMAT, [{ id: 3, parent: 0, detail: "SCAN users" }])).toBeNull();
  });

  test("toPlan rejects column text that is not JSON, and a pathological wrapper chain", () => {
    expect(renderPlan(FORMAT, carried("[{ oops"))).toBeNull();
    expect(renderPlan(FORMAT, carried(""))).toBeNull();
    expect(renderPlan(FORMAT, carried({ plan: { plan: { plan: { plan: LIVE_SCAN_PLAN } } } }))).toBeNull();
  });
});

// ============================================================================
// The round trip Druid's explain format promises
// ----------------------------------------------------------------------------
// The package's integration test holds the answer's shape, the three upper-case columns each holding JSON TEXT, and
// its own renderer over that answer; these hold the package's two functions over the same answer, as the legacy
// provider's suite held Studio's strategy over its own query.
// ============================================================================

function walk(node: PlanNode, seen: PlanNode[] = []): PlanNode[] {
  seen.push(node);
  for (const next of node.children) walk(next, seen);
  return seen;
}

/**
 * `EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 500` verbatim, minus the
 * per-request `context` (a fresh UUID pair that describes the request rather than
 * the plan) and with `signature`/`columnMappings` trimmed to one entry each -
 * neither is walked by the tree.
 */
const SCAN_500_PLAN = [
  {
    query: {
      queryType: "scan",
      dataSource: { type: "table", name: "libredb_demo" },
      intervals: INTERVALS,
      resultFormat: "compactedList",
      limit: 500,
      columns: ["__time", "snowflake_id", "id", "name", "region", "qty", "amount", "row_count"],
      columnTypes: ["LONG", "LONG", "LONG", "STRING", "STRING", "LONG", "DOUBLE", "LONG"],
      granularity: { type: "all" },
      legacy: false,
    },
    signature: [{ name: "id", type: "LONG" }],
    columnMappings: [{ queryColumn: "id", outputColumn: "id" }],
  },
];
const SCAN_500_RESOURCES = [{ name: "libredb_demo", type: "DATASOURCE" }];
const SCAN_500_ATTRIBUTES = { statementType: "SELECT" };

describe("DruidProvider explain", () => {
  test("runs the strategy's statement and renders the plan Druid answered with", () => {
    const sql = built('SELECT * FROM "libredb_demo" LIMIT 500', "analyze");
    // The answer's one row as the package answers it: every cell JSON TEXT under its upper-case column.
    const rows = [
      {
        PLAN: JSON.stringify(SCAN_500_PLAN),
        RESOURCES: JSON.stringify(SCAN_500_RESOURCES),
        ATTRIBUTES: JSON.stringify(SCAN_500_ATTRIBUTES),
      },
    ];

    const model = drawn(rows);

    expect(sql).toBe('EXPLAIN PLAN FOR SELECT * FROM "libredb_demo" LIMIT 500');
    // The three columns arrive as JSON TEXT, so the envelope parse leaves three
    // escaped blobs behind; parsing them is what gives the raw-JSON and AI
    // tabs a structure rather than one long escaped string.
    expect(model.raw).toEqual({ plan: SCAN_500_PLAN, resources: SCAN_500_RESOURCES, attributes: SCAN_500_ATTRIBUTES });

    const root = treeRoot(rows);
    expect(root.label).toBe("scan");
    expect(root.children.map((node) => node.label)).toEqual(["table libredb_demo", "granularity: all"]);
    // No cost and no row estimate on any node: Druid's planner emits neither, and
    // an empty metrics column is the honest render rather than a fabricated zero.
    expect(walk(root).every((node) => node.metrics === undefined)).toBe(true);
  });

  test("an EXPLAIN of a statement Druid cannot run is never built", () => {
    // UPDATE and DELETE are not in the grammar and INSERT/REPLACE need the MSQ
    // task engine, so none of them is explainable through this endpoint.
    expect(built("UPDATE libredb_demo SET qty = 1", "analyze")).toBeNull();
  });
});
