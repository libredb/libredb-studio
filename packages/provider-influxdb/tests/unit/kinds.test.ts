/**
 * The package's failure classes and their edge. A query error carries the query kind, or the kind of one of the three budget refusals
 * that extend it, and no other kind. A timeout, a cancel or a refused configuration is a class of its own, so a query
 * error raised with such a kind would be read by Studio as that kind while every branch that asks for the class reads
 * it as a query error. The narrowing is held at compile time: the typecheck fails on the marked line once a query error
 * accepts any other kind. At the record's edge every failure of these classes leaves as the SDK's provider error of
 * its kind (`toThrown`), carrying the failure as its cause, a profile refusal its reason and a refusal before send its
 * outcome; anything else leaves as itself.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  ByteBudgetRefusal,
  DatabaseConfigError,
  ExecutionProfileError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  toThrown,
} from "../../src/kinds";

/** The record a provider error carries, as Studio's host reads it: the own property alone. */
function recordOf(error: unknown): Readonly<Record<string, unknown>> | undefined {
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as Readonly<Record<string, unknown>>;
}

describe("the query error's kinds", () => {
  test("a query error carries the query kind, or one of the three budget refusals' kinds, and no other", () => {
    expect(new QueryError("refused").kind).toBe("query");
    expect(new RowBudgetRefusal("rows").kind).toBe("row-budget-refusal");
    expect(new ByteBudgetRefusal("bytes").kind).toBe("byte-budget-refusal");
    expect(new TimeBudgetRefusal("time").kind).toBe("time-budget-refusal");
    // @ts-expect-error -- a timeout is its own class (`TimeoutError`), never a query error's kind.
    expect(new QueryError("late", "timeout").kind).toBe("timeout");
  });
});

describe("the record's edge", () => {
  test("a failure of the package leaves as the provider error of its kind, carrying the failure as its cause", () => {
    const refused = new DatabaseConfigError("An InfluxDB connection needs a host.");
    const thrown = toThrown(refused) as Error;
    expect(recordOf(thrown)).toEqual({ kind: "config" });
    expect(thrown.message).toBe("An InfluxDB connection needs a host.");
    expect((thrown as { readonly cause?: unknown }).cause).toBe(refused);
  });

  test("a profile refusal carries its reason, and a refusal before send its outcome", () => {
    const profile = toThrown(new ExecutionProfileError("too broad", "PROFILE_PRIVILEGES_TOO_BROAD"));
    expect(recordOf(profile)).toEqual({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect((profile as Error).message).toBe("too broad");
    const before = new RefusedBeforeSendError("InfluxDB composes no estimating plan for the agent");
    expect(before.kind).toBe("refused-before-send");
    expect(recordOf(toThrown(before))).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
  });

  test("anything that is not the package's failure leaves as itself", () => {
    const defect = new TypeError("a defect");
    expect(toThrown(defect)).toBe(defect);
    expect(toThrown("text")).toBe("text");
  });
});
