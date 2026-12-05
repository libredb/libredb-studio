/**
 * MySQL dials only through the egress service its open is handed.
 *
 * The legacy provider let mysql2 dial with `net.connect` and its own name resolution, or a pasted connection string's
 * `socketPath`, and Studio checked the host before the provider was built. In the package every socket of every pool,
 * the read-only pool included, is opened by the `stream` of src/connection.ts, its lookup the one the open's egress
 * service answers for the host; a connection string's host and port are read as mysql2 reads them, so a `socketPath`
 * in it never dials; a refusal of the service reaches the open as the very object it raised; and an open handed no
 * service dials nothing.
 *
 * A local TCP listener stands in for the server: it counts the sockets it accepts and drops each one, so mysql2's
 * handshake fails after the dial, which is the part these tests hold. Every host is a reserved example name the
 * recording service answers with the loopback address, so a socket that reached the listener dialled through the
 * service: the resolver answers no such name.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import {
  CONNECTION_STRING_BESIDE_TUNNEL,
  connectionStringTLSIgnored,
  MYSQL_NO_EGRESS_SERVICE,
  mysqlPoolConfig,
  mysqlReadOnlyPoolConfig,
  readEndpoint,
} from "../../src/connection";
import { ConnectionError, DatabaseConfigError } from "../../src/errors";
import { MysqlSession } from "../../src/session";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "db.example.test";
const FAST_POOL = { min: 0, max: 1, idleTimeout: 1_000, acquireTimeout: 5_000 } as const;

let server: Server;
let port: number;
let accepted = 0;
const open = new Set<Socket>();

beforeAll(async () => {
  server = createServer((socket) => {
    accepted++;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  for (const socket of open) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The rejection of `promise`, or a failed expectation when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** A socket's end: the listener drops it, so it closes either way. */
function closed(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("error", () => {});
    socket.once("close", () => resolve());
  });
}

/** A stand-in egress service's own refusal. */
class StandInRefusal extends Error {
  override readonly name = "StandInRefusal";
}

describe("the session's connect", () => {
  test("an open handed no egress service is refused by name before any socket", async () => {
    accepted = 0;
    const session = new MysqlSession(
      openContext({ host: "127.0.0.1", port, database: "app" }, { socketEgress: undefined, pool: FAST_POOL }),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(MYSQL_NO_EGRESS_SERVICE);
    expect(accepted).toBe(0);
  });

  test("the pool's dial goes through the egress lookup of the host the connection names", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    );

    const failure = await rejection(session.connect());

    // The listener dropped the socket, so the connect fails after the dial, in the legacy provider's words.
    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toStartWith("Failed to connect to MySQL: ");
    expect(egress.asked.length).toBeGreaterThan(0);
    expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
    expect(accepted).toBeGreaterThan(0);
  });

  test("a connection string's host and port are dialled through the egress lookup", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext(
        { connectionString: `mysql://studio@${DB_HOST}:${port}/app` },
        { socketEgress: egress, pool: FAST_POOL },
      ),
    );

    expect(await rejection(session.connect())).toBeInstanceOf(ConnectionError);
    expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
    expect(accepted).toBeGreaterThan(0);
  });

  test("a connection string naming a socket path dials TCP through the egress lookup, never the socket", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext(
        { connectionString: `mysql://studio@${DB_HOST}:${port}/app?socketPath=%2Fnonexistent%2Fmysql.sock` },
        { socketEgress: egress, pool: FAST_POOL },
      ),
    );

    const failure = await rejection(session.connect());

    // A dial of the socket path would fail with ENOENT before any TCP listener saw a socket.
    expect((failure as Error).message).not.toContain("ENOENT");
    expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
    expect(accepted).toBeGreaterThan(0);
  });

  test("the service's refusal of the host reaches the open as the very object it raised", async () => {
    accepted = 0;
    const refusal = new StandInRefusal(`refused ${DB_HOST}`);
    const egress = {
      lookup(): LookupFunction {
        throw refusal;
      },
    };
    const session = new MysqlSession(
      openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    );

    expect(await rejection(session.connect())).toBe(refusal);
    expect(accepted).toBe(0);
  });

  test("the refusal the answered lookup hands the socket reaches the open as the very object", async () => {
    accepted = 0;
    const refusal = new StandInRefusal("refused the answer");
    const egress = {
      lookup(): LookupFunction {
        return ((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
          callback(refusal)) as unknown as LookupFunction;
      },
    };
    const session = new MysqlSession(
      openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    );

    expect(await rejection(session.connect())).toBe(refusal);
    expect(accepted).toBe(0);
  });
});

