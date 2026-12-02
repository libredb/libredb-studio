/**
 * Throwaway TLS material for the package's real-socket tests, made with openssl when a test file loads it.
 *
 * The same set Studio's own tests commit under tests/fixtures/tls (a CA that signed the server, an unrelated CA, a CA
 * that signed the client, a server certificate for `DNS:localhost, IP:127.0.0.1, IP:::1` and a client certificate), made
 * fresh here into a temporary directory that is read and deleted at once, so the package commits no private key.
 * openssl reads only this file's own config, never the platform's default one, which the Windows and macOS runners
 * cannot be assumed to have, and makes RSA keys, as the Kafka package's handshake tests do on all three runners.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { howItFailed } from "./spawn-outcome";

export interface TlsPair {
  /** A PEM certificate. */
  readonly cert: string;
  /** Its private key, as PEM. */
  readonly key: string;
}

export interface TlsMaterial {
  /** The CA that signed `server`. */
  readonly ca: string;
  /** A CA that signed nothing here: the wrong CA. */
  readonly otherCa: string;
  /** The CA that signed `client`, which a server asking for a client certificate trusts. */
  readonly clientCa: string;
  /** For localhost, 127.0.0.1 and ::1. */
  readonly server: TlsPair;
  readonly client: TlsPair;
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
  const dir = mkdtempSync(join(tmpdir(), "sparkplug-tls-"));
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
        throw new Error(`openssl ${args.join(" ")} ${howItFailed(run)}: ${run.stderr.toString()}`);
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
    const leaf = (name: string, subject: string, issuer: string, serial: number): void => {
      request(name, subject);
      openssl(
        "x509",
        "-req",
        "-in",
        `${name}.csr`,
        "-CA",
        `${issuer}.crt`,
        "-CAkey",
        `${issuer}.pem`,
        "-set_serial",
        String(serial),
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
    };
    authority("ca", "Provider Test CA");
    authority("other-ca", "Provider Unrelated Test CA");
    authority("client-ca", "Provider Test Client CA");
    leaf("server", "localhost", "ca", 0x2001);
    leaf("client", "provider-test-client", "client-ca", 0x3001);
    const read = (file: string) => readFileSync(at(file), "utf8");
    return {
      ca: read("ca.crt"),
      otherCa: read("other-ca.crt"),
      clientCa: read("client-ca.crt"),
      server: { cert: read("server.crt"), key: read("server.pem") },
      client: { cert: read("client.crt"), key: read("client.pem") },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
