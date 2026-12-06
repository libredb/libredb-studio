/**
 * A listener that answers PostgreSQL's SSLRequest and completes the TLS handshake with one leaf, for the package's TLS
 * identity tests (tests/integration/tls-identity.test.ts): the `postgres` preamble of Studio's tests/helpers/tunnel-tls.ts
 * (`tlsListener` at 704cd08d5), which a package test may not import. It counts what `TlsListener` (./tls-material.ts)
 * counts: "accepted" means the handshake completed and the client then sent application data, its startup message.
 *
 * The exchange, as `pg` drives it with `ssl` set: the client's SSLRequest (an 8-byte packet carrying the code
 * 80877103), answered `S`, after which the client starts its handshake; a client that asks for no TLS is closed. The
 * listener closes a connection as soon as the client sends application data, so a client that took the certificate
 * fails right after, and every open against it fails.
 */
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import type { Leaf, TlsListener } from "./tls-material";

/** The length of a PostgreSQL SSLRequest packet, and the code its second 4 bytes carry. */
const SSL_REQUEST_BYTES = 8;
const SSL_REQUEST_CODE = 80877103;

/** A listener on 127.0.0.1 presenting `leaf` once the client's SSLRequest asked for TLS. */
export function sslRequestListener(options: { readonly leaf: Leaf }): Promise<TlsListener> {
  let accepted = 0;
  let tlsRequests = 0;
  let applicationData = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((raw) => {
    accepted += 1;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    raw.once("data", (chunk: Buffer) => {
      const asksForTls =
        chunk.length >= SSL_REQUEST_BYTES &&
        chunk.readUInt32BE(0) === SSL_REQUEST_BYTES &&
        chunk.readUInt32BE(4) === SSL_REQUEST_CODE;
      if (!asksForTls) {
        raw.destroy();
        return;
      }
      tlsRequests += 1;
      raw.write("S");
      raw.pause();
      const rest = chunk.subarray(SSL_REQUEST_BYTES);
      if (rest.length > 0) raw.unshift(rest);
      const secure = new TLSSocket(raw, { isServer: true, cert: options.leaf.cert, key: options.leaf.key });
      secure.on("error", () => {});
      secure.once("data", () => {
        applicationData += 1;
        secure.destroy();
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        accepted: () => accepted,
        tlsRequests: () => tlsRequests,
        applicationData: () => applicationData,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}
