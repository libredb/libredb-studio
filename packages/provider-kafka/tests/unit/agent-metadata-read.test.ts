/**
 * What an agent's Kafka read sends and answers (`agent-metadata-read.ts`): every read of the closed table pinned to the
 * exact calls it makes on the agent's client, its rows pinned whole, and every failure worded by its category, never
 * by the broker's words.
 *
 * A failure is the SDK's `providerError` value of its kind, read under `PROVIDER_ERROR_KEY` as Studio's core reads it.
 * The row, byte and time sentences are written out here as text, the sentences Studio's own read-only budget words,
 * since a package imports nothing of Studio's.
 */
import { describe, expect, test } from "bun:test";
import { encodedRowBytes, type ExecuteAnswer, type ReadBudget } from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  KAFKA_AGENT_TOPIC_COLUMNS,
  KAFKA_METADATA_ONLY,
  kafkaAgentFailure,
  kafkaAgentResult,
  type KafkaAgentPlan,
  runKafkaAgentRead,
} from "../../src/agent-metadata-read";
import {
  type KafkaAgentReadClient,
  type KafkaClusterMetadata,
  KafkaError,
  type KafkaErrorCategory,
  type KafkaOffsetPosition,
  type KafkaTopicMetadata,
} from "../../src/client";
import { step } from "../../src/read";

const BUDGET: ReadBudget = { maxRows: 200, maxBytes: 1_000_000 };
const B = (n: number) => BigInt(n);

const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

/** A broker's address the answers carry and no agent answer may hold. */
const HOST = "broker-host.internal";
const PORT = 19_093;

function topic(name: string, partitions: number, replicas = [1, 2], isr = replicas, leader = 1): KafkaTopicMetadata {
  return {
    name,
    id: `id-${name}`,
    partitions: Array.from({ length: partitions }, (_v, partition) => ({
      partition,
      leader,
      leaderEpoch: 0,
      replicas,
      isr,
      offlineReplicas: [],
    })),
  };
}

const CLUSTER: KafkaClusterMetadata = {
  clusterId: "cluster-a",
  controllerId: 2,
  brokers: [
    { nodeId: 2, host: HOST, port: PORT, rack: null },
    { nodeId: 1, host: HOST, port: PORT, rack: "rack-a" },
    { nodeId: 3, host: HOST, port: PORT, rack: "rack-b" },
  ],
  topics: [],
};

type Call = readonly [string, ...unknown[]];

/** A recording agent client over fixed answers. */
function clientOver(
  answers: {
    names?: string[];
    topics?: KafkaTopicMetadata[];
    offsets?: Partial<Record<KafkaOffsetPosition, Map<number, bigint>>>;
  } = {},
) {
  const calls: Call[] = [];
  const client: KafkaAgentReadClient = {
    metadata: async (topics) => {
      calls.push(["metadata", topics]);
      if (topics === undefined || topics.length === 0) return CLUSTER;
      return { ...CLUSTER, topics: (answers.topics ?? []).filter((t) => topics.includes(t.name)) };
    },
    listTopics: async () => {
      calls.push(["listTopics"]);
      return answers.names ?? [];
    },
    offsets: async (name, at) => {
      calls.push(["offsets", name, at]);
      return answers.offsets?.[at] ?? new Map();
    },
  };
  return { client, calls };
}

const run = (client: KafkaAgentReadClient, plan: KafkaAgentPlan) => runKafkaAgentRead(client, plan);

/** An answer's one result drained, its rows keyed by column, beside the answer's other members. */
async function drained(answer: ExecuteAnswer) {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const batch = await result.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  expect(batch.done).toBe(true);
  const fields = result.columns.map((column) => column.name);
  return {
    fields,
    rows: batch.rows.map((row) => Object.fromEntries(fields.map((name, index) => [name, row[index]]))),
    rowCount: result.rowCount,
    warnings: answer.warnings,
    executionTimeMs: answer.executionTimeMs,
    pageApplied: answer.pageApplied,
  };
}

