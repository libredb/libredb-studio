/**
 * Every channel the gRPC client opens dials through the call's egress service (`ctx.socketEgress`): a call without the
 * service is refused before any channel is opened, the SDK's channel asks the service once for the target's host and
 * dials only addresses the lookup it answered gave, and a refusal of the service, thrown for a literal or handed the
 * channel by the lookup it answered, reaches the caller as the very object, never reworded by the error table.
 *
 * The calls go to a local grpc-js server over the SDK's real channel; the service stand-ins answer 127.0.0.1 for any
 * name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Server, ServerCredentials } from "@grpc/grpc-js";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { MilvusError } from "../../src/client";
import { buildMilvusConnectionOptions, milvusErrorConnection } from "../../src/connection-options";
import { MILVUS_NO_EGRESS_SERVICE } from "../../src/egress";
import { toMilvusError, toProviderError } from "../../src/error-table";
import { DatabaseConfigError } from "../../src/errors";
import { allowlistedService, createGrpcMilvusClient } from "../../src/grpc-client";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";
import { openContext, served } from "../helpers/served";

const OK = { code: 0, error_code: "Success", reason: "", retriable: false, detail: "", extra_info: {} };

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.forceShutdown();
});

/** A local grpc-js server answering GetVersion, counting what it received. */
async function versionServer(): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = new Server();
  server.addService(allowlistedService(), {
    GetVersion: (_call: unknown, callback: (error: null, answer: object) => void) => {
      hits += 1;
      callback(null, { status: OK, version: "3.0.2" });
    },
  });
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
  servers.push(server);
  return { port, hits: () => hits };
}

/** The options for a name no resolver knows, dialled through `socketEgress`. */
const options = (port: number, socketEgress: SocketEgress | undefined) =>
  buildMilvusConnectionOptions({
    connection: { host: "milvus.invalid", port },
    refuseWrites: false,
    executionReadOnly: false,
    socketEgress,
  });

const call = () => ({ db: "default", signal: AbortSignal.timeout(10_000), deadline: Date.now() + 10_000 });

const context = (port: number) => ({
  operation: "connection test",
  write: false,
  connection: milvusErrorConnection(options(port, loopbackEgress()), 10_000),
  secretForms: [],
});

/** What `run` rejects with; an answer fails the test. */
async function rejection(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => {
      throw new Error("The call answered, though this test expects it to fail");
    },
    (error: unknown) => error,
  );
}

describe("the call's socket egress service", () => {
  test("a context without the egress service is refused before any channel", async () => {
    const server = await versionServer();
    let thrown: unknown;
    try {
      options(server.port, undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(MILVUS_NO_EGRESS_SERVICE);
    expect(server.hits()).toBe(0);
  });

  test("every call dials through the lookup the service answered for its host", async () => {
    const server = await versionServer();
    const egress = loopbackEgress();
    const client = await createGrpcMilvusClient(options(server.port, egress));
    try {
      expect(await client.getVersion(call())).toMatchObject({ version: "3.0.2" });
    } finally {
      client.close();
    }
    // Asked once, for the target's bare host, and the channel resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["milvus.invalid"]);
    expect(egress.resolved.length).toBeGreaterThan(0);
    expect(new Set(egress.resolved)).toEqual(new Set(["milvus.invalid"]));
    expect(server.hits()).toBe(1);
  });

  test("a refusal the service throws reaches the caller as the very object", async () => {
    const server = await versionServer();
    const refusal = new Error("refused by the egress rule");
    const thrown = await rejection(createGrpcMilvusClient(options(server.port, throwingEgress(refusal))));
    expect(thrown).toBe(refusal);
    // The error table passes it on unworded, where any other unknown error becomes a fixed sentence, and the adapter's
    // half carries it as the cause of the error it makes of it.
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(toProviderError(toMilvusError(thrown), context(server.port))).toBe(refusal);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands the channel reaches the caller as the very object", async () => {
    const server = await versionServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const client = await createGrpcMilvusClient(options(server.port, egress));
    let thrown: unknown;
    try {
      thrown = await rejection(client.getVersion(call()));
    } finally {
      client.close();
    }
    // The client's every failure is a MilvusError; this one carries the service's refusal, which the table answers.
    expect(thrown).toBeInstanceOf(MilvusError);
    expect((thrown as MilvusError).cause).toBe(refusal);
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(egress.resolved.length).toBeGreaterThan(0);
    expect(server.hits()).toBe(0);
  });

  test("a refusal of the service reaches the record's open as the very object, thrown or handed, and the open sends nothing", async () => {
    // A gRPC channel asks its lookup when it opens and dials once, so the open is where a refusal of the service lands:
    // thrown for the literal before any channel exists, or handed the channel, which rejects GetVersion with it.
    const server = await versionServer();
    for (const [refusal, egress] of [
      [new Error("refused by the egress rule"), (error: Error) => throwingEgress(error)],
      [new Error("refused by the egress rule after resolving"), (error: Error) => handingEgress(error)],
    ] as const) {
      const record = served();
      // oxlint-disable-next-line no-await-in-loop -- one open at a time, each through its own service.
      const thrown = await rejection(
        record.open(openContext({ connection: { host: "milvus.invalid", port: server.port } }, egress(refusal))),
      );
      expect(thrown).toBe(refusal);
    }
    expect(server.hits()).toBe(0);
  });
});
