/**
 * The openings of SQL Server's read-only refusals, byte for byte the legacy module's (src/lib/sql/mssql-read-only-refusals.ts
 * at 99045ca7a), each apart from the others and from the generic budget openings, so no reader of a message could
 * take one refusal for another even though every reader decides by the raised kind.
 */
import { describe, expect, test } from "bun:test";
import { byteBudgetSentence, rowBudgetSentence } from "../../src/read-only-budget";
import { MSSQL_CUT_VALUE_PREFIX, MSSQL_SERIALISED_PREFIX, MSSQL_TIME_BUDGET_PREFIX } from "../../src/refusals";

describe("SQL Server's read-only refusal openings", () => {
  test("are the legacy openings", () => {
    expect(MSSQL_CUT_VALUE_PREFIX).toBe("Read-only execution refused a value the server cut at the byte budget");
    expect(MSSQL_SERIALISED_PREFIX).toBe("Read-only execution cannot bound a serialised result");
    expect(MSSQL_TIME_BUDGET_PREFIX).toBe("Read-only execution exceeded its time budget");
  });

  test("no opening starts another refusal, the generic row and byte sentences included", () => {
    const openings = [
      MSSQL_CUT_VALUE_PREFIX,
      MSSQL_SERIALISED_PREFIX,
      MSSQL_TIME_BUDGET_PREFIX,
      rowBudgetSentence(2, 1),
      byteBudgetSentence(2, 1),
    ];
    for (const opening of openings.slice(0, 3)) {
      expect(openings.filter((other) => other.startsWith(opening))).toEqual([opening]);
    }
  });
});
