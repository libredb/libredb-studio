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
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import type { OpcuaConnectionOptions } from "../../src/connection-options";
import { OPCUA_NO_EGRESS_SERVICE } from "../../src/egress";
import { OpcuaConfigError } from "../../src/errors";
import { type OpcuaLibraryBridge, openReadOnlySession } from "../../src/session";
import { OpcuaDial, OpcuaEgressTransport } from "../../src/transport";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";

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

async function listener(): Promise<Listener> {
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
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
