/**
 * The agent read path of the record: a read-only execute on a session of the agent read-only profile, the request read
 * with the editor's own parser and refused before anything is sent when it is not one read request or asks for more
 * rows than the budget, the type check before any frame, the AMQP read to a fake broker, and the answer projected to
 * offsets and body sizes, with every stop but the limit and the stream's own end refused rather than cut. Also what an
 * agent-mode session refuses on the editor's surfaces, and what each call takes from its context: the time it has
 * left, which times every GET and read, and Studio's version, which the AMQP client properties name. Which session
 * may be sent a read-only execute, and the budget's own ranges, are the SDK's checks before the package is called,
 * held by its own tests.
 *
 * Through the served record, as Studio's host calls it, with each legacy call named as it was: `queryReadOnly` is a
 * read-only execute whose budget is the call's rows and bytes and whose time is the call's deadline. Seams only, no
 * module mocks: the management stub answers the open and the type check, the dial is the real one to
 * a fake AMQP peer on 127.0.0.1 or one that never connects, and the deadline factory hands each D to the test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { OpenPolicy, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import {
  RABBITMQ_AGENT_STOP_SENTENCES,
  RABBITMQ_METADATA_ONLY,
  rabbitmqAgentUnreadable,
  rowBudgetSentence,
} from "../../src/agent-metadata-read";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { RABBITMQ_AGENT_SENTENCES } from "../../src/agent-statement";
import { type AmqpDial, type AmqpSocket, DialAborted, dialAmqp } from "../../src/amqp/dial";
import { IDLE_WARNING, NEXT_EMPTY_WARNING, notAStream, unknownRequestKey } from "../../src/errors";
import { type RabbitMQClock, SYSTEM_CLOCK } from "../../src/limits";
import { rabbitmqProviderImpl } from "../../src/provider";
import { routeTarget } from "../../src/management/routes";
import { RABBITMQ_STREAM_COLUMNS } from "../../src/results";

import {
  type FakePeer,
  handshakeSteps,
  message,
  type PeerStep,
  serverFrames,
  startFakePeer,
} from "../helpers/fake-peer";
import { ByteReader } from "../helpers/amqp091-reader";
import { createManagementStub, hangUntilAbort, type ManagementStub, manualDeadlines } from "../helpers/management-stub";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  answered,
  callContext,
  EDITOR,
  openContext,
  refusalOf,
  served,
} from "../helpers/served";

/** The legacy budget's three members: the execute's rows and bytes, and the call's time. */
interface Budget {
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
  readonly statementTimeoutMs: number;
}

const AGENT = AGENT_STATEMENTS;

/** The refusal of an editor surface on an agent-mode session, the legacy provider's sentence. */
const SURFACE_REFUSED =
  "A RabbitMQ session opened for agent mode answers only the agent's metadata reads, through Studio's read-only execute: a message's body, headers, properties and routing key, and an object's arguments, bindings and policies, are withheld.";
const OPERATIONS = AGENT_METADATA;
const BUDGET: Budget = { maxResultRows: 200, maxResultBytes: 262_144, statementTimeoutMs: 10_000 };

/** The contract kind of a refusal, as the host reads it. */
const errorKind = (error: unknown): unknown => refusalOf(error).kind;

/** One read's answer as these tests read it. */
type QueryResult = Awaited<ReturnType<typeof answered>>;

/** The refusal of a byte budget, in Studio's words for every engine. */
const byteBudgetSentence = (bytes: number, allowed: number) =>
  `Read-only execution exceeded the byte budget: ${bytes} bytes > ${allowed} allowed`;

const utf8 = (text: string) => new TextEncoder().encode(text);

/** Every stored value of a fake message: none may reach an agent answer. */
const MARKERS = {
  body: "marker-body-value",
  header: "marker-header-value",
  headerName: "x-marker-header-name",
  routingKey: "marker-routing-key",
  exchange: "marker-exchange",
  messageId: "marker-message-id",
  correlationId: "marker-correlation-id",
  appId: "marker-app-id",
  userId: "marker-user-id",
  type: "marker-type",
  contentType: "application/x-marker",
  replyTo: "marker-reply-to",
} as const;

const STREAM_ANSWER = JSON.stringify({ type: "stream", online: ["rabbit@a"], members: ["rabbit@a"] });

