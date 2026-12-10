/**
 * The package's failures by contract kind (src/kinds.ts) and the boundary the record throws them through: each class
 * carries its kind and keeps its own name, and `toThrown` turns a package failure into the SDK's provider error of
 * that kind with the same words, outcome not-sent only for a refusal before anything was sent, and passes anything
 * else on as the very object.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  CancelledError,
  ConnectionError,
  DatabaseConfigError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  toThrown,
} from "../../src/kinds";

describe("the package's failures", () => {
  test("each class carries the contract kind Studio answers it as, and its own name", () => {
    const cases = [
      [new QueryError("q"), "query", "QueryError"],
      [new DatabaseConfigError("c"), "config", "DatabaseConfigError"],
      [new ConnectionError("n"), "connection", "ConnectionError"],
      [new AuthenticationError("a"), "authentication", "AuthenticationError"],
      [new RefusedBeforeSendError("r"), "refused-before-send", "RefusedBeforeSendError"],
      [new RowBudgetRefusal("w"), "row-budget-refusal", "RowBudgetRefusal"],
      [new ByteBudgetRefusal("b"), "byte-budget-refusal", "ByteBudgetRefusal"],
      [new TimeBudgetRefusal("t"), "time-budget-refusal", "TimeBudgetRefusal"],
      [new TimeoutError("o"), "timeout", "TimeoutError"],
      [new CancelledError("x"), "cancelled", "CancelledError"],
    ] as const;
    for (const [error, kind, name] of cases) {
      expect(error.kind).toBe(kind);
      expect(error.name).toBe(name);
      expect(error.constructor.name).toBe(name);
    }
  });

  test("a package failure is thrown as the provider error of its kind with its words, the failure its cause", () => {
    const failure = new QueryError("max-depth is an integer of 2 or more");
    const thrown = toThrown(failure) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(failure);
    expect(thrown.message).toBe(failure.message);
    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "query" });
    expect(thrown.cause).toBe(failure);
    expect(Object.keys(thrown)).not.toContain("cause");
  });

  test("a refusal before anything was sent says so, and no other kind does", () => {
    const refused = toThrown(new RefusedBeforeSendError("refused")) as Record<symbol, unknown>;
    expect(refused[PROVIDER_ERROR_KEY]).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    const config = toThrown(new DatabaseConfigError("config")) as Record<symbol, unknown>;
    expect(config[PROVIDER_ERROR_KEY]).toEqual({ kind: "config" });
  });

  test("anything that is not a package failure passes on as the very object", () => {
    const defect = new TypeError("a programming mistake");
    expect(toThrown(defect)).toBe(defect);
    const studios = new Error("The egress service's own refusal.");
    expect(toThrown(studios)).toBe(studios);
  });
});
