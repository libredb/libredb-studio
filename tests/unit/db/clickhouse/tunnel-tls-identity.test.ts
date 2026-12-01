/**
 * ClickHouse's legacy provider checking its server's certificate against the server Studio means: ClickHouse's cases
 * moved out of the shared test tests/security/tunnel-tls-identity-http.test.ts, each with its title, describe path,
 * inputs and assertions kept (each describe's walk as a one-row `test.each`, so the printed titles are the same, and
 * the direct refusal pinned for ClickHouse alone asserted unconditionally), and the file's child harness copied. The
 * rule over the other HTTP engines stays in the shared file.
 *
 * ClickHouse verifies against the runtime's store in every mode but disable, and reads no CA from the panel, so every
 * case opens its connection in a child process started with NODE_EXTRA_CA_CERTS naming the run-time CA
 * (`openInTrustingChild`, tests/helpers/tunnel-tls.ts), through the real `getOrCreateProvider`. In a tunnel case the
 * child stands in the SSH tunnel pool, its local end a listener on 127.0.0.1 and its far end the record's host,
 * `db.far.test`. "Accepted" means the listener received application data, the first request, after the handshake;
 * "refused" means it did not. The listeners close every connection after the first bytes, so no open succeeds.
 * ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import {
  FAR_END_HOST,
  openInTrustingChild,
  type TlsListener,
  type TunnelTlsCertificates,
  tlsListener,
  tunnelOn,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

const CHILD_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 90_000;

const ENGINES: readonly DatabaseType[] = ["clickhouse"];

/**
 * What each engine's connect failure says when the certificate does not name the far end: the host it was checked
 * against, the one the record names, in one sentence for every engine, and never the names the certificate does carry.
 */
const CHECKED_NAME_SENTENCE = `the server's certificate does not name ${FAR_END_HOST}, the host the SSH tunnel forwards to`;

/** The names the impostor's leaf carries (tests/helpers/tunnel-tls.ts), none of which a refusal repeats. */
const IMPOSTOR_NAMES: readonly string[] = ["localhost", "altnames", "DNS:", "IP Address:"];

/** ClickHouse's refusal of a direct connection, pinned as it read before the tunnel sentence existed. */
const DIRECT_CLICKHOUSE_REFUSAL = (port: number): string =>
  `Failed to connect to ClickHouse: ClickHouse request failed: TLS connection to 127.0.0.1:${port} failed (ERR_TLS_CERT_ALTNAME_INVALID)`;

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
  await Promise.all([local.close(), far.close()]);
});

/** A verify-full record of `type`, with a password generated for this run. */
function record(type: DatabaseType, fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type,
    host: FAR_END_HOST,
    port: 8443,
    user: "reader",
    password: randomUUID(),
    ssl: { mode: "verify-full" },
    createdAt: new Date(),
    ...fields,
  };
}

/** How many connections `listener` saw take its certificate while `run` ran. */
async function applicationDataDuring(listener: TlsListener, run: () => Promise<unknown>): Promise<number> {
  const before = listener.applicationData();
  await run();
  return listener.applicationData() - before;
}

describe("HTTP engines' TLS identity, through an SSH tunnel", () => {
  test.each(ENGINES)(
    "%s: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address",
    async (type) => {
      const taken = await applicationDataDuring(local, async () => {
        const open = await openInTrustingChild(certificates.ca, record(type, { sshTunnel: tunnelOn() }), {
          timeoutMs: CHILD_TIMEOUT_MS,
          tunnelLocalPort: local.port,
        });
        expect(open.outcome).toBe("ConnectionError");
        expect(open.message).toContain(CHECKED_NAME_SENTENCE);
        for (const name of IMPOSTOR_NAMES) expect(open.message).not.toContain(name);
      });
      expect(taken).toBe(0);
      expect(local.accepted()).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  test.each(ENGINES)(
    "%s: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end",
    async (type) => {
      const taken = await applicationDataDuring(far, () =>
        openInTrustingChild(certificates.ca, record(type, { sshTunnel: tunnelOn() }), {
          timeoutMs: CHILD_TIMEOUT_MS,
          tunnelLocalPort: far.port,
        }),
      );
      expect(taken).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("HTTP engines' TLS identity, directly", () => {
  test.each(ENGINES)(
    "%s: directly, verify-full still checks the certificate against the URL's host",
    async (type) => {
      let refusal: Awaited<ReturnType<typeof openInTrustingChild>> | undefined;
      const takenFar = await applicationDataDuring(far, async () => {
        refusal = await openInTrustingChild(certificates.ca, record(type, { host: "127.0.0.1", port: far.port }), {
          timeoutMs: CHILD_TIMEOUT_MS,
        });
      });
      expect(takenFar).toBe(0);
      expect(refusal?.outcome).toBe("ConnectionError");
      expect(refusal?.message).not.toContain("SSH tunnel");
      expect(refusal?.message).toBe(DIRECT_CLICKHOUSE_REFUSAL(far.port));
      const takenLocal = await applicationDataDuring(local, () =>
        openInTrustingChild(certificates.ca, record(type, { host: "127.0.0.1", port: local.port }), {
          timeoutMs: CHILD_TIMEOUT_MS,
        }),
      );
      expect(takenLocal).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
