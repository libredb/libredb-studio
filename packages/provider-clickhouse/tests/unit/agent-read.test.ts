/**
 * The agent read path's pure parts: the request settings every agent request carries, the open's proof included, the
 * most bytes its answer may carry on the wire, the fence for the table functions that reach another server, and the
 * reading of an answer against the budget.
 *
 * Ported by title from Studio's tests/unit/db/clickhouse/agent-read.test.ts at the parent of the move (4ea90e7c0),
 * whose budget carried its own time; the package's time is what is left of the call's deadline, so it is handed in
 * beside the budget's rows and bytes. The legacy fence read with Studio's ClickHouse grammar row; the package's reads
 * with the grammar its manifest declares, compiled by the SDK's `grammarFromFacts`, which is held here to the legacy
 * declaration's facts (tests/fixtures/legacy-declaration.json). The answer's shape as the caller receives it (fields,
 * types, the reported time) is console execute's, not this module's.
 */
import { describe, expect, test } from "bun:test";
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import { DEFAULT_SQL_GRAMMAR, grammarFromFacts } from "@libredb/provider-sdk/sql";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import {
  agentBodyCap,
  agentRequestSettings,
  assertNoRemoteTableFunction,
  CLICKHOUSE_SQL_GRAMMAR,
  readAgentAnswer,
  rowOverflowRefusal,
} from "../../src/agent-read";
import { ClickHouseError, toThrown } from "../../src/errors";
import type { ClickHouseQueryResult } from "../../src/transport";
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };

const BUDGET = { maxRows: 3, maxBytes: 200 };
const GRAMMAR = CLICKHOUSE_SQL_GRAMMAR;

function answer(overrides: Partial<ClickHouseQueryResult> = {}): ClickHouseQueryResult {
  return {
    rows: [{ id: "1" }],
    fieldNames: ["id"],
    columnTypes: { id: "UInt64" },
    executionTimeMs: 4.4,
    mutationCount: 0,
    rawText: null,
    ...overrides,
  };
}

/** The error `run` throws, which must be one of the package's own. */
function refusedWith(run: () => unknown): ClickHouseError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ClickHouseError);
    return error as ClickHouseError;
  }
  throw new Error("expected a refusal");
}

/** The words of the refusal `run` throws. */
function refusal(run: () => unknown): string {
  return refusedWith(run).message;
}

/** The record the refusal `run` throws carries once the package throws it to Studio. */
function thrownRecord(run: () => unknown): ProviderErrorRecord {
  const thrown = toThrown(refusedWith(run)) as Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };
  const record = thrown[PROVIDER_ERROR_KEY];
  if (record === undefined) throw new Error("the refusal was not thrown as a provider error");
  return record;
}

describe("agentRequestSettings", () => {
  test("pins readonly to 1 and carries the budget as the server's own bounds", () => {
    expect(agentRequestSettings(BUDGET, 2_500)).toEqual({
      readonly: 1,
      max_execution_time: 3,
      max_result_rows: 3,
      result_overflow_mode: "throw",
      cancel_http_readonly_queries_on_client_close: 1,
    });
  });

  test("rounds the deadline up, so the server never ends a statement before the budget does", () => {
    expect(agentRequestSettings(BUDGET, 1).max_execution_time).toBe(1);
    expect(agentRequestSettings(BUDGET, 4_000).max_execution_time).toBe(4);
  });

  test("a deadline already spent is one second on the server, never 0, which ClickHouse reads as no limit", () => {
    expect(agentRequestSettings(BUDGET, 0).max_execution_time).toBe(1);
    expect(agentRequestSettings(BUDGET, -250).max_execution_time).toBe(1);
  });

  test("the body cap is the byte budget plus the envelope allowance", () => {
    expect(agentBodyCap(BUDGET)).toBe(200 + 1024 * 1024);
  });
});

