/**
 * The dial's egress: a socket is opened only through the lookup the call's egress service answers for the host it
 * dials, and a refusal of that service reaches the caller as the very object the service raised.
 *
 * Studio's host hands every call a socket egress service whose `lookup(host)` throws its refusal for an address literal
 * its rule refuses and otherwise answers the lookup the socket dials through; the rule itself is Studio's and is held by
 * Studio's own tests (the legacy dial asked that same rule with link-local always refused, as the host's service does).
 * Here the service is a stand-in that records what it is asked and answers as each case needs, and a loopback listener
 * counts what reached it, so every case runs on this machine.
 *
 * A socket calls its `lookup` for a name and never for an address literal, since the runtime checks the host for an
 * address before any lookup (measured on Node 24 and Bun 1.4 by the egress service's own change; the check is the
 * runtime's JavaScript, the same on every platform).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { lookup as dnsLookup } from "node:dns";
import { runModbusAgentRead } from "../../src/agent-read";
import { dialModbus } from "../../src/client";
import { parseRegisterMap } from "../../src/register-map";
import { callContext, opened, query, refusalOf, rejection } from "../helpers/served";
import { fakeModbusDevice } from "../helpers/fake-device";
import { acceptCount } from "../helpers/accepts";
import { ModbusDevicePacer } from "../../src/agent-pacing";
import { ModbusConfigError } from "../../src/errors";

const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

/**
 * A loopback listener that closes every connection it accepts, counting them. A dial settles when the client's socket
 * connects, before the listener's connection callback has run on some platforms, so a case that says a dial reached it
 * waits on `reached(n)`; a case that says none did reads `accepted()` as it stands.
 */
