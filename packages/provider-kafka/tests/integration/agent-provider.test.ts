/**
 * Kafka's provider record under a read-only policy, end to end through the SDK's memory transport: the read-only
 * execute only on a session opened to be sent statements, every request outside the closed table refused before
 * anything is sent, and on any session opened under a read-only policy every surface read through the agent's client,
 * which holds the Metadata and ListOffsets reads alone.
 *
 * The record is served by `@libredb/provider-sdk/testing`'s `serve`, so every call crosses as the contract's frames
 * and is held by the SDK's checks, the ones Studio's host core holds a package's calls with. The client is a fake
 * injected through the implementation's client factory: it throws on every member off the agent path, so a surface
 * that reached a Fetch, a timestamp lookup, a group, config or log-directory read would fail here, and every answer is
 * searched for the broker's host and port. `serve` does not apply the host's metadata-only hold, so the tests apply
 * the SDK's `checkMetadataOnlyColumns` and `checkMetadataOnlyRows` to what it answered, as the host does.
 *
 * A failure is the SDK's `providerError` value of its kind, read under `PROVIDER_ERROR_KEY` as Studio's core reads it.
 */
// oxlint-disable no-await-in-loop -- each call runs after the one before, so each refusal and each recorded call is its own.
import { describe, expect, test } from "bun:test";
import {
  type CallContext,
  CallRefusalError,
  checkMetadataOnlyColumns,
  checkMetadataOnlyRows,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { KAFKA_AGENT_SENTENCES } from "../../src/agent-metadata-read";
import { type KafkaClusterMetadata, KafkaError, type KafkaReadClient, type KafkaTopicMetadata } from "../../src/client";
import { kafkaProviderImpl } from "../../src/provider";

const BUDGET: ReadBudget = { maxRows: 200, maxBytes: 1_000_000 };
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};
/** The read-only statement session: an agent run's statements and its grounding. */
const READ_ONLY: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };
/** A read-only session sent no statement, as the agent's operations profile was. */
const OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

const HOST = "advertised-broker.internal";
const PORT = 29_093;

const ORDERS: KafkaTopicMetadata = {
  name: "orders",
  id: "id-orders",
  partitions: [{ partition: 0, leader: 1, leaderEpoch: 0, replicas: [1], isr: [1], offlineReplicas: [] }],
};

const CLUSTER: KafkaClusterMetadata = {
  clusterId: "cluster-a",
  controllerId: 1,
  brokers: [{ nodeId: 1, host: HOST, port: PORT, rack: null }],
  topics: [],
};

/** Every member off the agent path throws, so reaching one fails the test that reached it. */
function fakeClient(fail?: () => Error) {
  const calls: string[] = [];
  const off = (name: string) => async () => {
    throw new Error(`${name} is not on the agent path`);
  };
  const client: KafkaReadClient = {
    metadata: async (topics) => {
      calls.push(`metadata ${JSON.stringify(topics ?? null)}`);
      if (fail !== undefined && calls.length > 1) throw fail();
      return topics === undefined || topics.length === 0 ? CLUSTER : { ...CLUSTER, topics: [ORDERS] };
    },
    listTopics: async () => {
      calls.push("listTopics");
      return ["orders"];
    },
    offsets: async (topic, at) => {
      calls.push(`offsets ${topic} ${at}`);
      return new Map([[0, at === "earliest" ? BigInt(3) : BigInt(9)]]);
    },
    offsetsForTimestamp: off("offsetsForTimestamp"),
    fetch: off("fetch"),
    topicConfigs: off("topicConfigs"),
    brokerConfigs: off("brokerConfigs"),
    listGroups: off("listGroups"),
    describeGroup: off("describeGroup"),
    committedOffsets: off("committedOffsets"),
    logDirs: off("logDirs"),
    close: async () => undefined,
  };
  return { client, calls };
}

function callContext(signal = new AbortController().signal): CallContext {
  return { deadline: Date.now() + 60_000, signal, env: envReader([], () => undefined) };
}

