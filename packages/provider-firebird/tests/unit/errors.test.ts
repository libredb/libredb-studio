/**
 * The classifier of driver errors (src/errors.ts): a driver error is read by its `gdscode` alone, one row per code the
 * package classifies, its words kept and its code the engine code; a code no row names is `query`; an error with no
 * `gdscode` is read by its socket code; and the record's edge throws each as the SDK's provider error, a refusal of
 * the egress service as the very object.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { GDSCode } from "node-firebird";
import {
  ConfigError,
  FirebirdError,
  GDS_CODES,
  isEgressRefusal,
  mapDriverError,
  QueryError,
  recordEgressRefusal,
  toThrown,
} from "../../src/errors";

/** An error as the driver raises one for a status vector whose main code is `gdscode`. */
function driverError(message: string, gdscode: number): Error {
  return Object.assign(new Error(message), { gdscode, gdsparams: [] });
}

describe("the classifier", () => {
  test("each code the package names is the driver's own, but the wire encryption refusal the driver's table lacks", () => {
    for (const [name, code] of Object.entries(GDS_CODES)) {
      if (name === "WIRECRYPT_INCOMPATIBLE") {
        expect((GDSCode as Record<string, number | undefined>)[name]).toBeUndefined();
        expect(code).toBe(335545064);
      } else {
        expect((GDSCode as Record<string, number>)[name]).toBe(code);
      }
    }
  });

  test.each([
    ["LOGIN", "authentication"],
    ["NO_PRIV", "permission"],
    ["NETWORK_ERROR", "connection"],
    ["IO_ERROR", "connection"],
    ["SHUTDOWN", "connection"],
    ["ATT_SHUTDOWN", "connection"],
    ["CONN_LOST", "connection"],
    ["NET_READ_ERR", "connection"],
    ["NET_WRITE_ERR", "connection"],
    ["UNAVAILABLE", "connection"],
    ["WIRECRYPT_INCOMPATIBLE", "connection"],
    ["CANCELLED", "cancelled"],
  ] as const)("%s is %s, its words kept and its code the engine code", (name, kind) => {
    const code = GDS_CODES[name];
    const mapped = mapDriverError(driverError(`the server's words for ${name}`, code));
    expect(mapped).toBeInstanceOf(FirebirdError);
    expect([mapped.kind, mapped.message, mapped.engineCode]).toEqual([
      kind,
      `the server's words for ${name}`,
      String(code),
    ]);
  });

  test("a code no row names is query, with its code", () => {
    // isc_unique_key_violation, a statement's own failure.
    const mapped = mapDriverError(driverError("violation of PRIMARY or UNIQUE KEY constraint", 335544665));
    expect([mapped.kind, mapped.engineCode]).toEqual(["query", "335544665"]);
  });

  test("an error with no gdscode is read by its socket code, and any other is database", () => {
    for (const code of [
      "ECONNREFUSED",
      "ECONNRESET",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "ETIMEDOUT",
      "ENOTFOUND",
      "EAI_AGAIN",
      "EPIPE",
    ]) {
      const mapped = mapDriverError(Object.assign(new Error(`connect ${code}`), { code }));
      expect([mapped.kind, mapped.engineCode]).toEqual(["connection", code]);
    }
    const other = mapDriverError(Object.assign(new Error("something else"), { code: "EOTHER" }));
    expect([other.kind, other.engineCode, other.message]).toEqual(["database", undefined, "something else"]);
    expect(mapDriverError("a thrown text")).toMatchObject({ kind: "database", message: "a thrown text" });
    // A code that is not a positive safe integer is no code.
    expect(mapDriverError(driverError("bad code", -1)).kind).toBe("database");
  });

  test("a failure of the package is answered as itself", () => {
    const failure = new QueryError("refused", "335544665");
    expect(mapDriverError(failure)).toBe(failure);
  });
});

describe("the record's edge", () => {
  test("a FirebirdError is thrown as the SDK's provider error of its kind and code, the failure its cause", () => {
    const failure = mapDriverError(driverError("Your user name and password are not defined.", GDS_CODES.LOGIN));
    const thrown = toThrown(failure) as Error & { [PROVIDER_ERROR_KEY]?: unknown };
    expect(thrown.message).toBe("Your user name and password are not defined.");
    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "authentication", engineCode: String(GDS_CODES.LOGIN) });
    expect(thrown.cause).toBe(failure);
    expect(Object.keys(thrown)).not.toContain("cause");
    const config = toThrown(new ConfigError("A Firebird connection needs a host.")) as Error & {
      [PROVIDER_ERROR_KEY]?: unknown;
    };
    expect(config[PROVIDER_ERROR_KEY]).toEqual({ kind: "config" });
  });

  test("a refusal of the egress service, and any value that is no failure of the package, pass on as themselves", () => {
    const refusal = new Error("the host is not allowed");
    expect(isEgressRefusal(refusal)).toBe(false);
    recordEgressRefusal(refusal);
    expect(isEgressRefusal(refusal)).toBe(true);
    expect(toThrown(refusal)).toBe(refusal);
    const defect = new TypeError("a defect of ours");
    expect(toThrown(defect)).toBe(defect);
  });
});
