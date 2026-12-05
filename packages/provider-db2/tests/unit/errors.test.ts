/**
 * The package's mapping of a db2-node failure onto its contract kinds (`mapDriverError` in src/errors.ts), the copy of
 * the mapping Studio applied while it held the provider, over db2-node's row alone. The access refusals Db2 reports
 * through a connection-class SQLSTATE are told apart by the SQLCODE db2-node carries, which only the row reads: these
 * cases lived in Studio's tests/unit/db/errors.test.ts and tests/fixtures/driver-errors/ until Db2's rules moved here.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseError, mapDriverError, QueryError } from "../../src/errors";

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);

describe("mapDriverError", () => {
  test("SQL1060N (no CONNECT privilege) is a permission error that says permission was denied, in the engine's own words", () => {
    const error = shaped(
      'SQL Error [SQLSTATE=08004, SQLCODE=-1060]: User "READER" does not have the CONNECT privilege.',
      {
        sqlstate: "08004",
        sqlcode: -1060,
      },
    );
    const mapped = mapDriverError(error);
    expect([mapped.kind, mapped.message, mapped.sqlState]).toEqual([
      "permission",
      `Permission denied: ${error.message}`,
      "08004",
    ]);
  });

  test("SQL30082N (security processing failed) stays an authentication error", () => {
    const error = shaped(
      'SQL Error [SQLSTATE=08001, SQLCODE=-30082]: Security processing failed with reason "24" ("USERNAME AND/OR PASSWORD INVALID").',
      { sqlstate: "08001", sqlcode: -30082 },
    );
    const mapped = mapDriverError(error);
    expect([mapped.kind, mapped.message]).toEqual(["authentication", `Authentication failed: ${error.message}`]);
  });

  test("a SQLCODE the row does not name, beside no refusal SQLSTATE, is read as carrying a code, never by its words", () => {
    // "password" in the words would read as a refused credential if the error carried no code.
    const mapped = mapDriverError(shaped("SQL0204N  PASSWORD is an undefined name.", { sqlcode: -204 }));
    expect(mapped).toBeInstanceOf(DatabaseError);
    expect(mapped.kind).toBe("database");
  });

  test("a statement fault is read from its SQLSTATE, its words kept unprefixed", () => {
    const mapped = mapDriverError(
      shaped('An unexpected token "SELEC" was found. SQLSTATE=42601', { sqlstate: "42601", sqlcode: -104 }),
    );
    expect(mapped).toBeInstanceOf(QueryError);
    expect([mapped.message, mapped.sqlState]).toEqual([
      'An unexpected token "SELEC" was found. SQLSTATE=42601',
      "42601",
    ]);
  });

  test("a package error passes as it is, and a value that is not an Error becomes a database error of its text", () => {
    const own = new QueryError("already ours");
    expect(mapDriverError(own)).toBe(own);
    expect([mapDriverError("plain").kind, mapDriverError("plain").message]).toEqual(["database", "plain"]);
  });
});
