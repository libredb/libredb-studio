/**
 * The package's reading of an `oracledb` driver error, held to the classes Studio's mapping gave the same errors before
 * the move (the Oracle cases of tests/unit/db/errors.test.ts at 06446c4c0), each class now the contract kind Studio
 * answers it as, and the raised record `toThrown` builds.
 *
 * A Thin-mode refusal names Thick mode as its remedy, as the legacy row did, since the package loads Thick mode from
 * its declared native files when ORACLE_CLIENT_LIB_DIR names a directory (./thick-mode.ts). The legacy sentences
 * pointed at a section of the Oracle provider document as well; the package's sentences do not, since that document
 * is not in the repository while the provider isolation runs.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  describeOracleClientLoadFailure,
  describeOracleThinModeRefusal,
  ORACLE_DRIVER_ERRORS,
} from "../../src/driver-errors";
import {
  ExecutionProfileError,
  mapDriverError,
  OracleError,
  QueryError,
  TimeBudgetRefusal,
  toThrown,
} from "../../src/errors";

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);
const oracle = (message: string, errorNum: number) =>
  shaped(message, { errorNum, code: `ORA-${String(errorNum).padStart(5, "0")}` });

/** The kind and message a driver error maps to. */
const mapped = (error: unknown) => {
  const result = mapDriverError(error);
  return { kind: result.kind, message: result.message };
};

