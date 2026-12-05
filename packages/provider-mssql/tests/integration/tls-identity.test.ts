/**
 * SQL Server checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. An Azure SQL host with no SSL panel is verified
 * through a tunnel as it is directly, since the far end, not the local forward, is the host that names Azure.
 *
 * The four cases of Studio's tests/unit/db/mssql/tunnel-tls-identity.test.ts (at 99045ca7a), their titles kept, over the
 * package's session (`MssqlSession.connect`) and the real `mssql` and tedious of the workspace install, against a local
 * listener that answers tedious's PRELOGIN and completes the TLS handshake inside it with a leaf of a run-time authority
 * (tests/helpers/tds-prelogin-listener.ts). Studio's tunnel pool is not the package's: Studio opens the tunnel and hands
 * the open its local end as the connection's host and port and its far end as `ctx.tunnelFarEnd`, so each tunnel case
 * hands exactly that, the local end a listener on 127.0.0.1 and the far end `db.far.test` or the Azure host. Which far
 * end Studio's pool dials is Studio's test, not this one. "Accepted" means the listener received application data, the
 * client's LOGIN7, after the handshake; "refused" means it did not, and the error names the host checked.
 *
 * tedious reads no authority from the panel: every verifying mode trusts the runtime's store, which the runtime reads
 * only at start, so every case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time authority
 * (tests/helpers/tls-trust-child.ts). Every listener binds 127.0.0.1 and every case dials 127.0.0.1, the same step on
 * Linux, macOS and Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import { tdsPreloginListener } from "../helpers/tds-prelogin-listener";
import {
  FAR_END_HOST,
  type TlsListener,
  type TunnelTlsCertificates,
  tunnelTlsCertificates,
} from "../helpers/tls-material";
import type { ChildOpen, TrustChildContext } from "../helpers/tls-trust-child";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-trust-child.ts");

/** An Azure SQL Database host, which SQL Server verifies with no SSL panel. */
const AZURE_HOST = "studio.database.windows.net";
/** A child's whole run: start, import the package, open once. */
const CHILD_MS = 60_000;

let certificates: TunnelTlsCertificates;
/** Presents the impostor's leaf, which names only the local forward (127.0.0.1, localhost, ::1). */
let localLeaf: TlsListener;
/** Presents the far end's own leaf, which names only db.far.test. */
let farLeaf: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  localLeaf = await tdsPreloginListener({ leaf: certificates.local });
  farLeaf = await tdsPreloginListener({ leaf: certificates.far });
});

afterAll(async () => {
  await Promise.all([localLeaf, farLeaf].map((listener) => listener.close()));
});

const verifyFull: TlsSettings = { mode: "verify-full" };

/** The open's context of a connection dialled at `listener` on 127.0.0.1, with a password generated for this run. */
function directly(listener: TlsListener, tls?: TlsSettings): TrustChildContext {
  return {
    connection: { host: "127.0.0.1", port: listener.port, user: "reader", password: randomUUID(), database: "app" },
    ...(tls === undefined ? {} : { tls }),
  };
}

/** The open's context through the tunnel: its local end `listener` on 127.0.0.1, its far end `farEnd`. */
function throughTunnel(listener: TlsListener, farEnd: string, tls?: TlsSettings): TrustChildContext {
  return { ...directly(listener, tls), tunnelFarEnd: { host: farEnd, port: 1433 } };
}

/** Opens `context` in a child whose runtime trusts the run-time authority through NODE_EXTRA_CA_CERTS. */
async function openAgainst(context: TrustChildContext): Promise<ChildOpen> {
  const dir = mkdtempSync(join(tmpdir(), "mssql-tls-trust-"));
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

/** How many connections `listener` saw take its certificate while `run` ran, and how the open ended. */
async function takenDuring(listener: TlsListener, run: () => Promise<ChildOpen>): Promise<[number, ChildOpen]> {
  const before = listener.applicationData();
  const outcome = await run();
  return [listener.applicationData() - before, outcome];
}

describe("SQL Server TLS identity, directly", () => {
  test(
    "mssql: verify-full checks the certificate against the host it connects to",
    async () => {
      const [takenFar, refused] = await takenDuring(farLeaf, () => openAgainst(directly(farLeaf, verifyFull)));
      expect(takenFar).toBe(0);
      expect(refused.message).toContain("does not match certificate's altnames: IP: 127.0.0.1 ");
      const [takenLocal] = await takenDuring(localLeaf, () => openAgainst(directly(localLeaf, verifyFull)));
      expect(takenLocal).toBe(1);
    },
    2 * CHILD_MS,
  );
});

describe("SQL Server TLS identity, through an SSH tunnel", () => {
  test(
    "mssql: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address",
    async () => {
      const [taken, refused] = await takenDuring(localLeaf, () =>
        openAgainst(throughTunnel(localLeaf, FAR_END_HOST, verifyFull)),
      );
      expect(taken).toBe(0);
      expect(refused.outcome).toBe("connection");
      expect(refused.message).toContain(`Host: ${FAR_END_HOST}.`);
    },
    CHILD_MS,
  );

  test(
    "mssql: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end",
    async () => {
      const before = farLeaf.accepted();
      const [taken] = await takenDuring(farLeaf, () => openAgainst(throughTunnel(farLeaf, FAR_END_HOST, verifyFull)));
      expect(taken).toBe(1);
      expect(farLeaf.accepted() - before).toBe(1);
    },
    CHILD_MS,
  );

  test(
    "mssql: through an SSH tunnel to an Azure SQL host with no SSL panel, the certificate is verified as it is directly",
    async () => {
      const [taken, refused] = await takenDuring(localLeaf, () => openAgainst(throughTunnel(localLeaf, AZURE_HOST)));
      expect(taken).toBe(0);
      expect(refused.message).toContain(`Host: ${AZURE_HOST}.`);
    },
    CHILD_MS,
  );
});
