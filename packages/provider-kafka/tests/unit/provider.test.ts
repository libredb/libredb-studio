/**
 * Kafka's provider implementation at its own seam: the record's rules over whole domains.
 *
 * provider.ts composes and delegates, and each rule it owns is a rule over a whole domain: every failure a client call
 * can answer, every read a panel makes, every answer a module gives, every time an open has left. The integration test
 * (tests/integration/kafka-provider.test.ts) runs the record over the real adapter and the captured broker, so it
 * reaches only the failures the captures and the adapter make. This file tests the same rules where provider.ts meets
 * its one dependency, the `KafkaReadClient` its client factory builds, where each domain can be written out whole:
 * - every `KafkaErrorCategory`, listed from a Record that tsc holds to the union, and two failures that are not a
 *   refusal: a defect, and a defect that carries an authorization refusal's category without being a `KafkaError`;
 * - every call the record offers, classified, so a call added to the record fails the walk until it is placed;
 * - every step of the editor's read and every first read of each tree action and the source, failed once each, and
 *   every read each monitoring panel makes, failed alone and with the other read KM4 degrades on refused;
 * - what the record answers: the read's shaping over each outcome's parts, and objects.ts's and the monitoring
 *   mappings' own answers over the same reads, computed here by calling those modules over a twin of the fake client,
 *   since an answer crosses the SDK's frames as a copy and identity does not cross them.
 *
 * Every call goes through `serve` of `@libredb/provider-sdk/testing`, so each request and answer crosses as the
 * contract's frames and each answer is read by the SDK's checks; a thrown value crosses by reference, so a failure the
 * record does not translate is seen as the very value the fake threw. The fake client records every call and answers
 * frozen objects of this file's own, so a composition that writes to an answer in place throws (ES modules are strict).
 * No mock.module and no spy on a module: the one spy is on `Date.now`, restored after its test.
 *
 * Each failure is thrown once and then clears, and each failure is met both by a session that has answered nothing yet
 * and by one whose same call has just answered, so a composition that asks a failed read again, or answers an earlier
 * answer in place of the failure, answers where it should fail.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  type CallContext,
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
import {
  type KafkaBroker,
  type KafkaClusterMetadata,
  type KafkaConfigEntry,
  KafkaError,
  type KafkaErrorCategory,
  type KafkaGroupListing,
  type KafkaLogDir,
  type KafkaReadClient,
  type KafkaRecord,
  type KafkaTopicMetadata,
} from "../../src/client";
import { type KafkaConnectionOptions, kafkaConnectionOptions } from "../../src/connection-options";
import { failureDecision, thrownFailure } from "../../src/errors";
import * as monitoring from "../../src/monitoring";
import * as objects from "../../src/objects";
import { type KafkaClientFactory, kafkaProviderImpl } from "../../src/provider";
import { KAFKA_CELL_LIMIT, KAFKA_RESULT_BYTE_BUDGET, readMessages } from "../../src/read";
import { parseReadRequest } from "../../src/request";
import { toExecuteAnswer } from "../../src/results";

// ============================================================================
// The domains
// ============================================================================

/**
 * Every category the seam defines. A Record over the union, so tsc refuses this list when the union gains a category
 * it does not hold, or when it holds one the union lacks.
 */
const CATEGORIES = Object.keys({
  "invalid-request": true,
  "invalid-config": true,
  "unknown-topic": true,
  "unknown-object": true,
  "unreadable-topic": true,
  "offset-out-of-range": true,
  authorization: true,
  authentication: true,
  tls: true,
  network: true,
  "advertised-unreachable": true,
  timeout: true,
  "unsupported-broker": true,
  protocol: true,
} satisfies Record<KafkaErrorCategory, true>) as KafkaErrorCategory[];

type Failure = readonly [label: string, make: () => unknown];

/**
 * Every failure a client call can answer, each built fresh: a refusal of every category, carrying every detail a
 * refusal can carry, and the two that are not a refusal. Only the authorization refusal is the one KM4 degrades on.
 */
const FAILURES: readonly Failure[] = [
  ...CATEGORIES.map(
    (category): Failure => [
      `the ${category} refusal`,
      () =>
        new KafkaError(category, `the client's ${category} refusal`, {
          apiId: "SOME_API_ERROR",
          host: "broker-9.internal",
          port: 19092,
          nodeCode: "ESOME",
        }),
    ],
  ),
  ["a defect of the provider's own", () => new TypeError("a defect, not a refusal")],
  [
    "a defect that carries an authorization refusal's category",
    () => Object.assign(new Error("not a KafkaError"), { category: "authorization" }),
  ],
];

/** KM4's one degrading failure: an authorization refusal, and nothing merely shaped like one. */
const isAuthorizationRefusal = (failure: unknown) =>
  failure instanceof KafkaError && failure.category === "authorization";

/** Whether the call that meets a failure follows an answer of that same call on the same session. */
const ANSWERED_BEFORE = [false, true] as const;

// ============================================================================
// The client this file builds the record over
// ============================================================================

/**
 * Freezes a value and every object it holds, so a composition that writes to any part of an answer in place throws
 * where it writes. A byte view is left alone, since its elements cannot be frozen.
 */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !ArrayBuffer.isView(value)) {
    for (const part of Object.values(value)) deepFreeze(part);
    Object.freeze(value);
  }
  return value;
}

