/**
 * The server's plan seam (src/lib/plan/server-plan.ts): how an engine's plan is asked, the plan statement built or
 * declined with its sentence, the three checks a built statement is held to, and the plan drawn from the rows its
 * request answered. The engines are planted (tests/helpers/planted-sql-engine.ts), each stating a format Studio holds,
 * found at run time; a builder that answers what no held builder answers is a spy on the held strategy.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EXPLAIN_FORMATS, getExplainStrategy } from "@/lib/explain";
import { planOf, planOfferOf, planStatementOf } from "@/lib/plan/server-plan";
import { ownLanguagePlanFormat, planByRequestFormat, withPlan } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** A planted engine whose plan is a statement of its own language, in the first such format Studio holds. */
const BUILT = plantedSqlEngine({ edit: withPlan() }).record;
/** A planted engine whose plan is asked by request, its execute honouring `plan`. */
const BY_REQUEST = plantedSqlEngine({ edit: withPlan(planByRequestFormat()), honours: ["plan"] }).record;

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

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

describe("planOfferOf", () => {
  test("an engine whose plan is a built statement is asked by statement, beside every run and not while typing", () => {
    const strategy = strategyOf(ownLanguagePlanFormat());
    expect([strategy.backgroundPlan, strategy.liveEstimate]).toEqual([undefined, undefined]);
    expect(planOfferOf(BUILT)).toEqual({ asked: "statement", background: true, liveEstimate: false });
  });

  test("an engine whose plan is asked by request is asked by request, with its format's background and live estimate", () => {
    const strategy = strategyOf(planByRequestFormat());
    expect(planOfferOf(BY_REQUEST)).toEqual({
      asked: "request",
      background: strategy.backgroundPlan !== false,
      liveEstimate: strategy.liveEstimate === true,
    });
  });

  test("an engine whose record offers no plan has no offer", () => {
    const unhonoured = plantedSqlEngine({ edit: withPlan(planByRequestFormat()) }).record;
    expect([planOfferOf(plantedSqlEngine().record), planOfferOf(unhonoured)]).toEqual([null, null]);
  });
});

describe("planStatementOf", () => {
  test("a statement is planned by the statement its format's builder builds under the engine's grammar", () => {
    const strategy = strategyOf(ownLanguagePlanFormat());
    for (const mode of ["estimate", "analyze"] as const) {
      const built = strategy.buildSql("SELECT * FROM t", mode, grammarOf(BUILT));
      if (built === null) throw new Error("the format declines SELECT * FROM t");
      expect(planStatementOf(BUILT, ownLanguagePlanFormat(), "SELECT * FROM t", mode)).toEqual({ statement: built });
    }
  });

  test("a statement the builder declines is declined with its format's sentence, or none where the format has none", () => {
    const plain = strategyOf(ownLanguagePlanFormat());
    expect(plain.declineReason).toBeUndefined();
    const build = spyOn(plain, "buildSql").mockReturnValue(null);
    restores.push(() => build.mockRestore());
    expect(planStatementOf(BUILT, ownLanguagePlanFormat(), "SELECT 1", "analyze")).toEqual({ declined: null });

    const worded = EXPLAIN_FORMATS.find((name) => getExplainStrategy(name)?.declineReason !== undefined);
    if (worded === undefined) throw new Error("Studio holds no format that words a decline");
    const strategy = strategyOf(worded);
    const sentence = `declined ${randomUUID()}`;
    const wordedBuild = spyOn(strategy, "buildSql").mockReturnValue(null);
    const reason = spyOn(strategy as Required<typeof strategy>, "declineReason").mockReturnValue(sentence);
    restores.push(
      () => wordedBuild.mockRestore(),
      () => reason.mockRestore(),
    );
    expect(planStatementOf(BUILT, worded, "SELECT 1", "estimate")).toEqual({ declined: sentence });
    expect(reason).toHaveBeenCalledWith("SELECT 1", "estimate", grammarOf(BUILT));
  });

  test.each<[string, (statement: string) => string, string]>([
    ["two statements", (statement) => `EXPLAIN ${statement}; DELETE FROM t`, "is not exactly one statement"],
    ["another leading word", (statement) => statement, "does not lead with EXPLAIN"],
    [
      "more than the bound added",
      (statement) => `EXPLAIN /* ${"x".repeat(300)} */ ${statement}`,
      "adds more than 256 bytes to the statement",
    ],
  ])("a built statement of %s ends the request", (_label, build, refusal) => {
    const strategy = strategyOf(ownLanguagePlanFormat());
    const spy = spyOn(strategy, "buildSql").mockImplementation((statement) => build(statement));
    restores.push(() => spy.mockRestore());
    expect(() => planStatementOf(BUILT, ownLanguagePlanFormat(), "SELECT 1", "estimate")).toThrow(refusal);
  });

  test("a format planned by request builds no statement", () => {
    expect(() => planStatementOf(BY_REQUEST, planByRequestFormat(), "SELECT 1", "estimate")).toThrow(
      "is planned by request and builds none",
    );
  });

  test("a format Studio holds no strategy for is a host defect", () => {
    const format = `unheld-${randomUUID()}`;
    expect(() => planStatementOf(BUILT, format, "SELECT 1", "estimate")).toThrow("holds no explain strategy for");
    expect(() => planOf(BUILT, format, [])).toThrow("holds no explain strategy for");
  });
});

describe("planOf", () => {
  test("the plan is the one its format's reader draws from the rows", () => {
    const strategy = strategyOf(ownLanguagePlanFormat());
    const rows = [{ "QUERY PLAN": [{ Plan: { "Node Type": "Result", "Total Cost": 0.01, "Plan Rows": 1 } }] }];
    const plan = planOf(BUILT, ownLanguagePlanFormat(), rows);
    expect(plan).not.toBeNull();
    expect(plan).toEqual(strategy.toPlan(strategy.extractPlan({ rows })));
  });

  test("the reader is handed the rows as their JSON text reads", () => {
    const strategy = strategyOf(ownLanguagePlanFormat());
    const extract = spyOn(strategy, "extractPlan");
    restores.push(() => extract.mockRestore());
    planOf(BUILT, ownLanguagePlanFormat(), [{ at: new Date(0), gone: undefined, n: 1 }]);
    expect(extract).toHaveBeenCalledWith({ rows: [{ at: "1970-01-01T00:00:00.000Z", n: 1 }] });
  });
});
