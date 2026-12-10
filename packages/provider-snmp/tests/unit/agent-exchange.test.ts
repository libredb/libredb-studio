/**
 * Each agent read's exchange is closed when the read ends, answered, refused by the agent or past its time budget, so
 * no socket, request id or pending answer of one read reaches the next; and the agent's client checks a GetBulk's
 * max-repetitions before anything is sent. Its own file, because the exchange is replaced for the whole process here
 * (`mock.module`), and the runner gives each file a process of its own.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Exchange, ExchangeOptions } from "../../src/client";
import { StatementError } from "../../src/statement";
import { type FakeAgent, startFakeAgent, text } from "../helpers/fake-agent";

const real = { ...(await import("../../src/client")) };
const realOpen = real.openExchange;
let opened = 0;
let closed = 0;
mock.module("../../src/client", () => ({
  ...real,
  openExchange: async (options: ExchangeOptions): Promise<Exchange> => {
    const exchange = await realOpen(options);
    opened += 1;
    return {
      send: exchange.send,
      close: () => {
        closed += 1;
        exchange.close();
      },
    };
  },
}));
const { snmpProviderImpl } = await import("../../src/provider");
const { createSnmpAgentClient } = await import("../../src/agent-client");
const { AGENT_STATEMENTS, callContext, openContext } = await import("../helpers/served");

const BUDGET = { maxRows: 5, maxBytes: 10_000 };
let agent: FakeAgent | undefined;

afterEach(() => {
  agent?.close();
  agent = undefined;
});

describe("each agent read closes the exchange it opened", () => {
  test("after an answer, an agent's refusal and the time budget, every exchange opened for a read is closed", async () => {
    agent = await startFakeAgent(new Map([["1.3.6.1.2.1.1.1.0", text("a test agent")]]), {
      errorStatus: (request) => (request === 3 ? 5 : 0),
      silentOn: (request) => request === 4,
    });
    const impl = snmpProviderImpl();
    const { handle } = await impl.open(
      openContext({ port: agent.port, community: randomUUID().slice(0, 12), policy: AGENT_STATEMENTS }),
    );
    const read = (deadlineMs: number) =>
      impl.console.execute(
        handle,
        { statement: "get sysDescr.0", page: { unlimited: true }, readOnly: { budget: BUDGET } },
        callContext(deadlineMs),
      );
    const settled = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: unknown) => (error as Error).message,
      );
    const before = { opened, closed };
    await read(1_000);
    expect(await settled(read(1_000))).toContain("error-status 5");
    expect(await settled(read(300))).toContain("time budget");
    expect({ opened: opened - before.opened, closed: closed - before.closed }).toEqual({ opened: 3, closed: 3 });
    await impl.close(handle, callContext());
  });
});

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
