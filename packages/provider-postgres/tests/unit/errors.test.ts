/**
 * The package's reading of a `pg` driver error, held to the classes Studio's mapping gave the same errors before the
 * move (the PostgreSQL cases of tests/unit/db/errors.test.ts and tests/unit/db/driver-errors.test.ts at 704cd08d5),
 * each class now the contract kind Studio answers it as, and the raised record `toThrown` builds.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  ByteBudgetRefusal,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  mapDriverError,
  NO_ACTIVE_TRANSACTION,
  NO_TRANSACTION_OPENED,
  PoolExhaustedError,
  PostgresError,
  QueryError,
  RowBudgetRefusal,
  toThrown,
  TransactionLostError,
} from "../../src/errors";
import legacy from "../fixtures/legacy-error-classification.json" with { type: "json" };

const shaped = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);

/** The kind and message a driver error maps to. */
const mapped = (error: unknown) => {
  const result = mapDriverError(error);
  return { kind: result.kind, message: result.message };
};

describe("mapDriverError", () => {
  /**
   * `legacy-error-classification.json` is what Studio's shared mapping answered at 704cd08d5,
   * `mapDatabaseError(error, "postgres", "SELECT 1")`, over the messages of its driver error corpus
   * (tests/fixtures/driver-errors/corpus.ts) crossed with the code fields the `pg` driver puts on its errors, each class
   * written as the kind Studio answers it as. The corpus messages only another driver raises (node-oracledb's,
   * Oracle's and MySQL's) are left out of it, since in the shared mapping their own driver's row answers them and the
   * package classifies the `pg` driver's errors alone.
   *
   * One input of the cross is answered otherwise than the legacy mapping answered it, on purpose: a `57014`
   * (query_canceled) whose words name no "timeout" is no elapsed time budget (the cases below), so the corpus message
   * "Connection timed out" under that code keeps its text as the database kind, where the legacy mapping read its
   * words as a timeout.
   */
  test("answers every legacy corpus input with the kind, words and SQLSTATE Studio's mapping gave it, but for a query_canceled that names no timeout", () => {
    expect(legacy.entries.length).toBe(legacy.messages.length * legacy.fields.length);
    const departures: { message: string; code: unknown; kind: string; answer: string }[] = [];
    for (const entry of legacy.entries) {
      const result = mapDriverError(Object.assign(new Error(entry.message), entry.fields));
      const answered: { kind: string; answer: string; sqlState: string | null } = {
        kind: result.kind,
        answer: result.message,
        sqlState: result.sqlState ?? null,
      };
      if (answered.kind === entry.kind && answered.answer === entry.answer) {
        expect({ ...entry, ...answered }).toEqual(entry);
      } else {
        expect(answered.sqlState).toBe(entry.sqlState);
        departures.push({
          message: entry.message,
          code: (entry.fields as { code?: unknown }).code,
          kind: answered.kind,
          answer: answered.answer,
        });
      }
    }
    expect(departures).toEqual([
      { message: "Connection timed out", code: "57014", kind: "database", answer: "Connection timed out" },
    ]);
  });

  test("an unreachable server is the connection kind, named as Studio named it", () => {
    expect(mapped(new Error("connect ECONNREFUSED 127.0.0.1:5432"))).toEqual({
      kind: "connection",
      message: "Failed to connect to postgres database: connect ECONNREFUSED 127.0.0.1:5432",
    });
  });

  test.each([
    ["insufficient_privilege (42501)", shaped("permission denied for table orders", { code: "42501" })],
    ["ownership refusal (42501)", shaped("must be owner of table orders", { code: "42501" })],
  ])("a refused privilege, %s, is the permission kind in the engine's own words", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "permission", message: `Permission denied: ${error.message}` });
    expect(mapDriverError(error).sqlState).toBe("42501");
  });

  test.each([
    ["invalid_password (28P01)", shaped('password authentication failed for user "app"', { code: "28P01" })],
    [
      "pg_hba refusal (28000)",
      shaped('no pg_hba.conf entry for host "10.0.0.7", user "app", database "shop", no encryption', { code: "28000" }),
    ],
    ["unknown role (28000)", shaped('role "ghost" does not exist', { code: "28000" })],
    // `pg` raises this one itself, before the server says anything, so it carries no SQLSTATE.
    ["a SASL refusal with no code", new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string")],
  ])("a refused credential, %s, is the authentication kind", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "authentication", message: `Authentication failed: ${error.message}` });
  });

  test.each([
    ["unknown column (42703) naming a password", shaped('column "password" does not exist', { code: "42703" })],
    [
      "unknown relation (42P01) naming passwords",
      shaped('relation "user_passwords" does not exist', { code: "42P01" }),
    ],
    ["unique violation (23505)", shaped('duplicate key value violates unique constraint "t_pkey"', { code: "23505" })],
    ["bad input (22P02)", shaped('invalid input syntax for type integer: "x"', { code: "22P02" })],
    ["feature not supported (0A000)", shaped("REINDEX not supported yet", { code: "0A000" })],
  ])("a statement's own fault by its code, %s, is the query kind with the engine's words", (_title, error) => {
    expect(mapped(error)).toEqual({ kind: "query", message: error.message });
  });

  test("a statement timeout keeps the engine's words as the timeout kind, and a user cancel is the cancelled kind", () => {
    expect(mapped(shaped("canceling statement due to statement timeout", { code: "57014" }))).toEqual({
      kind: "timeout",
      message: "canceling statement due to statement timeout",
    });
    expect(mapped(new Error("canceling statement due to lock timeout")).kind).toBe("timeout");
    expect(mapped(new Error("canceling statement due to user request"))).toEqual({
      kind: "cancelled",
      message: "Query was cancelled",
    });
  });

  // An error of SQLSTATE class P0 is one the statement raised itself (P0001 a RAISE EXCEPTION, P0004 a failed ASSERT),
  // so its words are its author's and say nothing of what the server did. Read by its words, a
  // `RAISE EXCEPTION 'timed out while waiting'` was answered as a timeout and one saying "query was cancelled" as a
  // cancel, and the reader never saw the text the statement raised.
  test("an error the statement raised is neither a timeout nor a cancel, whatever its words, and keeps its text", () => {
    const raised: readonly (readonly [string, string])[] = [
      ["timed out while waiting for the job", "P0001"],
      ["operation timeout", "P0001"],
      ["canceling statement due to statement timeout", "P0001"],
      ["canceling statement due to user request", "P0001"],
      ["query was cancelled by the batch", "P0001"],
      ["assertion failed: no timeout was set", "P0004"],
    ];
    expect(raised.map(([message, code]) => [message, code, mapped(shaped(message, { code }))])).toEqual(
      raised.map(([message, code]) => [message, code, { kind: "database", message }]),
    );
    // The late statement words are still read, so a raised text naming a column is the query kind, as it was.
    expect(mapped(shaped('column "timeout" is out of range', { code: "P0001" }))).toEqual({
      kind: "query",
      message: 'column "timeout" is out of range',
    });
  });

  // 57014 is query_canceled. PostgreSQL's two elapsed budgets say "timeout" in their own words ("due to statement
  // timeout", "due to lock timeout"); a 57014 that does not is an operator's cancel, or the limit a statement set on
  // its own wait, whose text is then the engine's answer and no elapsed budget of the session.
  test("a query_canceled that names no timeout is no timeout: a cancel by its words, else the engine's text", () => {
    expect(mapped(shaped("timed out while waiting for target LSN 0/3000000", { code: "57014" }))).toEqual({
      kind: "database",
      message: "timed out while waiting for target LSN 0/3000000",
    });
    expect(mapped(shaped("canceling statement due to user request", { code: "57014" }))).toEqual({
      kind: "cancelled",
      message: "Query was cancelled",
    });
    // The two budgets are still timeouts under the same code, with the engine's words.
    expect(mapped(shaped("canceling statement due to lock timeout", { code: "57014" }))).toEqual({
      kind: "timeout",
      message: "canceling statement due to lock timeout",
    });
    // An error with no code is still read by its words, as it was.
    expect(mapped(new Error("the read timed out")).kind).toBe("timeout");
  });

  test("an internal error and a system code keep the database kind; the pool words are the pool kind", () => {
    expect(mapped(shaped("Failed to run the query", { code: "XX000" }))).toEqual({
      kind: "database",
      message: "Failed to run the query",
    });
    expect(mapped(shaped("write EPIPE", { code: "EPIPE" })).kind).toBe("database");
    expect(mapped(new Error("pool is full, cannot allocate connection")).kind).toBe("pool-exhausted");
    expect(mapped(new Error("something unexpected happened"))).toEqual({
      kind: "database",
      message: "something unexpected happened",
    });
  });

  test("a package error passes as itself, and a value that is no Error is the database kind of its text", () => {
    const budget = new RowBudgetRefusal("Read-only execution exceeded the row budget: 11 rows > 10 allowed");
    expect(mapDriverError(budget)).toBe(budget);
    expect(mapped("plain text")).toEqual({ kind: "database", message: "plain text" });
  });
});