/** The provider error record a thrown value carries, read as Studio's core reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  expect(error).toBeInstanceOf(Error);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** What a synchronous call threw. */
function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

describe("the topic listing", () => {
  const names = ["audit", "orders", "payments"];
  const topics = [
    topic("audit", 1, [1]),
    topic("orders", 3, [1, 2, 3], [1, 2]),
    topic("payments", 2, [1, 2], [1, 2], -1),
  ];

  test("reads every name, then the page's topics, with Metadata alone, and answers counts", async () => {
    const { client, calls } = clientOver({ names, topics });
    const answer = await run(client, { op: "topics", limit: 50 });
    expect(calls).toEqual([["listTopics"], ["metadata", ["audit", "orders", "payments"]]]);
    expect(await drained(kafkaAgentResult(answer, BUDGET, 4))).toEqual({
      fields: ["topic", "partitions", "replication_factor", "offline_partitions", "under_replicated_partitions"],
      rows: [
        { topic: "audit", partitions: 1, replication_factor: 1, offline_partitions: 0, under_replicated_partitions: 0 },
        {
          topic: "orders",
          partitions: 3,
          replication_factor: 3,
          offline_partitions: 0,
          under_replicated_partitions: 3,
        },
        {
          topic: "payments",
          partitions: 2,
          replication_factor: 2,
          offline_partitions: 2,
          under_replicated_partitions: 0,
        },
      ],
      rowCount: 3,
      warnings: [],
      executionTimeMs: 4,
      pageApplied: false,
    });
  });

  test("a cursor and a limit page the names Studio already holds, and the answer says more follow without naming them", async () => {
    const { client, calls } = clientOver({ names, topics });
    const answer = await run(client, { op: "topics", after: "audit", limit: 1 });
    expect(calls).toEqual([["listTopics"], ["metadata", ["orders"]]]);
    const result = await drained(kafkaAgentResult(answer, BUDGET, 0));
    expect(result.rows.map((row) => row.topic)).toEqual(["orders"]);
    expect(result.warnings).toEqual([
      { message: 'More topics follow this answer: read on with "after" set to the last topic of this answer.' },
    ]);
  });

  test("a cursor past the last name reads no Metadata of topics", async () => {
    const { client, calls } = clientOver({ names, topics });
    const answer = await run(client, { op: "topics", after: "zz", limit: 5 });
    expect(calls).toEqual([["listTopics"]]);
    expect(await drained(kafkaAgentResult(answer, BUDGET, 0))).toEqual({
      fields: ["topic", "partitions", "replication_factor", "offline_partitions", "under_replicated_partitions"],
      rows: [],
      rowCount: 0,
      warnings: [],
      executionTimeMs: 0,
      pageApplied: false,
    });
  });
});

describe("the broker listing", () => {
  test("names node ids, racks and the cluster id, never a host or a port", async () => {
    const { client, calls } = clientOver();
    const result = await drained(kafkaAgentResult(await run(client, { op: "brokers", limit: 50 }), BUDGET, 0));
    expect(calls).toEqual([["metadata", []]]);
    expect(result.fields).toEqual(["node_id", "rack", "cluster_id"]);
    expect(result.rows).toEqual([
      { node_id: 1, rack: "rack-a", cluster_id: "cluster-a" },
      { node_id: 2, rack: null, cluster_id: "cluster-a" },
      { node_id: 3, rack: "rack-b", cluster_id: "cluster-a" },
    ]);
    expect(JSON.stringify(result)).not.toContain(HOST);
    expect(JSON.stringify(result)).not.toContain(String(PORT));
  });

  test("pages by node id, and a cluster id the broker did not give is null", async () => {
    const calls: Call[] = [];
    const client: KafkaAgentReadClient = {
      ...clientOver().client,
      metadata: async (topics) => {
        calls.push(["metadata", topics]);
        return { ...CLUSTER, clusterId: "" };
      },
    };
    const result = await drained(kafkaAgentResult(await run(client, { op: "brokers", after: 1, limit: 1 }), BUDGET, 0));
    expect(result.rows).toEqual([{ node_id: 2, rack: null, cluster_id: null }]);
    expect(result.warnings[0]?.message).toStartWith("More brokers follow this answer");
  });
});

