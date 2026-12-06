/**
 * Every socket the session's sender opens dials through the call's egress service (`ctx.socketEgress`): a call without
 * the service is refused before any transport is built, every request resolves its host through the lookup the
 * service answered, and a refusal of the service, thrown for a literal or handed a socket by the lookup it answered,
 * reaches the caller as the very object.
 *
 * The requests go to a local node:http server through the SDK's real text transport; the service stand-ins answer
 * 127.0.0.1 for any name, so a name no resolver knows reaches the server only through the service's lookup.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { httpOrigin } from "@libredb/provider-sdk/net";
import { PROMETHEUS_NO_EGRESS_SERVICE } from "../../src/egress";
import { DatabaseConfigError } from "../../src/kinds";
import { createRequestSender, type OutboundRequest, type RequestSender } from "../../src/send";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";
import { closeAll, httpListener, type Listener } from "../helpers/listeners";

const senders: RequestSender[] = [];

afterEach(async () => {
  for (const sender of senders.splice(0)) sender.close();
  await closeAll();
});

/** A local server answering every request with a build information body. */
const buildInfoServer = () =>
  httpListener((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"status":"success","data":{"version":"3.13.3"}}');
  });

/** A sender to prometheus.invalid at the listener's port, through `socketEgress`. */
function senderThrough(listener: Listener, socketEgress: Parameters<typeof createRequestSender>[0]["socketEgress"]) {
  const sender = createRequestSender({
    origin: httpOrigin("http", "prometheus.invalid", listener.port, (message) => new DatabaseConfigError(message)),
    tls: null,
    headers: {},
    socketEgress,
  });
  senders.push(sender);
  return sender;
}

const buildInfo = (listener: Listener): OutboundRequest => ({
  method: "GET",
  url: new URL(`http://prometheus.invalid:${listener.port}/api/v1/status/buildinfo`),
  signal: AbortSignal.timeout(10_000),
  maxBytes: 1_048_576,
});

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
  test("a context without the egress service is refused before any request", async () => {
    const listener = await buildInfoServer();

    const thrown = thrownBy(() => senderThrough(listener, undefined));

    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).kind).toBe("config");
    expect((thrown as Error).message).toBe(PROMETHEUS_NO_EGRESS_SERVICE);
    expect(listener.accepted()).toBe(0);
  });

  test("every request dials through the lookup the service answered for its host", async () => {
    const listener = await buildInfoServer();
    const egress = loopbackEgress();

    const answer = await senderThrough(listener, egress).send(buildInfo(listener));

    expect(answer).toEqual({
      status: 200,
      contentType: "application/json",
      body: '{"status":"success","data":{"version":"3.13.3"}}',
    });
    // Asked once, for the origin's host, and the socket resolved that name through the lookup it answered.
    expect(egress.asked).toEqual(["prometheus.invalid"]);
    expect(egress.resolved).toEqual(["prometheus.invalid"]);
    expect(listener.seen).toHaveLength(1);
  });

  test("a refusal the service throws reaches the caller as the very object", async () => {
    const listener = await buildInfoServer();
    const refusal = new Error("refused by the egress rule");

    expect(thrownBy(() => senderThrough(listener, throwingEgress(refusal)))).toBe(refusal);
    expect(listener.accepted()).toBe(0);
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const listener = await buildInfoServer();
    const refusal = new Error("refused by the egress rule after resolving");
    const egress = handingEgress(refusal);

    const thrown = await senderThrough(listener, egress)
      .send(buildInfo(listener))
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(thrown).toBe(refusal);
    expect(egress.resolved).toEqual(["prometheus.invalid"]);
    expect(listener.accepted()).toBe(0);
  });
});
