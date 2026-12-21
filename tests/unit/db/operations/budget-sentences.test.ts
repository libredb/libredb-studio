/**
 * The row and byte budget sentences are written by one shared module, and no other core module writes them.
 *
 * `rowBudgetSentence` and `byteBudgetSentence` in src/lib/db/read-only-budget.ts format the refusal
 * of a result past the row or byte field of a `ReadOnlyStatementBudget`. A reader decides that refusal by its class,
 * but `rowBudgetIn` in src/lib/agent/context-snapshot.ts, and through it the agent's row advice in
 * src/lib/agent/tools.ts, read the two numbers back out of the row sentence. So no source file under src but the
 * shared module writes either opening: a module that typed the sentence out again could reword it without the readers
 * of its numbers noticing. Each provider package raises its own copy of the sentences, held by its own tests.
 *
 * The tree scan reads only the TypeScript sources under src, the only core files that could write an opening.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BYTE_BUDGET_PREFIX,
  byteBudgetSentence,
  ROW_BUDGET_PREFIX,
  rowBudgetSentence,
} from "@/lib/db/read-only-budget";

const REPO = join(import.meta.dir, "../../../..");
const read = (file: string): string => readFileSync(join(REPO, file), "utf8");
const SHARED = "src/lib/db/read-only-budget.ts";
const SHARED_PREFIXES = [ROW_BUDGET_PREFIX, BYTE_BUDGET_PREFIX];

describe("the budget sentences core shares (D367)", () => {
  test("read the way rowBudgetIn reads them", () => {
    expect(rowBudgetSentence(1001, 1000)).toBe("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed");
    expect(byteBudgetSentence(2000000, 1048576)).toBe(
      "Read-only execution exceeded the byte budget: 2000000 bytes > 1048576 allowed",
    );
  });

  test("open with the shared module's prefixes", () => {
    expect(rowBudgetSentence(1, 0).startsWith(`${ROW_BUDGET_PREFIX}: `)).toBe(true);
    expect(byteBudgetSentence(1, 0).startsWith(`${BYTE_BUDGET_PREFIX}: `)).toBe(true);
  });

  test.each(SHARED_PREFIXES)("%p is written once, in the shared module", (prefix) => {
    expect(read(SHARED).split(prefix)).toHaveLength(2);
  });

  test.each(SHARED_PREFIXES)("%p is written in no source file but the shared module", (prefix) => {
    const writers = readdirSync(join(REPO, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      // readdirSync answers with the platform separator; the census names files with "/".
      .map((file) => `src/${file.replaceAll("\\", "/")}`)
      .filter((file) => read(file).includes(prefix));
    expect(writers).toEqual([SHARED]);
  });
});