const text = (value: string) => new TextEncoder().encode(value);
const broker = (nodeId: number): KafkaBroker => ({ nodeId, host: `broker-${nodeId}`, port: 9092, rack: null });
const topicNamed = (name: string): KafkaTopicMetadata => ({
  name,
  id: `id-${name}`,
  partitions: [{ partition: 0, leader: 2, leaderEpoch: 0, replicas: [2], isr: [2], offlineReplicas: [] }],
});

/**
 * The forced broker read: the live brokers in node-id order, as the client lists them, and a controller that is not
 * the lowest, since KRaft answers a random live broker there.
 */
const FORCED: KafkaClusterMetadata = deepFreeze({
  clusterId: "c",
  controllerId: 4,
  brokers: [broker(2), broker(3), broker(4)],
  topics: [],
});
/**
 * The listed topics' metadata, the read the log-dir request names: two topics where the listing names three, so a
 * count taken from it is told apart from the listing's, and a copy that still lists broker 1, which has left, so a
 * broker taken from it is told apart from the forced read's.
 */
const LISTED: KafkaClusterMetadata = deepFreeze({
  clusterId: "c",
  controllerId: 4,
  brokers: [broker(1), broker(2), broker(3), broker(4)],
  topics: [topicNamed("a"), topicNamed("b")],
});
const TOPIC_NAMES = deepFreeze(["a", "b", "c"]);
const BROKER_CONFIGS: KafkaConfigEntry[] = deepFreeze([
  { name: "max.connections", value: "100", readOnly: false, isSensitive: false, source: 4 },
]);
const LOG_DIRS: KafkaLogDir[] = deepFreeze([
  { brokerId: 2, path: "/var/kafka", sizeBytes: BigInt(2048), totalBytes: BigInt(8192), usableBytes: BigInt(2048) },
]);
const GROUP: KafkaGroupListing = deepFreeze({
  groupId: "g",
  state: "Stable",
  groupType: "classic",
  protocolType: "consumer",
});

/** A record of partition 0 at `offset`: a key, a JSON value or a tombstone, and one header. */
const record = (offset: number, value: string | null): KafkaRecord => ({
  partition: 0,
  offset: BigInt(offset),
  timestamp: BigInt(1_790_000_000_000 + offset),
  key: text(`k${offset}`),
  value: value === null ? null : text(value),
  headers: [[text("h"), text(`v${offset}`)]],
});

/** The records partition 0 holds by default: a tombstone among JSON values. */
const RECORDS: readonly KafkaRecord[] = [record(0, '{"n":0}'), record(1, null), record(2, '{"n":2}')];

type Method = keyof KafkaReadClient;
type Call = [method: Method, args: unknown[]];

/** One read a call makes: which calls of one client method carry it, and the call it is made with over these answers. */
interface ClientRead {
  readonly name: string;
  readonly method: Method;
  readonly carries: (args: readonly unknown[]) => boolean;
  readonly call: Call;
}

/** Partition 0's records, for the fake client's offsets and fetch, and the offset its timestamp lookup answers. */
interface Log {
  readonly records: readonly KafkaRecord[];
  /** -1 says the first record at the timestamp lies past the log's end. */
  readonly atTimestamp?: bigint;
}

interface FakeClient {
  readonly client: KafkaReadClient;
  readonly calls: Call[];
  /**
   * The next call that carries `read` fails with `failure`, once: every call after it, and every other call, is
   * answered, so a composition that asks a failed read again answers where it should have failed.
   */
  failOnce(read: Pick<ClientRead, "method" | "carries">, failure: unknown): void;
}

/** A `KafkaReadClient` that records every call and answers this file's own objects, or `answers` where given, frozen. */
function fakeClient(answers: Partial<KafkaReadClient> = {}, log: Log = { records: RECORDS }): FakeClient {
  const calls: Call[] = [];
  const failing: Array<{ read: Pick<ClientRead, "method" | "carries">; failure: unknown }> = [];
  const call = async (method: Method, args: unknown[], fallback: () => unknown): Promise<never> => {
    calls.push([method, args]);
    const failed = failing.findIndex(({ read }) => read.method === method && read.carries(args));
    if (failed !== -1) throw failing.splice(failed, 1)[0].failure;
    const answer = answers[method] as ((...values: unknown[]) => unknown) | undefined;
    return deepFreeze(await (answer === undefined ? fallback() : answer(...args))) as never;
  };
  const end = BigInt(log.records.length);
  const client: KafkaReadClient = {
    metadata: (...args) =>
      call("metadata", args, () => {
        const [topics] = args;
        if (topics === undefined) return LISTED;
        if (topics.length === 0) return FORCED;
        return { ...LISTED, topics: topics.map(topicNamed) };
      }),
    listTopics: (...args) => call("listTopics", args, () => [...TOPIC_NAMES]),
    offsets: (...args) => call("offsets", args, () => new Map([[0, args[1] === "earliest" ? BigInt(0) : end]])),
    offsetsForTimestamp: (...args) =>
      call("offsetsForTimestamp", args, () => new Map([[0, log.atTimestamp ?? BigInt(0)]])),
    fetch: (...args) =>
      call("fetch", args, () => {
        const records = log.records.filter((held) => held.offset >= args[2]);
        return { records, nextOffset: records.length === 0 ? args[2] : end };
      }),
    topicConfigs: (...args) => call("topicConfigs", args, () => []),
    brokerConfigs: (...args) => call("brokerConfigs", args, () => BROKER_CONFIGS),
    listGroups: (...args) => call("listGroups", args, () => [GROUP]),
    describeGroup: (...args) =>
      call("describeGroup", args, () => ({
        groupId: args[0].groupId,
        groupType: args[0].groupType,
        state: "Stable",
        protocolOrAssignor: "range",
        members: [],
      })),
    committedOffsets: (...args) =>
      call("committedOffsets", args, () => [{ topic: "a", partition: 0, offset: BigInt(1) }]),
    logDirs: (...args) => call("logDirs", args, () => LOG_DIRS),
    close: (...args) => call("close", args, () => undefined),
  };
  return { client, calls, failOnce: (read, failure) => failing.push({ read, failure }) };
}

const POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** Typed as a user types it: a host and a port, which the open validates into the options its factory is handed. */
const CONNECTION = { host: "broker-1.example", port: 9092 };

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function openContext(change: Partial<OpenContext> = {}): OpenContext {
  return {
    ...callContext(),
    engine: "kafka",
    connectionId: crypto.randomUUID(),
    connection: CONNECTION,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: POLICY,
    ...change,
  };
}

/** The record over `factory`, served through the SDK's memory transport. */
const servedOver = (factory: KafkaClientFactory) => serve(defineProvider(manifest, kafkaProviderImpl(factory)));

/** The record over fake clients, not yet opened, with every client its factory built and every options object it was handed. */
function providerOver(answers?: Partial<KafkaReadClient>, log?: Log) {
  const built: FakeClient[] = [];
  const handed: KafkaConnectionOptions[] = [];
  const provider = servedOver(async (options) => {
    handed.push(options);
    const fake = fakeClient(answers, log);
    built.push(fake);
    return fake.client;
  });
  return { provider, built, handed };
}

/** An opened session over one fake client, its open's forced read cleared from the calls. */
async function openedOver(answers?: Partial<KafkaReadClient>, log?: Log) {
  const setup = providerOver(answers, log);
  const { handle } = await setup.provider.open(openContext());
  const [fake] = setup.built;
  fake.calls.length = 0;
  return { ...setup, handle, fake };
}

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** What a call came to: what it answered, or what it threw, where a failure that surfaced as itself says so. */
async function outcomeOf(run: () => Promise<unknown> | undefined, failure: unknown): Promise<unknown> {
  try {
    const pending = run();
    if (pending === undefined) throw new Error("the call is not served");
    return { answered: await pending };
  } catch (error) {
    if (error === failure) return { threw: "the failure itself" };
    if (!(error instanceof Error)) return { threw: { value: error } };
    return {
      threw: { message: error.message, record: Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value },
    };
  }
}

/**
 * The error table's answer to a failure (errors.ts), as a caller must meet it: a `KafkaError` as the provider error
 * value of its kind, and any other failure as itself.
 */
function tableAnswer(failure: unknown): unknown {
  const decision = failureDecision(failure);
  if (decision === undefined) return { threw: "the failure itself" };
  const thrown = thrownFailure(decision);
  return {
    threw: { message: thrown.message, record: Object.getOwnPropertyDescriptor(thrown, PROVIDER_ERROR_KEY)?.value },
  };
}

/** Lets whatever a call left running settle: the fake client answers without a timer, so one macrotask is enough. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

// ============================================================================
// The domains themselves
// ============================================================================

describe("the domains this file walks", () => {
  test("every category the seam defines, once each, and the error table answers each with a kind of its own", () => {
    expect(new Set(CATEGORIES).size).toBe(CATEGORIES.length);
    for (const category of CATEGORIES) {
      expect(failureDecision(new KafkaError(category, "a refusal"))?.kind).toBeString();
    }
    // The control: of every failure here, only the authorization refusal is the one KM4 degrades on, and only the
    // refusals are answered by the table.
    expect(
      FAILURES.map(([label, make]) => [label, isAuthorizationRefusal(make())]).filter(([, degrades]) => degrades),
    ).toEqual([["the authorization refusal", true]]);
    expect(FAILURES.filter(([, make]) => failureDecision(make()) === undefined).map(([label]) => label)).toEqual([
      "a defect of the provider's own",
      "a defect that carries an authorization refusal's category",
    ]);
  });

  test("every call the record offers is classified, so no call escapes the tables below", () => {
    const impl = kafkaProviderImpl(async () => fakeClient().client) as unknown as Record<string, unknown>;
    const offered = Object.entries(impl).flatMap(([name, member]) =>
      typeof member === "function" ? [name] : Object.keys(member as object).map((call) => `${name}.${call}`),
    );
    const classified = {
      // The open's rules and the close: the "open" and "close" blocks below.
      lifecycle: ["open", "close"],
      // Failed at every step, and its answer compared over every outcome: the "the editor's read" block.
      read: ["console.execute"],
      // Every action and the source, failed at their first read: the "the object surface" block.
      objectSurface: ["objects.tree", "objects.source"],
      // Every read of every panel and health, failed alone: the "the monitoring panels and health" block.
      readingPanels: ["monitoring.panel", "health"],
    };
    expect(offered.sort()).toEqual(Object.values(classified).flat().sort());
  });
});

// ============================================================================
// open and close
// ============================================================================

/** Times an open could have left, on both sides of every bound a deadline could be clamped to. */
const TIMES_LEFT = [1, 50, 499, 500, 501, 29_999, 30_000, 30_001, 59_999, 60_001, 120_000];

