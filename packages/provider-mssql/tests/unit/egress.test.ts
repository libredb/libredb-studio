/**
 * SQL Server dials only through the egress service its open is handed.
 *
 * The legacy provider dialled with tedious's own `dns.lookup`, and Studio checked the host before the provider was
 * built. In the package every socket of the session's pool is opened by the connector of src/connection.ts, its lookup
 * the one the open's egress service answers for the host tedious names, the first dial's and a redirect's alike; a
 * refusal of the service reaches the open as the very object it raised, and an open handed no service dials nothing.
 *
 * A local TCP listener stands in for the server: it counts the sockets it accepts and drops each one, so tedious's
 * connect fails after the dial, which is the part these tests hold. Each test that dials or counts owns its listener,
 * so a socket another test dialled is never counted: a listener's accept can run after the test that dialled it has
 * ended, once a later test is already counting. Every host is a reserved example name the recording
 * service answers with the loopback address, so a socket that reached the listener dialled through the service: the
 * resolver answers no such name.
 */
import { afterAll, expect, test } from "bun:test";
import { lookup as dnsLookup } from "node:dns";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import { egressConnector, egressLookup, MSSQL_NO_EGRESS_SERVICE } from "../../src/connection";
import { ConnectionError, DatabaseConfigError } from "../../src/errors";
import { MssqlSession } from "../../src/session";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "sql.example.test";
const FAST_POOL = { min: 0, max: 1, idleTimeout: 1_000, acquireTimeout: 5_000 } as const;

const servers: Server[] = [];
const open = new Set<Socket>();

afterAll(async () => {
  for (const socket of open) socket.destroy();
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** A loopback listener of the calling test's own that drops every socket it accepts, counting them. */
async function listener(): Promise<{ readonly port: number; readonly accepted: () => number }> {
  let accepted = 0;
  const server = createServer((socket) => {
    accepted++;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, accepted: () => accepted };
}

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

test("an open handed no egress service is refused by name before any socket", async () => {
  const { port, accepted } = await listener();
  const session = new MssqlSession(
    openContext({ host: "127.0.0.1", port, database: "app" }, { socketEgress: undefined, pool: FAST_POOL }),
    MSSQL_TEST_GRAMMAR,
  );

  const failure = await rejection(session.connect());

  expect(failure).toBeInstanceOf(DatabaseConfigError);
  expect((failure as Error).message).toBe(MSSQL_NO_EGRESS_SERVICE);
  expect(accepted()).toBe(0);
});

test("the pool's first dial goes through the egress lookup of the host the connection names", async () => {
  const { port, accepted } = await listener();
  const egress = recordingEgress();
  const session = new MssqlSession(
    openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    MSSQL_TEST_GRAMMAR,
  );

  const failure = await rejection(session.connect());

  // The listener dropped the socket, so the connect fails after the dial, in the legacy provider's words.
  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as Error).message).toStartWith("Failed to connect to SQL Server: ");
  expect(egress.asked.length).toBeGreaterThan(0);
  expect(new Set(egress.asked)).toEqual(new Set([DB_HOST]));
  expect(accepted()).toBeGreaterThan(0);
});

test("a redirect's host is dialled through the egress lookup, never through the driver's own", async () => {
  const { port } = await listener();
  const egress = recordingEgress();
  const connect = egressConnector((host) => egress.lookup(host));
  const driverLookup = () => {
    throw new Error("the driver's own lookup was called");
  };

  const socket = await connect({ host: "redirect.example.test", port }, driverLookup, AbortSignal.timeout(5_000));
  socket.destroy();

  expect(egress.asked).toEqual(["redirect.example.test"]);
});

test("a connector called without the host and port it dials raises rather than dial", async () => {
  const egress = recordingEgress();
  const connect = egressConnector((host) => egress.lookup(host));

  const failure = await rejection(connect());

  expect((failure as Error).message).toBe(
    "tedious called the SQL Server connector without the host and port it dials, so nothing was dialled.",
  );
  expect(egress.asked).toEqual([]);
});

test("a connector whose signal already aborted asks the service nothing", async () => {
  const { port } = await listener();
  const egress = recordingEgress();
  const connect = egressConnector((host) => egress.lookup(host));
  const controller = new AbortController();
  controller.abort(new Error("stopped"));

  const failure = await rejection(connect({ host: DB_HOST, port }, dnsLookup, controller.signal));

  expect((failure as Error).message).toBe("stopped");
  expect(egress.asked).toEqual([]);
});

test("the service's refusal of the host reaches the open as the very object it raised", async () => {
  const { port, accepted } = await listener();
  const refusal = new StandInRefusal(`refused ${DB_HOST}`);
  const egress = {
    lookup(): LookupFunction {
      throw refusal;
    },
  };
  const session = new MssqlSession(
    openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    MSSQL_TEST_GRAMMAR,
  );

  expect(await rejection(session.connect())).toBe(refusal);
  expect(accepted()).toBe(0);
});

test("the refusal the answered lookup hands the socket reaches the open as the very object", async () => {
  const { port, accepted } = await listener();
  const refusal = new StandInRefusal("refused the answer");
  const egress = {
    lookup(): LookupFunction {
      return ((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
        callback(refusal)) as unknown as LookupFunction;
    },
  };
  const session = new MssqlSession(
    openContext({ host: DB_HOST, port, database: "app" }, { socketEgress: egress, pool: FAST_POOL }),
    MSSQL_TEST_GRAMMAR,
  );

  expect(await rejection(session.connect())).toBe(refusal);
  expect(accepted()).toBe(0);
});

test("the resolver's own failure is not recorded as a refusal of the service", async () => {
  const record = {};
  const resolverFailure = Object.assign(new Error("getaddrinfo ENOTFOUND"), { syscall: "getaddrinfo" });
  const egress = {
    lookup(): LookupFunction {
      return ((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
        callback(resolverFailure)) as unknown as LookupFunction;
    },
  };
  const lookup = egressLookup(egress, DB_HOST, record);

  await new Promise<void>((resolve) => lookup(DB_HOST, {}, () => resolve()));

  expect(record).toEqual({});
});
