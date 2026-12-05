/**
 * Certificates made at test time with openssl, into a temporary directory that is read and deleted at once, so the
 * package commits no private key: the TLS tests' authority and its two leaves. A copy of SQL Server's package helper
 * (packages/provider-mssql/tests/helpers/tls-material.ts at 704cd08d5), the subset of Studio's
 * tests/helpers/tunnel-tls.ts that a TLS identity test reads, which the wire cancel's TLS cases read too: a second call
 * makes a second authority, which signed nothing the first one's listener presents; and what a listener presenting
 * one of the leaves counts (./ssl-request-listener.ts). The far end is
 * `db.far.test`; the impostor is the tunnel's local forward, whose certificate names only `localhost`, `127.0.0.1` and
 * `::1`. Both leaves are signed by one authority, so the chain is trusted either way and only the name decides.
 *
 * The shape of the Redis package's generator: P-256 keys, one-day validity, and openssl reading only this file's own
 * config, never the platform's default one, which the Windows and macOS runners cannot be assumed to have.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  /** Connections whose client asked for TLS in the preamble. */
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
    throw new Error(
      "No openssl on PATH: the PostgreSQL TLS tests make their certificates at test time; install OpenSSL",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "postgres-tls-"));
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
    certificate("ca", "libredb-postgres-test-ca", CA);
    certificate("local", "localhost", server("DNS:localhost, IP:127.0.0.1, IP:::1"), "ca");
    certificate("far", FAR_END_HOST, server(`DNS:${FAR_END_HOST}`), "ca");
    const read = (file: string) => readFileSync(join(dir, file), "utf8");
    const leaf = (name: string): Leaf => ({ cert: read(`${name}.crt`), key: read(`${name}.key`) });
    return { ca: read("ca.crt"), local: leaf("local"), far: leaf("far") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
