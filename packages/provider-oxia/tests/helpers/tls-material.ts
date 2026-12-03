/**
 * Certificates made at test time with openssl, into a temporary directory, and never committed: the Oxia connection's
 * TLS panel tests read a CA and a client pair it signed. The shape of the Milvus package's own generator; P-256 keys,
 * one-day validity.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { howItFailed } from "./spawn-outcome";

export interface OxiaTlsMaterial {
  readonly dir: string;
  pem(file: string): string;
  remove(): void;
}

const CA = ["basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign"];
const CLIENT = ["basicConstraints = CA:FALSE", "extendedKeyUsage = clientAuth"];
export function makeOxiaTlsMaterial(): OxiaTlsMaterial {
  if (Bun.which("openssl") === null) {
    throw new Error("No openssl on PATH: the Oxia TLS tests make their certificates at test time; install OpenSSL");
  }
  const dir = mkdtempSync(join(tmpdir(), "oxia-tls-"));
  const env = { ...process.env, OPENSSL_CONF: join(dir, "openssl.cnf") };
  writeFileSync(join(dir, "openssl.cnf"), "[req]\ndistinguished_name = dn\n[dn]\n");
  const openssl = (...args: string[]) => {
    const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, env, stdout: "ignore", stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(`openssl ${args.join(" ")} ${howItFailed(run)}: ${run.stderr.toString()}`);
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
  certificate("client", "reader", CLIENT, "ca");
  return {
    dir,
    pem: (file) => readFileSync(join(dir, file), "utf8"),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
