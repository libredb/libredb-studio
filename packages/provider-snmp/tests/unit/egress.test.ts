/**
 * The agent's address: a socket is connected only to the literal the call's egress service answers for the host, and
 * a refusal of that service reaches the caller as the very object the service raised.
 *
 * Studio's host hands every call a socket egress service whose `lookup(host)` throws its refusal for an address literal
 * its rule refuses and otherwise answers a lookup that checks every address of a name; the rule itself is Studio's and
 * is held by Studio's own tests. Here the service is a stand-in that records what it is asked and answers as each case
 * needs, and a loopback UDP listener counts what reached it, so every case runs on this machine: a UDP socket bound on
 * 127.0.0.1 or ::1 binds and receives alike on Linux, macOS and Windows.
 *
 * Its own file, because `node:dgram` is replaced for the whole process here (`mock.module`), and the runner gives each
 * file a process of its own. The stub hands out real sockets and records the arguments each was created and connected
 * with, so a case reads that the package's socket has no lookup of its own and is connected to the answered literal.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { Socket, SocketType } from "node:dgram";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { answering, handingBack, standInService } from "../helpers/egress";

const realDgram = { ...(await import("node:dgram")) };

/** Every socket the package created since the file started: the arguments of its creation and of its connect. */
const created: { readonly args: unknown[]; connected?: unknown[] }[] = [];
/** Sockets the listeners below made, which are the test's own and are not recorded. */
let listening = false;

mock.module("node:dgram", () => ({
  ...realDgram,
  createSocket: (...args: unknown[]) => {
    const socket = (realDgram.createSocket as (...a: unknown[]) => Socket)(...args);
    if (listening) return socket;
    const entry: { readonly args: unknown[]; connected?: unknown[] } = { args };
    const connect = socket.connect.bind(socket) as (...a: unknown[]) => void;
    socket.connect = ((...connectArgs: unknown[]) => {
      entry.connected = connectArgs.filter((arg) => typeof arg !== "function");
      return connect(...connectArgs);
    }) as Socket["connect"];
    created.push(entry);
    return socket;
  },
}));

const { openExchange, resolveTarget, SnmpTransportError, SnmpUnresolvedError } = await import("../../src/client");
const { toThrown } = await import("../../src/kinds");
const { SNMP_NO_EGRESS_SERVICE } = await import("../../src/egress");
const { DatabaseConfigError } = await import("../../src/kinds");
const { startFakeAgent, text } = await import("../helpers/fake-agent");
const { PDU_GET } = await import("../../src/valve");

type FakeAgent = Awaited<ReturnType<typeof startFakeAgent>>;

const SYS_DESCR = [1, 3, 6, 1, 2, 1, 1, 1, 0];
const TREE = new Map([["1.3.6.1.2.1.1.1.0", text("an agent reached through the service")]]);

let agent: FakeAgent | undefined;
let exchange: { close: () => void } | undefined;
const listeners: Socket[] = [];

afterEach(() => {
  exchange?.close();
  exchange = undefined;
  agent?.close();
  agent = undefined;
  for (const socket of listeners.splice(0)) socket.close();
});

/** A fake agent started outside the record, so its own socket is not one the package created. */
async function startAgent(options?: { address?: "127.0.0.1" | "::1" }): Promise<FakeAgent> {
  listening = true;
  try {
    return await startFakeAgent(TREE, options);
  } finally {
    listening = false;
  }
}

