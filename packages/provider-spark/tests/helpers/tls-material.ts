/**
 * TLS material made at test time with openssl, never committed, in the shape of Studio's throwaway set that the legacy
 * Spark tests read (its tests/helpers/tls-fixtures.ts): a CA and the server certificate it signed for localhost,
 * 127.0.0.1 and ::1, a CA that signed nothing here, and a client CA and the client certificate it signed. P-256 keys,
 * one-day validity, the shape of the Oxia and Milvus packages' generators. Each call makes a fresh set in a temporary
 * directory, reads it, and removes the directory before it returns.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { howItFailed } from "./spawn-outcome";

export interface TlsKeyPair {
  /** A PEM certificate. */
  readonly cert: string;
  /** Its private key, as PEM. */
  readonly key: string;
}

export interface TlsFixtures {
  /** The CA that signed `server`. */
  readonly ca: string;
  /** A CA that signed nothing here: the wrong CA. */
  readonly otherCa: string;
  /** The CA that signed `client`, which a server asking for a client certificate trusts. */
  readonly clientCa: string;
  /** For localhost, 127.0.0.1 and ::1. */
  readonly server: TlsKeyPair;
  readonly client: TlsKeyPair;
}

const CA = ["basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign"];
const SERVER = [
  "basicConstraints = CA:FALSE",
  "extendedKeyUsage = serverAuth",
  "subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1",
];
const CLIENT = ["basicConstraints = CA:FALSE", "extendedKeyUsage = clientAuth"];

export function loadTlsFixtures(): TlsFixtures {
  if (Bun.which("openssl") === null) {
    throw new Error("No openssl on PATH: the Spark TLS tests make their certificates at test time; install OpenSSL");
  }
  const dir = mkdtempSync(join(tmpdir(), "spark-tls-"));
  try {
    const env = { ...process.env, OPENSSL_CONF: join(dir, "openssl.cnf") };
    writeFileSync(join(dir, "openssl.cnf"), "[req]\ndistinguished_name = dn\n[dn]\n");
    const openssl = (...args: string[]) => {
      const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, env, stdout: "ignore", stderr: "pipe" });
      if (run.exitCode !== 0)
        throw new Error(`openssl ${args.join(" ")} ${howItFailed(run)}: ${run.stderr.toString()}`);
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
    certificate("ca", "libredb-test-ca", CA);
    certificate("other-ca", "libredb-test-other-ca", CA);
    certificate("client-ca", "libredb-test-client-ca", CA);
    certificate("server", "localhost", SERVER, "ca");
    certificate("client", "reader", CLIENT, "client-ca");
    const pem = (file: string) => readFileSync(join(dir, file), "utf8");
    return {
      ca: pem("ca.crt"),
      otherCa: pem("other-ca.crt"),
      clientCa: pem("client-ca.crt"),
      server: { cert: pem("server.crt"), key: pem("server.key") },
      client: { cert: pem("client.crt"), key: pem("client.key") },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
