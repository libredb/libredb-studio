/**
 * Kafka's provider record, end to end through the SDK's memory transport.
 *
 * The record `defineProvider` builds from the package's manifest and its implementation is served by
 * `@libredb/provider-sdk/testing`'s `serve`, so every call crosses as the contract's frames and every answer is read
 * by the SDK's own checks, the ones Studio's host core reads a package's answers with. The real adapter, the real
 * read loop, the real object surface and the real monitoring mappings run; only the broker is fake. The fake is the
 * recorded library of tests/helpers/kafka-fixtures.ts, injected through the implementation's client factory, so every
 * call reaches `@platformatic/kafka`'s shape and is answered from what that library answered against a live broker:
 * the compose `kafka` service, `apache/kafka:4.3.1`, as tests/fixtures/kafka/README.md lists the captures.
 *
 * A Kafka failure is thrown as the SDK's `providerError` value of its kind, holding the sentence the legacy provider
 * answered; the memory transport hands a thrown value over by reference, so these tests read both the sentence and the
 * record under `PROVIDER_ERROR_KEY`, as Studio's core reads it.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  type CallContext,
  CallRefusalError,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { KafkaError, type KafkaReadClient } from "../../src/client";
import { createPlatformaticClient } from "../../src/platformatic-client";
import { kafkaProviderImpl } from "../../src/provider";
import { KAFKA_CELL_LIMIT } from "../../src/read";
import { KAFKA_RESULT_FIELDS } from "../../src/results";
import { KAFKA_TOPIC_COLUMNS } from "../../src/objects";
import { kafkaFixture, recordedLib } from "../helpers/kafka-fixtures";

type Answer = (...args: unknown[]) => unknown;
type LibMetadata = {
  id: string;
  controllerId: number;
  topics: Map<string, { id: string; partitions: unknown[] }>;
  brokers: Map<number, { host: string; port: number; rack: string | null }>;
};
type LibConfigResource = { resourceType: number; resourceName: string; configs: unknown[] };

const ALL = kafkaFixture<LibMetadata>("metadata-all");
const TOPIC_BY_ID = new Map([...ALL.topics].map(([name, topic]) => [topic.id, name]));
/** ConfigResourceTypes.BROKER in the protocol. */
const BROKER_RESOURCE = 4;

/** A captured failure as the library threw it: an Error carrying the capture's code, errors and cause. */
const libError = (fixture: string) => {
  const captured = kafkaFixture<Record<string, unknown>>(fixture);
  return Object.assign(new Error(String(captured.message)), captured);
};
/** The first argument of every recorded call of one library method. */
const argsOf = (calls: Array<[string, unknown[]]>, name: string) =>
  calls.filter(([called]) => called === name).map(([, args]) => args[0]);
const closesOf = (calls: Array<[string, unknown[]]>) =>
  calls
    .map(([name]) => name)
    .filter((name) => name.endsWith(".close"))
    .sort();

/** The captured cluster, cut to the topics a Metadata request names; a name the cluster lacks fails as the library fails. */
function metadataFor(request: unknown): LibMetadata {
  const wanted = (request as { topics: string[] }).topics;
  if (wanted.some((name) => !ALL.topics.has(name))) throw libError("error-unknown-topic");
  return { ...ALL, topics: new Map([...ALL.topics].filter(([name]) => wanted.includes(name))) };
}

/** The captured ListOffsets answer for the topic asked, at the earliest (-2) or latest (-1) sentinel. */
function offsetsFor(request: unknown) {
  const { topics, timestamp } = request as { topics: string[]; timestamp: bigint };
  const at = timestamp === BigInt(-2) ? "earliest" : "latest";
  return kafkaFixture(topics[0] === "orders" ? `offsets-${at}` : `offsets-${at}-${topics[0]}`);
}

/** Which captured fetch answers a fetch, by the topic id, partition and offset the adapter sent. */
function fetchAnswerFor(topics: unknown): unknown {
  const [asked] = topics as Array<{ topicId: string; partitions: Array<{ partition: number; fetchOffset: bigint }> }>;
  const name = TOPIC_BY_ID.get(asked.topicId);
  const { partition, fetchOffset } = asked.partitions[0];
  if (name === "orders" && partition === 1 && fetchOffset === BigInt(5)) return kafkaFixture("fetch-orders-p1-o5");
  return kafkaFixture(`fetch-${name}`);
}

/** How the captured broker answers each library call, as a broker answers the request the call carries. */
const BROKER_ANSWERS: Readonly<Record<string, Answer>> = {
  "admin.metadata": metadataFor,
  "admin.listTopics": () => kafkaFixture("list-topics"),
  // Topic orders and broker 1 were captured; any other answers that capture under its own name.
  "admin.describeConfigs": (request) => {
    const [resource] = (request as { resources: Array<{ resourceType: number; resourceName: string }> }).resources;
    const captured = resource.resourceType === BROKER_RESOURCE ? "configs-broker-1" : "configs-topic-orders";
    const answer = kafkaFixture<LibConfigResource[]>(captured);
    for (const entry of answer) entry.resourceName = resource.resourceName;
    return answer;
  },
  // The capture of a request that named orders alone: every size read here is orders' 5,503 bytes.
  "admin.describeLogDirs": () => kafkaFixture("log-dirs"),
  // Only lag-classic's description was captured; another classic group answers its shape under its own id.
  "admin.describeGroups": (request) => {
    const [group] = kafkaFixture<Map<string, Record<string, unknown>>>("describe-groups-classic").values();
    return new Map((request as { groups: string[] }).groups.map((id) => [id, { ...group, id }]));
  },
  "consumer.listOffsets": offsetsFor,
  // The library's positional arguments: the topics are at index 7.
  fetchV13: (...args) => fetchAnswerFor(args[7]),
};

/** One client, as the library builds it: one Admin, one Consumer and one fetch pool. */
const LIBRARY_CLIENTS = ["Admin", "Consumer", "ConnectionPool"];

const POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function openContext(change: Partial<OpenContext> = {}): OpenContext {
  return {
    ...callContext(),
    engine: "kafka",
    connectionId: crypto.randomUUID(),
    connection: { host: "localhost", port: 9092 },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: POLICY,
    ...change,
  };
}

/**
 * The package's record over the captured broker, served through the SDK's transport, with every client it built. With
 * `clientCalls`, each client method but `close` the record calls is named there, in order, before it runs.
 */