describe("open", () => {
  test.each(TIMES_LEFT)(
    "with %p ms left, builds one client from the options the connection validates, whose timeouts are that time, and proves the broker with one forced read",
    async (left) => {
      const now = 1_790_000_000_000;
      spies.push(spyOn(Date, "now").mockReturnValue(now));
      const { provider, built, handed } = providerOver();
      const { handle } = await provider.open(openContext({ deadline: now + left }));
      expect(handed).toEqual([kafkaConnectionOptions({ connection: CONNECTION }, left)]);
      expect(built).toHaveLength(1);
      expect(built[0].calls).toEqual([["metadata", [[]]]]);
      // It keeps that client: the next call reads through the very client the factory built.
      await provider.objects?.tree?.(handle, { action: "list", container: [], kind: "broker" }, callContext());
      expect(built[0].calls.slice(1)).toEqual([["metadata", [[]]]]);
      expect(built).toHaveLength(1);
    },
  );

  test.each(FAILURES)(
    "an open whose forced read meets %s answers the table's error once the client it built is closed, and keeps none",
    async (_label, make) => {
      const failure = make();
      let closed = false;
      const { provider, built } = providerOver({
        metadata: async () => {
          throw failure;
        },
        // A close that finishes a macrotask later, so an open that answers before its client is closed is seen.
        close: async () => {
          await settled();
          closed = true;
        },
      });
      const outcome = await outcomeOf(() => provider.open(openContext()), failure);
      expect(closed).toBe(true);
      expect(outcome).toEqual(tableAnswer(failure));
      expect(built).toHaveLength(1);
      expect(built[0].calls).toEqual([
        ["metadata", [[]]],
        ["close", []],
      ]);
    },
  );

  test.each(FAILURES)(
    "an open whose forced read meets %s and whose close then fails throws both failures, the read's first",
    async (_label, make) => {
      const failure = make();
      const closeFailure = new Error("the socket close failed");
      const { provider, built } = providerOver({
        metadata: async () => {
          throw failure;
        },
        close: async () => {
          throw closeFailure;
        },
      });
      let thrown: unknown;
      try {
        await provider.open(openContext());
      } catch (error) {
        thrown = error;
      }
      expect(built[0].calls).toEqual([
        ["metadata", [[]]],
        ["close", []],
      ]);
      if (failureDecision(failure) === undefined) {
        // A failure the table does not answer surfaces as itself, so both are thrown together, the read's as the cause.
        expect(thrown).toBeInstanceOf(AggregateError);
        const aggregate = thrown as AggregateError;
        expect(aggregate.message).toBe("The Kafka open failed, and closing its client failed too");
        expect(aggregate.errors).toEqual([failure, closeFailure]);
        expect(aggregate.errors[0]).toBe(failure);
        expect(aggregate.errors[1]).toBe(closeFailure);
        expect(aggregate.cause).toBe(failure);
      } else {
        // A refusal the table answers is its kind's error, and the close's failure is its cause.
        expect(await outcomeOf(() => Promise.reject(thrown), undefined)).toEqual(tableAnswer(failure));
        expect((thrown as Error).cause).toBe(closeFailure);
      }
    },
  );

  test.each(FAILURES)(
    "an open whose client factory meets %s answers the table's error, with nothing to close, and asks the factory once",
    async (_label, make) => {
      const failure = make();
      // The factory fails once, and asked again would build a client, so an open that asked it again would open.
      let asked = 0;
      const built: FakeClient[] = [];
      const provider = servedOver(async () => {
        asked++;
        if (asked === 1) throw failure;
        const fake = fakeClient();
        built.push(fake);
        return fake.client;
      });
      expect(await outcomeOf(() => provider.open(openContext()), failure)).toEqual(tableAnswer(failure));
      expect(asked).toBe(1);
      expect(built).toEqual([]);
    },
  );
});

describe("close", () => {
  test("a close closes the session's one client once, and builds nothing", async () => {
    const { provider, handle, built, fake } = await openedOver();
    await provider.close(handle, callContext());
    expect(fake.calls).toEqual([["close", []]]);
    expect(built).toHaveLength(1);
  });
});

// ============================================================================
// The editor's read
// ============================================================================

/** Every row of an execute answer's one result, drained with the host's row measure, and the rest of the answer. */
async function drained(answer: ExecuteAnswer) {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const rows: (readonly unknown[])[] = [];
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each pull starts where the one before it ended
    const batch = await result.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
    rows.push(...batch.rows);
    if (batch.done) break;
  }
  await result.close();
  // The execution time differs between two runs of one read, so it is held to its type and left out of the comparison.
  expect(answer.executionTimeMs).toBeGreaterThanOrEqual(0);
  return {
    columns: result.columns.map((column) => column.name),
    rows,
    warnings: answer.warnings,
    pageApplied: answer.pageApplied,
    boundApplied: answer.boundApplied,
  };
}

/** The editor's read of `statement` on a session, as the host sends it: its page one row past the route's. */
const execute = (provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) =>
  provider.console.execute(handle, { statement, page: { limit: 501, offset: 0 } }, callContext());

/**
 * What the record must answer for `statement` over a log: the shaping's own answer over the read loop's own outcome,
 * both run here over a twin of the session's fake client, with the bounds the record states.
 */