function openContext(policy: OpenPolicy): OpenContext {
  return {
    ...callContext(),
    engine: "kafka",
    connectionId: crypto.randomUUID(),
    connection: { host: "localhost", port: 9092 },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

/** The package's record over `client`, served through the SDK's transport. */
function servedOver(client: KafkaReadClient): ProviderImpl<ServedHandle> {
  return serve(
    defineProvider(
      manifest,
      kafkaProviderImpl(async () => client),
    ),
  );
}

/** A session opened under `policy` over a fake client, with the open's own forced broker read left behind. */
async function connected(policy: OpenPolicy, fake = fakeClient()) {
  const provider = servedOver(fake.client);
  const { handle } = await provider.open(openContext(policy));
  fake.calls.length = 0;
  return { provider, handle, calls: fake.calls };
}

/** A read-only execute of `statement` under `budget`, with the host's page of the budget's rows plus one. */
function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget: ReadBudget = BUDGET,
  ctx: CallContext = callContext(),
  mode?: "estimate-plan",
) {
  return provider.console.execute(
    handle,
    {
      statement,
      page: { limit: budget.maxRows + 1, offset: 0 },
      readOnly: { budget, ...(mode === undefined ? {} : { mode }) },
    },
    ctx,
  );
}

/** Every row of an execute answer's one result, drained with the host's row measure, as positional rows. */
async function positionalRows(answer: ExecuteAnswer): Promise<(readonly unknown[])[]> {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const batch = await result.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  expect(batch.done).toBe(true);
  return [...batch.rows];
}

/** Every row of an execute answer's one result, keyed by column. */
async function rowsOf(answer: ExecuteAnswer): Promise<Record<string, unknown>[]> {
  const names = answer.results[0]?.columns.map((column) => column.name) ?? [];
  return (await positionalRows(answer)).map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]])));
}

/** What a call rejected with. */
async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The provider error record a thrown value carries, read as Studio's core reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  expect(error).toBeInstanceOf(Error);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** The rules of a refusal the SDK's host-side checks raised before the provider was called. */
function hostRules(error: unknown): string[] {
  expect(error).toBeInstanceOf(CallRefusalError);
  return (error as CallRefusalError).refusals.map((refusal) => refusal.rule);
}

describe("who may be sent a read-only execute", () => {
  test("a session not opened to be sent statements is refused by the host, and nothing is sent", async () => {
    for (const policy of [EDITOR, OPERATIONS]) {
      const { provider, handle, calls } = await connected(policy);
      expect(hostRules(await rejection(readOnly(provider, handle, '{"read": "topics"}')))).toEqual([
        "request-read-only-not-opened",
      ]);
      expect(calls).toEqual([]);
    }
  });

  test("an estimating plan is refused before anything is sent", async () => {
    const { provider, handle, calls } = await connected(READ_ONLY);
    const error = await rejection(
      readOnly(provider, handle, '{"read": "topics"}', BUDGET, callContext(), "estimate-plan"),
    );
    expect((error as Error).message).toBe("Kafka composes no estimating plan for the agent");
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(calls).toEqual([]);
  });

  test("the manifest honours the read-only execute", () => {
    expect((manifest as unknown as ProviderManifest).calls.console.execute.honours).toEqual(["readOnly"]);
  });
});

describe("refused before anything is sent", () => {
  test("a request outside the closed table, with the reader's own sentence", async () => {
    const { provider, handle, calls } = await connected(READ_ONLY);
    for (const [text, sentence] of [
      ['{"read": "fetch", "topic": "orders"}', KAFKA_AGENT_SENTENCES.notARead],
      ['{"read": "offsets", "topic": "orders", "timestamp": 1}', KAFKA_AGENT_SENTENCES.keys],
      ['{"read": "partitions", "topic": "__consumer_offsets"}', KAFKA_AGENT_SENTENCES.internal],
    ] as const) {
      const error = await rejection(readOnly(provider, handle, text));
      expect((error as Error).message).toBe(sentence);
      expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    }
    expect(calls).toEqual([]);
  });

  test("a limit equal to the row budget is admitted, and one past it is refused before anything is sent", async () => {
    const { provider, handle, calls } = await connected(READ_ONLY);
    const budget = { ...BUDGET, maxRows: 7 };
    expect(await rowsOf(await readOnly(provider, handle, '{"read": "topics", "limit": 7}', budget))).toHaveLength(1);
    calls.length = 0;
    const error = await rejection(readOnly(provider, handle, '{"read": "topics", "limit": 8}', budget));
    expect((error as Error).message).toBe(`${ROW_BUDGET_PREFIX}: 8 rows > 7 allowed`);
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(calls).toEqual([]);
  });

  test("a limit past the row budget is refused, never cut", async () => {
    const { provider, handle, calls } = await connected(READ_ONLY);
    const error = await rejection(readOnly(provider, handle, '{"read": "topics", "limit": 201}'));
    expect((error as Error).message).toStartWith(ROW_BUDGET_PREFIX);
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(calls).toEqual([]);
  });
});

