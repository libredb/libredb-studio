/**
 * The server's plan seam (src/lib/plan/server-plan.ts): how an engine's plan is asked, the plan statement built or
 * declined with its sentence, the three checks a built statement is held to, and the plan drawn from the rows its
 * request answered. Every format is read by the engine's declaration, whatever its name: its plan functions where it
 * names them (`editor.plan.statement` and `render`, the planted table of tests/helpers/package-catalog.ts), and
 * otherwise a plan asked by request and drawn as rows (`drawPlanRows`). The engines are planted
 * (tests/helpers/planted-sql-engine.ts), each stating a format of its own generated at run time (`plantedPlanFormat`).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PlanStatementFunction, ProviderFunction } from "@libredb/provider-sdk/calls";
import { logger } from "@/lib/logger";
import { drawPlanRows } from "@/lib/plan/row-drawing";
import { planOf, planStatementOf } from "@/lib/plan/server-plan";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import {
  PLANTED_PLAN_FUNCTIONS,
  plantedPlanFormat,
  withExplainFormat,
  withPlan,
  withPlanByRequest,
} from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** The format of `BY_REQUEST`, its own, generated at run time. */
const BY_REQUEST_FORMAT = plantedPlanFormat();

/** A planted engine that states a format and nothing of its plan, so it is asked by request, its execute honouring `plan`. */
const BY_REQUEST = plantedSqlEngine({ edit: withExplainFormat(BY_REQUEST_FORMAT), honours: ["plan"] }).record;

/** The grammar of `engine`'s record. */
function grammarOf(engine: typeof BY_REQUEST) {
  if (engine.statementGrammar === null) throw new Error(`${engine.id} holds no grammar`);
  return engine.statementGrammar;
}

/** The plan offer of `engine`'s record, which builds its plan by a statement. */
function statementOffer(engine: typeof BY_REQUEST) {
  const offer = engine.plan;
  if (offer?.asked !== "statement") throw new Error(`${engine.id} builds no plan statement`);
  return offer;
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

describe("the record's plan offer", () => {
  test("an engine whose plan is asked by request is asked by request, beside no run and never while the person types", () => {
    expect(BY_REQUEST.plan).toEqual({ asked: "request", background: false, liveEstimate: false });
  });

  test("an engine whose record offers no plan has no offer", () => {
    const unhonoured = plantedSqlEngine({ edit: withExplainFormat(BY_REQUEST_FORMAT) }).record;
    expect([plantedSqlEngine().record.plan, unhonoured.plan]).toEqual([null, null]);
  });
});

describe("planStatementOf", () => {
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
    expect(planStatementOf(record, statementOffer(record), format, "SELECT 1", "estimate")).toEqual({
      declined: sentence,
    });
    expect(planStatementOf(record, statementOffer(record), format, "SELECT 2", "analyze")).toEqual({ declined: null });
    expect(calls.plantedPlanStatement).toEqual([
      [format, "SELECT 1", "estimate", grammarOf(record)],
      [format, "SELECT 2", "analyze", grammarOf(record)],
    ]);
  });
});

describe("the engine's declaration", () => {
  test("a format is asked of the engine's declared functions", () => {
    const calls: Calls = {};
    const planted = plantedSqlEngine({ edit: withPlan(), functions: recording(PLANTED_PLAN_FUNCTIONS, calls) });
    const { record } = planted;
    const format = record.client.editor.explainFormat as string;

    // A plan built by a statement carries the grammar it is built and read under, the record's own.
    expect(record.plan).toEqual({
      asked: "statement",
      background: true,
      liveEstimate: false,
      grammar: grammarOf(record),
    });
    expect(planStatementOf(record, statementOffer(record), format, "SELECT 1", "analyze")).toEqual({
      statement: "EXPLAIN SELECT 1",
    });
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
    expect(byRequest.plan).toEqual({ asked: "request", background: false, liveEstimate: false });
    const rows = [{ step: "SCAN t", cost: { rows: 3 } }];
    expect(planOf(byRequest, format, rows)).toEqual(drawPlanRows(rows));

    // A statement function with no renderer: the statement is the function's, the plan the rows drawn.
    const statementOnly = plantedSqlEngine({
      edit: (engine) => {
        withPlan()(engine);
        engine.editor.plan = { statement: "plantedPlanStatement" };
      },
      functions: { plantedPlanStatement: PLANTED_PLAN_FUNCTIONS.plantedPlanStatement },
    }).record;
    const own = statementOnly.client.editor.explainFormat as string;
    expect(statementOnly.plan).toEqual({
      asked: "statement",
      background: false,
      liveEstimate: false,
      grammar: grammarOf(statementOnly),
    });
    expect(planStatementOf(statementOnly, statementOffer(statementOnly), own, "SELECT 1", "estimate")).toEqual({
      statement: "EXPLAIN SELECT 1",
    });
    expect(planOf(statementOnly, own, rows)).toEqual(drawPlanRows(rows));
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

describe("a format's name", () => {
  test("a format's name selects no reader: an engine that names its format plan-rows and declares its plan functions is planned and drawn by them", () => {
    const calls: Calls = {};
    const record = plantedSqlEngine({
      edit: withPlan("plan-rows"),
      functions: recording(PLANTED_PLAN_FUNCTIONS, calls),
      honours: ["plan"],
    }).record;
    expect(record.plan).toEqual({
      asked: "statement",
      background: true,
      liveEstimate: false,
      grammar: grammarOf(record),
    });
    expect(planStatementOf(record, statementOffer(record), "plan-rows", "SELECT 1", "estimate")).toEqual({
      statement: "EXPLAIN SELECT 1",
    });
    const rows = [{ step: "SCAN t" }];
    expect(planOf(record, "plan-rows", rows)).toEqual({ root: { label: "Planted plan", children: [] }, raw: rows });
    expect(calls.plantedPlanStatement).toEqual([["plan-rows", "SELECT 1", "estimate", grammarOf(record)]]);
    expect(calls.plantedPlanRender).toEqual([["plan-rows", rows]]);
  });
});

describe("a declared function's checks", () => {
  const BUILDS: [string, (statement: string) => string][] = [
    ["two statements", (statement) => `EXPLAIN ${statement}; DELETE FROM t`],
    ["another leading word", (statement) => statement],
    ["more than the bound added", (statement) => `EXPLAIN /* ${"x".repeat(300)} */ ${statement}`],
  ];

  test.each(BUILDS)(
    "a declared function is held to the three checks: a built statement of %s ends the request",
    (_label, build) => {
      const warn = spyOn(logger, "error").mockImplementation(() => undefined);
      restores.push(() => warn.mockRestore());
      const statement: PlanStatementFunction = (_format, planned) => ({ statement: build(planned) });
      const record = plantedSqlEngine({
        edit: withPlan(),
        functions: { ...PLANTED_PLAN_FUNCTIONS, plantedPlanStatement: statement },
      }).record;
      expect(() =>
        planStatementOf(
          record,
          statementOffer(record),
          record.client.editor.explainFormat as string,
          "SELECT 1",
          "estimate",
        ),
      ).toThrow(PackageFunctionError);
    },
  );
});
