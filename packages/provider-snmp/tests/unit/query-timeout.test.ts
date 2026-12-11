/**
 * The query timeout the operator set on the connection (`OpenContext.operatorQueryTimeoutMs`) is how long every request
 * waits for a silent agent, in place of the five seconds a request waits where none is set: on the open's probe, on a
 * console run, on the health read and on the overview's read. Each case is held against a loopback agent that answers
 * nothing past the open, timed on the wall clock, since the wait is a real timer on a real socket.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SNMP_NO_COUNT } from "../../src/labels";
import { SILENCE_DEADLINE_MS } from "../../src/time";
import { type FakeAgent, startFakeAgent, text } from "../helpers/fake-agent";
import { refusalOf, rejection, snmpSession } from "../helpers/served";

const TREE = new Map([
  ["1.3.6.1.2.1.1.1.0", text("a test agent")],
  ["1.3.6.1.2.1.1.3.0", { tag: 0x43, bytes: Uint8Array.of(9) }],
]);

/** A timeout far below the five seconds, so a request that ignores it waits visibly longer. */
const SHORT_MS = 300;
/** Where a request that waited the short timeout has surely answered, and one that waited five seconds has not. */
const WELL_BEFORE_DEFAULT_MS = 2500;

let agent: FakeAgent | undefined;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  agent?.close();
  agent = undefined;
});

/** A community generated for the run: the fake agent answers any, and none is written in the source. */
const community = () => randomUUID().slice(0, 12);

/** A session on an agent that answers the open's probe and nothing after it. */
async function silentAfterOpen(operatorQueryTimeoutMs?: number) {
  agent = await startFakeAgent(TREE, { silentOn: (request) => request > 1 });
  const opened = await snmpSession({
    port: agent.port,
    community: community(),
    ...(operatorQueryTimeoutMs === undefined ? {} : { operatorQueryTimeoutMs }),
  });
  closers.push(opened.close);
  return opened;
}

/** How long `work` took to settle, in milliseconds, and what it settled with. */
async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = performance.now();
  const value = await work();
  return { ms: performance.now() - started, value };
}

describe("a request waits the operator's query timeout for a silent agent", () => {
  test("the open's probe gives up at the query timeout", async () => {
    agent = await startFakeAgent(TREE, { silentOn: () => true });
    const port = agent.port;
    const { ms, value } = await timed(() =>
      rejection(snmpSession({ port, community: community(), operatorQueryTimeoutMs: SHORT_MS })),
    );
    expect(refusalOf(value).message).toContain("No SNMP agent answered");
    expect(ms).toBeGreaterThanOrEqual(SHORT_MS - 50);
    expect(ms).toBeLessThan(WELL_BEFORE_DEFAULT_MS);
  });

  test("a console run gives up at the query timeout", async () => {
    const opened = await silentAfterOpen(SHORT_MS);
    const { ms, value } = await timed(() => opened.query("get sysDescr.0"));
    expect(value.rows).toEqual([]);
    expect(value.warnings.map((warning) => warning.message)).toContain(
      "no answer arrived, and over UDP that does not say which of these it was",
    );
    expect(ms).toBeGreaterThanOrEqual(SHORT_MS - 50);
    expect(ms).toBeLessThan(WELL_BEFORE_DEFAULT_MS);
  });

  test("the health read gives up at the query timeout", async () => {
    const opened = await silentAfterOpen(SHORT_MS);
    const { ms, value } = await timed(() => rejection(opened.health()));
    expect(refusalOf(value).message).toMatch(/did not answer the health read/);
    expect(ms).toBeGreaterThanOrEqual(SHORT_MS - 50);
    expect(ms).toBeLessThan(WELL_BEFORE_DEFAULT_MS);
  });

  test("the overview's read gives up at the query timeout", async () => {
    const opened = await silentAfterOpen(SHORT_MS);
    const { ms, value } = await timed(() => opened.overview());
    expect(value.version).toBe(SNMP_NO_COUNT);
    expect(ms).toBeGreaterThanOrEqual(SHORT_MS - 50);
    expect(ms).toBeLessThan(WELL_BEFORE_DEFAULT_MS);
  });

  test("a query timeout longer than five seconds is waited in full", async () => {
    const longer = SILENCE_DEADLINE_MS + 1000;
    const opened = await silentAfterOpen(longer);
    const { ms } = await timed(() => opened.query("get sysDescr.0"));
    expect(ms).toBeGreaterThanOrEqual(longer - 50);
  }, 15_000);
});
