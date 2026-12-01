/**
 * A connection whose SSH tunnel is on reaches its server through the tunnel, never past it, when it also holds a
 * connection string. Core opens the tunnel to the connection's Host and Port and writes the tunnel's local end there;
 * a provider that then dialled the address its connection string names would carry the session, credentials included,
 * across the network the tunnel was meant to protect.
 *
 * PostgreSQL, MySQL, MongoDB and Oracle read their whole address from the string, in four formats, so each refuses
 * such a connection by name before any socket opens. ClickHouse keeps the rule its package states: the tunnel's local
 * end is dialled, and a URL whose host is not the tunnel's far end is refused by name. Without a tunnel, a connection
 * string is dialled as it was.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection and the editor reach
 * it. The SSH tunnel pool is stood in for the whole file (tests/helpers/tunnel-tls.ts): its local end is one plain TCP
 * listener on 127.0.0.1, and the connection string names a second one. Each listener counts the connections it
 * accepted and closes them at once, so no open succeeds, and a count is read only after the open has failed, which a
 * client sees only once the listener accepted and closed its connection. Both bind 127.0.0.1, the same step on every
 * platform.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { clearProviderCache, getOrCreateProvider } from "@/lib/db/factory";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import { FAR_END_HOST, fakeTunnel, tunnelOn } from "../helpers/tunnel-tls";

const tunnel = fakeTunnel();
mock.module("@/lib/ssh/tunnel", () => tunnel.exports);

interface CountingListener {
  readonly port: number;
  accepted(): number;
  close(): Promise<void>;
}

/** A TCP listener on 127.0.0.1 that counts each connection it accepts and closes it at once. */
function countingListener(): Promise<CountingListener> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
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

/** The tunnel's local end. */
let tunnelLocalEnd: CountingListener;
/** The address the connection string names, which a tunnelled connection must never reach. */
let stringTarget: CountingListener;

beforeAll(async () => {
  tunnelLocalEnd = await countingListener();
  stringTarget = await countingListener();
  tunnel.forwardTo(tunnelLocalEnd.port);
});

afterAll(async () => {
  await clearProviderCache();
  await Promise.all([tunnelLocalEnd.close(), stringTarget.close()]);
});

const NAMED_TWICE =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

/** The sentence ClickHouse's package refuses the same connection with, so its switch carries no answer change. */
const CLICKHOUSE_OTHER_HOST =
  "This connection's SSH tunnel forwards to its Host field, but its connection string names another host, so " +
  "nothing was sent. Make the connection string's host the Host field's, or remove the connection string.";

/** Each engine whose provider reads its whole address from the connection string, with a string naming `port`. */
const REFUSING: readonly (readonly [DatabaseType, (port: number) => string])[] = [
  ["postgres", (port) => `postgres://reader@127.0.0.1:${port}/app`],
  ["mysql", (port) => `mysql://reader@127.0.0.1:${port}/app`],
  ["mongodb", (port) => `mongodb://127.0.0.1:${port}/app`],
  ["oracle", (port) => `127.0.0.1:${port}/app`],
];

/** A record of `type` with a password generated for this run. */
function record(type: DatabaseType, fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-connection-string-${randomUUID()}`,
    name: "tunnel connection string",
    type,
    host: FAR_END_HOST,
    port: 4444,
    user: "reader",
    password: randomUUID(),
    database: "app",
    createdAt: new Date(),
    ...fields,
  };
}

/**
 * The bound on each open, which MongoDB's connect races its server selection against (its own bound is 30 s), so an
 * open MongoDB keeps retrying against a listener that closes every connection fails within seconds.
 */
const OPEN_DEADLINE_MS = 3_000;

/** Opens `connection` and answers the error the open raised; both listeners close every connection, so none opens. */
async function failedOpen(connection: DatabaseConnection): Promise<Error> {
  try {
    await getOrCreateProvider(connection, { queryTimeout: OPEN_DEADLINE_MS });
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the open to fail: every listener closes the connection it accepts");
}

/** How many connections each listener accepted while `run` ran. */
async function acceptedDuring(run: () => Promise<unknown>): Promise<{ tunnel: number; string: number }> {
  const before = { tunnel: tunnelLocalEnd.accepted(), string: stringTarget.accepted() };
  await run();
  return { tunnel: tunnelLocalEnd.accepted() - before.tunnel, string: stringTarget.accepted() - before.string };
}

describe("a connection string beside an SSH tunnel", () => {
  for (const [type, connectionString] of REFUSING) {
    test(`${type}: through an SSH tunnel, a connection string is refused by name before any socket opens`, async () => {
      let error: Error | undefined;
      const accepted = await acceptedDuring(async () => {
        error = await failedOpen(
          record(type, { connectionString: connectionString(stringTarget.port), sshTunnel: tunnelOn() }),
        );
      });
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error?.message).toBe(NAMED_TWICE);
      expect(accepted).toEqual({ tunnel: 0, string: 0 });
    }, 30_000);

    test(`${type}: without a tunnel, a connection string is dialled as it was`, async () => {
      const accepted = await acceptedDuring(() =>
        failedOpen(record(type, { connectionString: connectionString(stringTarget.port) })),
      );
      expect(accepted.tunnel).toBe(0);
      expect(accepted.string).toBeGreaterThanOrEqual(1);
    }, 30_000);
  }

  test("clickhouse: through an SSH tunnel, a URL that names another host is refused by name before anything is sent", async () => {
    let error: Error | undefined;
    const accepted = await acceptedDuring(async () => {
      error = await failedOpen(
        record("clickhouse", {
          port: 8123,
          connectionString: `http://127.0.0.1:${stringTarget.port}/`,
          sshTunnel: tunnelOn(),
        }),
      );
    });
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error?.message).toBe(CLICKHOUSE_OTHER_HOST);
    expect(accepted).toEqual({ tunnel: 0, string: 0 });
  });

  test("clickhouse: through an SSH tunnel, a URL that names the far end is dialled at the tunnel's local end", async () => {
    const accepted = await acceptedDuring(() =>
      failedOpen(
        record("clickhouse", {
          port: 8123,
          connectionString: `http://${FAR_END_HOST.toUpperCase()}:${stringTarget.port}/`,
          sshTunnel: tunnelOn(),
        }),
      ),
    );
    expect(accepted.string).toBe(0);
    expect(accepted.tunnel).toBeGreaterThanOrEqual(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 8123 });
  });

  test("clickhouse: without a tunnel, a URL is dialled as it was", async () => {
    const accepted = await acceptedDuring(() =>
      failedOpen(record("clickhouse", { port: 8123, connectionString: `http://127.0.0.1:${stringTarget.port}/` })),
    );
    expect(accepted.tunnel).toBe(0);
    expect(accepted.string).toBeGreaterThanOrEqual(1);
  });
});
