/**
 * MySQL checks its server's certificate against the server Studio means: the connection's host directly, the SSH
 * tunnel's far end through a tunnel, never the tunnel's local forward. verify-system and verify-full check the name as
 * well as the chain; verify-ca checks the chain only, as MySQL's own VERIFY_CA does; require checks nothing.
 *
 * The cases of Studio's tests/unit/db/mysql/tunnel-tls-identity.test.ts (at a3e79b594), their titles kept, over the
 * package's session (`MysqlSession.connect`) and the real `mysql2` of the workspace install, against a local listener
 * that greets as a MySQL server does and then completes the TLS handshake with a leaf of a run-time authority
 * (tests/helpers/tls-material.ts). Studio's tunnel pool is not the package's: Studio opens the tunnel and hands the open
 * its local end as the connection's host and port and its far end as `ctx.tunnelFarEnd`, so each tunnel case hands
 * exactly that, the local end a listener on 127.0.0.1 and the far end `db.far.test`. Which far end Studio's pool dials
 * is Studio's test, not this one. "Accepted" means the listener received application data after the handshake;
 * "refused" means it did not, and the error names the host checked.
 *
 * Three titles of the legacy file are gone with the move, because their subject is: a panel with no mode, which a seed
 * file could write, cannot reach a package, since the SDK's TLS settings always carry a mode ("mysql: a panel with no
 * mode checks the name as verify-full does, refusing a certificate that does not name the host", "mysql: through an
 * SSH tunnel, a panel with no mode checks the far end's name as verify-full does" and "mysql: a panel with no mode to
 * an IP address is refused by name as verify-full is").
 *
 * mysql2 checks an IP identity against "localhost" on Node.js and against the dialled address on Bun, so a name check
 * for an IP address is refused by name before any socket opens, directly and through a tunnel.
 *
 * Every socket dials through the open's egress service, which the tests' open context answers with 127.0.0.1 for any
 * name, so the direct cases name `localhost` and reach a listener on 127.0.0.1: the same step on Linux, macOS and
 * Windows. verify-system trusts the runtime's store, which the runtime reads only at start, so its cases run in a child
 * process started with NODE_EXTRA_CA_CERTS naming the run-time authority (tests/helpers/tls-trust-child.ts).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectionFieldValues, TlsSettings } from "@libredb/provider-sdk/calls";
import { MysqlError } from "../../src/errors";
import { MysqlSession } from "../../src/session";
import { openContext } from "../helpers/open-context";
import {
  FAR_END_HOST,
  mysqlTlsListener,
  type TlsListener,
  type TunnelTlsCertificates,
  tunnelTlsCertificates,
} from "../helpers/tls-material";
import type { ChildOpen, TrustChildContext } from "../helpers/tls-trust-child";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-trust-child.ts");
/** A child's whole run: start, import the package, open once. */
const CHILD_MS = 60_000;

let certificates: TunnelTlsCertificates;
/** Presents a leaf that names only db.far.test: the far end's own leaf. */
let farLeaf: TlsListener;
/** Presents the impostor's leaf, which names only the local forward (localhost, 127.0.0.1, ::1). */
let localLeaf: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  farLeaf = await mysqlTlsListener(certificates.far);
  localLeaf = await mysqlTlsListener(certificates.local);
});

afterAll(async () => {
  await Promise.all([farLeaf, localLeaf].map((listener) => listener.close()));
});

