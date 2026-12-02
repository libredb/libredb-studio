/**
 * The Milvus gRPC adapter (vector-family spec 5.1, E1, E2, E3, E7, E13, E14, E15, E16).
 *
 * The transport half runs over local servers this file starts from the allowlisted service definition, through
 * `grpcWireTransport` and the installed @grpc/grpc-js: the allowlist and the filtered stub, the exact channel options,
 * a channel that dials nothing until a call, a TXT service config that would install a retry policy, proxy variables,
 * a GetMetrics answer naming other addresses, deadlines before and after the send, the call's own abort, the receive
 * cap on a plain and on a compressed answer, a compressed answer flagged as identity, and what a closed channel still
 * did. The adapter half (Task 11) runs over the recorded wire of the package's tests/helpers/wire.ts, so only the
 * server is fake. No grpc-js tracing runs here: its server-side tracer prints request headers (R41 F14).
 *
 * Every channel here dials through the lookup its options carry, as the record hands it the call's egress service:
 * `PASS_THROUGH` hands the runtime's own `dns.lookup` on, so a literal address is dialled as written, and the TXT test
 * gives a lookup that answers 127.0.0.1 for its name (egress.test.ts holds the service's refusals).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import dns from "node:dns";
import http2 from "node:http2";
import net, { type AddressInfo, type LookupFunction } from "node:net";
import zlib from "node:zlib";
import {
  Client,
  credentials,
  Metadata,
  Server,
  ServerCredentials,
  type ServerUnaryCall,
  type sendUnaryData,
} from "@grpc/grpc-js";
import type { MethodDefinition, ServiceDefinition } from "@grpc/proto-loader";
import {
  type CallOptions,
  type MilvusClient,
  type MilvusClientFactory,
  MilvusError,
  type WireShowCollectionsRequest,
} from "../../src/client";
import type { MilvusConnectionOptions } from "../../src/connection-options";
import { MilvusUnsentStatus, toMilvusError, toProviderError } from "../../src/error-table";
import {
  allowlistedService,
  allowlistFindings,
  createGrpcMilvusClient,
  deadlineMs,
  grpcWireTransport,
  MILVUS_ALLOWLISTED_RPCS,
  MILVUS_LOADER_OPTIONS,
  type MilvusRpc,
  type MilvusWireCall,
  milvusDefinition,
  SYSTEM_INFO_REQUEST,
} from "../../src/grpc-client";
import { expectCalls } from "../helpers/call-log";
import { okStatus, type RecordedMilvusAnswer, recordedMilvusWire, statusError } from "../helpers/wire";

const OK = { code: 0, error_code: "Success", reason: "", retriable: false, detail: "", extra_info: {} };
const VERSION_ANSWER = { status: OK, version: "3.0.2" };
const CAP = 16 * 1024 * 1024;

/** A lookup source that hands every host to the runtime's own resolver, as an egress service that admits it does. */
const PASS_THROUGH = (): LookupFunction => dns.lookup as LookupFunction;

const PLAINTEXT: MilvusConnectionOptions = {
  target: "dns:milvus.test:19530",
  endpoint: { host: "milvus.test", port: 19530 },
  auth: { kind: "none" },
  database: "default",
  receiveCapBytes: CAP,
  secretForms: [],
  lookup: PASS_THROUGH,
};

const at = (port: number, overrides: Partial<MilvusConnectionOptions> = {}): MilvusConnectionOptions => ({
  ...PLAINTEXT,
  target: `dns:127.0.0.1:${port}`,
  endpoint: { host: "127.0.0.1", port },
  ...overrides,
});

const wireCall = (deadlineMs = 2000, signal = new AbortController().signal): MilvusWireCall => ({
  metadata: {},
  deadline: new Date(Date.now() + deadlineMs),
  signal,
});

type Unary = (call: ServerUnaryCall<Record<string, unknown>, object>, callback: sendUnaryData<object>) => void;

async function serve(
  implementation: Readonly<Record<string, Unary>>,
): Promise<{ readonly server: Server; readonly port: number }> {
  const server = new Server();
  server.addService(allowlistedService(), implementation);
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
  return { server, port };
}

/** The error a call rejects with; a call that answers fails the test. */
async function failure(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => {
      throw new Error("The call answered, though this test expects it to fail");
    },
    (error: unknown) => error,
  );
}

/** Waits, two seconds at most, until `condition` holds. */
async function eventually(condition: () => boolean): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- a poll: each check waits for the one before it.
  for (let waited = 0; waited < 2000 && !condition(); waited += 20) await Bun.sleep(20);
}

