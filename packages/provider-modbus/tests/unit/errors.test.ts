/**
 * The package's failures and the boundary every one of them leaves through: each refusal a module raises becomes the
 * contract kind of what its reader has to act on, and the record throws it as the SDK's `providerError` of that kind.
 *
 * FOUR READER ACTIONS, FOUR KINDS, AND THE DIFFERENCE IS IN THE KIND RATHER THAN THE SENTENCE. What a reader does next
 * is the test: edit the REQUEST (`query`), edit the MAP (`config`), look at the DEVICE (`connection`, `timeout`), or
 * tell us (the error rises as itself). The legacy provider made the same split with Studio's classes, measured when a
 * plain `Error` for a user's own bad request was answered as Studio's internal error.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  atBoundary,
  ModbusBudgetRefusal,
  ModbusConfigError as DatabaseConfigError,
  ModbusConnectionError,
  ModbusError,
  ModbusQueryError as QueryError,
  ModbusRefusal,
  ModbusSilenceError,
  toThrown,
} from "../../src/errors";
import { ModbusRequestError } from "../../src/pdu";
import { ModbusMapError } from "../../src/register-map";
import { ModbusTimeout } from "../../src/session";
import { ModbusDecodeError } from "../../src/values";
import { ModbusValveDefect } from "../../src/valve";

/** The record a thrown error carries, as the host reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  return Object.getOwnPropertyDescriptor(error as object, PROVIDER_ERROR_KEY)?.value;
}

describe("a refusal carries what the reader has to act on", () => {
  test("a fault in the read request is a QueryError: the thing to change is the console text", () => {
    const converted = atBoundary(
      new ModbusRequestError("quantity-range-registers", "Quantity must be a whole number from 1 to 125."),
    );
    expect(converted).toBeInstanceOf(QueryError);
    expect((converted as Error).message).toContain("1 to 125");
  });

  test("a fault in the register map is a DatabaseConfigError: the thing to change is the map", () => {
    expect(atBoundary(new ModbusMapError("the map is not valid JSON"))).toBeInstanceOf(DatabaseConfigError);
  });

  test("a decode fault is read as the map's, because every sentence it carries compares the two", () => {
    const converted = atBoundary(new ModbusDecodeError("Type float32 needs 2 register(s) and 1 were given."));
    expect(converted).toBeInstanceOf(DatabaseConfigError);
    expect(converted).not.toBeInstanceOf(QueryError);
  });

  test("OUR defect is not dressed as the user's: a valve refusal rises by identity", () => {
    // The valve fires on bytes this code built, so a 400 here would send someone to fix a document
    // that has nothing wrong with it, and would hide the one failure that should reach us.
    const planted = new ModbusValveDefect("Outbound function code 6 writes.");
    expect(atBoundary(planted)).toBe(planted);
    expect(atBoundary(planted)).not.toBeInstanceOf(QueryError);
    expect(atBoundary(planted)).not.toBeInstanceOf(DatabaseConfigError);
    expect(toThrown(planted)).toBe(planted);
  });

  test("the four are four, not two: no two of them land on one class", () => {
    const classOf = (e: unknown) => {
      const out = atBoundary(e);
      if (out instanceof QueryError) return "query";
      if (out instanceof DatabaseConfigError) return "config";
      return "rises";
    };
    expect([
      classOf(new ModbusRequestError("not-json", "x")),
      classOf(new ModbusMapError("x")),
      classOf(new ModbusValveDefect("x")),
    ]).toEqual(["query", "config", "rises"]);
  });

  test("an unrelated error passes through the boundary unchanged, by identity", () => {
    const boom = new TypeError("undefined is not a function");
    expect(atBoundary(boom)).toBe(boom);
    expect(atBoundary(boom)).not.toBeInstanceOf(QueryError);
    expect(toThrown(boom)).toBe(boom);
  });

  test("a map refusal becomes a DatabaseConfigError and keeps its sentence", () => {
    const converted = atBoundary(new ModbusMapError("the map is not valid JSON"));
    expect(converted).toBeInstanceOf(DatabaseConfigError);
    expect(converted).not.toBeInstanceOf(QueryError);
    expect((converted as Error).message).toBe("the map is not valid JSON");
  });

  test("a QueryError is returned as the same instance, not wrapped twice", () => {
    const already = new QueryError("already converted");
    expect(atBoundary(already)).toBe(already);
  });

  test("the three cases give three different answers, which is what makes the rule a rule", () => {
    const unrelated = new TypeError("x");
    const mapError = new ModbusMapError("y");
    const already = new QueryError("z");
    expect(atBoundary(unrelated)).toBe(unrelated);
    expect(atBoundary(mapError)).not.toBe(mapError);
    expect(atBoundary(already)).toBe(already);
  });
});

describe("the record throws each failure as the contract kind of its reader's action", () => {
  test("each package failure is thrown as its kind with its own words, and the failure as its cause", () => {
    const cases: Array<[Error, string]> = [
      [new ModbusMapError("the map is not valid JSON"), "config"],
      [new ModbusDecodeError("Type float32 needs 2 register(s) and 1 were given."), "config"],
      [new ModbusRequestError("quantity-range-registers", "Quantity must be a whole number from 1 to 125."), "query"],
      [new ModbusConnectionError("The connection to h:1 failed: reset", "h", 1), "connection"],
      [new ModbusTimeout(3000), "timeout"],
      [new ModbusSilenceError("The device did not answer."), "timeout"],
      [new ModbusBudgetRefusal("too many rows", "row-budget-refusal"), "row-budget-refusal"],
      [new ModbusBudgetRefusal("too many bytes", "byte-budget-refusal"), "byte-budget-refusal"],
      [new ModbusBudgetRefusal("too long", "time-budget-refusal"), "time-budget-refusal"],
    ];
    for (const [failure, kind] of cases) {
      const thrown = toThrown(failure) as Error;
      expect([failure.message, recordOf(thrown)]).toEqual([failure.message, { kind }]);
      expect(thrown.message).toBe(failure.message);
      const cause = (thrown as Error & { cause?: unknown }).cause;
      expect(cause).toBeInstanceOf(ModbusError);
      expect([(cause as ModbusError).kind, (cause as ModbusError).message]).toEqual([kind, failure.message]);
    }
  });

  test("a refusal made before anything is sent says so on its record", () => {
    const thrown = toThrown(new ModbusRefusal("Nothing was sent.")) as Error;
    expect(recordOf(thrown)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(thrown.message).toBe("Nothing was sent.");
  });
});
