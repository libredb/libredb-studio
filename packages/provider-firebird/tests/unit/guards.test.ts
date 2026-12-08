/**
 * The refusals the session raises after a statement's prepare and before its execute (src/guards.ts), each for a
 * defect of node-firebird 2.21.0 or a statement that would end the transaction Studio holds for it:
 * - a result holding a DECFLOAT column, which the driver cannot decode (the issue's defect 1): refused naming each
 *   such column, its type and the CAST that reads it as text, and never rewritten;
 * - a non-null value bound to a TIMESTAMP WITH TIME ZONE or a TIME WITH TIME ZONE parameter, which the driver sends as
 *   the wall time of the machine it runs on labelled UTC (the issue's defect 2): refused naming the parameter's type
 *   and showing a literal with its zone; a null bound to one is sent;
 * - a COMMIT, a ROLLBACK or a SET TRANSACTION, which would end or replace the transaction the statement runs in.
 */
import { describe, expect, test } from "bun:test";
import type { FirebirdColumn } from "../../src/driver";
import { QueryError } from "../../src/errors";
import { refuseDecfloatColumns, refuseTransactionControl, refuseZonedParameters } from "../../src/guards";
import { SQL_TYPE_CODES } from "../../src/values";

const C = SQL_TYPE_CODES;

function column(type: number, alias = "C", fields: Partial<FirebirdColumn> = {}): FirebirdColumn {
  return { type, subType: 0, scale: 0, length: 0, nullable: true, alias, ...fields };
}

/** What `work` raised, or a failure of the test when it raised nothing. */
function raised(work: () => void): QueryError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(QueryError);
    return error as QueryError;
  }
  throw new Error("Nothing was raised.");
}

describe("the DECFLOAT refusal", () => {
  test("a result holding a DECFLOAT column is refused before it is executed, naming the column, DECFLOAT(16) and the CAST", () => {
    const error = raised(() => refuseDecfloatColumns([column(C.SQL_LONG, "ID"), column(C.SQL_DEC16, "PRICE")]));
    expect(error.message).toBe(
      "This statement was not run: node-firebird cannot read a DECFLOAT value, and column PRICE is DECFLOAT(16). Select it as text instead, with CAST(PRICE AS VARCHAR(60)).",
    );
    expect(error.kind).toBe("query");
  });

  test("every DECFLOAT column is named, and a name that is no plain identifier is quoted in its CAST", () => {
    const error = raised(() =>
      refuseDecfloatColumns([column(C.SQL_DEC34, "TOTAL"), column(C.SQL_DEC16, 'net "price"')]),
    );
    expect(error.message).toBe(
      'This statement was not run: node-firebird cannot read a DECFLOAT value, and column TOTAL is DECFLOAT(34), column net "price" is DECFLOAT(16). Select them as text instead, with CAST(TOTAL AS VARCHAR(60)), CAST("net ""price""" AS VARCHAR(60)).',
    );
  });

  test("a result with no DECFLOAT column passes", () => {
    expect(() => refuseDecfloatColumns([column(C.SQL_INT128, "N"), column(C.SQL_VARYING, "S")])).not.toThrow();
  });
});

describe("the zoned parameter refusal", () => {
  test("a value bound to a TIMESTAMP WITH TIME ZONE parameter is refused before the execute", () => {
    for (const type of [C.SQL_TIMESTAMP_TZ, C.SQL_TIMESTAMP_TZ_EX]) {
      const error = raised(() =>
        refuseZonedParameters([column(C.SQL_LONG), column(type)], [1, new Date(Date.UTC(2024, 6, 15, 12))]),
      );
      expect(error.message).toBe(
        "This statement was not run: node-firebird sends a value bound to a TIMESTAMP WITH TIME ZONE parameter as the wall time of the machine it runs on, labelled UTC, so parameter 2 would have been stored wrong. Write the value as a literal with its zone instead, such as TIMESTAMP '2024-07-15 12:00:00 Europe/Istanbul'.",
      );
    }
  });

  test("a value bound to a TIME WITH TIME ZONE parameter is refused before the execute", () => {
    for (const type of [C.SQL_TIME_TZ, C.SQL_TIME_TZ_EX]) {
      const error = raised(() => refuseZonedParameters([column(type)], ["12:00:00"]));
      expect(error.message).toBe(
        "This statement was not run: node-firebird sends a value bound to a TIME WITH TIME ZONE parameter as the wall time of the machine it runs on, labelled UTC, so parameter 1 would have been stored wrong. Write the value as a literal with its zone instead, such as TIME '12:00:00 Europe/Istanbul'.",
      );
    }
  });

  test("a null bound to one is sent", () => {
    expect(() =>
      refuseZonedParameters([column(C.SQL_TIMESTAMP_TZ), column(C.SQL_TIME_TZ)], [null, undefined]),
    ).not.toThrow();
  });

  test("a value bound to any other parameter is sent", () => {
    expect(() =>
      refuseZonedParameters(
        [column(C.SQL_TIMESTAMP), column(C.SQL_TYPE_TIME), column(C.SQL_VARYING)],
        [new Date(0), "12:00:00", "x"],
      ),
    ).not.toThrow();
  });
});

describe("the transaction control refusal", () => {
  test.each([
    [9, "SET TRANSACTION"],
    [10, "COMMIT"],
    [11, "ROLLBACK"],
  ])("a statement of type %d (%s) is refused before the execute", (type, words) => {
    const error = raised(() => refuseTransactionControl(type));
    expect(error.message).toBe(
      `This statement was not run: Firebird runs ${words} on the transaction Studio holds for the statement, which would end it behind Studio's back. Use the editor's transaction controls to begin, commit or roll back a transaction.`,
    );
  });

  test("every other statement type passes", () => {
    for (const type of [1, 2, 3, 4, 5, 8, 12, 13, 14]) expect(() => refuseTransactionControl(type)).not.toThrow();
  });
});
