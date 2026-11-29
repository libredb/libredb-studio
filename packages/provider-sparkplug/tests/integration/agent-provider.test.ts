/**
 * The Sparkplug B agent path end to end through the package's record, from the request text to the projected answer:
 * an agent-mode open is a handshake that subscribes to nothing and withdraws the source and the overview panel; its
 * tree answers no container and no object; the closed table's reads, the counts they answer and the ids they never
 * name; the refusals made before anything is sent; the failures worded by their kind; and the surfaces left to the
 * package answering their reasons.
 *
 * Every call goes through `serve` of `@libredb/provider-sdk/testing`, so each request and answer crosses as the
 * contract's frames and each answer is read by the SDK's checks, the refinement's withdrawals included. A scripted
 * broker sits behind the transport seam, or, for an outcome no scripted broker produces on cue, a reader that answers
 * the outcome as given; no socket is opened. A failure is the SDK's `providerError` value of its kind, read under
 * `PROVIDER_ERROR_KEY` as Studio's core reads it. The one spy is on `Date.now`, restored after its test, so the time a
 * read-only execute has left is the deadline less one fixed moment.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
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
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SPARKPLUG_COMPLETENESS, SPARKPLUG_EXACT_LAST_MESSAGE, SPARKPLUG_METADATA_ONLY } from "../../src/agent-read";
import { SPARKPLUG_AGENT_SENTENCES } from "../../src/agent-statement";
import { SPARKPLUG_AGENT_WITHHELD } from "../../src/agent-surface";
import { sparkplugProviderOver } from "../../src/provider";
import type { SparkplugReadOutcome, SparkplugReader } from "../../src/read";
import { ReadState } from "../../src/state";
import {
  CONNACK,
  metric,
  payload,
  publish,
  scriptedReader,
  subscribedFilters,
  UNDECODABLE,
} from "../helpers/fake-plant";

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

/** Ids the plant script carries, none of which may reach an answer. */
const IDS = ["Plant-North", "Line-7", "Press-3", "Pump-9", "host-scada", "Temperature", "Pressure"];

const PLANT = [
  ...CONNACK,
  ...publish("spBv1.0/STATE/host-scada", [...new TextEncoder().encode('{"online":true,"timestamp":1}')]),
  ...publish("spBv1.0/Plant-North/NBIRTH/Line-7", payload(metric("bdSeq", 0), metric("Temperature", 21))),
  ...publish("spBv1.0/Plant-North/DBIRTH/Line-7/Press-3", payload(metric("Pressure", 4), metric("Temperature", 3))),
  ...publish("spBv1.0/Plant-North/DDATA/Line-7/Press-3", payload(metric("Pressure", 5))),
  ...publish("spBv1.0/Plant-North/NDATA/Line-7", payload(metric("Temperature", 22))),
  ...publish("spBv1.0/Plant-North/DDATA/Line-7/Pump-9", UNDECODABLE),
  ...publish("spBv1.0/Plant-North/NCMD/Line-7", payload(metric("Node Control/Rebirth", 1))),
  ...publish("spBv1.0/Plant-South/NDEATH/Line-7", payload(metric("bdSeq", 0))),
];

afterEach(() => {
  // Only the time budget's test spies on Date.now; restoring here keeps a failing assertion from leaking the spy.
  (Date.now as unknown as { mockRestore?: () => void }).mockRestore?.();
});

