/**
 * The agent read's budget check and its row and byte sentences, as Studio words them for every provider
 * (src/lib/db/read-only-budget.ts at a3e79b594).
 */
import { describe, expect, test } from "bun:test";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureRowBytes,
  type ReadOnlyStatementBudget,
  rowBudgetSentence,
} from "../../src/read-only-budget";

const BUDGET: ReadOnlyStatementBudget = { statementTimeoutMs: 1000, maxResultRows: 10, maxResultBytes: 4096 };

describe("assertReadOnlyBudget", () => {
  test("admits a budget of positive integers in range", () => {
    expect(() => assertReadOnlyBudget(BUDGET)).not.toThrow();
  });

  test.each([
    [
      "a zero timeout",
      { ...BUDGET, statementTimeoutMs: 0 },
      "statementTimeoutMs must be a positive integer <= 2147483647",
    ],
    ["a timeout past setTimeout's ceiling", { ...BUDGET, statementTimeoutMs: 2_147_483_648 }, "statementTimeoutMs"],
    ["a fractional row budget", { ...BUDGET, maxResultRows: 1.5 }, "maxResultRows must be a positive integer"],
    ["a byte budget that is no number", { ...BUDGET, maxResultBytes: "4096" as unknown as number }, "maxResultBytes"],
  ])("refuses %s as the query kind, naming the field", (_label, budget, words) => {
    try {
      assertReadOnlyBudget(budget);
      throw new Error("assertReadOnlyBudget admitted it");
    } catch (error) {
      expect((error as { kind?: string }).kind).toBe("query");
      expect((error as Error).message).toContain(words);
    }
  });
});

describe("the row and byte sentences and the per-row byte measure", () => {
  test("are Studio's words, and a bigint is measured as its decimal text", () => {
    expect(rowBudgetSentence(11, 10)).toBe("Read-only execution exceeded the row budget: 11 rows > 10 allowed");
    expect(byteBudgetSentence(5000, 4096)).toBe(
      "Read-only execution exceeded the byte budget: 5000 bytes > 4096 allowed",
    );
    expect(measureRowBytes({ n: BigInt("12345678901234567890") })).toBe(
      Buffer.byteLength('{"n":"12345678901234567890"}'),
    );
    // One positional row as mysql2 streams it: its JSON text, `["c1"]`, is six bytes.
    expect(measureRowBytes(["c1"])).toBe(6);
  });
});