describe("one topic's partitions", () => {
  test("one Metadata request naming the topic; node ids as names, -1 as no leader", async () => {
    const offline: KafkaTopicMetadata = {
      name: "orders",
      id: "x",
      partitions: [
        { partition: 1, leader: -1, leaderEpoch: 3, replicas: [2, 3], isr: [], offlineReplicas: [2, 3] },
        { partition: 0, leader: 1, leaderEpoch: 0, replicas: [1, 2], isr: [1, 2], offlineReplicas: [] },
      ],
    };
    const { client, calls } = clientOver({ topics: [offline] });
    const result = await drained(
      kafkaAgentResult(await run(client, { op: "partitions", topic: "orders", limit: 50 }), BUDGET, 0),
    );
    expect(calls).toEqual([["metadata", ["orders"]]]);
    expect(result.fields).toEqual([
      "partition",
      "leader",
      "replicas",
      "in_sync_replicas",
      "offline_replicas",
      "offline",
    ]);
    expect(result.rows).toEqual([
      { partition: 0, leader: 1, replicas: "1,2", in_sync_replicas: "1,2", offline_replicas: null, offline: false },
      { partition: 1, leader: null, replicas: "2,3", in_sync_replicas: null, offline_replicas: "2,3", offline: true },
    ]);
  });

  test("pages by partition id", async () => {
    const { client } = clientOver({ topics: [topic("orders", 5)] });
    const result = await drained(
      kafkaAgentResult(await run(client, { op: "partitions", topic: "orders", after: 1, limit: 2 }), BUDGET, 0),
    );
    expect(result.rows.map((row) => row.partition)).toEqual([2, 3]);
    expect(result.warnings[0]?.message).toStartWith("More partitions follow this answer");
  });
});

describe("one topic's offsets", () => {
  const offsets = {
    earliest: new Map([
      [0, B(0)],
      [1, B(5)],
      [2, B(7)],
    ]),
    "high-watermark": new Map([
      [0, B(10)],
      [1, B(5)],
    ]),
  };

  test("Metadata, then ListOffsets at the earliest and at the latest sentinel, and nothing else", async () => {
    const { client, calls } = clientOver({ topics: [topic("orders", 3)], offsets });
    const result = await drained(
      kafkaAgentResult(await run(client, { op: "offsets", topic: "orders", limit: 50 }), BUDGET, 0),
    );
    expect(calls).toEqual([
      ["metadata", ["orders"]],
      ["offsets", "orders", "earliest"],
      ["offsets", "orders", "high-watermark"],
    ]);
    expect(result.fields).toEqual(["partition", "earliest_offset", "end_offset", "offset_span"]);
    // A side the broker did not answer is null, and so is the span, never 0.
    expect(result.rows).toEqual([
      { partition: 0, earliest_offset: 0, end_offset: 10, offset_span: 10 },
      { partition: 1, earliest_offset: 5, end_offset: 5, offset_span: 0 },
      { partition: 2, earliest_offset: 7, end_offset: null, offset_span: null },
    ]);
  });

  test("a cursor past the last partition sends no ListOffsets", async () => {
    const { client, calls } = clientOver({ topics: [topic("orders", 3)], offsets });
    const result = await drained(
      kafkaAgentResult(await run(client, { op: "offsets", topic: "orders", after: 2, limit: 50 }), BUDGET, 0),
    );
    expect(calls).toEqual([["metadata", ["orders"]]]);
    expect(result.rows).toEqual([]);
  });

  test("an offset no number holds exactly refuses the whole answer, naming the column and not the value", async () => {
    const huge = B(Number.MAX_SAFE_INTEGER) + B(2);
    const { client } = clientOver({
      topics: [topic("orders", 1)],
      offsets: { earliest: new Map([[0, B(0)]]), "high-watermark": new Map([[0, huge]]) },
    });
    const answer = await run(client, { op: "offsets", topic: "orders", limit: 50 });
    const failure = kafkaAgentFailure(
      thrownBy(() => kafkaAgentResult(answer, BUDGET, 0)),
      1_000,
    );
    expect(recordOf(failure)).toEqual({ kind: "query" });
    expect(failure?.message).toContain('"end_offset" is not a whole number from 0');
    expect(failure?.message).not.toContain(String(huge));
  });
});

