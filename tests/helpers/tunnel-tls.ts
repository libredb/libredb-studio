/**
 * The harness of the tunnel TLS identity test of the HTTP egress (tests/unit/db/http/egress-policy-tls-identity.test.ts):
 * run-time certificates and a TLS listener that speaks an engine's plaintext preamble before its handshake. The
 * stood-in SSH tunnel pool and the child process whose runtime trusted the run-time CA opened a legacy provider
 * through the provider factory, and went with it in M18a (#3204).
 *
 * Every certificate is made with openssl when a test file asks for it (`makeCertificates`), never committed. The far
 * end is `db.far.test`; the impostor is the tunnel's local forward, whose certificate names only `localhost`,
 * `127.0.0.1` and `::1`. Both leaves are signed by one CA, so the chain is trusted either way and only the name
 * decides.
 *
 * "Accepted" is measured on the server side: the listener completed the handshake and then received application data,
 * which a client sends only once it took the certificate. "Refused" is the opposite, plus the client's error. Every
 * order is set by what the listener records before it closes the socket, never by a timer.
 */
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import { makeCertificates, type Pair } from "./node-transport-fixtures";

/** The name of the database server the tunnel forwards to, which the far leaf names. */
export const FAR_END_HOST = "db.far.test";

export interface TunnelTlsCertificates {
  /** The CA that signed both leaves. */
  readonly ca: string;
  /** DNS:localhost, IP:127.0.0.1 and IP:::1: the tunnel's local forward, the impostor. */
  readonly local: Pair;
  /** DNS:db.far.test only: the server the tunnel forwards to. */
  readonly far: Pair;
}

/** The CA and the two leaves, made with openssl for this run. */
export function tunnelTlsCertificates(): TunnelTlsCertificates {
  const made = makeCertificates();
  return { ca: made.ca, local: made.local, far: made.farDatabase };
}

/**
 * The plaintext exchange before the handshake. `mysql`: the server's greeting first, then the client's first packet,
 * which asks for TLS when its capability flags carry CLIENT_SSL (an SSLRequest, 4 header bytes and 32 payload bytes);
 * mysql2 sends its ClientHello right behind it, possibly in the same chunk. `postgres`: the client's SSLRequest (an
 * 8-byte packet with the code 80877103), answered `S`, after which the client starts its handshake. `none`: the
 * handshake from the first byte, as Redis, MongoDB, Modbus/TCP Security and an HTTPS server speak it. A client that
 * asks for no TLS is closed.
 */
export type ListenerPreamble = "mysql" | "postgres" | "none";

export interface TlsListener {
  readonly port: number;
  /** TCP connections accepted. */
  accepted(): number;
  /** Connections whose client asked for TLS in the preamble; with no preamble, every connection. */
  tlsRequests(): number;
  /** Connections that completed the handshake and then received application data: the client took the certificate. */
  applicationData(): number;
  close(): Promise<void>;
}

/** CLIENT_SSL among a MySQL client's capability flags. */
const MYSQL_CLIENT_SSL = 0x800;
/** The length of a MySQL SSLRequest packet: a 4-byte header and a 32-byte payload. */
const MYSQL_SSL_REQUEST_BYTES = 36;
/** The length of a PostgreSQL SSLRequest packet, and the code its second 4 bytes carry. */
const POSTGRES_SSL_REQUEST_BYTES = 8;
const POSTGRES_SSL_REQUEST_CODE = 80877103;

/** A MySQL 8.0 server greeting offering TLS and mysql_native_password. */
function mysqlGreeting(): Buffer {
  const capabilities = 0x1 | 0x8 | 0x200 | MYSQL_CLIENT_SSL | 0x8000 | 0x80000;
  const payload = Buffer.concat([
    Buffer.from([10]),
    Buffer.from("8.0.0\0"),
    Buffer.from([1, 0, 0, 0]),
    Buffer.from("abcdefgh"),
    Buffer.from([0]),
    Buffer.from([capabilities & 0xff, (capabilities >> 8) & 0xff]),
    Buffer.from([33]),
    Buffer.from([2, 0]),
    Buffer.from([(capabilities >> 16) & 0xff, (capabilities >> 24) & 0xff]),
    Buffer.from([21]),
    Buffer.alloc(10),
    Buffer.from("ijklmnopqrst\0"),
    Buffer.from("mysql_native_password\0"),
  ]);
  const header = Buffer.from([payload.length & 0xff, (payload.length >> 8) & 0xff, (payload.length >> 16) & 0xff, 0]);
  return Buffer.concat([header, payload]);
}

/**
 * A listener on `host` (127.0.0.1 when absent) presenting `leaf` once `preamble` asked for TLS. It closes a connection
 * as soon as the client sends application data, so a client that took the certificate fails right after.
 */
export function tlsListener(options: {
  readonly leaf: Pair;
  readonly preamble: ListenerPreamble;
  readonly host?: string;
}): Promise<TlsListener> {
  let accepted = 0;
  let tlsRequests = 0;
  let applicationData = 0;
  const sockets = new Set<Socket>();
  /** Completes the handshake on `raw` with the leaf; `rest` is what the client sent behind its request for TLS. */
  const handshake = (raw: Socket, rest: Buffer) => {
    tlsRequests += 1;
    raw.pause();
    if (rest.length > 0) raw.unshift(rest);
    const secure = new TLSSocket(raw, { isServer: true, cert: options.leaf.cert, key: options.leaf.key });
    secure.on("error", () => {});
    secure.once("data", () => {
      applicationData += 1;
      secure.destroy();
    });
  };
  const server: Server = createServer((raw) => {
    accepted += 1;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    if (options.preamble === "none") {
      handshake(raw, Buffer.alloc(0));
      return;
    }
    if (options.preamble === "mysql") raw.write(mysqlGreeting());
    raw.once("data", (chunk: Buffer) => {
      if (options.preamble === "mysql") {
        const asksForTls = chunk.length >= 8 && (chunk.readUInt32LE(4) & MYSQL_CLIENT_SSL) !== 0;
        if (!asksForTls) {
          raw.destroy();
          return;
        }
        handshake(raw, chunk.subarray(MYSQL_SSL_REQUEST_BYTES));
        return;
      }
      const asksForTls =
        chunk.length >= POSTGRES_SSL_REQUEST_BYTES &&
        chunk.readUInt32BE(0) === POSTGRES_SSL_REQUEST_BYTES &&
        chunk.readUInt32BE(4) === POSTGRES_SSL_REQUEST_CODE;
      if (!asksForTls) {
        raw.destroy();
        return;
      }
      raw.write("S");
      handshake(raw, chunk.subarray(POSTGRES_SSL_REQUEST_BYTES));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.host ?? "127.0.0.1", () => {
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
