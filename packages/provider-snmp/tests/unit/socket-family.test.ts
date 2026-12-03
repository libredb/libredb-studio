/**
 * The exchange's socket follows the address the egress service answered, and a connect that fails closes the socket
 * it opened.
 *
 * An agent on IPv6 is reached over a udp6 socket: a udp4 socket cannot be connected to an IPv6 address, so before this
 * the legacy connect failed for `::1`, `[::1]` and every name that resolves to IPv6. The agent here listens on `::1`,
 * which a udp4 socket cannot reach, so an answer read back is the proof that the socket was udp6. The name case is
 * answered `::1` by a stand-in egress service, so it does not depend on what a host's resolver says about
 * `ip6-localhost` or `localhost`.
 *
 * Its own file, because `node:dgram` is replaced for the whole process here (`mock.module`), and the runner gives each
 * file a process of its own. The dgram stub hands out real sockets and records each one, its type and whether it was
 * closed; a case that needs a socket to fail sets `fault`. The record's own probe at its open is read through the
 * served record (`snmpSession`), which reaches the same replaced `node:dgram`; a session exists only after its open
 * answered, so an open that fails leaves nothing a statement could be sent on.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { Socket, SocketType } from "node:dgram";
import { answering, standInService } from "../helpers/egress";

const realDgram = { ...(await import("node:dgram")) };

const SIX = "agent-six.test";
const SYS_DESCR = [1, 3, 6, 1, 2, 1, 1, 1, 0];

interface Opened {
  readonly type: SocketType;
  closed: boolean;
}
const opened: Opened[] = [];
/** When set, makes the sockets handed out, so a case can give the exchange one that fails. Set after the agent starts. */
let fault: ((type: SocketType) => Socket) | undefined;

mock.module("node:dgram", () => ({
  ...realDgram,
  createSocket: (type: SocketType) => {
    const socket = fault?.(type) ?? realDgram.createSocket(type);
    const entry: Opened = { type, closed: false };
    const close = socket.close.bind(socket);
    socket.close = ((callback?: () => void) => {
      entry.closed = true;
      return close(callback);
    }) as Socket["close"];
    opened.push(entry);
    return socket;
  },
}));

const { openExchange, resolveTarget, SnmpTransportError } = await import("../../src/client");
const { PDU_GET } = await import("../../src/valve");
const { startFakeAgent, text } = await import("../helpers/fake-agent");
const { snmpSession } = await import("../helpers/served");
type FakeAgent = Awaited<ReturnType<typeof startFakeAgent>>;

const TREE = new Map([
  ["1.3.6.1.2.1.1.1.0", text("an agent on IPv6")],
  ["1.3.6.1.2.1.1.3.0", text("uptime")],
]);

/** The egress service: `SIX` answers ::1, and a literal is answered as itself. */
const SERVICE = standInService((host) =>
  host === SIX ? answering("::1", 6) : answering(host, host.includes(":") ? 6 : 4),
).lookup;

let agent: FakeAgent | undefined;
let exchange: { close: () => void } | undefined;

afterEach(() => {
  fault = undefined;
  exchange?.close();
  exchange = undefined;
  agent?.close();
  agent = undefined;
});

/** The sockets the exchange asked for since `from`, the agent's own socket being made before it. */
const since = (from: number): Opened[] => opened.slice(from);

/** What `run` settles as: the value it rejected with, or undefined. */
async function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => undefined,
    (failure: unknown) => failure,
  );
}