async function shapingOver(statement: string, log: Log): Promise<ExecuteAnswer> {
  const outcome = await readMessages(
    fakeClient({}, log).client,
    parseReadRequest(statement, 500),
    { resultByteBudget: KAFKA_RESULT_BYTE_BUDGET, cellLimit: KAFKA_CELL_LIMIT },
    new AbortController().signal,
  );
  return toExecuteAnswer(outcome.rows, 0, outcome.warnings, outcome.wasLimited);
}

/**
 * Every part a read's answer carries, each in the states the read loop gives it: rows or none, a tombstone among them,
 * warnings or none, and a bound applied or not.
 */
/** The parts an outcome's answer holds: how many rows, how many warnings, and whether a bound was applied. */
interface Parts {
  readonly rows: number;
  readonly warnings: number;
  readonly bound: boolean;
}

const OUTCOMES: ReadonlyArray<readonly [label: string, statement: string, log: Log, parts: Parts]> = [
  [
    "an empty partition: no rows, no warning, no bound",
    '{"topic":"orders","from":"earliest"}',
    { records: [] },
    { rows: 0, warnings: 0, bound: false },
  ],
  [
    "every record within the limit, a tombstone among them: rows, no warning, no bound",
    '{"topic":"orders","from":"earliest","limit":3}',
    { records: RECORDS },
    { rows: 3, warnings: 0, bound: false },
  ],
  [
    "a limit that cuts the partition: rows and a bound",
    '{"topic":"orders","from":"earliest","limit":2}',
    { records: RECORDS },
    { rows: 2, warnings: 0, bound: true },
  ],
  [
    "a timestamp past the partition's end: a warning and no rows",
    '{"topic":"orders","from":{"timestamp":"2026-09-23T00:00:00Z"}}',
    { records: RECORDS, atTimestamp: BigInt(-1) },
    { rows: 0, warnings: 1, bound: false },
  ],
  [
    "a value past the cell limit: a cut cell, its warning and a bound",
    '{"topic":"orders","from":"earliest"}',
    { records: [record(0, JSON.stringify("x".repeat(KAFKA_CELL_LIMIT + 10)))] },
    { rows: 1, warnings: 1, bound: true },
  ],
];

/** The read the steps below fail: partition 0 from its earliest record, three records. */
const STEP_STATEMENT = '{"topic":"orders","from":"earliest","limit":3}';

/** Each client read the editor's read makes for STEP_STATEMENT, in the order it makes them. */
const READ_STEPS: readonly ClientRead[] = [
  {
    name: "the topic's metadata",
    method: "metadata",
    carries: (args) => Array.isArray(args[0]) && args[0][0] === "orders",
    call: ["metadata", [["orders"]]],
  },
  {
    name: "the earliest offsets",
    method: "offsets",
    carries: (args) => args[1] === "earliest",
    call: ["offsets", ["orders", "earliest"]],
  },
  {
    name: "the latest offsets",
    method: "offsets",
    carries: (args) => args[1] === "latest",
    call: ["offsets", ["orders", "latest"]],
  },
  { name: "the fetch", method: "fetch", carries: () => true, call: ["fetch", [topicNamed("orders"), 0, BigInt(0)]] },
];

/** A fake call as the steps compare it: a fetch's signal, which is the call's own, left out. */
const comparable = ([method, args]: Call): Call => [method, method === "fetch" ? args.slice(0, 3) : args];

describe("the editor's read", () => {
  test.each(OUTCOMES)(
    "a read of %s answers the shaping's own answer over the read loop's own outcome, on every call",
    async (_label, statement, log, parts) => {
      const { provider, handle } = await openedOver(undefined, log);
      const expected = await drained(await shapingOver(statement, log));
      // The domain holds what its label says: each part in the state the row names.
      expect({
        rows: expected.rows.length,
        warnings: expected.warnings.length,
        bound: expected.boundApplied === true,
      }).toEqual(parts);
      expect(await drained(await execute(provider, handle, statement))).toEqual(expected);
      expect(await drained(await execute(provider, handle, statement))).toEqual(expected);
    },
  );

  test.each(
    ANSWERED_BEFORE.flatMap((answeredBefore) =>
      READ_STEPS.flatMap((step, reached) =>
        FAILURES.map(
          ([label, make]) =>
            [
              `${step.name}${answeredBefore ? ", after a read that answered," : ""}`,
              label,
              reached,
              make,
              answeredBefore,
            ] as const,
        ),
      ),
    ),
  )(
    "%s meeting %s fails the read with the table's error, each read up to it asked once and none after it",
    async (_step, _label, reached, make, answeredBefore) => {
      const failure = make();
      const { provider, handle, fake, built } = await openedOver();
      const expected = await drained(await shapingOver(STEP_STATEMENT, { records: RECORDS }));
      if (answeredBefore) {
        expect(await drained(await execute(provider, handle, STEP_STATEMENT))).toEqual(expected);
        fake.calls.length = 0;
      }
      fake.failOnce(READ_STEPS[reached], failure);
      // The read loop's own failure over the same reads: a fetch refused as out of range is read again for its range
      // by read.ts, so the table's error is that of the failure the loop throws, met here over a twin client.
      const twin = fakeClient();
      twin.failOnce(READ_STEPS[reached], failure);
      const looped = await readMessages(
        twin.client,
        parseReadRequest(STEP_STATEMENT, 500),
        { resultByteBudget: KAFKA_RESULT_BYTE_BUDGET, cellLimit: KAFKA_CELL_LIMIT },
        new AbortController().signal,
      ).then(
        () => {
          throw new Error("the read loop answered over a failing read");
        },
        (thrown: unknown) => thrown,
      );
      const outcome = await outcomeOf(() => execute(provider, handle, STEP_STATEMENT), failure);
      expect(outcome).toEqual(looped === failure ? tableAnswer(failure) : tableAnswer(looped));
      // Each read up to the failing one asked once, none after it, and the same reads the loop itself asks.
      const reread =
        reached === 3 && failure instanceof KafkaError && failure.category === "offset-out-of-range"
          ? [READ_STEPS[1].call, READ_STEPS[2].call]
          : [];
      expect(fake.calls.map(comparable)).toEqual([...READ_STEPS.slice(0, reached + 1).map((s) => s.call), ...reread]);
      expect(fake.calls.map(comparable)).toEqual(twin.calls.map(comparable));
      // The one client was sent no close; the failure built no other, and the next read runs on it and answers.
      expect(built).toHaveLength(1);
      expect(await drained(await execute(provider, handle, STEP_STATEMENT))).toEqual(expected);
    },
  );
});