describe("mapDriverError", () => {
  test("Oracle ORA-01017 maps to the authentication kind", () => {
    expect(mapped(new Error("ORA-01017: invalid username/password; logon denied"))).toEqual({
      kind: "authentication",
      message: "Authentication failed: ORA-01017: invalid username/password; logon denied",
    });
  });

  test("Oracle ORA-12541 and ORA-12154 map to the connection kind", () => {
    expect(mapped(new Error("ORA-12541: TNS:no listener"))).toEqual({
      kind: "connection",
      message: "Failed to connect to Oracle: ORA-12541: TNS:no listener",
    });
    expect(mapped(new Error("ORA-12154: TNS:could not resolve the connect identifier")).kind).toBe("connection");
  });

  test("Oracle ORA-00942 maps to the query kind", () => {
    expect(mapped(new Error("ORA-00942: table or view does not exist"))).toEqual({
      kind: "query",
      message: "Table or view does not exist: ORA-00942: table or view does not exist",
    });
  });

  test("an unreachable server is the connection kind, named as Studio named it", () => {
    expect(mapped(new Error("connect ECONNREFUSED 127.0.0.1:1521"))).toEqual({
      kind: "connection",
      message: "Failed to connect to oracle database: connect ECONNREFUSED 127.0.0.1:1521",
    });
  });

  test.each([
    [
      "NJS-138 (pre-12.1 server)",
      "NJS-138: connections to this database server version are not supported by node-oracledb in Thin mode",
      "12.1",
    ],
    [
      "NJS-116 (10G-only password verifier)",
      "NJS-116: password verifier type 0x939 is not supported by node-oracledb in Thin mode",
      "12C",
    ],
    [
      "NJS-533 (native network encryption)",
      "NJS-533: Advanced Networking Option service negotiation failed. Native Network Encryption " +
        "and DataIntegrity are only supported in node-oracledb thick mode",
      "Native Network Encryption",
    ],
    [
      "NJS-089 (unimplemented Thin-mode feature)",
      "NJS-089: Kerberos authentication is not supported by node-oracledb in Thin mode",
      "client-side feature",
    ],
    ["NJS-529 (sso-only wallet)", "NJS-529: Invalid wallet content format. Supported format is PEM", "PEM"],
    [
      'a bare "not supported by node-oracledb in Thin mode" with no NJS code',
      "LDAP naming is not supported by node-oracledb in Thin mode",
      "Thin mode does not implement",
    ],
  ])(
    "Oracle %s maps to the non-retryable config kind, and a Thin-mode refusal names Thick mode as its remedy",
    (_t, text, cause) => {
      const result = mapped(new Error(text));
      // NJS-116's own text holds "password", so the credential words would answer it if the Thin-mode reading did not
      // run first.
      expect(result.kind).toBe("config");
      expect(result.message).toContain(cause);
      expect(result.message).toContain(text);
      expect(result.message).toContain(
        "Thick mode is the remedy: set ORACLE_CLIENT_LIB_DIR to an installed Oracle Instant Client directory (on Linux the directory must also be on the loader path).",
      );
      expect(result.message).not.toContain("Thin mode only");
    },
  );

  test.each([
    ["Oracle invalid SQL statement (ORA-00900)", shaped("ORA-00900: invalid SQL statement", { errorNum: 900 })],
    ["Oracle unique constraint (ORA-00001)", shaped("ORA-00001: unique constraint violated", { errorNum: 1 })],
    [
      "Oracle check constraint (ORA-02290)",
      shaped("ORA-02290: check constraint violated", { errorNum: 2290, code: "ORA-02290" }),
    ],
    [
      "Oracle invalid identifier naming a password (ORA-00904)",
      oracle('ORA-00904: "PASSWORD": invalid identifier', 904),
    ],
  ])("%s is the query kind carrying the engine's own message", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "query", message: error.message });
  });

  test("Oracle user cancel (ORA-01013) keeps the database kind, never the statement's fault", () => {
    expect(mapped(shaped("ORA-01013: user requested cancel of current operation", { errorNum: 1013 }))).toEqual({
      kind: "database",
      message: "ORA-01013: user requested cancel of current operation",
    });
  });

  test.each([
    ["Oracle insufficient privileges (ORA-01031)", oracle("ORA-01031: insufficient privileges", 1031)],
    [
      "Oracle CREATE SESSION missing (ORA-01045)",
      oracle("ORA-01045: Login denied. User READER does not have CREATE SESSION privilege.", 1045),
    ],
  ])("a refused privilege, %s, is the permission kind", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "permission", message: `Permission denied: ${error.message}` });
  });

  test.each([
    [
      "Oracle invalid credential (ORA-01017)",
      oracle("ORA-01017: invalid credential or not authorized; logon denied", 1017),
    ],
    ["Oracle null password (ORA-01005)", oracle("ORA-01005: Login denied due to invalid password.", 1005)],
    ["Oracle locked account (ORA-28000)", oracle("ORA-28000: The account is locked; login denied.", 28000)],
    [
      "Oracle expired account (ORA-28001)",
      oracle("ORA-28001: The account has expired. The password must be changed.", 28001),
    ],
  ])("a refused credential, %s, stays the authentication kind", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "authentication", message: `Authentication failed: ${error.message}` });
  });

  test("the timeout and pool words keep their kinds, and an SQLSTATE rides on the mapped error", () => {
    expect(mapped(new Error("NJS-040: connection request timeout"))).toEqual({
      kind: "timeout",
      message: "Query timeout: NJS-040: connection request timeout",
    });
    expect(mapped(new Error("NJS-064: connection pool is closing")).kind).toBe("pool-exhausted");
    const withState = mapDriverError(shaped("division by zero", { sqlState: "22012" }));
    expect(withState.kind).toBe("query");
    expect(withState.sqlState).toBe("22012");
  });

  test("a package error passes as itself, and a value that is no Error is the database kind of its text", () => {
    const budget = new TimeBudgetRefusal("Read-only execution exceeded the time budget: no answer within 500ms");
    expect(mapDriverError(budget)).toBe(budget);
    expect(mapped("plain text")).toEqual({ kind: "database", message: "plain text" });
  });

  test("the driver row reads node-oracledb's errorNum and names no other driver's words", () => {
    expect(ORACLE_DRIVER_ERRORS.driver).toBe("oracledb");
    expect(ORACLE_DRIVER_ERRORS.credentialWords).toEqual(["ora-01017"]);
    expect(ORACLE_DRIVER_ERRORS.carriesCode({ errorNum: 1 } as never)).toBe(true);
    expect(ORACLE_DRIVER_ERRORS.carriesCode({ number: 1 } as never)).toBe(false);
  });
});

