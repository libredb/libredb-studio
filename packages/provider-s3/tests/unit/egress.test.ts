/**
 * Every socket the session's byte transport opens dials through the call's egress service (`ctx.socketEgress`): a
 * session without the service is refused before any transport is built, every request resolves its host through the
 * lookup the service answered, and a refusal of the service, thrown for a literal or handed a socket by the lookup it
 * answered, reaches the caller as the very object, never reworded by the error mapping, even once the session's
 * lifetime has ended.
 *
 * The requests go to a local node:http server through the SDK's real byte transport; the service stand-ins answer
 * 127.0.0.1 for any name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createS3Client, openS3Transport, type S3ClientContext } from "../../src/client";
import { buildS3ConnectionOptions } from "../../src/connection-options";
import { S3_NO_EGRESS_SERVICE } from "../../src/egress";
import { toProviderError } from "../../src/errors";
import { DatabaseConfigError } from "../../src/kinds";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";
import { bucketsXml } from "../helpers/fake-transport";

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

/** A local server answering every request with a one-bucket listing, counting what it received. */
async function bucketServer(): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.setHeader("content-type", "application/xml");
    response.end(bucketsXml(["sales"]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, hits: () => hits };
}

/** An unsigned connection to a name no resolver knows, in the clear by the consent box. */
const options = (port: number) =>
  buildS3ConnectionOptions({
    connection: { host: "s3.invalid", port, user: "", password: "", allowInsecureAuth: true },
    refuseWrites: false,
    executionReadOnly: false,
  });

const clock = () => new Date();
const call = () => ({ signal: AbortSignal.timeout(10_000), deadline: Date.now() + 10_000 });

const CONTEXT: S3ClientContext = {
  region: "us-east-1",
  signs: false,
  clock,
  secretForms: [],
  endpointText: "http://s3.invalid:9000",
};

/** A session lifetime that has ended, under which every other failure is the closed sentence. */
function ended(): AbortSignal {
  const lifetime = new AbortController();
  lifetime.abort();
  return lifetime.signal;
}

describe("the call's socket egress service", () => {
  test("a session without the egress service is refused by name before any transport is built", async () => {
    const server = await bucketServer();
    let thrown: unknown;
    try {
      openS3Transport(options(server.port), undefined, clock);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(S3_NO_EGRESS_SERVICE);
    expect(server.hits()).toBe(0);
  });

  test("every request dials through the lookup the service answered for its host", async () => {
    const server = await bucketServer();
    const egress = loopbackEgress();
    const client = createS3Client(openS3Transport(options(server.port), egress, clock));
    try {
      const listing = await client.listBuckets(call());
      expect(listing.buckets.map((bucket) => bucket.name)).toEqual(["sales"]);
    } finally {
      client.close();
    }
    // Asked once, for the origin's host, and the socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["s3.invalid"]);
    expect(egress.resolved).toEqual(["s3.invalid"]);
    expect(server.hits()).toBe(1);
  });

  test("a refusal the service throws reaches the caller as the very object", async () => {
    const server = await bucketServer();
    const refusal = new Error("refused by the egress rule");
    let thrown: unknown;
    try {
      openS3Transport(options(server.port), throwingEgress(refusal), clock);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(refusal);
    // The error mapping passes it on unworded, where any other failure after the lifetime ended is the closed sentence.
    expect(toProviderError(thrown, "ListBuckets", CONTEXT, { lifetime: ended() })).toBe(refusal);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const server = await bucketServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const client = createS3Client(openS3Transport(options(server.port), egress, clock));
    let thrown: unknown;
    try {
      await client.listBuckets(call());
    } catch (error) {
      thrown = error;
    } finally {
      client.close();
    }
    expect(thrown).toBe(refusal);
    expect(toProviderError(thrown, "ListBuckets", CONTEXT, { lifetime: ended() })).toBe(refusal);
    expect(egress.resolved).toEqual(["s3.invalid"]);
    expect(server.hits()).toBe(0);
  });

  test("an error that is not the service's refusal is still worded as closed once the lifetime ended", () => {
    const other = new Error("not a refusal of the egress service");
    expect((toProviderError(other, "ListBuckets", CONTEXT, { lifetime: ended() }) as Error).message).toBe(
      "The connection was closed while a request to the S3 server was in flight.",
    );
  });
});
