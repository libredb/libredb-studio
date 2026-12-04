/**
 * Redis checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. ioredis hands its `tls` options to node:tls
 * beside the host it dials, which through a tunnel is the local forward Studio wrote into the open's connection, so
 * through a tunnel the package adds the far end's name (`ctx.tunnelFarEnd`) and the check for it to those options. A
 * direct connection keeps the runtime's own check of the host it dials.
 *
 * The five cases of Studio's tests/security/tunnel-tls-identity-redis.test.ts (at ee6a8a52f), their titles kept, over
 * the package's options and the real ioredis from the workspace install (tests/helpers/tls-dial.ts), against a local
 * listener that completes the TLS handshake from the first byte, as a TLS-only Redis does, with a leaf of a run-time
 * authority. Studio's tunnel pool is not the package's: Studio opens the tunnel and hands the open its local end as the
 * connection's host and port and its far end as `ctx.tunnelFarEnd`, so each tunnel case hands exactly that, the local
 * end a listener on 127.0.0.1 and the far end `db.far.test`. Which far end Studio's pool dials is Studio's test, not
 * this one. "Accepted" means the listener received application data after the handshake; "refused" means it did not,
 * and the error names the host checked.
 *
 * The direct case dials `localhost`, so its listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address ioredis's own connect reaches; the tunnel cases
 * bind 127.0.0.1, the same step on every platform. verify-system trusts the runtime's store, which the runtime reads
 * only at start, so its case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time authority.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import type { RedisConnectionInput } from "../../src/connection-options";
import { failedDial } from "../helpers/tls-dial";
import type { TrustChildContext } from "../helpers/tls-trust-child";
import { applicationDataDuring, type TlsListener, tlsListener } from "../helpers/tls-listener";
import { FAR_END_HOST, type TunnelTlsCertificates, tunnelTlsCertificates } from "../helpers/tls-material";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-trust-child.ts");

/** How long the child may run: its open waits at most ten seconds. */
const CHILD_TIMEOUT_MS = 30_000;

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
function verifying(mode: TlsSettings["mode"]): TlsSettings {
  return { mode, caCert: certificates.ca };
}

/** The open's context of a connection dialled at `port` on `host`, with a password generated for this run. */
function openContext(
  host: string,
  port: number,
  tls: TlsSettings,
  tunnelled: boolean,
): Pick<RedisConnectionInput, "connection" | "tls" | "tunnelFarEnd"> {
  return {
    connection: { host, port, password: randomUUID() },
    tls,
    ...(tunnelled ? { tunnelFarEnd: { host: FAR_END_HOST, port: 6379 } } : {}),
  };
}

/** The open's context through the tunnel: its local end a listener on 127.0.0.1, its far end db.far.test. */
function throughTunnel(
  listener: TlsListener,
  tls: TlsSettings,
): Pick<RedisConnectionInput, "connection" | "tls" | "tunnelFarEnd"> {
  return openContext("127.0.0.1", listener.port, tls, true);
}

/** One open in this process, with ten seconds on the runtime's clock. */
function dial(context: Pick<RedisConnectionInput, "connection" | "tls" | "tunnelFarEnd">): Promise<Error> {
  return failedDial({ ...context, readOnlyProfile: false, deadline: Date.now() + 10_000, now: Date.now });
}

/** One open in a child whose runtime trusts the run-time authority through NODE_EXTRA_CA_CERTS: its error's message. */
async function dialInTrustingChild(context: TrustChildContext): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "redis-tls-trust-"));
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

describe("Redis TLS identity, directly", () => {
  test("redis: directly, verify-full still checks the host it dials", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await dial(openContext("localhost", directFar.port, verifying("verify-full"), false));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });
});

describe("Redis TLS identity, through an SSH tunnel", () => {
  test("redis: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await dial(throughTunnel(tunnelledLocal, verifying("verify-full")));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("redis: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const taken = await applicationDataDuring(tunnelledFar, () =>
      dial(throughTunnel(tunnelledFar, verifying("verify-full"))),
    );
    expect(taken).toBe(1);
  });

  test("redis: through an SSH tunnel, verify-ca checks the far end's name as a direct connection checks the host", async () => {
    const takenLocal = await applicationDataDuring(tunnelledLocal, () =>
      dial(throughTunnel(tunnelledLocal, verifying("verify-ca"))),
    );
    expect(takenLocal).toBe(0);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      dial(throughTunnel(tunnelledFar, verifying("verify-ca"))),
    );
    expect(takenFar).toBe(1);
  });

  test("redis: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address", async () => {
    let refused: string | undefined;
    const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
      refused = await dialInTrustingChild(throughTunnel(tunnelledLocal, { mode: "verify-system" }));
    });
    expect(takenLocal).toBe(0);
    expect(refused).toContain(`Host: ${FAR_END_HOST}.`);
    // The child's runtime trusts the run-time authority: the far end's own leaf is taken.
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      dialInTrustingChild(throughTunnel(tunnelledFar, { mode: "verify-system" })),
    );
    expect(takenFar).toBe(1);
  }, 60_000);
});