function callContext(deadline = Date.now() + 60_000): CallContext {
  return { deadline, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function openContext(policy: OpenPolicy, database = ""): OpenContext {
  return {
    ...callContext(),
    engine: "sparkplug",
    connectionId: "sparkplug-agent",
    connection: { host: "broker.example", port: 1883, database },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

/** The served record over `reader`. */
function served(reader: SparkplugReader): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, sparkplugProviderOver(reader)));
}

/** A session opened under `policy` over a scripted broker whose later reads answer `reads` in turn. */
async function opened(reads: readonly (readonly number[])[], policy: OpenPolicy = READ_ONLY, database = "") {
  const plant = scriptedReader(reads);
  const provider = served(plant.reader);
  const answer = await provider.open(openContext(policy, database));
  return { provider, handle: answer.handle, ...plant };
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

/** The one result of an answer: its columns, its rows keyed by column, and its warnings. */
async function answered(answer: ExecuteAnswer) {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  expect(batch?.done).toBe(true);
  const rows = (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
  return { fields, rows, warnings: (answer.warnings ?? []).map((one) => one.message) };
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

function holdsNoId(value: unknown): void {
  const text = JSON.stringify(value);
  for (const id of IDS) expect(text).not.toContain(id);
}

describe("an agent-mode open", () => {
  test("an agent-mode open is a handshake: CONNECT and DISCONNECT, no subscription, nothing kept", async () => {
    for (const policy of [READ_ONLY, OPERATIONS]) {
      const { sessions, requests } = await opened([], policy);
      expect(sessions[0]?.map((packet) => packet[0])).toEqual([0x10, 0xe0]);
      expect(requests[0]?.handshakeOnly).toBe(true);
    }
  });

  test("under a readOnly policy the tree answers no container and no object, and describe and source are refused", async () => {
    for (const policy of [READ_ONLY, OPERATIONS]) {
      // The open's read would carry the plant, were it a read: a handshake reads nothing, and the tree holds nothing.
      const plant = scriptedReader([], PLANT);
      const provider = served(plant.reader);
      const { handle } = await provider.open(openContext(policy));
      const tree = provider.objects?.tree;
      if (tree === undefined) throw new Error("the tree is not served");
      // The top-level listing says why nothing is listed, so the agent's grounding says nothing was listed rather than
      // that the plant holds nothing (clause C-61).
      expect(await tree(handle, { action: "containers" }, callContext())).toStrictEqual({
        containers: [],
        needsConfiguration: SPARKPLUG_AGENT_WITHHELD.inventory,
      });
      // It completes "could be listed:" and says the ids are withheld, not absent.
      expect(SPARKPLUG_AGENT_WITHHELD.inventory).toStartWith("Sparkplug has no command that lists");
      expect(SPARKPLUG_AGENT_WITHHELD.inventory).toContain("withheld from agent mode");
      expect(await tree(handle, { action: "containers", parent: ["Plant-North"] }, callContext())).toEqual({
        containers: [],
      });
      expect(await tree(handle, { action: "count", container: ["Plant-North", "Line-7"] }, callContext())).toEqual({
        counts: { node: { count: 0 }, device: { count: 0 } },
      });
      for (const kind of ["node", "device"]) {
        expect(
          await tree(handle, { action: "list", container: ["Plant-North", "Line-7"], kind }, callContext()),
        ).toEqual({ objects: [] });
      }
      for (const request of [
        { action: "describe", path: ["Plant-North", "Line-7"], kind: "node" },
        { action: "describeMany", container: ["Plant-North", "Line-7"], kind: "device" },
      ] as const) {
        const error = await rejection(tree(handle, request, callContext()));
        expect((error as Error).message).toBe(SPARKPLUG_AGENT_WITHHELD.tree);
        // The refusal states what this session does: its tree answers empty listings, and only describing is refused.
        expect((error as Error).message).toContain("answers no container and no object");
        expect(recordOf(error)).toEqual({ kind: "query" });
      }
      // The source and the overview are withdrawn by the open's refinement, refused by the host before any call.
      const withdrawn = [
        provider.objects?.source?.(handle, { path: ["Plant-North", "Line-7"], kind: "node" }, callContext()),
        provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext()),
      ];
      for (const call of withdrawn) expect(hostRules(await rejection(call))).toEqual(["facet-not-offered"]);
      expect(plant.sessions).toHaveLength(1);
    }
  });

  test("health and a statement sent without the read-only execute answer their reasons, and nothing is sent", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const health = await rejection(provider.health(handle, callContext()));
    expect((health as Error).message).toBe(SPARKPLUG_AGENT_WITHHELD.health);
    expect(recordOf(health)).toEqual({ kind: "query" });
    const operations = await opened([PLANT], OPERATIONS);
    const statement = await rejection(
      operations.provider.console.execute(
        operations.handle,
        { statement: '{"group": "Plant-North"}', page: { limit: 10, offset: 0 } },
        callContext(),
      ),
    );
    expect((statement as Error).message).toBe(SPARKPLUG_AGENT_WITHHELD.query);
    // It names the path an agent's reads take on this package, the read-only execute, and no method the package lacks.
    expect((statement as Error).message).toContain("read-only execute");
    expect((statement as Error).message).not.toContain("queryReadOnly");
    expect(recordOf(statement)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(sessions).toHaveLength(1);
    expect(operations.sessions).toHaveLength(1);
  });

  test("an editor session and an operations session take no read-only execute, refused before anything is sent", async () => {
    for (const policy of [EDITOR, OPERATIONS]) {
      const { provider, handle, sessions } = await opened([PLANT], policy);
      const error = await rejection(readOnly(provider, handle, '{"read": "window"}'));
      expect(error).toBeInstanceOf(CallRefusalError);
      expect(sessions).toHaveLength(1);
    }
  });
});

describe("the window read", () => {
  test("answers the whole namespace's totals, and no id, metric name or value", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const result = await answered(await readOnly(provider, handle, '{"read": "window"}'));
    expect(subscribedFilters(sessions[1] ?? [])).toEqual(["spBv1.0/#"]);
    expect(result.fields).toEqual(SPARKPLUG_METADATA_ONLY.window?.map((one) => one.column));
    expect(result.rows).toEqual([
      {
        window_ms: expect.any(Number),
        listened_ms: expect.any(Number),
        stop_reason: "broker-closed",
        scope: "window",
        broker_reason_code: null,
        subscriptions_refused: 0,
        groups_seen: 2,
        edge_nodes_seen: 2,
        devices_seen: 2,
        messages: 8,
        nbirth: 1,
        ndeath: 1,
        ndata: 1,
        dbirth: 1,
        ddeath: 0,
        ddata: 2,
        other_messages: 2,
        // Two in the NBIRTH, two in the DBIRTH, one in each data message read; a death's bdSeq is not counted.
        metrics: 6,
        payload_bytes: expect.any(Number),
        messages_not_decodable: 1,
        payloads_not_kept: 0,
      },
    ]);
    holdsNoId(result);
    expect(result.warnings[0]).toContain("the whole spBv1.0 namespace");
    expect(result.warnings[0]).toContain("It counted 8 messages from 2 groups, 2 edge nodes and 2 devices.");
    expect(result.warnings).toContain(
      "1 payload could not be read as Sparkplug B and 0 payloads came past Studio's byte budget, so their metrics are not counted; their messages are.",
    );
    expect(result.warnings.at(-1)).toBe(SPARKPLUG_COMPLETENESS);
    expect(result.warnings).not.toContain(SPARKPLUG_EXACT_LAST_MESSAGE);
  });

  test("on a connection that names a group, listens to that group alone", async () => {
    const { provider, handle, sessions } = await opened([CONNACK], READ_ONLY, "Plant-North");
    const result = await answered(await readOnly(provider, handle, '{"read": "window"}'));
    expect(subscribedFilters(sessions[1] ?? [])).toEqual(["spBv1.0/Plant-North/#"]);
    expect(result.warnings[0]).toContain("every message of the one group this connection names");
    expect(result.warnings[0]).toContain("It counted 0 messages from 0 groups, 0 edge nodes and 0 devices.");
    holdsNoId(result);
  });
});

describe("the exact reads", () => {
  test("a group: its own messages by type, seen, birth seen, and the id not echoed", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const result = await answered(await readOnly(provider, handle, '{"read": "group", "group": "Plant-North"}'));
    expect(subscribedFilters(sessions[1] ?? [])).toEqual(["spBv1.0/Plant-North/#"]);
    expect(result.rows[0]).toMatchObject({
      seen: true,
      messages: 5,
      nbirth: 1,
      ndeath: 0,
      ndata: 1,
      dbirth: 1,
      ddeath: 0,
      ddata: 2,
      birth_seen: true,
      death_seen: false,
      last_seen_ms: expect.any(Number),
      metrics: 6,
      messages_not_decodable: 1,
    });
    expect(result.fields).toEqual(SPARKPLUG_METADATA_ONLY.group?.map((one) => one.column));
    holdsNoId(result);
    expect(result.warnings[0]).toContain("the one group the request named");
    expect(result.warnings[0]).toContain("It counted 5 messages from it.");
    expect(result.warnings).toContain(SPARKPLUG_EXACT_LAST_MESSAGE);
    expect(result.warnings.at(-1)).toBe(SPARKPLUG_COMPLETENESS);
  });

  test("an edge node: its own three topics written in full, device counts null, a death seen", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const result = await answered(
      await readOnly(provider, handle, '{"read": "edgeNode", "group": "Plant-South", "edgeNode": "Line-7"}'),
    );
    expect(subscribedFilters(sessions[1] ?? [])).toEqual([
      "spBv1.0/Plant-South/NBIRTH/Line-7",
      "spBv1.0/Plant-South/NDEATH/Line-7",
      "spBv1.0/Plant-South/NDATA/Line-7",
    ]);
    // The script plays the whole plant whatever the filter; only the named edge node's own topics are counted.
    expect(result.rows[0]).toMatchObject({
      seen: true,
      messages: 1,
      nbirth: 0,
      ndeath: 1,
      ndata: 0,
      dbirth: null,
      ddeath: null,
      ddata: null,
      birth_seen: false,
      death_seen: true,
      metrics: 0,
    });
    expect(result.warnings[0]).toContain("the one edge node the request named");
    holdsNoId(result);
  });

  test("a device: its own three topics, node counts null", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const result = await answered(
      await readOnly(
        provider,
        handle,
        '{"read": "device", "group": "Plant-North", "edgeNode": "Line-7", "device": "Press-3"}',
      ),
    );
    expect(subscribedFilters(sessions[1] ?? [])).toEqual([
      "spBv1.0/Plant-North/DBIRTH/Line-7/Press-3",
      "spBv1.0/Plant-North/DDEATH/Line-7/Press-3",
      "spBv1.0/Plant-North/DDATA/Line-7/Press-3",
    ]);
    expect(result.rows[0]).toMatchObject({ seen: true, messages: 2, nbirth: null, dbirth: 1, ddata: 1, metrics: 3 });
    expect(result.warnings[0]).toContain("the one device the request named");
    holdsNoId(result);
  });

  test("an edge node read counts the node's own messages, never its devices', even when they arrive", async () => {
    const { provider, handle } = await opened([PLANT]);
    const result = await answered(
      await readOnly(provider, handle, '{"read": "edgeNode", "group": "Plant-North", "edgeNode": "Line-7"}'),
    );
    expect(result.rows[0]).toMatchObject({ messages: 2, nbirth: 1, ndata: 1, dbirth: null, ddata: null, metrics: 3 });
  });

  test("an id not seen answers the same columns with seen false and no last message, never that it does not exist", async () => {
    const { provider, handle } = await opened([PLANT, PLANT]);
    const hit = await answered(await readOnly(provider, handle, '{"read": "group", "group": "Plant-North"}'));
    const miss = await answered(await readOnly(provider, handle, '{"read": "group", "group": "Plant-East"}'));
    expect(miss.fields).toEqual(hit.fields);
    expect(miss.rows[0]).toMatchObject({ seen: false, messages: 0, last_seen_ms: null, birth_seen: false });
    expect(miss.warnings).toContain(SPARKPLUG_EXACT_LAST_MESSAGE);
    expect(miss.warnings.at(-1)).toBe(SPARKPLUG_COMPLETENESS);
    expect(JSON.stringify(miss)).not.toContain("Plant-East");
  });
});