describe("an admitted read", () => {
  test("sends the closed table's calls alone and answers the projection", async () => {
    const { provider, handle, calls } = await connected(READ_ONLY);
    const answer = await readOnly(provider, handle, '{"read": "offsets", "topic": "orders"}');
    expect(calls).toEqual(['metadata ["orders"]', "offsets orders earliest", "offsets orders high-watermark"]);
    expect(await rowsOf(answer)).toEqual([{ partition: 0, earliest_offset: 3, end_offset: 9, offset_span: 6 }]);
    expect(answer).toMatchObject({ warnings: [], pageApplied: false });
  });

  test("a broker read names no host or port", async () => {
    const { provider, handle } = await connected(READ_ONLY);
    const rows = await rowsOf(await readOnly(provider, handle, '{"read": "brokers"}'));
    expect(rows).toEqual([{ node_id: 1, rack: null, cluster_id: "cluster-a" }]);
    expect(JSON.stringify(rows)).not.toContain(HOST);
  });

  test("each read's answer passes the host's metadata-only hold of the manifest's operations", async () => {
    const operations = (manifest as unknown as ProviderManifest).engines[0]?.safeguards.metadataOnly ?? [];
    const fake = fakeClient();
    // A partition with no leader and no rack: the nulls the hold admits in every column.
    fake.client.metadata = async (topics) =>
      topics === undefined || topics.length === 0
        ? CLUSTER
        : {
            ...CLUSTER,
            topics: [
              {
                ...ORDERS,
                partitions: [{ partition: 0, leader: -1, leaderEpoch: 0, replicas: [1], isr: [], offlineReplicas: [] }],
              },
            ],
          };
    const { provider, handle } = await connected(READ_ONLY, fake);
    for (const [read, statement] of [
      ["topics", '{"read": "topics"}'],
      ["brokers", '{"read": "brokers"}'],
      ["partitions", '{"read": "partitions", "topic": "orders"}'],
      ["offsets", '{"read": "offsets", "topic": "orders"}'],
    ] as const) {
      const answer = await readOnly(provider, handle, statement);
      const columns = checkMetadataOnlyColumns(operations, answer.results);
      if (columns.kind === "refused") throw new Error(`${read}: ${JSON.stringify(columns.refusals)}`);
      expect(columns.answer.operation).toBe(read);
      const rows = await positionalRows(answer);
      expect(rows.length).toBeGreaterThan(0);
      expect(checkMetadataOnlyRows(columns.answer, rows)).toMatchObject({ kind: "read" });
    }
    const partitions = await rowsOf(await readOnly(provider, handle, '{"read": "partitions", "topic": "orders"}'));
    expect(partitions).toEqual([
      { partition: 0, leader: null, replicas: "1", in_sync_replicas: null, offline_replicas: null, offline: true },
    ]);
  });

  test("an answer past the byte budget is refused rather than cut", async () => {
    const { provider, handle } = await connected(READ_ONLY);
    const error = await rejection(readOnly(provider, handle, '{"read": "brokers"}', { ...BUDGET, maxBytes: 10 }));
    expect((error as Error).message).toStartWith("Read-only execution exceeded the byte budget: ");
    expect(recordOf(error)).toEqual({ kind: "byte-budget-refusal" });
  });

  test("a failure is worded by its category, never with the advertised address", async () => {
    const { provider, handle } = await connected(
      READ_ONLY,
      fakeClient(() => new KafkaError("advertised-unreachable", `${HOST}:${PORT}`)),
    );
    // The fake fails every Metadata read after its first.
    await readOnly(provider, handle, '{"read": "brokers"}');
    const error = await rejection(readOnly(provider, handle, '{"read": "brokers"}'));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect((error as Error).message).toStartWith("The broker could not be reached for the read.");
    expect((error as Error).message).not.toContain(HOST);
  });

  test("a defect of ours surfaces as itself", async () => {
    const { provider, handle } = await connected(
      READ_ONLY,
      fakeClient(() => new TypeError("defect")),
    );
    await readOnly(provider, handle, '{"read": "brokers"}');
    expect(await rejection(readOnly(provider, handle, '{"read": "brokers"}'))).toBeInstanceOf(TypeError);
  });

  test("a read its call's signal stops is the time budget's refusal, and no client method is called after the abort", async () => {
    const fake = fakeClient();
    let reachedClient!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedClient = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { provider, handle, calls } = await connected(READ_ONLY, fake);
    const answerMetadata = fake.client.metadata;
    fake.client.metadata = async (topics) => {
      const answer = answerMetadata(topics);
      reachedClient();
      await released;
      return answer;
    };
    const controller = new AbortController();
    const pending = readOnly(
      provider,
      handle,
      '{"read": "offsets", "topic": "orders"}',
      BUDGET,
      callContext(controller.signal),
    );
    const settled = pending.then(
      (answer) => ({ answer }),
      (error: unknown) => ({ error }),
    );
    await reached;
    controller.abort(new Error("the call's deadline passed"));
    const calledBeforeAbort = calls.length;
    release();
    const outcome = await settled;
    expect("error" in outcome).toBe(true);
    const error = (outcome as { error: unknown }).error;
    expect((error as Error).message).toStartWith(`${TIME_BUDGET_PREFIX}: no answer within `);
    expect((error as Error).message).toEndWith("ms");
    expect(recordOf(error)).toEqual({ kind: "time-budget-refusal" });
    // The released Metadata read settles and the read runs on; one macrotask later it has called no client method more.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual(['metadata ["orders"]']);
    expect(calls.slice(calledBeforeAbort)).toEqual([]);
  });
});