function stubKey(target: ReturnType<typeof routeTarget>): string {
  const query = [...(target.params ?? new URLSearchParams())]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return query === "" ? `GET ${target.pathname}` : `GET ${target.pathname}?${query}`;
}

/** whoami and the version overview, which connect() reads, then the type check of `/` `orders` as `type`. */
function connectedStub(type = "stream"): ManagementStub {
  const stub = createManagementStub();
  stub.answer(stubKey(routeTarget("whoami", {}, "")), {
    status: 200,
    body: '{"name":"studio-reader","tags":["management"]}',
  });
  stub.answer(stubKey(routeTarget("overview-version", {}, "")), {
    status: 200,
    body: '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}',
  });
  stub.answer(stubKey(routeTarget("stream-type", { vhost: "/", name: "orders" }, "")), {
    status: 200,
    body: type === "stream" ? STREAM_ANSWER : JSON.stringify({ type, online: [], members: [] }),
  });
  return stub;
}

/** One stream delivery carrying every marker: a body, a header, every property and a routing key. */
function markedDelivery(tag: number, offset: bigint, body = utf8(MARKERS.body)): Uint8Array {
  return message({
    deliveryTag: BigInt(tag),
    offset,
    body,
    exchange: MARKERS.exchange,
    routingKey: MARKERS.routingKey,
    properties: {
      headers: [
        { name: utf8("x-stream-offset"), value: { tag: "l", value: offset } },
        { name: utf8(MARKERS.headerName), value: { tag: "S", bytes: utf8(MARKERS.header) } },
      ],
      contentType: utf8(MARKERS.contentType),
      messageId: utf8(MARKERS.messageId),
      correlationId: utf8(MARKERS.correlationId),
      appId: utf8(MARKERS.appId),
      userId: utf8(MARKERS.userId),
      type: utf8(MARKERS.type),
      replyTo: utf8(MARKERS.replyTo),
      timestamp: BigInt(1_700_000_000),
    },
  });
}

/**
 * One opened session of the served record, called as the legacy provider was: each member is the record's call of
 * that name, its answer in the form the call carries and its refusal as the host throws it.
 */
/** What each call of a face is handed besides its own members: the instant its deadline counts from, and Studio's version. */
interface FaceContext {
  readonly now: () => number;
  readonly studioVersion?: string;
}

function face(record: ProviderImpl<ServedHandle>, handle: ServedHandle, context: FaceContext) {
  let closed = false;
  const callContextOf = (deadlineMs?: number) => ({
    ...callContext(deadlineMs, undefined, context.now()),
    ...(context.studioVersion === undefined ? {} : { studioVersion: context.studioVersion }),
  });
  return {
    queryReadOnly: async (statement: string, budget: Budget, mode?: "execute" | "estimate-plan") =>
      answered(
        await record.console.execute(
          handle,
          {
            statement,
            page: { unlimited: true },
            readOnly: {
              budget: { maxRows: budget.maxResultRows, maxBytes: budget.maxResultBytes },
              ...(mode === undefined ? {} : { mode }),
            },
          },
          callContextOf(budget.statementTimeoutMs),
        ),
      ),
    query: async (statement: string) =>
      answered(await record.console.execute(handle, { statement, page: { unlimited: true } }, callContextOf())),
    /** The tree's virtual hosts, one management GET, under a call of `deadlineMs`. */
    containers: (deadlineMs: number) =>
      record.objects?.tree?.(handle, { action: "containers" }, callContextOf(deadlineMs)) ??
      Promise.reject(new Error("no tree")),
    readObjectSource: (path: readonly string[], kind: string) =>
      record.objects?.source?.(handle, { path, kind }, callContext()) ?? Promise.reject(new Error("no source")),
    describeObject: async (path: readonly string[], kind: string) => {
      const tree = record.objects?.tree;
      if (tree === undefined) throw new Error("the tree is not served");
      const answer = (await tree(handle, { action: "describe", path, kind }, callContext())) as { detail: unknown };
      return answer.detail as { columns: readonly { readonly name: string; readonly type: string }[] };
    },
    /** Closes the session once; a second close is a no-op, as the legacy disconnect() was. */
    disconnect: async () => {
      if (closed) return;
      closed = true;
      await record.close(handle, callContext());
    },
  };
}

type Face = ReturnType<typeof face>;

