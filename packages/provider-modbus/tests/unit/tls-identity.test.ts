/**
 * The TLS a connection's SSL mode yields, and the name the device's certificate is checked against, on a real TLS
 * socket.
 *
 * The server is `node:tls` with throwaway material made by `makeTlsMaterial`, whose certificate carries
 * `DNS:localhost, IP:127.0.0.1, IP:::1`. Each dial is the package's own, with the endpoint `modbusEndpoint` reads from
 * an open context, through a stand-in egress service that answers 127.0.0.1 for every name. A dial that completes the
 * handshake resolves with the socket, and a certificate the dial refuses rejects with Node's own reason, so the two
 * outcomes are told apart by what the dial settles as.
 */
import { afterAll, describe, expect, test } from "bun:test";
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { AddressInfo, LookupFunction } from "node:net";
import { createServer, type Server } from "node:tls";
import { dialModbus } from "../../src/client";
import { modbusEndpoint } from "../../src/connection-options";
import { makeTlsMaterial } from "../helpers/tls-material";

const material = makeTlsMaterial();
const servers: Server[] = [];

afterAll(() => {
  for (const server of servers) server.close();
});

/** A TLS server presenting the material's certificate, which has both a DNS and an IP SAN. */
async function tlsServer(): Promise<number> {
  return (await countingTlsServer()).port;
}

/**
 * The same server, which also counts the TCP connections it accepts, so a test can say the dial reached this listener
 * whether or not the handshake then completed.
 */
async function countingTlsServer(): Promise<{ readonly port: number; readonly accepted: () => number }> {
  let accepted = 0;
  const server = createServer({ cert: material.server.cert, key: material.server.key }, (socket) => {
    socket.on("error", () => {});
  });
  server.on("connection", () => {
    accepted += 1;
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, accepted: () => accepted };
}

/** The stand-in egress service: every name dials 127.0.0.1. */
const toLoopback = (): LookupFunction => (_hostname, options, callback) => {
  if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

/** What a dial of the endpoint the context yields settles as: "handshake" or the reason it was refused. */
async function outcome(connection: Record<string, unknown>, tls: TlsSettings, farEnd?: TunnelFarEnd) {
  const endpoint = modbusEndpoint({
    connection: connection as ConnectionFieldValues,
    tls,
    ...(farEnd === undefined ? {} : { tunnelFarEnd: farEnd }),
  });
  try {
    const socket = await dialModbus({ ...endpoint, lookup: toLoopback });
    socket.destroy();
    return "handshake";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("the TLS identity", () => {
  test("through a tunnel the certificate is checked against the far end and the local forward is dialled", async () => {
    const port = await tlsServer();
    // The local forward is 127.0.0.1, which the certificate also names, so only a check against the far end can
    // refuse: `db.example.test` is not on the certificate, `localhost` is.
    const verifying = { mode: "verify-full", caCert: material.ca } as const;
    expect(await outcome({ host: "127.0.0.1", port }, verifying, { host: "localhost", port: 802 })).toBe("handshake");
    const refused = await outcome({ host: "127.0.0.1", port }, verifying, { host: "db.example.test", port: 802 });
    expect(refused).toContain("db.example.test");
    // The same dial with no tunnel is checked against the host it dials, which the certificate names.
    expect(await outcome({ host: "127.0.0.1", port }, verifying)).toBe("handshake");
  }, 30_000);

  test("require encrypts and verifies nothing, and every verify mode verifies", async () => {
    const port = await tlsServer();
    const connection = { host: "localhost", port };
    // No trust anchor: the server's CA is unknown to the dial.
    expect(await outcome(connection, { mode: "require" })).toBe("handshake");
    for (const mode of ["verify-system", "verify-ca", "verify-full"] as const) {
      expect([mode, await outcome(connection, { mode })]).not.toEqual([mode, "handshake"]);
      expect([mode, await outcome(connection, { mode, caCert: material.ca })]).toEqual([mode, "handshake"]);
    }
    // The connection's own flag decides where it is set, either way.
    expect(await outcome(connection, { mode: "verify-full", rejectUnauthorized: false })).toBe("handshake");
    expect(await outcome(connection, { mode: "require", rejectUnauthorized: true })).not.toBe("handshake");
    // `disable` dials plain TCP, which a TLS server never answers as a handshake.
    expect(
      modbusEndpoint({ connection: connection as ConnectionFieldValues, tls: { mode: "disable" } }),
    ).not.toHaveProperty("tls");
  }, 30_000);
});

/**
 * The three cases of Studio's legacy tunnel TLS identity suite, through the package's own dial. The certificate names
 * localhost and 127.0.0.1 only; `db.far.test` stands for the device Studio means and is on no certificate here. Every
 * name dials 127.0.0.1 through the stand-in egress service, so each case reaches the one listener, on every platform.
 */
describe("Modbus TLS identity, directly and through an SSH tunnel", () => {
  const FAR_END_HOST = "db.far.test";
  const verifying = (): TlsSettings => ({ mode: "verify-full", caCert: material.ca });

  test("modbus: directly, verify-full still checks the host it dials", async () => {
    const server = await countingTlsServer();
    const refused = await outcome({ host: FAR_END_HOST, port: server.port }, verifying());
    expect(server.accepted()).toBe(1);
    expect(refused).toContain(FAR_END_HOST);
  }, 30_000);

  test("modbus: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    const server = await countingTlsServer();
    // The local forward is 127.0.0.1, which the certificate names; the far end is not on it.
    const refused = await outcome({ host: "127.0.0.1", port: server.port }, verifying(), {
      host: FAR_END_HOST,
      port: 802,
    });
    expect(server.accepted()).toBe(1);
    expect(refused).toContain(FAR_END_HOST);
  }, 30_000);

  test("modbus: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const server = await countingTlsServer();
    // Here the far end is `localhost`, which the certificate names, and the dial goes to the local forward.
    const accepted = await outcome({ host: "127.0.0.1", port: server.port }, verifying(), {
      host: "localhost",
      port: 802,
    });
    expect(server.accepted()).toBe(1);
    expect(accepted).toBe("handshake");
  }, 30_000);
});
