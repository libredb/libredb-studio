/**
 * PostgreSQL dials only through the egress service its open is handed.
 *
 * The legacy provider let `pg` dial with its own socket and name resolution, a host naming a Unix socket directory
 * included, and its wire-protocol cancel opened a socket of its own; Studio checked the host before the provider was
 * built. In the package every socket of the pool is the `EgressSocket` src/connection.ts hands `pg` as its `stream`,
 * its lookup the one the open's egress service answers for the host; a connection string's host is dialled the same
 * way; a Unix socket path is refused naming it; the wire-protocol cancel dials through the same lookup
 * (`egressDial`); a refusal of the service reaches the open as the very object it raised; and an open handed no
 * service dials nothing.
 *
 * Local TCP listeners stand in for the server. The first counts the sockets it accepts and drops each one, so `pg`'s
 * startup fails after the dial, which is the part these tests hold. The second reads `pg`'s startup message and
 * answers it with the error the test names for the database it asked for, so the maintenance database's order is read
 * off what `pg` sent. Every host is a reserved example name the recording service answers with the loopback address,
 * so a socket that reached a listener dialled through the service: the resolver answers no such name.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import {
  CONNECTION_STRING_BESIDE_TUNNEL,
  egressDial,
  POSTGRES_NO_EGRESS_SERVICE,
  unixSocketRefused,
} from "../../src/connection";
import { ConnectionError, DatabaseConfigError } from "../../src/errors";
import { PostgresSession } from "../../src/session";
import { cancelRequestMessage, sendPgCancelRequest } from "../../src/wire-cancel";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "db.example.test";
const FAST_POOL = { min: 0, max: 1, idleTimeout: 1_000, acquireTimeout: 5_000 } as const;

let dropping: Server;
let droppingPort: number;
let accepted = 0;
const open = new Set<Socket>();

/** The database each startup message named, in order, and the SQLSTATE the answering listener refuses each with. */
const startupDatabases: string[] = [];
let refusalCode = "3D000";
let answering: Server;
let answeringPort: number;

/** The `database` parameter of a startup message: length, protocol version, then key and value pairs, each ending 0. */
function startupDatabase(message: Buffer): string | undefined {
  const fields = message.subarray(8).toString("utf8").split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    if (fields[index] === "database") return fields[index + 1];
  }
  return undefined;
}

