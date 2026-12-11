/**
 * The SNMP record, end to end over answers a real agent gave.
 *
 * The whole record runs, served as Studio's host serves it: the connection's checks, the egress service's answer,
 * the socket, the statement parser, the MIB name index, the walk's stopping rules, the table shaper and the value
 * rendering. Only the AGENT is replaced, by a server that replays datagrams recorded from the package's pinned fixture
 * (Net-SNMP 5.9.4, `tests/fixtures/captures/agent.json`, written by `tests/live/snmp-evidence.ts`). No Docker runs
 * here and nothing leaves the loopback. A legacy `connect()` is the record's open, `query()` the console's execute,
 * `getHealth()` its health and `getOverview()` its overview panel.
 *
 * WHY A RECORDED ANSWER IS MATCHED BY WHAT THE REQUEST ASKED. Every request carries a request id
 * that changes on every run, so a recording matched byte for byte would never match twice. The key
 * is the PDU type, the objects and a GetBulk's max-repetitions, and the recorded answer is sent
 * with the live request's id written into it. That is not imitating an envelope: it is putting the
 * recorded BODY in the right envelope, and the body is the part the agent decided. The community is
 * no part of the key, so the run's own generated community is sent.
 *
 * A REQUEST NO RECORDING MATCHES IS NOT ANSWERED. It is counted and named, and the case fails on
 * it. An invented answer would make this file agree with whatever the provider does next, which is
 * the opposite of its purpose.
 *
 * MAX-REPETITIONS IS PART OF THE KEY, and that is the assertion this file was written for. Until
 * 14 October 2026 the provider computed it and dropped it on the way to the wire, so every walk
 * asked for zero repetitions; a conforming agent answers that with an empty varbind list, the walk
 * read the empty list as the end of the subtree, and a sixteen-object tree came back as "0 rows"
 * with no error anywhere. Replaying by this key means a provider that drops the field again finds
 * no recording and fails here by name rather than quietly reading nothing.
 *
 * WHAT THIS LAYER CANNOT SEE. A recording is a photograph. It cannot see the agent CHANGING its
 * behaviour - a new Net-SNMP release, a different platform, a value that only appears under load -
 * and it goes stale the moment the fixture moves. Only a live check against the running fixture
 * sees that, and the recordings are refreshed by the command written in the capture itself.
 *
 * Which destinations the egress service lets through is Studio's rule, held by Studio's own tests;
 * the package's side of it, that every address comes from the service, is tests/unit/egress.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { snmpProviderImpl } from "../../src/provider";
import { type CapturedExchange, keyOf, readRequest, withRequestId } from "../helpers/capture";
import { callContext, openContext, snmpSession } from "../helpers/served";

const CAPTURES = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "fixtures", "captures", "agent.json"), "utf8"),
) as { exchanges: CapturedExchange[]; agent: string; regenerate: string };

const BOOK = new Map(CAPTURES.exchanges.map((entry) => [entry.key, Buffer.from(entry.answer, "base64")]));

let agent: Socket | undefined;
let opened: Awaited<ReturnType<typeof snmpSession>> | undefined;
/** Every datagram the replaying agent received, answered or not, so a case can say nothing was sent. */
let received = 0;

afterEach(async () => {
  await opened?.close();
  opened = undefined;
  agent?.close();
  agent = undefined;
});

/** The replaying agent, and the list of requests it had no recording for. */
async function recordedAgent(missed: string[], address: "127.0.0.1" | "::1" = "127.0.0.1"): Promise<number> {
  agent = createSocket(address === "::1" ? "udp6" : "udp4");
  agent.on("message", (datagram, from) => {
    received += 1;
    const bytes = Uint8Array.from(datagram);
    const request = readRequest(bytes);
    const answer = BOOK.get(keyOf(request));
    if (answer === undefined) {
      // Not answered on purpose: silence is what an agent does when it cannot answer, and the
      // name of the request is kept so the case can say WHICH one was missing.
      missed.push(keyOf(request));
      return;
    }
    agent?.send(
      withRequestId(Uint8Array.from(answer), bytes.slice(request.requestId.start, request.requestId.end)),
      from.port,
      from.address,
    );
  });
  await new Promise<void>((resolve) => agent?.bind(0, address, () => resolve()));
  return (agent.address() as { port: number }).port;
}

