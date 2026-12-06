/**
 * Local listeners and throwaway certificates for the request's wire tests: the parts of the Qdrant package's
 * tests/helpers/listeners.ts at 177f9e83a that send.test.ts, tls.test.ts and egress.test.ts read, with a certificate
 * for a tunnel's far end named for Prometheus and a CA of its own for the client pair.
 *
 * Every listener binds a loopback address on a port the system picks, counts the connections it accepts, records every
 * request that reaches its handler, and is closed by closeAll(). So "nothing was sent" and "the socket was closed" are
 * measured on the server side, not assumed from the client's side.
 *
 * The certificates are made with openssl into a temporary directory when a test file asks for them, read into memory,
 * and the directory is removed at once: none is committed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
  /** The address the request came from. */
  readonly remoteAddress: string | undefined;
  /** Over TLS: whether the client presented a certificate the listener verified; absent over plaintext. */
  readonly authorized?: boolean;
}

export interface Listener {
  readonly port: number;
  /** For example `https://127.0.0.1:41267`, or `http://[::1]:41267`. */
  readonly origin: string;
  /** Every request that reached the handler, in order. */
  readonly seen: Seen[];
  /** TCP connections accepted so far. */
  accepted(): number;
  /** Connections accepted and not yet closed. */
  open(): number;
  close(): Promise<void>;
}

export type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;

export interface Pair {
  readonly cert: string;
  readonly key: string;
}

export interface TransportCertificates {
  /** The test CA, which signed `local` and `farName`. */
  readonly ca: string;
  /** A CA that signed nothing a listener presents. */
  readonly rogueCa: string;
  /** The CA that signed `client` alone. */
  readonly clientCa: string;
  /** DNS:localhost, IP:127.0.0.1 and IP:::1: the address an SSH tunnel's local forward listens on. */
  readonly local: Pair;
  /** DNS:prometheus.far.test only: a tunnel's far end by name. */
  readonly farName: Pair;
  /** A client certificate, for a listener that requires one. */
  readonly client: Pair;
}

/** The far end `farName` names. */
export const FAR_END_HOST = "prometheus.far.test";

const closers: Array<() => Promise<void>> = [];

function observe(server: NetServer, seen: Seen[], scheme: "http" | "https", host: string): Promise<Listener> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  // A TLS server counts its raw TCP connections here too, before any handshake.
  server.on("connection", (socket: Socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      let closed = false;
      const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((done) => server.close(() => done()));
      };
      closers.push(close);
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        origin: `${scheme}://${host.includes(":") ? `[${host}]` : host}:${port}`,
        seen,
        accepted: () => accepted,
        open: () => sockets.size,
        close,
      });
    });
  });
}

function recording(handler: Handler, seen: Seen[]) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const socket = request.socket as Partial<TLSSocket>;
      seen.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
        remoteAddress: request.socket.remoteAddress,
        ...(socket.encrypted === true ? { authorized: socket.authorized === true } : {}),
      });
      handler(request, response, body);
    });
  };
}

/** A plaintext HTTP listener on `host` that hands each request, read whole, to `handler`. */
export function httpListener(handler: Handler, host = "127.0.0.1"): Promise<Listener> {
  const seen: Seen[] = [];
  return observe(createHttpServer(recording(handler, seen)), seen, "http", host);
}

/** An HTTPS listener presenting `material`; with `clientCa`, it requires a client certificate that CA signed. */
export function httpsListener(
  material: Pair & { readonly clientCa?: string },
  handler: Handler,
  host = "127.0.0.1",
): Promise<Listener> {
  const seen: Seen[] = [];
  const server = createHttpsServer(
    {
      cert: material.cert,
      key: material.key,
      ...(material.clientCa === undefined
        ? {}
        : { ca: material.clientCa, requestCert: true, rejectUnauthorized: true }),
    },
    recording(handler, seen),
  );
  return observe(server, seen, "https", host);
}

/** Closes every listener this process opened. */
export async function closeAll(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

/** Resolves once `check` holds, or rejects naming `what` after `ms`. */
export async function eventually(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling a listener's own counters.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The certificates of TransportCertificates, made with openssl and never written anywhere that outlives this call. */
export function makeCertificates(): TransportCertificates {
  if (Bun.which("openssl") === null) {
    throw new Error(
      "No openssl on PATH: the request's TLS tests make their certificates at test time, and none are committed; install OpenSSL",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "prometheus-transport-tls-"));
  const at = (file: string) => join(dir, file);
  const env = { ...process.env, OPENSSL_CONF: at("openssl.cnf") };
  const openssl = (...args: string[]): void => {
    const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, env, stdout: "ignore", stderr: "pipe" });
    if (run.exitCode !== 0) {
      const how = run.signalCode ? `was killed by ${run.signalCode}` : `failed with exit ${run.exitCode}`;
      throw new Error(`openssl ${args.join(" ")} ${how}: ${run.stderr.toString()}`);
    }
  };
  let serial = 2000;
  const make = (name: string, subject: string, extensions: readonly string[], issuer = name): Pair => {
    writeFileSync(at(`${name}.ext`), `${extensions.join("\n")}\n`);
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
    return { cert: readFileSync(at(`${name}.crt`), "utf8"), key: readFileSync(at(`${name}.key`), "utf8") };
  };
  try {
    writeFileSync(at("openssl.cnf"), "[req]\ndistinguished_name = dn\n[dn]\n");
    const caExtensions = ["basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign"];
    const server = (names: string) => [
      "basicConstraints = CA:FALSE",
      `subjectAltName = ${names}`,
      "extendedKeyUsage = serverAuth",
    ];
    const ca = make("ca", "prometheus-transport-test-ca", caExtensions);
    const rogueCa = make("rogue-ca", "prometheus-transport-rogue-ca", caExtensions);
    const clientCa = make("client-ca", "prometheus-transport-client-ca", caExtensions);
    return {
      ca: ca.cert,
      rogueCa: rogueCa.cert,
      clientCa: clientCa.cert,
      local: make("local", "localhost", server("DNS:localhost, IP:127.0.0.1, IP:::1"), "ca"),
      farName: make("far-name", FAR_END_HOST, server(`DNS:${FAR_END_HOST}`), "ca"),
      client: make("client", "reader", ["basicConstraints = CA:FALSE", "extendedKeyUsage = clientAuth"], "client-ca"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
