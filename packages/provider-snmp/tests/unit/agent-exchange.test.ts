/**
 * The agent's client checks a GetBulk's max-repetitions before anything is sent.
 */
import { describe, expect, test } from "bun:test";
import { createSnmpAgentClient } from "../../src/agent-client";
import type { Exchange } from "../../src/client";
import { StatementError } from "../../src/statement";

describe("the agent's client", () => {
  test("refuses a GetBulk past the max-repetitions cap before anything is sent, and sends one within it", async () => {
    const sent: unknown[][] = [];
    const exchange: Exchange = {
      send: async (...args) => {
        sent.push(args.slice(2));
        return { requestId: 1, errorStatus: 0, errorIndex: 0, varbinds: [] };
      },
      close: () => undefined,
    };
    const client = createSnmpAgentClient(exchange);
    expect(() => client.getBulk([1, 3, 6, 1], 51)).toThrow(StatementError);
    expect(sent).toEqual([]);
    await client.getBulk([1, 3, 6, 1], 50);
    expect(sent).toEqual([[[[1, 3, 6, 1]], { nonRepeaters: 0, maxRepetitions: 50 }]]);
  });
});
