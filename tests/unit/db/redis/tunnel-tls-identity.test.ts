/**
 * Redis checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. ioredis hands its `tls` options to node:tls
 * beside the host it dials, which through a tunnel is the local forward core wrote into the record, so through a tunnel
 * the provider adds the far end's name and the check for it to those options. A direct connection keeps the runtime's
 * own check of the host it dials.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it, against a local listener that completes the TLS handshake from the first byte, as a TLS-only Redis does, with a
 * leaf of a run-time CA (tests/helpers/tunnel-tls.ts). The SSH tunnel pool is stood in for the whole file: its local
 * end is a listener on 127.0.0.1 and its far end is the host the record names, `db.far.test`. "Accepted" means the
 * listener received application data after the handshake; "refused" means it did not, and the error names the host
 * checked.
 *
 * The direct case dials `localhost`, so its listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address ioredis's own connect reaches; the tunnel cases
 * bind 127.0.0.1, the same step on every platform. verify-system trusts the runtime's store, which the runtime reads
 * only at start, so its case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time CA.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { clearProviderCache } from "@/lib/db/factory";
import type { DatabaseConnection, SSLConfig } from "@/lib/types";
import {
  applicationDataDuring,
  FAR_END_HOST,
  failedOpen,
  fakeTunnel,
  openInTrustingChild,
  type TlsListener,
  type TunnelTlsCertificates,
  tlsListener,
  tunnelOn,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

const tunnel = fakeTunnel();
mock.module("@/lib/ssh/tunnel", () => tunnel.exports);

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
  directFar = await tlsListener({ leaf: certificates.far, preamble: "none", host: address });
  tunnelledLocal = await tlsListener({ leaf: certificates.local, preamble: "none" });
  tunnelledFar = await tlsListener({ leaf: certificates.far, preamble: "none" });
});

afterAll(async () => {
  await clearProviderCache();
  await Promise.all([directFar, tunnelledLocal, tunnelledFar].map((listener) => listener.close()));
});

/** A Redis record with a password generated for this run. */
function redisRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "redis",
    host: "localhost",
    port: 6379,
    password: randomUUID(),
    createdAt: new Date(),
    ...fields,
  };
}

function verifying(mode: SSLConfig["mode"]): SSLConfig {
  return { mode, caCert: certificates.ca };
}

describe("Redis TLS identity, directly", () => {
  test("redis: directly, verify-full still checks the host it dials", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(redisRecord({ port: directFar.port, ssl: verifying("verify-full") }));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });
});

describe("Redis TLS identity, through an SSH tunnel", () => {
  test("redis: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    let error: Error | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(
        redisRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
      );
    });
    expect(taken).toBe(0);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 6379 });
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("redis: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const taken = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(redisRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") })),
    );
    expect(taken).toBe(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 6379 });
  });

  test("redis: through an SSH tunnel, verify-ca checks the far end's name as a direct connection checks the host", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    const takenLocal = await applicationDataDuring(tunnelledLocal, () =>
      failedOpen(redisRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-ca") })),
    );
    expect(takenLocal).toBe(0);
    tunnel.forwardTo(tunnelledFar.port);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(redisRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-ca") })),
    );
    expect(takenFar).toBe(1);
  });

  test("redis: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address", async () => {
    const record = redisRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: { mode: "verify-system" } });
    let refused: { outcome: string; message: string } | undefined;
    const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
      refused = await openInTrustingChild(certificates.ca, record, { tunnelLocalPort: tunnelledLocal.port });
    });
    expect(takenLocal).toBe(0);
    expect(refused?.message).toContain(`Host: ${FAR_END_HOST}.`);
    // The child's runtime trusts the run-time CA: the far end's own leaf is taken.
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      openInTrustingChild(certificates.ca, record, { tunnelLocalPort: tunnelledFar.port }),
    );
    expect(takenFar).toBe(1);
  }, 60_000);
});