describe("assertNoRemoteTableFunction", () => {
  test.each([
    "SELECT * FROM remote('10.0.0.1', system.one)",
    "SELECT * FROM remoteSecure('10.0.0.1', db.t, 'u', 'p')",
    "SELECT * FROM cluster('default', system.one)",
    "SELECT * FROM clusterAllReplicas('default', system.one)",
    "SELECT * FROM remote ('h', system.one)",
    "SELECT * FROM remote/* c */('h', system.one)",
    "SELECT * FROM remote -- c\n('h', system.one)",
    "SELECT * FROM \"remote\"('h', system.one)",
    "SELECT * FROM `remote`('h', system.one)",
    "SELECT * FROM `re\\x6dote`('h', system.one)",
    "SELECT * FROM `re\\mote`('h', system.one)",
    "SELECT [(SELECT count() FROM cluster('default', system.one))]",
    "SELECT * FROM # a hash comment\ncluster('default', system.one)",
  ])("refuses %p", (sql) => {
    expect(refusal(() => assertNoRemoteTableFunction(sql, GRAMMAR))).toContain("reaches another server");
    // Refused before the request: the record says the statement was not sent.
    expect(thrownRecord(() => assertNoRemoteTableFunction(sql, GRAMMAR))).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
    });
  });

  test("names the call as the statement wrote it", () => {
    expect(refusal(() => assertNoRemoteTableFunction("SELECT * FROM `remote`('h', t)", GRAMMAR))).toBe(
      "Read-only execution refused the table function `remote`(), which reaches another server",
    );
  });

  test.each([
    "SELECT cluster FROM system.clusters",
    "SELECT 'remote(1)' AS s",
    "SELECT 1 /* remote('h', t) */",
    "SELECT 1 -- cluster('x', t)",
    "SELECT 1 # cluster('x', t)",
    "SELECT remotely(1)",
    "SELECT * FROM numbers(3)",
    'SELECT "remote" FROM t',
    "SELECT [1, 2, 3] AS arr",
  ])("admits %p", (sql) => {
    expect(() => assertNoRemoteTableFunction(sql, GRAMMAR)).not.toThrow();
  });

  test("refuses a statement whose literal does not close", () => {
    expect(refusal(() => assertNoRemoteTableFunction("SELECT 'open", GRAMMAR))).toContain("does not close");
    expect(thrownRecord(() => assertNoRemoteTableFunction("SELECT 'open", GRAMMAR))).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
    });
  });

  // The fence reads with ClickHouse's grammar: `//` opens a line comment there and is code under the default grammar,
  // so a call written after one is hidden only from the right reader. The package's grammar is its manifest's facts
  // compiled by the SDK, and those facts are the legacy declaration's, so the fence reads as the legacy one read.
  test("reads with the ClickHouse grammar row, not the default one", () => {
    expect(GRAMMAR).toEqual(grammarFromFacts(legacyDeclaration.sqlText.grammar as unknown as GrammarFacts));
    const sql = "SELECT 1 // remote('h', t)\n";
    expect(() => assertNoRemoteTableFunction(sql, GRAMMAR)).not.toThrow();
    expect(() => assertNoRemoteTableFunction(sql, DEFAULT_SQL_GRAMMAR)).toThrow(ClickHouseError);
  });
});

describe("rowOverflowRefusal", () => {
  test("names the server's own count when it is a whole number", () => {
    const message = "Limit for result exceeded, max rows: 50.00, current rows: 65.00. (TOO_MANY_ROWS_OR_BYTES)";
    expect(rowOverflowRefusal(message, { ...BUDGET, maxRows: 50 }).message).toBe(
      "Read-only execution exceeded the row budget: 65 rows > 50 allowed",
    );
    expect(rowOverflowRefusal(message, { ...BUDGET, maxRows: 50 }).kind).toBe("row-budget-refusal");
  });

  test("names one past the budget when the message carries no count", () => {
    expect(rowOverflowRefusal("Limit for result exceeded", { ...BUDGET, maxRows: 50 }).message).toBe(
      "Read-only execution exceeded the row budget: 51 rows > 50 allowed",
    );
  });

  test("names one past the budget when the server's count is not past it", () => {
    const message = "Limit for result exceeded, max rows: 50.00, current rows: 50.00. (TOO_MANY_ROWS_OR_BYTES)";
    expect(rowOverflowRefusal(message, { ...BUDGET, maxRows: 50 }).message).toBe(
      "Read-only execution exceeded the row budget: 51 rows > 50 allowed",
    );
  });

  test("names one past the budget when the server rounded its count", () => {
    const message =
      "Limit for result exceeded, max rows: 10.00, current rows: 65.41 thousand. (TOO_MANY_ROWS_OR_BYTES)";
    expect(rowOverflowRefusal(message, { ...BUDGET, maxRows: 10 }).message).toBe(
      "Read-only execution exceeded the row budget: 11 rows > 10 allowed",
    );
  });
});

describe("readAgentAnswer", () => {
  test("hands an answer within the budget over as the transport read it", () => {
    const within = answer();
    expect(readAgentAnswer(within, BUDGET)).toBe(within);
  });

  test("refuses a result in a format the statement chose", () => {
    expect(refusal(() => readAgentAnswer(answer({ rawText: "1\n" }), BUDGET))).toBe(
      "Read-only execution takes a result as rows only: remove the FORMAT clause from the statement",
    );
    expect(refusedWith(() => readAgentAnswer(answer({ rawText: "1\n" }), BUDGET)).kind).toBe("query");
  });

  test("refuses rows past the row budget", () => {
    const rows = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
    expect(refusal(() => readAgentAnswer(answer({ rows }), BUDGET))).toBe(
      "Read-only execution exceeded the row budget: 4 rows > 3 allowed",
    );
    expect(thrownRecord(() => readAgentAnswer(answer({ rows }), BUDGET)).kind).toBe("row-budget-refusal");
  });

  test("refuses rows past the byte budget", () => {
    const rows = [{ id: "x".repeat(300) }];
    expect(refusal(() => readAgentAnswer(answer({ rows }), BUDGET))).toBe(
      "Read-only execution exceeded the byte budget: 311 bytes > 200 allowed",
    );
    expect(thrownRecord(() => readAgentAnswer(answer({ rows }), BUDGET)).kind).toBe("byte-budget-refusal");
  });
});
