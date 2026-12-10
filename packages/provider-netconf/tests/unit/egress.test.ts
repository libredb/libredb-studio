/**
 * The one socket the package opens dials through the call's egress service (src/egress.ts, src/dial.ts): a call
 * without the service dials nothing, the service is asked once for the host exactly as the socket is handed it, the
 * socket dials through the lookup it answered, and the service's refusal, thrown or handed to the socket, reaches the
 * caller as the very object before any SSH byte.
 *
 * The service's rule is Studio's and is held by Studio's own tests; the stand-ins here (tests/helpers/egress.ts) decide
 * nothing. The socket cases dial a TCP listener bound on 127.0.0.1 that counts what it accepts, which binds and accepts
 * alike on Linux, macOS and Windows. Every fabricated password is generated per run.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { readConnection } from "../../src/connection-options";
import { type DialServices, dialNetconf, type SocketPort, type SshPort } from "../../src/dial";
import { egressLookup, NETCONF_NO_EGRESS_SERVICE } from "../../src/egress";
import { fingerprintOf } from "../../src/hostkey";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { nodeSocketPort } from "../../src/node-ports";
import { openNetconfSession } from "../../src/open";
import { recordingEgress, refusingEgress } from "../helpers/egress";
import { manualCall, untimed } from "../helpers/time";

const PIN = fingerprintOf(Buffer.from("the device's host key"));

/** An ssh port that records each connect and never completes a handshake. */
function silentSsh(): SshPort & { readonly connects: unknown[] } {
  const connects: unknown[] = [];
  return {
    connects,
    connect: (options) => {
      connects.push(options);
      return { onReady: () => {}, onError: () => {}, subsystem: () => {}, end: () => {} };
    },
  };
}

/** A socket port that records each connect and answers a connected socket at once. */
function recordingSocket(): SocketPort & { readonly dialled: { host: string; noDelay: boolean }[] } {
  const dialled: { host: string; noDelay: boolean }[] = [];
  return {
    dialled,
    connect: async (options) => {
      dialled.push({ host: options.host, noDelay: options.noDelay });
      return { sock: { socket: true }, destroy: () => {} };
    },
  };
}

const services = (egress: DialServices["egress"]): DialServices => ({ egress, time: untimed(), readyMs: 5000 });

