/**
 * MongoDB checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. The driver checks each server against the host
 * it dials, which through a tunnel is the local forward Studio wrote into the open's connection, so through a tunnel
 * the session hands the driver the far end's name (`ctx.tunnelFarEnd`) and the check for it. A direct connection hands
 * neither: the driver checks each member of a replica set against the name it dials, and one name bound for every
 * connection would refuse the other members.
 *
 * The five cases of Studio's tests/unit/db/mongodb/tunnel-tls-identity.test.ts (at 99045ca7a), their titles kept, over
 * the package's session and the real driver from the workspace install (tests/helpers/tls-dial.ts), against a local
 * listener that completes the TLS handshake from the first byte, as a TLS-only mongod does, with a leaf of a run-time
 * authority. Studio's tunnel pool is not the package's: Studio opens the tunnel and hands the open its local end as the
 * connection's host and port and its far end as `ctx.tunnelFarEnd`, so each tunnel case hands exactly that, the local
 * end a listener on 127.0.0.1 and the far end `db.far.test`. Which far end Studio's pool dials is Studio's test, not
 * this one. "Accepted" means the listener received application data on at least one connection after the handshake;
 * "refused" means it did not, and the error names the host checked.
 *
 * The direct case dials `localhost`, so its listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address the driver's own connect reaches; the tunnel cases
 * bind 127.0.0.1, the same step on every platform. verify-system trusts the runtime's store, which the runtime reads
 * only at start, so its case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time authority.
 *
 * The driver keeps selecting a server for 30 seconds while every connection fails, and the session answers within its
 * open's deadline with the refusal its monitoring saw, so a short one keeps each case short. Each connection the
 * driver opens in that time is one more the listener counts, so an accepted certificate reads as at least one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MongoConnection, MongoTls } from "../../src/session";
import { failedOpen } from "../helpers/tls-dial";
import type { TrustChildConnection } from "../helpers/tls-trust-child";
import { applicationDataDuring, type TlsListener, tlsListener } from "../helpers/tls-listener";
import { FAR_END_HOST, type TunnelTlsCertificates, tunnelTlsCertificates } from "../helpers/tls-material";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-trust-child.ts");

/** How long the child may run: its open waits at most three seconds. */
const CHILD_TIMEOUT_MS = 30_000;

/** The open's own deadline, in milliseconds. */
const OPEN_MS = 3_000;

let certificates: TunnelTlsCertificates;
/** Bound where `localhost` resolves first, presenting a leaf that names only db.far.test. */
let directFar: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the impostor's leaf, which names only the local forward. */
let tunnelledLocal: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the far end's own leaf. */
let tunnelledFar: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  const { address } = await lookup("localhost");
  directFar = await tlsListener({ leaf: certificates.far, host: address });
  tunnelledLocal = await tlsListener({ leaf: certificates.local });
  tunnelledFar = await tlsListener({ leaf: certificates.far });
});

afterAll(async () => {
  await Promise.all([directFar, tunnelledLocal, tunnelledFar].map((listener) => listener?.close()));
});

/** The SSL / TLS panel of a verifying `mode` that trusts the run-time authority. */
function verifying(mode: MongoTls["mode"]): MongoTls {
  return { mode, caCert: certificates.ca };
}

/** A MongoDB connection dialled at `port` on `host`, with a password generated for this run. */
function connection(host: string, port: number, ssl: MongoTls, tunnelled: boolean): MongoConnection {
  return {
    host,
    port,
    user: "reader",
    password: randomUUID(),
    database: "app",
    ssl,
    ...(tunnelled ? { tunnelFarEnd: { host: FAR_END_HOST, port: 27017 } } : {}),
  };
}

/** The connection through the tunnel: its local end a listener on 127.0.0.1, its far end db.far.test. */
function throughTunnel(listener: TlsListener, ssl: MongoTls): MongoConnection {
  return connection("127.0.0.1", listener.port, ssl, true);
}

/** One open in a child whose runtime trusts the run-time authority through NODE_EXTRA_CA_CERTS: its error's message. */
async function openInTrustingChild(context: TrustChildConnection): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "mongodb-tls-trust-"));
  try {
    const caFile = join(dir, "ca.pem");
    writeFileSync(caFile, certificates.ca);
    const child = Bun.spawn([process.execPath, CHILD, JSON.stringify(context)], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile },
      stdout: "pipe",
      stderr: "pipe",
      timeout: CHILD_TIMEOUT_MS,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`the trust child exited ${exitCode}: ${stderr.trim()}`);
    return (JSON.parse(stdout.trim()) as { message: string }).message;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("MongoDB TLS identity, directly", () => {
  test("mongodb: directly, verify-full still checks the host it dials", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(connection("localhost", directFar.port, verifying("verify-full"), false), OPEN_MS);
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });
});

describe("MongoDB TLS identity, through an SSH tunnel", () => {
  test("mongodb: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(throughTunnel(tunnelledLocal, verifying("verify-full")), OPEN_MS);
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("mongodb: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const taken = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(throughTunnel(tunnelledFar, verifying("verify-full")), OPEN_MS),
    );
    expect(taken).toBeGreaterThan(0);
  });

  test("mongodb: through an SSH tunnel, verify-ca checks the far end's name as a direct connection checks the host", async () => {
    const takenLocal = await applicationDataDuring(tunnelledLocal, () =>
      failedOpen(throughTunnel(tunnelledLocal, verifying("verify-ca")), OPEN_MS),
    );
    expect(takenLocal).toBe(0);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(throughTunnel(tunnelledFar, verifying("verify-ca")), OPEN_MS),
    );
    expect(takenFar).toBeGreaterThan(0);
  }, 20_000);

  test("mongodb: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address", async () => {
    let refused: string | undefined;
    const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
      refused = await openInTrustingChild(throughTunnel(tunnelledLocal, { mode: "verify-system" }));
    });
    expect(takenLocal).toBe(0);
    expect(refused).toContain(`Host: ${FAR_END_HOST}.`);
    // The child's runtime trusts the run-time authority: the far end's own leaf is taken.
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      openInTrustingChild(throughTunnel(tunnelledFar, { mode: "verify-system" })),
    );
    expect(takenFar).toBeGreaterThan(0);
  }, 60_000);
});