describe("budgets and the deadline", () => {
  test("an answer of exactly the limit says no more follow, and one row past it says more do", async () => {
    const names = ["a", "b", "c"];
    const topics = names.map((name) => topic(name, 1));
    const exact = await drained(
      kafkaAgentResult(await run(clientOver({ names, topics }).client, { op: "topics", limit: 3 }), BUDGET, 0),
    );
    expect(exact.rows).toHaveLength(3);
    expect(exact.warnings).toEqual([]);
    const short = await drained(
      kafkaAgentResult(await run(clientOver({ names, topics }).client, { op: "topics", limit: 2 }), BUDGET, 0),
    );
    expect(short.rows).toHaveLength(2);
    expect(short.warnings).toHaveLength(1);
  });

  test("an answer of exactly the byte budget is returned, and one byte past it is refused", async () => {
    const { client } = clientOver({ names: ["a", "b"], topics: [topic("a", 1), topic("b", 1)] });
    const answer = await run(client, { op: "topics", limit: 50 });
    // The measure Studio's read-only budget applies: the UTF-8 bytes of the keyed rows' JSON.
    const bytes = Buffer.byteLength(JSON.stringify((await drained(kafkaAgentResult(answer, BUDGET, 0))).rows));
    expect((await drained(kafkaAgentResult(answer, { ...BUDGET, maxBytes: bytes }, 0))).rows).toHaveLength(2);
    const refusal = thrownBy(() => kafkaAgentResult(answer, { ...BUDGET, maxBytes: bytes - 1 }, 0)) as Error;
    expect(refusal.message).toBe(`${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${bytes - 1} allowed`);
  });

  test("an answer past the byte budget is refused rather than cut", async () => {
    const { client } = clientOver({ names: ["a", "b"], topics: [topic("a", 1), topic("b", 1)] });
    const answer = await run(client, { op: "topics", limit: 50 });
    const refused = thrownBy(() => kafkaAgentResult(answer, { ...BUDGET, maxBytes: 10 }, 0));
    expect((refused as Error).message).toStartWith(BYTE_BUDGET_PREFIX);
    expect(recordOf(refused)).toEqual({ kind: "byte-budget-refusal" });
    // A refusal of the package's own passes on as itself.
    expect(kafkaAgentFailure(refused, 1_000)).toBeUndefined();
  });

  test("a read that outlives the deadline is the time budget's refusal", async () => {
    // The call's signal stops the read, as the provider holds it (`step`): the test aborts once the read reached the
    // client, so it waits on the fixture, never on a timer.
    let reachedClient!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedClient = resolve;
    });
    const never = () => {
      reachedClient();
      return new Promise<never>(() => undefined);
    };
    const client: KafkaAgentReadClient = { metadata: never, listTopics: never, offsets: never };
    const controller = new AbortController();
    const stopped = step(controller.signal, () => run(client, { op: "brokers", limit: 1 })).catch(
      (thrown: unknown) => thrown,
    );
    await reached;
    controller.abort(new Error("the call's deadline passed"));
    const failure = kafkaAgentFailure(await stopped, 5);
    expect(failure?.message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 5ms`);
    expect(recordOf(failure)).toEqual({ kind: "time-budget-refusal" });
  });

  test("a read that fails after the deadline won leaves no unhandled rejection", async () => {
    let fail: (error: Error) => void = () => undefined;
    let pending: Promise<never> | undefined;
    const client: KafkaAgentReadClient = {
      ...clientOver().client,
      metadata: () => {
        pending = new Promise<never>((_resolve, reject) => {
          fail = reject;
        });
        return pending;
      },
    };
    const controller = new AbortController();
    const stopped = step(controller.signal, () => run(client, { op: "brokers", limit: 1 })).catch(
      (thrown: unknown) => thrown,
    );
    controller.abort(new Error("the call's deadline passed"));
    const error = await stopped;
    fail(new KafkaError("network", "late"));
    // The late rejection settles here, with a plain await, before anything is asserted.
    await pending?.catch(() => undefined);
    expect(kafkaAgentFailure(error, 1)?.message).toStartWith(TIME_BUDGET_PREFIX);
  });
});

describe("failures, worded by category alone", () => {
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

  test.each(CATEGORIES)("%s never passes on the broker's words or an address", (category) => {
    const error = new KafkaError(category, `The broker advertised ${HOST}:${PORT} and said: secret broker text`, {
      host: HOST,
      port: PORT,
    });
    const failure = kafkaAgentFailure(error, 2_500);
    expect(failure?.message).not.toContain(HOST);
    expect(failure?.message).not.toContain(String(PORT));
    expect(failure?.message).not.toContain("secret");
    if (category === "timeout") expect(failure?.message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 2500ms`);
    else expect(failure?.message).toEndWith("since they can name a broker's address.");
    // The broker's timeout is the time budget's refusal; every other category is the read's failure.
    expect(recordOf(failure)).toEqual({ kind: category === "timeout" ? "time-budget-refusal" : "query" });
  });

  test("a missing topic says nothing was created", () => {
    expect(kafkaAgentFailure(new KafkaError("unknown-topic", "x"), 1)?.message).toStartWith(
      "The topic does not exist. Nothing was created: an agent read asks the broker never to create a topic.",
    );
  });

  test("a defect of ours passes on as itself", () => {
    expect(kafkaAgentFailure(new TypeError("defect"), 1)).toBeUndefined();
  });
});