describe("describeOracleThinModeRefusal", () => {
  test("returns null for an error that has nothing to do with Thin mode", () => {
    expect(describeOracleThinModeRefusal("ora-00942: table or view does not exist")).toBeNull();
  });

  test("names the pre-12.1 server for NJS-138", () => {
    expect(describeOracleThinModeRefusal("njs-138: ...")).toContain("12.1");
  });

  test("names the verifier for NJS-116, and the DBA's way out without Thick mode", () => {
    const reason = describeOracleThinModeRefusal("njs-116: password verifier type 0x939");
    expect(reason).toContain("verifier");
    expect(reason).toContain("can fix this without Thick mode by resetting the account's password");
  });

  test("names native network encryption for NJS-533", () => {
    expect(describeOracleThinModeRefusal("njs-533: ...")).toContain("Native Network Encryption");
  });

  test("names both ways out of an sso-only wallet for NJS-529", () => {
    const reason = describeOracleThinModeRefusal("njs-529: invalid wallet content format");
    // Thin mode reads PEM only, so converting the wallet is a real alternative to installing an Instant Client.
    expect(reason).toContain("PEM");
    expect(reason).toContain("ewallet.pem");
    expect(reason).toContain("otherwise use Thick mode, which reads the sso wallet as it stands");
  });
});

describe("describeOracleClientLoadFailure", () => {
  test("NJS-045 is reported as a packaging defect of the build, naming platform and arch", () => {
    const message = describeOracleClientLoadFailure(
      "/opt/oracle/instantclient_19_28",
      "Error: NJS-045: cannot load a node-oracledb Thick mode binary for Node.js",
    );

    expect(message).toContain("NJS-045");
    expect(message).toContain(`${process.platform}-${process.arch}`);
    // The operator must not go hunting for a path problem that is not one.
    expect(message).toContain("packaging");
  });

  test("DPI-1047 points at the loader path and libaio", () => {
    const message = describeOracleClientLoadFailure(
      "/opt/oracle/instantclient_19_28",
      'Error: DPI-1047: Cannot locate a 64-bit Oracle Client library: "libnnz19.so: cannot open shared object file"',
    );

    expect(message).toContain("/opt/oracle/instantclient_19_28");
    expect(message).toContain("ldconfig");
    expect(message).toContain("LD_LIBRARY_PATH");
    expect(message).toContain("libaio.so.1");
  });

  test("any other failure keeps a generic message that still names the variable", () => {
    const message = describeOracleClientLoadFailure("/tmp/ic", "Error: something else entirely");

    expect(message).toContain("ORACLE_CLIENT_LIB_DIR");
    expect(message).toContain("/tmp/ic");
    expect(message).toContain("something else entirely");
    expect(message).not.toContain("NJS-045");
  });
});

describe("toThrown", () => {
  test("raises a package error as providerError of its kind and words, with its SQLSTATE and its cause", () => {
    const error = new QueryError("ORA-00933: SQL command not properly ended");
    error.sqlState = "42000";
    const thrown = toThrown(error) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(error);
    expect(thrown.message).toBe("ORA-00933: SQL command not properly ended");
    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "query", sqlState: "42000" });
    expect(thrown.cause).toBe(error);
  });

  test("a profile refusal carries its deny code, and anything else is thrown as itself", () => {
    const refusal = new ExecutionProfileError("too broad", "PROFILE_PRIVILEGES_TOO_BROAD");
    expect((toThrown(refusal) as Record<symbol, unknown>)[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD",
    });
    const defect = new TypeError("a defect of ours");
    expect(toThrown(defect)).toBe(defect);
    expect(new OracleError("x", "database").name).toBe("OracleError");
  });
});