/** An ErrorResponse message of severity FATAL with `code` and `text`. */
function errorResponse(code: string, text: string): Buffer {
  const body = Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${text}\0\0`, "utf8");
  const header = Buffer.alloc(5);
  header.write("E", 0, "ascii");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

beforeAll(async () => {
  dropping = createServer((socket) => {
    accepted++;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.destroy();
  });
  await new Promise<void>((resolve) => dropping.listen(0, "127.0.0.1", resolve));
  droppingPort = (dropping.address() as { port: number }).port;

  answering = createServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    let received = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 4 || received.length < received.readInt32BE(0)) return;
      const database = startupDatabase(received.subarray(0, received.readInt32BE(0)));
      startupDatabases.push(database ?? "");
      socket.end(errorResponse(refusalCode, `database "${database}" is refused by the stand-in server`));
    });
  });
  await new Promise<void>((resolve) => answering.listen(0, "127.0.0.1", resolve));
  answeringPort = (answering.address() as { port: number }).port;
});

afterAll(async () => {
  for (const socket of open) socket.destroy();
  await new Promise<void>((resolve) => dropping.close(() => resolve()));
  await new Promise<void>((resolve) => answering.close(() => resolve()));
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

/** A stand-in egress service's own refusal. */
class StandInRefusal extends Error {
  override readonly name = "StandInRefusal";
}

describe("the session's connect", () => {
  test("an open handed no egress service is refused by name before any socket", async () => {
    accepted = 0;
    const session = new PostgresSession(
      openContext(
        { host: "127.0.0.1", port: droppingPort, database: "app" },
        { socketEgress: undefined, pool: FAST_POOL },
      ),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(POSTGRES_NO_EGRESS_SERVICE);
    expect(accepted).toBe(0);
  });

  test("the pool's dial goes through the egress lookup of the host the connection names", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new PostgresSession(
      openContext({ host: DB_HOST, port: droppingPort, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    );

    const failure = await rejection(session.connect());

    // The listener dropped the socket, so the connect fails after the dial, in the legacy provider's words.
    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toStartWith("Failed to connect to PostgreSQL: ");
    expect(egress.asked.length).toBeGreaterThan(0);
    expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
    expect(accepted).toBeGreaterThan(0);
  });

  test("a connection string's host and port are dialled through the egress lookup", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new PostgresSession(
      openContext(
        { connectionString: `postgresql://studio@${DB_HOST}:${droppingPort}/app` },
        { socketEgress: egress, pool: FAST_POOL },
      ),
    );

    expect(await rejection(session.connect())).toBeInstanceOf(ConnectionError);
    expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
    expect(accepted).toBeGreaterThan(0);
  });

  test("a host naming a Unix socket directory is refused naming the socket, and nothing is dialled", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new PostgresSession(
      openContext(
        { host: "/var/run/postgresql", port: 5432, database: "app" },
        { socketEgress: egress, pool: FAST_POOL },
      ),
    );

    const failure = await rejection(session.connect());

    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toBe(
      `Failed to connect to PostgreSQL: ${unixSocketRefused("/var/run/postgresql/.s.PGSQL.5432")}`,
    );
    expect(unixSocketRefused("/var/run/postgresql/.s.PGSQL.5432")).toBe(
      "PostgreSQL is dialled over TCP through Studio's egress service only, so the Unix socket " +
        "/var/run/postgresql/.s.PGSQL.5432 is not opened. Name the server's host and port instead.",
    );
    expect(egress.asked).toEqual([]);
    expect(accepted).toBe(0);
  });

  test("a connection string naming a socket directory as its host is refused the same way", async () => {
    const egress = recordingEgress();
    const session = new PostgresSession(
      openContext(
        { connectionString: "postgresql://studio@/app?host=%2Ftmp%2Fpg" },
        { socketEgress: egress, pool: FAST_POOL },
      ),
    );

    const failure = await rejection(session.connect());

    expect((failure as Error).message).toBe(
      `Failed to connect to PostgreSQL: ${unixSocketRefused("/tmp/pg/.s.PGSQL.5432")}`,
    );
    expect(egress.asked).toEqual([]);
  });

  test("the service's refusal of the host reaches the open as the very object it raised", async () => {
    accepted = 0;
    const refusal = new StandInRefusal(`refused ${DB_HOST}`);
    const egress = {
      lookup(): LookupFunction {
        throw refusal;
      },
    };
    const session = new PostgresSession(
      openContext({ host: DB_HOST, port: droppingPort, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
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
    const session = new PostgresSession(
      openContext({ host: DB_HOST, port: droppingPort, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    );

    expect(await rejection(session.connect())).toBe(refusal);
    expect(accepted).toBe(0);
  });

  test("a connection string beside an SSH tunnel is refused in the legacy provider's words, before any socket", async () => {
    accepted = 0;
    const egress = recordingEgress();
    const session = new PostgresSession(
      openContext(
        { host: "127.0.0.1", port: droppingPort, connectionString: `postgresql://studio@${DB_HOST}:5432/app` },
        { socketEgress: egress, tunnelFarEnd: { host: DB_HOST, port: 5432 } },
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
});

describe("a connection that names no database", () => {
  /** The databases `pg` asked the answering listener for when the session opened `connection`, refused by `code`. */
  async function databasesAsked(connection: Record<string, string | number>, code: string): Promise<string[]> {
    startupDatabases.length = 0;
    refusalCode = code;
    const session = new PostgresSession(
      openContext({ host: DB_HOST, port: answeringPort, ...connection }, { pool: FAST_POOL }),
    );
    const failure = await rejection(session.connect());
    expect(failure).toBeInstanceOf(ConnectionError);
    return [...startupDatabases];
  }

  test("opens the postgres database, then template1 when postgres is not this role's", async () => {
    for (const code of ["3D000", "42501", "28000"]) {
      // One at a time: every open reads the one listener's record of what it was asked.
      // oxlint-disable-next-line no-await-in-loop -- each open must end before the next one's record is read.
      expect(await databasesAsked({}, code)).toEqual(["postgres", "template1"]);
    }
  });

  test("opens no other database after a refusal that is not about the database", async () => {
    expect(await databasesAsked({}, "28P01")).toEqual(["postgres"]);
  });

  test("a connection that names its database opens that one alone", async () => {
    expect(await databasesAsked({ database: "app" }, "3D000")).toEqual(["app"]);
  });
});

describe("the wire-protocol cancel", () => {
  test("dials through the egress lookup of the session's host", async () => {
    const egress = recordingEgress();
    const received: Buffer[] = [];
    const listener = createServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk);
        socket.end();
      });
    });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const port = (listener.address() as { port: number }).port;
    try {
      const sent = await sendPgCancelRequest(
        { host: DB_HOST, port, processID: 7, secretKey: 9 },
        5_000,
        egressDial((host) => egress.lookup(host)),
      );

      expect(sent).toBe(true);
      expect([...Buffer.concat(received)]).toEqual([...cancelRequestMessage(7, 9)]);
      expect(egress.asked).toEqual([DB_HOST]);
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });

  test("a host the service refuses is never dialled, and the cancel answers false", async () => {
    accepted = 0;
    const sent = await sendPgCancelRequest(
      { host: DB_HOST, port: droppingPort, processID: 7, secretKey: 9 },
      5_000,
      egressDial(() => {
        throw new StandInRefusal(`refused ${DB_HOST}`);
      }),
    );

    expect(sent).toBe(false);
    expect(accepted).toBe(0);
  });
});