function served(overrides: Record<string, Answer> = {}, clientCalls?: string[]) {
  const recorded = recordedLib({ ...BROKER_ANSWERS, ...overrides });
  const created: KafkaReadClient[] = [];
  const record = defineProvider(
    manifest,
    kafkaProviderImpl(async (options) => {
      const client = createPlatformaticClient(options, recorded.lib);
      created.push(client);
      if (clientCalls === undefined) return client;
      const methods = Object.entries(client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>);
      return Object.fromEntries(
        methods.map(([name, method]) => [
          name,
          (...args: unknown[]) => {
            if (name !== "close") clientCalls.push(name);
            return method(...args);
          },
        ]),
      ) as unknown as KafkaReadClient;
    }),
  );
  return { provider: serve(record), recorded, created };
}

async function opened(overrides: Record<string, Answer> = {}, clientCalls?: string[]) {
  const setup = served(overrides, clientCalls);
  const { handle } = await setup.provider.open(openContext());
  return { ...setup, handle };
}

/** Every row of an execute answer's one result, drained with the host's row measure, as objects keyed by column. */
async function rowsOf(answer: ExecuteAnswer): Promise<Record<string, unknown>[]> {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const rows: (readonly unknown[])[] = [];
  for (;;) {
    const batch = await result.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
    rows.push(...batch.rows);
    if (batch.done) break;
  }
  await result.close();
  const names = result.columns.map((column) => column.name);
  return rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]])));
}

async function execute(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return provider.console.execute(handle, { statement, page: { limit: 501, offset: 0 } }, callContext());
}

/** The provider error record a thrown value carries: the own property under the SDK's key, as Studio's core reads it. */
function recordOf(error: unknown): unknown {
  expect(error).toBeInstanceOf(Error);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** What a call rejected with: its sentence and its provider error record. */
async function rejectionOf(call: Promise<unknown>): Promise<{ message: string; record: unknown }> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(Error);
  return { message: (error as Error).message, record: recordOf(error) };
}

/** The sentence of what a call rejected with. */
async function refusalOf(call: Promise<unknown>): Promise<string> {
  return (await rejectionOf(call)).message;
}