// ============================================================================
// The object surface
// ============================================================================

type TreeCall = (provider: ProviderImpl<ServedHandle>, handle: ServedHandle) => Promise<unknown> | undefined;
type ObjectSurface = readonly [label: string, call: TreeCall, own: (client: KafkaReadClient) => Promise<unknown>];

/** Each tree action that reads the broker, over each kind it is asked for, and the source of each kind. */
const OBJECT_SURFACES: readonly ObjectSurface[] = [
  [
    "the count",
    (p, h) => p.objects?.tree?.(h, { action: "count", container: [] }, callContext()),
    async (c) => ({ counts: await objects.countObjects(c, []) }),
  ],
  ...(["topic", "consumer_group", "broker"] as const).map(
    (kind): ObjectSurface => [
      `the ${kind} listing`,
      (p, h) => p.objects?.tree?.(h, { action: "list", container: [], kind }, callContext()),
      async (c) => ({ objects: await objects.listObjects(c, [], kind) }),
    ],
  ),
  [
    "a topic's description",
    (p, h) => p.objects?.tree?.(h, { action: "describe", path: ["a"], kind: "topic" }, callContext()),
    async (c) => ({ detail: await objects.describeObject(c, ["a"], "topic") }),
  ],
  [
    "the topic batch with no bound",
    (p, h) => p.objects?.tree?.(h, { action: "describeMany", container: [], kind: "topic" }, callContext()),
    (c) => objects.describeObjects(c, [], "topic", undefined),
  ],
  [
    "the topic batch bounded by the caller",
    (p, h) => p.objects?.tree?.(h, { action: "describeMany", container: [], kind: "topic", limit: 1 }, callContext()),
    (c) => objects.describeObjects(c, [], "topic", 1),
  ],
  ...(
    [
      ["topic", "a"],
      ["consumer_group", "g"],
      ["broker", "2"],
    ] as const
  ).map(
    ([kind, name]): ObjectSurface => [
      `the ${kind} source`,
      (p, h) => p.objects?.source?.(h, { path: [name], kind }, callContext()),
      (c) => objects.readObjectSource(c, [name], kind),
    ],
  ),
];

describe("the object surface", () => {
  test("the containers action answers objects.ts's own containers, and reads nothing", async () => {
    const { provider, handle, fake } = await openedOver();
    expect(await provider.objects?.tree?.(handle, { action: "containers" }, callContext())).toEqual({
      containers: objects.listContainers(),
    });
    expect(fake.calls).toEqual([]);
  });

  test.each(OBJECT_SURFACES)(
    "%s answers objects.ts's own answer over the same reads, on every call",
    async (_label, call, own) => {
      const { provider, handle, fake } = await openedOver();
      const twin = fakeClient();
      const expected = await own(twin.client);
      expect(await call(provider, handle)).toEqual(expected);
      expect(await call(provider, handle)).toEqual(expected);
      expect(fake.calls).toEqual([...twin.calls, ...twin.calls]);
    },
  );

  test.each(
    ANSWERED_BEFORE.flatMap((answeredBefore) =>
      OBJECT_SURFACES.flatMap(([label, call, own]) =>
        FAILURES.map(
          ([failureLabel, make]) =>
            [
              `${label}${answeredBefore ? " after a call that answered" : ""}`,
              failureLabel,
              call,
              own,
              make,
              answeredBefore,
            ] as const,
        ),
      ),
    ),
  )(
    "%s, when its first read meets %s, answers what objects.ts makes of it through the table, and asks nothing more",
    async (_label, _failureLabel, call, own, make, answeredBefore) => {
      const failure = make();
      const { provider, handle, fake, built } = await openedOver();
      // The first read the surface makes, measured over a twin that fails nothing.
      const probe = fakeClient();
      const answered = await own(probe.client);
      const [firstMethod, firstArgs] = probe.calls[0];
      const first = { method: firstMethod, carries: (args: readonly unknown[]) => Bun.deepEquals(args, firstArgs) };
      if (answeredBefore) {
        expect(await call(provider, handle)).toEqual(answered);
        fake.calls.length = 0;
      }
      fake.failOnce(first, failure);
      // objects.ts's own outcome over a twin whose same read fails once: a refusal it degrades to an answer stays an
      // answer, and any other failure is the table's error.
      const twin = fakeClient();
      twin.failOnce(first, failure);
      const expected = await own(twin.client).then(
        (answer) => ({ answered: answer }),
        (thrown: unknown) => (thrown === failure ? tableAnswer(failure) : tableAnswer(thrown)),
      );
      expect(await outcomeOf(() => call(provider, handle), failure)).toEqual(expected);
      await settled();
      expect(fake.calls).toEqual(twin.calls);
      // The one client was sent no close; the failure built no other, and the next call runs on it and answers.
      expect(built).toHaveLength(1);
      expect(await call(provider, handle)).toEqual(answered);
    },
  );
});

