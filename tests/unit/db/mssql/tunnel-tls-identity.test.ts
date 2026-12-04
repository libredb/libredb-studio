/**
 * SQL Server checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. An Azure SQL host with no SSL panel is verified
 * through a tunnel as it is directly, since the far end, not the local forward, is the host that names Azure.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it, against a local listener that answers tedious's PRELOGIN and completes the TLS handshake inside it with a leaf of
 * a run-time CA (tests/helpers/tds-prelogin-listener.ts). "Accepted" means the listener received application data, the
 * client's LOGIN7, after the handshake; "refused" means it did not, and the error names the host checked.
 *
 * tedious reads no CA from the panel: every verifying mode trusts the runtime's store, which the runtime reads only at
 * start, so every case runs in a child process started with NODE_EXTRA_CA_CERTS naming the run-time CA, with its own
 * stood-in SSH tunnel pool whose local end is the listener and whose far end is the host the record names
 * (`openInTrustingChild`). Every listener binds 127.0.0.1 and the direct case dials 127.0.0.1, the same step on Linux,
 * macOS and Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { DatabaseConnection, SSLConfig } from "@/lib/types";
import { tdsPreloginListener } from "../../../helpers/tds-prelogin-listener";
import {
  type ChildOpen,
  FAR_END_HOST,
  openInTrustingChild,
  type TlsListener,
  type TunnelTlsCertificates,
  tunnelOn,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

/** An Azure SQL Database host, which SQL Server verifies with no SSL panel. */
const AZURE_HOST = "studio.database.windows.net";
/** A child's whole run: start, import Studio, open once. */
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

/** A SQL Server record with a password generated for this run. */
function mssqlRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "mssql",
    host: "127.0.0.1",
    port: 1433,
    user: "reader",
    password: randomUUID(),
    database: "app",
    createdAt: new Date(),
    ...fields,
  };
}

const verifyFull: SSLConfig = { mode: "verify-full" };

/** Opens `record` in a trusting child, through a stood-in tunnel to `listener` when the record's tunnel is on. */
function openAgainst(listener: TlsListener, record: DatabaseConnection): Promise<ChildOpen> {
  return openInTrustingChild(certificates.ca, record, {
    timeoutMs: CHILD_MS,
    ...(record.sshTunnel?.enabled ? { tunnelLocalPort: listener.port } : {}),
  });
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
      const [takenFar, refused] = await takenDuring(farLeaf, () =>
        openAgainst(farLeaf, mssqlRecord({ port: farLeaf.port, ssl: verifyFull })),
      );
      expect(takenFar).toBe(0);
      expect(refused.message).toContain("does not match certificate's altnames: IP: 127.0.0.1 ");
      const [takenLocal] = await takenDuring(localLeaf, () =>
        openAgainst(localLeaf, mssqlRecord({ port: localLeaf.port, ssl: verifyFull })),
      );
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
        openAgainst(localLeaf, mssqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifyFull })),
      );
      expect(taken).toBe(0);
      expect(refused.outcome).toBe("ConnectionError");
      expect(refused.message).toContain(`Host: ${FAR_END_HOST}.`);
    },
    CHILD_MS,
  );

  test(
    "mssql: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end",
    async () => {
      const before = farLeaf.accepted();
      const [taken] = await takenDuring(farLeaf, () =>
        openAgainst(farLeaf, mssqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifyFull })),
      );
      expect(taken).toBe(1);
      expect(farLeaf.accepted() - before).toBe(1);
    },
    CHILD_MS,
  );

  test(
    "mssql: through an SSH tunnel to an Azure SQL host with no SSL panel, the certificate is verified as it is directly",
    async () => {
      const [taken, refused] = await takenDuring(localLeaf, () =>
        openAgainst(localLeaf, mssqlRecord({ host: AZURE_HOST, sshTunnel: tunnelOn() })),
      );
      expect(taken).toBe(0);
      expect(refused.message).toContain(`Host: ${AZURE_HOST}.`);
    },
    CHILD_MS,
  );
});
