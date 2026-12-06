/**
 * The package's OPC UA transport (transport.ts): the library's TCP transport with its one socket opened through the
 * call's socket egress service, and a refusal of the service recorded on the dial, so the caller is handed the
 * service's own object in place of the library's wrapper of it.
 *
 * The transport is driven here against a plain TCP listener, which accepts the socket and never answers the HEL, so
 * each test reads what happened at the socket: which host the service was asked about, and whether a socket reached
 * the listener at all. The full handshake through the transport is the in-process server's
 * (tests/integration/opcua-server.test.ts).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type AddressInfo, createServer, type Server, Socket } from "node:net";
import type { OpcuaConnectionOptions } from "../../src/connection-options";
import { OPCUA_NO_EGRESS_SERVICE } from "../../src/egress";
import { OpcuaConfigError } from "../../src/errors";
import { type OpcuaLibraryBridge, openReadOnlySession } from "../../src/session";
import { readEndpointUrl } from "../../src/security";
import { endpointSocketTarget, OpcuaDial, OpcuaEgressTransport } from "../../src/transport";
import { handingEgress, loopbackEgress, passThroughEgress, throwingEgress } from "../helpers/egress";

/** A listener that records the sockets it accepts and signals the first one. */
interface Listener {
  readonly port: number;
  readonly accepted: Socket[];
  readonly first: Promise<Socket>;
  close(): Promise<void>;
}

const open: Listener[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((listener) => listener.close()));
});