const peers: FakePeer[] = [];
const providers: Face[] = [];
afterEach(async () => {
  await Promise.all(providers.splice(0).map((provider) => provider.disconnect()));
  await Promise.all(peers.splice(0).map((peer) => peer.stop()));
});

async function peer(steps: readonly PeerStep[]): Promise<FakePeer> {
  const started = await startFakePeer(steps);
  peers.push(started);
  return started;
}

/**
 * A clock seam fixed at one instant a minute ahead of the process clock, so a call's deadline counted from it is
 * exactly the time the package reads as left, and a deadline already past on it is still ahead on the process clock,
 * which the host's own start check reads.
 */
function fixedClock(): RabbitMQClock {
  const at = Date.now() + 60_000;
  return { now: () => at, setTimer: SYSTEM_CLOCK.setTimer };
}

interface Handle {
  readonly provider: Face;
  readonly stub: ManagementStub;
  readonly dials: () => number;
  readonly deadlines: ReturnType<typeof manualDeadlines>;
  readonly sockets: readonly AmqpSocket[];
}

/** A connected provider under `execution`, its AMQP port the peer's (or a dial that never connects). */
async function handle(
  execution: OpenPolicy,
  options: {
    readonly target?: FakePeer;
    readonly type?: string;
    readonly clock?: RabbitMQClock;
    readonly studioVersion?: string;
  } = {},
): Promise<Handle> {
  const stub = connectedStub(options.type);
  const deadlines = manualDeadlines();
  const sockets: AmqpSocket[] = [];
  let dials = 0;
  const dial: AmqpDial = async (endpoint, signal) => {
    dials += 1;
    if (options.target === undefined) {
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new DialAborted("connecting")), { once: true }),
      );
    }
    const socket = await dialAmqp(endpoint, signal);
    sockets.push(socket);
    return socket;
  };
  const record = served(
    rabbitmqProviderImpl({
      managementTransport: stub.factory,
      dial,
      deadlineSignal: deadlines.factory,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    }) as ProviderImpl<unknown>,
  );
  const opened = await record.open(
    openContext({
      connection: options.target === undefined ? {} : { amqpPort: String(options.target.port) },
      policy: execution,
    }),
  );
  const clock = options.clock;
  const provider = face(record, opened.handle, {
    now: clock === undefined ? () => Date.now() : () => clock.now(),
    ...(options.studioVersion === undefined ? {} : { studioVersion: options.studioVersion }),
  });
  providers.push(provider);
  return { provider, stub, dials: () => dials, deadlines, sockets };
}

