/**
 * Holds what every explain format builds, declines, stores and answers as its neutral plan to the goldens written from
 * the strategies as they were before the plan's building and reading moved (#3255): a characterisation test, so a move
 * that changes one statement, one decline sentence, one stored value or one plan fails here. The goldens and how they are rewritten are described in
 * tests/helpers/plan-goldens.ts.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import type { ExplainFormat } from "@/lib/db/types";
import { EXPLAIN_FORMATS } from "@/lib/explain";
import {
  answeredPlans,
  type FormatGolden,
  GOLDENS_DIRECTORY,
  goldenPath,
  readGoldenFile,
  statementGoldens,
  STATEMENT_CORPUS,
  WRITING_GOLDENS,
  withoutPlan,
  writeGoldenFile,
} from "../../../helpers/plan-goldens";

/** `value` as JSON reads it back, so an answer is compared as the golden file can hold it. */
function asWritten<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** `format`'s golden with every answer from the code as it is; written first under PLAN_GOLDENS=write. */
function answeredGolden(format: ExplainFormat): { held: FormatGolden; answered: FormatGolden } {
  const held = readGoldenFile<FormatGolden>(goldenPath(format));
  const answered = asWritten<FormatGolden>({
    format,
    plans: answeredPlans(format, held.plans),
    statements: statementGoldens(format),
  });
  if (WRITING_GOLDENS) {
    writeGoldenFile(goldenPath(format), answered);
    return { held: answered, answered };
  }
  return { held, answered };
}

describe("the plan goldens", () => {
  test("a golden and a markup golden are held for every format the registry holds, and for no other", () => {
    const files = readdirSync(GOLDENS_DIRECTORY).sort();
    const expected = EXPLAIN_FORMATS.flatMap((format) => [`${format}.dom.json`, `${format}.json`]).sort();
    expect(files).toEqual(expected);
  });

  test.each([...EXPLAIN_FORMATS])(
    "%s builds or declines every corpus text in both modes as its golden holds",
    (format) => {
      const { held, answered } = answeredGolden(format);
      expect(held.format).toBe(format);
      expect(held.statements.map(({ text }) => text)).toEqual([...STATEMENT_CORPUS]);
      expect(answered.statements).toEqual(held.statements);
    },
  );

  test.each([...EXPLAIN_FORMATS])("%s stores for each case the value its golden holds", (format) => {
    const { held, answered } = answeredGolden(format);
    expect(held.plans.length).toBeGreaterThan(0);
    expect(new Set(held.plans.map(({ name }) => name)).size).toBe(held.plans.length);
    expect(answered.plans.map(withoutPlan)).toEqual(held.plans.map(withoutPlan));
  });

  test.each([...EXPLAIN_FORMATS])(
    "every format answers a plan whose root, raw and costing are its golden's: %s",
    (format) => {
      const { held, answered } = answeredGolden(format);
      for (const planCase of held.plans) expect(Object.hasOwn(planCase, "plan")).toBe(true);
      expect(answered.plans.map(({ name, plan }) => ({ name, plan }))).toEqual(
        held.plans.map(({ name, plan }) => ({ name, plan })),
      );
    },
  );
});
