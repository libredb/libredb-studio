/**
 * Throwaway TLS material for the SDK's TLS tests, the net entry's real-socket tests and the grpc entry's TLS reader and
 * credentials tests, made with openssl when a test file asks for it.
 *
 * A CA, an unrelated CA, a server certificate for the name `far.test` alone and one for the address `192.0.2.7` alone,
 * and a client certificate, all signed by the CA. Neither names 127.0.0.1, the address every listener here binds, so a request that passes
 * proves the certificate was checked against the identity the caller stated and never against the address dialled.
 * The set is made into a temporary directory that is read and deleted at once, so the package commits no private key.
 * openssl reads only this file's own config, never the platform's default one, which the Windows and macOS runners
 * cannot be assumed to have.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TlsPair {
  /** A PEM certificate. */
  readonly cert: string;
  /** Its private key, as PEM. */
  readonly key: string;
}

export interface NetTlsMaterial {
  /** The CA that signed both server certificates. */
  readonly ca: string;
  /** A CA that signed nothing here. */
  readonly otherCa: string;
  /** DNS:far.test alone: a tunnel's far end by name. */
  readonly byName: TlsPair;
  /** IP:192.0.2.7 alone: a tunnel's far end by address. */
  readonly byAddress: TlsPair;
  /** A client certificate (`extendedKeyUsage = clientAuth`) and its key. */
  readonly client: TlsPair;
}

/** The identity `byName` is issued for. */
export const NAME_IDENTITY = "far.test";
/** The identity `byAddress` is issued for, an address of the documentation range (RFC 5737). */
export const ADDRESS_IDENTITY = "192.0.2.7";

const OPENSSL_CONF = "[req]\ndistinguished_name = dn\n[dn]\n";

/** Makes the set and answers it as PEM text, leaving nothing on disk. */
export function makeNetTlsMaterial(): NetTlsMaterial {
  if (Bun.which("openssl") === null) {
    throw new Error(
      "No openssl on PATH: the net entry's TLS tests make their certificates at test time; install OpenSSL",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "provider-sdk-net-tls-"));
  const at = (file: string) => join(dir, file);
  const openssl = (...args: string[]): void => {
    const run = Bun.spawnSync(["openssl", ...args], {
      cwd: dir,
      env: { ...process.env, OPENSSL_CONF: at("openssl.cnf") },
      stdout: "ignore",
      stderr: "pipe",
    });
    if (run.exitCode !== 0) {
      throw new Error(`openssl ${args.join(" ")} exited ${run.exitCode}: ${run.stderr.toString()}`);
    }
  };
  let serial = 0x4001;
  const make = (name: string, subject: string, extensions: readonly string[], issuer = name): TlsPair => {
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
    writeFileSync(at("openssl.cnf"), OPENSSL_CONF);
    const authority = ["basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign"];
    const server = (names: string) => [
      "basicConstraints = CA:FALSE",
      `subjectAltName = ${names}`,
      "extendedKeyUsage = serverAuth",
    ];
    const ca = make("ca", "provider-sdk-net-test-ca", authority);
    const otherCa = make("other-ca", "provider-sdk-net-other-ca", authority);
    return {
      ca: ca.cert,
      otherCa: otherCa.cert,
      byName: make("by-name", NAME_IDENTITY, server(`DNS:${NAME_IDENTITY}`), "ca"),
      byAddress: make("by-address", "far-address", server(`IP:${ADDRESS_IDENTITY}`), "ca"),
      client: make(
        "client",
        "provider-sdk-test-client",
        ["basicConstraints = CA:FALSE", "extendedKeyUsage = clientAuth"],
        "ca",
      ),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
