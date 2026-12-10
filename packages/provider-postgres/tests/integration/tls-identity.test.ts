/**
 * PostgreSQL checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. pg sends a server name only for a host that is
 * not an IP address and node:tls checks the certificate against the host it dials, which through a tunnel is the local
 * forward Studio hands the open as the connection's host, so through a tunnel the session hands pg the far end's name
 * and the check for it. A direct connection keeps pg's own check of the host it dials.
 *
 * The six cases of Studio's tests/unit/db/postgres/tunnel-tls-identity.test.ts (at 704cd08d5), their titles kept, over
 * the package's session (`PostgresSession.connect`) and the real `pg` of the workspace install, against a local
 * listener that answers PostgreSQL's SSLRequest and then completes the TLS handshake with a leaf of a run-time
 * authority (tests/helpers/ssl-request-listener.ts). Studio's tunnel pool is not the package's: Studio opens the tunnel
 * and hands the open its local end as the connection's host and port and its far end as `ctx.tunnelFarEnd`, so each
 * tunnel case hands exactly that, the local end a listener on 127.0.0.1 and the far end `db.far.test` or a cloud host.
 * Which far end Studio's pool dials (the legacy cases' `tunnel.dials`) is Studio's test, not this one. "Accepted" means
 * the listener received application data after the handshake; "refused" means it did not, and the error names the
 * host checked.
 *
 * Every socket dials through the open's egress service, which the tests' stand-in answers with 127.0.0.1 for any name
 * (tests/helpers/open-context.ts), so the direct case names `localhost` and reaches the listener on 127.0.0.1, the same
 * step on Linux, macOS and Windows. verify-system trusts the runtime's store, which the runtime reads only at start, so
 * its case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time authority
 * (tests/helpers/tls-trust-child.ts).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenContext, TlsSettings } from "@libredb/provider-sdk/calls";
import { PostgresError } from "../../src/errors";
import { PostgresSession } from "../../src/session";
import { openContext } from "../helpers/open-context";
import { sslRequestListener } from "../helpers/ssl-request-listener";
import {
  FAR_END_HOST,
  type TlsListener,
  type TunnelTlsCertificates,
  tunnelTlsCertificates,
} from "../helpers/tls-material";
import type { ChildOpen, TrustChildContext } from "../helpers/tls-trust-child";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-trust-child.ts");
/** A child's whole run: start, import the package, open once. */
const CHILD_MS = 60_000;

let certificates: TunnelTlsCertificates;
/** Presents a leaf that names only db.far.test, reached directly as `localhost`. */
let directFar: TlsListener;
/** The tunnel's local end, presenting the impostor's leaf, which names only the local forward. */
let tunnelledLocal: TlsListener;
/** The tunnel's local end, presenting the far end's own leaf. */
let tunnelledFar: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  directFar = await sslRequestListener({ leaf: certificates.far });
  tunnelledLocal = await sslRequestListener({ leaf: certificates.local });
  tunnelledFar = await sslRequestListener({ leaf: certificates.far });
});

afterAll(async () => {
  await Promise.all([directFar, tunnelledLocal, tunnelledFar].map((listener) => listener.close()));
});

/** The open's context of a connection to `host` at `listener`'s port, with a password generated for this run. */
function directly(listener: TlsListener, host: string, tls?: TlsSettings): TrustChildContext {
  return {
    connection: { host, port: listener.port, user: "reader", password: randomUUID(), database: "app" },
    ...(tls === undefined ? {} : { tls }),
  };
}

/** The open's context through the tunnel: its local end `listener` on 127.0.0.1, its far end `farEnd`. */
function throughTunnel(listener: TlsListener, farEnd: string, tls?: TlsSettings): TrustChildContext {
  return { ...directly(listener, "127.0.0.1", tls), tunnelFarEnd: { host: farEnd, port: 5432 } };
}

function verifying(mode: TlsSettings["mode"]): TlsSettings {
  return { mode, caCert: certificates.ca };
}