// ============================================================================
// The monitoring panels and health
// ============================================================================

const READS = {
  forcedBrokers: {
    name: "the forced broker read",
    method: "metadata",
    carries: (args) => Array.isArray(args[0]) && args[0].length === 0,
    call: ["metadata", [[]]],
  },
  listedTopics: {
    name: "the listed topics' metadata",
    method: "metadata",
    carries: (args) => args[0] === undefined,
    call: ["metadata", []],
  },
  topicListing: { name: "the topic listing", method: "listTopics", carries: () => true, call: ["listTopics", []] },
  brokerConfigs: {
    name: "the lowest broker's configs",
    method: "brokerConfigs",
    carries: () => true,
    call: ["brokerConfigs", [2]],
  },
  logDirs: { name: "the log dirs", method: "logDirs", carries: () => true, call: ["logDirs", [LISTED.topics]] },
} satisfies Record<string, ClientRead>;

type Panel = "health" | "overview" | "storage";

/** One load of a panel, or of health, on a session. */
function load(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, panel: Panel): Promise<unknown> | undefined {
  if (panel === "health") return provider.health(handle, callContext());
  return provider.monitoring?.panel?.(handle, { panel }, callContext());
}

/**
 * The reads a load asked: those it makes one after another, in their order, then those it makes together, in any
 * order, since their order among themselves is not a rule.
 */
type Trace = readonly [inOrder: readonly ClientRead[], together: readonly ClientRead[]];
/** What each load asks when nothing fails: the trace a failing read cuts. */
const WHOLE: Readonly<Record<Panel, Trace>> = {
  health: [[READS.forcedBrokers, READS.listedTopics, READS.logDirs], []],
  overview: [[READS.forcedBrokers], [READS.topicListing, READS.brokerConfigs, READS.listedTopics, READS.logDirs]],
  storage: [[READS.listedTopics, READS.logDirs], []],
};

/** What each load answers when nothing fails: its mapping's own answer over this file's answers. */
const WHOLE_ANSWER: Readonly<Record<Panel, () => unknown>> = {
  health: () => monitoring.healthFrom(LOG_DIRS),
  overview: () => ({
    overview: monitoring.overviewFrom({
      topicCount: TOPIC_NAMES.length,
      brokerConfigs: BROKER_CONFIGS,
      logDirs: LOG_DIRS,
    }),
  }),
  storage: () => ({ storage: monitoring.storageFrom(LOG_DIRS) }),
};

/**
 * Each load, the reads it makes, and for each read what the load has asked once that read failed: every read before
 * it and every read it makes together with it, but no read that waits on its answer. For the reads an authorization
 * refusal degrades (KM4), the load's answer then: its mapping's answer with that one read's answer replaced by the
 * absence it degrades to, and every other read's answer kept.
 */
const PANELS: ReadonlyArray<
  readonly [panel: Panel, reads: ReadonlyArray<readonly [read: ClientRead, tracedTo: Trace, degraded?: () => unknown]>]
> = [
  [
    "health",
    [
      [READS.forcedBrokers, [[READS.forcedBrokers], []]],
      [READS.listedTopics, [[READS.forcedBrokers, READS.listedTopics], []]],
      [READS.logDirs, WHOLE.health, () => monitoring.healthFrom(undefined)],
    ],
  ],
  [
    "overview",
    [
      [READS.forcedBrokers, [[READS.forcedBrokers], []]],
      [READS.topicListing, WHOLE.overview],
      [READS.listedTopics, [[READS.forcedBrokers], [READS.topicListing, READS.brokerConfigs, READS.listedTopics]]],
      [
        READS.brokerConfigs,
        WHOLE.overview,
        () => ({
          overview: monitoring.overviewFrom({ topicCount: TOPIC_NAMES.length, brokerConfigs: [], logDirs: LOG_DIRS }),
        }),
      ],
      [
        READS.logDirs,
        WHOLE.overview,
        () => ({
          overview: monitoring.overviewFrom({
            topicCount: TOPIC_NAMES.length,
            brokerConfigs: BROKER_CONFIGS,
            logDirs: undefined,
          }),
        }),
      ],
    ],
  ],
  [
    "storage",
    [
      [READS.listedTopics, [[READS.listedTopics], []]],
      [READS.logDirs, WHOLE.storage, () => ({ storage: monitoring.storageFrom(undefined) })],
    ],
  ],
];

/** Holds the calls a load made to a trace: those made one after another in order, then the rest in any order. */
function expectTraced(calls: readonly Call[], [inOrder, together]: Trace) {
  const inAnyOrder = (list: readonly Call[]) => list.map((c) => Bun.inspect(c)).sort();
  expect(calls.slice(0, inOrder.length)).toEqual(inOrder.map((read) => read.call));
  expect(inAnyOrder(calls.slice(inOrder.length))).toEqual(inAnyOrder(together.map((read) => read.call)));
}