async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the read answered");
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 500; tries++) {
    if (condition()) return;
    // oxlint-disable-next-line no-await-in-loop -- one poll at a time is the point.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const READ = (from: unknown = "first", limit = 3) => JSON.stringify({ vhost: "/", stream: "orders", from, limit });
const ACK = { classId: 60, methodId: 80 } as const;
const CONNECTION_CLOSE = { classId: 10, methodId: 50 } as const;
const START_OK = { classId: 10, methodId: 11 } as const;

/** The `version` client property of a start-ok payload, or null where it names none. */
function clientVersion(payload: Uint8Array): string | null {
  const reader = new ByteReader(payload).skip(4);
  const table = reader.longstr();
  const properties = new ByteReader(table);
  let read = 0;
  while (read < table.length) {
    const name = new TextDecoder().decode(properties.shortstr());
    const tag = properties.u8();
    if (tag === 0x46) {
      const nested = properties.longstr();
      read += 1 + Buffer.byteLength(name) + 1 + 4 + nested.length;
      continue;
    }
    if (tag !== 0x53) throw new Error(`an unexpected client property tag ${tag}`);
    const value = new TextDecoder().decode(properties.longstr());
    if (name === "version") return value;
    read += 1 + Buffer.byteLength(name) + 1 + 4 + Buffer.byteLength(value);
  }
  return null;
}
const frames = (target: FakePeer, method: { readonly classId: number; readonly methodId: number }) =>
  target.received.filter((frame) => frame.classId === method.classId && frame.methodId === method.methodId);

/** The client frames as `class.method` names, the protocol header and content frames by their type. */
const sent = (target: FakePeer) =>
  target.received.map((frame) => (frame.type === 1 ? `${frame.classId}.${frame.methodId}` : `type ${frame.type}`));

function holdsNoMarker(result: unknown): void {
  const text = JSON.stringify(result, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
  for (const marker of Object.values(MARKERS)) expect(text).not.toContain(marker);
}

describe("who may call queryReadOnly", () => {
  test("an estimate is refused before anything is sent", async () => {
    const h = await handle(AGENT);
    const estimate = await refusal(h.provider.queryReadOnly(READ(), BUDGET, "estimate-plan"));
    expect(errorKind(estimate)).toBe("refused-before-send");
    expect(refusalOf(estimate).outcome).toBe("not-sent");
    expect(estimate.message).toBe("RabbitMQ composes no estimating plan for the agent");
    expect(h.dials()).toBe(0);
  });

  test("the read's time budget is the call's deadline, at most 30 seconds", async () => {
    const short = await handle(AGENT, { clock: fixedClock() });
    // A 4 s budget the host spent 300 ms of before the call: D is the call's exact time left, so the read never runs
    // past the call's deadline, and the refusal names it rounded up to whole seconds, the budget the call was given.
    const pending = refusal(short.provider.queryReadOnly(READ(), { ...BUDGET, statementTimeoutMs: 3_700 }));
    await until(() => short.deadlines.asked.length > 0, "the read's deadline");
    expect(short.deadlines.asked.at(-1)).toBe(3_700);
    short.deadlines.fire();
    const error = await pending;
    expect(errorKind(error)).toBe("time-budget-refusal");
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 4000ms");
    const long = await handle(AGENT, { clock: fixedClock() });
    const capped = refusal(long.provider.queryReadOnly(READ(), { ...BUDGET, statementTimeoutMs: 120_000 }));
    await until(() => long.deadlines.asked.length > 0, "the read's deadline");
    expect(long.deadlines.asked.at(-1)).toBe(30_000);
    long.deadlines.fire();
    const cappedError = await capped;
    expect(errorKind(cappedError)).toBe("time-budget-refusal");
    expect(cappedError.message).toBe("Read-only execution exceeded the time budget: no answer within 30000ms");
  });

  test("a call whose deadline has passed answers the time budget's refusal, never a TypeError", async () => {
    // The package's clock reads the call's deadline 5 ms past: D is 0, never below it, which a deadline signal of the
    // process (`AbortSignal.timeout`) refuses with a TypeError.
    const h = await handle(AGENT, { clock: fixedClock() });
    const pending = refusal(h.provider.queryReadOnly(READ(), { ...BUDGET, statementTimeoutMs: -5 }));
    await until(() => h.deadlines.asked.length > 2, "the read's deadline");
    expect(h.deadlines.asked.slice(2)).toEqual([0]);
    h.deadlines.fire();
    const error = await pending;
    expect(errorKind(error)).toBe("time-budget-refusal");
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 0ms");
  });
});

describe("the call context", () => {
  test("a GET's deadline is the call's exact time left, never past it and never below zero", async () => {
    const h = await handle(EDITOR, { clock: fixedClock() });
    h.stub.answer(stubKey(routeTarget("vhosts", {}, "")), hangUntilAbort());
    // The open's two GETs asked their own deadlines first.
    const opened = h.deadlines.asked.length;
    const named: string[] = [];
    for (const left of [9_600, 300, -5]) {
      const pending = refusal(h.provider.containers(left) as Promise<unknown>);
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, each deadline read before the next.
      await until(() => h.deadlines.asked.length > opened + named.length, "the GET's deadline");
      h.deadlines.fire();
      // oxlint-disable-next-line no-await-in-loop -- one call at a time.
      named.push((await pending).message);
    }
    expect(h.deadlines.asked.slice(opened)).toEqual([9_600, 300, 0]);
    // A timeout names the call's time rounded up to whole seconds: never a fraction, never 0 while time was left.
    expect(named.map((message) => /within (\d+) s\./.exec(message)?.[1])).toEqual(["10", "1", "0"]);
  });

  test("the AMQP client properties carry Studio's version, and a context without one names none", async () => {
    const versions: (string | null)[] = [];
    for (const [execution, studioVersion] of [
      [EDITOR, "9.8.7"],
      [AGENT, "9.8.7"],
      [AGENT, undefined],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one broker at a time.
      const target = await peer([...handshakeSteps(), { waitMs: 5_000 }]);
      // oxlint-disable-next-line no-await-in-loop -- one session at a time.
      const h = await handle(execution, { target, ...(studioVersion === undefined ? {} : { studioVersion }) });
      // The editor's read answers the rows read by its deadline and the agent's is refused: either way it ends.
      const pending = (execution === EDITOR ? h.provider.query(READ()) : h.provider.queryReadOnly(READ(), BUDGET)).then(
        () => undefined,
        () => undefined,
      );
      // oxlint-disable-next-line no-await-in-loop -- the start-ok arrives before the deadline is fired.
      await until(() => frames(target, START_OK).length === 1, "start-ok");
      h.deadlines.fire();
      // oxlint-disable-next-line no-await-in-loop -- the read ends before the next one starts.
      await pending;
      versions.push(clientVersion((frames(target, START_OK)[0] as { payload: Uint8Array }).payload));
    }
    expect(versions).toEqual(["9.8.7", "9.8.7", null]);
  });
});

describe("refused before anything is sent", () => {
  test.each([
    ["", RABBITMQ_AGENT_SENTENCES.empty],
    [
      JSON.stringify({ vhost: "/", stream: "orders", filter: { routing_key: "a" } }),
      RABBITMQ_AGENT_SENTENCES.request(unknownRequestKey("filter")),
    ],
    [
      JSON.stringify({ vhost: "/", stream: "orders", headers: { "x-a": "b" } }),
      RABBITMQ_AGENT_SENTENCES.request(unknownRequestKey("headers")),
    ],
  ])("%p", async (statement, sentence) => {
    const h = await handle(AGENT);
    const before = h.stub.requests.length;
    const error = await refusal(h.provider.queryReadOnly(statement, BUDGET));
    expect(errorKind(error)).toBe("refused-before-send");
    expect(error.message).toBe(sentence);
    expect(h.stub.requests).toHaveLength(before);
    expect(h.dials()).toBe(0);
  });

  test.each([
    [READ("first", 201), 201, 200],
    [JSON.stringify({ vhost: "/", stream: "orders" }), 50, 10],
  ])("a request whose limit %p passes the row budget is refused, never cut", async (statement, rows, allowed) => {
    const h = await handle(AGENT);
    const before = h.stub.requests.length;
    const error = await refusal(h.provider.queryReadOnly(statement, { ...BUDGET, maxResultRows: allowed }));
    expect(errorKind(error)).toBe("refused-before-send");
    expect(error.message).toBe(rowBudgetSentence(rows, allowed));
    expect(errorKind(error)).toBe("refused-before-send");
    expect(h.stub.requests).toHaveLength(before);
    expect(h.dials()).toBe(0);
  });
});

describe("the type check before any frame", () => {
  test.each(["classic", "quorum"])("a %s queue is refused after the one type check GET, with no dial", async (type) => {
    const h = await handle(AGENT, { type });
    const before = h.stub.requests.length;
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(notAStream("orders", type).message);
    expect(h.stub.requests.slice(before).map((request) => request.path)).toEqual(["/api/queues/%2F/orders"]);
    expect(h.dials()).toBe(0);
  });

  const OBJECT_NOT_FOUND = { status: 404, body: '{"error":"Object Not Found","reason":"Not Found"}' };
  const VHOST_NOT_FOUND = { status: 404, body: '{"error":"not_found","reason":"Not Found"}' };
  const typeCheckKey = stubKey(routeTarget("stream-type", { vhost: "/", name: "orders" }, ""));
  const exchangeKey = stubKey(routeTarget("exchange", { vhost: "/", name: "orders" }, ""));
  const EXCHANGE_ANSWER = JSON.stringify({
    name: "orders",
    vhost: "/",
    type: "direct",
    durable: true,
    auto_delete: false,
    internal: false,
    arguments: {},
  });

  test.each([
    ["a virtual host the user may not use", VHOST_NOT_FOUND],
    [
      "a refused login on the virtual host",
      { status: 401, body: '{"error":"not_authorised","reason":"Not authorised"}' },
    ],
  ])("%s is refused in the one sentence, with no exchange GET and no dial", async (_name, answer) => {
    const h = await handle(AGENT);
    h.stub.answer(typeCheckKey, answer);
    const before = h.stub.requests.length;
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(rabbitmqAgentUnreadable("/", "orders"));
    expect(h.stub.requests.slice(before).map((request) => request.path)).toEqual(["/api/queues/%2F/orders"]);
    expect(h.dials()).toBe(0);
  });

  test.each([
    ["no exchange of the name either", OBJECT_NOT_FOUND],
    ["an exchange answer of a virtual host the user may not use", VHOST_NOT_FOUND],
  ])("a name with no queue and %s is refused in the one sentence, with no dial", async (_name, answer) => {
    const h = await handle(AGENT);
    h.stub.answer(typeCheckKey, OBJECT_NOT_FOUND);
    h.stub.answer(exchangeKey, answer);
    const before = h.stub.requests.length;
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(rabbitmqAgentUnreadable("/", "orders"));
    expect(h.stub.requests.slice(before).map((request) => request.path)).toEqual([
      "/api/queues/%2F/orders",
      "/api/exchanges/%2F/orders",
    ]);
    expect(h.dials()).toBe(0);
  });

  test("an exchange of the name is refused as not a stream, not as a name the virtual host lacks, with no dial", async () => {
    const h = await handle(AGENT);
    h.stub.answer(typeCheckKey, OBJECT_NOT_FOUND);
    h.stub.answer(exchangeKey, { status: 200, body: EXCHANGE_ANSWER });
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(notAStream("orders", "").message);
    expect(error.message).toBe('"orders" is not a stream; Studio reads streams only.');
    expect(h.dials()).toBe(0);
  });

  test("a failure of the exchange GET is that failure's own sentence, not the one sentence", async () => {
    const h = await handle(AGENT);
    h.stub.answer(typeCheckKey, OBJECT_NOT_FOUND);
    h.stub.answer(exchangeKey, { status: 503, body: "" });
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(error.message).toBe("The management API at 127.0.0.1:15672 answered with a server error (503).");
    expect(h.dials()).toBe(0);
  });

  test("D ending the exchange GET is the time budget's refusal", async () => {
    const h = await handle(AGENT);
    h.stub.answer(typeCheckKey, OBJECT_NOT_FOUND);
    h.stub.answer(
      exchangeKey,
      (request) =>
        new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(new Error("stopped")))),
    );
    const pending = refusal(h.provider.queryReadOnly(READ(), BUDGET));
    await until(
      () => h.stub.requests.some((request) => request.path === "/api/exchanges/%2F/orders"),
      "the exchange GET",
    );
    h.deadlines.fire();
    const error = await pending;
    expect(error.message).toBe(RABBITMQ_AGENT_STOP_SENTENCES.timeout(BUDGET.statementTimeoutMs));
    expect(errorKind(error)).toBe("time-budget-refusal");
    expect(h.dials()).toBe(0);
  });

  test("a queue declared under the stream's name after the check is refused by the broker's 406, nothing acked", async () => {
    const target = await peer([
      ...handshakeSteps().slice(0, -1),
      { send: serverFrames.channelClose(406, "PRECONDITION_FAILED - not a stream", 60, 20) },
      { waitMs: 2_000 },
    ]);
    const h = await handle(AGENT, { target });
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(notAStream("orders", "").message);
    expect(frames(target, ACK)).toHaveLength(0);
  });
});

describe("an admitted read, against a fake broker", () => {
  test("answers each message's offset and body size alone, from the request the editor would send", async () => {
    const target = await peer([
      ...handshakeSteps(),
      { send: markedDelivery(1, BigInt(40)) },
      { send: markedDelivery(2, BigInt(41), utf8("x".repeat(1_000))) },
      { send: markedDelivery(3, BigInt(42), new Uint8Array(0)) },
      { expect: CONNECTION_CLOSE },
      { send: serverFrames.closeOk() },
      { end: "close" },
    ]);
    const h = await handle(AGENT, { target });
    const result = await h.provider.queryReadOnly(READ(), BUDGET);
    expect(result).toEqual({
      fields: ["offset", "body_bytes"],
      rows: [
        { offset: 40, body_bytes: MARKERS.body.length },
        { offset: 41, body_bytes: 1_000 },
        { offset: 42, body_bytes: 0 },
      ],
      rowCount: 3,
      warnings: [],
      executionTimeMs: expect.any(Number) as unknown as number,
      pageApplied: false,
    } as QueryResult);
    holdsNoMarker(result);
    // The whole conversation: the handshake, one qos, one consume, an ack per message and the close, nothing else.
    expect(sent(target)).toEqual([
      "type 0",
      "10.11",
      "10.31",
      "10.40",
      "20.10",
      "60.10",
      "60.20",
      "60.80",
      "60.80",
      "60.80",
      "10.50",
    ]);
    const consume = frames(target, { classId: 60, methodId: 20 })[0]?.payload as Uint8Array;
    const text = new TextDecoder().decode(consume);
    expect(text).toContain("orders");
    expect(text).toContain("x-stream-offset");
  });

  test("an idle stop is the stream's own end: what was read, with the one fixed warning", async () => {
    const target = await peer([...handshakeSteps(), { send: markedDelivery(1, BigInt(7)) }, { waitMs: 5_000 }]);
    const h = await handle(AGENT, { target });
    const result = await h.provider.queryReadOnly(READ("first", 10), BUDGET);
    expect(result.rows).toEqual([{ offset: 7, body_bytes: MARKERS.body.length }]);
    expect(result.warnings).toEqual([{ message: IDLE_WARNING }]);
    holdsNoMarker(result);
  });

  test('a read from "next" that read nothing says why', async () => {
    const target = await peer([...handshakeSteps(), { waitMs: 5_000 }]);
    const h = await handle(AGENT, { target });
    const result = await h.provider.queryReadOnly(READ("next", 10), BUDGET);
    expect(result.rows).toEqual([]);
    expect(result.warnings).toEqual([{ message: NEXT_EMPTY_WARNING }]);
  });

  test("each call opens its own connection, so nothing of one read reaches the next", async () => {
    const target = await peer([
      ...handshakeSteps(),
      { send: markedDelivery(1, BigInt(1)) },
      { expect: CONNECTION_CLOSE },
      { send: serverFrames.closeOk() },
      { end: "close" },
    ]);
    const h = await handle(AGENT, { target });
    await h.provider.queryReadOnly(READ("first", 1), BUDGET);
    await h.provider.queryReadOnly(READ("first", 1), BUDGET);
    expect(target.dials).toBe(2);
    expect(h.sockets.every((socket) => socket.destroyed)).toBe(true);
  });

  test("the answer past the byte budget is refused, never cut", async () => {
    const target = await peer([
      ...handshakeSteps(),
      { send: markedDelivery(1, BigInt(1)) },
      { expect: CONNECTION_CLOSE },
      { send: serverFrames.closeOk() },
      { end: "close" },
    ]);
    const h = await handle(AGENT, { target });
    const error = await refusal(h.provider.queryReadOnly(READ("first", 1), { ...BUDGET, maxResultBytes: 4 }));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe(byteBudgetSentence(30, 4));
    expect(errorKind(error)).toBe("byte-budget-refusal");
  });

  test("an offset no number holds exactly refuses the whole answer", async () => {
    const target = await peer([...handshakeSteps(), { send: markedDelivery(1, BigInt(2) ** BigInt(60)) }]);
    const h = await handle(AGENT, { target });
    const error = await refusal(h.provider.queryReadOnly(READ("first", 1), BUDGET));
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toStartWith('The answer\'s "offset" is not a whole number from 0');
  });
});

describe("a stop the editor would answer in part is refused", () => {
  test("the broker's cancel after one message", async () => {
    const target = await peer([
      ...handshakeSteps(),
      { send: markedDelivery(1, BigInt(1)) },
      { send: serverFrames.basicCancel() },
      { waitMs: 2_000 },
    ]);
    const h = await handle(AGENT, { target });
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(error.message).toBe(RABBITMQ_AGENT_STOP_SENTENCES.ended);
  });

  test("the 541 close at a message the broker cannot convert, after one message", async () => {
    const target = await peer([
      ...handshakeSteps(),
      { send: markedDelivery(1, BigInt(1)) },
      { send: serverFrames.connectionClose(541, "INTERNAL_ERROR") },
      { waitMs: 2_000 },
    ]);
    const h = await handle(AGENT, { target });
    const error = await refusal(h.provider.queryReadOnly(READ(), BUDGET));
    expect(error.message).toBe(RABBITMQ_AGENT_STOP_SENTENCES.conversion(1));
    holdsNoMarker(error.message);
  });

  test("the deadline after the broker started the read is the time budget's refusal", async () => {
    const target = await peer([...handshakeSteps(), { send: markedDelivery(1, BigInt(1)) }, { waitMs: 5_000 }]);
    const h = await handle(AGENT, { target });
    const pending = h.provider.queryReadOnly(READ(), BUDGET);
    await until(() => frames(target, ACK).length === 1, "the ack");
    h.deadlines.fire();
    const error = await refusal(pending);
    expect(error.message).toBe(RABBITMQ_AGENT_STOP_SENTENCES.deadline(10_000));
    expect(errorKind(error)).toBe("time-budget-refusal");
  });

  test("the deadline before the broker started the read is the time budget's refusal, D the budget's time", async () => {
    // The fixed clock, so D is the budget's time exactly and no millisecond passes between the call and the read.
    const h = await handle(AGENT, { clock: fixedClock() });
    const pending = h.provider.queryReadOnly(READ(), { ...BUDGET, statementTimeoutMs: 4_000 });
    await until(() => h.dials() === 1, "the dial");
    expect(h.deadlines.asked.at(-1)).toBe(4_000);
    h.deadlines.fire();
    const error = await refusal(pending);
    expect(errorKind(error)).not.toBeUndefined();
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 4000ms");
    expect(errorKind(error)).toBe("time-budget-refusal");
  });

  test("D is at most the read's own 30 s, whatever the budget allows", async () => {
    const h = await handle(AGENT);
    const pending = h.provider.queryReadOnly(READ(), { ...BUDGET, statementTimeoutMs: 120_000 });
    await until(() => h.dials() === 1, "the dial");
    expect(h.deadlines.asked.at(-1)).toBe(30_000);
    h.deadlines.fire();
    const error = await refusal(pending);
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 30000ms");
    expect(errorKind(error)).toBe("time-budget-refusal");
  });

  test("disconnect() during the read ends it with the cancel's refusal", async () => {
    const target = await peer([...handshakeSteps(), { send: markedDelivery(1, BigInt(1)) }, { waitMs: 5_000 }]);
    const h = await handle(AGENT, { target });
    const pending = h.provider.queryReadOnly(READ(), BUDGET);
    await until(() => frames(target, ACK).length === 1, "the ack");
    await h.provider.disconnect();
    expect((await refusal(pending)).message).toBe(RABBITMQ_AGENT_STOP_SENTENCES.cancel);
  });
});

describe("the editor's surfaces on an agent-mode handle", () => {
  test.each([
    ["the agent read-only profile", AGENT],
    ["the operations profile", OPERATIONS],
  ])(
    "%s refuses the editor's read and an object's source, and describes a stream by the agent's columns",
    async (_name, execution) => {
      const h = await handle(execution);
      const before = h.stub.requests.length;
      const read = await refusal(h.provider.query(READ()));
      if (execution === OPERATIONS) {
        expect(errorKind(read)).toBe("refused-before-send");
        expect(read.message).toBe(SURFACE_REFUSED);
        // The sentence names what a person sees, never a method of Studio's provider interface.
        expect(read.message).not.toContain("queryReadOnly");
      } else {
        // A session sent statements takes no plain execute: the SDK refuses it before the package is called.
        expect(errorKind(read)).toBeUndefined();
      }
      for (const kind of ["stream", "queue", "exchange"]) {
        const source = await refusal(h.provider.readObjectSource(["/", "orders"], kind));
        expect(errorKind(source)).toBe("query");
        expect(source.message).toBe(SURFACE_REFUSED);
      }
      expect(h.stub.requests).toHaveLength(before);
      expect(h.dials()).toBe(0);
      const detail = await h.provider.describeObject(["/", "orders"], "stream");
      expect(detail.columns.map((column) => [column.name, column.type])).toEqual([
        ["offset", "integer"],
        ["body_bytes", "integer"],
      ]);
    },
  );

  test("an editor handle keeps the editor's columns", async () => {
    const h = await handle(EDITOR);
    const detail = await h.provider.describeObject(["/", "orders"], "stream");
    expect(detail.columns).toEqual(RABBITMQ_STREAM_COLUMNS);
  });

  test("the manifest states the one metadata operation's columns and kinds, as the projection reads them", () => {
    expect(manifest.engines[0]?.safeguards.metadataOnly).toEqual([
      { operation: "stream messages", columns: Object.values(RABBITMQ_METADATA_ONLY).flat() },
    ]);
    expect(RABBITMQ_METADATA_ONLY).toEqual({
      "stream messages": [
        { column: "offset", kind: "count" },
        { column: "body_bytes", kind: "count" },
      ],
    });
  });
});
