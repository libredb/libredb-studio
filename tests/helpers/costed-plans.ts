/**
 * The costed view's plans: the neutral plans `VisualExplain`'s costed view is drawn from in
 * tests/components/VisualExplain.test.tsx, committed in tests/fixtures/plan-view/costed-plans.json so the view's test
 * reads no explain format's reader (#3255).
 *
 * The file holds `{ cases: [{ name, rows, plan }] }`: `rows` is a PostgreSQL `EXPLAIN (FORMAT JSON)` array as the view's
 * test once handed it to the costed format's reader, and `plan` is the neutral plan that reader draws from it (`null`
 * where it draws none). The inputs are written by hand; `PLAN_GOLDENS=write` rewrites the plans from the reader as it
 * is, through the test "every committed costed view plan is what the costed format's reader draws from its rows, and
 * the file holds no other case", which without it compares.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plan } from "@libredb/provider-sdk/plan";

/** The committed costed view plans. */
export const COSTED_PLANS_FILE = path.resolve(import.meta.dir, "..", "fixtures", "plan-view", "costed-plans.json");

/** One committed case: its name, the array the reader is handed, and the plan it draws. */
export interface CostedPlanCase {
  readonly name: string;
  readonly rows: readonly unknown[];
  readonly plan?: Plan | null;
}

/** The committed file. */
export interface CostedPlansFile {
  readonly cases: readonly CostedPlanCase[];
}

/** The committed file, read anew on every call so each caller holds its own objects. */
export function readCostedPlans(): CostedPlansFile {
  return JSON.parse(readFileSync(COSTED_PLANS_FILE, "utf8")) as CostedPlansFile;
}

/**
 * The committed plan of the case named `name`, a new object on every call as the reader's answer was. Thrown by name:
 * a name the file lacks, and a case whose plan is not written yet.
 */
export function costedPlan(name: string): Plan | null {
  const found = readCostedPlans().cases.find((costedCase) => costedCase.name === name);
  if (found === undefined) throw new Error(`${COSTED_PLANS_FILE} holds no case named ${name}`);
  if (found.plan === undefined) {
    throw new Error(`${COSTED_PLANS_FILE} holds no plan for ${name}: run its test with PLAN_GOLDENS=write`);
  }
  return found.plan;
}
