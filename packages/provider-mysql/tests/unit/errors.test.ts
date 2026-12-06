/**
 * The package's reading of a `mysql2` driver error, held to the classes Studio's mapping gave the same errors before
 * the move (the MySQL and MariaDB cases of tests/unit/db/errors.test.ts at a3e79b594), each class now the contract kind
 * Studio answers it as, and the raised record `toThrown` builds. Each shape is the one the installed driver raises:
 * `mysql2` puts the server's error number in `errno` beside `sqlState`, measured against MySQL 26.7.0 and TiDB v8.5.8
 * (2026-10-04); the codes and texts are the MySQL 8.4 and MariaDB error references.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  ExecutionProfileError,
  mapDriverError,
  MysqlError,
  QueryError,
  TimeBudgetRefusal,
  toThrown,
} from "../../src/errors";

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);
const mysql = (message: string, errno: number, code: string, sqlState: string) =>
  shaped(message, { code, errno, sqlState, sqlMessage: message });

/** The kind and message a driver error maps to. */
const mapped = (error: unknown) => {
  const result = mapDriverError(error);
  return { kind: result.kind, message: result.message };
};

describe("mapDriverError: the words of an error with no code", () => {
  test('"connection refused" is the connection kind, named as Studio named it', () => {
    expect(mapped(new Error("connection refused to host"))).toEqual({
      kind: "connection",
      message: "Failed to connect to mysql database: connection refused to host",
    });
  });

  test('"access denied" is the authentication kind, prefixed as Studio prefixed it', () => {
    expect(mapped(new Error("Access denied for user"))).toEqual({
      kind: "authentication",
      message: "Authentication failed: Access denied for user",
    });
  });

  test('"kill query" and "Query execution was interrupted" are the cancelled kind', () => {
    expect(mapped(new Error("kill query 12345"))).toEqual({ kind: "cancelled", message: "Query was cancelled" });
    expect(mapped(new Error("Query execution was interrupted"))).toEqual({
      kind: "cancelled",
      message: "Query was cancelled",
    });
  });

  test('"timeout" is the timeout kind, and the pool words the pool-exhausted kind', () => {
    expect(mapped(new Error("query timeout exceeded"))).toEqual({
      kind: "timeout",
      message: "Query timeout: query timeout exceeded",
    });
    expect(mapped(new Error("Pool is closed.")).kind).toBe("pool-exhausted");
  });
});

/** A statement's own fault is read from the driver's code fields, never its words (#1427). */
describe("mapDriverError: a statement's own fault, by driver code (#1427)", () => {
  const statementFaults: [string, Error][] = [
    [
      "MySQL syntax error (1064, 42000)",
      shaped("You have an error in your SQL syntax; check the manual near 'SELEC 1' at line 1", {
        code: "ER_PARSE_ERROR",
        errno: 1064,
        sqlState: "42000",
      }),
    ],
    [
      "MySQL unknown table (1146, 42S02)",
      shaped("Table 'app.nope' doesn't exist", { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlState: "42S02" }),
    ],
    [
      "MySQL duplicate key (1062, 23000)",
      shaped("Duplicate entry '1' for key 't1.PRIMARY'", { code: "ER_DUP_ENTRY", errno: 1062, sqlState: "23000" }),
    ],
  ];

  for (const [name, error] of statementFaults) {
    test(`${name} is the query kind carrying the engine's own message and its SQLSTATE`, () => {
      const result = mapDriverError(error);
      expect(result.kind).toBe("query");
      expect(result.message).toBe(error.message);
      expect(result.sqlState).toBe((error as { sqlState?: string }).sqlState);
    });
  }

  test("a statement error naming a table called pool_items is not a pool failure (B4)", () => {
    expect(mapped(shaped("Table 'app.pool_items' doesn't exist", { errno: 1146, sqlState: "42S02" })).kind).toBe(
      "query",
    );
  });

  test("a statement error naming a table called timeouts is not a timeout", () => {
    expect(mapped(shaped("Table 'app.timeouts' doesn't exist", { errno: 1146, sqlState: "42S02" })).kind).toBe("query");
  });

  const notStatementFaults: [string, Error][] = [
    [
      "TiDB unsupported statement (8200, HY000)",
      shaped("OPTIMIZE TABLE is not supported", { errno: 8200, sqlState: "HY000" }),
    ],
    ["a system error code", shaped("write EPIPE", { code: "EPIPE" })],
    [
      "MySQL max_user_connections (1203, 42000)",
      shaped("User u already has more than 'max_user_connections' active connections", {
        errno: 1203,
        sqlState: "42000",
      }),
    ],
    [
      "MySQL account resource limit (1226, 42000)",
      shaped("User 'u' has exceeded the 'max_questions' resource (current value: 10)", {
        errno: 1226,
        sqlState: "42000",
      }),
    ],
  ];

  for (const [name, error] of notStatementFaults) {
    test(`${name} keeps the database kind`, () => {
      expect(mapped(error)).toEqual({ kind: "database", message: error.message });
    });
  }
});

/**
 * A refused privilege is not a refused credential, and the driver's error number tells them apart: answering a missing
 * grant as an authentication failure sent a user whose password is right to re-enter it.
 */
