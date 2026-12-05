/**
 * Certificates made at test time with openssl, into a temporary directory that is read and deleted at once, so the
 * package commits no private key: an authority, a leaf it signs for the loopback address, a leaf it signs for another
 * name, and a second authority that signs nothing the server presents. The subset of Studio's
 * tests/helpers/node-transport-fixtures.ts (`makeCertificates` at 367669a4c) that Db2's trust material test reads,
 * with P-256 keys, one-day validity, and openssl reading only this file's own config, never the platform's default
 * one, which the Windows and macOS runners cannot be assumed to have.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A certificate and its private key, as PEM. */
export interface Pair {
  readonly cert: string;
  readonly key: string;
}

export interface TrustCertificates {
  /** The authority that signs `local` and `farName`, as PEM. */
  readonly ca: string;
  /** An authority that signs no leaf a server here presents, as PEM. */
  readonly rogueCa: string;
  /** DNS:localhost, IP:127.0.0.1 and IP:::1, signed by `ca`. */
  readonly local: Pair;
  /** DNS:far-name.test only, signed by `ca`. */
  readonly farName: Pair;
}

/** Makes the certificates and answers them as PEM text, leaving nothing on disk. */
export function makeCertificates(): TrustCertificates {
  if (Bun.which("openssl") === null) {
    throw new Error("No openssl on PATH: the Db2 trust material tests make their certificates at test time");
  }
  const dir = mkdtempSync(join(tmpdir(), "db2-tls-"));
  const at = (file: string) => join(dir, file);
  const env = { ...process.env, OPENSSL_CONF: at("openssl.cnf") };
  const openssl = (...args: string[]): void => {
    const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, env, stdout: "ignore", stderr: "pipe" });
    if (run.exitCode !== 0) {
      // A child killed by a signal reports exitCode null and its signal instead, and writes nothing to stderr.
      const how = run.signalCode ? `was killed by ${run.signalCode}` : `failed with exit ${run.exitCode}`;
      throw new Error(`openssl ${args.join(" ")} ${how}: ${run.stderr.toString()}`);
    }
  };
  let serial = 3000;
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
    const ca = make("ca", "db2-trust-test-ca", caExtensions);
    const rogueCa = make("rogue-ca", "db2-trust-rogue-ca", caExtensions);
    return {
      ca: ca.cert,
      rogueCa: rogueCa.cert,
      local: make("local", "localhost", server("DNS:localhost, IP:127.0.0.1, IP:::1"), "ca"),
      farName: make("far-name", "far-name.test", server("DNS:far-name.test"), "ca"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
