/**
 * The agent read path's structural closed table, pinned at the library: every call of the package's record on a
 * session opened under a read-only policy, served through the SDK's memory transport over the real adapter and a
 * recorded library, sends Metadata with auto-creation off and ListOffsets at the earliest (-2) and latest (-1)
 * sentinels, and no other library call at all: no Fetch, no timestamp lookup, no group, config, log-directory or
 * coordinator read, and nothing that writes. Each read's full requests are pinned, so a changed flag, sentinel or
 * isolation level fails here. The live run that measured what the broker does with each refused call sent raw was
 * captured under the package's tests/fixtures/kafka/4.3.1/agent-boundary/.
 */
// oxlint-disable no-await-in-loop -- each surface runs after the one before, so each refusal and each recorded call is its own.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CallContext,
  defineProvider,
  envReader,
  type OpenPolicy,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { createPlatformaticClient } from "../../src/platformatic-client";
import { kafkaProviderImpl } from "../../src/provider";
import { kafkaFixture, recordedLib } from "../helpers/kafka-fixtures";

const BUDGET: ReadBudget = { maxRows: 200, maxBytes: 1_000_000 };
const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};
const READ_ONLY: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };
const OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** The library calls an agent-mode session may make, and nothing else. */
const AGENT_CALLS: ReadonlySet<string> = new Set(["admin.metadata", "admin.listTopics", "consumer.listOffsets"]);

const EARLIEST = BigInt(-2);
const LATEST = BigInt(-1);
const READ_UNCOMMITTED = 0;
const READ_COMMITTED = 1;

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

async function agentHandle(policy: OpenPolicy) {
  const recorded = recordedLib({
    "admin.metadata": (o) => {
      const { topics } = o as { topics: string[] };
      // The capture holds orders; a brokers-only read answers the brokers of the same capture.
      const answer = kafkaFixture<{ topics: Map<string, unknown> }>("metadata-orders");
      return topics.length === 0 ? { ...answer, topics: new Map() } : answer;
    },
    "admin.listTopics": () => ["orders"],
  });
  const provider = serve(
    defineProvider(
      manifest,
      kafkaProviderImpl(async (options) => createPlatformaticClient(options, recorded.lib)),
    ),
  );
  const { handle } = await provider.open({
    ...callContext(),
    engine: "kafka",
    connectionId: crypto.randomUUID(),
    connection: { host: "localhost", port: 9092 },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  });
  // The open's own forced broker read is left behind.
  recorded.calls.length = 0;
  const readOnly = (statement: string) =>
    provider.console.execute(
      handle,
      { statement, page: { limit: BUDGET.maxRows + 1, offset: 0 }, readOnly: { budget: BUDGET } },
      callContext(),
    );
  return { provider, handle, readOnly, calls: recorded.calls };
}

describe("each agent read's full requests", () => {
  test("the topic listing: every name, then the page's topics, auto-creation off", async () => {
    const { readOnly, calls } = await agentHandle(READ_ONLY);
    await readOnly('{"read": "topics"}');
    expect(calls).toEqual([
      ["admin.listTopics", []],
      ["admin.metadata", [{ topics: ["orders"], autocreateTopics: false }]],
    ]);
  });

  test("the broker listing: one forced brokers-only Metadata", async () => {
    const { readOnly, calls } = await agentHandle(READ_ONLY);
    await readOnly('{"read": "brokers"}');
    expect(calls).toEqual([["admin.metadata", [{ topics: [], autocreateTopics: false, forceUpdate: true }]]]);
  });

  test("one topic's partitions: one Metadata naming the topic, auto-creation off", async () => {
    const { readOnly, calls } = await agentHandle(READ_ONLY);
    await readOnly('{"read": "partitions", "topic": "orders"}');
    expect(calls).toEqual([["admin.metadata", [{ topics: ["orders"], autocreateTopics: false }]]]);
  });

  test("one topic's offsets: Metadata, then ListOffsets at -2 and at -1, and no timestamp lookup", async () => {
    const { readOnly, calls } = await agentHandle(READ_ONLY);
    await readOnly('{"read": "offsets", "topic": "orders"}');
    const metadata: [string, unknown[]] = ["admin.metadata", [{ topics: ["orders"], autocreateTopics: false }]];
    expect(calls).toEqual([
      metadata,
      metadata,
      ["consumer.listOffsets", [{ topics: ["orders"], timestamp: EARLIEST, isolationLevel: READ_COMMITTED }]],
      metadata,
      ["consumer.listOffsets", [{ topics: ["orders"], timestamp: LATEST, isolationLevel: READ_UNCOMMITTED }]],
    ]);
  });
});

