/**
 * The harness of the tunnel TLS identity tests (tests/security/tunnel-tls-identity-*.test.ts): run-time certificates,
 * a TLS listener that speaks an engine's plaintext preamble before its handshake, a stood-in SSH tunnel pool, and a
 * child process whose runtime trusts the run-time CA.
 *
 * Every certificate is made with openssl when a test file asks for it (`makeCertificates`), never committed. The far
 * end is `db.far.test`; the impostor is the tunnel's local forward, whose certificate names only `localhost`,
 * `127.0.0.1` and `::1`. Both leaves are signed by one CA, so the chain is trusted either way and only the name decides.
 *
 * "Accepted" is measured on the server side: the listener completed the handshake and then received application data,
 * which a client sends only once it took the certificate. "Refused" is the opposite, plus the client's error. Every
 * order is set by what the listener records before it closes the socket, never by a timer.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket } from "node:tls";
import type { SSHTunnelConfig } from "@/lib/types";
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
 * mysql2 sends its ClientHello right behind it, possibly in the same chunk. A client that asks for no TLS is closed.
 */
export type ListenerPreamble = "mysql";

export interface TlsListener {
  readonly port: number;
  /** TCP connections accepted. */
  accepted(): number;
  /** Connections whose client asked for TLS in the preamble. */
  tlsRequests(): number;
  /** Connections that completed the handshake and then received application data: the client took the certificate. */
  applicationData(): number;
  close(): Promise<void>;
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
      if (chunk.length > MYSQL_SSL_REQUEST_BYTES) raw.unshift(chunk.subarray(MYSQL_SSL_REQUEST_BYTES));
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

/** One dial the factory asked the stood-in pool for: the far end it forwards to. */
export interface TunnelDial {
  readonly host: string;
  readonly port: number;
}

export interface FakeTunnel {
  /** Every export of src/lib/ssh/tunnel.ts, for `mock.module("@/lib/ssh/tunnel", () => tunnel.exports)`. */
  readonly exports: Record<string, unknown>;
  /** Every dial, in order. */
  readonly dials: TunnelDial[];
  /** Points every later tunnel's local end at `port` on 127.0.0.1. */
  forwardTo(port: number): void;
}

/**
 * The SSH tunnel pool stood in: each tunnel's local end is 127.0.0.1 at the port `forwardTo` named, and its far end
 * is the host and port the factory asked for, as the real pool reads them back off the forward.
 */
export function fakeTunnel(): FakeTunnel {
  const dials: TunnelDial[] = [];
  let localPort = 0;
  return {
    dials,
    forwardTo: (port: number) => {
      localPort = port;
    },
    exports: {
      createSSHTunnel: async (_id: string, _tunnel: SSHTunnelConfig, host: string, port: number) => {
        dials.push({ host, port });
        return { localHost: "127.0.0.1", localPort, remoteHost: host, remotePort: port, close: async () => {} };
      },
      closeSSHTunnel: async () => {},
      releaseUnopenedTunnel: async () => {},
      tunnelProviderOpened: () => {},
      getTunnelInfo: () => undefined,
      hasTunnel: () => false,
      clearSSHHostKeyPin: () => {},
    },
  };
}

/** An SSH tunnel that is on, with a password generated for this run. */
export function tunnelOn(): SSHTunnelConfig {
  return {
    enabled: true,
    host: "bastion.test",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: crypto.randomUUID(),
  };
}

const ROOT = path.resolve(import.meta.dir, "../..");
const TRUST_CHILD = path.join(ROOT, "tests/helpers/tls-trust-child.ts");

/** What the child printed: how the open ended. */
export interface ChildOpen {
  /** The class of the error the open raised, or "opened". */
  readonly outcome: string;
  readonly message: string;
}

/**
 * Opens `record` through `getOrCreateProvider` in a child bun process whose runtime trusts `ca` through
 * NODE_EXTRA_CA_CERTS, which a runtime reads only at start, so a mode that verifies against the runtime's store
 * (verify-system) meets the run-time CA. The record carries no tunnel: a symbol key does not cross a process. The
 * child writes its report to a file, since its standard output carries Studio's log lines, and is killed after
 * `timeoutMs`.
 */
export async function openInTrustingChild(ca: string, record: object, timeoutMs = 20_000): Promise<ChildOpen> {
  const dir = mkdtempSync(path.join(tmpdir(), "tunnel-tls-trust-"));
  try {
    const caFile = path.join(dir, "ca.pem");
    const reportFile = path.join(dir, "report.json");
    writeFileSync(caFile, ca);
    const child = Bun.spawn([process.execPath, TRUST_CHILD], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caFile,
        LIBREDB_TLS_CHILD_RECORD: JSON.stringify(record),
        LIBREDB_TLS_CHILD_REPORT: reportFile,
      },
      stdout: "ignore",
      stderr: "pipe",
      timeout: timeoutMs,
    });
    const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (exitCode !== 0) throw new Error(`the trust child exited ${exitCode}: ${stderr.trim().split("\n")[0]}`);
    return JSON.parse(readFileSync(reportFile, "utf8")) as ChildOpen;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
