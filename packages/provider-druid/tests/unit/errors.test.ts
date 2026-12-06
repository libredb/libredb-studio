/**
 * A transport failure as the error it is to Studio (`mapDruidError`), and the error as the record throws it
 * (`toThrown`): its contract kind, its words, and a profile refusal's deny code.
 *
 * The category-keyed cases are the legacy provider's `mapDruidError` (src/lib/db/providers/sql/druid/index.ts at the
 * parent of the move, 0ebdf19d0), which keyed on the category the cluster classified a failure into and never on the
 * HTTP status. A failure the cluster classified nothing for is the request's own: a deadline, a connection that never
 * opened, or the request's own words.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import {
  DruidAuthenticationError,
  DruidConnectionError,
  DruidError,
  DruidProfileError,
  DruidQueryError,
  mapDruidError,
  toThrown,
} from "../../src/errors";
import { DRUID_ERROR_CATEGORIES, DruidDeadlineError, DruidTransportError } from "../../src/transport";

/** A failure the cluster classified into `category`, as the envelope reader raises it. */
function classified(category: string, message = "the cluster's words"): DruidTransportError {
  return new DruidTransportError(message, category, "general", "USER");
}

function kindOf(error: unknown): unknown {
  return (mapDruidError(error) as DruidError).kind;
}

describe("Druid error mapping", () => {
  // druid-basic-security refusing the credential, or a role without the permission the statement needs.
  test.each(["UNAUTHORIZED", "FORBIDDEN"] as const)("%s is an authentication failure", (category) => {
    const mapped = mapDruidError(classified(DRUID_ERROR_CATEGORIES[category]));

    expect(mapped).toBeInstanceOf(DruidAuthenticationError);
    expect((mapped as DruidError).kind).toBe("authentication");
  });

  test("TIMEOUT is the cluster's deadline, a timeout", () => {
    expect(kindOf(classified(DRUID_ERROR_CATEGORIES.TIMEOUT))).toBe("timeout");
  });

  test("CANCELED is a cancellation", () => {
    expect(kindOf(classified(DRUID_ERROR_CATEGORIES.CANCELED))).toBe("cancelled");
  });

  // `SELECT 1/0` answers HTTP 500 with persona ADMIN and category UNCATEGORIZED: a statement the user wrote, never a
  // server fault, so every remaining category is the statement's, in Druid's own words.
  test.each(["INVALID_INPUT", "UNSUPPORTED", "NOT_FOUND", "UNCATEGORIZED", "RUNTIME_FAILURE", "SOME_FUTURE_CATEGORY"])(
    "%s is a statement the cluster rejected, in its own words",
    (category) => {
      const mapped = mapDruidError(classified(category, "/ by zero"));

      expect(mapped).toBeInstanceOf(DruidQueryError);
      expect((mapped as Error).message).toBe("/ by zero");
    },
  );

  test("a deadline the client reached is a timeout", () => {
    expect(
      kindOf(new DruidDeadlineError("Druid request failed: The request did not finish within its time limit")),
    ).toBe("timeout");
  });

  // A connection that never opened says "could not be reached within", which is no slow statement.
  test.each(["refused", "timed-out", "reset", "tls", "redirect"] as const)(
    "a request that failed as %s is a connection failure",
    (failure) => {
      const mapped = mapDruidError(
        new DruidTransportError("Druid request failed: ...", undefined, undefined, null, failure),
      );

      expect(mapped).toBeInstanceOf(DruidConnectionError);
    },
  );

  test("a failure the runtime named no kind for is a database error in its own words", () => {
    const mapped = mapDruidError(new DruidTransportError("Druid has no parameter type for a value of type Map"));

    expect((mapped as DruidError).kind).toBe("database");
    expect((mapped as Error).message).toBe("Druid has no parameter type for a value of type Map");
  });

  test("anything that is not the seam's failure passes as itself", () => {
    const refusal = new Error("the egress service refused the address");

    expect(mapDruidError(refusal)).toBe(refusal);
  });
});

describe("the error as the record throws it", () => {
  test("a package error leaves as the provider error of its kind and words, carrying itself as its cause", () => {
    const error = new DruidAuthenticationError("Authentication failed");

    const thrown = toThrown(error) as Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

    expect(thrown[PROVIDER_ERROR_KEY]?.kind).toBe("authentication");
    expect(thrown.message).toBe("Authentication failed");
    expect(thrown.cause).toBe(error);
    expect(Object.keys(thrown)).not.toContain("cause");
  });

  test("anything else leaves as itself", () => {
    const defect = new TypeError("a defect of ours");

    expect(toThrown(defect)).toBe(defect);
  });

  test("a profile refusal is thrown with its deny code, and carries the package's error as its cause", () => {
    const error = new DruidProfileError("refused", "PROFILE_SERVER_UNENFORCED");
    const thrown = toThrown(error) as Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_SERVER_UNENFORCED",
    });
    expect(thrown.message).toBe("refused");
    expect(thrown.cause).toBe(error);
    expect(Object.getOwnPropertyDescriptor(thrown, "cause")?.enumerable).toBe(false);
  });
});
