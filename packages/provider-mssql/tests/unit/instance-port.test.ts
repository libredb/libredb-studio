/**
 * A named instance's port is read from the server's SQL Server Browser by the package itself (src/instance-port.ts),
 * through the open's egress service, so tedious is never handed an instance name and never resolves the host with its
 * own lookup.
 *
 * A local UDP responder on 127.0.0.1 stands in for the Browser: it records each request it receives and answers with
 * the message the test gives it, or with nothing. The recording egress service answers every name with the loopback
 * address, so the host is a reserved example name the resolver does not know. UDP on the loopback address behaves the
 * same on Linux, macOS and Windows: an unconnected socket reports no ICMP error, so an absent answer is silence.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import type { LookupFunction } from "node:net";
import { DatabaseConfigError, ConnectionError } from "../../src/errors";
import { readEndpoint, mssqlConfig } from "../../src/connection";
import {
  INSTANCE_LOOKUP_ATTEMPTS,
  instanceRequest,
  resolveInstancePort,
  SQL_BROWSER_PORT,
} from "../../src/instance-port";
import { MssqlSession } from "../../src/session";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "sql.example.test";

let responder: Socket;
let browserPort: number;
const received: Buffer[] = [];
let answer: Buffer | undefined;

beforeAll(async () => {
  responder = createSocket("udp4");
  responder.on("message", (message, from) => {
    received.push(message);
    if (answer !== undefined) responder.send(answer, from.port, from.address);
  });
  await new Promise<void>((resolve) => responder.bind(0, "127.0.0.1", resolve));
  browserPort = responder.address().port;
});

afterEach(() => {
  received.length = 0;
  answer = undefined;
});

afterAll(() => {
  responder.close();
});

/** An SVR_RESP message carrying `data`: `0x05`, the data's length as two little-endian bytes, and the data. */
function serverResponse(data: string): Buffer {
  const body = Buffer.from(data, "latin1");
  const header = Buffer.alloc(3);
  header[0] = 0x05;
  header.writeUInt16LE(body.length, 1);
  return Buffer.concat([header, body]);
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

test("the Browser's port is 1434", () => {
  expect(SQL_BROWSER_PORT).toBe(1434);
});

test("a named instance's port is read from the Browser through the egress lookup", async () => {
  answer = serverResponse(
    "ServerName;SQLHOST;InstanceName;MSSQLSERVER;IsClustered;No;Version;16.0.1000.6;tcp;1433;;" +
      "ServerName;SQLHOST;InstanceName;SQLEXPRESS;IsClustered;No;Version;16.0.1000.6;tcp;14330;;",
  );
  const egress = recordingEgress();

  const port = await resolveInstancePort({
    host: DB_HOST,
    instanceName: "SQLEXPRESS",
    lookupOf: (host) => egress.lookup(host),
    signal: AbortSignal.timeout(5_000),
    browserPort,
  });

  expect(port).toBe(14330);
  expect(egress.asked).toEqual([DB_HOST]);
  // One CLNT_UCAST_INST request: 0x04, the instance name, a terminating zero byte.
  expect(received).toEqual([Buffer.concat([Buffer.from([0x04]), Buffer.from("SQLEXPRESS"), Buffer.from([0])])]);
  expect(received[0]).toEqual(instanceRequest("SQLEXPRESS"));
});

test("an instance name is matched without case, as SQL Server compares them", async () => {
  answer = serverResponse("ServerName;SQLHOST;InstanceName;SQLEXPRESS;IsClustered;No;tcp;49172;;");

  const port = await resolveInstancePort({
    host: DB_HOST,
    instanceName: "sqlexpress",
    lookupOf: (host) => recordingEgress().lookup(host),
    signal: AbortSignal.timeout(5_000),
    browserPort,
  });

  expect(port).toBe(49172);
});

test("an answer that names no TCP port for the instance is a connection error naming it", async () => {
  answer = serverResponse(
    "ServerName;SQLHOST;InstanceName;SQLEXPRESS;IsClustered;No;np;\\\\SQLHOST\\pipe\\sql\\query;;",
  );

  const failure = await rejection(
    resolveInstancePort({
      host: DB_HOST,
      instanceName: "SQLEXPRESS",
      lookupOf: (host) => recordingEgress().lookup(host),
      signal: AbortSignal.timeout(5_000),
      browserPort,
    }),
  );

  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as Error).message).toBe(`Port for SQLEXPRESS not found in ${DB_HOST}`);
});

test("an answer about another instance only names no port for this one", async () => {
  answer = serverResponse("ServerName;SQLHOST;InstanceName;OTHER;IsClustered;No;tcp;1500;;");

  const failure = await rejection(
    resolveInstancePort({
      host: DB_HOST,
      instanceName: "SQLEXPRESS",
      lookupOf: (host) => recordingEgress().lookup(host),
      signal: AbortSignal.timeout(5_000),
      browserPort,
    }),
  );

  expect((failure as Error).message).toBe(`Port for SQLEXPRESS not found in ${DB_HOST}`);
});

test("an answer that is not a server response is refused", async () => {
  answer = Buffer.from([0x05, 0xff, 0x00, 0x41]);

  const failure = await rejection(
    resolveInstancePort({
      host: DB_HOST,
      instanceName: "SQLEXPRESS",
      lookupOf: (host) => recordingEgress().lookup(host),
      signal: AbortSignal.timeout(5_000),
      browserPort,
    }),
  );

  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as Error).message).toBe(
    `SQL Server Browser on ${DB_HOST} answered something that is not a server response`,
  );
});

test("a Browser that never answers is asked again, then reported in tedious's words", async () => {
  const failure = await rejection(
    resolveInstancePort({
      host: DB_HOST,
      instanceName: "SQLEXPRESS",
      lookupOf: (host) => recordingEgress().lookup(host),
      signal: AbortSignal.timeout(5_000),
      browserPort,
      attemptMs: 50,
    }),
  );

  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as Error).message).toBe(`Failed to get response from SQL Server Browser on ${DB_HOST}`);
  expect(received.length).toBe(INSTANCE_LOOKUP_ATTEMPTS);
});

test("the egress service's refusal reaches the caller as the very object, and nothing is sent", async () => {
  const refusal = new Error(`refused ${DB_HOST}`);

  const failure = await rejection(
    resolveInstancePort({
      host: DB_HOST,
      instanceName: "SQLEXPRESS",
      lookupOf: (): LookupFunction => {
        throw refusal;
      },
      signal: AbortSignal.timeout(5_000),
      browserPort,
    }),
  );

  expect(failure).toBe(refusal);
  expect(received).toEqual([]);
});

test("tedious is handed the port the Browser answered and never the instance name", () => {
  const endpoint = readEndpoint({ host: DB_HOST, database: "app", instanceName: "SQLEXPRESS" });
  const config = mssqlConfig({
    ctx: openContext({}),
    endpoint,
    port: 14330,
    lookupOf: (host) => recordingEgress().lookup(host),
    onErrorMessage: () => {},
  });

  expect(endpoint.instanceName).toBe("SQLEXPRESS");
  expect(config.port).toBe(14330);
  expect(config.options.instanceName).toBeUndefined();
  expect(Object.keys(config.options)).not.toContain("instanceName");
});

test("an open handed no egress service is refused by name before the Browser is asked", async () => {
  const session = new MssqlSession(
    openContext({ host: "127.0.0.1", database: "app", instanceName: "SQLEXPRESS" }, { socketEgress: undefined }),
    MSSQL_TEST_GRAMMAR,
  );

  expect(await rejection(session.connect())).toBeInstanceOf(DatabaseConfigError);
  expect(received).toEqual([]);
});
