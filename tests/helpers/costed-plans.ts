/**
 * The costed view's plans: the neutral plans `VisualExplain`'s costed view is drawn from in
 * tests/components/VisualExplain.test.tsx, committed in tests/fixtures/plan-view/costed-plans.json so the view's test
 * reads no explain format's reader (#3255).
 *
 * The file holds `{ cases: [{ name, rows, plan }] }`: `rows` is a PostgreSQL `EXPLAIN (FORMAT JSON)` array as the view's
 * test once handed it to the costed format's reader, and `plan` is the neutral plan that reader draws from it (`null`
 * where it draws none). The inputs were written by hand and the plans by Studio's reader before it moved into
 * PostgreSQL's provider package, whose plan test holds its own copy of the file,
 * libredb-studio-plugins/providers/postgres/tests/fixtures/plan/costed-view-plans.json, to the package's renderer; this copy is the
 * view's input only, and nothing rewrites it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plan } from "@libredb/provider-sdk/plan";

/** The committed costed view plans. */
const COSTED_PLANS_FILE = path.resolve(import.meta.dir, "..", "fixtures", "plan-view", "costed-plans.json");

/** One committed case: its name, the array the reader is handed, and the plan it draws. */
interface CostedPlanCase {
  readonly name: string;
  readonly rows: readonly unknown[];
  readonly plan?: Plan | null;
}

/** The committed file. */
interface CostedPlansFile {
  readonly cases: readonly CostedPlanCase[];
}

/** The committed file, read anew on every call so each caller holds its own objects. */
function readCostedPlans(): CostedPlansFile {
  return JSON.parse(readFileSync(COSTED_PLANS_FILE, "utf8")) as CostedPlansFile;
}

/**
 * The committed plan of the case named `name`, a new object on every call as the reader's answer was. Thrown by name:
 * a name the file lacks, and a case whose plan is not written yet.
 */
export function costedPlan(name: string): Plan | null {
  const found = readCostedPlans().cases.find((costedCase) => costedCase.name === name);
  if (found === undefined) throw new Error(`${COSTED_PLANS_FILE} holds no case named ${name}`);
  if (found.plan === undefined) throw new Error(`${COSTED_PLANS_FILE} holds no plan for ${name}`);
  return found.plan;
}