describe("the declarations", () => {
  test("metadataOnly states every read's columns and kinds", () => {
    expect(KAFKA_METADATA_ONLY).toEqual({
      topics: [
        { column: "topic", kind: "name" },
        { column: "partitions", kind: "count" },
        { column: "replication_factor", kind: "count" },
        { column: "offline_partitions", kind: "count" },
        { column: "under_replicated_partitions", kind: "count" },
      ],
      brokers: [
        { column: "node_id", kind: "count" },
        { column: "rack", kind: "name" },
        { column: "cluster_id", kind: "name" },
      ],
      partitions: [
        { column: "partition", kind: "count" },
        { column: "leader", kind: "count" },
        { column: "replicas", kind: "name" },
        { column: "in_sync_replicas", kind: "name" },
        { column: "offline_replicas", kind: "name" },
        { column: "offline", kind: "flag" },
      ],
      offsets: [
        { column: "partition", kind: "count" },
        { column: "earliest_offset", kind: "count" },
        { column: "end_offset", kind: "count" },
        { column: "offset_span", kind: "count" },
      ],
    });
  });

  test("an agent-mode topic is described by the offset read's columns, never a record cell", () => {
    expect(KAFKA_AGENT_TOPIC_COLUMNS).toEqual([
      { name: "partition", type: "integer", nullable: false, isPrimary: false },
      { name: "earliest_offset", type: "integer", nullable: true, isPrimary: false },
      { name: "end_offset", type: "integer", nullable: true, isPrimary: false },
      { name: "offset_span", type: "integer", nullable: true, isPrimary: false },
    ]);
  });
});
