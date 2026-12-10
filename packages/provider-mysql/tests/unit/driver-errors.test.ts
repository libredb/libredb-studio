/**
 * The `mysql2` driver's error row, as Studio declared it beside the legacy provider
 * (src/lib/db/providers/sql/mysql-driver-errors.ts at a3e79b594) and as the package's classifier reads it: what each
 * member answers over the fields mysql2 puts on a server error, and what it leaves to the shared steps.
 */
import { describe, expect, test } from "bun:test";
import type { DriverErrorFields } from "@libredb/provider-sdk/errors";
import { MYSQL_ACCOUNT_LIMIT_ERRNOS, MYSQL_DRIVER_ERRORS } from "../../src/driver-errors";

/** A driver error carrying `value` as its own fields, as mysql2 raises one. */
const fields = (value: Record<string, unknown>): DriverErrorFields => Object.assign(new Error("driver error"), value);

describe("MYSQL_DRIVER_ERRORS", () => {
  test("names the mysql2 driver", () => {
    expect(MYSQL_DRIVER_ERRORS.driver).toBe("mysql2");
    expect(Object.isFrozen(MYSQL_DRIVER_ERRORS)).toBe(true);
  });

  test("an account limit (1203, 1226) is not the statement's fault, read from errno alone", () => {
    expect([...MYSQL_ACCOUNT_LIMIT_ERRNOS].sort()).toEqual([1203, 1226]);
    expect(MYSQL_DRIVER_ERRORS.notStatementFault(fields({ errno: 1203, sqlState: "42000" }))).toBe(true);
    expect(MYSQL_DRIVER_ERRORS.notStatementFault(fields({ errno: 1226 }))).toBe(true);
    expect(MYSQL_DRIVER_ERRORS.notStatementFault(fields({ errno: 1064, sqlState: "42000" }))).toBe(false);
    expect(MYSQL_DRIVER_ERRORS.notStatementFault(fields({ errno: "1203" }))).toBe(false);
  });

  test.each([
    [1044, "privilege"],
    [1142, "privilege"],
    [1143, "privilege"],
    [1227, "privilege"],
    [1370, "privilege"],
    [1045, "credential"],
    [1698, "credential"],
    [1820, "credential"],
    [1862, "credential"],
    [3118, "credential"],
    [3955, "credential"],
  ] as const)("errno %p beside a sqlState is a refused %s", (errno, refusal) => {
    expect(MYSQL_DRIVER_ERRORS.accessRefusal(fields({ errno, sqlState: "42000" }))).toBe(refusal);
  });

  test("an errno with no sqlState, as bun:sqlite and a system error carry one, is never read as a refusal or a code", () => {
    expect(MYSQL_DRIVER_ERRORS.accessRefusal(fields({ errno: 1045 }))).toBeUndefined();
    expect(MYSQL_DRIVER_ERRORS.carriesCode(fields({ errno: -13, code: "EACCES" }))).toBe(false);
  });

  test("any other server errno carries a code but names no refusal", () => {
    expect(MYSQL_DRIVER_ERRORS.accessRefusal(fields({ errno: 1054, sqlState: "42S22" }))).toBeUndefined();
    expect(MYSQL_DRIVER_ERRORS.carriesCode(fields({ errno: 1054, sqlState: "42S22" }))).toBe(true);
  });

  test("a cancel is the server's own interruption sentence, read lower-cased", () => {
    expect(MYSQL_DRIVER_ERRORS.cancelled("query execution was interrupted")).toBe(true);
    expect(MYSQL_DRIVER_ERRORS.cancelled("lock wait timeout exceeded")).toBe(false);
  });
});
