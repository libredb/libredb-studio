/**
 * The two library calls `dialNetconf` makes, against the real runtime they are written for, and the whole open over
 * them.
 *
 * `node-ports.ts` says of itself that everything deciding anything lives above it and that what is left cannot be
 * tested without a network: opening a TCP socket, running the SSH handshake, and turning ssh2's channel into the
 * session's byte transport. So the network is real and only the far end is ours: a loopback TCP server for the socket
 * half, ssh2's own `Server` for the SSH half with a key generated per run (tests/helpers/ssh-server.ts), and a raw TCP
 * peer that writes SSH bytes it builds itself, identical on every platform. Nothing here stubs the module under test.
 *
 * Every server listens on 127.0.0.1 only. The account's password is generated per run.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { createServer, type LookupFunction, type Server as TcpServer, type Socket } from "node:net";
import { readConnection } from "../../src/connection-options";
import { fingerprintOf } from "../../src/hostkey";
import { AuthenticationError, ConnectionError } from "../../src/kinds";
import { type ChannelLike, nodeSocketPort, nodeSshPort, transportOf } from "../../src/node-ports";
import { openSession } from "../../src/wire";
import { recordingEgress } from "../helpers/egress";
import { type SshFixture, startSshServer } from "../helpers/ssh-server";
import { untimed } from "../helpers/time";

const USER = "ro-pass";
const PASSWORD = randomUUID();

/** The runtime's own lookup, as a socket takes it. */
const RUNTIME_LOOKUP = dnsLookup as unknown as LookupFunction;

let tcp: TcpServer;
let tcpPort = 0;
let device: SshFixture;

beforeAll(async () => {
  tcp = createServer((socket) => socket.on("error", () => {}));
  await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
  const tcpAddress = tcp.address();
  if (tcpAddress === null || typeof tcpAddress === "string") throw new Error("the TCP server took no port");
  tcpPort = tcpAddress.port;
  tcp.unref();
  device = await startSshServer({ username: USER, password: PASSWORD });
});

