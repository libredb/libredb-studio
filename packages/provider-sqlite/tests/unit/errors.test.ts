/**
 * What a driver failure is, as the package reads it (`driverFailure` in ../../src/errors): the `node:sqlite` errors
 * Studio's shared mapping classified by SQLite's driver row before the move, each failure raised by a live engine and
 * read by its code, never by its words. Ported from SQLite's driver error cases in Studio's tree
 * (tests/unit/db/sqlite/driver-errors.test.ts at the parent of the switch): their `node:sqlite` rows, since the package
 * drives `node:sqlite` alone; a statement's own fault is the contract's `query` kind (Studio's `QueryError`), and any
 * other failure keeps the `database` kind (Studio's `DatabaseError`).
 */
import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { driverFailure, SQLiteError } from "../../src/errors";

/** What `statement` raises on a live engine holding `t (a PRIMARY KEY)` with one row. */
function raisedBy(statement: string): Error {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec("CREATE TABLE t (a PRIMARY KEY)");
    database.exec("INSERT INTO t VALUES (1)");
    database.exec(statement);
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  } finally {
    database.close();
  }
  throw new Error(`expected ${statement} to fail`);
}

/** The kind and words a failure leaves the package as. */
function read(error: Error): { kind: unknown; message: string } {
  const failure = driverFailure(error);
  if (!(failure instanceof SQLiteError)) throw new Error("expected the package's own error");
  return { kind: failure.kind, message: failure.message };
}

describe("driver error classification: SQLite's driver codes", () => {
  test.each([
    ["a unique constraint (extended 1555)", "INSERT INTO t VALUES (1)", "UNIQUE constraint failed: t.a"],
    ["a syntax error", "SELEC 1", 'near "SELEC": syntax error'],
  ])("a node:sqlite %s is the statement's own fault, the engine's words kept", (_name, statement, words) => {
    const raised = raisedBy(statement);
    expect(raised).toMatchObject({ code: "ERR_SQLITE_ERROR" });

    expect(read(raised)).toEqual({ kind: "query", message: words });
  });

  test("a node:sqlite busy failure (errcode 5) keeps the database kind", () => {
    // A lock held by another connection is the connection's state, not the statement's fault.
    const busy = Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });

    expect(read(busy)).toEqual({ kind: "database", message: "database is locked" });
  });

  test("a node:sqlite unknown column naming a password is read by its code, not by its words", () => {
    // A code that names no refused credential decides by itself, so a column called password is the statement's
    // fault, not a refused credential.
    const raised = raisedBy("SELECT password FROM t");
    expect(raised).toMatchObject({ code: "ERR_SQLITE_ERROR", errcode: 1 });

    expect(read(raised)).toEqual({ kind: "query", message: "no such column: password" });
  });
});
