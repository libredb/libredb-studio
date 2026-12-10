/**
 * Throwaway TLS material for the package's real-socket TLS tests, copied from the ClickHouse package's test helpers
 * with a second authority and a client pair added, made with openssl when a test file loads it: an authority, a server
 * certificate it signed for `DNS:localhost, IP:127.0.0.1, IP:::1`, a client certificate it signed, and another
 * authority that signed nothing a listener presents. Made fresh into a temporary
 * directory that is read and deleted at once, so the package commits no private key. openssl reads only this file's own
 * config, never the platform's default one, which the Windows and macOS runners cannot be assumed to have, and makes
 * RSA keys, as the libSQL and Kafka packages' TLS tests do on all three runners.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TlsMaterial {
  /** The authority that signed `server` and `client`, as PEM. */
  readonly ca: string;
  /** An authority that signed nothing a listener presents, as PEM. */
  readonly otherCa: string;
  /** For localhost, 127.0.0.1 and ::1: the certificate and its private key, as PEM. */
  readonly server: { readonly cert: string; readonly key: string };
  /** A client certificate and its private key, as PEM, for a server that requires one `ca` signed. */
  readonly client: { readonly cert: string; readonly key: string };
}

const OPENSSL_CONFIG = "openssl.cnf";
const OPENSSL_CONF = [
  "[req]",
  "distinguished_name = dn",
  "[dn]",
  "[authority]",
  "basicConstraints = critical, CA:TRUE",
  "keyUsage = critical, keyCertSign, cRLSign",
  "subjectKeyIdentifier = hash",
  "[server]",
  "basicConstraints = critical, CA:FALSE",
  "keyUsage = critical, digitalSignature",
  "extendedKeyUsage = serverAuth",
  "subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1",
  "[client]",
  "basicConstraints = critical, CA:FALSE",
  "keyUsage = critical, digitalSignature",
  "extendedKeyUsage = clientAuth",
  "",
].join("\n");

/** Makes the set and answers it as PEM text, leaving nothing on disk. */
export function makeTlsMaterial(): TlsMaterial {
  const dir = mkdtempSync(join(tmpdir(), "databend-tls-"));
  const at = (file: string) => join(dir, file);
  try {
    writeFileSync(at(OPENSSL_CONFIG), OPENSSL_CONF);
    const openssl = (...args: string[]): void => {
      const run = Bun.spawnSync(["openssl", ...args], {
        cwd: dir,
        env: { ...process.env, OPENSSL_CONF: at(OPENSSL_CONFIG) },
        stdout: "ignore",
        stderr: "pipe",
      });
      if (run.exitCode !== 0) {
        // A child killed by a signal reports exitCode null and its signal instead, and writes nothing to stderr.
        const how = run.signalCode ? `was killed by ${run.signalCode}` : `failed with exit ${run.exitCode}`;
        throw new Error(`openssl ${args.join(" ")} ${how}: ${run.stderr.toString()}`);
      }
    };
    const request = (name: string, subject: string): void =>
      openssl(
        "req",
        "-config",
        OPENSSL_CONFIG,
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        `/CN=${subject}`,
        "-keyout",
        `${name}.pem`,
        "-out",
        `${name}.csr`,
      );
    const authority = (name: string, subject: string): void => {
      request(name, subject);
      openssl(
        "x509",
        "-req",
        "-in",
        `${name}.csr`,
        "-signkey",
        `${name}.pem`,
        "-days",
        "1",
        "-sha256",
        "-extfile",
        OPENSSL_CONFIG,
        "-extensions",
        "authority",
        "-out",
        `${name}.crt`,
      );
    };
    const signed = (name: string, serial: string): void =>
      openssl(
        "x509",
        "-req",
        "-in",
        `${name}.csr`,
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.pem",
        "-set_serial",
        serial,
        "-days",
        "1",
        "-sha256",
        "-extfile",
        OPENSSL_CONFIG,
        "-extensions",
        name,
        "-out",
        `${name}.crt`,
      );
    authority("ca", "Databend Provider Test CA");
    authority("other", "Databend Provider Other CA");
    request("server", "localhost");
    signed("server", "8193");
    request("client", "databend-client");
    signed("client", "8194");
    const read = (file: string) => readFileSync(at(file), "utf8");
    return {
      ca: read("ca.crt"),
      otherCa: read("other.crt"),
      server: { cert: read("server.crt"), key: read("server.pem") },
      client: { cert: read("client.crt"), key: read("client.pem") },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