/** The community the run sends: generated, since a recorded answer is found by what was asked and not by who asked. */
const COMMUNITY = randomUUID().slice(0, 16);

/**
 * The budget each case below is given, and it is declared rather than defaulted.
 *
 * A request the fixture cannot answer ends at its silence deadline, five seconds, and bun's default budget is five,
 * so such a request would kill the CASE first. What the reader then sees is a nameless timeout, while the fixture's own
 * diagnosis - the `missed` list, which names the request that had no recording - is never asserted. The declaration is
 * not a mask: the deadline still ends a hung exchange, and a case that fails now fails as `missed: [...]`.
 *
 * Measured on 16 October 2026: the cases run in about a millisecond each, so the budget below is
 * never the thing that ends them.
 */
const CASE_BUDGET_MS = 20_000;

async function open(missed: string[]) {
  const port = await recordedAgent(missed);
  opened = await snmpSession({ port, community: COMMUNITY });
  return opened;
}

describe("the provider reads what a real agent answered", () => {
  test("the recordings name where they came from and how to refresh them", () => {
    // A recording whose source cannot be named is a recording nobody can refresh, and one nobody
    // refreshes becomes a description of the past that the suite keeps agreeing with.
    expect(CAPTURES.agent).toContain("5.9.4");
    expect(CAPTURES.regenerate).toContain("tests/live/snmp-evidence.ts");
    expect(BOOK.size).toBeGreaterThanOrEqual(8);
  });

  test(
    "a get answers with the value the agent holds, by numeric object",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("get 1.3.6.1.2.1.1.5.0");
      expect(missed).toEqual([]);
      expect(result.rows).toEqual([{ object: "1.3.6.1.2.1.1.5.0", value: "live-test-agent", type: "text" }]);
    },
    CASE_BUDGET_MS,
  );

  test(
    "an agent on IPv6 loopback is read the same way",
    async () => {
      const missed: string[] = [];
      const port = await recordedAgent(missed, "::1");
      opened = await snmpSession({ port, host: "::1", community: COMMUNITY });
      const result = await opened.query("get 1.3.6.1.2.1.1.5.0");
      expect(missed).toEqual([]);
      expect(result.rows).toEqual([{ object: "1.3.6.1.2.1.1.5.0", value: "live-test-agent", type: "text" }]);
    },
    CASE_BUDGET_MS,
  );

  test(
    "a written name reads the same object as its identifier",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("get sysName.0");
      expect(missed).toEqual([]);
      expect(result.rows[0]?.value).toBe("live-test-agent");
    },
    CASE_BUDGET_MS,
  );

  test(
    "a walk returns every object of its subtree and no more",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("walk 1.3.6.1.4.1.8072.9999.9999");
      expect(missed).toEqual([]);
      // Sixteen is what `snmpwalk` reads from the same subtree of the same fixture.
      expect(result.rowCount).toBe(16);
      expect(result.rows.every((row) => String(row.object).startsWith("1.3.6.1.4.1.8072.9999.9999."))).toBe(true);
      expect(result.rows[0]?.value).toBe("1000");
    },
    CASE_BUDGET_MS,
  );

  test(
    "a walk of the system group reads the group, not the agent",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("walk system");
      expect(missed).toEqual([]);
      expect(result.rowCount).toBe(38);
    },
    CASE_BUDGET_MS,
  );

  test(
    "a table shapes its columns by index",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("table 1.3.6.1.4.1.8072.9999.9999.10.1");
      expect(missed).toEqual([]);
      expect(result.rowCount).toBe(3);
      expect(result.rows.map((row) => row.column2)).toEqual(["sensor-one", "sensor-two", "sensor-three"]);
    },
    CASE_BUDGET_MS,
  );

  test(
    "an object the agent does not have is no row, and is not an error",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const result = await provider.query("get 1.3.6.1.4.1.8072.9999.9999.404.0");
      expect(missed).toEqual([]);
      expect(result.rowCount).toBe(0);
    },
    CASE_BUDGET_MS,
  );

  test(
    "a request's silence deadline is the shorter of five seconds and what the call has left",
    async () => {
      /*
       * The record's own answer is read here, so the implementation is called directly: Studio's host stops waiting
       * at the call's deadline and answers for itself, which would hide whether the record's request ended there.
       *
       * SILENCE is what consults the deadline: on loopback the kernel answers a closed UDP port with an unreachable
       * message at once, so the agent below, silent by design for a request it has no recording of, is what makes
       * the request wait. With 1000 ms left on the call the read ends well inside the five seconds the request would
       * otherwise wait, and the silence is answered as the read's note.
       */
      const missed: string[] = [];
      const port = await recordedAgent(missed);
      const impl = snmpProviderImpl();
      const { handle } = await impl.open(openContext({ port, community: COMMUNITY }));
      try {
        const started = Date.now();
        const answer = await impl.console.execute(
          handle,
          { statement: "get 1.3.6.1.4.1.8072.9999.9999.55555.0", page: { unlimited: true } },
          callContext(1000),
        );
        const spent = Date.now() - started;
        expect(missed).toHaveLength(1);
        expect(spent).toBeLessThan(4500);
        expect(answer.warnings.some((warning) => warning.message.includes("no answer arrived"))).toBe(true);
      } finally {
        await impl.close(handle, callContext());
      }
    },
    CASE_BUDGET_MS,
  );

  test("a walk asks for repetitions, and a walk that does not finds no recording", async () => {
    // The assertion this file exists for, stated twice: the recording exists under a key that
    // carries max-repetitions, and the walk that reads it is the one that asked for them.
    expect([...BOOK.keys()].some((key) => key.startsWith("pdu=165 max=50"))).toBe(true);
    expect([...BOOK.keys()].some((key) => key.startsWith("pdu=165 max=0"))).toBe(false);
  });

  test(
    "health is one recorded Get carrying what the fixture says about itself, and so does the overview",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const health = await provider.health();
      expect(missed).toEqual([]);
      // activeConnections is left out, never a zero; what the fixture says about itself rides beside the shared shape.
      expect(Object.keys(health).sort()).toEqual([
        "activeSessions",
        "cacheHitRatio",
        "databaseSize",
        "description",
        "roundTripMs",
        "slowQueries",
        "uptime",
      ]);
      expect(health.description).toBe("LibreDB live-check agent, net-snmp, 127.0.0.1 port 1161");
      expect(Number(health.uptime)).toBeGreaterThan(0);
      // The description the fixture's snmpd.conf sets, read back through the provider's overview.
      const overview = await provider.overview();
      expect(missed).toEqual([]);
      expect(overview.version).toBe("LibreDB live-check agent, net-snmp, 127.0.0.1 port 1161");
      expect(Number(overview.uptime)).toBeGreaterThan(0);
    },
    CASE_BUDGET_MS,
  );

  test(
    "listing and describing send the agent nothing",
    async () => {
      const missed: string[] = [];
      const provider = await open(missed);
      const before = received;
      const tables = await provider.list("table");
      const groups = await provider.list("scalars");
      const detail = await provider.describe("system", "scalars");
      const batch = await provider.describeMany("table");
      expect(received).toBe(before);
      expect(tables.map((object) => object.name)).toContain("ifTable");
      expect(groups.map((object) => object.name)).toContain("system");
      expect(detail.columns.map((column) => column.name)).toContain("sysDescr");
      expect(batch.details).toHaveLength(tables.length);
    },
    CASE_BUDGET_MS,
  );
});