/** A TCP listener that counts what it accepts; `onAccept` decides what each connection meets. */
async function counting(onAccept: (socket: net.Socket) => void = (socket) => socket.destroy()) {
  const accepted: net.Socket[] = [];
  const listener = net.createServer((socket) => {
    accepted.push(socket);
    socket.on("error", () => undefined);
    onAccept(socket);
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return { listener, accepted, port: (listener.address() as AddressInfo).port };
}

/** A bare HTTP/2 server answering every call with `answer`; it speaks no protobuf, so its frames are what it says. */
async function http2Server(answer: (stream: http2.ServerHttp2Stream) => void) {
  const server = http2.createServer();
  server.on("stream", (stream) => {
    stream.on("error", () => undefined);
    // @types/node types a server's "stream" event as an Http2Stream; a server only ever emits ServerHttp2Streams.
    answer(stream as http2.ServerHttp2Stream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** One gRPC message frame: the compressed flag, the length, the bytes. */
function grpcFrame(payload: Buffer, compressed: boolean): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(compressed ? 1 : 0, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

function respondWith(stream: http2.ServerHttp2Stream, encoding: string, frame: Buffer): void {
  stream.respond(
    { ":status": 200, "content-type": "application/grpc", "grpc-encoding": encoding },
    { waitForTrailers: true },
  );
  stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
  stream.end(frame);
}

/**
 * About 1 GiB of zeros as 61 concatenated gzip members of 17 MiB each, about 1 MB on the wire (R41 M25); each member
 * alone inflates past the 16 MiB cap, so the test holds whether a runtime's gunzip reads one member or all.
 */
function gzipBomb(): Buffer {
  const member = zlib.gzipSync(Buffer.alloc(17 * 1024 * 1024));
  return Buffer.concat(Array.from({ length: 61 }, () => member));
}

describe("the allowlist and the filtered stub (E3, E15)", () => {
  test("the descriptor is read with the loader options the descriptor test loads it with, and built once per process (R47 M5)", () => {
    expect(MILVUS_LOADER_OPTIONS).toEqual({
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    expect(milvusDefinition()).toBe(milvusDefinition());
    expect(allowlistedService()).toBe(allowlistedService());
  });

  test("the stub's method set equals the allowlist, and holds no Connect and no telemetry method", () => {
    const methods = Object.keys(allowlistedService());
    expect(methods).toEqual([...MILVUS_ALLOWLISTED_RPCS]);
    expect(allowlistFindings(methods)).toEqual([]);
    for (const rpc of MILVUS_ALLOWLISTED_RPCS) {
      expect((allowlistedService()[rpc] as MethodDefinition<object, object>).path).toBe(
        `/milvus.proto.milvus.MilvusService/${rpc}`,
      );
    }
  });

  test("a stub built from the full descriptor fails the same check, by name", () => {
    const full = Object.keys(milvusDefinition()["milvus.proto.milvus.MilvusService"] as ServiceDefinition);
    expect(allowlistFindings(full)).toContain("Connect is not on the allowlist");
    const telemetry = Object.keys(
      milvusDefinition()["milvus.proto.milvus.ClientTelemetryService"] as ServiceDefinition,
    );
    expect(allowlistFindings(telemetry)).toContain("ClientHeartbeat is not on the allowlist");
    expect(allowlistFindings(telemetry)).toContain("GetVersion is missing");
  });
});

describe("E7: the channel options, exactly", () => {
  const base = {
    "grpc.service_config_disable_resolution": 1,
    "grpc.max_receive_message_length": CAP,
    "grpc.enable_http_proxy": 0,
    "grpc.enable_retries": 0,
    "grpc.keepalive_time_ms": 10_000,
    "grpc.keepalive_timeout_ms": 6_000,
  };

  /**
   * The options grpc-js hands the connector of the channel `grpcWireTransport` opens, which are the channel's own:
   * the credentials grpc-js's `credentials` builds for it are recorded, and one call makes grpc-js dial.
   */
  async function channelOptionsOf(tls?: MilvusConnectionOptions["tls"]): Promise<unknown> {
    const listener = await counting();
    const inner = tls === undefined ? credentials.createInsecure() : credentials.createSsl();
    const connectors = spyOn(inner, "_createSecureConnector");
    const created = spyOn(credentials, tls === undefined ? "createInsecure" : "createSsl").mockReturnValue(inner);
    try {
      const channel = grpcWireTransport(at(listener.port, tls === undefined ? {} : { tls }));
      await failure(channel.unary("GetVersion", {}, wireCall(1000)));
      channel.close();
    } finally {
      created.mockRestore();
      listener.listener.close();
    }
    expect(connectors).toHaveBeenCalled();
    return connectors.mock.calls[0][1];
  }

  test("plaintext: five options copied from etcd and enable_retries 0, and nothing else", async () => {
    expect(await channelOptionsOf()).toEqual(base);
  }, 10_000);

  test("TLS adds the override by the IP rule", async () => {
    const tls = {
      mode: "verify-full",
      verify: true,
      identity: "10.0.0.5",
      identityIsIp: true,
      serverNameOverride: "milvus.invalid",
    } as const;
    expect(await channelOptionsOf(tls)).toEqual({
      ...base,
      "grpc.ssl_target_name_override": "milvus.invalid",
    });
  }, 10_000);
});

describe("over grpc-js: the channel dials only the configured endpoint (E1, E2, E7)", () => {
  test("a call its own signal ended before grpc-js gave it a transport is MilvusUnsentStatus: nothing was sent", async () => {
    const listener = await counting();
    const controller = new AbortController();
    controller.abort();
    const channel = grpcWireTransport(at(listener.port));
    const error = await failure(channel.unary("GetVersion", {}, wireCall(2000, controller.signal)));
    channel.close();
    listener.listener.close();
    // The provider's own class, which toMilvusError reads as a call that never left, so a Load or Release it ends is
    // never worded "may have been applied".
    expect(error).toBeInstanceOf(MilvusUnsentStatus);
  }, 10_000);

  test("opening the channel dials nothing: only a call does", async () => {
    const listener = await counting();
    const channel = grpcWireTransport(at(listener.port));
    await Bun.sleep(100);
    expect(listener.accepted.length).toBe(0);
    await failure(channel.unary("GetVersion", {}, wireCall()));
    channel.close();
    listener.listener.close();
    expect(listener.accepted.length).toBeGreaterThan(0);
  }, 10_000);

  test("a call answers through the filtered stub", async () => {
    const { server, port } = await serve({ GetVersion: (_call, callback) => callback(null, VERSION_ANSWER) });
    const channel = grpcWireTransport(at(port));
    expect(await channel.unary("GetVersion", {}, wireCall())).toMatchObject({ version: "3.0.2", status: { code: 0 } });
    channel.close();
    server.forceShutdown();
  });

  test("a grpc_config TXT record installs no retry policy and is never read, so nothing is sent twice", async () => {
    let attempts = 0;
    const { server, port } = await serve({
      LoadCollection: (_call, callback) => {
        attempts++;
        callback({ code: 14, details: "unavailable" });
      },
    });
    const retryPolicy = {
      methodConfig: [
        {
          name: [{ service: "milvus.proto.milvus.MilvusService" }],
          retryPolicy: {
            maxAttempts: 4,
            initialBackoff: "0.01s",
            maxBackoff: "0.01s",
            backoffMultiplier: 1,
            retryableStatusCodes: ["UNAVAILABLE"],
          },
        },
      ],
    };
    const lookup = spyOn(dns.promises, "lookup").mockImplementation((async () => [
      { address: "127.0.0.1", family: 4 },
    ]) as never);
    const txt = spyOn(dns.promises, "resolveTxt").mockImplementation((async () => [
      [`grpc_config=${JSON.stringify([{ serviceConfig: retryPolicy }])}`],
    ]) as never);
    // The channel resolves the name through the lookup its options carry, and grpc-js's own resolver never sees it;
    // the spies above answer the control channel below, which grpc-js resolves.
    const loopback = (() => (_hostname: string, _options: unknown, callback: (...args: unknown[]) => void) =>
      callback(null, [{ address: "127.0.0.1", family: 4 }])) as unknown as MilvusConnectionOptions["lookup"];
    try {
      const target = `dns:milvus-txt.test:${port}`;
      const channel = grpcWireTransport({ ...PLAINTEXT, target, lookup: loopback });
      const load = { collection_name: "c", db_name: "default" };
      await failure(channel.unary("LoadCollection", load, wireCall()));
      await Bun.sleep(50);
      attempts = 0;
      await failure(channel.unary("LoadCollection", load, wireCall()));
      channel.close();
      expect({ attempts, txtLookups: txt.mock.calls.length }).toEqual({ attempts: 1, txtLookups: 0 });
      // The control: a channel that reads the record resends the call.
      const control = new Client(target, credentials.createInsecure());
      const method = allowlistedService().LoadCollection as MethodDefinition<object, object>;
      const once = () =>
        new Promise<void>((resolve) =>
          control.makeUnaryRequest(
            method.path,
            method.requestSerialize,
            method.responseDeserialize,
            load,
            new Metadata(),
            { deadline: Date.now() + 3000 },
            () => resolve(),
          ),
        );
      await once();
      await Bun.sleep(50);
      attempts = 0;
      await once();
      control.close();
      expect({ attempts, txtLookups: txt.mock.calls.length > 0 }).toEqual({ attempts: 4, txtLookups: true });
    } finally {
      lookup.mockRestore();
      txt.mockRestore();
      server.forceShutdown();
    }
  }, 20_000);

  test("a proxy the environment names is never used: the endpoint is dialled itself (E2)", async () => {
    const proxy = await counting();
    const { server, port } = await serve({ GetVersion: (_call, callback) => callback(null, VERSION_ANSWER) });
    const read = ["grpc_proxy", "https_proxy", "http_proxy", "no_grpc_proxy", "no_proxy"] as const;
    const saved = new Map(read.map((name) => [name, process.env[name]]));
    try {
      for (const name of ["grpc_proxy", "https_proxy", "http_proxy"] as const) {
        for (const other of read) delete process.env[other];
        process.env[name] = `http://127.0.0.1:${proxy.port}`;
        const channel = grpcWireTransport(at(port));
        // oxlint-disable-next-line no-await-in-loop -- one variable after another, each with its own channel.
        const answer = (await channel.unary("GetVersion", {}, wireCall())) as { version: string };
        channel.close();
        expect({ name, version: answer.version, proxied: proxy.accepted.length }).toEqual({
          name,
          version: "3.0.2",
          proxied: 0,
        });
      }
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      proxy.listener.close();
      server.forceShutdown();
    }
  }, 20_000);

  test("addresses a GetMetrics answer names, and a stand-in for port 9091, are never dialled (E2, E29)", async () => {
    const management = await counting();
    const node = await counting();
    const response = JSON.stringify({
      nodes_info: [{ identifier: 1, infos: { name: "querynode1", hardware_infos: { ip: `127.0.0.1:${node.port}` } } }],
      management: `127.0.0.1:${management.port}`,
    });
    const { server, port } = await serve({
      GetMetrics: (_call, callback) => callback(null, { status: OK, response, component_name: "proxy" }),
    });
    const channel = grpcWireTransport(at(port));
    await channel.unary("GetMetrics", { request: '{"metric_type": "system_info"}' }, wireCall());
    await Bun.sleep(200);
    channel.close();
    expect({ management: management.accepted.length, node: node.accepted.length }).toEqual({ management: 0, node: 0 });
    management.listener.close();
    node.listener.close();
    server.forceShutdown();
  });

  test("after close() a channel whose endpoint reset it dials nothing more, within twice grpc-js's initial backoff", async () => {
    const resetting = await counting((socket) => socket.resetAndDestroy());
    const channel = grpcWireTransport(at(resetting.port));
    await failure(channel.unary("GetVersion", {}, wireCall(500)));
    channel.close();
    const before = resetting.accepted.length;
    await Bun.sleep(2500);
    expect(resetting.accepted.length).toBe(before);
    resetting.listener.close();
  }, 10_000);
});

describe("over grpc-js: deadlines, aborts and the receive cap (E13, E14)", () => {
  let cancelledOnServer = 0;
  let server: Server;
  let port: number;
  beforeAll(async () => {
    ({ server, port } = await serve({
      Query: (call) => {
        call.on("cancelled", () => {
          cancelledOnServer++;
        });
      },
      GetVersion: (_call, callback) => callback(null, VERSION_ANSWER),
    }));
  });
  afterAll(() => server.forceShutdown());

  test("the call's own abort cancels it on the server and reads as a cancel; a timeout reads as a deadline", async () => {
    const channel = grpcWireTransport(at(port));
    const controller = new AbortController();
    const pending = failure(channel.unary("Query", {}, wireCall(5000, controller.signal)));
    await Bun.sleep(100);
    controller.abort();
    expect(toMilvusError(await pending, controller.signal).category).toBe("cancelled");
    await eventually(() => cancelledOnServer === 1);
    expect(cancelledOnServer).toBe(1);
    const timeout = AbortSignal.timeout(100);
    expect(toMilvusError(await failure(channel.unary("Query", {}, wireCall(5000, timeout))), timeout).category).toBe(
      "deadline-exceeded",
    );
    channel.close();
  });

  test("a signal that already aborted cancels at once and never waits for the server", async () => {
    const channel = grpcWireTransport(at(port));
    const controller = new AbortController();
    controller.abort();
    const started = Date.now();
    expect(
      toMilvusError(
        await failure(channel.unary("GetVersion", {}, wireCall(5000, controller.signal))),
        controller.signal,
      ).category,
    ).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(1000);
    channel.close();
  });

  test("a deadline after the send is a deadline; a deadline before any transport is a failure to connect", async () => {
    const silentHttp2 = await http2Server(() => undefined);
    const afterSend = grpcWireTransport(at(silentHttp2.port));
    expect(toMilvusError(await failure(afterSend.unary("GetVersion", {}, wireCall(300)))).category).toBe(
      "deadline-exceeded",
    );
    afterSend.close();
    silentHttp2.server.close();
    const silentTcp = await counting((socket) => socket.resume());
    const beforeSend = grpcWireTransport(at(silentTcp.port));
    expect(toMilvusError(await failure(beforeSend.unary("GetVersion", {}, wireCall(300)))).category).toBe(
      "not-connected",
    );
    beforeSend.close();
    for (const socket of silentTcp.accepted) socket.destroy();
    silentTcp.listener.close();
  }, 10_000);

  test("an answer past the receive cap fails naming the cap and is never read", async () => {
    const plain = await http2Server((stream) => respondWith(stream, "identity", grpcFrame(Buffer.alloc(2000), false)));
    const channel = grpcWireTransport(at(plain.port, { receiveCapBytes: 1024 }));
    const error = toMilvusError(await failure(channel.unary("GetVersion", {}, wireCall())));
    expect({ category: error.category, detail: error.detail }).toEqual({
      category: "receive-cap",
      detail: "Received message larger than max (2000 vs 1024)",
    });
    channel.close();
    plain.server.close();
  });

  test("a gzip answer that inflates to 1 GiB fails naming the cap with a bounded memory rise (E13, R41 M25)", async () => {
    const bomb = gzipBomb();
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    const hostile = await http2Server((stream) => respondWith(stream, "gzip", grpcFrame(bomb, true)));
    const channel = grpcWireTransport(at(hostile.port));
    const before = process.memoryUsage().rss;
    let peak = before;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 5);
    const error = toMilvusError(await failure(channel.unary("GetVersion", {}, wireCall(10_000))));
    clearInterval(sampler);
    peak = Math.max(peak, process.memoryUsage().rss);
    expect(error.category).toBe("receive-cap");
    expect(error.detail).toContain("decompresses to a size larger than 16777216");
    expect(peak - before).toBeLessThan(64 * 1024 * 1024);
    channel.close();
    hostile.server.close();
  }, 30_000);

  test("a compressed answer flagged under the identity encoding is a transport failure (E13, R41 F12)", async () => {
    const hostile = await http2Server((stream) =>
      respondWith(stream, "identity", grpcFrame(zlib.gzipSync(Buffer.alloc(64)), true)),
    );
    const channel = grpcWireTransport(at(hostile.port));
    expect(toMilvusError(await failure(channel.unary("GetVersion", {}, wireCall()))).category).toBe("transport");
    channel.close();
    hostile.server.close();
  });
});

// Made at run time, never written in the source: a credential in a test is a stand-in.
const TEST_PASSWORD = crypto.randomUUID();
const base64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
/** A call with a minute left, so each RPC's deadline is its class's. */
const call = (db = "default", signal = new AbortController().signal): CallOptions => ({
  db,
  signal,
  deadline: Date.now() + 60_000,
});

/** One call of each seam method, with the request the RPC carries on the wire, `db_name` added where the message has it. */
const INVOKE: ReadonlyArray<
  readonly [MilvusRpc, (client: MilvusClient, options: CallOptions) => Promise<unknown>, object]
> = [
  ["GetVersion", (c, o) => c.getVersion(o), {}],
  ["CheckHealth", (c, o) => c.checkHealth(o), {}],
  ["GetMetrics", (c, o) => c.getMetricsSystemInfo(o), { request: SYSTEM_INFO_REQUEST }],
  ["ListDatabases", (c, o) => c.listDatabases(o), {}],
  ["DescribeDatabase", (c, o) => c.describeDatabase({}, o), { db_name: "probe_db" }],
  // The seam method takes no request: the whole wire request is the db_name the adapter adds.
  ["ShowCollections", (c, o) => c.showCollections(o), { db_name: "probe_db" } satisfies WireShowCollectionsRequest],
  [
    "DescribeCollection",
    (c, o) => c.describeCollection({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "BatchDescribeCollection",
    (c, o) => c.batchDescribeCollection({ collection_name: ["a", "b"] }, o),
    { collection_name: ["a", "b"], db_name: "probe_db" },
  ],
  [
    "DescribeIndex",
    (c, o) => c.describeIndex({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "GetLoadState",
    (c, o) => c.getLoadState({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "GetLoadingProgress",
    (c, o) => c.getLoadingProgress({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "GetCollectionStatistics",
    (c, o) => c.getCollectionStatistics({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "ShowPartitions",
    (c, o) => c.showPartitions({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  ["ListAliases", (c, o) => c.listAliases({}, o), { db_name: "probe_db" }],
  ["DescribeAlias", (c, o) => c.describeAlias({ alias: "al" }, o), { alias: "al", db_name: "probe_db" }],
  [
    "Query",
    (c, o) => c.query({ collection_name: "notes", expr: "id > 0", output_fields: ["id"], query_params: [] }, o),
    { collection_name: "notes", expr: "id > 0", output_fields: ["id"], query_params: [], db_name: "probe_db" },
  ],
  [
    "Search",
    (c, o) =>
      c.search(
        { collection_name: "notes", dsl: "", dsl_type: "BoolExprV1", output_fields: [], search_params: [], nq: "1" },
        o,
      ),
    {
      collection_name: "notes",
      dsl: "",
      dsl_type: "BoolExprV1",
      output_fields: [],
      search_params: [],
      nq: "1",
      db_name: "probe_db",
    },
  ],
  [
    "HybridSearch",
    (c, o) => c.hybridSearch({ collection_name: "notes", requests: [], rank_params: [], output_fields: [] }, o),
    { collection_name: "notes", requests: [], rank_params: [], output_fields: [], db_name: "probe_db" },
  ],
  [
    "LoadCollection",
    (c, o) => c.loadCollection({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  [
    "ReleaseCollection",
    (c, o) => c.releaseCollection({ collection_name: "notes" }, o),
    { collection_name: "notes", db_name: "probe_db" },
  ],
  ["ListCredUsers", (c, o) => c.listCredUsers(o), {}],
  [
    "SelectUser",
    (c, o) => c.selectUser({ user: { name: "agent" }, include_role_info: true }, o),
    { user: { name: "agent" }, include_role_info: true },
  ],
  [
    "SelectGrant",
    (c, o) => c.selectGrant({ entity: { role: { name: "public" } } }, o),
    { entity: { role: { name: "public" } } },
  ],
];

/** The smallest successful answer of every RPC: a status of its own, or, for Load and Release, the status itself. */
const minimal = (rpc: MilvusRpc) => () =>
  rpc === "LoadCollection" || rpc === "ReleaseCollection" ? okStatus : { status: okStatus };
const EVERY_ANSWER = Object.fromEntries(INVOKE.map(([rpc]) => [rpc, minimal(rpc)]));

async function recorded(
  options: MilvusConnectionOptions = PLAINTEXT,
  answers: Partial<Record<MilvusRpc, RecordedMilvusAnswer>> = EVERY_ANSWER,
) {
  const wire = recordedMilvusWire(answers);
  const client = await createGrpcMilvusClient(options, wire.transport);
  return { wire, client };
}

describe("the adapter over the recorded wire (5.1, E15, E16)", () => {
  test("the factory opens one channel with the options and sends nothing, and binds as a MilvusClientFactory", async () => {
    const { wire } = await recorded();
    expect(wire.opened).toEqual([PLAINTEXT]);
    expectCalls(wire, []);
    const factory: MilvusClientFactory<MilvusConnectionOptions> = (options) =>
      createGrpcMilvusClient(options, wire.transport);
    (await factory(PLAINTEXT)).close();
    expect(wire.opened).toHaveLength(2);
  });

  test.each(INVOKE.map(([rpc, invoke, request]) => [rpc, invoke, request] as const))(
    "%s sends exactly its request, with db_name from CallOptions where the message carries it",
    async (rpc, invoke, request) => {
      const { wire, client } = await recorded();
      await invoke(client, call("probe_db"));
      expectCalls(wire, [{ method: rpc, args: [request, {}] }]);
    },
  );

  test("getMetricsSystemInfo always writes the fixed system_info request (E29)", () => {
    expect(SYSTEM_INFO_REQUEST).toBe('{"metric_type": "system_info"}');
  });

  test("the credential travels only as authorization: base64 of user:password, or of the token (E4)", async () => {
    const pair = await recorded({ ...PLAINTEXT, auth: { kind: "password", user: "root", password: TEST_PASSWORD } });
    await pair.client.getVersion(call());
    expectCalls(pair.wire, [{ method: "GetVersion", args: [{}, { authorization: base64(`root:${TEST_PASSWORD}`) }] }]);
    const token = await recorded({ ...PLAINTEXT, auth: { kind: "token", token: TEST_PASSWORD } });
    await token.client.getVersion(call());
    expectCalls(token.wire, [{ method: "GetVersion", args: [{}, { authorization: base64(TEST_PASSWORD) }] }]);
  });

  test("a db_name written into a request is replaced by CallOptions.db, and two concurrent calls each reach their own (E16)", async () => {
    const { wire, client } = await recorded();
    const smuggled = { collection_name: "notes", db_name: "other" } as unknown as { collection_name: string };
    await Promise.all([
      client.describeCollection(smuggled, call("probe_db")),
      client.describeCollection({ collection_name: "notes" }, call("default")),
    ]);
    expect(wire.calls.map((logged) => (logged.args?.[0] as { db_name?: string } | undefined)?.db_name)).toEqual([
      "probe_db",
      "default",
    ]);
  });

  test("each call's deadline is its class's, 30 s for queries and searches and 10 s for the rest, capped by the query timeout (E14)", async () => {
    // The package's cap is what is left of the call's time, which stands where the connection's query timeout stood.
    expect(INVOKE.map(([rpc]) => [rpc, deadlineMs(rpc, 60_000)])).toEqual(
      INVOKE.map(([rpc]) => [rpc, rpc === "Query" || rpc === "Search" || rpc === "HybridSearch" ? 30_000 : 10_000]),
    );
    expect(deadlineMs("Query", 5000)).toBe(5000);
    const { wire, client } = await recorded();
    await client.search(
      { collection_name: "c", dsl: "", dsl_type: "BoolExprV1", output_fields: [], search_params: [], nq: "1" },
      call(),
    );
    await client.getLoadState({ collection_name: "c" }, call());
    expect(wire.deadlines[0]).toBeGreaterThan(29_900);
    expect(wire.deadlines[0]).toBeLessThanOrEqual(30_000);
    expect(wire.deadlines[1]).toBeGreaterThan(9_900);
    expect(wire.deadlines[1]).toBeLessThanOrEqual(10_000);
  });

  test("each RPC's deadline is its class's, capped by what is left of the call", async () => {
    // The call's clock stands still at 100 s, so what is left of the call is read on it, never on the wall clock.
    let clock = 100_000;
    const wire = recordedMilvusWire(EVERY_ANSWER);
    const client = await createGrpcMilvusClient(PLAINTEXT, wire.transport, () => clock);
    const search = (deadline: number) =>
      client.search(
        { collection_name: "c", dsl: "", dsl_type: "BoolExprV1", output_fields: [], search_params: [], nq: "1" },
        { db: "default", signal: new AbortController().signal, deadline },
      );
    // 12 s left of the call: a search's 30 s class is capped to 12 s, a load state's 10 s class is its own.
    await search(112_000);
    await client.getLoadState(
      { collection_name: "c" },
      { db: "default", signal: new AbortController().signal, deadline: 112_000 },
    );
    // Four seconds later the same call has 8 s left, read at the send.
    clock = 104_000;
    await search(112_000);
    // A call whose time is spent hands grpc-js a deadline of now, never one in the past.
    clock = 113_000;
    await search(112_000);
    // The recorded wire measures each deadline on the system clock, a few milliseconds after the adapter set it.
    expect(wire.deadlines.map((left) => Math.max(0, Math.round(left / 100) * 100))).toEqual([12_000, 10_000, 8_000, 0]);
    expect(deadlineMs("Search", -1)).toBe(0);
  });

  test("every common.Status is checked: code 0 with CollectionNotExists, a non-zero code and no status are errors (E20)", async () => {
    const answers = {
      DescribeCollection: () => ({
        status: { ...okStatus, error_code: "CollectionNotExists", reason: "collection not found" },
      }),
      Query: () => ({
        status: { ...okStatus, code: 101, error_code: "UnexpectedError", reason: "collection not loaded" },
      }),
      GetVersion: () => ({ status: null, version: "3.0.2" }),
      LoadCollection: () => ({ ...okStatus, code: 65535, error_code: "UnexpectedError", reason: "no index" }),
    };
    const { client } = await recorded(PLAINTEXT, answers);
    expect(await failure(client.describeCollection({ collection_name: "x" }, call()))).toMatchObject({
      category: "status",
      status: { code: 0, errorCode: "CollectionNotExists" },
    });
    expect(
      await failure(client.query({ collection_name: "x", expr: "", output_fields: [], query_params: [] }, call())),
    ).toMatchObject({
      category: "status",
      status: { code: 101 },
    });
    expect(await failure(client.getVersion(call()))).toMatchObject({ category: "malformed" });
    expect(await failure(client.loadCollection({ collection_name: "x" }, call()))).toMatchObject({
      category: "status",
      status: { code: 65535 },
    });
  });

  test("a transport failure is classified by the error table", async () => {
    const { client } = await recorded(PLAINTEXT, {
      ListDatabases: () => {
        throw statusError(16, "auth check failure, please check username and password are correct");
      },
    });
    expect(await failure(client.listDatabases(call()))).toMatchObject({ category: "unauthenticated", grpcCode: 16 });
  });

  test("a signal aborted before the call sends nothing, and reads as a cancel, or as a deadline for a timeout", async () => {
    const { wire, client } = await recorded();
    const cancel = new AbortController();
    cancel.abort();
    expect(await failure(client.getVersion(call("default", cancel.signal)))).toMatchObject({ category: "cancelled" });
    const timeout = new AbortController();
    timeout.abort(new DOMException("The operation timed out.", "TimeoutError"));
    expect(await failure(client.getVersion(call("default", timeout.signal)))).toMatchObject({
      category: "deadline-exceeded",
    });
    expectCalls(wire, []);
  });

  test("a Load whose signal aborted before the send sends nothing and never reads may have been applied (E7)", async () => {
    const { wire, client } = await recorded();
    const timeout = new AbortController();
    timeout.abort(new DOMException("The operation timed out.", "TimeoutError"));
    const cancel = new AbortController();
    cancel.abort();
    const errors = await Promise.all(
      [timeout.signal, cancel.signal].map((signal) =>
        failure(client.loadCollection({ collection_name: "c" }, call("default", signal))),
      ),
    );
    for (const error of errors) {
      const message = toProviderError(error, {
        operation: "Load of c",
        write: true,
        collection: "c",
        connection: {
          host: "milvus.test",
          port: 19530,
          runtimeReportsTlsCause: true,
          receiveCapBytes: CAP,
          timeoutMs: 5000,
        },
        secretForms: [],
      }).message;
      expect(message).not.toContain("may have been applied");
      expect(message).not.toContain("after it was sent");
    }
    expectCalls(wire, []);
  });

  test("a call's own abort while it waits cancels it (E14)", async () => {
    const { client } = await recorded(PLAINTEXT, { Search: () => new Promise(() => undefined) });
    const controller = new AbortController();
    const pending = failure(
      client.search(
        { collection_name: "c", dsl: "", dsl_type: "BoolExprV1", output_fields: [], search_params: [], nq: "1" },
        call("default", controller.signal),
      ),
    );
    controller.abort();
    expect(await pending).toMatchObject({ category: "cancelled" });
  });

  test("close() closes the channel once; every later call rejects as closed and sends nothing", async () => {
    const { wire, client } = await recorded();
    client.close();
    client.close();
    expect(wire.closes()).toBe(1);
    const error = await failure(client.getVersion(call()));
    expect(error).toBeInstanceOf(MilvusError);
    expect(error).toMatchObject({ category: "closed" });
    expectCalls(wire, []);
  });
});

describe("the adapter over grpc-js: the wire both ways", () => {
  test("a request reaches the server with its db_name and authorization, and the answer decodes", async () => {
    const seen: Array<{ readonly db: unknown; readonly authorization: unknown }> = [];
    const { server, port } = await serve({
      DescribeCollection: (serverCall, callback) => {
        seen.push({ db: serverCall.request.db_name, authorization: serverCall.metadata.get("authorization")[0] });
        callback(null, { status: OK, collection_name: "notes", collectionID: "469489107428444006", shards_num: 1 });
      },
    });
    const client = await createGrpcMilvusClient(
      at(port, { auth: { kind: "password", user: "root", password: TEST_PASSWORD } }),
    );
    const answer = await client.describeCollection({ collection_name: "notes" }, call("probe_db"));
    client.close();
    server.forceShutdown();
    expect(seen).toEqual([{ db: "probe_db", authorization: base64(`root:${TEST_PASSWORD}`) }]);
    expect(answer).toMatchObject({
      collection_name: "notes",
      collectionID: "469489107428444006",
      shards_num: 1,
      schema: null,
    });
  });

  test("a LoadCollection whose answer is lost is sent once and reads may have been applied (E7, Review Focus 3)", async () => {
    let received = 0;
    const dropping = await http2Server((stream) => {
      stream.on("data", () => {
        received++;
        stream.session?.destroy();
      });
    });
    const client = await createGrpcMilvusClient(at(dropping.port));
    const error = await failure(client.loadCollection({ collection_name: "docs_int64" }, call()));
    await Bun.sleep(1000);
    client.close();
    dropping.server.close();
    expect(received).toBe(1);
    const mapped = toProviderError(error, {
      operation: "Load of docs_int64",
      write: true,
      collection: "docs_int64",
      connection: {
        host: "127.0.0.1",
        port: dropping.port,
        runtimeReportsTlsCause: true,
        receiveCapBytes: CAP,
        timeoutMs: 10_000,
      },
      secretForms: [],
    });
    expect(mapped.message).toContain(
      "It may have been applied: read the collection's load state before you run it again.",
    );
  }, 10_000);
});