describe("refused before anything is sent", () => {
  test("a request outside the closed table opens no session", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    for (const text of [
      '{"read": "group", "group": "Plant-#"}',
      '{"read": "window", "topic": "$sparkplug/certificates/#"}',
      '{"read": "NCMD", "group": "G", "edgeNode": "E"}',
      '{"read": "group", "group": "STATE"}',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next request is sent
      const error = await rejection(readOnly(provider, handle, text));
      expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    }
    const wildcard = await rejection(readOnly(provider, handle, '{"read": "group", "group": "+"}'));
    expect((wildcard as Error).message).toBe(SPARKPLUG_AGENT_SENTENCES.wildcard);
    expect(sessions).toHaveLength(1);
  });

  test("a time budget that cannot hold the window is refused rather than shortened", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const now = Date.now();
    spyOn(Date, "now").mockReturnValue(now);
    const refused = await rejection(readOnly(provider, handle, '{"read": "window"}', BUDGET, callContext(now + 3_999)));
    expect((refused as Error).message).toBe(
      "Read-only execution exceeded the time budget: a Sparkplug agent read listens for a 3,000 ms window and needs at least 4,000 ms, and this read was given 3,999 ms. A window is never shortened, so nothing was sent.",
    );
    // Refused before anything was sent, so it keeps that kind rather than the time budget's.
    expect(recordOf(refused)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(sessions).toHaveLength(1);
  });

  test("an estimate is refused, since Sparkplug composes no plan", async () => {
    const { provider, handle, sessions } = await opened([PLANT]);
    const error = await rejection(
      readOnly(provider, handle, '{"read": "window"}', BUDGET, callContext(), "estimate-plan"),
    );
    expect((error as Error).message).toBe("Sparkplug composes no estimating plan for the agent");
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(sessions).toHaveLength(1);
  });

  test("a group other than the one the connection names is refused alike, seen or not", async () => {
    const { provider, handle, sessions } = await opened([PLANT], READ_ONLY, "Plant-North");
    const other = await rejection(readOnly(provider, handle, '{"read": "group", "group": "Plant-South"}'));
    const absent = await rejection(readOnly(provider, handle, '{"read": "group", "group": "Plant-None"}'));
    expect(recordOf(other)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect((other as Error).message).toBe((absent as Error).message);
    expect((other as Error).message).not.toContain("Plant");
    expect(sessions).toHaveLength(1);
    const own = await answered(await readOnly(provider, handle, '{"read": "group", "group": "Plant-North"}'));
    expect(own.rows[0]?.seen).toBe(true);
  });
});

/** A served agent session whose reads after the open's handshake answer `outcome` as given. */
async function answering(outcome: Partial<SparkplugReadOutcome> | (() => Promise<SparkplugReadOutcome>)) {
  let calls = 0;
  const reader: SparkplugReader = async () => {
    calls++;
    if (calls === 1) return { state: new ReadState(), endReason: "handshake", messagesSeen: 0, bytesSeen: 0 };
    if (typeof outcome === "function") return outcome();
    return { state: new ReadState(), endReason: "time-budget", messagesSeen: 0, bytesSeen: 0, ...outcome };
  };
  const provider = served(reader);
  const { handle } = await provider.open(openContext(READ_ONLY));
  return { provider, handle };
}

describe("a failure is worded by its kind, never in the broker's or the transport's words", () => {
  test.each([
    [{ endReason: "dial-failed", transportErrorCode: "ECONNREFUSED" }, "The broker could not be reached for the read."],
    [
      { endReason: "dial-failed", transportErrorCode: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
      "The broker presented a certificate Studio does not trust for this connection",
    ],
    [{ endReason: "dial-failed" }, "The broker could not be reached for the read."],
    [
      { endReason: "connect-refused", refusalCode: 0x87 },
      "The broker refused the connection with reason code 135 (0x87), so nothing was read",
    ],
    [{ endReason: "connect-refused" }, "The broker refused the connection, so nothing was read"],
    [{ endReason: "time-budget", handshook: false }, "did not complete the MQTT 5.0 handshake"],
    [{ endReason: "frame-refused" }, "could not be read as MQTT 5.0"],
  ] as const)("%o", async (outcome, words) => {
    const { provider, handle } = await answering(outcome);
    const error = await rejection(readOnly(provider, handle, '{"read": "window"}'));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect((error as Error).message).toContain(words);
    expect((error as Error).message).toContain("not passed on to agent mode");
    expect((error as Error).message).not.toContain("broker.example");
  });

  test("a refused subscription is answered with its stop reason and the broker's code", async () => {
    const { provider, handle } = await answering({
      endReason: "subscription-refused",
      refusalCode: 0x87,
      elapsedMs: 40,
      subscribedAtMs: 1,
    });
    const result = await answered(await readOnly(provider, handle, '{"read": "window"}'));
    expect(result.rows[0]).toMatchObject({ stop_reason: "subscription-refused", broker_reason_code: 135 });
    expect(result.warnings[0]).toContain(
      "stopped because the broker refused every subscription with reason code 135 (0x87), so nothing was read.",
    );
    const bare = await answering({ endReason: "subscription-refused" });
    expect((await answered(await readOnly(bare.provider, bare.handle, '{"read": "window"}'))).warnings[0]).toContain(
      "stopped because the broker refused every subscription, so nothing was read.",
    );
  });

  test.each([
    ["time-budget", "the window ended"],
    ["message-budget", "Studio's message budget of 50,000 messages was reached before the window ended"],
    ["byte-budget", "Studio's byte budget of 67,108,864 bytes was reached before the window ended"],
    ["broker-closed", "the broker closed the connection before the window ended"],
    [
      "wildcards-unavailable",
      "the broker said when the connection opened that it takes no wildcard subscription, so nothing was read",
    ],
  ])("the stop reason %s is said in agent mode's words", async (endReason, words) => {
    const { provider, handle } = await answering({ endReason, elapsedMs: 3_000, subscribedAtMs: 20 });
    const result = await answered(await readOnly(provider, handle, '{"read": "window"}'));
    expect(result.rows[0]).toMatchObject({ stop_reason: endReason, window_ms: 3_000, listened_ms: 2_980 });
    expect(result.warnings[0]).toContain(`stopped because ${words}.`);
  });

  test("a partly refused subscription is said, and a payload past the byte budget is counted, not dropped", async () => {
    const { provider, handle } = await answering({
      subscriptionsRefused: 2,
      messages: [{ topic: "spBv1.0/G/NDATA/E", payloadBytes: 40, receivedAt: 5 }],
    });
    const result = await answered(await readOnly(provider, handle, '{"read": "window"}'));
    expect(result.rows[0]).toMatchObject({ subscriptions_refused: 2, ndata: 1, payloads_not_kept: 1, metrics: 0 });
    expect(result.warnings).toContain(
      "The broker refused 2 subscriptions of this read and granted the rest, so the read heard less than it asked for and its counts are lower bounds.",
    );
    expect(result.warnings).toContain(
      "0 payloads could not be read as Sparkplug B and 1 payload came past Studio's byte budget, so their metrics are not counted; their messages are.",
    );
  });

  test("one refused subscription of an edge node read's three is said as a lower bound", async () => {
    const { provider, handle } = await answering({ subscriptionsRefused: 1 });
    const result = await answered(
      await readOnly(provider, handle, '{"read": "edgeNode", "group": "G", "edgeNode": "E"}'),
    );
    expect(result.rows[0]).toMatchObject({ subscriptions_refused: 1 });
    expect(result.warnings).toContain(
      "The broker refused 1 subscription of this read and granted the rest, so the read heard less than it asked for and its counts are lower bounds.",
    );
  });

  test("a stored certificate a broker delivers on an exact read is not the object's message and is not counted", async () => {
    const { provider, handle } = await answering({
      messages: [{ topic: "$sparkplug/certificates/spBv1.0/G/NBIRTH/E", payloadBytes: 40, receivedAt: 5 }],
    });
    const result = await answered(
      await readOnly(provider, handle, '{"read": "edgeNode", "group": "G", "edgeNode": "E"}'),
    );
    expect(result.rows[0]).toMatchObject({ seen: false, messages: 0, nbirth: 0, birth_seen: false });
  });

  test("last_seen_ms is the last message's arrival, counted from the subscription", async () => {
    const { provider, handle } = await answering({
      startedAt: 1_000,
      subscribedAtMs: 100,
      elapsedMs: 3_000,
      messages: [
        { topic: "spBv1.0/G/NDATA/E", payloadBytes: 0, receivedAt: 1_300 },
        { topic: "spBv1.0/G/NDATA/E", payloadBytes: 0, receivedAt: 1_500 },
      ],
    });
    const result = await answered(
      await readOnly(provider, handle, '{"read": "edgeNode", "group": "G", "edgeNode": "E"}'),
    );
    expect(result.rows[0]).toMatchObject({ last_seen_ms: 400, messages: 2 });
  });

  test("an answer past the byte budget is refused, never cut", async () => {
    const { provider, handle } = await answering({});
    const error = await rejection(readOnly(provider, handle, '{"read": "window"}', { ...BUDGET, maxBytes: 10 }));
    expect((error as Error).message).toContain("10 allowed");
    expect(recordOf(error)).toEqual({ kind: "byte-budget-refusal" });
  });

  test("a cell that does not fit its kind withholds the answer, naming the column and never the value", async () => {
    const { provider, handle } = await answering({ elapsedMs: 5, subscribedAtMs: 10 });
    const error = await rejection(readOnly(provider, handle, '{"read": "window"}'));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect((error as Error).message).toContain('"listened_ms"');
  });

  test("an error the agent path does not word is passed on as it is", async () => {
    const own = new Error("a defect of ours");
    const { provider, handle } = await answering(() => Promise.reject(own));
    expect(await rejection(readOnly(provider, handle, '{"read": "window"}'))).toBe(own);
  });
});

describe("the agent path sends no PUBLISH and no will", () => {
  test("every packet of every read, the open's included, is one of the encoder's five, and no CONNECT has a will", async () => {
    const { provider, handle, sessions } = await opened([PLANT, PLANT, PLANT, PLANT]);
    await readOnly(provider, handle, '{"read": "window"}');
    await readOnly(provider, handle, '{"read": "group", "group": "G"}');
    await readOnly(provider, handle, '{"read": "edgeNode", "group": "G", "edgeNode": "E"}');
    await readOnly(provider, handle, '{"read": "device", "group": "G", "edgeNode": "E", "device": "D"}');
    expect(sessions).toHaveLength(5);
    for (const session of sessions) {
      for (const packet of session) expect([0x10, 0x82, 0xa2, 0xc0, 0xe0]).toContain(packet[0] as number);
      const connect = session.find((packet) => packet[0] === 0x10) as Uint8Array;
      // Fixed header and a one-byte remaining length, then "MQTT" with its length, the level, and the flags.
      const flags = connect[1 + 1 + 2 + 4 + 1] as number;
      expect(flags & 0x04).toBe(0);
      expect(flags & 0x02).toBe(0x02);
      // No credential is sent: the connection's user and password are not read by this provider.
      expect(flags & 0xc0).toBe(0);
    }
    // Each read after the open is one fresh session: CONNECT first, SUBSCRIBE second, DISCONNECT last.
    for (const session of sessions.slice(1)) {
      expect(session.map((packet) => packet[0])).toEqual([0x10, 0x82, 0xa2, 0xe0]);
    }
  });
});
