/**
 * Verified TLS against a real socket: the identity the certificate is checked against, and the panel's boxes.
 *
 * THE SERVER NAME AND THE IDENTITY ARE TWO DIFFERENT THINGS. Node refuses an IP literal as `servername`, so a
 * server name is sent only for a DNS name, and the certificate is always checked against the identity: for a
 * broker addressed by IP, its IP SAN, and through an SSH tunnel the broker at the far end, never the local
 * forward the socket dials. These open a real TLS socket. The server is `node:tls` with
 * throwaway material made by `makeTlsMaterial`, whose certificate carries `DNS:localhost, IP:127.0.0.1, IP:::1` -
 * exactly the shape a self-hosted broker presents. Each read is the session's own, with the settings the record
 * builds from a connection's SSL mode: `rejectUnauthorized` false only in `require`, and the far end of a tunnel as the
 * TLS identity. The dial goes through a stand-in egress service that answers the runtime's own lookup.
 *
 * A bare TLS server is not a broker, so a connection that gets through the handshake ends its window with no
 * CONNACK instead. THAT IS THE ASSERTION: a read that ends on its window with no handshake means the certificate
 * was accepted, and a dial that failed with the runtime's certificate code means it was not.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { lookup as dnsLookup } from "node:dns";
import type { AddressInfo, LookupFunction } from "node:net";
import { createServer, type Server } from "node:tls";
import { readOnce, type SessionOptions, type SparkplugTls } from "../../src/session";
import { makeTlsMaterial } from "../helpers/tls-material";

const tls = makeTlsMaterial();
const servers: Server[] = [];

afterAll(() => {
  for (const server of servers) server.close();
});

/** A TLS server presenting the material's certificate, which has both a DNS and an IP SAN. */
async function tlsServer(): Promise<number> {
  const server = createServer({ cert: tls.server.cert, key: tls.server.key }, () => {});
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** The stand-in egress service: every host dials through the runtime's own lookup. */
const allowing = (): LookupFunction => dnsLookup as unknown as LookupFunction;

/** A TLS read of 127.0.0.1 at `port`, with `over` on the TLS settings, as the record builds them. */
function options(port: number, over: Partial<SparkplugTls>): SessionOptions {
  return {
    host: "127.0.0.1",
    port,
    filters: ["spBv1.0/#"],
    windowMs: 1_000,
    maxMessages: 10,
    maxBytes: 1_024,
    tls: { rejectUnauthorized: true, identity: "127.0.0.1", ...over },
    lookup: allowing,
  };
}

/**
 * What a read against a non-broker TLS server settles as, so the two outcomes are told apart by name: past the TLS
 * handshake the window ends with no CONNACK, and a refused certificate ends the dial with the runtime's code.
 */
async function outcome(read: SessionOptions): Promise<string> {
  const ended = await readOnce(read);
  if (ended.endReason === "dial-failed") return `dial failed: ${ended.transportErrorCode ?? "no code"}`;
  return ended.handshook ? "connected" : "no CONNACK in the window";
}

const GOT_THROUGH = /no CONNACK in the window/;

describe("verified TLS to a broker addressed by IP", () => {
  /**
   * `verify-ca` and `verify-full` to `127.0.0.1`: the certificate is checked against the address, by its IP SAN.
   */
  test("connects in every verifying mode, because the certificate is checked against the address", async () => {
    const port = await tlsServer();
    const said = await outcome(options(port, { ca: tls.ca }));
    if (!GOT_THROUGH.test(said)) throw new Error(`a verifying mode did not get past the TLS handshake: ${said}`);
    expect(said).not.toMatch(/ALTNAME|CERT|ServerName/i);
  }, 30_000);

  /** `require` verifies nothing; it is the control, not the proof. */
  test("connects in require, which verifies nothing", async () => {
    const port = await tlsServer();
    const said = await outcome(options(port, { rejectUnauthorized: false }));
    expect(said).toMatch(GOT_THROUGH);
  }, 30_000);

  /**
   * AND IT STILL REFUSES THE WRONG CERTIFICATE. A fix that made verification pass by weakening it would also
   * satisfy the test above, so the other half is asserted here: the wrong CA fails, by name.
   */
  test("refuses a certificate signed by a CA the connection does not name", async () => {
    const port = await tlsServer();
    const said = await outcome(options(port, { ca: tls.otherCa }));
    expect(said).not.toMatch(GOT_THROUGH);
    expect(said).toMatch(/dial failed: [A-Z_]*(CERT|SIGNATURE|ISSUER)/);
  }, 30_000);

  /** A client certificate reaches the server, which is the third box the panel draws. */
  test("sends the client certificate the panel carries", async () => {
    const seen: boolean[] = [];
    const server = createServer(
      { cert: tls.server.cert, key: tls.server.key, requestCert: true, ca: tls.clientCa },
      (socket) => {
        seen.push(socket.authorized);
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    await outcome(options(port, { ca: tls.ca, cert: tls.client.cert, key: tls.client.key }));
    expect(seen).toEqual([true]);
  }, 30_000);
});

describe("verified TLS through an SSH tunnel", () => {
  /**
   * The far end is the identity, never the local forward. The socket dials `127.0.0.1`, and the certificate
   * must be checked against the broker's own name: the certificate carries `DNS:localhost`, so a
   * far end of `localhost` is accepted and one the certificate does not name is not.
   */
  test("checks the certificate against the far end, not against the forward", async () => {
    const port = await tlsServer();
    const said = await outcome(options(port, { ca: tls.ca, identity: "localhost" }));
    if (!GOT_THROUGH.test(said)) throw new Error(`a tunnelled verify-full did not get through: ${said}`);
  }, 30_000);

  test("and refuses a far end the certificate does not name", async () => {
    const port = await tlsServer();
    const said = await outcome(options(port, { ca: tls.ca, identity: "broker.elsewhere.test" }));
    expect(said).not.toMatch(GOT_THROUGH);
    expect(said).toMatch(/dial failed: ERR_TLS_CERT_ALTNAME_INVALID/);
  }, 30_000);
});