describe("mapDriverError: a refused privilege is not a refused credential", () => {
  const privilegeRefusals: [string, Error][] = [
    [
      "MySQL database access (1044)",
      mysql("Access denied for user 'reader'@'%' to database 'shop'", 1044, "ER_DBACCESS_DENIED_ERROR", "42000"),
    ],
    [
      "MySQL table privilege (1142)",
      mysql(
        "INSERT command denied to user 'reader'@'%' for table 'orders'",
        1142,
        "ER_TABLEACCESS_DENIED_ERROR",
        "42000",
      ),
    ],
    [
      "MariaDB table privilege (1142), which qualifies the table",
      mysql(
        "INSERT command denied to user 'reader'@'%' for table `shop`.`orders`",
        1142,
        "ER_TABLEACCESS_DENIED_ERROR",
        "42000",
      ),
    ],
    [
      "MySQL column privilege (1143)",
      mysql(
        "SELECT command denied to user 'reader'@'%' for column 'secret' in table 'orders'",
        1143,
        "ER_COLUMNACCESS_DENIED_ERROR",
        "42000",
      ),
    ],
    [
      "MySQL global privilege (1227)",
      mysql(
        "Access denied; you need (at least one of) the SUPER privilege(s) for this operation",
        1227,
        "ER_SPECIFIC_ACCESS_DENIED_ERROR",
        "42000",
      ),
    ],
    [
      "MySQL routine privilege (1370)",
      mysql(
        "EXECUTE command denied to user 'reader'@'%' for routine 'shop.refund'",
        1370,
        "ER_PROCACCESS_DENIED_ERROR",
        "42000",
      ),
    ],
  ];

  for (const [name, error] of privilegeRefusals) {
    test(`${name} is the permission kind that says permission was denied, in the engine's own words`, () => {
      expect(mapped(error)).toEqual({ kind: "permission", message: `Permission denied: ${error.message}` });
    });
  }

  const credentialRefusals: [string, Error][] = [
    [
      "MySQL wrong password (1045)",
      mysql("Access denied for user 'app'@'10.0.0.7' (using password: YES)", 1045, "ER_ACCESS_DENIED_ERROR", "28000"),
    ],
    [
      "MySQL no password given (1698)",
      mysql("Access denied for user 'app'@'localhost'", 1698, "ER_ACCESS_DENIED_NO_PASSWORD_ERROR", "28000"),
    ],
    [
      "MySQL expired password (1820)",
      mysql("You must reset your password using ALTER USER statement", 1820, "ER_MUST_CHANGE_PASSWORD", "HY000"),
    ],
    [
      "MySQL expired password at login (1862)",
      mysql(
        "Your password has expired. To log in you must change it using a client that supports expired passwords.",
        1862,
        "ER_MUST_CHANGE_PASSWORD_LOGIN",
        "HY000",
      ),
    ],
    [
      "MySQL locked account (3118)",
      mysql("Access denied for user 'app'@'%'. Account is locked.", 3118, "ER_ACCOUNT_HAS_BEEN_LOCKED", "HY000"),
    ],
    [
      "MySQL account blocked after failed logins (3955)",
      mysql(
        "Access denied for user 'app'@'%'. Account is blocked for 1 day(s) (1 day(s) remaining) due to 3 consecutive failed logins.",
        3955,
        "ER_USER_ACCESS_DENIED_FOR_USER_ACCOUNT_BLOCKED_BY_PASSWORD_LOCK",
        "HY000",
      ),
    ],
  ];

  for (const [name, error] of credentialRefusals) {
    test(`${name} stays the authentication kind`, () => {
      expect(mapped(error)).toEqual({ kind: "authentication", message: `Authentication failed: ${error.message}` });
    });
  }

  test("MySQL unknown column (1054) naming a password is read by its code, not by its words", () => {
    const error = mysql("Unknown column 'password' in 'field list'", 1054, "ER_BAD_FIELD_ERROR", "42S22");
    expect(mapped(error)).toEqual({ kind: "query", message: error.message });
  });

  test("an errno with no sqlState, as bun:sqlite and a system error raise one, is never an access refusal", () => {
    expect(mapped(shaped("disk I/O error", { errno: 1045 })).kind).toBe("database");
    expect(mapped(shaped("write EPIPE", { errno: 1044 })).kind).toBe("database");
  });
});

describe("mapDriverError: values that are no driver error", () => {
  test("a package error passes as itself, and a value that is no Error is the database kind of its text", () => {
    const budget = new TimeBudgetRefusal("Read-only execution exceeded its time budget: cancelled after 500 ms");
    expect(mapDriverError(budget)).toBe(budget);
    expect(mapped("plain text")).toEqual({ kind: "database", message: "plain text" });
  });
});

describe("toThrown", () => {
  test("raises a package error as providerError of its kind and words, with its SQLSTATE and its cause", () => {
    const error = new QueryError("You have an error in your SQL syntax");
    error.sqlState = "42000";
    const thrown = toThrown(error) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(error);
    expect(thrown.message).toBe("You have an error in your SQL syntax");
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
    expect(new MysqlError("x", "database").name).toBe("MysqlError");
  });
});
