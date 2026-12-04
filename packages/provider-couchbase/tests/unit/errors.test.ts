/**
 * The Couchbase package's failures as the record throws them (`toThrown`): their contract kind, their words, a
 * profile refusal's deny code, and a refusal before send's not-sent outcome.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import {
  CouchbaseBudgetRefusal,
  CouchbaseConfigError,
  CouchbaseProfileError,
  CouchbaseQueryError,
  CouchbaseRefusedBeforeSendError,
  toThrown,
} from "../../src/errors";
import { CouchbaseError } from "../../src/transport";

type Thrown = Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

describe("Couchbase failures as the record throws them", () => {
  test("a refusal of the package is thrown as a query error in its own words", () => {
    const error = new CouchbaseQueryError('A Couchbase path needs a "schema" container level and a segment for it');
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "query" });
    expect(thrown.message).toBe(error.message);
    expect(thrown.cause).toBe(error);
  });

  test("a configuration the transport refuses is thrown as a config error in its own words", () => {
    const error = new CouchbaseConfigError("Invalid host: expected a hostname or an IP address");
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "config" });
    expect(thrown.message).toBe(error.message);
    expect(thrown.cause).toBe(error);
  });

  test("a profile refusal is thrown with its deny code, and carries the package's error as its cause", () => {
    const error = new CouchbaseProfileError("refused", "PROFILE_PRIVILEGES_TOO_NARROW");
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_NARROW",
    });
    expect(thrown.cause).toBe(error);
    expect(Object.getOwnPropertyDescriptor(thrown, "cause")?.enumerable).toBe(false);
  });

  test("a statement refused before any request is thrown with the not-sent outcome", () => {
    const error = new CouchbaseRefusedBeforeSendError("Couchbase composes no estimating plan for the agent");
    const thrown = toThrown(error) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(thrown.message).toBe(error.message);
  });

  test("a budget refusal is thrown as the budget's own kind", () => {
    const thrown = toThrown(
      new CouchbaseBudgetRefusal(
        "Read-only execution exceeded the row budget: 4 rows > 3 allowed",
        "row-budget-refusal",
      ),
    ) as Thrown;

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "row-budget-refusal" });
  });

  test("a failure that is not the package's passes as it is, the transport's own failure included", () => {
    const refusal = new Error("Studio's egress rule refused the address");
    const transport = new CouchbaseError("syntax error", 3000);

    expect(toThrown(refusal)).toBe(refusal);
    expect(toThrown(transport)).toBe(transport);
  });
});
