/**
 * MySQL checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. verify-system and verify-full check the name as
 * well as the chain; verify-ca checks the chain only, as MySQL's own VERIFY_CA does; require checks nothing. A panel
 * with no mode, which a seed file may write, reads as verify-full.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it, against a local listener that greets as a MySQL server does and then completes the TLS handshake with a leaf of
 * a run-time CA (tests/helpers/tunnel-tls.ts). The SSH tunnel pool is stood in for the whole file: its local end is a
 * listener on 127.0.0.1 and its far end is the host the record names, `db.far.test`. "Accepted" means the listener
 * received application data after the handshake; "refused" means it did not, and the error names the host checked.
 *
 * mysql2 checks an IP identity against "localhost" on Node.js and against the dialled address on Bun, so a name check
 * for an IP address is refused by name before any socket opens, directly and through a tunnel.
 *
 * The direct cases dial `localhost`, so each listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address mysql2's own connect reaches; the tunnel cases bind
 * 127.0.0.1, the same step on every platform. verify-system trusts the runtime's store, which the runtime reads only at
 * start, so its cases run in a child process started with NODE_EXTRA_CA_CERTS naming the run-time CA.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { DatabaseConfigError } from "@/lib/db/errors";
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
/** Bound where `localhost` resolves first, presenting a leaf that names localhost. */
let directLocal: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the impostor's leaf, which names only the local forward. */
let tunnelledLocal: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the far end's own leaf. */
let tunnelledFar: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  const { address } = await lookup("localhost");
  directFar = await tlsListener({ leaf: certificates.far, preamble: "mysql", host: address });
  directLocal = await tlsListener({ leaf: certificates.local, preamble: "mysql", host: address });
  tunnelledLocal = await tlsListener({ leaf: certificates.local, preamble: "mysql" });
  tunnelledFar = await tlsListener({ leaf: certificates.far, preamble: "mysql" });
});

afterAll(async () => {
  await clearProviderCache();
  await Promise.all([directFar, directLocal, tunnelledLocal, tunnelledFar].map((listener) => listener.close()));
});

/** A MySQL record with a password generated for this run. */
function mysqlRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "mysql",
    host: "localhost",
    port: 3306,
    user: "reader",
    password: randomUUID(),
    database: "app",
    createdAt: new Date(),
    ...fields,
  };
}

function verifying(mode: SSLConfig["mode"]): SSLConfig {
  return { mode, caCert: certificates.ca };
}

/**
 * A panel with no mode, as a seed file may write one: the seed schema makes the mode optional and the seed filter hands
 * the panel on as an SSLConfig (src/lib/seed/connection-filter.ts), so the record type's required mode is not there.
 */
function panelWithNoMode(): SSLConfig {
  return { caCert: certificates.ca } as SSLConfig;
}

const IP_REFUSAL = (mode: string, address: string): string =>
  `TLS mode "${mode}" checks the server's name, and the MySQL driver cannot check that name for the IP address ` +
  `${address}. Use the host name the server's certificate carries, or verify-ca with the server's CA certificate.`;

