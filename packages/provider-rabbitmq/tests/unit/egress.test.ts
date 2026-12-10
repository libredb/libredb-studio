/**
 * Every socket the package opens goes through the call's egress service: the management transport resolves its host
 * through the open's service, each stream read dials through its own call's, a call without the service dials nothing,
 * and a refusal of the service, thrown when it is asked or handed to a socket by the lookup it answered, reaches the
 * caller as the very object. The service here is a stand-in (`tests/helpers/egress.ts`): Studio's address rule is the
 * host's service's, held by Studio's own tests.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import { lookup as dnsLookup } from "node:dns";
import type { ProviderImpl, SocketEgress } from "@libredb/provider-sdk/calls";
import { RABBITMQ_NO_EGRESS_SERVICE } from "../../src/errors";
import { routeTarget } from "../../src/management/routes";
import { rabbitmqProviderImpl } from "../../src/provider";
import { PASS_THROUGH_EGRESS, recordingEgress, refusingEgress } from "../helpers/egress";
import { closeSteps, type FakePeer, handshakeSteps, startFakePeer } from "../helpers/fake-peer";
import { closeAll, httpListener } from "../helpers/listeners";
import { createManagementStub } from "../helpers/management-stub";
import { AGENT_STATEMENTS, callContext, openContext, readOnly, refusalOf, rejection, served } from "../helpers/served";

const READ = '{"vhost": "/", "stream": "orders", "from": "first", "limit": 1}';
const WHOAMI = '{"name":"studio-reader","tags":["management"]}';
const OVERVIEW = '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}';
const STREAM = '{"type":"stream","online":["rabbit@a"],"members":["rabbit@a"]}';

const peers: FakePeer[] = [];
afterEach(async () => {
  await Promise.all(peers.splice(0).map((peer) => peer.stop()));
  await closeAll();
});

/** The stub key of a route's target. */
function stubKey(target: ReturnType<typeof routeTarget>): string {
  const query = [...(target.params ?? new URLSearchParams())]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return query === "" ? `GET ${target.pathname}` : `GET ${target.pathname}?${query}`;
}

/** A management stub that answers the open and the type check of "/" "orders": no socket on the management side. */
function stubbed() {
  const stub = createManagementStub({
    [stubKey(routeTarget("whoami", {}, ""))]: { status: 200, body: WHOAMI },
    [stubKey(routeTarget("overview-version", {}, ""))]: { status: 200, body: OVERVIEW },
    [stubKey(routeTarget("stream-type", { vhost: "/", name: "orders" }, ""))]: { status: 200, body: STREAM },
  });
  const record = served(rabbitmqProviderImpl({ managementTransport: stub.factory }) as ProviderImpl<unknown>);
  return { stub, record };
}

/** A real management API on loopback, closing every connection after its answer, so each request is a new socket. */
async function managementApi() {
  return httpListener((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const body =
      path === "/api/whoami"
        ? WHOAMI
        : path === "/api/overview"
          ? OVERVIEW
          : path === "/api/vhosts"
            ? '[{"name":"/"}]'
            : STREAM;
    response.writeHead(200, { "content-type": "application/json", connection: "close" });
    response.end(body);
  });
}

/** A peer that plays one read of one message's handshake and close. */
async function readPeer(): Promise<FakePeer> {
  const peer = await startFakePeer([...handshakeSteps(), ...closeSteps]);
  peers.push(peer);
  return peer;
}

