/**
 * Every channel the gRPC client opens, the bootstrap's and every listed leader's, dials through the call's egress
 * service (`ctx.socketEgress`): a call without the service is refused before any channel is opened, the SDK's channel
 * asks the service once for its target's host and dials only addresses the lookup it answered gave, and a refusal of
 * the service, thrown for a literal or handed the channel by the lookup it answered, reaches the caller as the very
 * object, never reworded by the error table.
 *
 * The calls go to a local grpc-js server over the SDK's real channel; the service stand-ins answer 127.0.0.1 for any
 * name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Server, ServerCredentials, type ServerWritableStream, type ServiceDefinition } from "@grpc/grpc-js";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { OxiaClient } from "../../src/client";
import { buildOxiaConnectionOptions, oxiaErrorConnection } from "../../src/connection-options";
import { OXIA_NO_EGRESS_SERVICE } from "../../src/egress";
import { OxiaError, toOxiaError, toProviderError } from "../../src/error-table";
import { DatabaseConfigError } from "../../src/errors";
import { allowlistedServices, createGrpcOxiaClient } from "../../src/grpc-client";
import { oxiaInput } from "../helpers/connection";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";

const servers: Server[] = [];
const clients: OxiaClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const server of servers.splice(0)) server.forceShutdown();
});

/**
 * A local grpc-js server answering Health/Check, a shard map whose one shard is led by `leader` (the port filled in
 * when the server is bound), and a Read of that shard, counting the calls it received.
 */
async function oxiaServer(leader = "leader.invalid"): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  let port = 0;
  const server = new Server();
  const services = allowlistedServices();
  server.addService(services.client as ServiceDefinition, {
    GetShardAssignments: (call: ServerWritableStream<object, object>) => {
      hits += 1;
      call.write({
        namespaces: {
          default: {
            assignments: [
              {
                shard: "0",
                leader: `${leader}:${port}`,
                int32_hash_range: { min_hash_inclusive: 0, max_hash_inclusive: 0xffffffff },
              },
            ],
            shard_key_router: "XXHASH3",
          },
        },
      });
    },
    Read: (call: ServerWritableStream<object, object>) => {
      hits += 1;
      call.write({ gets: [{ status: "KEY_NOT_FOUND" }] });
      call.end();
    },
  });
  server.addService(services.health as ServiceDefinition, {
    Check: (_call: unknown, callback: (error: null, answer: object) => void) => {
      hits += 1;
      callback(null, { status: "SERVING" });
    },
  });
  port = await new Promise<number>((resolve, reject) =>
    server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
  servers.push(server);
  return { port, hits: () => hits };
}

/** The options for a name no resolver knows, dialled through `socketEgress`, with `dataServers` listed. */
const options = (port: number, socketEgress: SocketEgress | undefined, dataServers?: string) =>
  buildOxiaConnectionOptions(
    oxiaInput({ host: "oxia.invalid", port, ...(dataServers === undefined ? {} : { dataServers }), socketEgress }),
  );

const client = (built: ReturnType<typeof options>): OxiaClient => {
  const created = createGrpcOxiaClient(built);
  clients.push(created);
  return created;
};

const call = () => ({ signal: AbortSignal.timeout(10_000), deadline: Date.now() + 10_000 });

const context = (port: number) => ({
  operation: "connection test",
  connection: oxiaErrorConnection(options(port, loopbackEgress()), 10_000),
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
    const server = await oxiaServer();
    let thrown: unknown;
    try {
      options(server.port, undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(OXIA_NO_EGRESS_SERVICE);
    expect(server.hits()).toBe(0);
  });

  test("every call dials through the lookup the service answered for its host", async () => {
    const server = await oxiaServer();
    const egress = loopbackEgress();
    expect(await client(options(server.port, egress)).health(call())).toBe("SERVING");
    // Asked once, for the target's bare host, and the channel resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["oxia.invalid"]);
    expect(egress.resolved.length).toBeGreaterThan(0);
    expect(new Set(egress.resolved)).toEqual(new Set(["oxia.invalid"]));
    expect(server.hits()).toBe(1);
  });

  test("every leader channel's lookup is the call's egress service", async () => {
    // The shard map names a leader under another name, listed under Data servers, so the Read opens a channel of its
    // own to it: the service is asked for that host too, and that channel dials through the lookup it answered.
    const server = await oxiaServer("leader.invalid");
    const egress = loopbackEgress();
    const oxia = client(options(server.port, egress, `leader.invalid:${server.port}`));
    const snapshot = await oxia.getSnapshot(call());
    const [shard] = snapshot.shards;
    if (shard === undefined) throw new Error("The shard map names no shard");
    expect(shard.leader).toMatchObject({ host: "leader.invalid", bootstrap: false });
    expect(await oxia.read(shard, [{ key: "a", includeValue: true, comparison: "EQUAL" }], call())).toEqual([
      { status: "KEY_NOT_FOUND" },
    ]);
    expect(egress.asked).toEqual(["oxia.invalid", "leader.invalid"]);
    expect(new Set(egress.resolved)).toEqual(new Set(["oxia.invalid", "leader.invalid"]));
    expect(server.hits()).toBe(2);
  });

  test("a refusal the service throws reaches the caller as the very object", async () => {
    const server = await oxiaServer();
    const refusal = new Error("refused by the egress rule");
    const thrown = await rejection(client(options(server.port, throwingEgress(refusal))).getSnapshot(call()));
    // The error table passes it on unworded, where any other unknown error becomes a fixed sentence, and the adapter's
    // half carries it as the cause of the error it makes of it.
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(toProviderError(toOxiaError(thrown, "GetShardAssignments"), context(server.port))).toBe(refusal);
    // Health opens its channel inside the call, so the adapter's half carries the refusal as its cause.
    const health = await rejection(client(options(server.port, throwingEgress(refusal))).health(call()));
    expect(health).toBeInstanceOf(OxiaError);
    expect((health as OxiaError).cause).toBe(refusal);
    expect(toProviderError(health, context(server.port))).toBe(refusal);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands the channel reaches the caller as the very object", async () => {
    const server = await oxiaServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const thrown = await rejection(client(options(server.port, egress)).health(call()));
    // The client's every failure is an OxiaError; this one carries the service's refusal, which the table answers.
    expect(thrown).toBeInstanceOf(OxiaError);
    expect((thrown as OxiaError).cause).toBe(refusal);
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(egress.resolved.length).toBeGreaterThan(0);
    expect(server.hits()).toBe(0);
  });
});
