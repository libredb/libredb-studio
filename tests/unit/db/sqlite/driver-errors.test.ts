/**
 * SQLite's driver error row, read through the shared mapping: the corpus inputs that carry SQLite's driver codes, and
 * the shapes `bun:sqlite` and `node:sqlite` raise in process (measured on 2026-10-04). Each case was a row of a shared
 * test (tests/unit/db/driver-errors.test.ts, tests/unit/db/errors.test.ts) that moved here with its name and inputs.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseError, QueryError } from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import {
  CORPUS_MESSAGES,
  CORPUS_PROVIDERS,
  classificationOf,
  corpusError,
} from "../../../fixtures/driver-errors/corpus";

/** SQLite's driver code fields, as `bun:sqlite` and `node:sqlite` put them on their errors. */
const SQLITE_CORPUS_FIELDS: readonly Readonly<Record<string, unknown>>[] = [
  { code: "SQLITE_CONSTRAINT_PRIMARYKEY" },
  { code: "SQLITE_ERROR" },
  { code: "SQLITE_BUSY" },
  { code: "ERR_SQLITE_ERROR", errcode: 2067 },
  { code: "ERR_SQLITE_ERROR", errcode: 5 },
];

/** What the shared mapping answered for each of SQLite's corpus inputs before each driver's rules moved. */
const GOLDEN: readonly unknown[] = JSON.parse(
  readFileSync(join(import.meta.dir, "golden-driver-classification.json"), "utf8"),
);

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);

describe("driver error classification: SQLite's driver codes", () => {
  test("answers each of SQLite's corpus inputs exactly as the shared mapping answered it before the move", () => {
    const answered: unknown[] = [];
    for (const provider of CORPUS_PROVIDERS)
      for (const message of CORPUS_MESSAGES)
        for (const fields of SQLITE_CORPUS_FIELDS)
          answered.push(classificationOf(mapDatabaseError(corpusError(message, fields), provider, "SELECT 1")));
    expect(answered.length).toBe(GOLDEN.length);
    expect(answered).toEqual([...GOLDEN]);
  });
});

describe("mapDatabaseError: a statement's own fault, by driver code (#1427)", () => {
  const statementFaults: [string, Error][] = [
    [
      "bun:sqlite unique constraint",
      shaped("UNIQUE constraint failed: t.a", { code: "SQLITE_CONSTRAINT_PRIMARYKEY", errno: 1555 }),
    ],
    ["bun:sqlite syntax error", shaped('near "SELEC": syntax-like refusal', { code: "SQLITE_ERROR", errno: 1 })],
    [
      "node:sqlite unique constraint (extended 1555)",
      shaped("UNIQUE constraint failed: t.a", { code: "ERR_SQLITE_ERROR", errcode: 1555, errstr: "constraint failed" }),
    ],
  ];

  for (const [name, error] of statementFaults) {
    test(`${name} is a QueryError carrying the engine's own message`, () => {
      const mapped = mapDatabaseError(error, "mysql", "SELEC 1");
      expect(mapped).toBeInstanceOf(QueryError);
      expect(mapped.message).toBe(error.message);
      expect(mapped.query).toBe("SELEC 1");
    });
  }

  // The classes that are the connection's, the transaction's or the server's keep the class the
  // rest of the mapper gives them.
  const notStatementFaults: [string, Error, new (...args: never[]) => DatabaseError][] = [
    ["SQLite busy (SQLITE_BUSY)", shaped("database is locked", { code: "SQLITE_BUSY", errno: 5 }), DatabaseError],
    [
      "node:sqlite busy (errcode 5)",
      shaped("database is locked", { code: "ERR_SQLITE_ERROR", errcode: 5 }),
      DatabaseError,
    ],
  ];

  for (const [name, error, expected] of notStatementFaults) {
    test(`${name} keeps its own class`, () => {
      const mapped = mapDatabaseError(error, "postgres");
      expect(mapped).toBeInstanceOf(expected);
      expect(mapped).not.toBeInstanceOf(QueryError);
    });
  }
});

describe("mapDatabaseError: a refused privilege is not a refused credential", () => {
  // A code that names neither refusal decides by itself, so a name that holds one of the words is not read as one: a
  // column called password is the statement's fault, not a refused credential.
  const neitherRefusal: [string, Error, new (...args: never[]) => DatabaseError][] = [
    ["bun:sqlite unknown column", shaped("no such column: password", { code: "SQLITE_ERROR", errno: 1 }), QueryError],
    [
      "node:sqlite unknown column",
      shaped("no such column: password", { code: "ERR_SQLITE_ERROR", errcode: 1, errstr: "SQL logic error" }),
      QueryError,
    ],
  ];

  for (const [name, error, expected] of neitherRefusal) {
    test(`${name} naming a password is read by its code, not by its words`, () => {
      const mapped = mapDatabaseError(error, "postgres");
      expect(mapped.constructor).toBe(expected);
      expect(mapped.message).toBe(error.message);
    });
  }
});
