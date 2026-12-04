/**
 * Oracle never checks its server's name against the SSH tunnel's local end. node-oracledb's Thin driver checks a
 * certificate's name (`sslServerDNMatch`, which verify-system and verify-full set) against the address it dials, and
 * offers no option that names another host, so through a tunnel those two modes would check the tunnel's local forward
 * rather than the server the tunnel forwards to. They are refused there by name before any socket opens; verify-ca and
 * require check no name, so they keep dialling the tunnel's local end, and a direct connection is unchanged. A panel
 * with no mode, which a seed file may write, reads as verify-full.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it. The SSH tunnel pool is stood in for the whole file (tests/helpers/tunnel-tls.ts): its local end is a listener on
 * 127.0.0.1 and its far end is the host the record names, `db.far.test`. The listener only counts the connections it
 * accepts and closes each at once, so every open fails; what a case measures is whether the driver dialled at all. It
 * binds 127.0.0.1, the same step on Linux, macOS and Windows.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import oracledb from "oracledb";
import { DatabaseConfigError } from "@/lib/db/errors";
import { clearProviderCache, getOrCreateProvider } from "@/lib/db/factory";
import type { DatabaseConnection, SSLConfig } from "@/lib/types";
import { FAR_END_HOST, fakeTunnel, tunnelOn } from "../../../helpers/tunnel-tls";

const tunnel = fakeTunnel();
mock.module("@/lib/ssh/tunnel", () => tunnel.exports);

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
  await clearProviderCache();
  await listener.close();
});

/** An Oracle record with a password generated for this run. */
function oracleRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "oracle",
    host: FAR_END_HOST,
    port: 1521,
    user: "reader",
    password: randomUUID(),
    serviceName: "FREEPDB1",
    createdAt: new Date(),
    ...fields,
  };
}

/**
 * A panel in `mode` with no PEM pasted, so the driver builds no wallet; no handshake completes in this file, so no
 * trust is ever read.
 */
function panel(mode: SSLConfig["mode"]): SSLConfig {
  return { mode };
}

/**
 * A panel with no mode, as a seed file may write one: the seed schema makes the mode optional and the seed filter hands
 * the panel on as an SSLConfig (src/lib/seed/connection-filter.ts), so the record type's required mode is not there.
 */
function panelWithNoMode(): SSLConfig {
  return {} as SSLConfig;
}

/** The attributes of every pool the provider asked the real driver for, recorded on the way through. */
const poolAttributes: oracledb.PoolAttributes[] = [];
const createPool = oracledb.createPool.bind(oracledb);
spyOn(oracledb, "createPool").mockImplementation(((attributes: oracledb.PoolAttributes) => {
  poolAttributes.push(attributes);
  return createPool(attributes);
}) as typeof oracledb.createPool);

/** Opens `record` and answers the error the open raised; the listener closes every connection, so none opens. */
async function failedOpen(record: DatabaseConnection): Promise<Error> {
  try {
    await getOrCreateProvider(record);
  } catch (error) {
    return error as Error;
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
      tunnel.forwardTo(listener.port);
      let error: Error | undefined;
      const dialled = await dialledDuring(async () => {
        error = await failedOpen(oracleRecord({ sshTunnel: tunnelOn(), ssl: panel(mode) }));
      });
      expect(dialled).toBe(0);
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error?.message).toBe(TUNNEL_REFUSAL(mode, FAR_END_HOST));
      expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 1521 });
    });
  }

  test("oracle: through an SSH tunnel whose far end is an IPv6 address, the refusal names it without brackets", async () => {
    tunnel.forwardTo(listener.port);
    const error = await failedOpen(
      oracleRecord({ host: "[2001:db8::5]", sshTunnel: tunnelOn(), ssl: panel("verify-full") }),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(TUNNEL_REFUSAL("verify-full", "2001:db8::5"));
  });

  test("oracle: through an SSH tunnel, a panel with no mode is refused by name as verify-full is", async () => {
    tunnel.forwardTo(listener.port);
    let error: Error | undefined;
    const dialled = await dialledDuring(async () => {
      error = await failedOpen(oracleRecord({ sshTunnel: tunnelOn(), ssl: panelWithNoMode() }));
    });
    expect(dialled).toBe(0);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error?.message).toBe(TUNNEL_REFUSAL("verify-full", FAR_END_HOST));
  });

  for (const mode of ["verify-ca", "require"] as const) {
    test(`oracle: through an SSH tunnel, ${mode} checks no name and dials the tunnel's local end`, async () => {
      tunnel.forwardTo(listener.port);
      let error: Error | undefined;
      const dialled = await dialledDuring(async () => {
        error = await failedOpen(oracleRecord({ sshTunnel: tunnelOn(), ssl: panel(mode) }));
      });
      expect(dialled).toBeGreaterThan(0);
      expect(error).not.toBeInstanceOf(DatabaseConfigError);
    });
  }
});

describe("Oracle TLS identity, directly", () => {
  test("oracle: verify-full without a tunnel dials the host as before", async () => {
    let error: Error | undefined;
    const dialled = await dialledDuring(async () => {
      error = await failedOpen(oracleRecord({ host: "127.0.0.1", port: listener.port, ssl: panel("verify-full") }));
    });
    expect(dialled).toBeGreaterThan(0);
    expect(error).not.toBeInstanceOf(DatabaseConfigError);
  });

  test("oracle: a panel with no mode without a tunnel asks the driver for the server name match as verify-full does", async () => {
    const before = poolAttributes.length;
    let error: Error | undefined;
    const dialled = await dialledDuring(async () => {
      error = await failedOpen(oracleRecord({ host: "127.0.0.1", port: listener.port, ssl: panelWithNoMode() }));
    });
    expect(dialled).toBeGreaterThan(0);
    expect(error).not.toBeInstanceOf(DatabaseConfigError);
    expect(poolAttributes.slice(before).map((attributes) => attributes.sslServerDNMatch)).toEqual([true]);
  });
});
