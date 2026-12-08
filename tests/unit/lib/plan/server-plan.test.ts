/**
 * The server's plan seam (src/lib/plan/server-plan.ts): how an engine's plan is asked, the plan statement built or
 * declined with its sentence, the three checks a built statement is held to, and the plan drawn from the rows its
 * request answered. A format the registry holds is read by the registry's strategy, found at run time
 * (`EXPLAIN_FORMATS`), whatever the engine declares; any other format is read by the engine's declaration: its plan
 * functions where it names them (`editor.plan.statement` and `render`, the planted table of
 * tests/helpers/package-catalog.ts), and otherwise a plan asked by request and drawn as rows. The engines are planted
 * (tests/helpers/planted-sql-engine.ts); a builder that answers what no held builder answers is a spy on the held
 * strategy.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PlanStatementFunction, ProviderFunction } from "@libredb/provider-sdk/calls";
import { logger } from "@/lib/logger";
import { EXPLAIN_FORMATS, getExplainStrategy, heldPlanOffer } from "@/lib/explain";
import { planRowsStrategy } from "@/lib/explain/plan-rows";
import { planOf, planOfferOf, planStatementOf } from "@/lib/plan/server-plan";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { ExplainFormat } from "@/lib/db/types";
import {
  PLANTED_PLAN_FUNCTIONS,
  withExplainFormat,
  withPlan,
  withPlanByRequest,
} from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { type FormatGolden, goldenPath, readGoldenFile } from "../../../helpers/plan-goldens";

/** The first format the registry holds whose strategy builds a statement of the engine's own language. */
const HELD_BUILT = EXPLAIN_FORMATS.find((name) => getExplainStrategy(name)?.planByRequest !== true) as string;
/** The first format the registry holds whose strategy states `planByRequest`. */
const HELD_BY_REQUEST = EXPLAIN_FORMATS.find((name) => getExplainStrategy(name)?.planByRequest === true) as string;

/** A planted engine whose plan is a statement of its own language, in a format the registry holds. */
const BUILT = plantedSqlEngine({ edit: withExplainFormat(HELD_BUILT) }).record;
/** A planted engine whose plan is asked by request in a format the registry holds, its execute honouring `plan`. */
const BY_REQUEST = plantedSqlEngine({ edit: withExplainFormat(HELD_BY_REQUEST), honours: ["plan"] }).record;

/** The held strategy of `format`. */
function strategyOf(format: string) {
  const strategy = getExplainStrategy(EXPLAIN_FORMATS.find((name) => name === format));
  if (strategy === null) throw new Error(`Studio holds no strategy for ${format}`);
  return strategy;
}

/** The grammar of `engine`'s record. */
function grammarOf(engine: typeof BUILT) {
  if (engine.statementGrammar === null) throw new Error(`${engine.id} holds no grammar`);
  return engine.statementGrammar;
}

/** Every call a recording table's functions were handed, by function name, in order. */
type Calls = Record<string, unknown[][]>;

/** `table` with each function wrapped so `calls` records what it was handed. */
function recording(table: Readonly<Record<string, ProviderFunction>>, calls: Calls): Record<string, ProviderFunction> {
  return Object.fromEntries(
    Object.entries(table).map(([name, fn]) => [
      name,
      (...args: unknown[]) => {
        calls[name] = [...(calls[name] ?? []), args];
        return Reflect.apply(fn, undefined, args);
      },
    ]),
  );
}

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

describe("planOfferOf", () => {
  test("an engine whose plan is a built statement is asked by statement, with its format's background and live estimate", () => {
    const strategy = strategyOf(HELD_BUILT);
    expect(planOfferOf(BUILT)).toEqual({
      asked: "statement",
      background: strategy.backgroundPlan !== false,
      liveEstimate: strategy.liveEstimate === true,
    });
  });

  test("an engine whose plan is asked by request is asked by request, with its format's background and live estimate", () => {
    const strategy = strategyOf(HELD_BY_REQUEST);
    expect(planOfferOf(BY_REQUEST)).toEqual({
      asked: "request",
      background: strategy.backgroundPlan !== false,
      liveEstimate: strategy.liveEstimate === true,
    });
  });

  test("an engine whose record offers no plan has no offer", () => {
    const unhonoured = plantedSqlEngine({ edit: withExplainFormat(HELD_BY_REQUEST) }).record;
    expect([planOfferOf(plantedSqlEngine().record), planOfferOf(unhonoured)]).toEqual([null, null]);
  });
});

