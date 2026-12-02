/**
 * Every socket the REST client opens dials through the call's egress service (`ctx.socketEgress`): a call without
 * the service is refused before any transport is built, every request resolves its host through the lookup the
 * service answered, and a refusal of the service, thrown for a literal or handed a socket by the lookup it answered,
 * reaches the caller as the very object, never reworded by the error table.
 *
 * The requests go to a local node:http server through the SDK's real text transport; the service stand-ins answer
 * 127.0.0.1 for any name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildWeaviateConnectionOptions } from "../../src/connection-options";
import { WEAVIATE_NO_EGRESS_SERVICE } from "../../src/egress";
import { toProviderError, type WeaviateErrorContext } from "../../src/error-table";
import { DatabaseConfigError } from "../../src/errors";
import { createRestWeaviateClient } from "../../src/rest-client";
import { WEAVIATE_CLIENT_ROUTES } from "../../src/routes";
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

/** A local server answering every request with a meta body, counting what it received. */
async function metaServer(): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.setHeader("content-type", "application/json");
    response.end('{"version":"1.40.2"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, hits: () => hits };
}

const options = (host: string, port: number) =>
  buildWeaviateConnectionOptions({ connection: { host, port }, refuseWrites: false });

const context = (port: number): WeaviateErrorContext => ({
  phase: "connect",
  op: "meta",
  endpoint: { host: "weaviate.invalid", port },
  responseCapBytes: 1024,
  timeoutMs: 10_000,
  secretForms: [],
  withholdServerWords: false,
});

const meta = { op: "meta", params: {}, query: {} } as const;

describe("the call's socket egress service", () => {
  test("a context without the egress service is refused before any request", async () => {
    const server = await metaServer();
    let thrown: unknown;
    try {
      createRestWeaviateClient(options("weaviate.invalid", server.port), WEAVIATE_CLIENT_ROUTES, undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(WEAVIATE_NO_EGRESS_SERVICE);
    expect(server.hits()).toBe(0);
  });

  test("every request dials through the lookup the service answered for its host", async () => {
    const server = await metaServer();
    const egress = loopbackEgress();
    const client = createRestWeaviateClient(options("weaviate.invalid", server.port), WEAVIATE_CLIENT_ROUTES, egress);
    try {
      const answer = await client.send(meta, AbortSignal.timeout(10_000));
      expect(answer.status).toBe(200);
      expect(answer.text).toBe('{"version":"1.40.2"}');
    } finally {
      client.close();
    }
    // Asked once, for the origin's host, and the socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["weaviate.invalid"]);
    expect(egress.resolved).toEqual(["weaviate.invalid"]);
    expect(server.hits()).toBe(1);
  });

  test("a refusal the service throws reaches the caller as the very object", async () => {
    const server = await metaServer();
    const refusal = new Error("refused by the egress rule");
    let thrown: unknown;
    try {
      createRestWeaviateClient(
        options("weaviate.invalid", server.port),
        WEAVIATE_CLIENT_ROUTES,
        throwingEgress(refusal),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(refusal);
    // The error table passes it on unworded, where any other unknown error becomes a fixed sentence.
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const server = await metaServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const client = createRestWeaviateClient(options("weaviate.invalid", server.port), WEAVIATE_CLIENT_ROUTES, egress);
    let thrown: unknown;
    try {
      await client.send(meta, AbortSignal.timeout(10_000));
    } catch (error) {
      thrown = error;
    } finally {
      client.close();
    }
    expect(thrown).toBe(refusal);
    expect(toProviderError(thrown, context(server.port))).toBe(refusal);
    expect(egress.resolved).toEqual(["weaviate.invalid"]);
    expect(server.hits()).toBe(0);
  });
});