describe("the egress service", () => {
  test("a context without the egress service is refused before any socket or request", async () => {
    const { stub, record } = stubbed();
    const refused = await rejection(record.open(openContext({ socketEgress: null })));
    expect(refusalOf(refused)).toEqual({ kind: "config", message: RABBITMQ_NO_EGRESS_SERVICE });
    expect(stub.built).toHaveLength(0);
    // An open session's read under a call without the service dials nothing either.
    const peer = await readPeer();
    const { handle } = await record.open(openContext({ connection: { amqpPort: String(peer.port) } }));
    const read = await rejection(
      record.console.execute(handle, { statement: READ, page: { unlimited: true } }, callContext(30_000, null)),
    );
    expect(refusalOf(read)).toEqual({ kind: "config", message: RABBITMQ_NO_EGRESS_SERVICE });
    expect(peer.dials).toBe(0);
    await record.close(handle, callContext());
  });

  test("the AMQP socket dials through the lookup the service answered for its host", async () => {
    const { record } = stubbed();
    const peer = await readPeer();
    const { handle } = await record.open(
      openContext({ connection: { host: "localhost", amqpPort: String(peer.port) } }),
    );
    const egress = recordingEgress();
    await record.console.execute(handle, { statement: READ, page: { unlimited: true } }, callContext(30_000, egress));
    expect(egress.asked).toEqual(["localhost"]);
    expect(egress.looked).toEqual(["localhost"]);
    expect(peer.dials).toBe(1);
    await record.close(handle, callContext());
  });

  test("every management request dials through the lookup the service answered for its host", async () => {
    const api = await managementApi();
    const record = served();
    const egress = recordingEgress();
    const { handle } = await record.open(
      openContext({ connection: { host: "localhost", port: api.port, amqpPort: "" }, socketEgress: egress }),
    );
    await record.objects?.tree?.(handle, { action: "containers" }, callContext(30_000, PASS_THROUGH_EGRESS));
    // The transport asks the open's service once, and each of the three sockets dials through its answer.
    expect(egress.asked).toEqual(["localhost"]);
    expect(egress.looked).toEqual(["localhost", "localhost", "localhost"]);
    expect(api.seen.map((request) => request.url.split("?")[0])).toEqual([
      "/api/whoami",
      "/api/overview",
      "/api/vhosts",
    ]);
    await record.close(handle, callContext());
  });

  test("a refusal the service throws reaches the caller as the very object, on the open, editor and agent paths", async () => {
    const refusal = new Error("refused by the egress service");
    const api = await managementApi();
    const open = await rejection(
      served().open(openContext({ connection: { port: api.port }, socketEgress: refusingEgress(refusal, "literal") })),
    );
    expect(open).toBe(refusal);
    expect(api.accepted()).toBe(0);

    const peer = await readPeer();
    const editor = stubbed();
    const session = await editor.record.open(openContext({ connection: { amqpPort: String(peer.port) } }));
    const read = await rejection(
      editor.record.console.execute(
        session.handle,
        { statement: READ, page: { unlimited: true } },
        callContext(30_000, refusingEgress(refusal, "literal")),
      ),
    );
    expect(read).toBe(refusal);

    const agent = stubbed();
    const agentSession = await agent.record.open(
      openContext({ connection: { amqpPort: String(peer.port) }, policy: AGENT_STATEMENTS }),
    );
    const agentRead = await rejection(
      readOnly(
        agent.record,
        agentSession.handle,
        READ,
        undefined,
        callContext(30_000, refusingEgress(refusal, "literal")),
      ),
    );
    expect(agentRead).toBe(refusal);
    expect(peer.dials).toBe(0);
    await editor.record.close(session.handle, callContext());
    await agent.record.close(agentSession.handle, callContext());
  });

  test("a refusal the answered lookup hands a socket reaches the caller as the very object", async () => {
    const refusal = new Error("refused by the egress service");
    // The tree: the open's service passes the open's sockets, then hands the tree's new socket its refusal.
    const api = await managementApi();
    let refusing = false;
    const switching: SocketEgress = {
      lookup: () =>
        ((hostname: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) => {
          if (refusing) queueMicrotask(() => callback(refusal));
          else (dnsLookup as unknown as (...args: unknown[]) => void)(hostname, options, callback);
        }) as unknown as LookupFunction,
    };
    const record = served();
    const { handle } = await record.open(
      openContext({ connection: { host: "localhost", port: api.port, amqpPort: "" }, socketEgress: switching }),
    );
    refusing = true;
    const tree = await rejection(record.objects?.tree?.(handle, { action: "containers" }, callContext()));
    expect(tree).toBe(refusal);
    await record.close(handle, callContext());

    // The read: the call's service answers a lookup that hands the AMQP socket its refusal.
    const peer = await readPeer();
    const editor = stubbed();
    const session = await editor.record.open(
      openContext({ connection: { host: "localhost", amqpPort: String(peer.port) } }),
    );
    const read = await rejection(
      editor.record.console.execute(
        session.handle,
        { statement: READ, page: { unlimited: true } },
        callContext(30_000, refusingEgress(refusal, "resolved")),
      ),
    );
    expect(read).toBe(refusal);
    expect(peer.dials).toBe(0);
    await editor.record.close(session.handle, callContext());
  });
});
