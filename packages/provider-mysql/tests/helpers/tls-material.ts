/**
 * Certificates made at test time with openssl, into a temporary directory that is read and deleted at once, so the
 * package commits no private key: the TLS identity tests' authority and its two leaves, and a listener that greets as a
 * MySQL server does and then presents one of them. The subset of Studio's tests/helpers/tunnel-tls.ts (at a3e79b594)
 * that MySQL's TLS identity test reads; SQL Server's package helper of the same name is the generator's shape. The far
 * end is `db.far.test`; the impostor is the tunnel's local forward, whose certificate names only `localhost`,
 * `127.0.0.1` and `::1`. Both leaves are signed by one authority, so the chain is trusted either way and only the name
 * decides.
 *
 * "Accepted" is measured on the server side: the listener completed the handshake and then received application data,
 * which a client sends only once it took the certificate. Every order is set by what the listener records before it
 * closes the socket, never by a timer.
 *
 * The shape of the Redis package's generator: P-256 keys, one-day validity, and openssl reading only this file's own
 * config, never the platform's default one, which the Windows and macOS runners cannot be assumed to have.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";

/** The name of the database server the tunnel forwards to, which the far leaf names alone. */
export const FAR_END_HOST = "db.far.test";

/** A certificate and its private key, as PEM. */
export interface Leaf {
  readonly cert: string;
  readonly key: string;
}

/** A listener presenting one leaf, and what it counted. */
export interface TlsListener {
  readonly port: number;
  /** TCP connections accepted. */
  accepted(): number;
  /** Connections whose client asked for TLS in its first packet. */
  tlsRequests(): number;
  /** Connections that completed the handshake and then received application data: the client took the certificate. */
  applicationData(): number;
  close(): Promise<void>;
}

export interface TunnelTlsCertificates {
  /** The authority that signed both leaves, as PEM. */
  readonly ca: string;
  /** DNS:localhost, IP:127.0.0.1 and IP:::1: the tunnel's local forward, the impostor. */
  readonly local: Leaf;
  /** DNS:db.far.test only: the server the tunnel forwards to. */
  readonly far: Leaf;
}

const CA = ["basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign"];
const server = (names: string) => [
  "basicConstraints = CA:FALSE",
  `subjectAltName = ${names}`,
  "extendedKeyUsage = serverAuth",
];

/** Makes the authority and the two leaves and answers them as PEM text, leaving nothing on disk. */
export function tunnelTlsCertificates(): TunnelTlsCertificates {
  if (Bun.which("openssl") === null) {
    throw new Error("No openssl on PATH: the MySQL TLS tests make their certificates at test time; install OpenSSL");
  }
  const dir = mkdtempSync(join(tmpdir(), "mysql-tls-"));
  try {
    const env = { ...process.env, OPENSSL_CONF: join(dir, "openssl.cnf") };
    writeFileSync(join(dir, "openssl.cnf"), "[req]\ndistinguished_name = dn\n[dn]\n");
    const openssl = (...args: string[]) => {
      const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, env, stdout: "ignore", stderr: "pipe" });
      if (run.exitCode !== 0) {
        // A child killed by a signal reports exitCode null and its signal instead, and writes nothing to stderr.
        const how = run.signalCode ? `was killed by ${run.signalCode}` : `failed with exit ${run.exitCode}`;
        throw new Error(`openssl ${args.join(" ")} ${how}: ${run.stderr.toString()}`);
      }
    };
    let serial = 1000;
    const certificate = (name: string, subject: string, extensions: readonly string[], issuer = name) => {
      writeFileSync(join(dir, `${name}.ext`), `${extensions.join("\n")}\n`);
      openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", `${name}.key`);
      openssl("req", "-new", "-key", `${name}.key`, "-subj", `/CN=${subject}`, "-out", `${name}.csr`);
      const signer =
        issuer === name
          ? ["-key", `${name}.key`]
          : ["-CA", `${issuer}.crt`, "-CAkey", `${issuer}.key`, "-set_serial", String(serial++)];
      openssl(
        "x509",
        "-req",
        "-in",
        `${name}.csr`,
        ...signer,
        "-days",
        "1",
        "-extfile",
        `${name}.ext`,
        "-out",
        `${name}.crt`,
      );
    };
    certificate("ca", "libredb-mysql-test-ca", CA);
    certificate("local", "localhost", server("DNS:localhost, IP:127.0.0.1, IP:::1"), "ca");
    certificate("far", FAR_END_HOST, server(`DNS:${FAR_END_HOST}`), "ca");
    const read = (file: string) => readFileSync(join(dir, file), "utf8");
    const leaf = (name: string): Leaf => ({ cert: read(`${name}.crt`), key: read(`${name}.key`) });
    return { ca: read("ca.crt"), local: leaf("local"), far: leaf("far") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** CLIENT_SSL among a MySQL client's capability flags. */
const MYSQL_CLIENT_SSL = 0x800;
/** The length of a MySQL SSLRequest packet: a 4-byte header and a 32-byte payload. */
const MYSQL_SSL_REQUEST_BYTES = 36;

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
 * A listener on 127.0.0.1 that sends a MySQL server's greeting, reads the client's first packet, and presents `leaf`
 * when that packet asks for TLS (an SSLRequest: CLIENT_SSL among its capability flags, 4 header bytes and 32 payload
 * bytes, with mysql2's ClientHello possibly right behind it in the same chunk). A client that asks for no TLS is
 * closed, and so is one that sends application data after the handshake, so a client that took the certificate fails
 * right after.
 */
export function mysqlTlsListener(leaf: Leaf): Promise<TlsListener> {
  let accepted = 0;
  let tlsRequests = 0;
  let applicationData = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((raw) => {
    accepted += 1;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    raw.write(mysqlGreeting());
    raw.once("data", (chunk: Buffer) => {
      const asksForTls = chunk.length >= 8 && (chunk.readUInt32LE(4) & MYSQL_CLIENT_SSL) !== 0;
      if (!asksForTls) {
        raw.destroy();
        return;
      }
      tlsRequests += 1;
      raw.pause();
      const rest = chunk.subarray(MYSQL_SSL_REQUEST_BYTES);
      if (rest.length > 0) raw.unshift(rest);
      const secure = new TLSSocket(raw, { isServer: true, cert: leaf.cert, key: leaf.key });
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
