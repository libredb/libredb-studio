/**
 * Prometheus checks its server's certificate against the server Studio means: the URL's host directly, the SSH tunnel's
 * far end through a tunnel, never the tunnel's local forward that the URL names then.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it, with the run-time CA pasted into the panel (tests/helpers/tunnel-tls.ts), against a local listener that completes
 * the TLS handshake with a leaf of that CA. The SSH tunnel pool is stood in for the whole file: its local end is a
 * listener on 127.0.0.1 and its far end is the host the record names, `db.far.test`. "Accepted" means the listener
 * received application data, the first request, after the handshake; "refused" means it did not. Through a tunnel the
 * error names the host the certificate was checked against; directly it keeps the runtime's code only.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { clearProviderCache, getOrCreateProvider } from "@/lib/db/factory";
import type { DatabaseConnection } from "@/lib/types";
import {
  FAR_END_HOST,
  fakeTunnel,
  type TlsListener,
  type TunnelTlsCertificates,
  tlsListener,
  tunnelOn,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

const tunnel = fakeTunnel();
mock.module("@/lib/ssh/tunnel", () => tunnel.exports);

let certificates: TunnelTlsCertificates;
/** On 127.0.0.1, presenting the impostor's leaf, which names only the local forward. */
let local: TlsListener;
/** On 127.0.0.1, presenting the far end's own leaf, which names only db.far.test. */
let far: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  local = await tlsListener({ leaf: certificates.local, preamble: "none" });
  far = await tlsListener({ leaf: certificates.far, preamble: "none" });
});

afterAll(async () => {
  await clearProviderCache();
  await Promise.all([local.close(), far.close()]);
});

/** A verify-full Prometheus record trusting the run-time CA, with a password generated for this run. */
function prometheusRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "prometheus",
    host: FAR_END_HOST,
    port: 9090,
    user: "reader",
    password: randomUUID(),
    ssl: { mode: "verify-full", caCert: certificates.ca },
    createdAt: new Date(),
    ...fields,
  };
}

/** Opens `record` and answers the error the open raised; the listeners close every connection, so none opens. */
async function failedOpen(record: DatabaseConnection): Promise<Error> {
  try {
    await getOrCreateProvider(record);
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the open to fail: every listener closes the connection after the first bytes");
}

/** How many connections `listener` saw take its certificate while `run` ran. */
async function applicationDataDuring(listener: TlsListener, run: () => Promise<unknown>): Promise<number> {
  const before = listener.applicationData();
  await run();
  return listener.applicationData() - before;
}

describe("Prometheus TLS identity, through an SSH tunnel", () => {
  test("prometheus: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    tunnel.forwardTo(local.port);
    let error: Error | undefined;
    const taken = await applicationDataDuring(local, async () => {
      error = await failedOpen(prometheusRecord({ sshTunnel: tunnelOn() }));
    });
    expect(taken).toBe(0);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 9090 });
    expect(error?.message).toBe(
      `The TLS connection to the server failed: the server's certificate does not name ${FAR_END_HOST}, the host the ` +
        "SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID). The request was not retried over plain HTTP.",
    );
  });

  test("prometheus: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    tunnel.forwardTo(far.port);
    const before = far.accepted();
    const taken = await applicationDataDuring(far, () => failedOpen(prometheusRecord({ sshTunnel: tunnelOn() })));
    expect(taken).toBe(1);
    expect(far.accepted() - before).toBe(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 9090 });
  });
});

describe("Prometheus TLS identity, directly", () => {
  test("prometheus: directly, verify-full still checks the certificate against the URL's host", async () => {
    let error: Error | undefined;
    const takenFar = await applicationDataDuring(far, async () => {
      error = await failedOpen(prometheusRecord({ host: "127.0.0.1", port: far.port }));
    });
    expect(takenFar).toBe(0);
    expect(error?.message).toBe(
      "The TLS connection to the server failed (ERR_TLS_CERT_ALTNAME_INVALID). The request was not retried over plain HTTP.",
    );
    const takenLocal = await applicationDataDuring(local, () =>
      failedOpen(prometheusRecord({ host: "127.0.0.1", port: local.port })),
    );
    expect(takenLocal).toBe(1);
  });
});
