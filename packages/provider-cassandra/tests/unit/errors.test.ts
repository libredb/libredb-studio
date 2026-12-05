/**
 * The Apache Cassandra package's failures as the record throws them (`toThrown`): each class carries the contract kind
 * Studio answered the legacy provider's class of the same name as, its words unchanged, a profile refusal its deny
 * code, and a refusal before send the not-sent outcome.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  toThrown,
} from "../../src/errors";
import { CassandraTransportError } from "../../src/transport";

type Thrown = Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

describe("Apache Cassandra failures as the record throws them", () => {
  test.each([
    ["a statement the cluster refused", new QueryError("line 1:7 no viable alternative at input"), "query"],
    [
      "a refused credential",
      new AuthenticationError("Provided username and/or password are incorrect"),
      "authentication",
    ],
    ["an unreachable cluster", new ConnectionError("All host(s) tried for query failed"), "connection"],
    ["a configuration refused before any dial", new DatabaseConfigError("Apache Cassandra requires a host"), "config"],
    ["a client or server timeout", new TimeoutError("Operation timed out - received only 0 responses."), "timeout"],
    [
      "a result past its row budget",
      new RowBudgetRefusal("Read-only execution exceeded the row budget"),
      "row-budget-refusal",
    ],
    [
      "a result past its byte budget",
      new ByteBudgetRefusal("Read-only execution exceeded the byte budget"),
      "byte-budget-refusal",
    ],
    [
      "a read past its time budget",
      new TimeBudgetRefusal("Read-only execution exceeded the time budget"),
      "time-budget-refusal",
    ],
  ])("%s is thrown as its kind, in its own words, carrying the package's error as its cause", (_, error, kind) => {
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind } as ProviderErrorRecord);
    expect(thrown.message).toBe(error.message);
    expect(thrown.cause).toBe(error);
    expect(Object.getOwnPropertyDescriptor(thrown, "cause")?.enumerable).toBe(false);
  });

  test("a profile refusal is thrown with its deny code", () => {
    const error = new ExecutionProfileError("refused", "PROFILE_PRIVILEGES_TOO_NARROW");
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_NARROW",
    });
    expect(thrown.message).toBe("refused");
    expect(thrown.cause).toBe(error);
  });

  test("a statement refused before any session is opened is thrown with the not-sent outcome", () => {
    const error = new RefusedBeforeSendError("Apache Cassandra composes no estimating plan for the agent");
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(thrown.message).toBe(error.message);
  });

  test("the budget refusals and the refusal before send are query errors, as Studio's classes were", () => {
    for (const error of [
      new RefusedBeforeSendError("x"),
      new RowBudgetRefusal("x"),
      new ByteBudgetRefusal("x"),
      new TimeBudgetRefusal("x"),
    ]) {
      expect(error).toBeInstanceOf(QueryError);
    }
    expect(new ExecutionProfileError("x", "PROFILE_SERVER_UNENFORCED")).not.toBeInstanceOf(QueryError);
  });

  test("a failure that is not the package's passes as it is, the transport's own failure included", () => {
    const defect = new TypeError("not a function");
    const transport = new CassandraTransportError("line 1:7 no viable alternative", "syntax", 8192);

    expect(toThrown(defect)).toBe(defect);
    expect(toThrown(transport)).toBe(transport);
  });
});