describe("planStatementOf", () => {
  test("a statement is planned by the statement its format's builder builds under the engine's grammar", () => {
    const strategy = strategyOf(HELD_BUILT);
    for (const mode of ["estimate", "analyze"] as const) {
      const built = strategy.buildSql("SELECT * FROM t", mode, grammarOf(BUILT));
      if (built === null) throw new Error("the format declines SELECT * FROM t");
      expect(planStatementOf(BUILT, HELD_BUILT, "SELECT * FROM t", mode)).toEqual({ statement: built });
    }
  });

  test("a statement a declared function declines is declined with its sentence, or none where it has none", () => {
    const sentence = `declined ${randomUUID()}`;
    const calls: Calls = {};
    const worded: PlanStatementFunction = (_format, planned) =>
      planned === "SELECT 1" ? { declined: sentence } : { declined: null };
    const { record } = plantedSqlEngine({
      edit: withPlan(),
      functions: recording({ ...PLANTED_PLAN_FUNCTIONS, plantedPlanStatement: worded }, calls),
    });
    const format = record.client.editor.explainFormat as string;
    expect(planStatementOf(record, format, "SELECT 1", "estimate")).toEqual({ declined: sentence });
    expect(planStatementOf(record, format, "SELECT 2", "analyze")).toEqual({ declined: null });
    expect(calls.plantedPlanStatement).toEqual([
      [format, "SELECT 1", "estimate", grammarOf(record)],
      [format, "SELECT 2", "analyze", grammarOf(record)],
    ]);
  });

  test("a statement a held builder declines is declined with no sentence where its strategy words none", () => {
    const unworded = EXPLAIN_FORMATS.find((name) => {
      const held = getExplainStrategy(name);
      return held !== null && held.planByRequest !== true && held.declineReason === undefined;
    });
    if (unworded === undefined) throw new Error("Studio holds no built format that words no decline");
    const plain = strategyOf(unworded);
    const build = spyOn(plain, "buildSql").mockReturnValue(null);
    restores.push(() => build.mockRestore());
    expect(planStatementOf(BUILT, unworded, "SELECT 1", "analyze")).toEqual({ declined: null });
  });

  test("a format planned by request builds no statement", () => {
    expect(() => planStatementOf(BY_REQUEST, HELD_BY_REQUEST, "SELECT 1", "estimate")).toThrow(
      "is planned by request and builds none",
    );
  });
});

describe("planOf", () => {
  test("the plan is the one its format's reader draws from the rows", () => {
    const strategy = strategyOf(HELD_BUILT);
    // The rows of the held format's first golden case that hands a list of rows and draws a plan.
    const held = readGoldenFile<FormatGolden>(goldenPath(HELD_BUILT as ExplainFormat)).plans.find(
      (planCase) => "rows" in planCase && Array.isArray(planCase.rows) && planCase.plan !== null,
    );
    if (held === undefined || !("rows" in held) || held.rows === null) {
      throw new Error(`the golden of ${HELD_BUILT} holds no case of rows that draws a plan`);
    }
    const rows = [...held.rows];
    const plan = planOf(BUILT, HELD_BUILT, rows);
    expect(plan).not.toBeNull();
    expect(plan).toEqual(strategy.toPlan(strategy.extractPlan({ rows })));
  });

  test("the reader is handed the rows as their JSON text reads", () => {
    const strategy = strategyOf(HELD_BUILT);
    const extract = spyOn(strategy, "extractPlan");
    restores.push(() => extract.mockRestore());
    planOf(BUILT, HELD_BUILT, [{ at: new Date(0), gone: undefined, n: 1 }]);
    expect(extract).toHaveBeenCalledWith({ rows: [{ at: "1970-01-01T00:00:00.000Z", n: 1 }] });
  });
});