describe("the refusals before any socket, in the legacy provider's words", () => {
  test("a connection string beside an SSH tunnel is refused", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext(
        { host: "127.0.0.1", port, connectionString: `mysql://studio@${DB_HOST}:3306/app` },
        { socketEgress: egress, tunnelFarEnd: { host: DB_HOST, port: 3306 } },
      ),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(CONNECTION_STRING_BESIDE_TUNNEL);
    expect(CONNECTION_STRING_BESIDE_TUNNEL).toBe(
      "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
        "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.",
    );
    expect(egress.asked).toEqual([]);
    expect(accepted).toBe(0);
  });

  test("a connection string asking for TLS through a parameter mysql2 does not read is refused", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext(
        { connectionString: `mysql://studio@${DB_HOST}:${port}/app?ssl-mode=REQUIRED` },
        { socketEgress: egress },
      ),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(connectionStringTLSIgnored("ssl-mode=REQUIRED"));
    expect(connectionStringTLSIgnored("ssl-mode=REQUIRED")).toBe(
      "The connection string asks for TLS with ssl-mode=REQUIRED, which the MySQL driver does not read, so the " +
        "connection would not be encrypted. Remove it from the connection string and choose the TLS mode under SSL / TLS instead.",
    );
    expect(egress.asked).toEqual([]);
    expect(accepted).toBe(0);
  });

  test("an IP address under a mode that checks the server's name is refused", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new MysqlSession(
      openContext({ host: "192.0.2.7", port, database: "app" }, { socketEgress: egress, tls: { mode: "verify-full" } }),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(
      'TLS mode "verify-full" checks the server\'s name, and the MySQL driver cannot check that name for the IP address ' +
        "192.0.2.7. Use the host name the server's certificate carries, or verify-ca with the server's CA certificate.",
    );
    expect(egress.asked).toEqual([]);
    expect(accepted).toBe(0);
  });
});

describe("every pool's stream", () => {
  /** The pool configuration of `ctx` over a recording service, and the hosts that service was asked for. */
  function poolOf(ctx: ReturnType<typeof openContext>) {
    const egress = recordingEgress();
    const config = mysqlPoolConfig({
      ctx,
      endpoint: readEndpoint(ctx.connection),
      lookupOf: (host) => egress.lookup(host),
    });
    return { config, egress };
  }

  test("the read-only pool dials through the same egress stream as the main pool", async () => {
    accepted = 0;
    const { config, egress } = poolOf(openContext({ connectionString: `mysql://studio@${DB_HOST}:${port}/app` }));
    const readOnly = mysqlReadOnlyPoolConfig(config);

    expect(readOnly.stream).toBe(config.stream);
    await closed((readOnly.stream as () => Socket)());

    expect(egress.asked).toEqual([DB_HOST]);
    expect(accepted).toBe(1);
  });

  test("through an SSH tunnel the dial is the local forward and the name checked the far end", async () => {
    accepted = 0;
    const { config, egress } = poolOf(
      openContext(
        { host: "forward.example.test", port, database: "app" },
        { tunnelFarEnd: { host: DB_HOST, port: 3306 }, tls: { mode: "verify-full" } },
      ),
    );

    expect(config.host).toBe(DB_HOST);
    expect(config.port).toBe(3306);
    expect(config.ssl).toMatchObject({ rejectUnauthorized: true, verifyIdentity: true });
    await closed((config.stream as () => Socket)());

    expect(egress.asked).toEqual(["forward.example.test"]);
    expect(accepted).toBe(1);
  });
});