/** The open's context of a MySQL connection, with a password generated for this run. */
function mysqlRecord(
  fields: ConnectionFieldValues,
  tls?: TlsSettings,
  tunnelFarEnd?: TrustChildContext["tunnelFarEnd"],
): TrustChildContext {
  return {
    connection: { host: "localhost", port: 3306, user: "reader", password: randomUUID(), database: "app", ...fields },
    ...(tls === undefined ? {} : { tls }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
  };
}

/** Through the tunnel: its local end `listener` on 127.0.0.1, its far end `farEnd` at MySQL's port. */
function tunnelled(listener: TlsListener, farEnd: string, tls?: TlsSettings): TrustChildContext {
  return mysqlRecord({ host: "127.0.0.1", port: listener.port }, tls, { host: farEnd, port: 3306 });
}

function verifying(mode: TlsSettings["mode"]): TlsSettings {
  return { mode, caCert: certificates.ca };
}

/**
 * Opens `context` in this process and answers the error the open raised. Every listener closes a connection once the
 * client sends application data, so an open that reaches a server fails; one that does not fail is a fault of the
 * test.
 */
async function failedOpen(context: TrustChildContext): Promise<Error> {
  const { connection, ...rest } = context;
  try {
    const session = new MysqlSession(openContext(connection, rest));
    await session.connect();
    await session.disconnect();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the open to fail: every listener closes the connection after the handshake");
}

/** Opens `context` in a child whose runtime trusts the run-time authority through NODE_EXTRA_CA_CERTS. */
async function openInTrustingChild(context: TrustChildContext): Promise<ChildOpen> {
  const dir = mkdtempSync(join(tmpdir(), "mysql-tls-trust-"));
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

/** The contract kind `error` is raised to Studio as; anything but the package's own error fails the case. */
function kindOf(error: unknown): string {
  expect(error).toBeInstanceOf(MysqlError);
  return (error as MysqlError).kind;
}

const IP_REFUSAL = (mode: string, address: string): string =>
  `TLS mode "${mode}" checks the server's name, and the MySQL driver cannot check that name for the IP address ` +
  `${address}. Use the host name the server's certificate carries, or verify-ca with the server's CA certificate.`;

describe("MySQL TLS identity, directly", () => {
  test("mysql: verify-full refuses a certificate that does not name the host it connects to", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(farLeaf, async () => {
      error = await failedOpen(mysqlRecord({ port: farLeaf.port }, verifying("verify-full")));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain("Host: localhost.");
    expect(error?.message).toContain(FAR_END_HOST);
  });

  test(
    "mysql: verify-system refuses a certificate that does not name the host it connects to",
    async () => {
      let refused: ChildOpen | undefined;
      const takenFar = await applicationDataDuring(farLeaf, async () => {
        refused = await openInTrustingChild(mysqlRecord({ port: farLeaf.port }, { mode: "verify-system" }));
      });
      expect(takenFar).toBe(0);
      expect(refused?.message).toContain("Host: localhost.");
      // The child's runtime trusts the run-time authority: a leaf that names the host is taken.
      const takenLocal = await applicationDataDuring(localLeaf, () =>
        openInTrustingChild(mysqlRecord({ port: localLeaf.port }, { mode: "verify-system" })),
      );
      expect(takenLocal).toBe(1);
    },
    2 * CHILD_MS,
  );

  test("mysql: verify-full accepts a certificate that names the host", async () => {
    const taken = await applicationDataDuring(localLeaf, () =>
      failedOpen(mysqlRecord({ port: localLeaf.port }, verifying("verify-full"))),
    );
    expect(taken).toBe(1);
  });

  test("mysql: verify-ca checks the chain only, as MySQL's VERIFY_CA does", async () => {
    const taken = await applicationDataDuring(farLeaf, () =>
      failedOpen(mysqlRecord({ port: farLeaf.port }, verifying("verify-ca"))),
    );
    expect(taken).toBe(1);
  });

  test("mysql: verify-full to an IP address is refused by name before any socket opens", async () => {
    const before = localLeaf.accepted();
    const error = await failedOpen(mysqlRecord({ host: "127.0.0.1", port: localLeaf.port }, verifying("verify-full")));
    expect(kindOf(error)).toBe("config");
    expect(error.message).toBe(IP_REFUSAL("verify-full", "127.0.0.1"));
    expect(localLeaf.accepted()).toBe(before);
  });
});

describe("MySQL TLS identity, through an SSH tunnel", () => {
  test("mysql: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    let error: Error | undefined;
    const taken = await applicationDataDuring(localLeaf, async () => {
      error = await failedOpen(tunnelled(localLeaf, FAR_END_HOST, verifying("verify-full")));
    });
    expect(taken).toBe(0);
    expect(error?.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("mysql: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const before = farLeaf.accepted();
    const taken = await applicationDataDuring(farLeaf, () =>
      failedOpen(tunnelled(farLeaf, FAR_END_HOST, verifying("verify-full"))),
    );
    expect(taken).toBe(1);
    expect(farLeaf.accepted() - before).toBe(1);
  });

  test(
    "mysql: through an SSH tunnel, verify-system refuses a certificate that names only the tunnel's local address",
    async () => {
      let refused: ChildOpen | undefined;
      const takenLocal = await applicationDataDuring(localLeaf, async () => {
        refused = await openInTrustingChild(tunnelled(localLeaf, FAR_END_HOST, { mode: "verify-system" }));
      });
      expect(takenLocal).toBe(0);
      expect(refused?.message).toContain(`Host: ${FAR_END_HOST}.`);
      // The child's runtime trusts the run-time authority: the far end's own leaf is taken.
      const takenFar = await applicationDataDuring(farLeaf, () =>
        openInTrustingChild(tunnelled(farLeaf, FAR_END_HOST, { mode: "verify-system" })),
      );
      expect(takenFar).toBe(1);
    },
    2 * CHILD_MS,
  );

  test("mysql: through an SSH tunnel whose far end is an IP address, verify-full is refused by name before any socket opens", async () => {
    const before = farLeaf.accepted();
    const error = await failedOpen(tunnelled(farLeaf, "10.0.0.5", verifying("verify-full")));
    expect(kindOf(error)).toBe("config");
    expect(error.message).toBe(IP_REFUSAL("verify-full", "10.0.0.5"));
    expect(farLeaf.accepted()).toBe(before);
  });

  test("mysql: through an SSH tunnel, verify-ca checks the chain only, whatever the leaf names", async () => {
    const taken = await applicationDataDuring(localLeaf, () =>
      failedOpen(tunnelled(localLeaf, FAR_END_HOST, verifying("verify-ca"))),
    );
    expect(taken).toBe(1);
  });

  test("mysql: through an SSH tunnel to a cloud host with no SSL panel, TLS is negotiated as it is directly", async () => {
    const before = localLeaf.tlsRequests();
    await failedOpen(tunnelled(localLeaf, "mysql.aws.far.test"));
    expect(localLeaf.tlsRequests() - before).toBe(1);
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

  const stringRecord = (query: string): TrustChildContext => ({
    connection: { connectionString: `mysql://reader@127.0.0.1:${localLeaf.port}/app${query}` },
  });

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
      const before = localLeaf.accepted();
      const error = await failedOpen(stringRecord(`?${parameter}`));
      expect(kindOf(error)).toBe("config");
      expect(error.message).toBe(STRING_TLS_REFUSAL(parameter));
      expect(localLeaf.accepted()).toBe(before);
    });
  }

  for (const query of ["?ssl-mode=DISABLED", "?sslmode=PREFERRED", "?useSSL=false", ""]) {
    test(`mysql: a connection string with ${query === "" ? "no TLS parameter" : query.slice(1)} connects as before, without TLS`, async () => {
      const accepted = localLeaf.accepted();
      const tlsRequests = localLeaf.tlsRequests();
      const error = await failedOpen(stringRecord(query));
      expect(kindOf(error)).not.toBe("config");
      expect(localLeaf.accepted() - accepted).toBe(1);
      expect(localLeaf.tlsRequests() - tlsRequests).toBe(0);
    });
  }
});