async function listener(host = "127.0.0.1"): Promise<Listener> {
  const accepted: Socket[] = [];
  let signal: (socket: Socket) => void = () => undefined;
  const first = new Promise<Socket>((resolve) => {
    signal = resolve;
  });
  const server: Server = createServer((socket) => {
    accepted.push(socket);
    socket.on("error", () => undefined);
    signal(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const { port } = server.address() as AddressInfo;
  const opened: Listener = {
    port,
    accepted,
    first,
    close: async () => {
      for (const socket of accepted) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  open.push(opened);
  return opened;
}

/** Connects `transport` to `url` and resolves with what its callback was handed. */
function connected(transport: OpcuaEgressTransport, url: string): Promise<Error | undefined> {
  return new Promise((resolve) => transport.connect(url, (error) => resolve(error)));
}

describe("the egress transport", () => {
  test("every dial asks the call's egress service with the host as dialled", async () => {
    const egress = loopbackEgress();
    const target = await listener();
    const transport = new OpcuaEgressTransport(egress, new OpcuaDial());
    const answered = connected(transport, `opc.tcp://plc.example.invalid:${target.port}/path`);
    // The listener's own signal that a socket reached it, through the address the service's lookup answered.
    await target.first;
    expect(egress.asked).toEqual(["plc.example.invalid"]);
    expect(egress.resolved).toEqual(["plc.example.invalid"]);
    expect(target.accepted).toHaveLength(1);
    // The listener never answers the HEL; ending its side ends the dial.
    for (const socket of target.accepted) socket.destroy();
    const error = await answered;
    expect(error).toBeInstanceOf(Error);
    transport.dispose();
  });

  test("a literal the service refuses is refused before any socket, as the service's own object", async () => {
    const refusal = new Error(`egress refusal ${randomUUID()}`);
    const target = await listener();
    const dial = new OpcuaDial();
    const transport = new OpcuaEgressTransport(throwingEgress(refusal), dial);
    const error = await connected(transport, `opc.tcp://127.0.0.1:${target.port}/`);
    expect(error).toBe(refusal);
    expect(target.accepted).toEqual([]);
    // The library wraps a failed connect in a new Error of its own; the dial answers the refusal in its place.
    expect(dial.outcome(new Error("The connection may have been rejected by server"))).toBe(refusal);
    transport.dispose();
  });

  test("an address the answered lookup refuses reaches the caller as the service's own object, never the library's wrapper", async () => {
    const refusal = new Error(`egress refusal ${randomUUID()}`);
    const target = await listener();
    const dial = new OpcuaDial();
    const egress = handingEgress(refusal);
    const transport = new OpcuaEgressTransport(egress, dial);
    const error = await connected(transport, `opc.tcp://localhost:${target.port}/`);
    expect(error).toBe(refusal);
    expect(egress.resolved).toEqual(["localhost"]);
    expect(target.accepted).toEqual([]);
    const wrapper = new Error(`The connection may have been rejected by server, Err = (${refusal.message})`);
    expect(dial.outcome(wrapper)).toBe(refusal);
    // A dial no refusal stopped answers the library's own error.
    expect(new OpcuaDial().outcome(wrapper)).toBe(wrapper);
    transport.dispose();
  });

  /**
   * The dial records a socket that failed before it connected, so the library bridge can tell a server that was never
   * reached from a failure after the socket connected, without reading the library's text. The closed port is one the
   * operating system chose and released before the dial, on loopback, which the three CI runners refuse alike.
   */
  test("a socket that fails before it connects is recorded on its dial", async () => {
    const closed = await listener();
    const port = closed.port;
    await closed.close();
    const unreached = new OpcuaDial();
    const refused = new OpcuaEgressTransport(passThroughEgress(), unreached);
    expect(await connected(refused, `opc.tcp://127.0.0.1:${port}/p`)).toBeInstanceOf(Error);
    expect({ reached: unreached.reached, socketFailed: unreached.socketFailed }).toEqual({
      reached: true,
      socketFailed: true,
    });
    refused.dispose();

    // The control: a socket that connected and then ended is no such failure.
    const target = await listener();
    const connectedDial = new OpcuaDial();
    const transport = new OpcuaEgressTransport(passThroughEgress(), connectedDial);
    const answered = connected(transport, `opc.tcp://127.0.0.1:${target.port}/p`);
    await target.first;
    for (const socket of target.accepted) socket.destroy();
    expect(await answered).toBeInstanceOf(Error);
    expect({ reached: connectedDial.reached, socketFailed: connectedDial.socketFailed }).toEqual({
      reached: true,
      socketFailed: false,
    });
    transport.dispose();
  });

  /**
   * The port the reader typed is the port dialled, 80 included: the library's own URL reader drops 80 as the `http:`
   * default, and a transport that read the port there dialled 4840 instead. The socket's own connect is recorded and
   * answered with a failure, so the port is read from the call itself and no socket reaches the network: the error of a
   * refused connection names the port it dialled on Linux and macOS, but not on Windows.
   */
  test("a typed port of 80 is the port the transport dials", async () => {
    const transport = new OpcuaEgressTransport(loopbackEgress(), new OpcuaDial());
    const dialled: unknown[] = [];
    const connect = spyOn(Socket.prototype, "connect").mockImplementation(function (this: Socket, ...args: unknown[]) {
      // createConnection hands connect its normalized arguments, [options, listener], under Node and Bun alike.
      const [normalized] = args;
      dialled.push(Array.isArray(normalized) ? normalized[0] : normalized);
      queueMicrotask(() => this.destroy(new Error("not dialled in this test")));
      return this;
    });
    try {
      expect(await connected(transport, "opc.tcp://plc.example.invalid:80/p")).toBeInstanceOf(Error);
    } finally {
      connect.mockRestore();
    }
    expect(dialled).toEqual([expect.objectContaining({ host: "plc.example.invalid", port: 80 })]);
    transport.dispose();
  });

  test("the transport and the package's endpoint reader agree on the host and port of every spelling", () => {
    const spellings = [
      "opc.tcp://plc.example.invalid:80/p",
      "opc.tcp://plc.example.invalid:0080/p",
      "opc.tcp://plc.example.invalid/p",
      "opc.tcp://plc.example.invalid:4840/p",
      "opc.tcp://[::1]:4841/p",
      "opc.tcp://[::ffff:127.0.0.1]:4842/p",
      "opc.tcp://PLC.Example.invalid:443/p",
    ];
    for (const url of spellings) {
      const read = readEndpointUrl(url);
      const unbracketed = read.host.startsWith("[") ? read.host.slice(1, -1) : read.host;
      expect({ url, ...endpointSocketTarget(url) }).toEqual({ url, host: unbracketed, port: read.port });
    }
  });

  /**
   * The endpoint reader is the SDK's, the one Studio's open check reads the connection's host with, so a host name
   * outside ASCII, written or percent-escaped, is refused with its sentence before any socket exists, and the egress
   * service is never asked about it. Typed in its ASCII form, such a host dials as any other name.
   */
  test("a host outside ASCII, written or escaped, is refused with the reader's sentence before the egress service is asked", async () => {
    for (const host of ["b\u00fccher.example", "b%C3%BCcher.example", "\u4f8b\u3048.jp", "a%zz.example"]) {
      const egress = loopbackEgress();
      const transport = new OpcuaEgressTransport(egress, new OpcuaDial());
      const error = await connected(transport, `opc.tcp://${host}:4841/p`);
      expect({ host, refused: error instanceof OpcuaConfigError }).toEqual({ host, refused: true });
      expect(error?.message).toMatch(/^Invalid host: expected an endpoint URL|^Invalid host: expected a hostname/);
      expect(egress.asked).toEqual([]);
      transport.dispose();
    }
  });

  /**
   * An IPv6 literal is dialled as an address: the socket is handed it without the brackets the URL writes around it,
   * and the egress service is asked about the same spelling. It relies on the IPv6 loopback address, which the three CI
   * runners have; a runner without it fails this test by name.
   */
  test("an IPv6 literal endpoint is dialled without its brackets, and the egress service is asked the same spelling", async () => {
    const egress = passThroughEgress();
    const target = await listener("::1");
    const transport = new OpcuaEgressTransport(egress, new OpcuaDial());
    const answered = connected(transport, `opc.tcp://[::1]:${target.port}/p`);
    await target.first;
    expect(target.accepted).toHaveLength(1);
    expect(egress.asked).toEqual(["::1"]);
    for (const socket of target.accepted) socket.destroy();
    expect(await answered).toBeInstanceOf(Error);
    transport.dispose();
  });

  test("a protocol other than opc.tcp is refused by name", async () => {
    const egress = loopbackEgress();
    const transport = new OpcuaEgressTransport(egress, new OpcuaDial());
    const error = await connected(transport, "fake://plc.example.invalid:4840/");
    expect(error?.message).toBe("The OPC UA transport dials opc.tcp: only, and this endpoint names fake:.");
    expect(egress.asked).toEqual([]);
    transport.dispose();
  });
});

describe("an open and its egress service", () => {
  test("an open without an egress service is refused by name before any client is built", async () => {
    const asked: string[] = [];
    const bridge = new Proxy({} as OpcuaLibraryBridge, {
      get: (_target, member) => () => {
        asked.push(String(member));
        throw new Error("the bridge was asked for something");
      },
    });
    const options: OpcuaConnectionOptions = {
      endpointUrl: "opc.tcp://127.0.0.1:4840/",
      host: "127.0.0.1",
      port: 4840,
      mode: "None",
      identity: "anonymous",
      pkiRoot: "/app/data/opcua-pki",
      tunnelled: false,
    };
    const refused = await openReadOnlySession(bridge, options).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect((refused as OpcuaConfigError).kind).toBe("config");
    expect((refused as Error).message).toBe(OPCUA_NO_EGRESS_SERVICE);
    // Not GetEndpoints, not a session: no client exists, so no socket can.
    expect(asked).toEqual([]);
  });
});
