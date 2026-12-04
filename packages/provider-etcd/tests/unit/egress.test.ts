/**
 * Every channel the gRPC client opens dials through the call's egress service (`ctx.socketEgress`): a call without the
 * service is refused before any field is read and before any channel exists, the options hand the SDK's channel the
 * service as its lookup source, and a refusal of the service, thrown for a literal or handed the channel by the lookup
 * it answered, reaches the caller as the very object, never reworded by the error table. The resolver's own failure,
 * a name no resolver answers, is no refusal of the service: the table words it as a server it could not reach.
 *
 * The first cases read the options and the error table alone; the last dial a local grpc-js server through each
 * service over the SDK's real channel, under a name no resolver knows, which reaches the server only through the
 * service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Server, ServerCredentials, type ServiceDefinition } from "@grpc/grpc-js";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { EtcdClient } from "../../src/client";
import { buildEtcdConnectionOptions, type EtcdConnectionInput } from "../../src/connection-options";
import { ETCD_NO_EGRESS_SERVICE } from "../../src/egress";
import { type EtcdErrorContext, toEtcdError, toProviderError } from "../../src/errors";
import { createGrpcEtcdClient, etcdDefinition } from "../../src/grpc-client";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { handingEgress, loopbackEgress, passThroughEgress, throwingEgress } from "../helpers/egress";

const input = (socketEgress: SocketEgress | undefined, host: unknown = "etcd.test"): EtcdConnectionInput => ({
  connection: { host: host as string, port: 2379 },
  refuseWrites: false,
  executionReadOnly: false,
  socketEgress,
});

const CONTEXT: EtcdErrorContext = {
  command: "get",
  write: false,
  connection: { host: "etcd.test", port: 2379, runtimeReportsTlsCause: false, receiveCapBytes: 1024, timeoutMs: 5000 },
};

/** The error a lookup hands its callback, after the socket asked it for `hostname`. */
function handed(lookup: ReturnType<SocketEgress["lookup"]>, hostname: string): Promise<Error | null> {
  return new Promise((resolve) => {
    (lookup as (...args: unknown[]) => void)(hostname, {}, (error: Error | null) => resolve(error));
  });
}

describe("the call's egress service", () => {
  test("a call that carries no egress service is refused by name, before any field is read", () => {
    let thrown: unknown;
    try {
      // The host is refused by its own rule when the service is present: the service is read first.
      buildEtcdConnectionOptions(input(undefined, "etcd:2379"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as Error).message).toBe(ETCD_NO_EGRESS_SERVICE);
    expect(ETCD_NO_EGRESS_SERVICE).toBe(
      "This call carries no socket egress service, so the etcd provider dials nothing: Studio's host passes the service on every call.",
    );
  });

  test("the channel's lookup source asks the call's service for the host it is handed", () => {
    const egress = passThroughEgress();
    const options = buildEtcdConnectionOptions(input(egress));
    expect(egress.asked).toEqual([]);
    options.lookup("etcd.test");
    expect(egress.asked).toEqual(["etcd.test"]);
  });

  test("a refusal the service throws for a literal passes through the error table as the very object", () => {
    const refusal = new Error(crypto.randomUUID());
    const options = buildEtcdConnectionOptions(input(throwingEgress(refusal)));
    let thrown: unknown;
    try {
      options.lookup("10.0.0.5");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(refusal);
    expect(toProviderError(toEtcdError(thrown), CONTEXT)).toBe(refusal);
    expect(toProviderError(thrown, CONTEXT)).toBe(refusal);
  });

  test("a refusal the answered lookup hands the socket passes through the error table as the very object", async () => {
    const refusal = new Error(crypto.randomUUID());
    const options = buildEtcdConnectionOptions(input(handingEgress(refusal)));
    const error = await handed(options.lookup("etcd.test"), "etcd.test");
    expect(error).toBe(refusal);
    expect(toProviderError(toEtcdError(error), CONTEXT)).toBe(refusal);
  });

  test("the resolver's own failure is no refusal of the service: the table words it as a server it could not reach", async () => {
    const notFound = Object.assign(new Error("getaddrinfo ENOTFOUND etcd.test"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
    });
    const service: SocketEgress = {
      lookup: () =>
        ((_hostname: string, _options: unknown, callback: (error: Error | null) => void) =>
          callback(notFound)) as ReturnType<SocketEgress["lookup"]>,
    };
    const options = buildEtcdConnectionOptions(input(service));
    const error = await handed(options.lookup("etcd.test"), "etcd.test");
    expect(error).toBe(notFound);
    const mapped = toProviderError(toEtcdError(error), CONTEXT);
    expect(mapped).not.toBe(notFound);
    expect(mapped).toBeInstanceOf(ConnectionError);
    expect(mapped.message).toBe(
      "No etcd answered a plaintext connection at etcd.test:2379. If this etcd serves TLS (kubeadm and k3s always do), choose an SSL mode under SSL / TLS; otherwise check the host, the port and the tunnel. (ENOTFOUND)",
    );
  });
});

describe("every channel dials through the call's egress service", () => {
  const servers: Server[] = [];
  const clients: EtcdClient[] = [];
  afterEach(async () => {
    // oxlint-disable-next-line no-await-in-loop -- each client closes before the servers stop.
    for (const client of clients.splice(0)) await client.close();
    for (const server of servers.splice(0)) server.forceShutdown();
  });

  /** A local grpc-js server answering Maintenance/Status, counting the calls it received. */
  async function etcdServer(): Promise<{ port: number; hits: () => number }> {
    let hits = 0;
    const server = new Server();
    server.addService(etcdDefinition()["etcdserverpb.Maintenance"] as unknown as ServiceDefinition, {
      Status: (_call: unknown, callback: (error: null, answer: object) => void) => {
        hits += 1;
        callback(null, {
          header: { cluster_id: "1", member_id: "2", revision: "3", raft_term: "4" },
          version: "3.7.2",
        });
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

  /** The client of an open whose host is a name no resolver knows, under `socketEgress`. */
  async function open(socketEgress: SocketEgress, port: number): Promise<EtcdClient> {
    const options = buildEtcdConnectionOptions({
      ...input(socketEgress, "etcd-egress.invalid"),
      connection: { host: "etcd-egress.invalid", port },
    });
    const client = await createGrpcEtcdClient(options);
    clients.push(client);
    return client;
  }

  const call = () => ({ signal: new AbortController().signal, deadline: Date.now() + 5000 });

  test("a name no resolver knows reaches the server only through the service's lookup, which the channel asked", async () => {
    const served = await etcdServer();
    const egress = loopbackEgress();
    const client = await open(egress, served.port);
    expect((await client.status(call())).version).toBe("3.7.2");
    expect(egress.asked).toEqual(["etcd-egress.invalid"]);
    expect(egress.resolved).toContain("etcd-egress.invalid");
    expect(served.hits()).toBe(1);
  });

  test("a refusal the service throws or hands the channel reaches the caller as the very object, and nothing is sent", async () => {
    const served = await etcdServer();
    for (const egress of [throwingEgress, handingEgress]) {
      const refusal = new Error(crypto.randomUUID());
      let thrown: unknown;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one service after the other, each on its own channel.
        const client = await open(egress(refusal), served.port);
        // oxlint-disable-next-line no-await-in-loop -- the one call on that channel.
        await client.status(call());
      } catch (error) {
        thrown = error;
      }
      expect(toProviderError(thrown, CONTEXT)).toBe(refusal);
    }
    expect(served.hits()).toBe(0);
  });
});