describe("an agent on IPv6 is reached over a udp6 socket", () => {
  for (const host of ["::1", "[::1]", SIX]) {
    test(`${host} answers a get`, async () => {
      agent = await startFakeAgent(TREE, { address: "::1" });
      const from = opened.length;
      const opening = await openExchange({
        target: await resolveTarget(host, agent.port, SERVICE),
        community: "public",
        deadlineMs: 2000,
      });
      exchange = opening;
      expect(await opening.send(PDU_GET, 5, [SYS_DESCR])).toMatchObject({ requestId: 5 });
      // The get, received on ::1.
      expect(agent.requests).toHaveLength(1);
      expect(since(from).map((socket) => socket.type)).toEqual(["udp6"]);
    });
  }

  test("an agent on IPv4 is still reached over a udp4 socket", async () => {
    agent = await startFakeAgent(TREE);
    const from = opened.length;
    const opening = await openExchange({
      target: await resolveTarget("127.0.0.1", agent.port, SERVICE),
      community: "public",
      deadlineMs: 2000,
    });
    exchange = opening;
    expect(await opening.send(PDU_GET, 6, [SYS_DESCR])).toMatchObject({ requestId: 6 });
    expect(since(from).map((socket) => socket.type)).toEqual(["udp4"]);
  });
});

describe("a connect that fails closes the socket it opened", () => {
  test("a socket that cannot be connected to the agent's address fails the connect by name", async () => {
    // A udp4 socket handed out for an IPv6 agent: the runtime reports the failed connect to the connect callback,
    // which the exchange reads instead of going on to send on a socket that is not connected.
    agent = await startFakeAgent(TREE, { address: "::1" });
    fault = () => realDgram.createSocket("udp4");
    const from = opened.length;
    const error = await failureOf(
      openExchange({ target: await resolveTarget("::1", agent.port, SERVICE), community: "public", deadlineMs: 2000 }),
    );
    expect(error).toBeInstanceOf(SnmpTransportError);
    expect(String((error as Error).message)).toContain(`could not connect a udp6 socket to ::1 port ${agent.port}`);
    expect(agent.requests).toHaveLength(0);
    expect(since(from)).toEqual([{ type: "udp6", closed: true }]);
  });

  test("a socket whose bind fails reports it as an error event, and the connect fails by name", async () => {
    // A host without IPv6 answers a udp6 socket's implicit bind with EAFNOSUPPORT (a process out of descriptors, any
    // socket with EMFILE). The runtime reports that only as an `error` event and never calls the connect callback.
    fault = (type) => {
      const socket = realDgram.createSocket(type);
      socket.connect = (() => {
        setImmediate(() =>
          socket.emit(
            "error",
            Object.assign(new Error("bind EAFNOSUPPORT ::"), { code: "EAFNOSUPPORT", syscall: "bind" }),
          ),
        );
      }) as unknown as Socket["connect"];
      return socket;
    };
    const from = opened.length;
    const error = await failureOf(
      openExchange({ target: await resolveTarget("::1", 161, SERVICE), community: "public", deadlineMs: 2000 }),
    );
    expect(error).toBeInstanceOf(SnmpTransportError);
    expect((error as Error).message).toBe("could not connect a udp6 socket to ::1 port 161: EAFNOSUPPORT");
    expect(since(from)).toEqual([{ type: "udp6", closed: true }]);
  });
});

describe("the record's probe at its open", () => {
  test("a probe the socket fails to send fails the connect and closes the socket", async () => {
    agent = await startFakeAgent(TREE);
    fault = (type) => {
      const socket = realDgram.createSocket(type);
      socket.send = (() => {
        throw Object.assign(new Error("the socket refused the send"), { code: "EFAKE" });
      }) as Socket["send"];
      return socket;
    };
    const from = opened.length;
    const error = await failureOf(snmpSession({ port: agent.port, community: "public", deadlineMs: 2000 }));
    expect(String((error as Error).message)).toContain("the socket refused the send");
    expect(agent.requests).toHaveLength(0);
    expect(since(from)).toEqual([{ type: "udp4", closed: true }]);
  });

  test("a probe nobody answers fails the connect and closes the socket", async () => {
    agent = await startFakeAgent(TREE, { silentOn: () => true });
    const from = opened.length;
    // The open's own short deadline bounds the probe's wait, the shorter of five seconds and what the open has left.
    const error = await failureOf(snmpSession({ port: agent.port, community: "public", deadlineMs: 300 }));
    expect(String((error as Error).message)).toContain("No SNMP agent answered");
    expect(since(from)).toEqual([{ type: "udp4", closed: true }]);
  });
});
