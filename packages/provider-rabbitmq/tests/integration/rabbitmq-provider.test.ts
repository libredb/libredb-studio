/**
 * The RabbitMQ package, end to end, through the record as Studio's host serves it.
 *
 * The real implementation runs whole: the open, the connection options, the management client and its decoders, the
 * object surface, the type check, the AMQP 0-9-1 client, the read loop, the renderer and the error table, every answer
 * and refusal read as the host reads it. Only the broker is fake, and it is fake in recorded form: the management API's
 * answers are replayed through the management API stub (`tests/helpers/management-stub.ts`), keyed by method, path and
 * sorted query, and the broker's AMQP bytes after `basic.consume-ok` through the replay peer
 * (`tests/helpers/fake-peer.ts`). No `mock.module()`.
 *
 * Every answer was captured by Studio's live evidence run from the pinned brokers of its compose file, seeded by its
 * live seed (whose names `tests/helpers/seed-facts.ts` copies); each file's `$captured` names the image, digest,
 * broker version and seed content hash, and the expected outcomes below are keyed by the capture set, the pinned version or `nightly`, never
 * by a version the broker reports. Two answers are built rather than recorded, and each says so where it is built:
 * the type check answered as a stream for the two 530 captures, whose reads the harness forced past that check the
 * same way, and the handshake the scripted peer plays before a captured close.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { REFUSED_LOOPBACK_PORT, type ServedHandle } from "@libredb/provider-sdk/testing";
import {
  amqpCloseError,
  conversionAfter,
  conversionNoRowNumeric,
  endpointText,
  managementStatusError,
  READ_CANCELLED_BEFORE_START,
  queuesSampledFrom,
  streamsSampledFrom,
  vhostUnavailableSentence,
} from "../../src/errors";
import { RABBITMQ_PREFETCH_MAX } from "../../src/limits";
import { MANAGEMENT_ROUTES, routeTarget } from "../../src/management/routes";
import { type AmqpDial, DialAborted } from "../../src/amqp/dial";
import { rabbitmqProviderImpl } from "../../src/provider";
import {
  type AmqpCapture,
  bytesAfterConsumeOk,
  type CaptureSet,
  captureBytes,
  lastMethodFrame,
  loadAmqpCapture,
  loadManagementCapture,
  splitFrames,
  stubAnswers,
} from "../helpers/captures";
import type { ConnectionOverrides } from "../helpers/connection";
import { type FakePeer, type PeerStep, serverFrames, startFakePeer, startReplayPeer } from "../helpers/fake-peer";
import { createManagementStub, manualDeadlines, requestKey } from "../helpers/management-stub";
import { ByteReader } from "../helpers/amqp091-reader";
import { RABBITMQ_SEED_EXCHANGES, RABBITMQ_SEED_TABLE } from "../helpers/seed-facts";
import { AGENT_METADATA, answered, callContext, openContext, refusalOf, rejection, served } from "../helpers/served";

const PINNED: readonly CaptureSet[] = ["4.3.6", "4.2.9"];
// The default vhost also holds amq.rabbitmq.log, which the broker declares there alone; billing has the other seven.
const BUILT_IN_EXCHANGES = [
  "",
  "amq.direct",
  "amq.fanout",
  "amq.headers",
  "amq.match",
  "amq.rabbitmq.log",
  "amq.rabbitmq.trace",
  "amq.topic",
];
const peers: FakePeer[] = [];

afterEach(async () => {
  for (const peer of peers.splice(0)) await peer.stop();
});

function connectionFor(amqpPort: number | null, user = "studio-reader"): ConnectionOverrides {
  return { amqpPort: amqpPort === null ? "" : String(amqpPort), user };
}

/** One read's answer as the replays read it: its rows keyed by column and its warnings. */
type QueryResult = Awaited<ReturnType<typeof answered>>;

/**
 * One session of the served record, called as the replays call it: `connect` opens it, `disconnect` closes it, and each
 * member is the record's call of that name, its answer in the form the call carries and its refusal as the host
 * throws it.
 */
