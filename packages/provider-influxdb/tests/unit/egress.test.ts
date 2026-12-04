/**
 * Every socket the route-table client opens dials through the call's egress service (`ctx.socketEgress`): a call
 * without the service is refused before any transport is built, every request resolves its host through the lookup
 * the service answered, and a refusal of the service, thrown for a literal or handed a socket by the lookup it
 * answered, reaches the caller as the very object.
 *
 * The requests go to a local node:http server through the SDK's real text transport; the service stand-ins answer
 * 127.0.0.1 for any name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createInfluxClient } from "../../src/client";
import { buildInfluxConnectionOptions } from "../../src/connection-options";
import { INFLUX_NO_EGRESS_SERVICE, isEgressRefusal } from "../../src/egress";
import { DatabaseConfigError } from "../../src/kinds";
import { INFLUXQL_ROUTES } from "../../src/routes";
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

/** A local server answering every request as a 1.x `/ping` does, counting what it received. */
async function pingServer(): Promise<{ port: number; hits: () => number }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.writeHead(204);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, hits: () => hits };
}

const options = (port: number) =>
  buildInfluxConnectionOptions({
    engine: "influxdb",
    connection: { host: "influx.invalid", port },
    refuseWrites: false,
  });

const ping = { route: "ping", values: {} } as const;

/** What `run` threw; a failed test if it returned. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("the call's socket egress service", () => {
  test("a context without the egress service is refused by name before any transport is built", async () => {
    const server = await pingServer();
    let built = 0;
    const thrown = thrownBy(() =>
      createInfluxClient(options(server.port), INFLUXQL_ROUTES, undefined, () => {
        built += 1;
        throw new Error("no transport may be built");
      }),
    );
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(INFLUX_NO_EGRESS_SERVICE);
    expect(built).toBe(0);
    expect(server.hits()).toBe(0);
  });

  test("every request dials through the lookup the service answered for its host", async () => {
    const server = await pingServer();
    const egress = loopbackEgress();
    const client = createInfluxClient(options(server.port), INFLUXQL_ROUTES, egress);
    try {
      expect((await client.send(ping, AbortSignal.timeout(10_000))).status).toBe(204);
    } finally {
      client.close();
    }
    // Asked once, for the origin's host, and the socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["influx.invalid"]);
    expect(egress.resolved).toEqual(["influx.invalid"]);
    expect(server.hits()).toBe(1);
  });

  test("a refusal the service throws reaches the caller as the very object, before any socket", async () => {
    const server = await pingServer();
    const refusal = new Error("refused by the egress rule");
    const thrown = thrownBy(() => createInfluxClient(options(server.port), INFLUXQL_ROUTES, throwingEgress(refusal)));
    expect(thrown).toBe(refusal);
    // Recorded as the service's refusal, so the error table passes it on unworded.
    expect(isEgressRefusal(thrown)).toBe(true);
    expect(server.hits()).toBe(0);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const server = await pingServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);
    const client = createInfluxClient(options(server.port), INFLUXQL_ROUTES, egress);
    let thrown: unknown;
    try {
      await client.send(ping, AbortSignal.timeout(10_000));
    } catch (error) {
      thrown = error;
    } finally {
      client.close();
    }
    expect(thrown).toBe(refusal);
    expect(isEgressRefusal(thrown)).toBe(true);
    expect(egress.resolved).toEqual(["influx.invalid"]);
    expect(server.hits()).toBe(0);
  });

  test("an error that is not the service's refusal is not recorded as one", () => {
    expect(isEgressRefusal(new Error("refused by the egress rule"))).toBe(false);
    expect(isEgressRefusal("refused")).toBe(false);
  });
});