/**
 * The one client once a load met a failure: the failure built no other and closed none, which a trace holding no
 * close says, and the next load runs on that client and answers what a load nothing fails answers.
 */
async function expectOneClientAfter(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  built: readonly FakeClient[],
  panel: Panel,
) {
  expect(built).toHaveLength(1);
  const [fake] = built;
  fake.calls.length = 0;
  expect(await outcomeOf(() => load(provider, handle, panel), undefined)).toEqual({ answered: WHOLE_ANSWER[panel]() });
  expectTraced(fake.calls, WHOLE[panel]);
}

describe("the monitoring panels and health", () => {
  test("each load makes exactly the reads the legacy table lists, on every load, and answers its mapping's own answer over those reads", async () => {
    const { provider, handle, fake } = await openedOver();
    for (const round of [1, 2]) {
      for (const panel of ["health", "overview", "storage"] as const) {
        fake.calls.length = 0;
        // oxlint-disable-next-line no-await-in-loop -- one load at a time, so each trace holds that load's reads alone
        expect(await load(provider, handle, panel), `${panel}, load ${round}`).toEqual(WHOLE_ANSWER[panel]());
        expectTraced(fake.calls, WHOLE[panel]);
      }
    }
    // The overview's broker configs are the lowest broker's of the forced read: not the controller, and not a broker
    // only the listed copy names.
    fake.calls.length = 0;
    await load(provider, handle, "overview");
    expect(fake.calls.filter(([method]) => method === "brokerConfigs")).toEqual([["brokerConfigs", [2]]]);
  });

  test("a forced broker read that lists no broker fails the overview in words, and nothing else is read", async () => {
    const { provider, handle, fake } = await openedOver({ metadata: async () => ({ ...FORCED, brokers: [] }) });
    expect(await outcomeOf(() => load(provider, handle, "overview"), undefined)).toEqual(
      tableAnswer(new KafkaError("protocol", "The broker's metadata listed no live broker")),
    );
    expect(fake.calls).toEqual([["metadata", [[]]]]);
  });

  test.each(
    ANSWERED_BEFORE.flatMap((answeredBefore) =>
      PANELS.flatMap(([panel, reads]) =>
        reads.flatMap(([read, tracedTo, degraded]) =>
          FAILURES.map(
            ([label, make]) =>
              [
                `${panel}${answeredBefore ? " after a load that answered" : ""}`,
                read.name,
                label,
                panel,
                read,
                tracedTo,
                degraded,
                make,
                answeredBefore,
              ] as const,
          ),
        ),
      ),
    ),
  )(
    "%s, when %s alone meets %s, degrades as KM4 says or fails with the table's error, and asks nothing again",
    async (_panelLabel, _readName, _label, panel, read, tracedTo, degraded, make, answeredBefore) => {
      const failure = make();
      const { provider, handle, fake, built } = await openedOver();
      if (answeredBefore) {
        expect(await load(provider, handle, panel)).toEqual(WHOLE_ANSWER[panel]());
        fake.calls.length = 0;
      }
      fake.failOnce(read, failure);
      // An authorization refusal of the log dirs or of the overview's broker configs degrades the load by that read
      // alone, every other read's answer kept; any other failure, at any read, fails it.
      const expected =
        degraded !== undefined && isAuthorizationRefusal(failure) ? { answered: degraded() } : tableAnswer(failure);
      expect(await outcomeOf(() => load(provider, handle, panel), failure)).toEqual(expected);
      await settled();
      expectTraced(fake.calls, tracedTo);
      await expectOneClientAfter(provider, handle, built, panel);
    },
  );

  test.each(
    ANSWERED_BEFORE.flatMap((answeredBefore) =>
      [
        [READS.brokerConfigs, READS.logDirs],
        [READS.logDirs, READS.brokerConfigs],
      ].flatMap(([refused, other]) =>
        FAILURES.map(
          ([label, make]) =>
            [
              answeredBefore ? " after a load that answered" : "",
              refused.name,
              other.name,
              label,
              refused,
              other,
              make,
              answeredBefore,
            ] as const,
        ),
      ),
    ),
  )(
    "the overview%s, with %s refused for want of the cluster ACL, answers %s meeting %s as KM4 says, and asks nothing again",
    async (_history, _refusedName, _otherName, _label, refused, other, make, answeredBefore) => {
      const failure = make();
      const { provider, handle, fake, built } = await openedOver();
      if (answeredBefore) {
        expect(await load(provider, handle, "overview")).toEqual(WHOLE_ANSWER.overview());
        fake.calls.length = 0;
      }
      fake.failOnce(refused, new KafkaError("authorization", "The broker denied access to this cluster"));
      fake.failOnce(other, failure);
      // Both refused: no limit published and no size. Anything else at the other read fails the overview.
      const expected = isAuthorizationRefusal(failure)
        ? {
            answered: {
              overview: monitoring.overviewFrom({
                topicCount: TOPIC_NAMES.length,
                brokerConfigs: [],
                logDirs: undefined,
              }),
            },
          }
        : tableAnswer(failure);
      expect(await outcomeOf(() => load(provider, handle, "overview"), failure)).toEqual(expected);
      // Neither read waits on the other, so every read was asked, each once.
      await settled();
      expectTraced(fake.calls, WHOLE.overview);
      await expectOneClientAfter(provider, handle, built, "overview");
    },
  );
});
