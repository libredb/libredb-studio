/**
 * MongoDB checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. The driver checks each server against the host
 * it dials, which through a tunnel is the local forward core wrote into the URI, so through a tunnel the provider hands
 * the driver the far end's name and the check for it. A direct connection hands neither: the driver checks each member
 * of a replica set against the name it dials, and one name bound for every connection would refuse the other members.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it, against a local listener that completes the TLS handshake from the first byte, as a TLS-only mongod does, with a
 * leaf of a run-time CA (tests/helpers/tunnel-tls.ts). The SSH tunnel pool is stood in for the whole file: its local
 * end is a listener on 127.0.0.1 and its far end is the host the record names, `db.far.test`. "Accepted" means the
 * listener received application data on at least one connection after the handshake; "refused" means it did not, and
 * the error names the host checked.
 *
 * The direct case dials `localhost`, so its listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address the driver's own connect reaches; the tunnel cases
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

/** A MongoDB record with a password generated for this run. */
function mongodbRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "mongodb",
    host: "localhost",
    port: 27017,
    user: "reader",
    password: randomUUID(),
    database: "app",
    createdAt: new Date(),
    ...fields,
  };
}

/**
 * The open's own deadline. The driver keeps selecting a server for 30 seconds while every connection fails, and the
 * provider answers within the request's deadline with the refusal its monitoring saw, so a short one keeps each case
 * short. Each connection the driver opens in that time is one more the listener counts, so an accepted certificate
 * reads as at least one.
 */
const OPEN_OPTIONS = { queryTimeout: 3_000 };

function verifying(mode: SSLConfig["mode"]): SSLConfig {
  return { mode, caCert: certificates.ca };
}

describe("MongoDB TLS identity, directly", () => {
  test("mongodb: directly, verify-full still checks the host it dials", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(mongodbRecord({ port: directFar.port, ssl: verifying("verify-full") }), OPEN_OPTIONS);
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });
});

describe("MongoDB TLS identity, through an SSH tunnel", () => {
  test("mongodb: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    let error: Error | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(
        mongodbRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
        OPEN_OPTIONS,
      );
    });
    expect(taken).toBe(0);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 27017 });
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("mongodb: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const taken = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(
        mongodbRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
        OPEN_OPTIONS,
      ),
    );
    expect(taken).toBeGreaterThan(0);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 27017 });
  });

  test("mongodb: through an SSH tunnel, verify-ca checks the far end's name as a direct connection checks the host", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    const takenLocal = await applicationDataDuring(tunnelledLocal, () =>
      failedOpen(
        mongodbRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-ca") }),
        OPEN_OPTIONS,
      ),
    );
    expect(takenLocal).toBe(0);
    tunnel.forwardTo(tunnelledFar.port);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(
        mongodbRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-ca") }),
        OPEN_OPTIONS,
      ),
    );
    expect(takenFar).toBeGreaterThan(0);
  }, 20_000);

  test("mongodb: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address", async () => {
    const record = mongodbRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: { mode: "verify-system" } });
    let refused: { outcome: string; message: string } | undefined;
    const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
      refused = await openInTrustingChild(certificates.ca, record, {
        tunnelLocalPort: tunnelledLocal.port,
        providerOptions: OPEN_OPTIONS,
      });
    });
    expect(takenLocal).toBe(0);
    expect(refused?.message).toContain(`Host: ${FAR_END_HOST}.`);
    // The child's runtime trusts the run-time CA: the far end's own leaf is taken.
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      openInTrustingChild(certificates.ca, record, {
        tunnelLocalPort: tunnelledFar.port,
        providerOptions: OPEN_OPTIONS,
      }),
    );
    expect(takenFar).toBeGreaterThan(0);
  }, 60_000);
});