function session(provider: ProviderImpl<ServedHandle>, connection: ConnectionOverrides) {
  let handle: ServedHandle | undefined;
  const opened = (): ServedHandle => {
    if (handle === undefined) throw new Error("the session is not open");
    return handle;
  };
  const tree = (request: Parameters<NonNullable<NonNullable<typeof provider.objects>["tree"]>>[1]) =>
    (provider.objects?.tree?.(opened(), request, callContext()) ?? Promise.reject(new Error("no tree"))) as Promise<
      Record<string, unknown>
    >;
  return {
    async connect(): Promise<void> {
      handle = (await provider.open(openContext({ connection }))).handle;
    },
    async disconnect(): Promise<void> {
      if (handle !== undefined) await provider.close(handle, callContext());
      handle = undefined;
    },
    listContainers: async () =>
      (await tree({ action: "containers" })).containers as { name: string; isSessionDefault?: boolean }[],
    countObjects: async (container: readonly string[]) =>
      (await tree({ action: "count", container })).counts as Record<string, unknown>,
    listObjects: async (container: readonly string[], kind: string) =>
      (await tree({ action: "list", container, kind })).objects as { name: string }[],
    readObjectSource: (path: readonly string[], kind: string) =>
      provider.objects?.source?.(opened(), { path, kind }, callContext()),
    query: async (statement: string) =>
      answered(await provider.console.execute(opened(), { statement, page: { unlimited: true } }, callContext())),
  };
}

/** A session whose management API is the capture `name` of `set`. */
function replayed(
  set: CaptureSet,
  name: string,
  amqpPort: number | null,
  user?: string,
  extra: Record<string, { status: number; body: string; contentType?: string }> = {},
) {
  const stub = createManagementStub({ ...stubAnswers(loadManagementCapture(set, name)), ...extra });
  const provider = session(
    served(rabbitmqProviderImpl({ managementTransport: stub.factory }) as ProviderImpl<unknown>),
    connectionFor(amqpPort, user),
  );
  return { provider, stub };
}

/**
 * The broker's bytes after basic.consume-ok, without the connection.close-ok that answered the client's close: the
 * replay peer sends these at once and answers the client's close itself, so a recorded close-ok would arrive before
 * the close it answers whenever a read ends by going idle short of its limit.
 */
function replayBytes(capture: AmqpCapture): Uint8Array {
  const bytes = bytesAfterConsumeOk(captureBytes(capture));
  const last = splitFrames(bytes).at(-1);
  return last?.classId === 10 && last.methodId === 51 ? bytes.slice(0, last.start) : bytes;
}

/** Runs one recorded read: the replay peer sends the broker's bytes after its own handshake. */
async function replayRead(
  set: CaptureSet,
  name: string,
): Promise<{ result?: QueryResult; error?: Error; request: string }> {
  const capture = loadAmqpCapture(set, name);
  const peer = await startReplayPeer(replayBytes(capture));
  peers.push(peer);
  const { provider } = replayed(set, "session-studio-reader", peer.port);
  await provider.connect();
  try {
    return { result: await provider.query(capture.request), request: capture.request };
  } catch (error) {
    return { error: error as Error, request: capture.request };
  } finally {
    await provider.disconnect();
  }
}

/** The steps from the protocol header to the client's `method`, then the captured close and the end. */
function stepsToClose(until: "connection.open" | "basic.consume", close: Uint8Array): PeerStep[] {
  const opening: PeerStep[] = [
    { expect: "protocol-header" },
    { send: serverFrames.connectionStart() },
    { expect: { classId: 10, methodId: 11 } },
    { send: serverFrames.tune({ frameMax: 131_072, heartbeat: 60 }) },
    { expect: { classId: 10, methodId: 31 } },
    { expect: { classId: 10, methodId: 40 } },
  ];
  const channel: PeerStep[] = [
    { send: serverFrames.openOk() },
    { expect: { classId: 20, methodId: 10 } },
    { send: serverFrames.channelOpenOk() },
    { expect: { classId: 60, methodId: 10 } },
    { send: serverFrames.qosOk() },
    { expect: { classId: 60, methodId: 20 } },
  ];
  return [
    ...opening,
    ...(until === "basic.consume" ? channel : []),
    { send: close },
    { waitMs: 100 },
    { end: "close" },
  ];
}