describe("the package's record", () => {
  test("the package's record answers each read the legacy provider answered, through the SDK's checks", async () => {
    const { provider, handle } = await opened();
    const answer = await execute(provider, handle, '{"topic":"orders","partition":1,"from":{"offset":5},"limit":2}');
    expect(answer.results[0]?.columns.map((column) => column.name)).toEqual([...KAFKA_RESULT_FIELDS]);
    const rows = await rowsOf(answer);
    expect(rows.map((row) => [row.partition, row.offset])).toEqual([
      [1, "5"],
      [1, "6"],
    ]);
    expect(rows[0]).toMatchObject({
      key: "key-0",
      key_encoding: "text",
      value: { id: 25, country: "DE", note: "ü ö 日本" },
      value_encoding: "json",
      headers: { trace: ["t1", "u1"], h1: "v25" },
    });
    expect(answer).toMatchObject({ warnings: [], pageApplied: false, boundApplied: true });
    const tree = provider.objects?.tree;
    const source = provider.objects?.source;
    const panel = provider.monitoring?.panel;
    if (tree === undefined || source === undefined || panel === undefined) throw new Error("a facet is not served");
    const listed = await tree(handle, { action: "list", container: [], kind: "topic" }, callContext());
    expect("objects" in listed && listed.objects.map((object) => object.name)).toContain("orders");
    const document = await source(handle, { path: ["orders"], kind: "topic" }, callContext());
    expect(document.parts.map((part) => part.id)).toEqual(["partitions", "configs"]);
    expect(await panel(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: { version: "N/A", tableCount: ALL.topics.size },
    });
    expect(await provider.health(handle, callContext())).toEqual({
      databaseSize: "5.37 KB on disk, all replicas, internal topics excluded",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
    await provider.close(handle, callContext());
  });
});

describe("open and close", () => {
  test("an open builds one client from the open context and proves the broker answers with one forced metadata read", async () => {
    const { recorded, created } = await opened();
    expect(created).toHaveLength(1);
    expect(recorded.constructed.map(([name]) => name)).toEqual(LIBRARY_CLIENTS);
    const [admin] = recorded.constructed.filter(([name]) => name === "Admin").map(([, options]) => options);
    expect(admin).toMatchObject({ clientId: "libredb-studio", bootstrapBrokers: [{ host: "localhost", port: 9092 }] });
    // The client's connect and request timeouts are the open's time left, which its deadline bounds.
    const { connectTimeout, requestTimeout } = admin as { connectTimeout: number; requestTimeout: number };
    expect(connectTimeout).toBe(requestTimeout);
    expect(connectTimeout).toBeGreaterThan(0);
    expect(connectTimeout).toBeLessThanOrEqual(60_000);
    expect(recorded.calls.map(([name]) => name)).toEqual(["admin.metadata"]);
    expect(argsOf(recorded.calls, "admin.metadata")).toEqual([
      { topics: [], autocreateTopics: false, forceUpdate: true },
    ]);
  });

  test("a SASL mechanism without TLS, and a credential SASL cannot carry, are refused before any client exists", async () => {
    const { provider, created, recorded } = served();
    const password = crypto.randomUUID();
    const clear = await rejectionOf(
      provider.open(
        openContext({ connection: { host: "localhost", port: 9092, saslMechanism: "PLAIN", user: "u", password } }),
      ),
    );
    expect(clear.record).toEqual({ kind: "config" });
    expect(clear.message).toBe(
      "PLAIN requires TLS: without it the credential or the session travels in the clear. Turn TLS on for this connection",
    );
    const broken = await rejectionOf(
      provider.open(
        openContext({
          connection: { host: "localhost", port: 9092, saslMechanism: "PLAIN", user: "u", password: `${password}\n` },
          tls: { mode: "verify-full" },
        }),
      ),
    );
    expect(broken.record).toEqual({ kind: "config" });
    expect(broken.message).toBe("The password contains a line break or NUL, which SASL cannot carry; nothing was sent");
    expect(broken.message).not.toContain(password);
    expect(created).toEqual([]);
    expect(recorded.calls).toEqual([]);
  });

  test("an open with no time left is refused as the timeout kind before any client exists", async () => {
    // Called on the implementation itself: the SDK's transport refuses a call whose deadline has passed before it
    // reaches the provider, so only a deadline that passes between the host's check and the open reaches this refusal.
    const created: KafkaReadClient[] = [];
    const impl = kafkaProviderImpl(async (options) => {
      const client = createPlatformaticClient(options, recordedLib(BROKER_ANSWERS).lib);
      created.push(client);
      return client;
    });
    const refusal = await rejectionOf(impl.open(openContext({ deadline: Date.now() - 1 })));
    expect(refusal).toEqual({
      message: "The open's deadline passed before the Kafka client was built, so no broker was reached",
      record: { kind: "timeout" },
    });
    expect(created).toEqual([]);
  });

  test("a client factory's Kafka failure answers its kind, and any other failure of it surfaces as itself", async () => {
    const refusal = new KafkaError("invalid-config", "The client options were refused");
    const defect = new TypeError("a defect of the factory's own");
    let asked = 0;
    const failing = (failure: Error) =>
      serve(
        defineProvider(
          manifest,
          kafkaProviderImpl(async () => {
            asked++;
            throw failure;
          }),
        ),
      );
    expect(await rejectionOf(failing(refusal).open(openContext()))).toEqual({
      message: "The client options were refused",
      record: { kind: "config" },
    });
    expect(
      await failing(defect)
        .open(openContext())
        .catch((thrown: unknown) => thrown),
    ).toBe(defect);
    expect(asked).toBe(2);
  });

  test("an open whose forced read fails closes the client it built and fails with the broker's failure", async () => {
    const { provider, recorded, created } = served({
      "admin.metadata": () => {
        throw libError("error-connection-closed");
      },
    });
    const error = await provider.open(openContext()).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("The broker could not be reached");
    expect(recordOf(error)).toEqual({ kind: "connection" });
    expect((error as Error).cause).toBeUndefined();
    expect(created).toHaveLength(1);
    expect(closesOf(recorded.calls)).toEqual(["admin.close", "consumer.close", "pool.close"]);
  });

  test("a close that fails after a failed open is the open failure's cause, never thrown over it", async () => {
    const { provider } = served({
      "admin.metadata": () => {
        throw libError("error-connection-closed");
      },
      "admin.close": () => {
        throw new Error("close refused");
      },
    });
    const error = (await provider.open(openContext()).catch((thrown: unknown) => thrown)) as Error;
    expect(error.message).toContain("The broker could not be reached");
    expect(recordOf(error)).toEqual({ kind: "connection" });
    // The standard cause, as the Error constructor's cause option installs it.
    expect(Object.getOwnPropertyDescriptor(error, "cause")).toMatchObject({
      writable: true,
      enumerable: false,
      configurable: true,
    });
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe("close refused");
  });

  test("an open whose forced read is not answered by its deadline is a connect timeout, and the client it built is closed", async () => {
    let probeReached!: () => void;
    const reached = new Promise<void>((resolve) => {
      probeReached = resolve;
    });
    const { provider, recorded } = served({
      "admin.metadata": () => {
        probeReached();
        return new Promise(() => {});
      },
    });
    const controller = new AbortController();
    const opening = provider.open(openContext({ signal: controller.signal })).catch((thrown: unknown) => thrown);
    await reached;
    controller.abort(new Error("the open's deadline passed"));
    const error = (await opening) as Error;
    expect(error.message).toBe("The broker could not be reached (connect-timeout)");
    expect(recordOf(error)).toEqual({ kind: "connection" });
    expect(closesOf(recorded.calls)).toEqual(["admin.close", "consumer.close", "pool.close"]);
  });

  test("an open handed a statement timeout bounds its client's connect and requests and its forced read by it, never past the deadline, and the session keeps it as its request timeout", async () => {
    const statementTimeoutMs = 1_000 + Math.floor(Math.random() * 30_000);
    const handed = served();
    await handed.provider.open(openContext({ statementTimeoutMs }));
    const [admin] = handed.recorded.constructed.filter(([name]) => name === "Admin").map(([, options]) => options);
    expect(admin).toMatchObject({ connectTimeout: statementTimeoutMs, requestTimeout: statementTimeoutMs });

    // A statement timeout longer than the time left: the deadline bounds the client.
    const longer = served();
    await longer.provider.open(openContext({ deadline: Date.now() + 20_000, statementTimeoutMs: 50_000 }));
    const [bounded] = longer.recorded.constructed.filter(([name]) => name === "Admin").map(([, options]) => options);
    expect((bounded as { connectTimeout: number }).connectTimeout).toBeLessThanOrEqual(20_000);

    // A forced read the broker never answers ends at the statement timeout, with the signal never aborted, and the
    // client it built is closed.
    const silent = served({ "admin.metadata": () => new Promise(() => {}) });
    const error = (await silent.provider
      .open(openContext({ statementTimeoutMs: 1 }))
      .catch((thrown: unknown) => thrown)) as Error;
    expect(error.message).toBe("The broker could not be reached (connect-timeout)");
    expect(recordOf(error)).toEqual({ kind: "connection" });
    expect(closesOf(silent.recorded.calls)).toEqual(["admin.close", "consumer.close", "pool.close"]);
  });

  test("close closes both clients and the fetch pool, and builds nothing", async () => {
    const { provider, handle, recorded, created } = await opened();
    await provider.close(handle, callContext());
    expect(closesOf(recorded.calls)).toEqual(["admin.close", "consumer.close", "pool.close"]);
    expect(created).toHaveLength(1);
  });

  test.each([true, false])(
    "an open under a read-only policy answers a session whose source and panels are not offered, and the provider is not called for them (sendsStatements %p)",
    async (sendsStatements) => {
      const { provider, recorded, created } = served();
      const opened = await provider.open(openContext({ policy: { ...POLICY, readOnly: true, sendsStatements } }));
      expect(created).toHaveLength(1);
      expect(opened.refine).toEqual({
        calls: { objects: { source: "not-offered" }, monitoring: { panel: "not-offered" } },
      });
      const sent = recorded.calls.length;
      const source = provider.objects?.source;
      const panel = provider.monitoring?.panel;
      if (source === undefined || panel === undefined) throw new Error("a facet is not served");
      const refusals = await Promise.all(
        [
          source(opened.handle, { path: ["orders"], kind: "topic" }, callContext()),
          panel(opened.handle, { panel: "overview" }, callContext()),
          panel(opened.handle, { panel: "storage" }, callContext()),
        ].map((call) =>
          call.then(
            () => undefined,
            (thrown: unknown) => thrown,
          ),
        ),
      );
      for (const error of refusals) {
        expect(error).toBeInstanceOf(CallRefusalError);
        expect((error as CallRefusalError).refusals.map((refusal) => refusal.rule)).toEqual(["facet-not-offered"]);
      }
      expect(recorded.calls).toHaveLength(sent);
    },
  );

  test("the agent-mode refinement is frozen to its depth: a write to any object in it throws, and the next open answers it unchanged", async () => {
    // Called on the implementation itself: a refinement crosses the SDK's transport as a frame, a copy, so only the
    // implementation's own answer shows whether one open can change what the next answers.
    const impl = kafkaProviderImpl(async (options) =>
      createPlatformaticClient(options, recordedLib(BROKER_ANSWERS).lib),
    );
    const agentPolicy = { policy: { ...POLICY, readOnly: true, sendsStatements: true } };
    const first = await impl.open(openContext(agentPolicy));
    const refine = first.refine;
    if (refine?.calls?.objects === undefined || refine.calls.monitoring === undefined) {
      throw new Error("the agent-mode open answered no refinement of the objects and monitoring calls");
    }
    for (const part of [refine, refine.calls, refine.calls.objects, refine.calls.monitoring]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
    const objectsRefinement = refine.calls.objects as { source?: string };
    const monitoringRefinement = refine.calls.monitoring as { panel?: string };
    // A test module is an ES module, so it runs in strict mode, where a write to a frozen object throws.
    expect(() => {
      objectsRefinement.source = "offered";
    }).toThrow(TypeError);
    expect(() => {
      monitoringRefinement.panel = "offered";
    }).toThrow(TypeError);
    const second = await impl.open(openContext(agentPolicy));
    expect(second.refine).toEqual({
      calls: { objects: { source: "not-offered" }, monitoring: { panel: "not-offered" } },
    });
  });

  test("an open under the editor's policy answers no refinement", async () => {
    const { provider } = served();
    expect((await provider.open(openContext())).refine).toBeUndefined();
  });

  test("the egress decision changes nothing: a context that blocks private hosts opens a private broker address", async () => {
    const { provider, recorded } = served();
    await provider.open(
      openContext({
        connection: { host: "10.0.0.5", port: 9092 },
        egress: { blocksPrivateHosts: true, source: "set" },
      }),
    );
    const [admin] = recorded.constructed.filter(([name]) => name === "Admin").map(([, options]) => options);
    expect(admin).toMatchObject({ bootstrapBrokers: [{ host: "10.0.0.5", port: 9092 }] });
  });
});

describe("the editor's read", () => {
  test("each from form reads its rows: an offset, the earliest record, and the latest by default", async () => {
    const { provider, handle } = await opened();
    const earliest = await rowsOf(
      await execute(provider, handle, '{"topic":"codec-gzip","from":"earliest","limit":1}'),
    );
    expect(earliest.map((row) => row.value)).toEqual([{ n: 1, codec: "gzip" }]);
    const latest = await rowsOf(await execute(provider, handle, '{"topic":"codec-gzip","limit":1}'));
    expect(latest.map((row) => row.value)).toEqual([{ n: 20, codec: "gzip" }]);
  });

  test("a read the limit does not cut answers every record with no bound applied, up to Kafka's own 500", async () => {
    const { provider, handle } = await opened();
    const answer = await execute(provider, handle, '{"topic":"codec-gzip","from":"earliest","limit":500}');
    expect((await rowsOf(answer)).map((row) => (row.value as { n: number }).n)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    expect("boundApplied" in answer).toBe(false);
    // The host sends its page one row past the route's; the request's own limit is held to 500 all the same.
    expect(await refusalOf(execute(provider, handle, '{"topic":"codec-gzip","limit":501}'))).toBe(
      '"limit" must be a whole number from 1 to 500',
    );
  });

  test("the 900 KB record is cut to the cell limit, with a warning naming the limit and a bound applied", async () => {
    const { provider, handle } = await opened();
    const answer = await execute(provider, handle, '{"topic":"big","from":"earliest","limit":1}');
    const rows = await rowsOf(answer);
    expect(rows).toHaveLength(1);
    expect(String((rows[0] as Record<string, unknown>).value)).toHaveLength(KAFKA_CELL_LIMIT);
    expect(answer.boundApplied).toBe(true);
    expect(answer.warnings).toEqual([
      { message: `1 cell(s) were cut at ${KAFKA_CELL_LIMIT.toLocaleString("en-US")} characters` },
    ]);
  });

  test("refusals: empty text first, an unknown key, a missing topic and an offset outside the range, in legacy's words", async () => {
    const { provider, handle, recorded } = await opened();
    const sent = recorded.calls.length;
    expect(await rejectionOf(execute(provider, handle, "  \n "))).toEqual({
      message: 'The editor is empty: write a read request such as {"topic": "orders"}',
      record: { kind: "query" },
    });
    const unknownKey = await rejectionOf(execute(provider, handle, '{"topic":"orders","offset":5}'));
    expect(unknownKey.message).toContain('"offset"');
    expect(unknownKey.record).toEqual({ kind: "query" });
    expect(recorded.calls).toHaveLength(sent);
    expect(await rejectionOf(execute(provider, handle, '{"topic":"ghost"}'))).toMatchObject({
      message: "The topic does not exist",
      record: { kind: "query" },
    });
    expect(
      await rejectionOf(execute(provider, handle, '{"topic":"orders","partition":1,"from":{"offset":1000}}')),
    ).toEqual({
      message:
        "Offset 1000 is outside partition 1's readable range, 0 to its last stable offset 12, the end a read-committed read reaches",
      record: { kind: "query" },
    });
  });

  test("a fetch the broker refuses as out of range answers the query kind with the broker's error name as its engine code", async () => {
    const { provider, handle } = await opened({
      fetchV13: () => {
        throw libError("error-offset-out-of-range");
      },
    });
    const refusal = await rejectionOf(
      execute(provider, handle, '{"topic":"orders","partition":1,"from":{"offset":5}}'),
    );
    expect(refusal.message).toStartWith("The broker refused the fetch at offset 5 of partition 1 as out of range");
    expect(refusal.record).toEqual({ kind: "query", engineCode: "OFFSET_OUT_OF_RANGE" });
  });
});

describe("the object tree and sources", () => {
  test("the tree answers no container, each kind's count and listing, a topic's columns and a batch with its truncation", async () => {
    const { provider, handle } = await opened();
    const tree = provider.objects?.tree;
    if (tree === undefined) throw new Error("the tree is not served");
    expect(await tree(handle, { action: "containers" }, callContext())).toEqual({ containers: [] });
    const counted = await tree(handle, { action: "count", container: [] }, callContext());
    expect(counted).toEqual({
      counts: { topic: { count: 10 }, consumer_group: expect.any(Object), broker: { count: 1 } },
    });
    const brokers = await tree(handle, { action: "list", container: [], kind: "broker" }, callContext());
    expect(brokers).toEqual({ objects: [{ path: ["1"], name: "1 localhost:9092", kind: "broker" }] });
    expect(await tree(handle, { action: "describe", path: ["codec-gzip"], kind: "topic" }, callContext())).toEqual({
      detail: { path: ["codec-gzip"], columns: [...KAFKA_TOPIC_COLUMNS], indexes: [], foreignKeys: [] },
    });
    expect(
      await tree(handle, { action: "describeMany", container: [], kind: "topic", limit: 2 }, callContext()),
    ).toMatchObject({
      details: [{ path: ["big"] }, { path: ["bytes"] }],
      truncated: { limit: 2, reason: "the bulk column read was bounded at 2 objects by its caller" },
    });
    expect(
      await rejectionOf(tree(handle, { action: "describe", path: ["ghost"], kind: "topic" }, callContext())),
    ).toMatchObject({ message: "The topic does not exist", record: { kind: "query" } });
  });

  test("the source answers each kind's document: a topic, a consumer group and a broker", async () => {
    const { provider, handle } = await opened();
    const source = provider.objects?.source;
    if (source === undefined) throw new Error("the source is not served");
    const topic = await source(handle, { path: ["orders"], kind: "topic" }, callContext());
    expect(topic.parts.map((part) => part.label)).toEqual([
      "Partitions (offset span is latest minus earliest, not a message count)",
      "Configs that differ from the default",
    ]);
    const group = await source(handle, { path: ["lag-classic"], kind: "consumer_group" }, callContext());
    expect(group.parts.map((part) => part.id)).toEqual(["group", "offsets"]);
    const broker = await source(handle, { path: ["1"], kind: "broker" }, callContext());
    expect(broker.parts.map((part) => part.label)).toEqual(["Broker configs"]);
    expect(await rejectionOf(source(handle, { path: ["7"], kind: "broker" }, callContext()))).toEqual({
      message: 'Broker "7" does not exist',
      record: { kind: "query" },
    });
  });
});

describe("monitoring", () => {
  const clusterRefusal: Answer = () => {
    throw libError("error-cluster-authorization");
  };

  test("the panel answers the overview and storage panels from the forced read, the configs and the log dirs", async () => {
    const { provider, handle } = await opened();
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panel is not served");
    expect(await panel(handle, { panel: "overview" }, callContext())).toEqual({
      overview: {
        version: "N/A",
        uptime: "N/A",
        maxConnections: 2147483647,
        databaseSize: "5.37 KB on disk, all replicas, internal topics excluded",
        databaseSizeBytes: 5503,
        tableCount: ALL.topics.size,
        indexCount: 0,
      },
    });
    expect(await panel(handle, { panel: "storage" }, callContext())).toEqual({
      storage: [
        {
          name: "broker 1: /tmp/kafka-logs",
          location: "/tmp/kafka-logs",
          size: "5.37 KB",
          sizeBytes: 5503,
          usagePercent: 79,
        },
      ],
    });
  });

  test("with the log directories refused, the panels and health answer N/A and no rows, and fail on no other refusal", async () => {
    const { provider, handle } = await opened({
      "admin.describeConfigs": clusterRefusal,
      "admin.describeLogDirs": clusterRefusal,
    });
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panel is not served");
    expect(await panel(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: { databaseSize: "N/A", maxConnections: 0 },
    });
    expect(await panel(handle, { panel: "storage" }, callContext())).toEqual({ storage: [] });
    expect(await provider.health(handle, callContext())).toMatchObject({ databaseSize: "N/A" });
  });

  test("health reads the brokers forced, then the log dirs, and no broker config", async () => {
    const { provider, handle, recorded } = await opened();
    const sent = recorded.calls.length;
    await provider.health(handle, callContext());
    expect(recorded.calls[sent]).toEqual([
      "admin.metadata",
      [{ topics: [], autocreateTopics: false, forceUpdate: true }],
    ]);
    expect(argsOf(recorded.calls, "admin.describeConfigs")).toEqual([]);
    expect(argsOf(recorded.calls, "admin.describeLogDirs")).toHaveLength(1);
  });
});

describe("the call's signal", () => {
  /** The library calls a held session holds open, each answered as the captured broker answers it once released. */
  const HELD = Object.keys(BROKER_ANSWERS);

  /**
   * An opened session whose library calls in `HELD` are held open once `hold()` is called: each held call waits until
   * `release()`, then answers as the captured broker does. `reached` settles when the first held call arrives, and
   * `clientCalls` names every client method the record called.
   */
  async function heldSession() {
    const clientCalls: string[] = [];
    let holding = false;
    const waiting: Array<() => void> = [];
    let reachedFirst!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedFirst = resolve;
    });
    const overrides = Object.fromEntries(
      HELD.map((name) => [
        name,
        async (...args: unknown[]) => {
          if (holding) {
            reachedFirst();
            await new Promise<void>((resolve) => waiting.push(resolve));
          }
          return (BROKER_ANSWERS[name] as Answer)(...args);
        },
      ]),
    );
    const setup = await opened(overrides, clientCalls);
    return {
      ...setup,
      clientCalls,
      reached,
      hold: () => {
        holding = true;
      },
      release: () => {
        holding = false;
        for (const resolve of waiting.splice(0)) resolve();
      },
    };
  }

  type SignalCall = (
    provider: ProviderImpl<ServedHandle>,
    handle: ServedHandle,
    ctx: CallContext,
  ) => Promise<unknown> | undefined;

  const calls: Array<[string, SignalCall]> = [
    [
      "execute",
      (provider, handle, ctx) =>
        provider.console.execute(handle, { statement: '{"topic":"orders"}', page: { limit: 501, offset: 0 } }, ctx),
    ],
    [
      "tree count",
      (provider, handle, ctx) => provider.objects?.tree?.(handle, { action: "count", container: [] }, ctx),
    ],
    [
      "tree list",
      (provider, handle, ctx) =>
        provider.objects?.tree?.(handle, { action: "list", container: [], kind: "topic" }, ctx),
    ],
    [
      "tree describe",
      (provider, handle, ctx) =>
        provider.objects?.tree?.(handle, { action: "describe", path: ["orders"], kind: "topic" }, ctx),
    ],
    [
      "tree describeMany",
      (provider, handle, ctx) =>
        provider.objects?.tree?.(handle, { action: "describeMany", container: [], kind: "topic", limit: 5 }, ctx),
    ],
    ["source", (provider, handle, ctx) => provider.objects?.source?.(handle, { path: ["orders"], kind: "topic" }, ctx)],
    ["the overview panel", (provider, handle, ctx) => provider.monitoring?.panel?.(handle, { panel: "overview" }, ctx)],
    ["the storage panel", (provider, handle, ctx) => provider.monitoring?.panel?.(handle, { panel: "storage" }, ctx)],
    ["health", (provider, handle, ctx) => provider.health(handle, ctx)],
  ];

  test.each(calls)(
    "%s stops at its call's signal: it rejects as the timeout kind and calls no client method after the abort",
    async (_label, call) => {
      const session = await heldSession();
      const controller = new AbortController();
      session.hold();
      const pending = call(session.provider, session.handle, { ...callContext(), signal: controller.signal });
      if (pending === undefined) throw new Error("the call is not served");
      const settled = pending.then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error }),
      );
      await session.reached;
      controller.abort(new Error("the call's deadline passed"));
      const calledBeforeAbort = session.clientCalls.length;
      session.release();
      const outcome = await settled;
      expect("error" in outcome).toBe(true);
      const error = (outcome as { error: unknown }).error;
      expect((error as Error).message).toBe("The read ran past its time limit and was stopped");
      expect(recordOf(error)).toEqual({ kind: "timeout" });
      // The released calls settle and the operation runs on; one macrotask later it has called no client method more.
      // A client method in flight at the abort may still finish the requests it is made of: the library offers no way
      // to stop one, so that request settles within the client's request timeout and its answer is dropped.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(session.clientCalls.slice(calledBeforeAbort)).toEqual([]);
    },
  );
});

