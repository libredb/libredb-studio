/**
 * Oracle never checks its server's name against the SSH tunnel's local end. node-oracledb's Thin driver checks a
 * certificate's name (`sslServerDNMatch`, which verify-system and verify-full set) against the address it dials, and
 * offers no option that names another host, so through a tunnel those two modes would check the tunnel's local forward
 * rather than the server the tunnel forwards to. They are refused there by name before any socket opens; verify-ca and
 * require check no name, so they keep dialling the tunnel's local end, and a direct connection is unchanged.
 *
 * The cases of Studio's tests/unit/db/oracle/tunnel-tls-identity.test.ts (at 06446c4c0), their titles kept, over the
 * package's session (`OracleSession.connect`) and the real `oracledb` of the workspace install. Studio's tunnel pool is
 * not the package's: Studio opens the tunnel and hands the open its local end as the connection's host and port and its
 * far end as `ctx.tunnelFarEnd`, so each tunnel case hands exactly that, the local end a listener on 127.0.0.1 and the
 * far end `db.far.test`. Which far end Studio's pool dials is Studio's test, not this one. The listener only counts the
 * connections it accepts and closes each at once, so every open fails; what a case measures is whether the driver
 * dialled at all. It binds 127.0.0.1, the same step on Linux, macOS and Windows.
 *
 * Left with the move: the two cases of a panel with no mode ("a panel with no mode is refused by name as verify-full
 * is" and "a panel with no mode without a tunnel asks the driver for the server name match as verify-full does"). The
 * legacy provider read a seed panel with no mode as verify-full; Studio's host now refuses a TLS mode the package does
 * not declare before the open (`tlsOf` in src/lib/provider-host/open-context.ts and its test), so no session is
 * handed such a panel.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import oracledb from "oracledb";
import { DatabaseConfigError } from "../../src/errors";
import { OracleSession } from "../../src/session";
import { ORACLE_TEST_GRAMMAR } from "../helpers/grammar";
import { openContext } from "../helpers/open-context";

/** The name of the database server the tunnel forwards to. */
const FAR_END_HOST = "db.far.test";

/** A TCP listener on 127.0.0.1 that counts the connections it accepts and closes each one at once. */
interface CountingListener {
  readonly port: number;
  accepted(): number;
  close(): Promise<void>;
}

function countingListener(): Promise<CountingListener> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.destroy();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        accepted: () => accepted,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

let listener: CountingListener;

beforeAll(async () => {
  listener = await countingListener();
});

afterAll(async () => {
  await listener.close();
});

/** What an open is handed: the host and port dialled, the TLS panel, and the tunnel's far end when there is a tunnel. */
interface OpenShape {
  readonly host: string;
  readonly port: number;
  readonly tls: TlsSettings;
  readonly farEnd?: string;
}

/**
 * A session over an Oracle connection with a password generated for this run. A panel names a mode and no PEM, so the
 * driver builds no wallet; no handshake completes in this file, so no trust is ever read.
 */
function oracleSession(shape: OpenShape): OracleSession {
  return new OracleSession(
    openContext(
      { host: shape.host, port: shape.port, user: "reader", password: randomUUID(), serviceName: "FREEPDB1" },
      {
        tls: shape.tls,
        ...(shape.farEnd === undefined ? {} : { tunnelFarEnd: { host: shape.farEnd, port: 1521 } }),
      },
    ),
    ORACLE_TEST_GRAMMAR,
  );
}

/** Through the tunnel: its local end the listener on 127.0.0.1, its far end `farEnd`. */
function throughTunnel(mode: TlsSettings["mode"], farEnd: string = FAR_END_HOST): OpenShape {
  return { host: "127.0.0.1", port: listener.port, tls: { mode }, farEnd };
}

/** The attributes of every pool the session asked the real driver for, recorded on the way through. */
const poolAttributes: oracledb.PoolAttributes[] = [];
const createPool = oracledb.createPool.bind(oracledb);
spyOn(oracledb, "createPool").mockImplementation(((attributes: oracledb.PoolAttributes) => {
  poolAttributes.push(attributes);
  return createPool(attributes);
}) as typeof oracledb.createPool);

/** Opens `shape` and answers the error the open raised; the listener closes every connection, so none opens. */
async function failedOpen(shape: OpenShape): Promise<Error> {
  const session = oracleSession(shape);
  try {
    await session.connect();
  } catch (error) {
    return error as Error;
  } finally {
    await session.disconnect();
  }
  throw new Error("expected the open to fail: the listener closes every connection it accepts");
}

/** How many connections the listener accepted while `run` ran. */
async function dialledDuring(run: () => Promise<unknown>): Promise<number> {
  const before = listener.accepted();
  await run();
  return listener.accepted() - before;
}

/** The version of node-oracledb installed, which the refusal names. */
function installedOracledbVersion(): string {
  const manifest = JSON.parse(readFileSync(require.resolve("oracledb/package.json"), "utf8")) as { version: string };
  return manifest.version;
}

const TUNNEL_REFUSAL = (mode: string, farEnd: string): string =>
  `TLS mode "${mode}" checks the server's name, and through an SSH tunnel node-oracledb ${installedOracledbVersion()} ` +
  `can only check the tunnel's local address rather than ${farEnd}. Use verify-ca with the server's CA certificate ` +
  "through a tunnel, or connect without the tunnel.";

describe("Oracle TLS identity, through an SSH tunnel", () => {
  for (const mode of ["verify-full", "verify-system"] as const) {
    test(`oracle: through an SSH tunnel, ${mode} is refused by name before any socket opens`, async () => {
      const before = poolAttributes.length;
      let error: Error | undefined;
      const dialled = await dialledDuring(async () => {
        error = await failedOpen(throughTunnel(mode));
      });
      expect(dialled).toBe(0);
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error?.message).toBe(TUNNEL_REFUSAL(mode, FAR_END_HOST));
      // Refused before the driver was asked for a pool at all.
      expect(poolAttributes.length).toBe(before);
    });
  }

  test("oracle: through an SSH tunnel whose far end is an IPv6 address, the refusal names it without brackets", async () => {
    const error = await failedOpen(throughTunnel("verify-full", "[2001:db8::5]"));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(TUNNEL_REFUSAL("verify-full", "2001:db8::5"));
  });

  for (const mode of ["verify-ca", "require"] as const) {
    test(`oracle: through an SSH tunnel, ${mode} checks no name and dials the tunnel's local end`, async () => {
      const before = poolAttributes.length;
      let error: Error | undefined;
      const dialled = await dialledDuring(async () => {
        error = await failedOpen(throughTunnel(mode));
      });
      expect(dialled).toBeGreaterThan(0);
      expect(error).not.toBeInstanceOf(DatabaseConfigError);
      expect(poolAttributes.slice(before).map((attributes) => attributes.connectString)).toEqual([
        `tcps://127.0.0.1:${listener.port}/FREEPDB1`,
      ]);
    });
  }
});

describe("Oracle TLS identity, directly", () => {
  test("oracle: verify-full without a tunnel dials the host as before", async () => {
    const before = poolAttributes.length;
    let error: Error | undefined;
    const dialled = await dialledDuring(async () => {
      error = await failedOpen({ host: "127.0.0.1", port: listener.port, tls: { mode: "verify-full" } });
    });
    expect(dialled).toBeGreaterThan(0);
    expect(error).not.toBeInstanceOf(DatabaseConfigError);
    expect(poolAttributes.slice(before).map((attributes) => attributes.sslServerDNMatch)).toEqual([true]);
  });
});
