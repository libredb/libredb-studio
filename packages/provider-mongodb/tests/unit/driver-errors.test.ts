/**
 * The MongoDB driver's error row (src/driver-errors.ts), the legacy row Studio's shared error mapping asked
 * (src/lib/db/providers/document/mongodb/driver-errors.ts at 99045ca7a, ported verbatim): a server error carries a
 * numeric `code` beside its `codeName`, and two of those codes are access refusals. Studio held the row through its
 * golden classification of a corpus (tests/unit/db/driver-errors.test.ts); these cases restate MongoDB's part of it.
 */
import { describe, expect, test } from "bun:test";
import { MONGODB_DRIVER_ERRORS } from "../../src/driver-errors";

/** A driver error carrying `fields`, as the driver throws one. */
function driverError(fields: { readonly code?: unknown; readonly codeName?: unknown }): Error & typeof fields {
  return Object.assign(new Error("driver error"), fields);
}

describe("the MongoDB driver's error row", () => {
  test("names the driver and reads 13 as a privilege refusal and 18 as a credential refusal", () => {
    expect(MONGODB_DRIVER_ERRORS.driver).toBe("mongodb");
    expect(MONGODB_DRIVER_ERRORS.accessRefusal(driverError({ code: 13, codeName: "Unauthorized" }))).toBe("privilege");
    expect(MONGODB_DRIVER_ERRORS.accessRefusal(driverError({ code: 18, codeName: "AuthenticationFailed" }))).toBe(
      "credential",
    );
    expect(
      MONGODB_DRIVER_ERRORS.accessRefusal(driverError({ code: 26, codeName: "NamespaceNotFound" })),
    ).toBeUndefined();
    expect(Object.isFrozen(MONGODB_DRIVER_ERRORS)).toBe(true);
  });

  test("a code counts only beside its codeName, so a network error's numeric code is no server code", () => {
    expect(MONGODB_DRIVER_ERRORS.carriesCode(driverError({ code: 11000, codeName: "DuplicateKey" }))).toBe(true);
    expect(MONGODB_DRIVER_ERRORS.carriesCode(driverError({ code: 13 }))).toBe(false);
    expect(MONGODB_DRIVER_ERRORS.accessRefusal(driverError({ code: 13 }))).toBeUndefined();
    expect(MONGODB_DRIVER_ERRORS.carriesCode(driverError({ code: "13", codeName: "Unauthorized" }))).toBe(false);
  });
});
