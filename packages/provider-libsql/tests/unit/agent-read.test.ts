/**
 * The libSQL agent read-only profile's reading of an answer against the budget (`agent-read.ts`), ported by title from
 * Studio's legacy suite (tests/unit/db/libsql/agent-read.test.ts at the parent of the move). The package answers the
 * statement's result within the budget, which the provider writes as console execute's answer; the sentences are copies
 * of Studio's shared budget sentences, held here word for word.
 */
import { describe, expect, test } from "bun:test";
import type { ReadBudget } from "@libredb/provider-sdk/calls";
import {
  AGENT_ENVELOPE_ALLOWANCE_BYTES,
  AGENT_WIRE_EXPANSION,
  agentBodyCap,
  readAgentAnswer,
} from "../../src/agent-read";
import { LibSQLBudgetRefusal } from "../../src/errors";
import type { LibSQLStatementResult } from "../../src/transport";

const BUDGET: ReadBudget = { maxRows: 2, maxBytes: 1_000 };

/** The refusal `run` throws: the package's budget refusal, with its kind and words. */
function refusalOf(run: () => unknown): LibSQLBudgetRefusal {
  try {
    run();
  } catch (error) {
    if (error instanceof LibSQLBudgetRefusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function answer(
  rows: Record<string, unknown>[],
  overrides: Partial<LibSQLStatementResult> = {},
): LibSQLStatementResult {
  return {
    rows,
    fieldNames: rows.length > 0 ? Object.keys(rows[0] as object) : [],
    columnTypes: {},
    affectedRowCount: 0,
    lastInsertRowId: null,
    executionTimeMs: 3.4,
    ...overrides,
  };
}

describe("agentBodyCap", () => {
  test("is the byte budget times the wire's expansion, plus the envelope", () => {
    expect(AGENT_WIRE_EXPANSION).toBe(6);
    expect(AGENT_ENVELOPE_ALLOWANCE_BYTES).toBe(1024 * 1024);
    expect(agentBodyCap(BUDGET)).toBe(6_000 + 1024 * 1024);
  });
});

describe("readAgentAnswer", () => {
  test("hands back the rows, the declared names and types and the engine's own time", () => {
    const read = answer([{ id: 1, name: "a" }], { columnTypes: { id: "INTEGER" } });

    expect(readAgentAnswer(read, BUDGET)).toBe(read);
  });

  test("refuses a result past the row budget with the shared sentence", () => {
    const refused = refusalOf(() => readAgentAnswer(answer([{ a: 1 }, { a: 2 }, { a: 3 }]), BUDGET));

    expect(refused.message).toBe("Read-only execution exceeded the row budget: 3 rows > 2 allowed");
    expect(refused.kind).toBe("row-budget-refusal");
  });

  test("refuses a result past the byte budget with the shared sentence", () => {
    const refused = refusalOf(() => readAgentAnswer(answer([{ a: "x".repeat(2_000) }]), BUDGET));

    expect(refused.message).toBe("Read-only execution exceeded the byte budget: 2010 bytes > 1000 allowed");
    expect(refused.kind).toBe("byte-budget-refusal");
  });
});