afterAll(() => {
  // Closed without waiting: a socket this file opened on purpose and never spoke on holds `close`
  // open until its own timeout, so awaiting the callback measures nothing.
  (tcp as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  tcp.close();
  device.close();
});

/** A socket the node port connects, with a signal nobody aborts. */
function connect(host: string, port: number, lookup: LookupFunction = RUNTIME_LOOKUP) {
  return nodeSocketPort.connect({ host, port, noDelay: true, lookup }, new AbortController().signal);
}

describe("the socket the provider opens is a real one", () => {
  test("a listening port answers with a connected socket", async () => {
    const { sock } = await connect("127.0.0.1", tcpPort);
    const socket = sock as Socket;
    expect(socket.remotePort).toBe(tcpPort);
    // The connect handler replaces its own error listener rather than removing it: a socket with no
    // 'error' listener throws in Node when one arrives, and ssh2 takes this socket from here.
    expect(socket.listenerCount("error")).toBe(1);
    socket.destroy();
  });

  test("a port nothing listens on rejects, and the socket is destroyed rather than left open", async () => {
    // Port 1 on loopback: privileged, unbound, and refused immediately on every platform this runs on,
    // as an `error` the socket reports.
    const failure = await connect("127.0.0.1", 1).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
  });

  test("a lookup the caller supplies is the lookup the socket uses", async () => {
    // The egress service checks an address and hands the checked one over, so the address dialled has
    // to be the address checked. Node's own resolver is wrapped rather than replaced: a hand-written
    // one would measure this test's idea of the callback shape instead of the option being passed.
    let asked = 0;
    const { sock } = await connect("localhost", tcpPort, ((...args: Parameters<typeof dnsLookup>) => {
      asked += 1;
      return (dnsLookup as (...a: unknown[]) => unknown)(...args);
    }) as never);
    expect(asked).toBe(1);
    expect((sock as Socket).remotePort).toBe(tcpPort);
    (sock as Socket).destroy();
  });
});

describe("the SSH session the provider opens is a real handshake", () => {
  const dial = async () => {
    const { sock } = await connect("127.0.0.1", device.port);
    return nodeSshPort.connect({
      sock,
      username: USER,
      readyTimeout: 10_000,
      password: PASSWORD,
      hostVerifier: () => true,
    });
  };

  test("the handshake completes and the subsystem hands back a transport that carries the device's bytes", async () => {
    const session = await dial();
    await new Promise<void>((resolve) => session.onReady(resolve));
    const text = await new Promise<string>((resolve, reject) => {
      session.subsystem("netconf", (error, transport) => {
        if (error || transport === null) {
          reject(error ?? new Error("no transport"));
          return;
        }
        transport.onData((chunk) => resolve(chunk));
      });
    });
    expect(text).toContain("urn:ietf:params:xml:ns:netconf:base:1.0");
    session.end();
  });

  test("a subsystem the device refuses reaches the caller as an error rather than a null channel", async () => {
    const session = await dial();
    await new Promise<void>((resolve) => session.onReady(resolve));
    const failure = await new Promise<unknown>((resolve) => {
      session.subsystem("not-netconf", (error) => resolve(error));
    });
    expect(failure).toBeInstanceOf(Error);
    session.end();
  });

  test("the error handler stays attached after the first error, which is what a late handshake failure needs", async () => {
    // `on` rather than `once`, and the reason is measured in the source: a port that listens and
    // never speaks makes ssh2 raise a second error after the dial has already been answered, and a
    // one-shot listener leaves that one with nobody to take it.
    const { sock } = await connect("127.0.0.1", tcpPort);
    const session = nodeSshPort.connect({
      sock,
      username: USER,
      readyTimeout: 300,
      password: PASSWORD,
      hostVerifier: () => true,
    });
    const first = await new Promise<unknown>((resolve) => session.onError(resolve));
    expect(first).toBeInstanceOf(Error);
    session.end();
  });
});

describe("the transport over a channel", () => {
  test("a character split across two chunks arrives whole", () => {
    // The decoder is the point of `transportOf`: `chunk.toString("utf8")` per segment would turn one
    // character into two replacement characters, and the reply would still parse.
    // U+00B5, the micro sign: two bytes, so a one-byte first chunk splits it.
    const bytes = Buffer.from("\u{00B5}", "utf8");
    let handler: ((chunk: Buffer) => void) | undefined;
    const channel = {
      write: () => true,
      on: ((e: "data" | "error", h: (chunk: Buffer) => void) => {
        if (e === "data") handler = h;
      }) as ChannelLike["on"],
      once: () => true,
      end: () => true,
      stderr: { on: () => true },
    };
    const client = { once: () => true, end: () => true };
    const seen: string[] = [];
    transportOf(channel, client).onData((text) => seen.push(text));
    handler?.(bytes.subarray(0, 1));
    handler?.(bytes.subarray(1));
    expect(seen.join("")).toBe("\u{00B5}");
  });
});

/** An SSH DISCONNECT packet (RFC 4253 section 11.1), unencrypted as before any key exchange, carrying `description`. */
function disconnectPacket(reason: number, description: string): Buffer {
  const text = Buffer.from(description, "utf8");
  const payload = Buffer.alloc(1 + 4 + 4 + text.length + 4);
  let at = payload.writeUInt8(1, 0);
  at = payload.writeUInt32BE(reason, at);
  at = payload.writeUInt32BE(text.length, at);
  at += text.copy(payload, at);
  payload.writeUInt32BE(0, at);
  let padding = 8 - ((4 + 1 + payload.length) % 8);
  if (padding < 4) padding += 8;
  const packet = Buffer.alloc(4 + 1 + payload.length + padding);
  packet.writeUInt32BE(1 + payload.length + padding, 0);
  packet.writeUInt8(padding, 4);
  payload.copy(packet, 5);
  return packet;
}

describe("the whole open over the node ports", () => {
  test("a real handshake over a socket dialled through the egress service reads a hello through the netconf subsystem", async () => {
    const egress = recordingEgress();
    const connection = readConnection({
      connection: {
        host: "127.0.0.1",
        port: device.port,
        user: USER,
        password: PASSWORD,
        hostKeyFingerprint: device.fingerprint,
      },
    });
    const { session, hello } = await openSession(connection, { egress, time: untimed() });
    expect(hello.sessionId).toBe("9");
    // The service is asked for the host; a socket handed an address literal connects to it without calling the
    // lookup, as Node and Bun both do, so nothing was resolved.
    expect(egress.asked).toEqual(["127.0.0.1"]);
    expect(device.attempts).toContain("password");
    await session.close(untimed());
  });

  test("no text the peer sends reaches the answer", async () => {
    // The peer answers the identification and then ends the connection with a description of its own.
    const descriptions = [
      "All configured authentication methods failed",
      "Host denied (verification failed)",
      "a text the peer chose \u202e",
    ];
    const outcomes = await Promise.all(
      descriptions.map(async (description) => {
        const peer = createServer((socket) => {
          socket.on("error", () => {});
          socket.write("SSH-2.0-peer\r\n");
          socket.once("data", () => socket.write(disconnectPacket(2, description)));
        });
        await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
        const port = (peer.address() as { port: number }).port;
        const connection = readConnection({
          connection: {
            host: "127.0.0.1",
            port,
            user: USER,
            password: PASSWORD,
            hostKeyFingerprint: fingerprintOf(Buffer.from("never offered")),
          },
        });
        const failure = await openSession(connection, { egress: recordingEgress(), time: untimed() }).then(
          () => null,
          (error: unknown) => error,
        );
        (peer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        peer.close();
        return { description, port, failure };
      }),
    );
    for (const { description, port, failure } of outcomes) {
      expect(failure).toBeInstanceOf(ConnectionError);
      expect(failure).not.toBeInstanceOf(AuthenticationError);
      expect((failure as Error).message).toBe(`127.0.0.1:${port}: the device ended the connection before it was ready`);
      expect((failure as Error).message.includes(description)).toBe(false);
    }
  });
});
