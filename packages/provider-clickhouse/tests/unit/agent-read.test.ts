/**
 * The agent read path's request settings: what every agent request carries, the open's proof included, and the most
 * bytes its answer may carry on the wire.
 *
 * Ported by title from Studio's tests/unit/db/clickhouse/agent-read.test.ts at the parent of the move (4ea90e7c0),
 * whose budget carried its own time; the package's time is what is left of the call's deadline, so it is handed in
 * beside the budget's rows and bytes.
 */
import { describe, expect, test } from "bun:test";
import { agentBodyCap, agentRequestSettings } from "../../src/agent-read";

const BUDGET = { maxRows: 3, maxBytes: 200 };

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