/** The lag rows of a group's source: its second part, the committed offsets, as JSON. */
async function lagRows(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, group: string) {
  const source = provider.objects?.source;
  if (source === undefined) throw new Error("the source is not served");
  const document = await source(handle, { path: [group], kind: "consumer_group" }, callContext());
  const part = document.parts[1] as { text: string };
  return JSON.parse(part.text) as Array<{
    topic: string;
    partition: number;
    committedOffset: string | null;
    latestOffset?: string | null;
    lag: string | null;
    note?: string;
  }>;
}

describe("reads over captured payloads", () => {
  test.each(["gzip", "snappy", "lz4", "zstd"])("reads the %s topic from its captured batch", async (codec) => {
    const { provider, handle } = await opened();
    const rows = await rowsOf(
      await execute(provider, handle, `{"topic":"codec-${codec}","from":"earliest","limit":1}`),
    );
    expect(rows.map((row) => row.value)).toEqual([{ n: 1, codec }]);
  });

  test("a non-UTF-8 value is base64 and the framed value is labelled confluent", async () => {
    const { provider, handle } = await opened();
    const rows = await rowsOf(await execute(provider, handle, '{"topic":"bytes","from":"earliest","limit":5}'));
    expect(rows.map((row) => [row.value_encoding, row.value])).toEqual([
      ["confluent", "schema id 42, not decoded"],
      ["base64", "//4AAQ== (4 bytes)"],
    ]);
  });

  test("a transactional topic reads its committed records only, and no transaction marker is a row", async () => {
    const { provider, handle } = await opened();
    const rows = await rowsOf(await execute(provider, handle, '{"topic":"txn","from":"earliest","limit":50}'));
    expect(rows.map((row) => [row.offset, row.value])).toEqual([
      ["0", { txn: "committed", n: 1 }],
      ["1", { txn: "committed", n: 2 }],
    ]);
  });

  test("a LogAppendTime topic's rows carry the broker's append time, the batch's maxTimestamp", async () => {
    const { provider, handle } = await opened();
    type Batch = { maxTimestamp: bigint; firstTimestamp: bigint; records: Array<{ timestampDelta: bigint }> };
    const [batch] = kafkaFixture<{ responses: Array<{ partitions: Array<{ records: Batch[] }> }> }>("fetch-ts-append")
      .responses[0].partitions[0].records;
    const rows = await rowsOf(await execute(provider, handle, '{"topic":"ts-append","from":"earliest"}'));
    const appended = new Date(Number(batch.maxTimestamp)).toISOString();
    expect(rows.map((row) => row.timestamp)).toEqual([appended, appended]);
    // The control: the producer's own clock, which the records' deltas keep, is another instant.
    expect(new Date(Number(batch.firstTimestamp + batch.records[0].timestampDelta)).toISOString()).not.toBe(appended);
  });

  test("a timestamp read starts each partition at the first offset at or after it", async () => {
    const { provider, handle, recorded } = await opened({
      "consumer.listOffsetsWithTimestamps": () =>
        new Map([["codec-gzip", new Map([[0, { offset: BigInt(4), timestamp: BigInt(1) }]])]]),
    });
    const rows = await rowsOf(
      await execute(provider, handle, '{"topic":"codec-gzip","from":{"timestamp":"2026-09-23T00:00:00Z"},"limit":1}'),
    );
    expect(rows.map((row) => [row.offset, row.value])).toEqual([["4", { n: 5, codec: "gzip" }]]);
    expect((argsOf(recorded.calls, "consumer.listOffsetsWithTimestamps")[0] as { timestamp: bigint }).timestamp).toBe(
      BigInt(Date.parse("2026-09-23T00:00:00Z")),
    );
  });

  test("an authorization failure from the broker answers the authentication kind", async () => {
    const { provider, handle } = await opened({
      fetchV13: () => {
        throw libError("error-authorization");
      },
    });
    expect(await rejectionOf(execute(provider, handle, '{"topic":"orders","from":"earliest"}'))).toEqual({
      message: "The broker denied access to this topic",
      record: { kind: "authentication", engineCode: "TOPIC_AUTHORIZATION_FAILED" },
    });
  });
});