/**
 * Opens `context` once in this process and answers the error the open raised. Every listener closes a connection once
 * the client sends application data, so an open that reaches a server fails; one that does not fail is a fault of the
 * test.
 */
async function failedOpen(context: TrustChildContext): Promise<PostgresError> {
  const { connection, ...rest } = context;
  const session = new PostgresSession(openContext(connection, rest as Partial<Omit<OpenContext, "connection">>));
  try {
    await session.connect();
  } catch (error) {
    if (error instanceof PostgresError) return error;
    throw error;
  }
  await session.disconnect();
  throw new Error("expected the open to fail: every listener closes the connection after the handshake");
}

/** Opens `context` in a child whose runtime trusts the run-time authority through NODE_EXTRA_CA_CERTS. */
async function openInTrustingChild(context: TrustChildContext): Promise<ChildOpen> {
  const dir = mkdtempSync(join(tmpdir(), "postgres-tls-trust-"));
  try {
    const caFile = join(dir, "ca.pem");
    writeFileSync(caFile, certificates.ca);
    const child = Bun.spawn([process.execPath, CHILD, JSON.stringify(context)], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile },
      stdout: "pipe",
      stderr: "pipe",
      timeout: CHILD_MS,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`the trust child exited ${exitCode}: ${stderr.trim()}`);
    return JSON.parse(stdout.trim()) as ChildOpen;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How many connections `listener` saw take its certificate while `run` ran. */
async function applicationDataDuring(listener: TlsListener, run: () => Promise<unknown>): Promise<number> {
  const before = listener.applicationData();
  await run();
  return listener.applicationData() - before;
}

describe("PostgreSQL TLS identity, directly", () => {
  test("postgres: directly, verify-full still checks the host it dials", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(directly(directFar, "localhost", verifying("verify-full")));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });
});

describe("PostgreSQL TLS identity, through an SSH tunnel", () => {
  test("postgres: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    let error: PostgresError | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(throughTunnel(tunnelledLocal, FAR_END_HOST, verifying("verify-full")));
    });
    expect(taken).toBe(0);
    expect(error?.kind).toBe("connection");
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("postgres: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const taken = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(throughTunnel(tunnelledFar, FAR_END_HOST, verifying("verify-full"))),
    );
    expect(taken).toBe(1);
  });

  test("postgres: through an SSH tunnel, verify-ca checks the far end's name as a direct connection checks the host", async () => {
    const takenLocal = await applicationDataDuring(tunnelledLocal, () =>
      failedOpen(throughTunnel(tunnelledLocal, FAR_END_HOST, verifying("verify-ca"))),
    );
    expect(takenLocal).toBe(0);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(throughTunnel(tunnelledFar, FAR_END_HOST, verifying("verify-ca"))),
    );
    expect(takenFar).toBe(1);
  });

  test(
    "postgres: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address",
    async () => {
      const system: TlsSettings = { mode: "verify-system" };
      let refused: ChildOpen | undefined;
      const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
        refused = await openInTrustingChild(throughTunnel(tunnelledLocal, FAR_END_HOST, system));
      });
      expect(takenLocal).toBe(0);
      expect(refused?.outcome).toBe("connection");
      expect(refused?.message).toContain(`Host: ${FAR_END_HOST}.`);
      // The child's runtime trusts the run-time authority: the far end's own leaf is taken.
      const takenFar = await applicationDataDuring(tunnelledFar, () =>
        openInTrustingChild(throughTunnel(tunnelledFar, FAR_END_HOST, system)),
      );
      expect(takenFar).toBe(1);
    },
    2 * CHILD_MS,
  );

  test("postgres: through an SSH tunnel to a cloud host with no SSL panel, TLS is negotiated as it is directly", async () => {
    const before = tunnelledLocal.tlsRequests();
    await failedOpen(throughTunnel(tunnelledLocal, "postgres.aws.far.test"));
    expect(tunnelledLocal.tlsRequests() - before).toBe(1);
  });
});