async function listener(): Promise<{
  readonly port: number;
  readonly accepted: () => number;
  readonly reached: (n: number) => Promise<void>;
}> {
  const accepts = acceptCount();
  const server = createServer((socket: Socket) => {
    accepts.accept();
    socket.on("error", () => {});
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, accepted: accepts.count, reached: accepts.reached };
}

/** A stand-in egress service: it records each host it is asked for and answers `answer(host)`. */
function service(answer: (host: string) => LookupFunction): {
  readonly lookup: (host: string) => LookupFunction;
  readonly asked: string[];
} {
  const asked: string[] = [];
  return {
    lookup: (host) => {
      asked.push(host);
      return answer(host);
    },
    asked,
  };
}

/** A lookup that answers 127.0.0.1 for whatever name it is handed, recording each name. */
function loopbackLookup(called: string[]): LookupFunction {
  return (hostname, options, callback) => {
    called.push(hostname);
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };
}

/** What a dial settles as: the value it rejected with, or "opened" after destroying the socket it opened. */
async function settled(dial: Promise<{ destroy(): unknown }>): Promise<unknown> {
  try {
    (await dial).destroy();
    return "opened";
  } catch (error) {
    return error;
  }
}

/** Throwaway TLS material: the dial is refused or reset at the handshake, which is after the lookup it is about. */
const TLS = { rejectUnauthorized: true, identity: "pinned.test" } as const;

describe("the dial's egress service", () => {
  test("a context without the egress service is refused before any socket", async () => {
    const { port, accepted } = await listener();
    const error = await settled(dialModbus({ host: "127.0.0.1", port }));
    expect(error).toBeInstanceOf(ModbusConfigError);
    expect((error as Error).message).toBe(
      "This connection was handed no egress service, so the device is not dialled: Studio's host hands one on every call.",
    );
    expect(accepted()).toBe(0);
  });

  test("every dial uses the lookup the service answered for its host", async () => {
    for (const tls of [undefined, TLS]) {
      const { port, accepted, reached } = await listener();
      const called: string[] = [];
      const egress = service(() => loopbackLookup(called));
      await settled(dialModbus({ host: "pinned.test", port, lookup: egress.lookup, ...(tls ? { tls } : {}) }));
      await reached(1);
      // `pinned.test` is a name no resolver knows, so reaching the listener by it proves the socket dialled the
      // address the service's lookup answered.
      expect({ tls: tls !== undefined, asked: egress.asked, called, accepted: accepted() }).toEqual({
        tls: tls !== undefined,
        asked: ["pinned.test"],
        called: ["pinned.test"],
        accepted: 1,
      });
    }
  });

  test("a refusal the service throws is passed on as the very object, before any socket", async () => {
    for (const tls of [undefined, TLS]) {
      const { port, accepted } = await listener();
      const thrown = new Error(randomUUID());
      const refusing = service(() => {
        throw thrown;
      });
      const error = await settled(
        dialModbus({ host: "127.0.0.1", port, lookup: refusing.lookup, ...(tls ? { tls } : {}) }),
      );
      expect(error).toBe(thrown);
      expect(accepted()).toBe(0);
    }
  });

  test("a refusal the answered lookup hands the socket reaches the caller as the very object", async () => {
    for (const tls of [undefined, TLS]) {
      const { port, accepted } = await listener();
      // Core's refusal carries a string `code` of its own, which the socket boundary would otherwise read as a
      // socket error's and word as an unreachable device.
      const answered = Object.assign(new Error(randomUUID()), { code: "CONFIG_ERROR" });
      const through = service(() => (_hostname, _options, callback) => callback(answered, "", 0));
      const error = await settled(
        dialModbus({ host: "pinned.test", port, lookup: through.lookup, ...(tls ? { tls } : {}) }),
      );
      expect(error).toBe(answered);
      expect(accepted()).toBe(0);
    }
  });

  test("a name no resolver answers is a device that could not be reached, not a refusal of the service", async () => {
    // The resolver's own error, which Studio's checked lookup hands on as the resolver gave it, carries
    // `syscall: "getaddrinfo"`; it is worded as the connection's failure, as the legacy dial worded it.
    const unresolved = Object.assign(new Error("getaddrinfo ENOTFOUND pinned.test"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
    });
    const through = service(() => (_hostname, _options, callback) => callback(unresolved, "", 0));
    const error = await settled(dialModbus({ host: "pinned.test", port: 502, lookup: through.lookup }));
    expect(error).not.toBe(unresolved);
    expect((error as Error).message).toBe(
      "The connection to pinned.test:502 failed: getaddrinfo ENOTFOUND pinned.test",
    );
  });
});

describe("the record's egress", () => {
  const MAP = JSON.stringify([{ name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16" }]);

  /** A service that refuses every host it is asked for with `refusal`, after `allowed` hosts it lets through. */
  function refusingAfter(allowed: number, refusal: Error): SocketEgress {
    let asked = 0;
    return {
      lookup: () => {
        asked += 1;
        if (asked > allowed) throw refusal;
        return dnsLookup as unknown as LookupFunction;
      },
    };
  }

  test("an open handed no egress service is refused by name, and the device sees no connection", async () => {
    const device = await fakeModbusDevice();
    try {
      const error = await rejection(opened({ port: device.port, registerMap: MAP, socketEgress: null }));
      expect(refusalOf(error)).toEqual({
        kind: "config",
        message:
          "This connection was handed no egress service, so the device is not dialled: Studio's host hands one on every call.",
      });
      expect(device.connections).toHaveLength(0);
    } finally {
      await device.close();
    }
  });

  test("a refusal the service throws reaches the caller as the very object, on the editor, health, open and agent paths", async () => {
    const device = await fakeModbusDevice({ holding: [230] });
    try {
      // The open: the service refuses the open's own dial.
      const atOpen = new Error(randomUUID());
      expect(
        await rejection(opened({ port: device.port, registerMap: MAP, socketEgress: refusingAfter(0, atOpen) })),
      ).toBe(atOpen);
      // The editor's read and health: the open is let through, and the call's own service refuses.
      const { provider, handle } = await opened({ port: device.port, registerMap: MAP });
      const atRead = new Error(randomUUID());
      const refusing = {
        lookup: () => {
          throw atRead;
        },
      } satisfies SocketEgress;
      expect(
        await rejection(
          provider.console.execute(
            handle,
            { statement: '{"read":["volts"]}', page: { unlimited: true } },
            callContext(60_000, refusing),
          ),
        ),
      ).toBe(atRead);
      expect(await rejection(provider.health(handle, callContext(60_000, refusing)))).toBe(atRead);
      // The agent's read, at the read itself, handed a run allowance; the record hands it the call's own
      // (tests/integration/agent-provider.test.ts).
      const atAgent = new Error(randomUUID());
      const agent = await runModbusAgentRead(
        {
          plan: { kind: "points", names: ["volts"] },
          map: parseRegisterMap(MAP),
          endpoint: {
            host: "127.0.0.1",
            port: device.port,
            lookup: () => {
              throw atAgent;
            },
          },
          unitId: 1,
          budget: {
            maxResultRows: 10,
            maxResultBytes: 10_000,
            statementTimeoutMs: 5_000,
            readAllowance: { spent: () => 0, charge: () => undefined },
          },
          startedAt: performance.now(),
        },
        { dial: dialModbus, pacer: new ModbusDevicePacer() },
      ).catch((error: unknown) => error);
      expect(agent).toBe(atAgent);
      // Only the open let through reached the device.
      await device.accepted(1);
      expect(device.connections).toHaveLength(1);
      expect(await query(provider, handle, '{"read":["volts"]}')).toMatchObject({ rows: [{ value: 230 }] });
    } finally {
      await device.close();
    }
  });
});