describe("a format the registry does not hold", () => {
  test("a format the registry does not hold is asked of the engine's declared functions", () => {
    const calls: Calls = {};
    const planted = plantedSqlEngine({ edit: withPlan(), functions: recording(PLANTED_PLAN_FUNCTIONS, calls) });
    const { record } = planted;
    const format = record.client.editor.explainFormat as string;
    expect(getExplainStrategy(format)).toBeNull();

    expect(planOfferOf(record)).toEqual({ asked: "statement", background: true, liveEstimate: false });
    expect(planStatementOf(record, format, "SELECT 1", "analyze")).toEqual({ statement: "EXPLAIN SELECT 1" });
    expect(calls.plantedPlanStatement).toEqual([[format, "SELECT 1", "analyze", grammarOf(record)]]);

    const rows = [{ at: new Date(0), gone: undefined, n: 1 }];
    expect(planOf(record, format, rows)).toEqual({
      root: { label: "Planted plan", children: [] },
      raw: [{ at: "1970-01-01T00:00:00.000Z", n: 1 }],
    });
    // The renderer is handed the format and the rows as their JSON text reads, frozen.
    expect(calls.plantedPlanRender).toEqual([[format, [{ at: "1970-01-01T00:00:00.000Z", n: 1 }]]]);
    expect(Object.isFrozen(calls.plantedPlanRender?.[0]?.[1])).toBe(true);
  });

  test("an engine that declares no statement function is planned by request, and one that declares no renderer is drawn as rows", () => {
    const byRequest = plantedSqlEngine({ edit: withPlanByRequest(), honours: ["plan"] }).record;
    const format = byRequest.client.editor.explainFormat as string;
    expect(planOfferOf(byRequest)).toEqual({ asked: "request", background: false, liveEstimate: false });
    expect(() => planStatementOf(byRequest, format, "SELECT 1", "estimate")).toThrow(
      "is planned by request and builds none",
    );
    const rows = [{ step: "SCAN t", cost: { rows: 3 } }];
    expect(planOf(byRequest, format, rows)).toEqual(planRowsStrategy.toPlan(planRowsStrategy.extractPlan({ rows })));

    // A statement function with no renderer: the statement is the function's, the plan the rows drawn.
    const statementOnly = plantedSqlEngine({
      edit: (engine) => {
        withPlan()(engine);
        engine.editor.plan = { statement: "plantedPlanStatement" };
      },
      functions: { plantedPlanStatement: PLANTED_PLAN_FUNCTIONS.plantedPlanStatement },
    }).record;
    const own = statementOnly.client.editor.explainFormat as string;
    expect(planOfferOf(statementOnly)).toEqual({ asked: "statement", background: false, liveEstimate: false });
    expect(planStatementOf(statementOnly, own, "SELECT 1", "estimate")).toEqual({ statement: "EXPLAIN SELECT 1" });
    expect(planOf(statementOnly, own, rows)).toEqual(planRowsStrategy.toPlan(planRowsStrategy.extractPlan({ rows })));
  });

  test("a renderer that fails answers no plan", () => {
    const warn = spyOn(logger, "error").mockImplementation(() => undefined);
    restores.push(() => warn.mockRestore());
    const failing = plantedSqlEngine({
      edit: withPlan(),
      functions: {
        ...PLANTED_PLAN_FUNCTIONS,
        plantedPlanRender: () => ({ root: { label: "Planted plan" }, raw: [] }),
      },
    }).record;
    expect(planOf(failing, failing.client.editor.explainFormat as string, [{ n: 1 }])).toBeNull();
  });
});

describe("the registry branch", () => {
  test("a format the registry holds is read by the registry, whatever the engine declares", () => {
    const thrown = () => {
      throw new Error("a declared plan function was called for a format the registry holds");
    };
    const record = plantedSqlEngine({
      edit: withPlan(HELD_BUILT),
      functions: { plantedPlanStatement: thrown, plantedPlanRender: thrown },
    }).record;
    const strategy = strategyOf(HELD_BUILT);
    expect(planOfferOf(record)).toEqual(heldPlanOffer(HELD_BUILT));
    expect(planStatementOf(record, HELD_BUILT, "SELECT 1", "estimate")).toEqual({
      statement: strategy.buildSql("SELECT 1", "estimate", grammarOf(record)) as string,
    });
    const rows = [{ "QUERY PLAN": [{ Plan: { "Node Type": "Result", "Total Cost": 0.01, "Plan Rows": 1 } }] }];
    expect(planOf(record, HELD_BUILT, rows)).toEqual(strategy.toPlan(strategy.extractPlan({ rows })));
  });

  const BUILDS: [string, (statement: string) => string, string][] = [
    ["two statements", (statement) => `EXPLAIN ${statement}; DELETE FROM t`, "is not exactly one statement"],
    ["another leading word", (statement) => statement, "does not lead with EXPLAIN"],
    [
      "more than the bound added",
      (statement) => `EXPLAIN /* ${"x".repeat(300)} */ ${statement}`,
      "adds more than 256 bytes to the statement",
    ],
  ];

  test.each(
    BUILDS.flatMap(([label, build, refusal]) => [
      ["the registry", label, build, refusal],
      ["a declared function", label, build, refusal],
    ]) as [string, string, (statement: string) => string, string][],
  )(
    "the registry and a declared function are held to the same three checks: %s, a built statement of %s ends the request",
    (reading, _label, build, refusal) => {
      if (reading === "the registry") {
        const strategy = strategyOf(HELD_BUILT);
        const spy = spyOn(strategy, "buildSql").mockImplementation((statement) => build(statement));
        restores.push(() => spy.mockRestore());
        expect(() => planStatementOf(BUILT, HELD_BUILT, "SELECT 1", "estimate")).toThrow(refusal);
        return;
      }
      const warn = spyOn(logger, "error").mockImplementation(() => undefined);
      restores.push(() => warn.mockRestore());
      const statement: PlanStatementFunction = (_format, planned) => ({ statement: build(planned) });
      const record = plantedSqlEngine({
        edit: withPlan(),
        functions: { ...PLANTED_PLAN_FUNCTIONS, plantedPlanStatement: statement },
      }).record;
      expect(() =>
        planStatementOf(record, record.client.editor.explainFormat as string, "SELECT 1", "estimate"),
      ).toThrow(PackageFunctionError);
    },
  );
});
