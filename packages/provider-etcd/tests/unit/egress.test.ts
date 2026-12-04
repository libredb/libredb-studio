/**
 * Every channel the gRPC client opens dials through the call's egress service (`ctx.socketEgress`): a call without the
 * service is refused before any field is read and before any channel exists, the options hand the SDK's channel the
 * service as its lookup source, and a refusal of the service, thrown for a literal or handed the channel by the lookup
 * it answered, reaches the caller as the very object, never reworded by the error table. The resolver's own failure,
 * a name no resolver answers, is no refusal of the service: the table words it as a server it could not reach.
 *
 * These cases read the options and the error table alone; grpc-client.test.ts dials a local grpc-js server through
 * each service over the SDK's real channel.
 */
import { describe, expect, test } from "bun:test";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { buildEtcdConnectionOptions, type EtcdConnectionInput } from "../../src/connection-options";
import { ETCD_NO_EGRESS_SERVICE } from "../../src/egress";
import { type EtcdErrorContext, toEtcdError, toProviderError } from "../../src/errors";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { handingEgress, passThroughEgress, throwingEgress } from "../helpers/egress";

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
