/**
 * Every socket the package opens dials through the call's egress service (`ctx.socketEgress`): a call without the
 * service is refused by name before any transport is built, every request resolves its host through the lookup the
 * service answered, and a refusal of the service, thrown for a literal or handed a socket by the lookup it answered,
 * reaches the caller as the very object and is known as the service's, while the resolver's own failure is not.
 *
 * The requests go to a local node:http server through the SDK's real text transport, built with the lookup source
 * `egressLookupSource` answers; the service stand-ins answer 127.0.0.1 for any name, so a name no resolver knows
 * reaches the server only through the service's lookup. The transport's failures are this file's own plain errors:
 * the package's failure table is the client's (transport-failures.ts), held with the client in client.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { createTextTransport, type TransportFailures } from "@libredb/provider-sdk/net";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { egressLookupSource, isEgressRefusal, KUBERNETES_NO_EGRESS_SERVICE, requireEgress } from "../../src/egress";
import { DatabaseConfigError } from "../../src/failures";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** A local server answering every request with the version document, counting what it received. */
async function versionServer(): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.setHeader("content-type", "application/json");
    response.end('{"gitVersion":"v1.35.5+k3s1"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, hits: () => hits };
}

const FAILURES: TransportFailures = {
  refusal: (message) => new Error(message),
  failure: (_kind, message) => new Error(message),
  unreachable: (endpoint) => new Error(`No answer from ${endpoint}`),
};

/** The SDK's text transport to a name no resolver knows, dialling through the service's lookup. */
function transportThrough(service: SocketEgress, port: number) {
  return createTextTransport({
    origin: { scheme: "http", host: "kube.invalid", port },
    tls: null,
    maxSockets: 1,
    headers: {},
    lookup: egressLookupSource(service),
    failures: FAILURES,
  });
}

const version = (port: number) => ({
  method: "GET" as const,
  url: `http://kube.invalid:${port}/version`,
  signal: AbortSignal.timeout(10_000),
  maxResponseBytes: 1024,
});

describe("the call's socket egress service", () => {
  test("a call without the egress service is refused by name before any transport is built", () => {
    let thrown: unknown;
    try {
      requireEgress(undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(KUBERNETES_NO_EGRESS_SERVICE);
    const service = loopbackEgress();
    expect(requireEgress(service)).toBe(service);
  });

  test("every request dials through the lookup the service answered for the origin's host", async () => {
    const server = await versionServer();
    const egress = loopbackEgress();
    const transport = transportThrough(egress, server.port);
    try {
      const answer = await transport.request(version(server.port));
      expect(answer.status).toBe(200);
      expect(answer.text).toBe('{"gitVersion":"v1.35.5+k3s1"}');
    } finally {
      transport.close();
    }
    // Asked for the origin's host, and the socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["kube.invalid"]);
    expect(egress.resolved).toEqual(["kube.invalid"]);
    expect(server.hits()).toBe(1);
  });

  test("a refusal the service throws reaches the caller as the very object, before any socket", async () => {
    const server = await versionServer();
    const refusal = new Error("refused by the egress rule");
    let thrown: unknown;
    try {
      const transport = transportThrough(throwingEgress(refusal), server.port);
      try {
        await transport.request(version(server.port));
      } finally {
        transport.close();
      }
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(refusal);
    expect(isEgressRefusal(thrown)).toBe(true);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const server = await versionServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const transport = transportThrough(egress, server.port);
    let thrown: unknown;
    try {
      await transport.request(version(server.port));
    } catch (error) {
      thrown = error;
    } finally {
      transport.close();
    }
    expect(thrown).toBe(refusal);
    expect(isEgressRefusal(thrown)).toBe(true);
    expect(egress.resolved).toEqual(["kube.invalid"]);
    expect(server.hits()).toBe(0);
  });

  test("the resolver's own failure is no refusal of the service, and an error the service never raised is none", async () => {
    const server = await versionServer();
    const unresolved = Object.assign(new Error("getaddrinfo ENOTFOUND kube.invalid"), { syscall: "getaddrinfo" });
    const transport = transportThrough(handingEgress(unresolved), server.port);
    let thrown: unknown;
    try {
      await transport.request(version(server.port));
    } catch (error) {
      thrown = error;
    } finally {
      transport.close();
    }
    expect(thrown).toBeDefined();
    expect(isEgressRefusal(unresolved)).toBe(false);
    expect(isEgressRefusal(thrown)).toBe(false);
    expect(isEgressRefusal(new Error("refused by the egress rule"))).toBe(false);
    expect(isEgressRefusal("refused")).toBe(false);
    expect(server.hits()).toBe(0);
  });
});