describe("MySQL TLS identity, directly", () => {
  test("mysql: verify-full refuses a certificate that does not name the host it connects to", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(mysqlRecord({ port: directFar.port, ssl: verifying("verify-full") }));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
    expect(error?.message).toContain(FAR_END_HOST);
  });

  test("mysql: verify-system refuses a certificate that does not name the host it connects to", async () => {
    let refused: { outcome: string; message: string } | undefined;
    const takenFar = await applicationDataDuring(directFar, async () => {
      refused = await openInTrustingChild(
        certificates.ca,
        mysqlRecord({ port: directFar.port, ssl: { mode: "verify-system" } }),
      );
    });
    expect(takenFar).toBe(0);
    expect(refused?.message).toContain("Host: localhost.");
    // The child's runtime trusts the run-time CA: a leaf that names the host is taken.
    const takenLocal = await applicationDataDuring(directLocal, () =>
      openInTrustingChild(certificates.ca, mysqlRecord({ port: directLocal.port, ssl: { mode: "verify-system" } })),
    );
    expect(takenLocal).toBe(1);
  }, 60_000);

  test("mysql: verify-full accepts a certificate that names the host", async () => {
    const taken = await applicationDataDuring(directLocal, () =>
      failedOpen(mysqlRecord({ port: directLocal.port, ssl: verifying("verify-full") })),
    );
    expect(taken).toBe(1);
  });

  test("mysql: a panel with no mode checks the name as verify-full does, refusing a certificate that does not name the host", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(directFar, async () => {
      error = await failedOpen(mysqlRecord({ port: directFar.port, ssl: panelWithNoMode() }));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
  });

  test("mysql: verify-ca checks the chain only, as MySQL's VERIFY_CA does", async () => {
    const taken = await applicationDataDuring(directFar, () =>
      failedOpen(mysqlRecord({ port: directFar.port, ssl: verifying("verify-ca") })),
    );
    expect(taken).toBe(1);
  });

  test("mysql: verify-full to an IP address is refused by name before any socket opens", async () => {
    const before = tunnelledLocal.accepted();
    const error = await failedOpen(
      mysqlRecord({ host: "127.0.0.1", port: tunnelledLocal.port, ssl: verifying("verify-full") }),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(IP_REFUSAL("verify-full", "127.0.0.1"));
    expect(tunnelledLocal.accepted()).toBe(before);
  });
});

describe("MySQL TLS identity, through an SSH tunnel", () => {
  test("mysql: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    let error: Error | undefined;
    const taken = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(
        mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
      );
    });
    expect(taken).toBe(0);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 3306 });
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("mysql: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const before = tunnelledFar.accepted();
    const taken = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") })),
    );
    expect(taken).toBe(1);
    expect(tunnelledFar.accepted() - before).toBe(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 3306 });
  });

  test("mysql: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address", async () => {
    const record = mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: { mode: "verify-system" } });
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

  test("mysql: through an SSH tunnel, a panel with no mode checks the far end's name as verify-full does", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    let error: Error | undefined;
    const takenLocal = await applicationDataDuring(tunnelledLocal, async () => {
      error = await failedOpen(mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: panelWithNoMode() }));
    });
    expect(takenLocal).toBe(0);
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
    tunnel.forwardTo(tunnelledFar.port);
    const takenFar = await applicationDataDuring(tunnelledFar, () =>
      failedOpen(mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: panelWithNoMode() })),
    );
    expect(takenFar).toBe(1);
  });

  test("mysql: a panel with no mode to an IP address is refused by name as verify-full is", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const before = tunnelledFar.accepted();
    const error = await failedOpen(mysqlRecord({ host: "10.0.0.5", sshTunnel: tunnelOn(), ssl: panelWithNoMode() }));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(IP_REFUSAL("verify-full", "10.0.0.5"));
    expect(tunnelledFar.accepted()).toBe(before);
  });

  test("mysql: through an SSH tunnel whose far end is an IP address, verify-full is refused by name before any socket opens", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const before = tunnelledFar.accepted();
    const error = await failedOpen(
      mysqlRecord({ host: "10.0.0.5", sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(IP_REFUSAL("verify-full", "10.0.0.5"));
    expect(tunnelledFar.accepted()).toBe(before);
  });

  test("mysql: through an SSH tunnel, verify-ca checks the chain only, whatever the leaf names", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    const taken = await applicationDataDuring(tunnelledLocal, () =>
      failedOpen(mysqlRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-ca") })),
    );
    expect(taken).toBe(1);
  });

  test("mysql: through an SSH tunnel to a cloud host with no SSL panel, TLS is negotiated as it is directly", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    const before = tunnelledLocal.tlsRequests();
    await failedOpen(mysqlRecord({ host: "mysql.aws.far.test", sshTunnel: tunnelOn() }));
    expect(tunnelledLocal.tlsRequests() - before).toBe(1);
  });
});

/**
 * mysql2 reads no TLS mode from a connection string: `ssl-mode`, `sslmode` and `useSSL` become options it ignores, so a
 * string that asks for TLS through one of them would connect in plaintext. Such a string is refused by name before any
 * socket opens; a string that asks for no TLS, or for PREFERRED, connects as before, without TLS.
 */
describe("MySQL TLS a connection string asks for", () => {
  const STRING_TLS_REFUSAL = (parameter: string): string =>
    `The connection string asks for TLS with ${parameter}, which the MySQL driver does not read, so the connection ` +
    "would not be encrypted. Remove it from the connection string and choose the TLS mode under SSL / TLS instead.";

  const stringRecord = (query: string): DatabaseConnection =>
    mysqlRecord({ connectionString: `mysql://reader@127.0.0.1:${tunnelledLocal.port}/app${query}` });

  for (const parameter of [
    "ssl-mode=REQUIRED",
    "ssl-mode=VERIFY_CA",
    "ssl-mode=VERIFY_IDENTITY",
    "sslmode=required",
    "sslmode=verify_ca",
    "sslmode=Verify_Identity",
    "useSSL=true",
    "usessl=TRUE",
    // mysql2 reads `ssl` by that exact name only, so `SSL=true` is an option it ignores as well.
    "SSL=true",
  ]) {
    test(`mysql: a connection string with ${parameter} is refused by name before any socket opens`, async () => {
      const before = tunnelledLocal.accepted();
      const error = await failedOpen(stringRecord(`?${parameter}`));
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe(STRING_TLS_REFUSAL(parameter));
      expect(tunnelledLocal.accepted()).toBe(before);
    });
  }

  for (const query of ["?ssl-mode=DISABLED", "?sslmode=PREFERRED", "?useSSL=false", ""]) {
    test(`mysql: a connection string with ${query === "" ? "no TLS parameter" : query.slice(1)} connects as before, without TLS`, async () => {
      const accepted = tunnelledLocal.accepted();
      const tlsRequests = tunnelledLocal.tlsRequests();
      const error = await failedOpen(stringRecord(query));
      expect(error).not.toBeInstanceOf(DatabaseConfigError);
      expect(tunnelledLocal.accepted() - accepted).toBe(1);
      expect(tunnelledLocal.tlsRequests() - tlsRequests).toBe(0);
    });
  }
});
