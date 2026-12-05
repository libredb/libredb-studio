/**
 * The row and byte budget sentences are written by one shared module and built by every provider through it.
 *
 * `rowBudgetSentence` and `byteBudgetSentence` in src/lib/db/read-only-budget.ts format the refusal
 * of a result past the row or byte field of a `ReadOnlyStatementBudget`. A reader decides that refusal by its class,
 * but `rowBudgetIn` in src/lib/agent/context-snapshot.ts, and through it the agent's row advice in
 * src/lib/agent/tools.ts, read the two numbers back out of the row sentence. So each provider with a `queryReadOnly`
 * builds its sentence with the shared constructor, and no source file but the shared module writes either opening:
 * a provider that typed the sentence out again could reword it without the readers of its numbers noticing.
 *
 * The provider files are read, never edited. The tree scan reads only the TypeScript sources under src, the only
 * files that could write an opening.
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
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";

const REPO = join(import.meta.dir, "../../../..");
const read = (file: string): string => readFileSync(join(REPO, file), "utf8");
const SHARED = "src/lib/db/read-only-budget.ts";
const SHARED_PREFIXES = [ROW_BUDGET_PREFIX, BYTE_BUDGET_PREFIX];

/**
 * Each provider with a `queryReadOnly`, by the files that raise its row or byte refusal: each legacy engine's
 * `budgetSentenceFiles` in its census module (tests/helpers/engine-census/), empty for the rest.
 */
const SHARED_USERS: readonly (readonly [string, string])[] = legacyEngineIds().flatMap((type) =>
  censusOf(type).budgetSentenceFiles.map((file) => [type, file] as const),
);

describe("the budget sentences every provider shares (D367)", () => {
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

  // The walk below has no legacy engine to read since PostgreSQL's and DuckDB's budget refusals left with their moves
  // into their provider packages (#3177), each raising its package's own copy of the sentences (backlog PP398).
  test("no legacy engine builds a budget refusal", () => {
    expect(SHARED_USERS).toEqual([]);
  });

  test.each(SHARED_USERS)("%s builds its budget refusal with the shared constructor in %s", (_provider, file) => {
    const source = read(file);
    expect(source).toMatch(
      /import \{[^}]*\b(rowBudgetSentence|byteBudgetSentence)\b[^}]*\} from "[^"]*read-only-budget";/,
    );
    expect(source).toMatch(/\b(rowBudgetSentence|byteBudgetSentence)\(/);
  });
});