describe("the package's error classes", () => {
  test("each class carries the contract kind Studio answers its legacy class as", () => {
    expect(new DatabaseConfigError("bad config").kind).toBe("config");
    expect(new ConnectionError("no answer").kind).toBe("connection");
    expect(new PoolExhaustedError("pool full").kind).toBe("pool-exhausted");
    expect(new QueryError("bad statement").kind).toBe("query");
    expect(new RowBudgetRefusal("rows").kind).toBe("row-budget-refusal");
    expect(new ByteBudgetRefusal("bytes").kind).toBe("byte-budget-refusal");
    expect(new TransactionLostError("lost").kind).toBe("transaction-lost");
    expect(new PostgresError("x", "database").name).toBe("PostgresError");
  });

  test("the transaction sentences are Studio's, byte for byte", () => {
    expect(NO_ACTIVE_TRANSACTION).toBe("No active transaction");
    expect(NO_TRANSACTION_OPENED).toBe(
      "This server accepted BEGIN but did not open a transaction, so nothing run in it could be rolled back. Transactions and SANDBOX are not available on this connection.",
    );
  });
});

describe("toThrown", () => {
  test("raises a package error as providerError of its kind and words, with its SQLSTATE and its cause", () => {
    const error = mapDriverError(shaped('syntax error at or near "FORM"', { code: "42601" }));
    const thrown = toThrown(error) as Error & Record<symbol, unknown>;
    expect(thrown).not.toBe(error);
    expect(thrown.message).toBe('syntax error at or near "FORM"');
    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind: "query", sqlState: "42601" });
    expect(thrown.cause).toBe(error);
  });

  test("a transaction lost before anything was sent says not-sent; one lost while a statement ran does not", () => {
    const before = toThrown(new TransactionLostError("lost", { beforeSend: true })) as Record<symbol, unknown>;
    expect(before[PROVIDER_ERROR_KEY]).toEqual({ kind: "transaction-lost", outcome: "not-sent" });
    const during = toThrown(new TransactionLostError("lost")) as Record<symbol, unknown>;
    expect(during[PROVIDER_ERROR_KEY]).toEqual({ kind: "transaction-lost" });
  });

  test("a profile refusal carries its deny code, and anything else is thrown as itself", () => {
    const refusal = new ExecutionProfileError("too broad", "PROFILE_PRIVILEGES_TOO_BROAD");
    expect((toThrown(refusal) as Record<symbol, unknown>)[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD",
    });
    const defect = new TypeError("a defect of ours");
    expect(toThrown(defect)).toBe(defect);
  });
});