/** A UDP listener on 127.0.0.1 that counts the datagrams that reach it. */
async function countingListener(): Promise<{ readonly port: number; readonly received: () => number }> {
  listening = true;
  let received = 0;
  const socket = realDgram.createSocket("udp4");
  listening = false;
  listeners.push(socket);
  socket.on("message", () => {
    received += 1;
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  return { port: (socket.address() as { port: number }).port, received: () => received };
}

/** What `run` settles as: the value it rejected with, or "resolved". */
async function settled(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
    return "resolved";
  } catch (error) {
    return error;
  }
}

describe("the agent's address comes from the call's egress service", () => {
  test("a context without the egress service is refused before any socket", async () => {
    const listener = await countingListener();
    const before = created.length;
    const failure = await settled(resolveTarget("127.0.0.1", listener.port, undefined));
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as InstanceType<typeof DatabaseConfigError>).kind).toBe("config");
    expect((failure as Error).message).toBe(SNMP_NO_EGRESS_SERVICE);
    expect(created.length).toBe(before);
    expect(listener.received()).toBe(0);
  });

  test("the service is asked once for the host without its brackets", async () => {
    const called: string[] = [];
    const service = standInService(() => answering("::1", 6, called));
    expect(await resolveTarget("[::1]", 161, service.lookup)).toEqual({
      address: "::1",
      port: 161,
      asked: "[::1]",
      family: 6,
    });
    expect(service.asked).toEqual(["::1"]);
    expect(called).toEqual(["::1"]);

    const named = standInService(() => answering("127.0.0.1", 4));
    await resolveTarget("agent.example", 161, named.lookup);
    expect(named.asked).toEqual(["agent.example"]);
  });

  test("the socket is created with no lookup of its own and connected to the literal the service answered, of that literal's family", async () => {
    for (const [address, family, type] of [
      ["127.0.0.1", 4, "udp4"],
      ["::1", 6, "udp6"],
    ] as const) {
      agent = await startAgent({ address });
      const service = standInService(() => answering(address, family));
      const before = created.length;
      const target = await resolveTarget("agent.example", agent.port, service.lookup);
      const opened = await openExchange({ target, community: "public", deadlineMs: 2000 });
      exchange = opened;
      const answer = await opened.send(PDU_GET, 7, [SYS_DESCR]);
      expect(answer).toMatchObject({ requestId: 7 });
      // One socket: created with its type alone, so no lookup option, and connected to the answered literal.
      expect(created.slice(before)).toEqual([{ args: [type satisfies SocketType], connected: [agent.port, address] }]);
      expect(agent.requests).toHaveLength(1);
      opened.close();
      exchange = undefined;
      agent.close();
      agent = undefined;
    }
  });

  test("a refusal the service throws reaches the caller as the very object, before any socket", async () => {
    // The refusal Studio's rule raises for a literal it refuses, here a stand-in of its own class and code.
    const refusal = Object.assign(new Error("The host is blocked by Studio's egress rule."), { code: "EGRESS" });
    const listener = await countingListener();
    const before = created.length;
    const service = standInService(() => {
      throw refusal;
    });
    const failure = await settled(resolveTarget("127.0.0.1", listener.port, service.lookup));
    expect(failure).toBe(refusal);
    expect(service.asked).toEqual(["127.0.0.1"]);
    expect(created.length).toBe(before);
    expect(listener.received()).toBe(0);
  });

  test("a refusal the answered lookup hands back reaches the caller as the very object, before any socket", async () => {
    // The service's refusal of a name whose answers its rule refuses, handed to the lookup's callback. It carries a
    // code of its own, as core's refusal does, so only identity tells it from a resolver's error.
    const refusal = Object.assign(new Error("The name answered an address Studio's egress rule blocks."), {
      code: "EGRESS",
    });
    const before = created.length;
    const service = standInService(() => handingBack(refusal));
    const failure = await settled(resolveTarget("agent.example", 161, service.lookup));
    expect(failure).toBe(refusal);
    expect(created.length).toBe(before);
  });

  test("a name the resolver cannot answer is the legacy sentence, naming the host asked, and nothing was sent", async () => {
    const resolverError = Object.assign(new Error("getaddrinfo ENOTFOUND agent.invalid"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
    });
    const service = standInService(() => handingBack(resolverError));
    const failure = await settled(resolveTarget("[agent.invalid]", 161, service.lookup));
    // The host's service marks the resolver's failure not-sent, and the record keeps that: no datagram left.
    expect(failure).toBeInstanceOf(SnmpUnresolvedError);
    expect((failure as Error).message).toBe("`[agent.invalid]` did not resolve: ENOTFOUND");
    expect((failure as InstanceType<typeof SnmpUnresolvedError>).kind).toBe("refused-before-send");
    expect((toThrown(failure) as Record<symbol, unknown>)[PROVIDER_ERROR_KEY]).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
    });
  });

  test("an answer that is not an address literal is refused as the service's defect", async () => {
    const before = created.length;
    for (const [address, family] of [
      ["agent.example", 4],
      ["127.0.0.1", 6],
      ["::1", 4],
      ["127.0.0.1", 0],
    ] as const) {
      const failure = await settled(
        resolveTarget("agent.example", 161, standInService(() => answering(address, family)).lookup),
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(DatabaseConfigError);
      expect(failure).not.toBeInstanceOf(SnmpTransportError);
      expect((failure as Error).message).toBe(
        "The call's egress service answered a lookup with something that is not an IPv4 or IPv6 address literal of the family it named, which is a defect of the service: nothing was sent.",
      );
    }
    expect(created.length).toBe(before);
  });
});