describe("every agent-mode surface stays inside the closed table", () => {
  test.each([
    ["read-only statement", READ_ONLY],
    ["read-only, no statement", OPERATIONS],
  ] as const)("on the %s policy", async (_label, policy) => {
    const { provider, handle, readOnly, calls } = await agentHandle(policy);
    const tree = provider.objects?.tree;
    const source = provider.objects?.source;
    const panel = provider.monitoring?.panel;
    if (tree === undefined || source === undefined || panel === undefined) throw new Error("a facet is not served");
    const surfaces: Array<() => Promise<unknown>> = [
      () => tree(handle, { action: "count", container: [] }, callContext()),
      () => tree(handle, { action: "list", container: [], kind: "topic" }, callContext()),
      () => tree(handle, { action: "list", container: [], kind: "broker" }, callContext()),
      () => tree(handle, { action: "list", container: [], kind: "consumer_group" }, callContext()),
      () => tree(handle, { action: "describe", path: ["orders"], kind: "topic" }, callContext()),
      () => tree(handle, { action: "describeMany", container: [], kind: "topic", limit: 5 }, callContext()),
      () => source(handle, { path: ["orders"], kind: "topic" }, callContext()),
      () => source(handle, { path: ["1"], kind: "broker" }, callContext()),
      () => provider.health(handle, callContext()),
      () => panel(handle, { panel: "overview" }, callContext()),
      () => panel(handle, { panel: "storage" }, callContext()),
      () =>
        provider.console.execute(
          handle,
          { statement: '{"topic": "orders"}', page: { limit: 501, offset: 0 } },
          callContext(),
        ),
    ];
    if (policy === READ_ONLY) {
      for (const read of ["topics", "brokers", "partitions", "offsets"]) {
        const topic = read === "partitions" || read === "offsets" ? ', "topic": "orders"' : "";
        surfaces.push(() => readOnly(`{"read": "${read}"${topic}}`));
      }
    }
    for (const surface of surfaces) await surface().catch(() => undefined);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter(([name]) => !AGENT_CALLS.has(name))).toEqual([]);
    for (const [name, args] of calls) {
      if (name === "admin.metadata") expect((args[0] as { autocreateTopics: unknown }).autocreateTopics).toBe(false);
      if (name === "consumer.listOffsets") {
        expect([EARLIEST, LATEST]).toContain((args[0] as { timestamp: bigint }).timestamp);
      }
    }
  });

  test("the control: an editor session's source reads configs, outside the closed table", async () => {
    const { provider, handle, calls } = await agentHandle(EDITOR);
    await provider.objects?.source?.(handle, { path: ["orders"], kind: "topic" }, callContext());
    expect(calls.map(([name]) => name)).toContain("admin.describeConfigs");
  });
});

describe("the captured boundary, as the broker answered it", () => {
  interface Capture {
    readonly agent: ReadonlyArray<{
      readonly reads: ReadonlyArray<{ readonly statement: string; readonly answer: { refused?: string } }>;
      readonly missingTopicCreated: boolean;
      readonly topicsAdded: readonly string[];
      readonly snapshotDiff: readonly string[];
    }>;
    readonly raw: ReadonlyArray<{
      readonly as: string;
      readonly calls: ReadonlyArray<{ readonly call: string; readonly recordsReturned: number }>;
      readonly snapshotDiff: readonly string[];
    }>;
    readonly leaks: readonly string[];
  }
  const capture = (relative: string): Capture =>
    JSON.parse(readFileSync(join(import.meta.dir, "../fixtures", relative, "agent-boundary/boundary.json"), "utf8"));

  test.each(["kafka/4.3.1"])(
    "%s: the agent's reads change nothing, create no missing topic and leak nothing",
    (where) => {
      const { agent, leaks } = capture(where);
      expect(leaks).toEqual([]);
      expect(agent.length).toBeGreaterThan(0);
      for (const run of agent) {
        expect(run.snapshotDiff).toEqual([]);
        expect(run.topicsAdded).toEqual([]);
        expect(run.missingTopicCreated).toBe(false);
        const missing = run.reads.find((read) => read.statement.includes("missing-agent-read"));
        expect(missing?.answer.refused).toContain("The topic does not exist. Nothing was created");
      }
    },
  );

  test.each(["kafka/4.3.1"])("%s: the positive control acts, so the calls the table refuses would", (where) => {
    const control = capture(where).raw.find((run) => run.as === "super");
    const added = (control?.snapshotDiff ?? []).filter((line) => line.startsWith("+"));
    expect(added.some((line) => line.includes("raw-created"))).toBe(true);
    expect(added.some((line) => line.includes("missing-producer-control"))).toBe(true);
    expect(control?.calls.find((call) => call.call.startsWith("Fetch"))?.recordsReturned).toBe(1);
  });

  test("kafka/4.3.1: the Describe-only reader is refused every write and leaves the snapshot unchanged", () => {
    const reader = capture("kafka/4.3.1").raw.find((run) => run.as === "reader");
    expect(reader?.snapshotDiff).toEqual([]);
    expect(reader?.calls.find((call) => call.call.startsWith("Fetch"))?.recordsReturned).toBe(0);
  });
});