describe("consumer group sources", () => {
  type Committed = Array<{
    groupId: string;
    topics: Array<{ name: string; partitions: Array<{ partitionIndex: number; committedOffset: bigint }> }>;
  }>;

  test("group sources carry lag equal to the high watermark minus the committed offset, for both protocols", async () => {
    const { provider, handle } = await opened();
    const latest = kafkaFixture<Map<string, bigint[]>>("offsets-latest").get("orders") ?? [];
    const committed = kafkaFixture<Committed>("committed-offsets");
    for (const group of ["lag-classic", "lag-kip848"]) {
      const orders = committed.find((entry) => entry.groupId === group)?.topics.find((t) => t.name === "orders");
      const expected = [...(orders?.partitions ?? [])]
        .sort((a, b) => a.partitionIndex - b.partitionIndex)
        .map((p) => (latest[p.partitionIndex] - p.committedOffset).toString());
      expect(expected).toHaveLength(3);
      // oxlint-disable-next-line no-await-in-loop -- one group's source at a time, each compared on its own
      const rows = await lagRows(provider, handle, group);
      expect(rows.filter((row) => row.topic === "orders").map((row) => row.lag)).toEqual(expected);
    }
  });

  test("a partition the group never committed on is a row with no lag, saying so (lag-partial)", async () => {
    const { provider, handle } = await opened();
    const rows = await lagRows(provider, handle, "lag-partial");
    expect(rows.find((row) => row.partition === 1)).toMatchObject({
      committedOffset: null,
      lag: null,
      note: "no committed offset",
    });
    expect(rows.find((row) => row.partition === 0)).toMatchObject({ committedOffset: "1", lag: "0" });
  });

  test.each([
    ["subscription", "issue1520-subscription", "describe-groups-classic-undecodable-subscription"],
    ["assignment", "issue1520-assignment", "describe-groups-classic-undecodable-assignment"],
  ] as const)(
    "a classic group whose member's %s the client could not decode is refused its whole description, naming the group, and no high watermark is read for it",
    async (_what, groupId, fixture) => {
      const { provider, handle, recorded } = await opened({
        "admin.listGroups": () =>
          new Map([[groupId, { id: groupId, state: "Stable", groupType: "classic", protocolType: "consumer" }]]),
        // The captured 2.13.0 answer: the one member before the bad one, and `error`.
        "admin.describeGroups": () => kafkaFixture(fixture),
        "admin.listConsumerGroupOffsets": () => [{ groupId, topics: [] }],
      });
      const sent = recorded.calls.length;
      const source = provider.objects?.source;
      if (source === undefined) throw new Error("the source is not served");
      const refusal = await rejectionOf(source(handle, { path: [groupId], kind: "consumer_group" }, callContext()));
      expect(refusal.record).toEqual({ kind: "query" });
      expect(refusal.message).toContain(JSON.stringify(groupId));
      expect(refusal.message).toMatch(/a member's subscription or assignment could not be decoded/);
      // The refusal is the package's own sentence: neither the library's message nor its cause reaches the caller.
      expect(refusal.message).not.toContain("Malformed consumer protocol");
      expect(refusal.message).not.toContain("Out of bounds");
      expect(argsOf(recorded.calls.slice(sent), "consumer.listOffsets")).toEqual([]);
    },
  );
});

describe("internal topics, never named to the broker", () => {
  const INTERNAL = ["__consumer_offsets", "__transaction_state", "__share_group_state"];
  const refusal = (name: string) =>
    `Topic ${JSON.stringify(name)} is internal to Kafka, and the client this provider uses drops internal topics from its metadata, so it is not readable here`;
  const SURFACES_NAMING_A_TOPIC: ReadonlyArray<
    readonly [string, (provider: ProviderImpl<ServedHandle>, handle: ServedHandle, name: string) => Promise<unknown>]
  > = [
    ["a read", (provider, handle, name) => execute(provider, handle, JSON.stringify({ topic: name }))],
    [
      "a topic's description",
      async (provider, handle, name) =>
        provider.objects?.tree?.(handle, { action: "describe", path: [name], kind: "topic" }, callContext()),
    ],
    [
      "a topic's source",
      async (provider, handle, name) =>
        provider.objects?.source?.(handle, { path: [name], kind: "topic" }, callContext()),
    ],
  ];

  test.each(INTERNAL.flatMap((name) => SURFACES_NAMING_A_TOPIC.map(([surface]) => [name, surface] as const)))(
    "%s: an internal topic is refused before any request names it, on %s",
    async (name, surface) => {
      const { provider, handle, recorded } = await opened();
      const sent = recorded.calls.length;
      const ask = SURFACES_NAMING_A_TOPIC.find(([named]) => named === surface)?.[1];
      if (ask === undefined) throw new Error(`no surface ${surface}`);
      expect(await rejectionOf(ask(provider, handle, name))).toEqual({
        message: refusal(name),
        record: { kind: "query" },
      });
      expect(recorded.calls.slice(sent)).toEqual([]);
    },
  );
});

describe("captured failures", () => {
  /**
   * The words and kind each captured failure reaches a caller in, end to end: the adapter's own sentence under the
   * error table's kind, never the client's message, which can carry a host and port. One row per capture, held to the
   * captures found by name, so a capture added later needs its row here. Each is thrown at a topic source's config
   * read, which is no fetch, so the two offset refusals name no range. An authorization refusal at that read is the
   * configs part's refusal, in the same words, and no error, so its row is that part.
   */
  const configsRefused = (unavailable: string) => ({
    id: "configs",
    label: "Configs that differ from the default",
    unavailable,
  });
  const CAPTURED_WORDS: Readonly<Record<string, unknown>> = {
    "error-authorization": configsRefused("The broker denied access to this topic"),
    "error-cluster-authorization": configsRefused("The broker denied access to this cluster"),
    "error-connect-timeout": {
      message:
        "The broker advertised 10.255.255.1:9092, which this server cannot reach; the cluster's advertised listeners must be reachable from where Studio runs",
      record: { kind: "connection" },
    },
    "error-connection-closed": {
      message: "The broker could not be reached (connection-lost)",
      record: { kind: "connection" },
    },
    "error-consumer-group-describe-mixed": {
      message: "The request to the broker failed (GROUP_ID_NOT_FOUND)",
      record: { kind: "query", engineCode: "GROUP_ID_NOT_FOUND" },
    },
    "error-leaderless-list-topics": {
      message: "A partition of the topic has no leader, and the topic cannot be read until every partition has one",
      record: { kind: "query", engineCode: "LEADER_NOT_AVAILABLE" },
    },
    "error-leaderless-metadata": {
      message: "A partition of the topic has no leader, and the topic cannot be read until every partition has one",
      record: { kind: "query", engineCode: "LEADER_NOT_AVAILABLE" },
    },
    "error-offset-out-of-range": {
      message: "The offset is outside the partition's range",
      record: { kind: "query", engineCode: "OFFSET_OUT_OF_RANGE" },
    },
    "error-refused": {
      message:
        "The broker advertised localhost:19099, which this server cannot reach; the cluster's advertised listeners must be reachable from where Studio runs",
      record: { kind: "connection" },
    },
    "error-request-timeout": { message: "The broker did not answer in time", record: { kind: "timeout" } },
    "error-requires-tls": {
      message: "The broker requires TLS: turn TLS on for this connection",
      record: { kind: "connection" },
    },
    "error-sasl": { message: "SASL authentication failed", record: { kind: "authentication" } },
    "error-tls-ca": {
      message: "The TLS handshake failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)",
      record: { kind: "connection" },
    },
    "error-tls-handshake": {
      message: "The TLS handshake failed: this port may not speak TLS",
      record: { kind: "connection" },
    },
    "error-topic-authorization": configsRefused("The broker denied access to this topic"),
    "error-unknown-topic": {
      message: "The topic does not exist",
      record: { kind: "query" },
    },
    // Redpanda closes the connection on a ConsumerGroupDescribe it does not offer.
    "redpanda-error-consumer-group-describe-mixed": {
      message: "The broker could not be reached (connection-lost)",
      record: { kind: "connection" },
    },
    "redpanda-error-offset-out-of-range": {
      message: "The offset is outside the partition's range",
      record: { kind: "query", engineCode: "OFFSET_OUT_OF_RANGE" },
    },
    "redpanda-error-unknown-topic": {
      message: "The topic does not exist",
      record: { kind: "query" },
    },
  };

  test("every captured failure reaches the caller as its kind and in the adapter's words, at a topic source's config read", async () => {
    const captures = readdirSync(join(import.meta.dir, "..", "fixtures", "kafka"))
      .filter((name) => /^(redpanda-)?error-.+\.json$/.test(name))
      .map((name) => name.replace(/\.json$/, ""))
      .sort();
    expect(Object.keys(CAPTURED_WORDS).sort()).toEqual(captures);
    const words = await Promise.all(
      captures.map(async (name) => {
        let armed = false;
        const { provider, handle } = await opened({
          "admin.describeConfigs": (request) => {
            if (armed) throw libError(name);
            return (BROKER_ANSWERS["admin.describeConfigs"] as Answer)(request);
          },
        });
        armed = true;
        const source = provider.objects?.source;
        if (source === undefined) throw new Error("the source is not served");
        const reading = source(handle, { path: ["orders"], kind: "topic" }, callContext());
        const document = await reading.catch(() => undefined);
        // A refusal there is the configs part's own answer, beside the partitions part.
        if (document !== undefined) return [name, document.parts[1]] as const;
        return [name, await rejectionOf(reading)] as const;
      }),
    );
    expect(Object.fromEntries(words)).toEqual(CAPTURED_WORDS);
  });
});

describe("write reach", () => {
  /** The library calls the adapter's API key set covers, as tests/unit/write-reach.test.ts maps them. */
  const READ_CALLS = new Set([
    "admin.metadata",
    "admin.listTopics",
    "admin.describeConfigs",
    "admin.listGroups",
    "admin.describeGroups",
    "admin.listConsumerGroupOffsets",
    "admin.describeLogDirs",
    "admin.findCoordinator",
    "admin.listApis",
    "consumer.listOffsets",
    "consumer.listOffsetsWithTimestamps",
    "connection.connect",
    "pool.get",
    "fetchV13",
    "consumerGroupDescribeV0",
    "admin.close",
    "consumer.close",
    "connection.close",
    "pool.close",
  ]);

  test.each([
    ["the editor's policy", POLICY],
    ["the editor's policy with writes refused", { ...POLICY, refuseWrites: true }],
    ["a read-only policy", { ...POLICY, readOnly: true }],
  ] as const)(
    "every surface of a session opened under %s reaches the broker through read calls alone",
    async (_label, policy) => {
      const { provider, recorded } = served();
      const { handle } = await provider.open(openContext({ policy }));
      const attempt = (call: Promise<unknown> | undefined): Promise<unknown> =>
        Promise.resolve(call).catch((error: unknown) => error);
      await attempt(execute(provider, handle, '{"topic":"orders","from":"earliest","limit":5}'));
      const tree = provider.objects?.tree;
      const source = provider.objects?.source;
      const panel = provider.monitoring?.panel;
      if (tree === undefined || source === undefined || panel === undefined) throw new Error("a facet is not served");
      await attempt(tree(handle, { action: "containers" }, callContext()));
      await attempt(tree(handle, { action: "count", container: [] }, callContext()));
      // Each kind's surfaces one after another, as a user opens them: a listing first, then what it lists.
      for (const kind of manifest.engines[0].objects.objectKinds.map((objectKind) => objectKind.id)) {
        // oxlint-disable-next-line no-await-in-loop -- each kind's describe and source read what its listing answered
        const listed = await attempt(tree(handle, { action: "list", container: [], kind }, callContext()));
        // oxlint-disable-next-line no-await-in-loop -- as above
        await attempt(tree(handle, { action: "describeMany", container: [], kind, limit: 5 }, callContext()));
        const first = (listed as { objects?: Array<{ path: readonly string[] }> }).objects?.[0];
        if (first !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await attempt(tree(handle, { action: "describe", path: first.path, kind }, callContext()));
          // oxlint-disable-next-line no-await-in-loop -- as above
          await attempt(source(handle, { path: first.path, kind }, callContext()));
        }
      }
      await attempt(provider.health(handle, callContext()));
      await attempt(panel(handle, { panel: "overview" }, callContext()));
      await attempt(panel(handle, { panel: "storage" }, callContext()));
      await provider.close(handle, callContext());
      // The control: the surfaces did reach the broker, over several read calls.
      expect(new Set(recorded.calls.map(([name]) => name)).size).toBeGreaterThan(policy.readOnly ? 2 : 10);
      for (const [name] of recorded.calls) expect({ name, read: READ_CALLS.has(name) }).toEqual({ name, read: true });
      for (const request of argsOf(recorded.calls, "admin.metadata")) {
        expect(request).toMatchObject({ autocreateTopics: false });
      }
    },
  );
});
