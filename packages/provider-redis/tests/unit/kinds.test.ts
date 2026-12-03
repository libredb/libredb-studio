/**
 * The package's failures by contract kind (src/kinds.ts) and the boundary the record throws them through: each class
 * carries its kind and keeps its own name, the agent's refusals by budget are query errors as Studio's were, and
 * `toThrown` turns a package failure into the SDK's provider error of that kind with the same words, the read-only
 * profile's reason code on its refusal, outcome not-sent only for a refusal before anything was sent, and passes
 * anything else on as the very object.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  CancelledError,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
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
      [new ExecutionProfileError("p", "PROFILE_PRIVILEGES_TOO_BROAD"), "execution-profile", "ExecutionProfileError"],
    ] as const;
    for (const [error, kind, name] of cases) {
      expect(error.kind).toBe(kind);
      expect(error.name).toBe(name);
      expect(error.constructor.name).toBe(name);
    }
  });

  test("the agent's refusals by budget are query errors, as Studio's classes of those kinds are", () => {
    for (const refusal of [new RowBudgetRefusal("w"), new ByteBudgetRefusal("b"), new TimeBudgetRefusal("t")]) {
      expect(refusal).toBeInstanceOf(QueryError);
    }
    expect(new ExecutionProfileError("p", "PROFILE_SERVER_UNENFORCED")).not.toBeInstanceOf(QueryError);
  });

  test("a package failure is thrown as the provider error of its kind with its words, the failure its cause", () => {
    const failure = new QueryError("Redis refused database 3: ERR DB index is out of range");
    const thrown = toThrown(failure) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(failure);
    expect(thrown.message).toBe(failure.message);
    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "query" });
    expect(thrown.cause).toBe(failure);
    expect(Object.keys(thrown)).not.toContain("cause");
  });

  test("the read-only profile's refusal carries its reason code, and a refusal before anything was sent says so", () => {
    const profile = toThrown(new ExecutionProfileError("refused", "PROFILE_UNSUPPORTED_TARGET")) as Record<
      symbol,
      unknown
    >;
    expect(profile[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_UNSUPPORTED_TARGET",
    });
    const refused = toThrown(new RefusedBeforeSendError("refused")) as Record<symbol, unknown>;
    expect(refused[PROVIDER_ERROR_KEY]).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    const config = toThrown(new DatabaseConfigError("config")) as Record<symbol, unknown>;
    expect(config[PROVIDER_ERROR_KEY]).toEqual({ kind: "config" });
  });

  test("anything that is not a package failure passes on as the very object", () => {
    const defect = new TypeError("a programming mistake");
    expect(toThrown(defect)).toBe(defect);
    const driver = new Error("Connection is closed.");
    expect(toThrown(driver)).toBe(driver);
  });
});