/** The error `promise` rejects with, settled before it is read. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => {
      throw new Error("the dial was expected to fail, and it succeeded");
    },
    (error: unknown) => error,
  );
}

let listener: Server;
let listenerPort = 0;
let accepted = 0;
const open: Socket[] = [];

beforeAll(async () => {
  listener = createServer((socket) => {
    accepted += 1;
    open.push(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  listenerPort = (listener.address() as { port: number }).port;
});

afterAll(() => {
  for (const socket of open) socket.destroy();
  listener.close();
});

describe("the call's egress service", () => {
  test("a context without the egress service is refused before any socket", async () => {
    const ssh = silentSsh();
    const socket = recordingSocket();
    const config = {
      host: "192.0.2.10",
      port: 830,
      username: "ro-key",
      hostKeyFingerprint: PIN,
      password: randomUUID(),
    };
    const caught = await failureOf(dialNetconf(config, services(undefined), ssh, socket));
    expect(caught).toBeInstanceOf(DatabaseConfigError);
    expect((caught as Error).message).toBe(NETCONF_NO_EGRESS_SERVICE);
    expect(socket.dialled).toEqual([]);
    expect(ssh.connects).toEqual([]);
  });

  test("the service is asked once for the host without its brackets", async () => {
    const egress = recordingEgress();
    const socket = recordingSocket();
    const connection = readConnection({
      connection: { host: "[2001:db8::7]", user: "ro-key", password: randomUUID(), hostKeyFingerprint: PIN },
    });
    // The handshake never completes and no timer of this call ever fires, so the dial is left waiting.
    void openNetconfSession(connection, { egress, time: manualCall(60_000).time }, { ssh: silentSsh(), socket }).catch(
      () => {},
    );
    await Promise.resolve();
    expect(egress.asked).toEqual(["2001:db8::7"]);
    // The socket is handed the same spelling the service checked.
    expect(socket.dialled).toEqual([{ host: "2001:db8::7", noDelay: true }]);
  });

  test("the socket dials through the service's lookup with Nagle off", async () => {
    const egress = recordingEgress();
    const before = accepted;
    const handle = await nodeSocketPort.connect(
      { host: "localhost", port: listenerPort, noDelay: true, lookup: egressLookup(egress, "localhost") },
      new AbortController().signal,
    );
    // The name was resolved by the lookup the service answered, and by nothing else.
    expect(egress.asked).toEqual(["localhost"]);
    expect(egress.looked).toEqual(["localhost"]);
    expect((handle.sock as Socket).remotePort).toBe(listenerPort);
    handle.destroy();
    await new Promise<void>((resolve) => {
      const wait = (): void => {
        if (accepted > before) resolve();
        else setImmediate(wait);
      };
      wait();
    });
    // The dial hands the socket port Nagle off, always.
    const socket = recordingSocket();
    const config = {
      host: "192.0.2.10",
      port: 830,
      username: "ro-key",
      hostKeyFingerprint: PIN,
      password: randomUUID(),
    };
    const waiting = { ...services(recordingEgress()), time: manualCall(60_000).time };
    void dialNetconf(config, waiting, silentSsh(), socket).catch(() => {});
    await Promise.resolve();
    expect(socket.dialled).toEqual([{ host: "192.0.2.10", noDelay: true }]);
  });

  test("a refusal the service throws reaches the caller as the very object, before any socket", async () => {
    const refusal = new Error("Studio's own refusal of this address.");
    const egress = refusingEgress(refusal, "literal");
    const ssh = silentSsh();
    const socket = recordingSocket();
    const connection = readConnection({
      connection: { host: "169.254.169.254", user: "ro-key", password: randomUUID(), hostKeyFingerprint: PIN },
    });
    const caught = await failureOf(openNetconfSession(connection, { egress, time: untimed() }, { ssh, socket }));
    expect(caught).toBe(refusal);
    expect(egress.asked).toEqual(["169.254.169.254"]);
    expect(socket.dialled).toEqual([]);
    expect(ssh.connects).toEqual([]);
  });

  test("a refusal the lookup hands the socket reaches the caller as the very object, before any SSH byte", async () => {
    const refusal = new Error("Studio's own refusal of the address this name resolved to.");
    const egress = refusingEgress(refusal, "resolved");
    const ssh = silentSsh();
    const before = accepted;
    // A name, so the socket asks the lookup: a socket handed an address literal connects without calling it.
    const connection = readConnection({
      connection: {
        host: "device.example",
        port: listenerPort,
        user: "ro-key",
        password: randomUUID(),
        hostKeyFingerprint: PIN,
      },
    });
    const caught = await failureOf(
      openNetconfSession(connection, { egress, time: untimed() }, { ssh, socket: nodeSocketPort }),
    );
    expect(caught).toBe(refusal);
    expect(ssh.connects).toEqual([]);
    expect(accepted).toBe(before);
  });

  test("a name the resolver cannot answer is the legacy unreachable sentence, naming the target", async () => {
    const unresolved = Object.assign(new Error("getaddrinfo ENOTFOUND device.invalid"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname: "device.invalid",
    });
    const egress = {
      lookup: () =>
        ((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
          queueMicrotask(() => callback(unresolved))) as never,
    };
    const ssh = silentSsh();
    const connection = readConnection({
      connection: { host: "device.invalid", user: "ro-key", password: randomUUID(), hostKeyFingerprint: PIN },
    });
    const caught = await failureOf(
      openNetconfSession(connection, { egress, time: untimed() }, { ssh, socket: nodeSocketPort }),
    );
    expect(caught).toBeInstanceOf(ConnectionError);
    expect((caught as Error).message).toBe("device.invalid:830: the device could not be reached (ENOTFOUND)");
    expect(ssh.connects).toEqual([]);
  });
});
