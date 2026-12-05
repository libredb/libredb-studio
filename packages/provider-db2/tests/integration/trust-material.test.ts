/**
 * A private CA reaches Db2 through the trust material Studio hands the open (`OpenContext.trust`), measured with the
 * real driver.
 *
 * db2-node verifies with rustls against the operating system's trust store and never reads NODE_EXTRA_CA_CERTS, so
 * the operator's CA bundle reaches a Db2 connection only as the certificates core reads from that file and hands every
 * open of an engine whose manifest states `readsTrustMaterial`; the session writes them to its private CA file in the
 * modes that verify against the system trust store. Each case builds the package once, as its build writes it, and
 * opens a session through the record's `open` in a Node.js child (tests/helpers/open-child.mjs), so db2-node's native
 * addon is loaded there and never in this test's process; the child dials a `node:tls` server on 127.0.0.1 whose
 * certificate only a CA made at test time signs (`makeCertificates()`), so no platform's store can hold it. No Db2
 * speaks on the server: it closes the socket once the handshake completes, so a reached server is read from its own
 * `secureConnection` signal, and a refusal from the child's answer and the server's counts. The cases run where this
 * host's platform is one of the package's eight native targets.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server, type TLSSocket } from "node:tls";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import { buildPackage } from "../../build-steps.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { makeCertificates, type Pair, type TrustCertificates } from "../helpers/tls-material";

/** What rustls answers for a certificate whose issuer it does not trust: with a system store, or with none at all. */
const UNTRUSTED_ISSUER = /UnknownIssuer|no root certificates are available/;
const CHILD = join(import.meta.dir, "..", "helpers", "open-child.mjs");
/** The package's build, then a child's whole run: start, import the package, open once. */
const BUILD_BOUND_MS = 120_000;
const CHILD_MS = 60_000;

/** Whether this host's platform is one of the package's native targets, by Node.js's own report of its libc. */
function hostIsTarget(): boolean {
  const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
    ?.glibcVersionRuntime;
  const libc = process.platform === "linux" ? (glibc ? "glibc" : "musl") : undefined;
  return manifest.runtime.native[0].targets.some(
    (target) =>
      target.os === process.platform &&
      target.cpu === process.arch &&
      ("libc" in target ? target.libc : undefined) === libc,
  );
}

interface Fixture {
  readonly port: number;
  /** TCP connections the server accepted. */
  accepted(): number;
  /** TLS handshakes the client completed. */
  handshakes(): number;
}

const servers: Server[] = [];
const sockets: Socket[] = [];
let certificates: TrustCertificates;
let scratch = "";
let entry = "";

beforeAll(async () => {
  if (!hostIsTarget()) return;
  certificates = makeCertificates();
  scratch = mkdtempSync(join(tmpdir(), "db2-trust-"));
  await buildPackage({ outdir: join(scratch, "out") });
  entry = join(scratch, "out", "dist", "index.mjs");
}, BUILD_BOUND_MS);

afterAll(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** A TLS server presenting `pair`, which closes every socket once its handshake completes. */
async function tlsFixture(pair: Pair): Promise<Fixture> {
  let accepted = 0;
  let handshakes = 0;
  const server = createServer({ key: pair.key, cert: pair.cert }, (socket: TLSSocket) => {
    handshakes += 1;
    socket.destroy();
  });
  server.on("connection", (socket: Socket) => {
    accepted += 1;
    sockets.push(socket);
  });
  // A client that refuses the certificate aborts the handshake; the refusal is read from the child's answer.
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, accepted: () => accepted, handshakes: () => handshakes };
}

/**
 * How one open of a Db2 connection to the fixture on `port` ended, in the child, handed `trust` as its trust material:
 * the failure's contract kind and words. The child has ended when this answers, so the server's counts are final.
 */
async function openFailure(
  port: number,
  tls: TlsSettings,
  trust: readonly string[],
): Promise<{ outcome: string; message: string }> {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
  const context = {
    connection: { host: "127.0.0.1", port, user: "probe", password: crypto.randomUUID(), database: "TESTDB" },
    tls,
    trust: { certificates: trust },
  };
  const child = Bun.spawn([node, "--max-old-space-size=256", CHILD, entry, JSON.stringify(context)], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: CHILD_MS,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect([exitCode, stderr]).toEqual([0, ""]);
  const ended = JSON.parse(stdout.trim()) as { outcome: string; message: string };
  if (ended.outcome === "opened") throw new Error("expected the open to fail: no Db2 speaks on the fixture");
  return ended;
}

describe.skipIf(!hostIsTarget())("a private CA reaches Db2 through the trust material Studio hands it", () => {
  test(
    "Verify (system trust) reaches a server whose certificate only the CA in NODE_EXTRA_CA_CERTS signs",
    async () => {
      const server = await tlsFixture(certificates.local);
      const failure = await openFailure(server.port, { mode: "verify-system" }, [certificates.ca]);

      expect(failure.outcome).toBe("connection");
      expect(failure.message).not.toMatch(UNTRUSTED_ISSUER);
      expect(failure.message).not.toContain("not valid for name");
      expect(server.handshakes()).toBe(1);
    },
    CHILD_MS,
  );

  test(
    "Verify full without a CA of its own reaches it too",
    async () => {
      const server = await tlsFixture(certificates.local);
      const failure = await openFailure(server.port, { mode: "verify-full" }, [certificates.ca]);

      expect(failure.outcome).toBe("connection");
      expect(failure.message).not.toMatch(UNTRUSTED_ISSUER);
      expect(server.handshakes()).toBe(1);
    },
    CHILD_MS,
  );

  test(
    "with NODE_EXTRA_CA_CERTS unset the same connection is refused, and no handshake completes",
    async () => {
      const server = await tlsFixture(certificates.local);
      const failure = await openFailure(server.port, { mode: "verify-system" }, []);

      expect(failure.outcome).toBe("connection");
      expect(failure.message).toMatch(UNTRUSTED_ISSUER);
      expect(server.accepted()).toBe(1);
      expect(server.handshakes()).toBe(0);
    },
    CHILD_MS,
  );

  test(
    "a connection with its own CA is handed none of the bundle",
    async () => {
      const server = await tlsFixture(certificates.local);
      const failure = await openFailure(server.port, { mode: "verify-full", caCert: certificates.rogueCa }, [
        certificates.ca,
      ]);

      expect(failure.outcome).toBe("connection");
      expect(failure.message).toMatch(UNTRUSTED_ISSUER);
      expect(server.handshakes()).toBe(0);
    },
    CHILD_MS,
  );

  test(
    "the handed certificates do not loosen the name check",
    async () => {
      const server = await tlsFixture(certificates.farName);
      const failure = await openFailure(server.port, { mode: "verify-system" }, [certificates.ca]);

      expect(failure.outcome).toBe("connection");
      expect(failure.message).toContain("not valid for name");
      expect(server.handshakes()).toBe(0);
    },
    CHILD_MS,
  );
});