/** The reply code and text of a captured connection.close or channel.close frame. */
function closeOf(frame: Uint8Array): {
  readonly replyCode: number;
  readonly replyText: string;
  readonly classId: number;
  readonly methodId: number;
  readonly scope: "connection" | "channel";
} {
  const reader = new ByteReader(frame.subarray(7));
  const classOfClose = reader.u16();
  reader.u16();
  const replyCode = reader.u16();
  const replyText = new TextDecoder().decode(reader.shortstr());
  return {
    replyCode,
    replyText,
    classId: reader.u16(),
    methodId: reader.u16(),
    scope: classOfClose === 10 ? "connection" : "channel",
  };
}

const offsets = (result: QueryResult | undefined): string[] => (result?.rows ?? []).map((row) => String(row.offset));
const warnings = (result: QueryResult | undefined): string[] => (result?.warnings ?? []).map((w) => w.message);

describe.each([...PINNED])("RabbitMQ %s, replayed", (set) => {
  test("the tree: both fixture vhosts, / marked as the walk default, and the counts the seed table implies", async () => {
    const { provider } = replayed(set, "session-studio-reader", null);
    await provider.connect();
    const containers = await provider.listContainers();
    expect(containers.map((c) => c.name)).toEqual(["/", "billing"]);
    expect(containers.find((c) => c.name === "/")?.isSessionDefault).toBe(true);
    const counts = await provider.countObjects(["/"]);
    const inRoot = RABBITMQ_SEED_TABLE.filter((q) => q.vhost === "/");
    expect(counts.stream).toEqual({ count: inRoot.filter((q) => q.type === "stream").length });
    expect(counts.queue).toEqual({ count: inRoot.filter((q) => q.type !== "stream").length });
    expect(counts.exchange).toEqual({
      count: BUILT_IN_EXCHANGES.length + RABBITMQ_SEED_EXCHANGES.filter((x) => x.vhost === "/").length,
    });
    await provider.disconnect();
  });

  test("the Streams folder lists every seeded stream of / in the broker's byte order", async () => {
    const { provider } = replayed(set, "session-studio-reader", null);
    await provider.connect();
    const streams = await provider.listObjects(["/"], "stream");
    const expected = RABBITMQ_SEED_TABLE.filter((q) => q.vhost === "/" && q.type === "stream").map((q) => q.name);
    expect(streams.map((s) => s.name)).toEqual(
      [...expected].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    );
    await provider.disconnect();
  });

  test("the default exchange opens through the object source path, with its bindings read from amq.default", async () => {
    const { provider, stub } = replayed(set, "session-studio-reader", null);
    await provider.connect();
    const source = await provider.readObjectSource?.(["/", ""], "exchange");
    expect(source?.parts.length).toBeGreaterThan(0);
    expect(stub.requests.some((request) => request.path.includes("/exchanges/%2F/amq.default/"))).toBe(true);
    await provider.disconnect();
  });

  test("st-orders 0 to 6: JSON, binary, empty, and the large bodies 7 and 8 left to the capture gate", async () => {
    const { result } = await replayRead(set, "read-st-orders-first-7");
    expect(offsets(result)).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
    const rows = result?.rows ?? [];
    expect(rows[0]).toMatchObject({
      payload_encoding: "json",
      payload: { orderId: 0, item: "widget", qty: 1 },
      exchange: "",
      routing_key: "st-orders",
    });
    expect(rows[5]).toMatchObject({ payload_encoding: "base64", payload_bytes: 64 });
    expect(
      String(rows[5].payload).startsWith(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64").slice(0, 4)),
    ).toBe(true);
    expect(rows[6]).toMatchObject({ payload: "", payload_encoding: "text", payload_bytes: 0 });
  });

  test("st-orders 9 to 12: markup and escapes as text, invalid UTF-8 as base64, every property and the stored headers", async () => {
    const { result } = await replayRead(set, "read-st-orders-offset-9-limit-4");
    expect(offsets(result)).toEqual(["9", "10", "11", "12"]);
    const [html, escapes, invalid, all] = result?.rows ?? [];
    expect(html).toMatchObject({ payload_encoding: "text", payload: "<script>alert(1)</script><b>x</b>" });
    expect(escapes).toMatchObject({
      payload_encoding: "text",
      payload: "\u001b[31mred\u001b[0m and \u001b]0;title\u0007",
    });
    expect(invalid).toMatchObject({
      payload_encoding: "base64",
      payload: `${Buffer.from("fffec328a0a1", "hex").toString("base64")} (6 bytes)`,
      payload_bytes: 6,
    });
    expect(all).toMatchObject({ payload_encoding: "json", payload: { allProps: true } });
    const headers = all.headers as Record<string, unknown>;
    expect(Object.keys(headers)).toContain("h_html");
    // A stream stores no header whose value is a table or an array unless its name starts with x-.
    expect(Object.keys(headers)).not.toContain("h_table");
    expect(Object.keys(headers)).not.toContain("h_array");
    expect(Object.keys(headers)).not.toContain("x-stream-offset");
    expect(all.properties).toMatchObject({
      content_type: "application/json",
      message_id: "msg-all-props-1",
      app_id: "libredb-fixture-seed",
    });
  });

  test("a read stopped at its row limit answers boundApplied, and one that stopped idle answers none", async () => {
    const limited = await replayRead(set, "read-st-orders-offset-9-limit-4");
    expect(offsets(limited.result)).toHaveLength(4);
    expect(limited.result?.boundApplied).toBe(true);
    const idle = await replayRead(set, "read-st-routes");
    expect(offsets(idle.result).length).toBeLessThan(50);
    expect(idle.result?.boundApplied).toBeUndefined();
  });

  test("st-routes: the exchange and routing key each message was published through", async () => {
    const { result } = await replayRead(set, "read-st-routes");
    expect((result?.rows ?? []).map((row) => [row.exchange, row.routing_key])).toEqual([
      ["", "st-routes"],
      ["ex-routes-direct", "rk-a"],
      ["ex-routes-topic", "orders.eu.created"],
      ["ex-routes-direct", "rk-x"],
      ["", "st-routes"],
      ["", "st-routes"],
      ["", "st-routes"],
    ]);
  });

  test("st-amqp10: AMQP 1.0 value and sequence bodies are labelled, data sections are plain bytes", async () => {
    const { result } = await replayRead(set, "read-st-amqp10");
    expect((result?.rows ?? []).map((row) => row.payload_encoding)).toEqual([
      "amqp-1.0",
      "amqp-1.0",
      "amqp-1.0",
      "text",
      "text",
      "text",
      "amqp-1.0",
      "amqp-1.0",
      "text",
    ]);
    expect(result?.rows[3]).toMatchObject({ payload: "part1-part2" });
  });

  test("st-spoof: a type property alone never makes a body AMQP 1.0", async () => {
    const { result } = await replayRead(set, "read-st-spoof");
    expect((result?.rows ?? []).map((row) => row.payload_encoding)).toEqual(["amqp-1.0", "text", "text"]);
    expect(result?.rows[1]).toMatchObject({ payload: "plain data" });
  });

  test("st-hostile-headers: prototype names are own keys, and the deep and wide tables are bounded", async () => {
    const { result } = await replayRead(set, "read-st-hostile-headers");
    const [names, deep, wide, markup] = result?.rows ?? [];
    const headers = names.headers as Record<string, unknown>;
    for (const key of ["__proto__", "constructor", ""]) expect(Object.hasOwn(headers, key)).toBe(true);
    expect(Object.getPrototypeOf(headers)).toBe(Object.prototype);
    expect(JSON.stringify(deep.headers)).toContain("nested deeper than");
    expect(JSON.stringify(wide.headers).length).toBeLessThan(70_000);
    expect(markup).toMatchObject({ payload_encoding: "text", payload: "<img src=x onerror=alert(1)>" });
  });

  test("st-buffer-shape: a JSON payload shaped like a Node Buffer reaches the grid as JSON, which shows it as bytes", async () => {
    const { result } = await replayRead(set, "read-st-buffer-shape");
    const [row] = result?.rows ?? [];
    expect(row).toMatchObject({ payload_encoding: "json", payload: { type: "Buffer", data: [1, 2, 3], note: "json" } });
  });

  test("st-events last: the broker's last chunk, ascending, ending at offset 999", async () => {
    const { result } = await replayRead(set, "read-st-events-last");
    const read = offsets(result).map(Number);
    expect(read.length).toBeGreaterThan(0);
    expect(read.at(-1)).toBe(999);
    expect(read).toEqual([...read].sort((a, b) => a - b));
  });

  test("st-g2-poison-mid from first: offsets 0 and 1, then the conversion warning naming offset 1", async () => {
    const { result } = await replayRead(set, "read-st-g2-poison-mid-first");
    expect(offsets(result)).toEqual(["0", "1"]);
    expect(warnings(result)).toContain(conversionAfter(BigInt(1), RABBITMQ_PREFETCH_MAX, "/", "st-g2-poison-mid"));
  });

  test("a read that starts at a poison message returns no result presented as complete", async () => {
    for (const [name, stream, start] of [
      ["read-st-g2-poison-mid-offset-2-limit-1", "st-g2-poison-mid", 2],
      ["read-h1-props-offset-1-limit-1", "h1-props", 1],
      ["read-h3-solo-offset-2-limit-1", "h3-solo", 2],
    ] as const) {
      const { error } = await replayRead(set, name);
      expect(refusalOf(error).kind).toBe("query");
      expect(error?.message).toBe(conversionNoRowNumeric(BigInt(start), 1, "/", stream));
    }
  });

  test("g9-poison and h3-wide: the rows before the poison, then a warning naming the last offset delivered", async () => {
    for (const [name, stream] of [
      ["read-g9-poison-first", "g9-poison"],
      ["read-h3-wide-first", "h3-wide"],
    ] as const) {
      const { result } = await replayRead(set, name);
      const read = offsets(result);
      expect(read).toEqual(read.map((_offset, index) => String(index)));
      const last = BigInt(read.length - 1);
      expect(warnings(result)).toContain(conversionAfter(last, RABBITMQ_PREFETCH_MAX, "/", stream));
    }
  });

  test("401 not_authorized at /api/whoami is the authentication sentence, with no broker text and no password", async () => {
    const { provider } = replayed(set, "error-401-not-authorized", null);
    const error = await provider.connect().catch((e: Error) => e);
    const capture = loadManagementCapture(set, "error-401-not-authorized");
    const whoami = capture.exchanges.find((e) => e.path === "/api/whoami");
    expect(refusalOf(error).kind).toBe("authentication");
    expect((error as Error).message).toBe(
      managementStatusError(401, whoami?.body ?? "", {
        endpoint: endpointText("127.0.0.1", 15672),
        route: MANAGEMENT_ROUTES.whoami.label,
        scope: "whoami",
        site: "connect",
      }).message,
    );
    expect((error as Error).message).not.toContain("not_authorized");
  });

  test("401 Not management user and the localhost-only 401 each have their own sentence", async () => {
    for (const name of ["error-401-not-management-user", "error-401-localhost-only"]) {
      const { provider } = replayed(set, name, null);
      const error = await provider.connect().catch((e: Error) => e);
      const whoami = loadManagementCapture(set, name).exchanges.find((e) => e.path === "/api/whoami");
      expect((error as Error).message).toBe(
        managementStatusError(401, whoami?.body ?? "", {
          endpoint: endpointText("127.0.0.1", 15672),
          route: MANAGEMENT_ROUTES.whoami.label,
          scope: "whoami",
          site: "connect",
        }).message,
      );
    }
  });

  test("a vhost that does not exist counts as unavailable, never 0", async () => {
    const { provider } = replayed(set, "error-404", null);
    await provider.connect();
    const counts = await provider.countObjects(["evidence-missing"]);
    for (const kind of ["stream", "queue", "exchange"]) {
      expect(counts[kind]).toEqual({ unavailable: vhostUnavailableSentence("evidence-missing") });
    }
    await provider.disconnect();
  });

  test("a queue the source asks for that is gone is the missing-object sentence, with no broker text", async () => {
    const { provider } = replayed(set, "error-404", null);
    await provider.connect();
    const error = await (provider.readObjectSource?.(["/", "q-missing"], "queue") ?? Promise.resolve()).catch(
      (e: Error) => e,
    );
    await provider.disconnect();
    const detail = loadManagementCapture(set, "error-404").exchanges.find(
      (e) => e.path === "/api/queues/%2F/q-missing",
    );
    expect(detail?.status).toBe(404);
    expect(refusalOf(error).kind).toBe("query");
    expect((error as Error).message).toBe(
      managementStatusError(404, detail?.body ?? "", {
        endpoint: endpointText("127.0.0.1", 15672),
        route: MANAGEMENT_ROUTES.queue.label,
        scope: "object",
        site: "browse",
        vhost: "/",
        name: "q-missing",
      }).message,
    );
    expect((error as Error).message).not.toContain("Object Not Found");
  });

  test("a read of a stream that is gone ends at the type check with the missing-object sentence", async () => {
    // A closed port: the type check answers first, so the read never dials it.
    const { provider } = replayed(set, "error-404", REFUSED_LOOPBACK_PORT);
    await provider.connect();
    const error = await provider
      .query('{"vhost": "/", "stream": "st-missing", "from": "first", "limit": 1}')
      .catch((e: Error) => e);
    await provider.disconnect();
    const detail = loadManagementCapture(set, "error-404").exchanges.find(
      (e) => e.path === "/api/queues/%2F/st-missing",
    );
    expect(detail?.status).toBe(404);
    expect(refusalOf(error).kind).toBe("query");
    expect((error as Error).message).toBe(
      managementStatusError(404, detail?.body ?? "", {
        endpoint: endpointText("127.0.0.1", 15672),
        route: MANAGEMENT_ROUTES["stream-type"].label,
        scope: "object",
        site: "read",
        vhost: "/",
        name: "st-missing",
      }).message,
    );
    expect((error as Error).message).not.toContain("Object Not Found");
  });

  test("both 530 forms and the consume 403 each end the read with the close's own sentence", async () => {
    const typeCheck = {
      status: 200,
      body: '{"type":"stream","online":["n"],"members":["n"]}',
      contentType: "application/json",
    };
    for (const [name, until, vhost, stream] of [
      ["error-530-access-refused", "connection.open", "evidence-refused", "s"],
      ["error-530-vhost-not-found", "connection.open", "evidence-missing", "s"],
      ["error-403-consume", "basic.consume", "/", "st-restricted"],
    ] as const) {
      const capture = loadAmqpCapture(set, name);
      const close = lastMethodFrame(captureBytes(capture));
      const peer = await startFakePeer(stepsToClose(until, close));
      peers.push(peer);
      // Built: the 530 captures were taken with the type check answered as a stream, so it is answered so here too.
      const typeCheckUrl = `http://127.0.0.1:15672/api/queues/${encodeURIComponent(vhost)}/${encodeURIComponent(stream)}?columns=type,online,members&disable_stats=true`;
      const built =
        name === "error-403-consume" ? {} : { [requestKey({ method: "GET", url: typeCheckUrl })]: typeCheck };
      const { provider } = replayed(
        set,
        name === "error-403-consume" ? "error-403-consume" : "session-studio-reader",
        peer.port,
        undefined,
        built,
      );
      await provider.connect();
      const error = await provider
        .query(`{"vhost": ${JSON.stringify(vhost)}, "stream": ${JSON.stringify(stream)}, "from": "first", "limit": 1}`)
        .catch((e: Error) => e);
      await provider.disconnect();
      expect((error as Error).message).toBe(
        amqpCloseError(closeOf(close), {
          endpoint: endpointText("127.0.0.1", peer.port),
          vhost,
          stream,
          online: ["n"],
          members: ["n"],
        }).message,
      );
      expect((error as Error).message).not.toContain("studio-reader");
    }
  });
});

describe("RabbitMQ 4.3.6, a vhost above 500 queues and 500 streams", () => {
  test("the Streams folder is full and holds the 500 streams that sort last; the Queues total is a sample", async () => {
    const { provider } = replayed("4.3.6", "listing-500-plus", null);
    await provider.connect();
    const counts = await provider.countObjects(["evidence-listing"]);
    expect(counts.stream).toEqual({ count: 500, sampledFrom: streamsSampledFrom(1031, 500) });
    expect(counts.queue).toEqual({ count: 500, sampledFrom: queuesSampledFrom(1031, null) });
    const streams = await provider.listObjects(["evidence-listing"], "stream");
    expect(streams.map((s) => s.name)).toEqual(
      Array.from({ length: 500 }, (_, n) => `c-s-${String(n + 10).padStart(3, "0")}`),
    );
    await provider.disconnect();
  });
});

describe("RabbitMQ 4.3.6, the stream read with no running replica", () => {
  test("the 406 no-replica close names the stream's members", async () => {
    const capture = loadAmqpCapture("4.3.6", "error-406-no-replica");
    const close = lastMethodFrame(captureBytes(capture));
    const peer = await startFakePeer(stepsToClose("basic.consume", close));
    peers.push(peer);
    const { provider } = replayed("4.3.6", "no-replica", peer.port);
    await provider.connect();
    const error = await provider
      .query('{"vhost": "evidence-cluster", "stream": "st-solo", "from": "first", "limit": 1}')
      .catch((e: Error) => e);
    await provider.disconnect();
    const detail = loadManagementCapture("4.3.6", "no-replica").exchanges.find(
      (e) => e.path === "/api/queues/evidence-cluster/st-solo" && e.query.startsWith("columns=type,online,members"),
    );
    expect(detail).toBeDefined();
    const answer = JSON.parse(detail?.body ?? "") as { online: string[]; members: string[] };
    expect((error as Error).message).toBe(
      amqpCloseError(closeOf(close), {
        endpoint: endpointText("127.0.0.1", peer.port),
        vhost: "evidence-cluster",
        stream: "st-solo",
        online: answer.online,
        members: answer.members,
      }).message,
    );
  });
});

describe("the conversion-fix build, replayed", () => {
  test("the poison messages arrive with the values the broker could not convert removed", async () => {
    const { result } = await replayRead("nightly", "read-st-g2-poison-mid-first");
    expect(offsets(result)).toEqual(["0", "1", "2", "3"]);
    expect(Object.keys((result?.rows[2]?.headers ?? {}) as object)).not.toContain("p_uuid");
    expect(warnings(result).some((w) => w.includes("541"))).toBe(false);
  });

  test("a nested map whose key was a uuid arrives as an empty table, shown and not hidden", async () => {
    const { result } = await replayRead("nightly", "read-st-uuid-key");
    const headers = (result?.rows[0]?.headers ?? {}) as Record<string, unknown>;
    expect(headers["x-map"]).toEqual({});
  });
});

describe("the record's own surfaces", () => {
  /** A management stub that answers the open's two GETs and the type check of the stream "orders" in "/". */
  function openingStub() {
    const stub = createManagementStub();
    const key = (target: ReturnType<typeof routeTarget>) => {
      const query = [...(target.params ?? new URLSearchParams())]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => `${name}=${value}`)
        .join("&");
      return query === "" ? `GET ${target.pathname}` : `GET ${target.pathname}?${query}`;
    };
    stub.answer(key(routeTarget("whoami", {}, "")), {
      status: 200,
      body: '{"name":"studio-reader","tags":["management"]}',
    });
    stub.answer(key(routeTarget("overview-version", {}, "")), {
      status: 200,
      body: '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}',
    });
    stub.answer(key(routeTarget("stream-type", { vhost: "/", name: "orders" }, "")), {
      status: 200,
      body: '{"type":"stream","online":["rabbit@a"],"members":["rabbit@a"]}',
    });
    return stub;
  }

  /** A dial that holds its read until the read's signal aborts, and says when it was called. */
  function holdingDial() {
    let reached: () => void = () => {};
    const dialled = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const dial: AmqpDial = (_endpoint, signal) => {
      reached();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DialAborted("connecting")), { once: true });
      });
    };
    return { dial, dialled };
  }

  test("an open handed a statement timeout waits it for each management request, under the 15 s management cap, and the session keeps it as its management wait", async () => {
    const statementTimeoutMs = 1_000 + Math.floor(Math.random() * 10_000);
    const handed = manualDeadlines();
    const record = served(
      rabbitmqProviderImpl({
        managementTransport: openingStub().factory,
        deadlineSignal: handed.factory,
      }) as ProviderImpl<unknown>,
    );
    const { handle } = await record.open({ ...openContext(), statementTimeoutMs });
    // The open's two GETs, whoami and the version, each wait the statement timeout.
    expect(handed.asked).toEqual([statementTimeoutMs, statementTimeoutMs]);
    await record.close(handle, callContext());

    // Handed none, each waits the management cap, 15 s.
    const capped = manualDeadlines();
    const plain = served(
      rabbitmqProviderImpl({
        managementTransport: openingStub().factory,
        deadlineSignal: capped.factory,
      }) as ProviderImpl<unknown>,
    );
    const opened = await plain.open(openContext());
    expect(capped.asked).toEqual([15_000, 15_000]);
    await plain.close(opened.handle, callContext());
  });

  test("open on an empty AMQP port answers its caution, and with a port none", async () => {
    const record = served(
      rabbitmqProviderImpl({ managementTransport: openingStub().factory }) as ProviderImpl<unknown>,
    );
    const empty = await record.open(openContext({ connection: { amqpPort: "" } }));
    expect(empty.cautions).toEqual([{ id: "amqp-port-empty" }]);
    await record.close(empty.handle, callContext());
    const withPort = await record.open(openContext({ connection: { amqpPort: "5672" } }));
    expect(withPort.cautions).toBeUndefined();
    await record.close(withPort.handle, callContext());
  });

  test("console.cancel stops a running read by its run id and answers false for an unknown one", async () => {
    const holding = holdingDial();
    const record = served(
      rabbitmqProviderImpl({ managementTransport: openingStub().factory, dial: holding.dial }) as ProviderImpl<unknown>,
    );
    const { handle } = await record.open(openContext());
    const pending = record.console.execute(
      handle,
      { statement: '{"vhost": "/", "stream": "orders"}', page: { unlimited: true }, runId: "q-record" },
      callContext(),
    );
    // Waits on the dial itself, the read's own signal that it is running, never on a timer.
    await holding.dialled;
    expect(await record.console.cancel?.(handle, { runId: "unknown" }, callContext())).toEqual({ cancelled: false });
    expect(await record.console.cancel?.(handle, { runId: "q-record" }, callContext())).toEqual({ cancelled: true });
    expect(refusalOf(await rejection(pending))).toEqual({ kind: "cancelled", message: READ_CANCELLED_BEFORE_START });
    await record.close(handle, callContext());
  });

  test("a plain execute and an object source on an agent-mode session are refused before anything is sent", async () => {
    const stub = openingStub();
    const holding = holdingDial();
    const record = served(
      rabbitmqProviderImpl({ managementTransport: stub.factory, dial: holding.dial }) as ProviderImpl<unknown>,
    );
    const { handle } = await record.open(openContext({ policy: AGENT_METADATA }));
    const sentAtOpen = stub.requests.length;
    const plain = await rejection(
      record.console.execute(
        handle,
        { statement: '{"vhost": "/", "stream": "orders"}', page: { unlimited: true } },
        callContext(),
      ),
    );
    expect(refusalOf(plain)).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(refusalOf(plain).message).toStartWith("A RabbitMQ session opened for agent mode answers only");
    const source = await rejection(
      record.objects?.source?.(handle, { path: ["/", "orders"], kind: "queue" }, callContext()),
    );
    expect(refusalOf(source).kind).toBe("query");
    expect(refusalOf(source).message).toBe(refusalOf(plain).message);
    expect(stub.requests).toHaveLength(sentAtOpen);
    await record.close(handle, callContext());
  });
});
