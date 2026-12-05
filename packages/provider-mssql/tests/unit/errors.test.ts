/**
 * The package's reading of an `mssql` driver error, held to the classes Studio's mapping gave the same errors before
 * the move (the SQL Server cases of tests/unit/db/errors.test.ts and tests/unit/db/driver-errors.test.ts at
 * 99045ca7a), each class now the contract kind Studio answers it as, and the raised record `toThrown` builds.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { MSSQL_DRIVER_ERRORS } from "../../src/driver-errors";
import {
  ExecutionProfileError,
  mapDriverError,
  MssqlError,
  QueryError,
  TimeBudgetRefusal,
  toThrown,
} from "../../src/errors";
import legacy from "../fixtures/legacy-error-classification.json" with { type: "json" };

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);
const mssql = (message: string, number: number, severity: number) =>
  shaped(message, { code: "EREQUEST", number, class: severity });

/** The kind and message a driver error maps to. */
const mapped = (error: unknown) => {
  const result = mapDriverError(error);
  return { kind: result.kind, message: result.message };
};

describe("mapDriverError", () => {
  /**
   * `legacy-error-classification.json` is what Studio's shared mapping answered at 99045ca7a,
   * `mapDatabaseError(error, "mssql", "SELECT 1")`, over the messages of its driver error corpus
   * (tests/fixtures/driver-errors/corpus.ts) crossed with the code fields the tedious driver puts on its errors, each
   * class written as the kind Studio answers it as. The corpus messages only another driver raises (node-oracledb's,
   * Oracle's, PostgreSQL's and MySQL's) are left out of it, since in the shared mapping their own driver's row answers
   * them and the package classifies the mssql driver's errors alone.
   */
  test("answers every legacy corpus input with the kind, words and SQLSTATE Studio's mapping gave it", () => {
    expect(legacy.entries.length).toBe(legacy.messages.length * legacy.fields.length);
    for (const entry of legacy.entries) {
      const result = mapDriverError(Object.assign(new Error(entry.message), entry.fields));
      const answered: { kind: string; answer: string; sqlState: string | null } = {
        kind: result.kind,
        answer: result.message,
        sqlState: result.sqlState ?? null,
      };
      expect({ ...entry, ...answered }).toEqual(entry);
    }
  });

  test('"login failed" is the authentication kind, prefixed as Studio prefixed it', () => {
    expect(mapped(new Error('Login failed for user "sa"'))).toEqual({
      kind: "authentication",
      message: 'Authentication failed: Login failed for user "sa"',
    });
    // tedious raises a refused login as ELOGIN without the server's error number (18456), so its words decide.
    expect(mapped(shaped("Login failed for user 'app'.", { code: "ELOGIN" })).kind).toBe("authentication");
  });

  test('"cannot open database" is the connection kind, even where its sentence ends in "The login failed."', () => {
    expect(mapped(new Error('Cannot open database "testdb" requested by the login'))).toEqual({
      kind: "connection",
      message: 'Database not found: Cannot open database "testdb" requested by the login',
    });
    expect(mapped(new Error('Cannot open database "nope_db" requested by the login. The login failed.')).kind).toBe(
      "connection",
    );
  });

  test("an unreachable server is the connection kind, named as Studio named it", () => {
    expect(mapped(new Error("connect ECONNREFUSED 127.0.0.1:1433"))).toEqual({
      kind: "connection",
      message: "Failed to connect to mssql database: connect ECONNREFUSED 127.0.0.1:1433",
    });
  });

  test.each([
    ["object permission (229)", mssql("The INSERT permission was denied on the object 'orders'.", 229, 14)],
    ["column permission (230)", mssql("The SELECT permission was denied on the column 'secret'.", 230, 14)],
    ["database permission (262)", mssql("CREATE TABLE permission denied in database 'shop'.", 262, 16)],
    ["action permission (297)", mssql("The user does not have permission to perform this action.", 297, 16)],
    ["server permission (300)", mssql("VIEW SERVER PERFORMANCE STATE permission was denied.", 300, 14)],
    ["database access (916)", mssql('The server principal "reader" is not able to access the database "hr".', 916, 14)],
  ])("a refused privilege, %s, is the permission kind", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "permission", message: `Permission denied: ${error.message}` });
  });

  test.each([
    ["unknown procedure (2812)", mssql("Could not find stored procedure 'SELEC'.", 2812, 16)],
    ["unique key (2627)", mssql("Violation of PRIMARY KEY constraint 'PK_t'.", 2627, 14)],
    ["an unknown column named password (207)", mssql("Invalid column name 'password'.", 207, 16)],
  ])("a statement's own fault by its number, %s, is the query kind with the engine's words", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "query", message: error.message });
  });

  test("a deadlock victim (1205) is not the statement's fault and stays the database kind", () => {
    expect(mapped(shaped("Transaction was deadlocked", { number: 1205, class: 13 }))).toEqual({
      kind: "database",
      message: "Transaction was deadlocked",
    });
  });

  test("an ECANCEL RequestError is the cancelled kind; the bare word and POSIX ECANCELED are not", () => {
    const cancel = Object.assign(shaped("Canceled.", { code: "ECANCEL" }), { name: "RequestError" });
    expect(mapped(cancel)).toEqual({ kind: "cancelled", message: "Query was cancelled" });
    expect(mapped(new Error("Canceled.")).kind).toBe("database");
    expect(mapped(shaped("operation canceled", { code: "ECANCELED" })).kind).not.toBe("cancelled");
  });

  test("the timeout and pool words keep their kinds, and an SQLSTATE rides on the mapped error", () => {
    expect(mapped(new Error("Timeout: Request failed to complete in 15000ms"))).toEqual({
      kind: "timeout",
      message: "Query timeout: Timeout: Request failed to complete in 15000ms",
    });
    expect(mapped(new Error("pool is draining and cannot accept work")).kind).toBe("pool-exhausted");
    const withState = mapDriverError(shaped("division by zero", { sqlState: "22012" }));
    expect(withState.kind).toBe("query");
    expect(withState.sqlState).toBe("22012");
  });

  test("a package error passes as itself, and a value that is no Error is the database kind of its text", () => {
    const budget = new TimeBudgetRefusal("Read-only execution exceeded its time budget: cancelled after 500 ms");
    expect(mapDriverError(budget)).toBe(budget);
    expect(mapped("plain text")).toEqual({ kind: "database", message: "plain text" });
  });

  test("the driver row names no other driver's words or codes", () => {
    expect(MSSQL_DRIVER_ERRORS.driver).toBe("mssql");
    expect(MSSQL_DRIVER_ERRORS.credentialWords).toEqual(["login failed"]);
    expect(MSSQL_DRIVER_ERRORS.statementFault({ number: 1205 } as never)).toBeUndefined();
  });
});

describe("toThrown", () => {
  test("raises a package error as providerError of its kind and words, with its SQLSTATE and its cause", () => {
    const error = new QueryError("Incorrect syntax near 'FORM'.");
    error.sqlState = "42000";
    const thrown = toThrown(error) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(error);
    expect(thrown.message).toBe("Incorrect syntax near 'FORM'.");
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
    expect(new MssqlError("x", "database").name).toBe("MssqlError");
  });
});
